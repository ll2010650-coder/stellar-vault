/* ============================================================
 * sw.js — Service Worker：离线缓存（cache-first 策略）
 * 缓存全部静态资源，跳过 chrome-extension 等异常请求
 * ============================================================ */

// 缓存版本号：更新资源时递增以触发缓存刷新
const CACHE_NAME = 'stellar-vault-v4';

// 需要预缓存的静态资源清单
const STATIC_ASSETS = [
    './',
    './index.html',
    './css/cosmos.css',
    './css/glass.css',
    './js/crypto.js',
    './js/db.js',
    './js/stars.js',
    './js/constellations.js',
    './js/cosmos.js',
    './js/import.js',
    './js/sync.js',
    './js/app.js',
    './manifest.json',
    './icons/icon.svg'
];

/** 安装：预缓存全部静态资源 */
self.addEventListener('install', function (event) {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(function (cache) { return cache.addAll(STATIC_ASSETS); })
            .then(function () { return self.skipWaiting(); })
    );
});

/** 激活：清理旧版本缓存 */
self.addEventListener('activate', function (event) {
    event.waitUntil(
        caches.keys()
            .then(function (keys) {
                return Promise.all(keys.map(function (key) {
                    if (key !== CACHE_NAME) return caches.delete(key);
                }));
            })
            .then(function () { return self.clients.claim(); })
    );
});

/** 请求拦截：cache-first，缓存未命中再回源并写入缓存 */
self.addEventListener('fetch', function (event) {
    const request = event.request;
    // 仅处理 GET 请求
    if (request.method !== 'GET') return;
    // 跳过异常协议请求（如 chrome-extension://）
    if (!request.url.startsWith('http')) return;

    event.respondWith(
        caches.match(request).then(function (cached) {
            if (cached) return cached; // 命中缓存直接返回
            return fetch(request).then(function (response) {
                // 仅缓存成功的同源响应
                if (response && response.status === 200 && response.type === 'basic') {
                    const clone = response.clone();
                    caches.open(CACHE_NAME).then(function (cache) {
                        cache.put(request, clone);
                    });
                }
                return response;
            }).catch(function () {
                // 离线且未缓存：导航请求回退到首页
                if (request.mode === 'navigate') {
                    return caches.match('./index.html');
                }
                throw new Error('离线且资源未缓存: ' + request.url);
            });
        })
    );
});
