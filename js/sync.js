/* ============================================================
 * sync.js — 同步模块（务实实现：同步包文本 + 可选 WebSocket 中继）
 * 全局命名空间：Sync
 *
 * 纯静态页面无法做服务器，因此采用「同步包」方式：
 *   生成端：把差异条目用临时口令（PBKDF2 派生密钥）加密为可复制文本
 *   接收端：粘贴同步包文本 + 输入同一口令 → 解密合并
 * 合并协议：按 (id, updatedAt) 比对，新的覆盖旧的；
 *           完全相同的 id+updatedAt 但内容不同则计入冲突提示
 * ============================================================ */
const Sync = (function () {
    'use strict';

    /** 同步包外层标识（便于粘贴内容校验） */
    const PACKAGE_MAGIC = 'STELLAR_VAULT_SYNC';

    /**
     * 收集自上次同步以来的差异条目
     * @returns {Promise<Array>} 条目数组 {id, action, updatedAt, star?}
     */
    async function collectDiff() {
        const lastSyncAt = (await DB.getMeta('lastSyncAt')) || 0;
        const logs = await DB.getSyncLogSince(lastSyncAt);
        // 同一星辰只保留最新一条记录
        const latest = new Map(); // starId → log
        logs.forEach(function (log) {
            const old = latest.get(log.starId);
            if (!old || log.time > old.time) latest.set(log.starId, log);
        });
        const entries = [];
        for (const log of latest.values()) {
            if (log.action === 'delete') {
                entries.push({ id: log.starId, action: 'delete', updatedAt: log.updatedAt });
            } else {
                const star = await DB.getStar(log.starId);
                if (star) entries.push({ id: star.id, action: 'upsert', updatedAt: star.updatedAt, star: star });
            }
        }
        // 若从未同步过且没有日志（例如旧数据），退化为全量导出
        if (entries.length === 0 && lastSyncAt === 0) {
            const all = Stars.getAll();
            all.forEach(function (star) {
                entries.push({ id: star.id, action: 'upsert', updatedAt: star.updatedAt, star: star });
            });
        }
        return entries;
    }

    /**
     * 生成同步包文本
     * @param {string} passphrase 临时口令（6 位数字）
     * @returns {Promise<{text: string, count: number}>} 可复制文本与条目数
     */
    async function createPackage(passphrase) {
        const entries = await collectDiff();
        const payload = {
            magic: PACKAGE_MAGIC,
            version: 1,
            createdAt: Date.now(),
            entries: entries
        };
        // 用临时口令派生密钥加密（随机盐，随包携带）
        const salt = VaultCrypto.generateSalt();
        const key = await VaultCrypto.deriveKey(passphrase, salt);
        const encrypted = await VaultCrypto.encryptText(key, JSON.stringify(payload));
        const body = JSON.stringify({ salt: salt, data: encrypted });
        const text = PACKAGE_MAGIC + ':' + VaultCrypto.arrayBufferToBase64(VaultCrypto.stringToBuffer(body));
        // 记录本次同步时间并清空日志（差异已打包带走）
        await DB.setMeta('lastSyncAt', Date.now());
        await DB.clearSyncLog();
        return { text: text, count: entries.length };
    }

    /**
     * 解析并应用同步包
     * @param {string} text 同步包文本
     * @param {string} passphrase 临时口令
     * @param {CryptoKey} masterKey 主密钥（重加密冲突解决后的条目不需要，此处仅保留签名一致性）
     * @returns {Promise<{added:number, updated:number, skipped:number, deleted:number, conflicts:string[]}>}
     */
    async function applyPackage(text, passphrase, masterKey) {
        const trimmed = (text || '').trim();
        if (trimmed.indexOf(PACKAGE_MAGIC + ':') !== 0) {
            throw new Error('不是有效的同步包文本');
        }
        const bodyB64 = trimmed.slice(PACKAGE_MAGIC.length + 1);
        let body;
        try {
            body = JSON.parse(VaultCrypto.bufferToString(VaultCrypto.base64ToArrayBuffer(bodyB64)));
        } catch (e) {
            throw new Error('同步包内容损坏');
        }
        const key = await VaultCrypto.deriveKey(passphrase, body.salt);
        let payload;
        try {
            payload = JSON.parse(await VaultCrypto.decryptText(key, body.data));
        } catch (e) {
            throw new Error('口令错误或同步包已损坏');
        }
        if (payload.magic !== PACKAGE_MAGIC || !Array.isArray(payload.entries)) {
            throw new Error('同步包格式不正确');
        }

        const result = { added: 0, updated: 0, skipped: 0, deleted: 0, conflicts: [] };
        for (const entry of payload.entries) {
            const local = await DB.getStar(entry.id);
            if (entry.action === 'delete') {
                // 删除条目：本地存在且本地更新时间更早时才删除
                if (local && local.updatedAt <= entry.updatedAt) {
                    await DB.deleteStar(entry.id);
                    result.deleted++;
                } else {
                    result.skipped++;
                }
                continue;
            }
            // upsert 条目
            if (!local) {
                // 本地不存在 → 直接新增（保留原始 id/坐标/时间）
                await DB.addStar(entry.star);
                result.added++;
            } else if (entry.updatedAt > local.updatedAt) {
                // 远端更新 → 覆盖本地
                await DB.updateStar(entry.id, entry.star);
                result.updated++;
            } else if (entry.updatedAt === local.updatedAt) {
                // 时间相同：内容一致则跳过，不同则计入冲突
                if (JSON.stringify(local) !== JSON.stringify(entry.star)) {
                    result.conflicts.push(entry.star.platform + ' / ' + entry.star.account);
                } else {
                    result.skipped++;
                }
            } else {
                // 本地更新 → 保留本地
                result.skipped++;
            }
        }
        return result;
    }

    /** 生成随机 6 位临时口令 */
    function generatePassphrase() {
        return VaultCrypto.generatePassphrase();
    }

    // ---------- 可选 WebSocket 中继客户端 ----------

    let ws = null; // WebSocket 连接句柄

    /**
     * 连接用户自建的 ws:// 中继（可选功能，非必需）
     * @param {string} url 中继地址，如 ws://192.168.1.10:8765
     * @param {string} room 房间名（两端需一致）
     * @returns {Promise<void>}
     */
    function connectRelay(url, room) {
        return new Promise(function (resolve, reject) {
            try {
                ws = new WebSocket(url);
            } catch (e) {
                reject(new Error('无法创建 WebSocket 连接'));
                return;
            }
            const timer = setTimeout(function () {
                if (ws) ws.close();
                reject(new Error('连接超时'));
            }, 5000);
            ws.onopen = function () {
                clearTimeout(timer);
                // 加入房间（极简协议：首条消息声明房间）
                ws.send(JSON.stringify({ type: 'join', room: room }));
                resolve();
            };
            ws.onerror = function () {
                clearTimeout(timer);
                reject(new Error('中继连接失败'));
            };
        });
    }

    /** 通过中继发送同步包 */
    function relaySend(room, packageText) {
        if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('中继未连接');
        ws.send(JSON.stringify({ type: 'sync', room: room, payload: packageText }));
    }

    /** 接收中继消息（注册回调） */
    function onRelayMessage(fn) {
        if (!ws) return;
        ws.onmessage = function (event) {
            try {
                const msg = JSON.parse(event.data);
                if (msg.type === 'sync' && msg.payload) fn(msg.payload);
            } catch (e) { /* 忽略无法解析的消息 */ }
        };
    }

    /** 断开中继 */
    function disconnectRelay() {
        if (ws) { ws.close(); ws = null; }
    }

    /** 中继是否已连接 */
    function isRelayConnected() {
        return !!(ws && ws.readyState === WebSocket.OPEN);
    }

    // 暴露公开 API
    return {
        PACKAGE_MAGIC: PACKAGE_MAGIC,
        collectDiff: collectDiff,
        createPackage: createPackage,
        applyPackage: applyPackage,
        generatePassphrase: generatePassphrase,
        connectRelay: connectRelay,
        relaySend: relaySend,
        onRelayMessage: onRelayMessage,
        disconnectRelay: disconnectRelay,
        isRelayConnected: isRelayConnected
    };
})();
