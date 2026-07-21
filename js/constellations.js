/* ============================================================
 * constellations.js — 星座连线与重复密码检测（3D 适配版）
 * 全局命名空间：Constellations
 * 规则：相同「账号 + 明文密码」的星辰互为伴星，组成长度 >1 即星座
 * 说明：连线的 3D 投影与绘制已由 Cosmos 引擎接管，
 *       本模块专注于分组、统计与视图过滤逻辑
 * ============================================================ */
const Constellations = (function () {
    'use strict';

    /** groupKey → 星辰 id 数组（仅长度 >1 的星座组） */
    let groups = new Map();
    /** starId → groupKey 反查表 */
    let starGroup = new Map();
    /** starId → 明文密码（仅存在于内存，锁定时清空） */
    let plainCache = new Map();
    /** 当前激活（被点击星辰所属）的星座 key */
    let activeGroup = null;
    /** 视图模式：'all' 全部视图 / 'constellation' 星座视图 */
    let viewMode = 'all';

    /**
     * 重新解密全部星辰并构建星座分组
     * @param {Function} decryptFn 异步解密函数 (encryptedPayload) => Promise<明文>
     */
    async function rebuild(decryptFn) {
        groups = new Map();
        starGroup = new Map();
        plainCache = new Map();
        const all = Stars.getAll();
        // 先解密全部密码（失败则跳过该星辰的分组，但缓存空串占位）
        const tempGroups = new Map(); // groupKey → star[]
        for (let i = 0; i < all.length; i++) {
            const star = all[i];
            let plain = '';
            try {
                plain = await decryptFn(star.password);
            } catch (e) {
                plain = ''; // 解密失败不参与分组
            }
            plainCache.set(star.id, plain);
            if (!plain) continue;
            // 分组键：账号 + 明文密码的哈希（避免明文直接作为键长期驻留内存结构）
            const key = String(Stars.stringHash(star.account + plain));
            if (!tempGroups.has(key)) tempGroups.set(key, []);
            tempGroups.get(key).push(star);
        }
        // 组长度 >1 的才是真正的星座
        tempGroups.forEach(function (starArr, key) {
            if (starArr.length > 1) {
                groups.set(key, starArr.map(function (s) { return s.id; }));
                starArr.forEach(function (s) { starGroup.set(s.id, key); });
            }
        });
        // 若当前激活星座已不存在（成员被删/改），取消激活
        if (activeGroup && !groups.has(activeGroup)) activeGroup = null;
    }

    /** 获取某星辰的明文密码（来自内存缓存） */
    function getPlain(id) {
        return plainCache.has(id) ? plainCache.get(id) : null;
    }

    /** 获取星辰所属星座的 key（无伴星返回 null） */
    function getGroupOf(id) {
        return starGroup.has(id) ? starGroup.get(id) : null;
    }

    /** 获取某星辰的伴星列表（不含自身，返回星辰对象数组） */
    function getCompanions(id) {
        const key = getGroupOf(id);
        if (!key) return [];
        return groups.get(key)
            .filter(function (sid) { return sid !== id; })
            .map(function (sid) { return Stars.getById(sid); })
            .filter(Boolean);
    }

    /** 获取全部星座分组（供 Cosmos 绘制 3D 连线 / App 批量合并） */
    function getAllGroups() {
        const arr = [];
        groups.forEach(function (ids, key) { arr.push({ key: key, ids: ids }); });
        return arr;
    }

    /**
     * 星座统计
     * @returns {{constellationCount:number, companionCount:number}}
     * constellationCount 星座数量；companionCount 可合并的伴星总数
     * （每颗有伴星的星辰都计入，因为重复密码都可被合并）
     */
    function stats() {
        let companionCount = 0;
        groups.forEach(function (ids) { companionCount += ids.length; });
        return { constellationCount: groups.size, companionCount: companionCount };
    }

    /** 统计文案："发现 N 个星座，M 颗伴星可合并" */
    function statsText() {
        const s = stats();
        return '发现 ' + s.constellationCount + ' 个星座，' + s.companionCount + ' 颗伴星可合并';
    }

    /** 设置激活星座（点击星辰时调用） */
    function setActive(groupKey) {
        activeGroup = groupKey;
    }

    /** 获取当前激活星座 key */
    function getActive() {
        return activeGroup;
    }

    /** 切换/设置视图模式 */
    function setViewMode(mode) {
        viewMode = mode;
    }

    function getViewMode() {
        return viewMode;
    }

    /** 星座视图下应显示的星辰 id 集合（全部视图返回 null 表示不过滤） */
    function visibleIds() {
        if (viewMode !== 'constellation') return null;
        const ids = new Set();
        groups.forEach(function (arr) { arr.forEach(function (id) { ids.add(id); }); });
        return ids;
    }

    /** 锁定时清空内存中的明文与分组 */
    function clear() {
        groups = new Map();
        starGroup = new Map();
        plainCache = new Map();
        activeGroup = null;
    }

    // 暴露公开 API
    return {
        rebuild: rebuild,
        getPlain: getPlain,
        getGroupOf: getGroupOf,
        getCompanions: getCompanions,
        getAllGroups: getAllGroups,
        stats: stats,
        statsText: statsText,
        setActive: setActive,
        getActive: getActive,
        setViewMode: setViewMode,
        getViewMode: getViewMode,
        visibleIds: visibleIds,
        clear: clear
    };
})();
