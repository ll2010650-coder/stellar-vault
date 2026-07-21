/* ============================================================
 * db.js — IndexedDB 封装模块
 * 全局命名空间：DB
 * 数据库：StellarVaultDB 版本 1
 * 对象存储：meta（键值对）、stars（星辰数据）、syncLog（同步日志）
 * ============================================================ */
const DB = (function () {
    'use strict';

    const DB_NAME = 'StellarVaultDB'; // 数据库名
    const DB_VERSION = 1;             // 数据库版本
    let db = null;                    // 数据库连接句柄

    /** 将 IDBRequest 包装为 Promise */
    function wrap(request) {
        return new Promise(function (resolve, reject) {
            request.onsuccess = function () { resolve(request.result); };
            request.onerror = function () { reject(request.error); };
        });
    }

    /** 获取一个对象存储句柄 */
    function store(name, mode) {
        const tx = db.transaction(name, mode || 'readonly');
        return tx.objectStore(name);
    }

    /** 初始化数据库，创建对象存储与索引 */
    function init() {
        return new Promise(function (resolve, reject) {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = function (event) {
                const database = event.target.result;
                // meta：键值存储（盐、验证器、视图偏好等）
                if (!database.objectStoreNames.contains('meta')) {
                    database.createObjectStore('meta', { keyPath: 'key' });
                }
                // stars：星辰数据，主键 id，三个索引
                if (!database.objectStoreNames.contains('stars')) {
                    const starStore = database.createObjectStore('stars', { keyPath: 'id' });
                    starStore.createIndex('byPlatform', 'platform', { unique: false });
                    starStore.createIndex('byAccount', 'account', { unique: false });
                    starStore.createIndex('byUpdatedAt', 'updatedAt', { unique: false });
                }
                // syncLog：同步变更日志，自增主键
                if (!database.objectStoreNames.contains('syncLog')) {
                    const logStore = database.createObjectStore('syncLog', { keyPath: 'seq', autoIncrement: true });
                    logStore.createIndex('byTime', 'time', { unique: false });
                }
            };
            request.onsuccess = function (event) {
                db = event.target.result;
                resolve();
            };
            request.onerror = function () { reject(request.error); };
        });
    }

    /** 写入 meta 键值 */
    async function setMeta(key, value) {
        return wrap(store('meta', 'readwrite').put({ key: key, value: value }));
    }

    /** 读取 meta 键值，不存在时返回 undefined */
    async function getMeta(key) {
        const record = await wrap(store('meta').get(key));
        return record ? record.value : undefined;
    }

    /** 新增星辰 */
    async function addStar(star) {
        return wrap(store('stars', 'readwrite').add(star));
    }

    /** 更新星辰（先读旧记录，合并 updates 后写回） */
    async function updateStar(id, updates) {
        const starStore = store('stars', 'readwrite');
        const old = await wrap(starStore.get(id));
        if (!old) throw new Error('星辰不存在: ' + id);
        const merged = Object.assign({}, old, updates, { id: id });
        await wrap(starStore.put(merged));
        return merged;
    }

    /** 删除星辰 */
    async function deleteStar(id) {
        return wrap(store('stars', 'readwrite').delete(id));
    }

    /** 获取全部星辰 */
    async function getAllStars() {
        return wrap(store('stars').getAll());
    }

    /** 根据 id 获取单颗星辰 */
    async function getStar(id) {
        return wrap(store('stars').get(id));
    }

    /**
     * 模糊搜索星辰（platform / account / note 包含查询串即匹配，忽略大小写）
     * 数据量不大时直接全量过滤，简单可靠
     */
    async function searchStars(query) {
        const all = await getAllStars();
        if (!query) return all;
        const q = String(query).toLowerCase();
        return all.filter(function (s) {
            return (s.platform && s.platform.toLowerCase().indexOf(q) !== -1) ||
                   (s.account && s.account.toLowerCase().indexOf(q) !== -1) ||
                   (s.note && s.note.toLowerCase().indexOf(q) !== -1);
        });
    }

    /** 追加一条同步日志 {starId, action, time, updatedAt} */
    async function logSync(entry) {
        return wrap(store('syncLog', 'readwrite').add(entry));
    }

    /** 读取某时间戳之后的全部同步日志 */
    async function getSyncLogSince(timestamp) {
        const all = await wrap(store('syncLog').getAll());
        return all.filter(function (e) { return e.time > (timestamp || 0); });
    }

    /** 清空同步日志（同步包生成后调用） */
    async function clearSyncLog() {
        return wrap(store('syncLog', 'readwrite').clear());
    }

    // 暴露公开 API
    return {
        init: init,
        setMeta: setMeta,
        getMeta: getMeta,
        addStar: addStar,
        updateStar: updateStar,
        deleteStar: deleteStar,
        getStar: getStar,
        getAllStars: getAllStars,
        searchStars: searchStars,
        logSync: logSync,
        getSyncLogSince: getSyncLogSince,
        clearSyncLog: clearSyncLog
    };
})();
