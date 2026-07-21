/* ============================================================
 * stars.js — 星辰数据模型、位置计算与密码强度评估
 * 全局命名空间：Stars
 * ============================================================ */
const Stars = (function () {
    'use strict';

    /** 平台类型 → 颜色映射（去饱和色板，主要用于 UI 标记与星辰极淡外晕） */
    const PLATFORM_COLORS = {
        work: '#7a9cc4',          // 办公：灰蓝
        social: '#9a92b8',        // 社交：灰紫
        finance: '#b8a888',       // 金融：灰金
        entertainment: '#b88a8a', // 娱乐：灰红
        shopping: '#8ab0a0',      // 购物：灰绿
        other: '#8890a0'          // 其他：冷灰
    };

    /** 平台类型 → 中文名映射 */
    const PLATFORM_NAMES = {
        work: '办公',
        social: '社交',
        finance: '金融',
        entertainment: '娱乐',
        shopping: '购物',
        other: '其他'
    };

    /** 内存中的星辰列表（加密态，明文凭据只存在于 Constellations 缓存） */
    let list = [];

    /**
     * 自实现字符串哈希（FNV-1a 变体，输出非负 32 位整数）
     * 用于星辰位置的确定性计算
     */
    function stringHash(str) {
        let hash = 2166136261; // FNV 偏移基数
        for (let i = 0; i < str.length; i++) {
            hash ^= str.charCodeAt(i);
            // 乘以 FNV 素数（用位运算模拟 32 位乘法）
            hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
        }
        return hash >>> 0;
    }

    /**
     * 自实现 UUID v4（使用密码学安全随机数）
     */
    function uuid() {
        const bytes = VaultCrypto.randomBytes(16);
        // 设置版本号（4）与变体位
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = [];
        for (let i = 0; i < 16; i++) {
            hex.push(bytes[i].toString(16).padStart(2, '0'));
        }
        return hex[0] + hex[1] + hex[2] + hex[3] + '-' +
               hex[4] + hex[5] + '-' + hex[6] + hex[7] + '-' +
               hex[8] + hex[9] + '-' + hex[10] + hex[11] + hex[12] + hex[13] + hex[14] + hex[15];
    }

    /**
     * 星辰逻辑坐标计算（确定性 3D 算法，渲染时由相机投影到屏幕）
     * 同一 platform+account 永远得到相同角度，index 决定圈层半径；
     * z 由另一组哈希派生（-200 ~ +200），同平台星辰保持聚集特性
     */
    function getStarPosition(platform, account, index) {
        const baseHash = stringHash(platform + account);
        const angle = ((baseHash % 360) / 360) * Math.PI * 2;
        const radius = 150 + (index * 40) + (baseHash % 100);
        // z 轴深度：用不同拼接顺序得到独立哈希，映射到 -200 ~ +200
        const depthHash = stringHash(account + '|' + platform);
        const z = (depthHash % 400) - 200;
        return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, z: z };
    }

    /**
     * 密码强度评估（0-100）
     * 长度 <8 基础 20；8-12 基础 40；>12 基础 60；
     * 含大写 +10、小写 +10、数字 +10、符号 +10；上限 100
     */
    function calcPasswordStrength(password) {
        if (!password) return 0;
        let score = 0;
        const len = password.length;
        if (len < 8) score = 20;
        else if (len <= 12) score = 40;
        else score = 60;
        if (/[A-Z]/.test(password)) score += 10;                 // 大写字母
        if (/[a-z]/.test(password)) score += 10;                 // 小写字母
        if (/[0-9]/.test(password)) score += 10;                 // 数字
        if (/[^A-Za-z0-9]/.test(password)) score += 10;          // 符号
        return Math.min(100, score);
    }

    /**
     * 强度 → 视觉参数映射
     * 核心半径 2-6px；亮度 0.3-1.0；强度 >80 时出现细腻衍射十字光芒
     */
    function visual(strength) {
        const s = Math.max(0, Math.min(100, strength || 0));
        return {
            coreRadius: 2 + (s / 100) * 4,          // 白色核心半径
            brightness: 0.3 + (s / 100) * 0.7,      // 整体亮度
            hasFlare: s > 80,                        // 仅高强度有衍射十字（细、淡）
            flareLength: 10                          // 光芒长度（px，细长型）
        };
    }

    /**
     * 由星辰 id 哈希决定色温（真实恒星色温差异）
     * @returns {string} 核心色调：大部分蓝白/白，少数暖黄
     */
    function colorTemp(id) {
        const h = stringHash(String(id));
        const r = h % 100;
        if (r < 55) return '#ffffff'; // 55% 纯白
        if (r < 85) return '#cdd8ff'; // 30% 蓝白
        if (r < 95) return '#ffe8c8'; // 10% 暖黄
        return '#ffc890';             // 5% 暖橙
    }

    /** 从 IndexedDB 加载全部星辰到内存 */
    async function load() {
        list = await DB.getAllStars();
        // 按创建时间排序，保证渲染顺序稳定
        list.sort(function (a, b) { return a.createdAt - b.createdAt; });
        return list;
    }

    /**
     * 创建一颗新星（调用方需先加密好密码）
     * @param {object} data {platform, account, encryptedPassword, note, platformType, passwordStrength}
     */
    async function create(data) {
        const now = Date.now();
        // 以当前星辰数量作为圈层 index，保证新星位于更外圈
        const pos = getStarPosition(data.platform, data.account, list.length);
        const star = {
            id: uuid(),
            platform: data.platform,
            account: data.account,
            password: data.encryptedPassword, // 加密后的 base64 串
            note: data.note || '',
            platformType: data.platformType || 'other',
            passwordStrength: data.passwordStrength || 0,
            createdAt: now,
            updatedAt: now,
            x: pos.x, // 缓存逻辑坐标
            y: pos.y,
            z: pos.z  // 缓存 3D 深度坐标
        };
        await DB.addStar(star);
        await DB.logSync({ starId: star.id, action: 'add', time: now, updatedAt: now });
        list.push(star);
        return star;
    }

    /** 更新星辰并刷新内存缓存 */
    async function update(id, updates) {
        updates.updatedAt = Date.now();
        const merged = await DB.updateStar(id, updates);
        await DB.logSync({ starId: id, action: 'update', time: merged.updatedAt, updatedAt: merged.updatedAt });
        const idx = list.findIndex(function (s) { return s.id === id; });
        if (idx !== -1) list[idx] = merged;
        return merged;
    }

    /** 删除星辰并从内存移除 */
    async function remove(id) {
        await DB.deleteStar(id);
        const now = Date.now();
        await DB.logSync({ starId: id, action: 'delete', time: now, updatedAt: now });
        list = list.filter(function (s) { return s.id !== id; });
    }

    /** 根据 id 查找内存中的星辰 */
    function getById(id) {
        return list.find(function (s) { return s.id === id; }) || null;
    }

    /** 获取内存星辰列表 */
    function getAll() {
        return list;
    }

    /** 星辰数量 */
    function count() {
        return list.length;
    }

    // 暴露公开 API
    return {
        PLATFORM_COLORS: PLATFORM_COLORS,
        PLATFORM_NAMES: PLATFORM_NAMES,
        colorTemp: colorTemp,
        stringHash: stringHash,
        uuid: uuid,
        getStarPosition: getStarPosition,
        calcPasswordStrength: calcPasswordStrength,
        visual: visual,
        load: load,
        create: create,
        update: update,
        remove: remove,
        getById: getById,
        getAll: getAll,
        count: count
    };
})();
