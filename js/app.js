/* ============================================================
 * app.js — 主程序入口与全部 UI 逻辑
 * 全局命名空间：App
 * ============================================================ */
const App = (function () {
    'use strict';

    // ---------- 全局状态 ----------
    let masterKey = null;          // 主密钥（仅存内存）
    let masterSalt = null;         // 主盐（base64）
    let currentDetailId = null;    // 详情面板当前星辰 id
    let editingId = null;          // 编辑面板目标 id（null 表示新增）
    let searchQuery = '';          // 当前搜索词
    let maskTimer = null;          // 密码自动掩码计时器
    let contextStarId = null;      // 上下文菜单目标星辰 id
    let statusFadeTimer = null;    // 状态行自动淡出计时器

    // ---------- DOM 工具 ----------
    function $(id) { return document.getElementById(id); }

    /** 显示消息提示（2.5 秒自动消失） */
    let toastTimer = null;
    function toast(msg) {
        const el = $('toast');
        el.textContent = msg;
        el.classList.remove('hidden');
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 2500);
    }

    /** 复制文本到剪贴板（兼容降级方案） */
    async function copyText(text) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (e) {
            // 降级：临时 textarea + execCommand
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            let ok = false;
            try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
            document.body.removeChild(ta);
            return ok;
        }
    }

    let clipboardClearTimer = null;
    /**
     * 复制敏感文本（密码），30 秒后若剪贴板内容未变则自动清空
     * @param {string} text 明文密码
     */
    async function copySensitive(text) {
        const ok = await copyText(text);
        if (ok) {
            if (clipboardClearTimer) clearTimeout(clipboardClearTimer);
            clipboardClearTimer = setTimeout(async function () {
                try {
                    // 仅当剪贴板仍持有该密码时才清空，避免误清用户后续复制的内容
                    const cur = await navigator.clipboard.readText();
                    if (cur === text) await navigator.clipboard.writeText('');
                } catch (e) { /* 无读取权限则放弃，浏览器通常会自行管理 */ }
            }, 30000);
        }
        return ok;
    }

    /** 解密函数（供 Constellations 重建分组使用） */
    async function decryptFn(payload) {
        return VaultCrypto.decryptText(masterKey, payload);
    }

    // ---------- 星图刷新 ----------

    /**
     * 根据当前视图模式与搜索词，构建渲染列表并推送给 Cosmos
     */
    function refreshStarLayer() {
        const all = Stars.getAll();
        const visibleSet = Constellations.visibleIds(); // 星座视图过滤集合
        const q = searchQuery.trim().toLowerCase();
        const items = [];
        all.forEach(function (s) {
            const hidden = visibleSet ? !visibleSet.has(s.id) : false;
            // 搜索：不匹配者变暗（dim），有搜索词时完全无匹配才显示空状态
            let dim = false;
            if (q) {
                const hit = (s.platform && s.platform.toLowerCase().indexOf(q) !== -1) ||
                            (s.account && s.account.toLowerCase().indexOf(q) !== -1) ||
                            (s.note && s.note.toLowerCase().indexOf(q) !== -1);
                dim = !hit;
            }
            const v = Stars.visual(s.passwordStrength);
            items.push({
                id: s.id,
                x: s.x,
                y: s.y,
                z: s.z || 0, // 3D 深度坐标（旧数据兼容）
                platform: s.platform,
                strength: s.passwordStrength,
                color: Stars.PLATFORM_COLORS[s.platformType] || Stars.PLATFORM_COLORS.other,
                visual: v,
                dim: dim,
                hidden: hidden
            });
        });
        Cosmos.setStars(items);
        updateStatusbar();
        updateEmptyStates(q, visibleSet);
    }

    /** 更新空状态提示 */
    function updateEmptyStates(q, visibleSet) {
        const total = Stars.count();
        const visibleCount = visibleSet ? visibleSet.size : total;
        // 完全无星辰
        $('empty-state').classList.toggle('hidden', total !== 0);
        // 搜索无结果
        let anyMatch = false;
        if (q) {
            anyMatch = Stars.getAll().some(function (s) {
                return (s.platform && s.platform.toLowerCase().indexOf(q) !== -1) ||
                       (s.account && s.account.toLowerCase().indexOf(q) !== -1) ||
                       (s.note && s.note.toLowerCase().indexOf(q) !== -1);
            });
        }
        $('search-empty').classList.toggle('hidden', !(q && !anyMatch && total > 0));
    }

    /** 更新底部状态栏 */
    function updateStatusbar() {
        const st = Constellations.stats();
        $('status-stars').textContent = '星辰 ' + Stars.count();
        $('status-constellations').textContent = '星座 ' + st.constellationCount;
        $('settings-dedup').textContent = Constellations.statsText();
    }

    /** 相机变化时唤起状态行（交互时淡入） */
    function onViewChange(rotY, rotX, dist) {
        pokeStatus();
    }

    /** 状态行淡入，并重置 3 秒自动淡出计时 */
    function pokeStatus() {
        const el = $('status-mini');
        el.classList.remove('faded');
        if (statusFadeTimer) clearTimeout(statusFadeTimer);
        statusFadeTimer = setTimeout(function () {
            el.classList.add('faded');
        }, 3000);
    }

    /** 启动 fps 状态行定时刷新（每 500ms） */
    function startFpsMonitor() {
        setInterval(function () {
            $('status-fps').textContent = Cosmos.getFps() + ' fps';
        }, 500);
        pokeStatus(); // 初始显示，3 秒后自动淡出
    }

    /** 重建星座分组并刷新星图（数据变更后调用） */
    async function rebuildAndRefresh() {
        await Constellations.rebuild(decryptFn);
        refreshStarLayer();
    }

    // ---------- 面板管理 ----------

    const PANEL_IDS = ['detail-panel', 'edit-panel'];
    const MODAL_IDS = ['generator-modal', 'import-modal', 'export-modal', 'sync-modal', 'settings-modal'];

    function closePanels() {
        PANEL_IDS.forEach(function (id) { $(id).classList.add('hidden'); });
        currentDetailId = null;
        editingId = null;
        Cosmos.setSelected(null);
        Constellations.setActive(null);
    }

    function closeModals() {
        MODAL_IDS.forEach(function (id) { $(id).classList.add('hidden'); });
    }

    function closeAll() {
        closePanels();
        closeModals();
        hideContextMenu();
        hideOverflowMenu();
    }

    // ---------- 详情面板 ----------

    /** 打开星辰详情 */
    function openDetail(id) {
        const star = Stars.getById(id);
        if (!star) return;
        closePanels();
        currentDetailId = id;
        Cosmos.setSelected(id);
        // 激活所属星座
        Constellations.setActive(Constellations.getGroupOf(id));

        $('detail-platform').textContent = star.platform;
        $('detail-type').textContent = Stars.PLATFORM_NAMES[star.platformType] || '其他';
        // 平台色微染小光点（UI 中的平台色主展示位）
        const dotColor = Stars.PLATFORM_COLORS[star.platformType] || Stars.PLATFORM_COLORS.other;
        $('detail-dot').style.background = dotColor;
        $('detail-dot').style.color = dotColor; // box-shadow 使用 currentColor
        $('detail-account').textContent = star.account;
        $('detail-note').textContent = star.note || '（无备注）';
        // 强度条
        const fill = $('detail-strength-fill');
        fill.style.width = star.passwordStrength + '%';
        fill.style.background = strengthColor(star.passwordStrength);
        // 密码恢复掩码
        resetPasswordMask();
        // 伴星区
        renderCompanions(id);
        $('detail-panel').classList.remove('hidden');
        pokeStatus(); // 交互时唤起状态行
    }

    /** 强度颜色（去饱和极简色板）：弱淡红 / 中暖白 / 强灰绿 */
    function strengthColor(s) {
        if (s < 40) return 'rgba(255,120,120,0.8)';
        if (s < 70) return 'rgba(235,240,250,0.75)';
        return '#8ab0a0';
    }

    /** 密码显示恢复为掩码 */
    function resetPasswordMask() {
        if (maskTimer) { clearTimeout(maskTimer); maskTimer = null; }
        $('detail-password').textContent = '••••••••';
        $('detail-password').classList.add('password-mask');
        $('btn-toggle-password').textContent = '显示';
    }

    /** 切换密码显示/掩码（显示 3 秒后自动恢复掩码） */
    function togglePassword() {
        if (!currentDetailId) return;
        const el = $('detail-password');
        const isMasked = el.classList.contains('password-mask');
        if (isMasked) {
            const plain = Constellations.getPlain(currentDetailId) || '';
            el.textContent = plain || '（解密失败）';
            el.classList.remove('password-mask');
            $('btn-toggle-password').textContent = '隐藏';
            // 3 秒后自动恢复掩码
            if (maskTimer) clearTimeout(maskTimer);
            maskTimer = setTimeout(resetPasswordMask, 3000);
        } else {
            resetPasswordMask();
        }
    }

    /** 渲染伴星列表 */
    function renderCompanions(id) {
        const companions = Constellations.getCompanions(id);
        const section = $('companion-section');
        const list = $('companion-list');
        list.innerHTML = '';
        if (companions.length === 0) {
            section.classList.add('hidden');
            return;
        }
        section.classList.remove('hidden');
        $('companion-title').textContent = '此星有 ' + companions.length + ' 颗伴星（相同账号密码）';
        companions.forEach(function (c) {
            const li = document.createElement('li');
            const name = document.createElement('div');
            name.textContent = '✦ ' + c.platform;
            const acc = document.createElement('div');
            acc.className = 'comp-account';
            acc.textContent = c.account;
            li.appendChild(name);
            li.appendChild(acc);
            // 点击跳转：相机飞向该星辰并打开详情
            li.addEventListener('click', function () {
                Cosmos.flyToStar(c.x, c.y, c.z || 0, function () { openDetail(c.id); });
            });
            list.appendChild(li);
        });
    }

    /**
     * 湮灭式删除：先播放星辰收缩爆发动画，再移除数据
     * @param {string} id 星辰 id
     */
    async function annihilateStar(id) {
        const star = Stars.getById(id);
        if (!star) return;
        if (!confirm('确定删除「' + star.platform + ' / ' + star.account + '」这颗星辰吗？此操作不可恢复。')) return;
        // 湮灭粒子使用恒星色温（白/蓝白色调）
        const color = Stars.colorTemp(star.id);
        // 播放湮灭动画（收缩 → 爆发粒子）
        Cosmos.spawnAnnihilation(star.x, star.y, star.z || 0, color);
        closePanels();
        // 延迟移除数据，让收缩动画先播完
        setTimeout(async function () {
            await Stars.remove(id);
            await rebuildAndRefresh();
            toast('星辰已湮灭');
        }, 320);
    }

    /** 删除当前详情星辰 */
    function deleteCurrentStar() {
        if (currentDetailId) annihilateStar(currentDetailId);
    }

    /**
     * 超新星合并：伴星汇聚到主星并删除（保留主星）
     * @param {string} mainId 主星 id
     */
    function mergeCompanions(mainId) {
        const main = Stars.getById(mainId);
        const companions = Constellations.getCompanions(mainId);
        if (!main || companions.length === 0) return;
        if (!confirm('将 ' + companions.length + ' 颗伴星合并到「' + main.platform + '」？\n（相同账号密码的重复条目将被删除，仅保留此星）')) return;
        closePanels();
        Cosmos.spawnSupernova(main, companions, async function () {
            for (const c of companions) await Stars.remove(c.id);
            await rebuildAndRefresh();
            toast('☄ 超新星合并完成，' + companions.length + ' 颗伴星已汇聚');
            openDetail(mainId); // 重新打开主星详情
        });
    }

    /** 一键合并全部星座（每个星座保留第一颗星） */
    async function mergeAllConstellations() {
        const groups = Constellations.getAllGroups();
        if (groups.length === 0) { toast('没有发现可合并的星座'); return; }
        const st = Constellations.stats();
        if (!confirm('将合并全部 ' + st.constellationCount + ' 个星座（' + st.companionCount + ' 颗伴星），每个星座仅保留一颗星。继续？')) return;
        closeModals();
        let pending = groups.length;
        let removedCount = 0;
        groups.forEach(function (g) {
            const main = Stars.getById(g.ids[0]);
            const companions = g.ids.slice(1).map(function (cid) { return Stars.getById(cid); }).filter(Boolean);
            if (!main || companions.length === 0) {
                if (--pending === 0) finishMergeAll();
                return;
            }
            Cosmos.spawnSupernova(main, companions, async function () {
                for (const c of companions) { await Stars.remove(c.id); removedCount++; }
                if (--pending === 0) finishMergeAll();
            });
        });
        async function finishMergeAll() {
            await rebuildAndRefresh();
            toast('☄ 全部星座合并完成，消散 ' + removedCount + ' 颗伴星');
        }
    }

    // ---------- 添加 / 编辑面板 ----------

    /** 打开添加面板 */
    function openAdd() {
        closePanels();
        editingId = null;
        $('edit-title').textContent = '添加星辰';
        $('edit-platform').value = '';
        $('edit-account').value = '';
        $('edit-password').value = '';
        $('edit-note').value = '';
        $('edit-type').value = 'other';
        updateEditStrength();
        $('edit-panel').classList.remove('hidden');
        $('edit-platform').focus();
    }

    /** 打开编辑面板（载入现有数据） */
    async function openEdit(id) {
        const star = Stars.getById(id);
        if (!star) return;
        closePanels();
        editingId = id;
        $('edit-title').textContent = '编辑星辰';
        $('edit-platform').value = star.platform;
        $('edit-account').value = star.account;
        // 载入明文密码便于修改
        $('edit-password').value = Constellations.getPlain(id) || '';
        $('edit-note').value = star.note || '';
        $('edit-type').value = star.platformType || 'other';
        updateEditStrength();
        $('edit-panel').classList.remove('hidden');
    }

    /** 实时更新编辑面板强度条 */
    function updateEditStrength() {
        const pw = $('edit-password').value;
        const s = Stars.calcPasswordStrength(pw);
        const fill = $('edit-strength-fill');
        fill.style.width = s + '%';
        fill.style.background = strengthColor(s);
    }

    /** 保存星辰（新增或更新），带光球飞入动画 */
    async function saveStar() {
        const platform = $('edit-platform').value.trim();
        const account = $('edit-account').value.trim();
        const password = $('edit-password').value;
        const note = $('edit-note').value.trim();
        const platformType = $('edit-type').value;
        if (!platform || !account || !password) {
            toast('平台名、账号、密码均为必填');
            return;
        }
        const strength = Stars.calcPasswordStrength(password);
        const encrypted = await VaultCrypto.encryptText(masterKey, password);
        // 光球起点：保存按钮中心
        const btnRect = $('btn-edit-save').getBoundingClientRect();
        const startX = btnRect.left + btnRect.width / 2;
        const startY = btnRect.top + btnRect.height / 2;

        if (editingId) {
            // 更新现有星辰
            const star = await Stars.update(editingId, {
                platform: platform,
                account: account,
                password: encrypted,
                note: note,
                platformType: platformType,
                passwordStrength: strength
            });
            closePanels();
            // 诞生光束：从保存按钮射向星辰位置
            Cosmos.spawnBirthBeam(startX, startY, star.x, star.y, star.z || 0, null);
            await rebuildAndRefresh();
            toast('星辰已更新');
        } else {
            // 创建新星
            const star = await Stars.create({
                platform: platform,
                account: account,
                encryptedPassword: encrypted,
                note: note,
                platformType: platformType,
                passwordStrength: strength
            });
            closePanels();
            // 诞生光束：从保存按钮射向新星，落点膨胀亮起
            Cosmos.spawnBirthBeam(startX, startY, star.x, star.y, star.z || 0, null);
            await rebuildAndRefresh();
            // 相机飞向新星
            Cosmos.flyToStar(star.x, star.y, star.z || 0, null);
            toast('新星「' + platform + '」已点亮');
        }
    }

    // ---------- 密码生成器 ----------

    const GEN_SYMBOLS = '!@#$%^&*()-_=+[]{};:,.<>?';

    /** 生成随机密码 */
    function generatePassword() {
        const length = parseInt($('gen-length').value, 10);
        let charset = '';
        if ($('gen-upper').checked) charset += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
        if ($('gen-lower').checked) charset += 'abcdefghijklmnopqrstuvwxyz';
        if ($('gen-digit').checked) charset += '0123456789';
        if ($('gen-symbol').checked) charset += GEN_SYMBOLS;
        if (!charset) {
            $('gen-preview').textContent = '请至少勾选一种字符类型';
            return '';
        }
        const bytes = VaultCrypto.randomBytes(length);
        let pw = '';
        for (let i = 0; i < length; i++) {
            pw += charset[bytes[i] % charset.length];
        }
        $('gen-preview').textContent = pw;
        return pw;
    }

    function openGenerator() {
        $('generator-modal').classList.remove('hidden');
        generatePassword();
    }

    // ---------- 导入 ----------

    /** 待导入队列与冲突处理状态 */
    let importQueue = [];        // 待导入条目
    let importIndex = 0;         // 当前处理下标
    let importLogLines = [];     // 导入日志
    let importDoneCount = 0;     // 已成功导入数量
    let conflictAllAction = null;// 'overwrite' | 'skip' 批量决策

    function openImport() {
        closeModals();
        $('import-file').value = '';
        $('import-progress').classList.add('hidden');
        $('import-conflict').classList.add('hidden');
        $('import-log').classList.add('hidden');
        $('import-log').textContent = '';
        $('import-modal').classList.remove('hidden');
    }

    function appendImportLog(line) {
        importLogLines.push(line);
        const el = $('import-log');
        el.classList.remove('hidden');
        el.textContent = importLogLines.join('\n');
        el.scrollTop = el.scrollHeight;
    }

    /** 文件选择后解析并开始导入流程 */
    async function onImportFile() {
        const file = $('import-file').files[0];
        if (!file) return;
        // 防 DoS：限制导入文件大小（10MB 对密码库已绰绰有余）
        if (file.size > 10 * 1024 * 1024) {
            toast('文件过大（上限 10MB）');
            return;
        }
        const text = await file.text();
        const result = await ImportExport.parseAny(file.name, text, masterKey);
        importLogLines = [];
        (result.errors || []).forEach(appendImportLog);
        if (!result.items || result.items.length === 0) {
            appendImportLog('没有可导入的有效条目（识别格式：' + result.format + '）');
            return;
        }
        appendImportLog('识别格式：' + result.format + '，共 ' + result.items.length + ' 条，开始导入…');
        importQueue = result.items;
        importIndex = 0;
        importDoneCount = 0;
        conflictAllAction = null;
        $('import-progress').classList.remove('hidden');
        processImportNext();
    }

    /** 逐条处理导入队列（含冲突交互） */
    async function processImportNext() {
        if (importIndex >= importQueue.length) {
            // 全部完成
            $('import-progress').textContent = '导入完成：成功 ' + importDoneCount + ' 条';
            $('import-conflict').classList.add('hidden');
            appendImportLog('✔ 导入完成，共点亮 ' + importDoneCount + ' 颗星辰');
            await rebuildAndRefresh();
            return;
        }
        const item = importQueue[importIndex];
        $('import-progress').textContent = '导入中 (' + (importIndex + 1) + '/' + importQueue.length + ')：' + item.platform;
        // 冲突检测：相同 platform + account
        const existing = Stars.getAll().find(function (s) {
            return s.platform === item.platform && s.account === item.account;
        });
        if (existing) {
            if (conflictAllAction === 'skip') {
                appendImportLog('跳过（全部跳过）：' + item.platform + ' / ' + item.account);
                importIndex++;
                processImportNext();
                return;
            }
            if (conflictAllAction === 'overwrite') {
                await applyImportItem(item, 'overwrite', existing);
                importIndex++;
                processImportNext();
                return;
            }
            // 弹出冲突选择
            $('conflict-text').textContent =
                '冲突：「' + item.platform + ' / ' + item.account + '」已存在，请选择处理方式';
            $('import-conflict').classList.remove('hidden');
            return; // 等待用户点击，由按钮回调继续
        }
        await applyImportItem(item, 'create', null);
        importIndex++;
        processImportNext();
    }

    /**
     * 执行单条导入
     * @param {object} item 导入条目
     * @param {string} mode 'create' | 'overwrite' | 'rename'
     * @param {object|null} existing 冲突的现有星辰
     */
    async function applyImportItem(item, mode, existing) {
        let target = item;
        if (mode === 'rename') {
            // 重命名：账号后追加时间戳后缀
            target = Object.assign({}, item, { account: item.account + '#导入' + Date.now() % 100000 });
        }
        // starmap 条目自带加密密码与强度，无需重加密
        if (target.encryptedPassword) {
            if (mode === 'overwrite' && existing) {
                await Stars.update(existing.id, {
                    platform: target.platform,
                    account: target.account,
                    password: target.encryptedPassword,
                    note: target.note,
                    platformType: target.platformType,
                    passwordStrength: target.passwordStrength || 0
                });
            } else {
                // 直接写入（保留原始坐标）
                const now = Date.now();
                const star = {
                    id: Stars.uuid(),
                    platform: target.platform,
                    account: target.account,
                    password: target.encryptedPassword,
                    note: target.note || '',
                    platformType: target.platformType || 'other',
                    passwordStrength: target.passwordStrength || 0,
                    createdAt: target.createdAt || now,
                    updatedAt: now,
                    x: (typeof target.x === 'number') ? target.x : 0,
                    y: (typeof target.y === 'number') ? target.y : 0,
                    z: (typeof target.z === 'number') ? target.z : 0
                };
                if (star.x === 0 && star.y === 0 && star.z === 0) {
                    const pos = Stars.getStarPosition(star.platform, star.account, Stars.count());
                    star.x = pos.x;
                    star.y = pos.y;
                    star.z = pos.z;
                }
                await DB.addStar(star);
                await DB.logSync({ starId: star.id, action: 'add', time: now, updatedAt: now });
                await Stars.load(); // 重新载入内存列表
                spawnImportMeteor(star);
            }
            importDoneCount++;
            return;
        }
        // 明文条目：需加密
        const strength = Stars.calcPasswordStrength(target.password || '');
        const encrypted = await VaultCrypto.encryptText(masterKey, target.password || '');
        if (mode === 'overwrite' && existing) {
            await Stars.update(existing.id, {
                password: encrypted,
                note: target.note,
                platformType: target.platformType || existing.platformType,
                passwordStrength: strength
            });
        } else {
            const star = await Stars.create({
                platform: target.platform,
                account: target.account,
                encryptedPassword: encrypted,
                note: target.note || '',
                platformType: target.platformType || 'other',
                passwordStrength: strength
            });
            spawnImportMeteor(star);
        }
        importDoneCount++;
    }

    /** 导入流星动画：从星系边缘飞入 3D 目标位置 */
    function spawnImportMeteor(star) {
        Cosmos.spawnMeteor(star.x, star.y, star.z || 0, null);
    }

    /** 冲突按钮回调 */
    async function onConflictDecision(action) {
        const item = importQueue[importIndex];
        const existing = Stars.getAll().find(function (s) {
            return s.platform === item.platform && s.account === item.account;
        });
        $('import-conflict').classList.add('hidden');
        if (action === 'all-skip') {
            conflictAllAction = 'skip';
            appendImportLog('跳过：' + item.platform + ' / ' + item.account);
        } else if (action === 'all-overwrite') {
            conflictAllAction = 'overwrite';
            await applyImportItem(item, 'overwrite', existing);
        } else if (action === 'skip') {
            appendImportLog('跳过：' + item.platform + ' / ' + item.account);
        } else {
            await applyImportItem(item, action, existing);
        }
        importIndex++;
        processImportNext();
    }

    // ---------- 导出 ----------

    function openExport() {
        closeModals();
        $('export-warning').classList.add('hidden');
        $('export-modal').classList.remove('hidden');
    }

    /** 触发浏览器下载 */
    function downloadText(filename, text, mime) {
        const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }

    async function doExportStarmap() {
        const text = await ImportExport.exportStarmap(masterKey, masterSalt);
        downloadText('stellar-vault-backup.starmap', text, 'application/json');
        toast('已导出加密 .starmap 备份');
        closeModals();
    }

    function doExportPlainCSV() {
        const csv = ImportExport.exportPlainCSV(function (id) { return Constellations.getPlain(id); });
        downloadText('stellar-vault-PLAINTEXT.csv', csv, 'text/csv;charset=utf-8');
        toast('已导出明文 CSV，请妥善保管并尽快删除');
        closeModals();
    }

    // ---------- 同步 ----------

    function openSync() {
        closeModals();
        $('sync-result').classList.add('hidden');
        // 默认生成随机口令方便用户
        if (!$('sync-passphrase').value) {
            $('sync-passphrase').value = Sync.generatePassphrase();
        }
        $('sync-modal').classList.remove('hidden');
    }

    /** 同步标签页切换 */
    function switchSyncTab(tab) {
        ['send', 'receive', 'relay'].forEach(function (t) {
            $('sync-tab-' + t).classList.toggle('active', t === tab);
            $('sync-pane-' + t).classList.toggle('hidden', t !== tab);
        });
    }

    /** 生成同步包（虫洞动画） */
    async function createSyncPackage() {
        const pass = $('sync-passphrase').value.trim();
        if (!pass) { toast('请先输入或生成临时口令'); return; }
        Cosmos.showWormhole();
        try {
            const result = await Sync.createPackage(pass);
            $('sync-package-out').value = result.text;
            Cosmos.hideWormhole(true); // 完成：虫洞收缩并爆发光环
            toast('同步包已生成（' + result.count + ' 条差异条目）');
        } catch (e) {
            Cosmos.hideWormhole(false);
            toast('生成失败：' + e.message);
        }
    }

    /** 应用同步包（虫洞动画） */
    async function applySyncPackage() {
        const text = $('sync-package-in').value.trim();
        const pass = $('sync-passphrase-in').value.trim();
        if (!text) { toast('请粘贴同步包文本'); return; }
        if (!pass) { toast('请输入临时口令'); return; }
        Cosmos.showWormhole();
        try {
            const result = await Sync.applyPackage(text, pass, masterKey);
            Cosmos.hideWormhole(true);
            const el = $('sync-result');
            el.classList.remove('hidden');
            let msg = '合并完成：新增 ' + result.added + '，更新 ' + result.updated +
                      '，删除 ' + result.deleted + '，跳过 ' + result.skipped;
            if (result.conflicts.length > 0) {
                msg += '\n⚠ 发现 ' + result.conflicts.length + ' 条冲突（id 与时间相同但内容不同）：\n' +
                       result.conflicts.join('\n');
            }
            el.textContent = msg;
            await Stars.load();
            await rebuildAndRefresh();
        } catch (e) {
            Cosmos.hideWormhole(false);
            toast('导入失败：' + e.message);
        }
    }

    /** 中继：连接并接收 */
    async function relayConnect() {
        const url = $('sync-relay-url').value.trim();
        const room = $('sync-relay-room').value.trim();
        if (!url || !room) { toast('请填写中继地址与房间名'); return; }
        const status = $('relay-status');
        try {
            await Sync.connectRelay(url, room);
            status.classList.remove('hidden');
            status.textContent = '已连接中继，等待对端发送同步包…';
            $('btn-relay-send').disabled = false;
            // 收到同步包后提示用户输入口令
            Sync.onRelayMessage(async function (packageText) {
                const pass = prompt('收到同步包！请输入对端告知的临时口令：');
                if (!pass) return;
                Cosmos.showWormhole();
                try {
                    const result = await Sync.applyPackage(packageText, pass, masterKey);
                    Cosmos.hideWormhole(true);
                    status.textContent = '合并完成：新增 ' + result.added + '，更新 ' + result.updated +
                                         '，删除 ' + result.deleted + '，跳过 ' + result.skipped;
                    await Stars.load();
                    await rebuildAndRefresh();
                } catch (e) {
                    Cosmos.hideWormhole(false);
                    status.textContent = '合并失败：' + e.message;
                }
            });
        } catch (e) {
            status.classList.remove('hidden');
            status.textContent = '连接失败：' + e.message;
        }
    }

    /** 中继：发送当前同步包 */
    async function relaySend() {
        const room = $('sync-relay-room').value.trim();
        const pass = $('sync-passphrase').value.trim() || Sync.generatePassphrase();
        $('sync-passphrase').value = pass;
        try {
            Cosmos.showWormhole();
            const result = await Sync.createPackage(pass);
            Sync.relaySend(room, result.text);
            Cosmos.hideWormhole(true);
            toast('已通过中继发送（口令：' + pass + '，请告知对端）');
        } catch (e) {
            Cosmos.hideWormhole(false);
            toast('发送失败：' + e.message);
        }
    }

    // ---------- 上下文菜单（移动端长按） ----------

    function showContextMenu(starId, x, y) {
        contextStarId = starId;
        const menu = $('context-menu');
        menu.classList.remove('hidden');
        // 防止菜单超出屏幕
        const rect = menu.getBoundingClientRect();
        menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
        menu.style.top = Math.min(y, window.innerHeight - rect.height - 8) + 'px';
    }

    function hideContextMenu() {
        $('context-menu').classList.add('hidden');
        contextStarId = null;
    }

    /** 关闭溢出菜单 */
    function hideOverflowMenu() {
        $('overflow-menu').classList.add('hidden');
    }

    // ---------- 锁定 / 解锁 ----------

    /** 锁定：清空内存密钥与明文缓存，回到锁屏 */
    function lock() {
        masterKey = null;
        Constellations.clear();
        closeAll();
        Sync.disconnectRelay();
        $('lock-password').value = '';
        $('lock-error').classList.add('hidden');
        $('lock-unlock').classList.remove('hidden');
        $('lock-setup').classList.add('hidden');
        $('lock-screen').classList.remove('hidden');
    }

    /** 解锁已有库 */
    async function unlock() {
        const pw = $('lock-password').value;
        if (!pw) return;
        const salt = await DB.getMeta('salt');
        const verifier = await DB.getMeta('verifier');
        const key = await VaultCrypto.deriveKey(pw, salt);
        const ok = await VaultCrypto.verifyKey(key, verifier);
        if (!ok) {
            // 错误：显示提示并震动
            $('lock-error').classList.remove('hidden');
            const box = document.querySelector('.lock-box');
            box.classList.remove('shake');
            void box.offsetWidth; // 强制重排以重启动画
            box.classList.add('shake');
            return;
        }
        masterKey = key;
        masterSalt = salt;
        await enterApp();
    }

    /** 首次设置主密码 */
    async function setup() {
        const pw1 = $('setup-password').value;
        const pw2 = $('setup-password2').value;
        const err = $('setup-error');
        if (pw1.length < 4) {
            err.textContent = '主密码至少 4 位（建议更长）';
            err.classList.remove('hidden');
            return;
        }
        if (pw1 !== pw2) {
            err.textContent = '两次输入的主密码不一致';
            err.classList.remove('hidden');
            return;
        }
        err.classList.add('hidden');
        const salt = VaultCrypto.generateSalt();
        const key = await VaultCrypto.deriveKey(pw1, salt);
        const verifier = await VaultCrypto.createVerifier(key);
        await DB.setMeta('salt', salt);
        await DB.setMeta('verifier', verifier);
        masterKey = key;
        masterSalt = salt;
        await enterApp();
    }

    /** 解锁成功，进入主界面 */
    async function enterApp() {
        $('lock-screen').classList.add('hidden');
        await Stars.load();
        await rebuildAndRefresh();
        // 首次进入复位相机到星图中心
        Cosmos.resetView(null);
    }

    /** 初始化锁屏界面（判断是否有已有库） */
    async function initLockScreen() {
        const salt = await DB.getMeta('salt');
        if (salt) {
            $('lock-unlock').classList.remove('hidden');
            $('lock-password').focus();
        } else {
            $('lock-setup').classList.remove('hidden');
            $('setup-password').focus();
        }
    }

    // ---------- 视图切换 ----------

    function setViewMode(mode) {
        Constellations.setViewMode(mode);
        $('view-all').classList.toggle('active', mode === 'all');
        $('view-constellation').classList.toggle('active', mode === 'constellation');
        refreshStarLayer();
        // 星座视图下飞向第一个星座
        if (mode === 'constellation') {
            const st = Constellations.stats();
            if (st.constellationCount > 0) {
                const first = Stars.getAll().find(function (s) { return Constellations.getGroupOf(s.id); });
                if (first) Cosmos.focusStars([first.id].concat(Constellations.getCompanions(first.id).map(function (c) { return c.id; })));
            } else {
                toast('还没有星座——不同平台使用相同账号密码即可连成星座');
            }
        }
    }

    // ---------- 事件绑定 ----------

    function bindEvents() {
        // ----- Cosmos 交互回调 -----
        Cosmos.on('onStarClick', function (id) { openDetail(id); });
        Cosmos.on('onCanvasClick', function () { closePanels(); hideContextMenu(); });
        Cosmos.on('onViewChange', onViewChange);
        Cosmos.on('onStarLongPress', function (id, x, y) { showContextMenu(id, x, y); });

        // ----- 工具栏与溢出菜单 -----
        $('btn-add').addEventListener('click', function () { hideOverflowMenu(); openAdd(); });
        // 溢出菜单开关
        $('btn-overflow').addEventListener('click', function (e) {
            e.stopPropagation();
            $('overflow-menu').classList.toggle('hidden');
        });
        // 点击菜单外区域关闭
        document.addEventListener('pointerdown', function (e) {
            const menu = $('overflow-menu');
            if (!menu.classList.contains('hidden') && !menu.contains(e.target) && e.target !== $('btn-overflow')) {
                hideOverflowMenu();
            }
        });
        $('btn-import').addEventListener('click', function () { hideOverflowMenu(); openImport(); });
        $('btn-export').addEventListener('click', function () { hideOverflowMenu(); openExport(); });
        $('btn-sync').addEventListener('click', function () { hideOverflowMenu(); openSync(); });
        $('btn-settings').addEventListener('click', function () {
            hideOverflowMenu();
            closeModals();
            updateStatusbar();
            $('settings-modal').classList.remove('hidden');
        });
        // 溢出菜单：合并伴星（全部星座去重）
        $('btn-menu-merge-all').addEventListener('click', function () {
            hideOverflowMenu();
            mergeAllConstellations();
        });
        // 溢出菜单：立即锁定
        $('btn-menu-lock').addEventListener('click', function () {
            hideOverflowMenu();
            lock();
        });
        $('search-input').addEventListener('input', function () {
            searchQuery = $('search-input').value;
            refreshStarLayer();
        });

        // ----- 视图切换 -----
        $('view-all').addEventListener('click', function () { setViewMode('all'); });
        $('view-constellation').addEventListener('click', function () { setViewMode('constellation'); });

        // ----- 详情面板 -----
        $('detail-close').addEventListener('click', closePanels);
        $('btn-copy-account').addEventListener('click', async function () {
            if (await copyText($('detail-account').textContent)) toast('账号已复制');
        });
        $('btn-copy-password').addEventListener('click', async function () {
            if (!currentDetailId) return;
            const plain = Constellations.getPlain(currentDetailId);
            if (plain && await copySensitive(plain)) toast("密码已复制，30 秒后自动清空剪贴板");
        });
        $('btn-toggle-password').addEventListener('click', togglePassword);
        $('btn-detail-edit').addEventListener('click', function () {
            if (currentDetailId) openEdit(currentDetailId);
        });
        $('btn-detail-delete').addEventListener('click', deleteCurrentStar);

        // ----- 编辑面板 -----
        $('edit-close').addEventListener('click', closePanels);
        $('btn-edit-cancel').addEventListener('click', closePanels);
        $('btn-edit-save').addEventListener('click', saveStar);
        $('edit-password').addEventListener('input', updateEditStrength);
        $('btn-gen-password').addEventListener('click', openGenerator);

        // ----- 密码生成器 -----
        $('gen-length').addEventListener('input', function () {
            $('gen-length-value').textContent = $('gen-length').value;
            generatePassword();
        });
        ['gen-upper', 'gen-lower', 'gen-digit', 'gen-symbol'].forEach(function (id) {
            $(id).addEventListener('change', generatePassword);
        });
        $('btn-gen-refresh').addEventListener('click', generatePassword);
        $('btn-gen-use').addEventListener('click', function () {
            const pw = generatePassword() || $('gen-preview').textContent;
            if (pw && pw.indexOf('请') !== 0) {
                $('edit-password').value = pw;
                updateEditStrength();
                $('generator-modal').classList.add('hidden');
            }
        });
        $('btn-gen-close').addEventListener('click', function () {
            $('generator-modal').classList.add('hidden');
        });

        // ----- 导入 -----
        $('import-file').addEventListener('change', onImportFile);
        $('btn-import-close').addEventListener('click', function () { $('import-modal').classList.add('hidden'); });
        $('btn-conflict-overwrite').addEventListener('click', function () { onConflictDecision('overwrite'); });
        $('btn-conflict-skip').addEventListener('click', function () { onConflictDecision('skip'); });
        $('btn-conflict-rename').addEventListener('click', function () { onConflictDecision('rename'); });
        $('btn-conflict-all-overwrite').addEventListener('click', function () { onConflictDecision('all-overwrite'); });
        $('btn-conflict-all-skip').addEventListener('click', function () { onConflictDecision('all-skip'); });

        // ----- 导出 -----
        $('btn-export-starmap').addEventListener('click', doExportStarmap);
        $('btn-export-csv').addEventListener('click', function () {
            // 第一次点击：显示醒目警告，二次确认
            $('export-warning').classList.remove('hidden');
        });
        $('btn-export-csv-confirm').addEventListener('click', doExportPlainCSV);
        $('btn-export-csv-cancel').addEventListener('click', function () {
            $('export-warning').classList.add('hidden');
        });
        $('btn-export-close').addEventListener('click', function () { $('export-modal').classList.add('hidden'); });

        // ----- 同步 -----
        $('btn-sync-close').addEventListener('click', function () { $('sync-modal').classList.add('hidden'); });
        $('sync-tab-send').addEventListener('click', function () { switchSyncTab('send'); });
        $('sync-tab-receive').addEventListener('click', function () { switchSyncTab('receive'); });
        $('sync-tab-relay').addEventListener('click', function () { switchSyncTab('relay'); });
        $('btn-sync-gen-pass').addEventListener('click', function () {
            $('sync-passphrase').value = Sync.generatePassphrase();
        });
        $('btn-sync-create').addEventListener('click', createSyncPackage);
        $('btn-sync-copy').addEventListener('click', async function () {
            const text = $('sync-package-out').value;
            if (text && await copyText(text)) toast('同步包已复制');
        });
        $('btn-sync-apply').addEventListener('click', applySyncPackage);
        $('btn-relay-connect').addEventListener('click', relayConnect);
        $('btn-relay-send').addEventListener('click', relaySend);

        // ----- 设置 -----
        $('btn-settings-close').addEventListener('click', function () { $('settings-modal').classList.add('hidden'); });
        $('btn-lock').addEventListener('click', lock);
        $('btn-reset-view').addEventListener('click', function () {
            closeModals();
            Cosmos.resetView(null);
        });
        // 性能模式切换（持久化到 meta）
        $('perf-mode').addEventListener('change', async function () {
            const mode = $('perf-mode').value;
            Cosmos.setPerfMode(mode);
            await DB.setMeta('perfMode', mode);
            toast('性能模式：' + $('perf-mode').selectedOptions[0].textContent);
        });
        // 超新星合并入口
        $('btn-merge-companions').addEventListener('click', function () {
            if (currentDetailId) mergeCompanions(currentDetailId);
        });
        $('btn-merge-all').addEventListener('click', mergeAllConstellations);

        // ----- 上下文菜单 -----
        $('ctx-view').addEventListener('click', function () {
            if (contextStarId) openDetail(contextStarId);
            hideContextMenu();
        });
        $('ctx-copy-password').addEventListener('click', async function () {
            if (contextStarId) {
                const plain = Constellations.getPlain(contextStarId);
                if (plain && await copySensitive(plain)) toast("密码已复制，30 秒后自动清空剪贴板");
            }
            hideContextMenu();
        });
        $('ctx-delete').addEventListener('click', function () {
            if (contextStarId) annihilateStar(contextStarId);
            hideContextMenu();
        });
        // 点击其他地方关闭上下文菜单
        document.addEventListener('pointerdown', function (e) {
            const menu = $('context-menu');
            if (!menu.classList.contains('hidden') && !menu.contains(e.target)) hideContextMenu();
        });

        // ----- 锁屏 -----
        $('btn-unlock').addEventListener('click', unlock);
        $('lock-password').addEventListener('keydown', function (e) {
            if (e.key === 'Enter') unlock();
        });
        $('btn-setup').addEventListener('click', setup);
        $('setup-password2').addEventListener('keydown', function (e) {
            if (e.key === 'Enter') setup();
        });

        // ----- 键盘快捷键 -----
        document.addEventListener('keydown', function (e) {
            // 锁屏时不响应快捷键
            if (!$('lock-screen').classList.contains('hidden')) return;
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
                e.preventDefault();
                $('search-input').focus();
                $('search-input').select();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
                e.preventDefault();
                openAdd();
            } else if (e.key === 'Escape') {
                closeAll();
            }
        });
    }

    // ---------- 启动 ----------

    /** 注册 Service Worker（PWA 离线支持，file:// 下静默跳过） */
    function registerServiceWorker() {
        if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
            navigator.serviceWorker.register('sw.js').catch(function (err) {
                console.warn('Service Worker 注册失败：', err);
            });
        }
    }

    async function boot() {
        // 检查安全上下文（crypto.subtle 依赖）
        if (!window.crypto || !window.crypto.subtle) {
            document.querySelector('.lock-box').innerHTML =
                '<div class="lock-brand">✦ 星辰密码本</div>' +
                '<div class="lock-warning" style="margin-top:16px">⚠ 当前环境不支持 Web Crypto API。<br>' +
                '请通过 <b>http://localhost</b> 或 <b>https://</b> 访问本应用<br>' +
                '（例如运行 python -m http.server 后访问 http://localhost:8000）。</div>';
            return;
        }
        await DB.init();
        Cosmos.init($('cosmos-container'));
        // 恢复用户保存的性能模式
        const savedPerf = await DB.getMeta('perfMode');
        if (savedPerf) {
            Cosmos.setPerfMode(savedPerf);
            $('perf-mode').value = savedPerf;
        }
        bindEvents();
        startFpsMonitor();
        registerServiceWorker();
        await initLockScreen();
    }

    // DOM 就绪后启动
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }

    // 暴露少量调试/外部接口
    return {
        lock: lock,
        toast: toast
    };
})();
