/* ============================================================
 * import.js — CSV / JSON 导入导出模块
 * 全局命名空间：ImportExport
 * 支持：本应用 .starmap 加密格式、Bitwarden 导出、Chrome 密码导出、
 *       通用 CSV（platform,account,password,note）
 * ============================================================ */
const ImportExport = (function () {
    'use strict';

    // ---------- CSV 解析 ----------

    /**
     * 解析 CSV 文本为二维数组（正确处理引号包裹、含逗号/换行的字段）
     * @param {string} text CSV 文本
     * @returns {string[][]} 行数组，每行为字段数组
     */
    function parseCSV(text) {
        const rows = [];
        let row = [];
        let field = '';
        let inQuotes = false;
        let i = 0;
        // 统一换行符处理在逐字符扫描中完成
        while (i < text.length) {
            const ch = text[i];
            if (inQuotes) {
                if (ch === '"') {
                    // 双引号转义（"" → "）
                    if (i + 1 < text.length && text[i + 1] === '"') {
                        field += '"';
                        i += 2;
                        continue;
                    }
                    inQuotes = false;
                    i++;
                    continue;
                }
                field += ch;
                i++;
                continue;
            }
            if (ch === '"') {
                inQuotes = true;
                i++;
                continue;
            }
            if (ch === ',') {
                row.push(field);
                field = '';
                i++;
                continue;
            }
            if (ch === '\r') { i++; continue; } // 忽略 \r
            if (ch === '\n') {
                row.push(field);
                rows.push(row);
                row = [];
                field = '';
                i++;
                continue;
            }
            field += ch;
            i++;
        }
        // 收尾：最后一个字段/行
        if (field !== '' || row.length > 0) {
            row.push(field);
            rows.push(row);
        }
        return rows;
    }

    /**
     * 判断首行是否为标题行（字段名匹配常见标题）
     */
    function isHeaderRow(row) {
        const headers = ['platform', 'account', 'password', 'note', 'name', 'url', 'username', 'login_uri'];
        const joined = row.map(function (c) { return c.trim().toLowerCase(); });
        return joined.some(function (c) { return headers.indexOf(c) !== -1; });
    }

    /**
     * 解析通用 CSV（platform,account,password,note 格式）
     * @returns {{items: object[], errors: string[]}} 解析结果与错误日志
     */
    function parseGenericCSV(text) {
        const rows = parseCSV(text);
        const items = [];
        const errors = [];
        let startIndex = 0;
        if (rows.length > 0 && isHeaderRow(rows[0])) startIndex = 1; // 跳过标题行
        for (let i = startIndex; i < rows.length; i++) {
            const r = rows[i];
            // 跳过空行
            if (r.length === 1 && r[0].trim() === '') continue;
            if (r.length < 3 || !r[0].trim() || !r[1].trim()) {
                errors.push('第 ' + (i + 1) + ' 行：字段不足或平台/账号为空，已跳过');
                continue;
            }
            items.push({
                platform: r[0].trim(),
                account: r[1].trim(),
                password: r[2],
                note: (r[3] || '').trim(),
                platformType: 'other'
            });
        }
        return { items: items, errors: errors };
    }

    // ---------- JSON 格式识别 ----------

    /**
     * 识别 JSON 导出格式
     * @returns {'starmap'|'bitwarden'|'chrome'|null}
     */
    function detectJSONFormat(obj) {
        if (!obj) return null;
        // 本应用加密格式
        if (obj.format === 'starmap' && obj.salt && obj.data) return 'starmap';
        // Bitwarden：根对象含 items 数组，元素含 login 字段
        if (Array.isArray(obj.items) && obj.items.length >= 0 &&
            (obj.items.length === 0 || obj.items[0].login !== undefined || obj.items[0].name !== undefined)) {
            return 'bitwarden';
        }
        // Chrome JSON（少见，Chrome 主要导出 CSV）：数组元素含 url/username/password
        if (Array.isArray(obj) && obj.length > 0 && obj[0].username !== undefined) return 'chrome';
        return null;
    }

    /**
     * 解析 Bitwarden 导出 JSON
     */
    function parseBitwarden(obj) {
        const items = [];
        const errors = [];
        (obj.items || []).forEach(function (it, idx) {
            // 仅处理登录类型（type 1 或未标注但含 login）
            if (it.type !== undefined && it.type !== 1) return;
            const login = it.login || {};
            const platform = it.name || (login.uris && login.uris[0] && login.uris[0].uri) || '';
            const account = login.username || '';
            const password = login.password || '';
            if (!platform || !account) {
                errors.push('第 ' + (idx + 1) + ' 条：缺少平台名或账号，已跳过');
                return;
            }
            items.push({
                platform: String(platform),
                account: String(account),
                password: String(password),
                note: String(it.notes || ''),
                platformType: 'other'
            });
        });
        return { items: items, errors: errors };
    }

    /**
     * 解析 Chrome 密码导出（CSV 格式：name,url,username,password）
     */
    function parseChromeCSV(text) {
        const rows = parseCSV(text);
        const items = [];
        const errors = [];
        let startIndex = 0;
        if (rows.length > 0) {
            const first = rows[0].map(function (c) { return c.trim().toLowerCase(); });
            if (first.indexOf('url') !== -1 || first.indexOf('username') !== -1) startIndex = 1;
        }
        for (let i = startIndex; i < rows.length; i++) {
            const r = rows[i];
            if (r.length === 1 && r[0].trim() === '') continue;
            if (r.length < 4) {
                errors.push('第 ' + (i + 1) + ' 行：字段不足，已跳过');
                continue;
            }
            // Chrome 列顺序：name,url,username,password[,note]
            const platform = r[0].trim() || r[1].trim();
            const account = r[2].trim();
            if (!platform || !account) {
                errors.push('第 ' + (i + 1) + ' 行：缺少平台名或账号，已跳过');
                continue;
            }
            items.push({
                platform: platform,
                account: account,
                password: r[3],
                note: (r[4] || '').trim(),
                platformType: 'other'
            });
        }
        return { items: items, errors: errors };
    }

    /**
     * 解析 Chrome JSON 导出（数组元素含 name/url/username/password）
     */
    function parseChromeJSON(arr) {
        const items = [];
        const errors = [];
        arr.forEach(function (it, idx) {
            const platform = it.name || it.url || '';
            const account = it.username || '';
            if (!platform || !account) {
                errors.push('第 ' + (idx + 1) + ' 条：缺少平台名或账号，已跳过');
                return;
            }
            items.push({
                platform: String(platform),
                account: String(account),
                password: String(it.password || ''),
                note: String(it.note || ''),
                platformType: 'other'
            });
        });
        return { items: items, errors: errors };
    }

    // ---------- .starmap 加密封包 ----------

    /**
     * 导出 .starmap 加密格式（用主密钥加密的 JSON）
     * @param {CryptoKey} masterKey 主密钥
     * @param {string} saltBase64 主盐
     * @returns {Promise<string>} 可保存为文件的 JSON 文本
     */
    async function exportStarmap(masterKey, saltBase64) {
        const all = Stars.getAll();
        const payload = {
            format: 'starmap',
            version: 1,
            exportedAt: new Date().toISOString(),
            salt: saltBase64,
            // data 为用主密钥加密的星辰数组 JSON
            data: await VaultCrypto.encryptText(masterKey, JSON.stringify(all))
        };
        return JSON.stringify(payload, null, 2);
    }

    /**
     * 解析 .starmap 文件（用主密钥解密）
     * @param {object} obj 解析后的 JSON 对象
     * @param {CryptoKey} masterKey 主密钥
     * @returns {Promise<{items: object[], errors: string[]}>}
     */
    async function parseStarmap(obj, masterKey) {
        try {
            const plain = await VaultCrypto.decryptText(masterKey, obj.data);
            const stars = JSON.parse(plain);
            const items = stars.map(function (s) {
                return {
                    platform: s.platform,
                    account: s.account,
                    password: null, // 密码保持加密态，走专用导入路径
                    encryptedPassword: s.password,
                    note: s.note || '',
                    platformType: s.platformType || 'other',
                    passwordStrength: s.passwordStrength,
                    // 保留原始时间与位置（含 3D 深度），尽量还原星图
                    createdAt: s.createdAt,
                    x: s.x,
                    y: s.y,
                    z: s.z
                };
            });
            return { items: items, errors: [] };
        } catch (e) {
            return { items: [], errors: ['无法解密 .starmap 文件：主密码不匹配或文件已损坏'] };
        }
    }

    // ---------- 明文 CSV 导出（带安全警告，由 UI 二次确认） ----------

    /**
     * 导出未加密 CSV（高危操作，调用方必须已二次确认）
     * @param {Function} getPlain 获取明文密码的函数 (starId) => string
     * @returns {string} CSV 文本
     */
    function exportPlainCSV(getPlain) {
        const lines = ['platform,account,password,note'];
        Stars.getAll().forEach(function (s) {
            const row = [s.platform, s.account, getPlain(s.id) || '', s.note || ''];
            // 字段含逗号/引号/换行时用引号包裹；
            // 防 Excel 公式注入：以 = + - @ 开头的字段加单引号前缀
            const escaped = row.map(function (f) {
                let str = String(f);
                if (/^[=+\-@]/.test(str)) str = "'" + str;
                if (/[",\n]/.test(str)) return '"' + str.replace(/"/g, '""') + '"';
                return str;
            });
            lines.push(escaped.join(','));
        });
        return lines.join('\n');
    }

    /**
     * 通用文件导入入口：根据文件名与内容自动识别格式
     * @param {string} filename 文件名
     * @param {string} text 文件文本内容
     * @param {CryptoKey} masterKey 主密钥（解析 .starmap 时需要）
     * @returns {Promise<{items: object[], errors: string[], format: string}>}
     */
    async function parseAny(filename, text, masterKey) {
        const lower = (filename || '').toLowerCase();
        // 优先按扩展名判断
        if (lower.endsWith('.starmap') || lower.endsWith('.json')) {
            let obj = null;
            try { obj = JSON.parse(text); } catch (e) { /* 不是合法 JSON，继续尝试 CSV */ }
            if (obj) {
                const fmt = detectJSONFormat(obj);
                if (fmt === 'starmap') {
                    const r = await parseStarmap(obj, masterKey);
                    r.format = 'starmap';
                    return r;
                }
                if (fmt === 'bitwarden') {
                    const r = parseBitwarden(obj);
                    r.format = 'bitwarden';
                    return r;
                }
                if (fmt === 'chrome') {
                    const r = parseChromeJSON(obj);
                    r.format = 'chrome';
                    return r;
                }
                return { items: [], errors: ['无法识别的 JSON 格式（支持 .starmap / Bitwarden / Chrome）'], format: 'unknown' };
            }
        }
        // 按 CSV 处理：先检测 Chrome 表头，否则按通用格式
        const firstLine = (text.split('\n')[0] || '').toLowerCase();
        if (firstLine.indexOf('username') !== -1 && (firstLine.indexOf('url') !== -1 || firstLine.indexOf('name') !== -1)) {
            const r = parseChromeCSV(text);
            r.format = 'chrome-csv';
            return r;
        }
        const r = parseGenericCSV(text);
        r.format = 'csv';
        return r;
    }

    // 暴露公开 API
    return {
        parseCSV: parseCSV,
        parseGenericCSV: parseGenericCSV,
        detectJSONFormat: detectJSONFormat,
        parseBitwarden: parseBitwarden,
        parseChromeCSV: parseChromeCSV,
        parseChromeJSON: parseChromeJSON,
        exportStarmap: exportStarmap,
        parseStarmap: parseStarmap,
        exportPlainCSV: exportPlainCSV,
        parseAny: parseAny
    };
})();
