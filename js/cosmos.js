/* ============================================================
 * cosmos.js — 3D 星云渲染引擎（纯 Canvas 2D 模拟 3D 透视投影）
 * 全局命名空间：Cosmos
 *
 * 三层画布：
 *   bgCanvas       径向渐变背景 + 预生成星云纹理（仅 resize 重绘）
 *   particleCanvas 3D 星云粒子系统（每帧，additive 混合）
 *   starCanvas     星辰 / 星座连线 / 特效 / 全部交互（每帧）
 *
 * 相机：绕 Y 轴旋转 + X 轴小角度俯仰 + 滚轮前后推进（camDist）
 * 投影：screenX = cx + x * FOV / (z + camDist)，近大远小
 * ============================================================ */
const Cosmos = (function () {
    'use strict';

    // ---------- 画布与上下文 ----------
    let container = null;
    let bgCanvas = null, particleCanvas = null, starCanvas = null;
    let bctx = null, pctx = null, sctx = null;
    let width = 0, height = 0;   // CSS 像素尺寸
    let dpr = 1;

    // ---------- 相机系统 ----------
    const FOV = 600;                    // 透视投影焦距常数
    const DIST_MIN = 80, DIST_MAX = 8000; // 相机距离限制（大幅放宽，可贴近可远眺）
    const PITCH_LIMIT = 1.5;            // 俯仰角上限（弧度，接近全角度，避开万向锁）
    const DEFAULT_DIST = 900;           // 默认相机距离
    const AUTO_ROTATE_SPEED = 0.1 * Math.PI / 180; // 自转速度：0.1°/帧
    const INERTIA_DECAY = 0.95;         // 惯性衰减系数（每帧）
    // panX/Y/Z：观察目标点（右键平移改变，范围不限，可自由飞出星系）
    const cam = { rotY: 0, rotX: 0, dist: DEFAULT_DIST, panX: 0, panY: 0, panZ: 0 };
    // 惯性速度（松手后按 0.95/帧 衰减）
    const inertia = { rotY: 0, rotX: 0, panX: 0, panY: 0, zoom: 0 };
    let camTween = null; // 相机飞行动画（含 pan 插值）
    let userInteracting = false;       // 用户拖拽中暂停自转
    let dragMode = null;               // 当前拖拽模式：'rotate' 旋转 / 'pan' 平移

    // ---------- 星辰渲染 ----------
    let starList = [];              // App 注入的渲染列表
    let hoveredId = null;
    let selectedId = null;
    let breathSeeds = new Map();    // starId → {phase, period}
    let projById = new Map();       // starId → 最近一帧投影 {sx,sy,depth,scaleF}
    let dashOffset = 0;             // 星座虚线流动偏移

    // ---------- 星云粒子系统 ----------
    let nebCount = 0;               // 当前活跃粒子数
    let nebCapacity = 0;            // 粒子池容量
    // 粒子池（对象复用，避免 GC 压力）
    let nebPool = [];
    // 星云颜色精灵（预生成，按色分桶批量绘制）
    let nebSprites = [];
    const NEBULA_COLORS = ['#ffffff', '#cdd8ff', '#aebbdd']; // 白 / 蓝白 / 淡蓝灰（稀疏星际尘埃）
    let starGlowSprite = null; // 星辰发光光斑 sprite（预渲染径向渐变，lighter 叠加）
    let galaxyAngle = 0;            // 星云整体旋转角

    // ---------- 特效 ----------
    let meteors = [];        // 导入流星（3D）
    let beams = [];          // 星辰诞生光束（屏幕→3D 粒子流）
    let annihilations = [];  // 星辰湮灭（收缩+爆发粒子）
    let supernovas = [];     // 超新星合并（伴星汇聚+爆发）
    let flashes = [];        // 通用爆发闪光/光环
    let wormhole = null;     // 虫洞 {start, particles:[]}
    let wormholeBurst = null;

    // ---------- 性能系统 ----------
    let perfMode = 'auto';   // auto / high / medium / low
    let degradeLevel = 0;    // 自动降级等级 0-3
    let frameTimes = [];     // 最近帧耗时（fps 监控）
    let currentFps = 60;
    let lowFpsFrames = 0;    // 连续低帧计数
    const isMobile = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || window.innerWidth < 640;
    // 特性开关（由性能模式与降级等级共同决定）
    const features = { disturbance: true, full3D: true };

    // ---------- 交互状态 ----------
    let dragging = false;
    let dragMoved = false;
    let lastPointer = null;
    let longPressTimer = null;
    let longPressStar = null;
    let pointers = new Map();
    let pinchStartDist = 0;
    let pinchStartCamDist = 0;
    let pinchStartCenter = null;  // 双指中心（双指平移用）
    let mouseScreen = { x: -9999, y: -9999 }; // 鼠标屏幕坐标（粒子扰动用）

    // ---------- 回调 ----------
    const handlers = {
        onStarClick: null,
        onStarHover: null,
        onStarLongPress: null,
        onCanvasClick: null,
        onViewChange: null     // (rotY, rotX, dist) => {}
    };

    // ---------- 投影 ----------

    const _proj = { sx: 0, sy: 0, depth: 0, scaleF: 0 }; // 复用投影结果对象

    /**
     * 3D 世界坐标 → 屏幕坐标（简单透视投影）
     * 先按相机角度反向旋转，再除以深度（近大远小）
     * @returns {object|null} 投影结果；在相机后方返回 null
     */
    function project(x, y, z, out) {
        // 先减去观察目标点（平移），再做相机旋转
        x -= cam.panX;
        y -= cam.panY;
        z -= cam.panZ;
        // 绕 Y 轴（左右环视）
        const cosY = Math.cos(cam.rotY), sinY = Math.sin(cam.rotY);
        const px = x * cosY + z * sinY;
        let pz = -x * sinY + z * cosY;
        // 绕 X 轴（俯仰）
        const cosX = Math.cos(cam.rotX), sinX = Math.sin(cam.rotX);
        const py = y * cosX + pz * sinX;
        pz = -y * sinX + pz * cosX;
        const depth = pz + cam.dist;
        if (depth < 20) return null; // 相机后方/过近裁剪
        const s = FOV / depth;
        out = out || _proj;
        out.sx = width / 2 + px * s;
        out.sy = height / 2 + py * s;
        out.depth = depth;
        out.scaleF = s;
        return out;
    }

    /** easeInOutCubic 缓动 */
    function easeInOutCubic(t) {
        return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    }

    /** 限制相机距离 */
    function clampDist(d) {
        return Math.max(DIST_MIN, Math.min(DIST_MAX, d));
    }

    /** 限制俯仰角 */
    function clampPitch(p) {
        return Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, p));
    }

    /** 相机右方向（世界坐标，屏幕 +x 对应的方向） */
    function cameraRight() {
        return { x: Math.cos(cam.rotY), y: 0, z: -Math.sin(cam.rotY) };
    }

    /** 相机上方向（世界坐标，屏幕 -y 对应的方向） */
    function cameraUp() {
        const sx = Math.sin(cam.rotX), cx = Math.cos(cam.rotX);
        const sy = Math.sin(cam.rotY), cy = Math.cos(cam.rotY);
        return { x: sx * sy, y: cx, z: sx * cy };
    }

    /**
     * 按屏幕像素位移平移观察目标点（在相机朝向平面内）
     * 屏幕距离按当前缩放（cam.dist / FOV）换算为世界位移，范围不限
     */
    function panBy(dxScreen, dyScreen) {
        const wpp = cam.dist / FOV; // 目标平面上每屏幕像素的世界距离
        const r = cameraRight();
        const u = cameraUp();
        cam.panX -= (dxScreen * r.x + dyScreen * u.x) * wpp;
        cam.panY -= (dxScreen * r.y + dyScreen * u.y) * wpp;
        cam.panZ -= (dxScreen * r.z + dyScreen * u.z) * wpp;
    }

    /** 清零惯性（新拖拽/飞行开始时调用） */
    function resetInertia() {
        inertia.rotY = 0;
        inertia.rotX = 0;
        inertia.panX = 0;
        inertia.panY = 0;
        inertia.zoom = 0;
    }

    /** 通知视口（相机）变化 */
    function notifyViewChange() {
        if (handlers.onViewChange) handlers.onViewChange(cam.rotY, cam.rotX, cam.dist);
    }

    /** 获取星辰呼吸参数（惰性生成并缓存） */
    function breathOf(id) {
        if (!breathSeeds.has(id)) {
            breathSeeds.set(id, {
                phase: Math.random() * Math.PI * 2,
                period: 3000 + Math.random() * 2000 // 3-5 秒
            });
        }
        return breathSeeds.get(id);
    }

    function pruneBreathSeeds() {
        const alive = new Set(starList.map(function (s) { return s.id; }));
        breathSeeds.forEach(function (v, k) { if (!alive.has(k)) breathSeeds.delete(k); });
    }

    // ---------- 背景层（写实星云，程序生成，仅生成一次缓存） ----------

    let bgTexture = null;   // 1.5 倍屏幕尺寸的星云+星场纹理
    let bgTexW = 0, bgTexH = 0;

    /**
     * 自实现 value noise（格点哈希 + 双线性平滑插值）
     * @param {number} seed 随机种子
     * @returns {Function} noise2(x, y) → [0,1]
     */
    function makeValueNoise(seed) {
        const perm = new Uint8Array(512);
        const p = [];
        for (let i = 0; i < 256; i++) p[i] = i;
        // LCG 随机源打乱排列表
        let s = (seed >>> 0) || 1;
        function rand() { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }
        for (let i = 255; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            const t = p[i]; p[i] = p[j]; p[j] = t;
        }
        for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
        function fade(t) { return t * t * (3 - 2 * t); }
        function lattice(ix, iy) { return perm[(ix & 255) + perm[iy & 255]] / 255; }
        return function noise2(x, y) {
            const ix = Math.floor(x), iy = Math.floor(y);
            const fx = x - ix, fy = y - iy;
            const a = lattice(ix, iy), b = lattice(ix + 1, iy);
            const c = lattice(ix, iy + 1), d = lattice(ix + 1, iy + 1);
            const u = fade(fx), v = fade(fy);
            return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
        };
    }

    /** fBm 分形叠加（多倍频 value noise，产出大尺度云气结构） */
    function fbm(noise, x, y, octaves) {
        let value = 0, amp = 0.5, freq = 1, total = 0;
        for (let i = 0; i < octaves; i++) {
            value += noise(x * freq, y * freq) * amp;
            total += amp;
            amp *= 0.5;
            freq *= 2.1;
        }
        return value / total;
    }

    /**
     * 程序生成写实星云纹理（屏幕 1.5 倍尺寸，只生成一次）
     * 工艺：fBm 大尺度云气（低采样率 ImageData 再放大）
     *      + 丝状纤维（沿噪声场方向的拉长高斯条）
     *      + 少数致密亮核 + 真实色温星场
     * 配色严格低饱和，alpha 峰值 ≤ 0.35，大片留黑
     */
    function generateBackgroundTexture() {
        const W = Math.ceil(width * 1.5);
        const H = Math.ceil(height * 1.5);
        bgTexW = W;
        bgTexH = H;
        const off = document.createElement('canvas');
        off.width = W;
        off.height = H;
        const octx = off.getContext('2d');

        const noiseA = makeValueNoise(1337);  // 云气主体
        const noiseB = makeValueNoise(7211);  // 覆盖范围遮罩
        const noiseC = makeValueNoise(9409);  // 色调混合

        // ----- 1. 大尺度柔云：1/3 分辨率计算 fBm，再放大（性能与柔化兼得）-----
        const SW = Math.ceil(W / 3), SH = Math.ceil(H / 3);
        const small = document.createElement('canvas');
        small.width = SW;
        small.height = SH;
        const smctx = small.getContext('2d');
        const img = smctx.createImageData(SW, SH);
        const data = img.data;
        for (let y = 0; y < SH; y++) {
            for (let x = 0; x < SW; x++) {
                // 云气密度：6 octaves fBm
                const n = fbm(noiseA, x / SW * 5, y / SH * 5, 6);
                // 覆盖遮罩：低频噪声决定哪里有云、哪里留黑
                const cover = fbm(noiseB, x / SW * 2, y / SH * 2, 3);
                // 色调：另一个噪声在灰蓝/暗青灰/少量暖调间混合
                const tone = fbm(noiseC, x / SW * 3, y / SH * 3, 4);
                // 密度阈值：只有噪声中高区域成云（大片留黑）
                let density = Math.max(0, n - 0.48) * 2.2;
                density *= Math.max(0, cover - 0.42) * 2.4; // 覆盖裁剪
                if (density > 1) density = 1;
                const alpha = density * 0.28; // alpha 峰值 ≤ 0.28（压低背景，保证星辰对比度）
                // 低饱和配色混合
                let r, g, b;
                if (tone < 0.42) {          // 主调灰蓝 slate
                    r = 70; g = 85; b = 110;
                } else if (tone < 0.58) {   // 暗青灰
                    r = 60; g = 90; b = 95;
                } else if (tone < 0.68) {   // 少量暖调尘埃
                    r = 110; g = 85; b = 70;
                } else if (tone < 0.76) {   // 极少量暗玫瑰
                    r = 100; g = 70; b = 80;
                } else {                    // 回到灰蓝
                    r = 70; g = 85; b = 110;
                }
                const idx = (y * SW + x) * 4;
                data[idx] = r;
                data[idx + 1] = g;
                data[idx + 2] = b;
                data[idx + 3] = Math.round(alpha * 255);
            }
        }
        smctx.putImageData(img, 0, 0);
        // 放大 3 倍绘制（平滑柔云）
        octx.imageSmoothingEnabled = true;
        octx.drawImage(small, 0, 0, W, H);

        // ----- 2. 丝状纤维：沿噪声场方向排布的拉长高斯条 -----
        octx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 220; i++) {
            // 在噪声高密度区采样纤维位置
            const fx = Math.random() * SW, fy = Math.random() * SH;
            const n = fbm(noiseA, fx / SW * 5, fy / SH * 5, 4);
            if (n < 0.55) continue; // 只在云气浓密处长纤维
            const px = fx * 3, py = fy * 3;
            // 用噪声场梯度方向作为纤维走向（有限差分）
            const eps = 0.08;
            const gx = fbm(noiseA, fx / SW * 5 + eps, fy / SH * 5, 3) - fbm(noiseA, fx / SW * 5 - eps, fy / SH * 5, 3);
            const gy = fbm(noiseA, fx / SW * 5, fy / SH * 5 + eps, 3) - fbm(noiseA, fx / SW * 5, fy / SH * 5 - eps, 3);
            const ang = Math.atan2(gy, gx) + Math.PI / 2; // 沿等密度线方向
            const len = 40 + Math.random() * 120;
            const wid = 3 + Math.random() * 8;
            const tone = fbm(noiseC, fx / SW * 3, fy / SH * 3, 3);
            const col = tone < 0.5 ? '70,85,110' : (tone < 0.65 ? '60,90,95' : '110,85,70');
            octx.save();
            octx.translate(px, py);
            octx.rotate(ang);
            const grad = octx.createRadialGradient(0, 0, 0, 0, 0, len / 2);
            grad.addColorStop(0, 'rgba(' + col + ',0.10)');
            grad.addColorStop(1, 'rgba(' + col + ',0)');
            octx.fillStyle = grad;
            octx.scale(1, wid / (len / 2)); // 拉长为细条
            octx.beginPath();
            octx.arc(0, 0, len / 2, 0, Math.PI * 2);
            octx.fill();
            octx.restore();
        }

        // ----- 3. 致密亮核：少数几处 -----
        const coreCount = 3 + Math.floor(Math.random() * 3);
        for (let i = 0; i < coreCount; i++) {
            const cxn = Math.random() * W, cyn = Math.random() * H;
            const cr = 60 + Math.random() * 120;
            const grad = octx.createRadialGradient(cxn, cyn, 0, cxn, cyn, cr);
            grad.addColorStop(0, 'rgba(200,215,235,0.20)');
            grad.addColorStop(0.3, 'rgba(120,140,170,0.10)');
            grad.addColorStop(1, 'rgba(70,85,110,0)');
            octx.fillStyle = grad;
            octx.beginPath();
            octx.arc(cxn, cyn, cr, 0, Math.PI * 2);
            octx.fill();
        }

        // ----- 4. 背景星场：1600 颗微小恒星（真实色温分布）-----
        for (let i = 0; i < 1600; i++) {
            const sx = Math.random() * W, sy = Math.random() * H;
            const size = 0.3 + Math.random() * 0.9; // 0.3-1.2px
            const bright = Math.random();
            // 色温：大部分蓝白/白，少数暖黄橙
            let color;
            if (bright < 0.55) color = '255,255,255';
            else if (bright < 0.85) color = '205,216,255';
            else if (bright < 0.95) color = '255,232,200';
            else color = '255,200,144';
            const alpha = 0.15 + Math.random() * 0.55;
            octx.fillStyle = 'rgba(' + color + ',' + alpha.toFixed(2) + ')';
            octx.beginPath();
            octx.arc(sx, sy, size, 0, Math.PI * 2);
            octx.fill();
            // 极少数亮星带细腻十字衍射芒
            if (bright > 0.985 && size > 0.8) {
                const flare = size * 7;
                octx.strokeStyle = 'rgba(' + color + ',0.25)';
                octx.lineWidth = 0.5;
                octx.beginPath();
                octx.moveTo(sx - flare, sy);
                octx.lineTo(sx + flare, sy);
                octx.moveTo(sx, sy - flare);
                octx.lineTo(sx, sy + flare);
                octx.stroke();
            }
        }
        octx.globalCompositeOperation = 'source-over';
        bgTexture = off;
    }

    /** 重绘背景层（resize 时）：接近纯黑的深空底色 + 星云纹理 */
    function drawBackground() {
        bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        // 微弱径向渐变：#070a12 → #04060b（禁止饱和蓝紫）
        const grad = bctx.createRadialGradient(
            width / 2, height / 2, 0,
            width / 2, height / 2, Math.max(width, height) * 0.75
        );
        grad.addColorStop(0, '#070a12');
        grad.addColorStop(1, '#04060b');
        bctx.fillStyle = grad;
        bctx.fillRect(0, 0, width, height);
        // 星云纹理居中绘制（纹理为屏幕 1.5 倍，留出视差边距）
        if (bgTexture) {
            bctx.drawImage(bgTexture, (width - bgTexW) / 2, (height - bgTexH) / 2);
        }
    }

    /** 背景视差：随相机旋转轻微偏移（幅度小，更沉稳），用 CSS transform 避免重绘 */
    function updateParallax() {
        const px = Math.sin(cam.rotY) * -24;
        const py = Math.sin(cam.rotX) * -40;
        bgCanvas.style.transform = 'translate(' + px.toFixed(1) + 'px,' + py.toFixed(1) + 'px)';
    }

    // ---------- 星云粒子系统 ----------

    /** 预生成星云粒子颜色精灵（径向渐变小圆点，drawImage 批量绘制） */
    function generateNebulaSprites() {
        nebSprites = NEBULA_COLORS.map(function (color) {
            const size = 32;
            const c = document.createElement('canvas');
            c.width = size;
            c.height = size;
            const ctx = c.getContext('2d');
            const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
            grad.addColorStop(0, color);
            grad.addColorStop(0.35, color + '88');
            grad.addColorStop(1, color + '00');
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, size, size);
            return c;
        });
    }

    /** 预渲染星辰发光 sprite：中心亮白 → 平滑衰减的径向渐变光斑 */
    function generateStarGlowSprite() {
        const size = 64;
        const c = document.createElement('canvas');
        c.width = size;
        c.height = size;
        const ctx = c.getContext('2d');
        const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
        grad.addColorStop(0, 'rgba(255,255,255,0.95)');
        grad.addColorStop(0.18, 'rgba(255,255,255,0.55)');
        grad.addColorStop(0.45, 'rgba(230,238,255,0.16)');
        grad.addColorStop(1, 'rgba(230,238,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, size, size);
        starGlowSprite = c;
    }

    /** 构建星云粒子池（球形分布 + 盘状扁率，更像星系） */
    function buildNebulaPool(capacity) {
        nebCapacity = capacity;
        nebPool = [];
        for (let i = 0; i < capacity; i++) {
            // 盘状分布：圆柱半径按平方根取（密度均匀），高度压扁
            const radius = 120 + Math.pow(Math.random(), 0.6) * 1100;
            nebPool.push({
                radius: radius,                              // 圆柱半径
                angle: Math.random() * Math.PI * 2,          // 当前角度
                y: (Math.random() - 0.5) * 2 * radius * 0.30, // 盘状扁率 0.30
                // 角速度：内快外慢（类似星系较差自转）
                omega: 0.00025 * Math.pow(400 / radius, 0.8),
                phase: Math.random() * Math.PI * 2,          // 湍流相位
                turbAmp: 4 + Math.random() * 14,             // 湍流幅度
                turbFreq: 0.3 + Math.random() * 0.7,         // 湍流频率
                colorIdx: Math.floor(Math.random() * nebSprites.length),
                baseSize: 1 + Math.random() * 2,             // 基础大小（近 3px 远 0.5px 由深度换算）
                baseAlpha: 0.05 + Math.random() * 0.15,      // 基础透明度 0.05-0.2（克制的尘埃感）
                flicker: 0                                    // 闪烁增量（随机突变）
            });
        }
    }

    /**
     * 绘制星云粒子层（每帧）
     * 含：整体旋转、局部湍流、深度大小/透明度衰减、呼吸、
     *     鼠标扰动、随机闪烁、视锥裁剪、additive 混合
     */
    function drawNebula(now, dt) {
        pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        pctx.clearRect(0, 0, width, height);
        if (nebCount === 0) return;
        pctx.globalCompositeOperation = 'lighter'; // additive blending

        // 呼吸：整体缩放 0.98-1.02，周期 8 秒
        const breath = 1 + 0.02 * Math.sin((now / 8000) * Math.PI * 2);
        const t = now / 1000;
        // 屏幕可视范围（外扩 20% 视锥裁剪）
        const x1 = -width * 0.2, x2 = width * 1.2;
        const y1 = -height * 0.2, y2 = height * 1.2;
        const disturb = features.disturbance && !isMobile;
        const full3D = features.full3D;

        let lastAlpha = -1;
        for (let i = 0; i < nebCount; i++) {
            const p = nebPool[i];
            // 整体绕中心缓慢旋转（2D 降级模式下冻结旋转与湍流）
            if (full3D) p.angle += p.omega * dt;
            // 由圆柱坐标转为世界坐标
            let wx = Math.cos(p.angle) * p.radius;
            let wz = Math.sin(p.angle) * p.radius;
            let wy = p.y;
            if (full3D) {
                wx += Math.sin(t * p.turbFreq + p.phase) * p.turbAmp;
                wy += Math.sin(t * p.turbFreq * 1.3 + p.phase * 2) * p.turbAmp * 0.5;
                wz += Math.cos(t * p.turbFreq * 0.7 + p.phase) * p.turbAmp;
            }
            const pr = project(wx, wy, wz);
            if (!pr) continue; // 相机后方裁剪
            if (pr.sx < x1 || pr.sx > x2 || pr.sy < y1 || pr.sy > y2) continue; // 屏幕 ±20% 裁剪

            // 大小随深度：近 3px 远 0.5px；透明度随深度衰减
            let size = p.baseSize * pr.scaleF * breath;
            if (size < 0.5) size = 0.5;
            if (size > 3.2) size = 3.2;
            let alpha = p.baseAlpha * Math.min(1, pr.scaleF * 1.4) * breath;

            // 闪烁：随机亮度突变（比旧版更克制）
            if (Math.random() < 0.0005) p.flicker = 0.3 + Math.random() * 0.3;
            if (p.flicker > 0) {
                alpha += p.flicker * 0.25;
                p.flicker *= 0.94; // 闪烁衰减
            }

            let sx = pr.sx, sy = pr.sy;
            // 鼠标扰动：屏幕空间距离衰减的轻微引力
            if (disturb) {
                const dx = mouseScreen.x - sx;
                const dy = mouseScreen.y - sy;
                const d2 = dx * dx + dy * dy;
                if (d2 < 22500 && d2 > 1) { // 150px 半径内
                    const d = Math.sqrt(d2);
                    const pull = (1 - d / 150) * 10;
                    sx += (dx / d) * pull;
                    sy += (dy / d) * pull;
                }
            }

            // 量化透明度，减少 globalAlpha 状态切换
            alpha = Math.round(alpha * 20) / 20;
            if (alpha <= 0.02) continue;
            if (alpha !== lastAlpha) {
                pctx.globalAlpha = alpha;
                lastAlpha = alpha;
            }
            const drawSize = size * 4; // 精灵 32px，缩放绘制
            pctx.drawImage(nebSprites[p.colorIdx], sx - drawSize / 2, sy - drawSize / 2, drawSize, drawSize);
        }
        pctx.globalAlpha = 1;
        pctx.globalCompositeOperation = 'source-over';
    }

    // ---------- 星辰 3D 渲染（真实恒星质感） ----------

    /** 十六进制颜色转 rgba 字符串 */
    function hexToRgba(hex, alpha) {
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
    }

    /**
     * 绘制单颗星辰（真实恒星：白/蓝白核心 + 极淡白色光晕，平台色仅 15% 微染最外层）
     * @param {object} item 渲染项
     * @param {object} pr 投影结果 {sx,sy,depth,scaleF}
     * @param {number} now 当前时间戳
     * @param {boolean} simpleMode LOD 降级（仅圆点）
     */
    function drawStar3D(item, pr, now, simpleMode) {
        if (item.hidden) return;
        const v = item.visual;
        const breath = breathOf(item.id);
        const breathScale = 1 + 0.05 * Math.sin((now / breath.period) * Math.PI * 2 + breath.phase);
        // 屏幕空间核心半径：随深度缩放（近大远小），最小 2.5px 保证可见
        const core = Math.max(2.5, v.coreRadius * breathScale * pr.scaleF);
        const isHovered = (item.id === hoveredId);
        const isSelected = (item.id === selectedId);
        // 色温：由 id 哈希决定（大部分蓝白/白，少数暖黄）
        const temp = Stars.colorTemp(item.id);
        // 亮度：强度 × 呼吸 × 深度衰减
        let alpha = v.brightness * (0.85 + 0.15 * Math.sin((now / breath.period) * Math.PI * 2 + breath.phase));
        alpha *= Math.min(1, pr.scaleF * 1.5 + 0.3); // 远处变暗
        if (item.dim) alpha *= 0.15;
        if (alpha < 0.03) return;

        sctx.save();

        if (simpleMode) {
            // LOD：远处星辰降级为圆点，但保证可见（透明度下限 + 发光 sprite）
            sctx.globalAlpha = Math.max(0.5, Math.min(1, alpha));
            sctx.globalCompositeOperation = 'lighter';
            const ds = Math.max(8, core * 3);
            sctx.drawImage(starGlowSprite, pr.sx - ds / 2, pr.sy - ds / 2, ds, ds);
            sctx.globalCompositeOperation = 'source-over';
            sctx.beginPath();
            sctx.arc(pr.sx, pr.sy, core, 0, Math.PI * 2);
            sctx.fillStyle = temp;
            sctx.fill();
            sctx.restore();
            return;
        }

        sctx.globalAlpha = Math.min(1, alpha);

        // 光晕：内层白色 → 最外层平台色微染（整体亮度提高保证对比度）
        const glowRadius = core * (3 + (item.strength / 100) * 2) * (isHovered || isSelected ? 1.4 : 1);
        const glow = sctx.createRadialGradient(pr.sx, pr.sy, 0, pr.sx, pr.sy, glowRadius);
        glow.addColorStop(0, hexToRgba(temp, 0.7));
        glow.addColorStop(0.4, 'rgba(255,255,255,0.18)');
        glow.addColorStop(0.75, hexToRgba(item.color, 0.15)); // 平台色微染
        glow.addColorStop(1, hexToRgba(item.color, 0));
        sctx.beginPath();
        sctx.arc(pr.sx, pr.sy, glowRadius, 0, Math.PI * 2);
        sctx.fillStyle = glow;
        sctx.fill();

        // 预渲染发光 sprite 叠加（lighter 混合）：让每颗星都有明显发光光斑
        sctx.globalCompositeOperation = 'lighter';
        const spriteSize = glowRadius * 2.4;
        sctx.drawImage(starGlowSprite, pr.sx - spriteSize / 2, pr.sy - spriteSize / 2, spriteSize, spriteSize);
        sctx.globalCompositeOperation = 'source-over';

        // 色温核心（白/蓝白/暖黄）
        sctx.beginPath();
        sctx.arc(pr.sx, pr.sy, core, 0, Math.PI * 2);
        sctx.fillStyle = temp;
        sctx.shadowColor = temp;
        sctx.shadowBlur = 6;
        sctx.fill();
        sctx.shadowBlur = 0;

        // 强度 >80：细腻衍射十字（细、略亮，仍保持克制）
        if (v.hasFlare) {
            const flareLen = v.flareLength * breathScale * pr.scaleF * (isHovered ? 1.4 : 1);
            sctx.strokeStyle = 'rgba(255,255,255,0.6)';
            sctx.lineWidth = 0.7;
            sctx.beginPath();
            sctx.moveTo(pr.sx - core - flareLen, pr.sy);
            sctx.lineTo(pr.sx + core + flareLen, pr.sy);
            sctx.moveTo(pr.sx, pr.sy - core - flareLen);
            sctx.lineTo(pr.sx, pr.sy + core + flareLen);
            sctx.stroke();
        }

        // 悬停/选中：平台名标签
        if ((isHovered || isSelected) && !item.dim) {
            sctx.font = '12px sans-serif';
            sctx.textAlign = 'center';
            sctx.fillStyle = 'rgba(235,240,250,0.85)';
            sctx.shadowColor = 'rgba(4,6,11,0.9)';
            sctx.shadowBlur = 4;
            sctx.fillText(item.platform, pr.sx, pr.sy - core - 10);
            sctx.shadowBlur = 0;
        }
        sctx.restore();
    }

    // ---------- 星座连线 3D 绘制 ----------

    /**
     * 绘制全部星座连线（金色发光管道，画家算法下在星辰之前绘制）
     * @param {number} now 当前时间戳（激活脉冲动画）
     */
    function drawConstellationLines(now) {
        const groups = Constellations.getAllGroups();
        if (groups.length === 0) return;
        const activeKey = Constellations.getActive();
        dashOffset += 0.25; // 虚线流动动画（更慢更沉稳）
        if (dashOffset > 10000) dashOffset = 0;

        for (let g = 0; g < groups.length; g++) {
            const group = groups[g];
            const isActive = (group.key === activeKey);
            // 激活脉冲：透明度随时间正弦波动
            const pulse = isActive ? (0.75 + 0.2 * Math.sin(now / 300)) : 1;
            const ids = group.ids;
            for (let i = 0; i < ids.length; i++) {
                const pa = projById.get(ids[i]);
                if (!pa) continue;
                for (let j = i + 1; j < ids.length; j++) {
                    const pb = projById.get(ids[j]);
                    if (!pb) continue;
                    // 透明度按深度衰减（远处连线更暗）
                    const avgDepth = (pa.depth + pb.depth) / 2;
                    let alpha = Math.min(1, (FOV / avgDepth) * 0.9);
                    // 深度遮挡简化：连线中点附近若有更近的星辰则降低透明度
                    const midX = (pa.sx + pb.sx) / 2;
                    const midY = (pa.sy + pb.sy) / 2;
                    const midDepth = avgDepth;
                    let occluded = false;
                    for (const item of starList) {
                        if (item.id === ids[i] || item.id === ids[j]) continue;
                        const ps = projById.get(item.id);
                        if (!ps || ps.depth >= midDepth) continue;
                        const ddx = ps.sx - midX, ddy = ps.sy - midY;
                        if (ddx * ddx + ddy * ddy < 144) { occluded = true; break; } // 12px 内判定遮挡
                    }
                    if (occluded) alpha *= 0.35;
                    if (alpha < 0.03) continue;

                    sctx.save();
                    if (isActive) {
                        // 激活：实线、脉冲增亮（提高亮度保证可读性），冷白蓝
                        sctx.setLineDash([]);
                        sctx.strokeStyle = 'rgb(200,220,255)';
                        sctx.globalAlpha = Math.min(1, 0.8 * pulse * alpha + 0.08);
                    } else {
                        // 未激活：极细流动虚线，近乎隐形
                        sctx.setLineDash([6, 6]);
                        sctx.lineDashOffset = -dashOffset;
                        sctx.strokeStyle = 'rgb(180,200,235)';
                        sctx.globalAlpha = 0.12 * alpha;
                    }
                    sctx.lineCap = 'round';
                    // 外层微弱晕线（模拟发光管道，仅激活时可见）
                    if (isActive) {
                        sctx.lineWidth = 4;
                        sctx.globalAlpha *= 0.2;
                        sctx.beginPath();
                        sctx.moveTo(pa.sx, pa.sy);
                        sctx.lineTo(pb.sx, pb.sy);
                        sctx.stroke();
                        sctx.globalAlpha *= 5; // 还原主透明度
                    }
                    // 内层主线
                    sctx.lineWidth = isActive ? 1.5 : 0.8;
                    sctx.beginPath();
                    sctx.moveTo(pa.sx, pa.sy);
                    sctx.lineTo(pb.sx, pb.sy);
                    sctx.stroke();
                    sctx.restore();
                }
            }
        }
    }

    // ---------- 特效系统 ----------

    /** 画一个通用闪光（径向亮斑 + 可选扩散光环） */
    function drawFlash(f, now) {
        const t = (now - f.start) / f.duration;
        if (t >= 1) return false;
        const pr = project(f.x, f.y, f.z);
        if (!pr) return t < 1;
        // 中心亮斑（先膨胀后衰减）
        const r = (10 + t * 30) * pr.scaleF;
        const a = 1 - t;
        const grad = sctx.createRadialGradient(pr.sx, pr.sy, 0, pr.sx, pr.sy, Math.max(1, r));
        grad.addColorStop(0, 'rgba(255,255,255,' + (0.9 * a) + ')');
        grad.addColorStop(0.4, (f.color || '#dbe6ff') + Math.round(0x88 * a).toString(16).padStart(2, '0'));
        grad.addColorStop(1, 'rgba(200,220,255,0)');
        sctx.fillStyle = grad;
        sctx.beginPath();
        sctx.arc(pr.sx, pr.sy, Math.max(1, r), 0, Math.PI * 2);
        sctx.fill();
        // 扩散光环（冷白蓝）
        const ringR = t * 160 * pr.scaleF;
        sctx.beginPath();
        sctx.arc(pr.sx, pr.sy, Math.max(1, ringR), 0, Math.PI * 2);
        sctx.strokeStyle = 'rgba(200,220,255,' + (0.7 * a) + ')';
        sctx.lineWidth = Math.max(0.5, 3 * (1 - t));
        sctx.stroke();
        return true;
    }

    /** 绘制并推进全部特效（星辰层最后调用，屏幕空间为主） */
    function drawEffects(now) {
        let i, t, ease, pr;

        // ----- 通用闪光 -----
        for (i = flashes.length - 1; i >= 0; i--) {
            if (!drawFlash(flashes[i], now)) flashes.splice(i, 1);
        }

        // ----- 导入流星：3D 空间从星系边缘飞向目标 -----
        for (i = meteors.length - 1; i >= 0; i--) {
            const m = meteors[i];
            t = Math.min(1, (now - m.start) / m.duration);
            ease = 1 - Math.pow(1 - t, 3);
            const wx = m.x + (m.tx - m.x) * ease;
            const wy = m.y + (m.ty - m.y) * ease;
            const wz = m.z + (m.tz - m.z) * ease;
            const head = project(wx, wy, wz);
            const tail = project(
                wx - (m.tx - m.x) * 0.06,
                wy - (m.ty - m.y) * 0.06,
                wz - (m.tz - m.z) * 0.06
            );
            if (head && tail) {
                const grad = sctx.createLinearGradient(tail.sx, tail.sy, head.sx, head.sy);
                grad.addColorStop(0, 'rgba(180,200,235,0)');
                grad.addColorStop(1, 'rgba(255,255,255,0.9)');
                sctx.strokeStyle = grad;
                sctx.lineWidth = 2;
                sctx.beginPath();
                sctx.moveTo(tail.sx, tail.sy);
                sctx.lineTo(head.sx, head.sy);
                sctx.stroke();
                sctx.beginPath();
                sctx.arc(head.sx, head.sy, 2.5, 0, Math.PI * 2);
                sctx.fillStyle = '#ffffff';
                sctx.fill();
            }
            if (t >= 1) {
                // 落点膨胀闪光
                flashes.push({ x: m.tx, y: m.ty, z: m.tz, start: now, duration: 500, color: '#ffffff' });
                meteors.splice(i, 1);
                if (m.onArrive) m.onArrive();
            }
        }

        // ----- 诞生光束：屏幕位置发射粒子流到 3D 目标点 -----
        for (i = beams.length - 1; i >= 0; i--) {
            const b = beams[i];
            t = Math.min(1, (now - b.start) / b.duration);
            ease = t * t; // 加速飞入
            const end = project(b.tx, b.ty, b.tz);
            if (end) {
                // 沿路径绘制一串粒子（拖尾效果）
                for (let k = 0; k < 8; k++) {
                    const kt = Math.max(0, ease - k * 0.03);
                    const px = b.sx + (end.sx - b.sx) * kt;
                    const py = b.sy + (end.sy - b.sy) * kt;
                    const a = 1 - k / 8;
                    sctx.beginPath();
                    sctx.arc(px, py, (4 - k * 0.4) * (1 - t * 0.5), 0, Math.PI * 2);
                    sctx.fillStyle = 'rgba(220,232,255,' + (0.8 * a * (1 - t * 0.3)) + ')';
                    sctx.fill();
                }
            }
            if (t >= 1) {
                // 落点膨胀为新星辰的闪光
                flashes.push({ x: b.tx, y: b.ty, z: b.tz, start: now, duration: 600, color: '#ffffff' });
                beams.splice(i, 1);
                if (b.onDone) b.onDone();
            }
        }

        // ----- 湮灭：收缩为一点后爆发粒子消散 -----
        for (i = annihilations.length - 1; i >= 0; i--) {
            const a = annihilations[i];
            const elapsed = now - a.start;
            pr = project(a.x, a.y, a.z);
            if (elapsed < a.shrinkDuration) {
                // 阶段一：收缩
                if (pr) {
                    const st = elapsed / a.shrinkDuration;
                    const r = Math.max(0.5, 14 * (1 - st) * pr.scaleF);
                    sctx.beginPath();
                    sctx.arc(pr.sx, pr.sy, r, 0, Math.PI * 2);
                    sctx.fillStyle = 'rgba(255,255,255,' + (1 - st * 0.5) + ')';
                    sctx.shadowColor = a.color;
                    sctx.shadowBlur = 12;
                    sctx.fill();
                    sctx.shadowBlur = 0;
                }
            } else {
                // 阶段二：爆发为粒子消散
                if (!a.burst) {
                    a.burst = true;
                    a.burstStart = now;
                    // 生成爆发粒子（屏幕空间方向随机）
                    a.particles = [];
                    for (let k = 0; k < 30; k++) {
                        const ang = Math.random() * Math.PI * 2;
                        const spd = 1 + Math.random() * 4;
                        a.particles.push({
                            dx: Math.cos(ang) * spd,
                            dy: Math.sin(ang) * spd,
                            size: 1 + Math.random() * 2.5,
                            alpha: 0.5 + Math.random() * 0.5
                        });
                    }
                }
                const bt = (now - a.burstStart) / a.burstDuration;
                if (bt >= 1) {
                    annihilations.splice(i, 1);
                    continue;
                }
                if (pr) {
                    sctx.save();
                    sctx.globalCompositeOperation = 'lighter';
                    for (let k = 0; k < a.particles.length; k++) {
                        const p = a.particles[k];
                        const px = pr.sx + p.dx * bt * 60;
                        const py = pr.sy + p.dy * bt * 60;
                        sctx.globalAlpha = p.alpha * (1 - bt);
                        sctx.beginPath();
                        sctx.arc(px, py, p.size * (1 - bt * 0.5), 0, Math.PI * 2);
                        sctx.fillStyle = a.color;
                        sctx.fill();
                    }
                    sctx.restore();
                }
            }
        }

        // ----- 超新星：伴星汇聚主星，碰撞爆发 -----
        for (i = supernovas.length - 1; i >= 0; i--) {
            const sn = supernovas[i];
            let allArrived = true;
            // 绘制每颗汇聚中的伴星光球
            for (let k = 0; k < sn.orbs.length; k++) {
                const orb = sn.orbs[k];
                t = Math.min(1, (now - orb.start) / orb.duration);
                if (t < 1) allArrived = false;
                ease = t * t * (3 - 2 * t); // smoothstep
                const wx = orb.x + (sn.tx - orb.x) * ease;
                const wy = orb.y + (sn.ty - orb.y) * ease;
                const wz = orb.z + (sn.tz - orb.z) * ease;
                pr = project(wx, wy, wz);
                if (pr) {
                    const r = Math.max(1, 8 * (1 - ease * 0.6) * pr.scaleF);
                    const grad = sctx.createRadialGradient(pr.sx, pr.sy, 0, pr.sx, pr.sy, r * 2.5);
                    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
                    grad.addColorStop(0.4, orb.color + 'aa');
                    grad.addColorStop(1, orb.color + '00');
                    sctx.fillStyle = grad;
                    sctx.beginPath();
                    sctx.arc(pr.sx, pr.sy, r * 2.5, 0, Math.PI * 2);
                    sctx.fill();
                }
            }
            // 全部到达：爆发强光（只触发一次）
            if (allArrived && !sn.exploded) {
                sn.exploded = true;
                flashes.push({ x: sn.tx, y: sn.ty, z: sn.tz, start: now, duration: 900, color: sn.color });
                if (sn.onDone) sn.onDone();
            }
            if (sn.exploded) supernovas.splice(i, 1);
        }

        // ----- 虫洞：屏幕中央螺旋粒子漩涡 -----
        if (wormhole) {
            const cx = width / 2, cy = height / 2;
            const elapsed = now - wormhole.start;
            // 持续补充螺旋粒子
            while (wormhole.particles.length < 130) {
                wormhole.particles.push({
                    angle: Math.random() * Math.PI * 2,
                    radius: 120 + Math.random() * 100,
                    speed: 0.03 + Math.random() * 0.05,   // 角速度
                    shrink: 0.4 + Math.random() * 0.8,    // 向心收缩速度
                    size: 1 + Math.random() * 2,
                    hue: Math.random() < 0.7 ? '190,210,255' : '230,238,255' // 蓝白/冷白
                });
            }
            sctx.save();
            sctx.globalCompositeOperation = 'lighter';
            for (i = wormhole.particles.length - 1; i >= 0; i--) {
                const p = wormhole.particles[i];
                p.angle += p.speed;
                p.radius -= p.shrink;
                if (p.radius < 4) {
                    // 坠入中心后重生到外圈
                    p.radius = 140 + Math.random() * 80;
                    p.angle = Math.random() * Math.PI * 2;
                }
                const px = cx + Math.cos(p.angle) * p.radius;
                const py = cy + Math.sin(p.angle) * p.radius * 0.6; // 压扁成漩涡盘
                const a = Math.max(0, Math.min(1, (220 - p.radius) / 220)) * 0.5; // 透明度降低
                sctx.globalAlpha = a;
                sctx.beginPath();
                sctx.arc(px, py, p.size, 0, Math.PI * 2);
                sctx.fillStyle = 'rgb(' + p.hue + ')';
                sctx.fill();
            }
            // 中心亮点
            const coreGrad = sctx.createRadialGradient(cx, cy, 0, cx, cy, 26);
            coreGrad.addColorStop(0, 'rgba(255,255,255,0.85)');
            coreGrad.addColorStop(1, 'rgba(190,210,255,0)');
            sctx.globalAlpha = 1;
            sctx.fillStyle = coreGrad;
            sctx.beginPath();
            sctx.arc(cx, cy, 26, 0, Math.PI * 2);
            sctx.fill();
            sctx.restore();
        }
        // 虫洞完成：收缩后爆发扩散光环
        if (wormholeBurst) {
            const bt = (now - wormholeBurst.start) / 800;
            if (bt >= 1) {
                wormholeBurst = null;
            } else {
                const cx = width / 2, cy = height / 2;
                const r = bt * Math.max(width, height) * 0.5;
                sctx.save();
                sctx.beginPath();
                sctx.arc(cx, cy, r, 0, Math.PI * 2);
                sctx.strokeStyle = 'rgba(200,220,255,' + (0.8 * (1 - bt)) + ')';
                sctx.lineWidth = 3 * (1 - bt) + 1;
                sctx.stroke();
                sctx.restore();
            }
        }
    }

    // ---------- 性能监控与自动降级 ----------

    /**
     * 根据性能模式与降级等级应用粒子数与特性开关
     * 降级等级：0 完整 → 1 粒子减半 → 2 关闭扰动/体积光 → 3 完全 2D 模式
     */
    function applyPerfSettings() {
        // 基础尘埃数：稀疏为主，移动端减半
        let base;
        if (perfMode === 'high') base = 200;
        else if (perfMode === 'medium') base = 80;
        else if (perfMode === 'low') base = 40;
        else base = 120; // auto 初始（约 120 颗尘埃）
        if (isMobile) base = Math.floor(base / 2);
        // 自动降级：尘埃减半
        if (perfMode === 'auto' && degradeLevel >= 1) base = Math.floor(base / 2);
        nebCount = Math.min(base, nebCapacity);

        // 特性开关
        features.disturbance = perfMode !== 'low' && perfMode !== 'medium' && !(perfMode === 'auto' && degradeLevel >= 2);
        features.full3D = !(perfMode === 'auto' && degradeLevel >= 3);
        if (perfMode === 'high') { features.disturbance = true; features.full3D = true; }
        if (perfMode === 'low') { features.disturbance = false; features.full3D = true; }
    }

    /** 帧率监控：持续低于 30fps 时自动降级 */
    function monitorFps(now) {
        frameTimes.push(now);
        if (frameTimes.length > 60) frameTimes.shift();
        if (frameTimes.length >= 30) {
            const span = frameTimes[frameTimes.length - 1] - frameTimes[0];
            currentFps = Math.round(((frameTimes.length - 1) / span) * 1000);
        }
        if (perfMode !== 'auto') return;
        if (currentFps < 30 && frameTimes.length >= 60) {
            lowFpsFrames++;
            // 连续约 2 秒低帧率 → 升一级降级
            if (lowFpsFrames > 120 && degradeLevel < 3) {
                degradeLevel++;
                lowFpsFrames = 0;
                applyPerfSettings();
                console.info('[Cosmos] 帧率过低，自动降级到等级 ' + degradeLevel);
            }
        } else {
            lowFpsFrames = 0;
        }
    }

    // ---------- 主渲染循环 ----------

    let rafId = null;
    let lastFrameTime = 0;

    function renderLoop(now) {
        rafId = requestAnimationFrame(renderLoop);
        const dt = Math.min(50, now - lastFrameTime || 16.7); // 帧间隔（封顶防跳变）
        lastFrameTime = now;
        monitorFps(now);

        // 相机飞行动画插值
        if (camTween) {
            const t = Math.min(1, (now - camTween.start) / camTween.duration);
            const e = easeInOutCubic(t);
            cam.rotY = camTween.fromRotY + (camTween.toRotY - camTween.fromRotY) * e;
            cam.rotX = camTween.fromRotX + (camTween.toRotX - camTween.fromRotX) * e;
            cam.dist = camTween.fromDist + (camTween.toDist - camTween.fromDist) * e;
            cam.panX = camTween.fromPanX + (camTween.toPanX - camTween.fromPanX) * e;
            cam.panY = camTween.fromPanY + (camTween.toPanY - camTween.fromPanY) * e;
            cam.panZ = camTween.fromPanZ + (camTween.toPanZ - camTween.fromPanZ) * e;
            notifyViewChange();
            if (t >= 1) {
                const done = camTween.onDone;
                camTween = null;
                if (done) done();
            }
        } else if (!userInteracting) {
            // 惯性：松手后速度按 0.95/帧 衰减（旋转 / 平移 / 缩放）
            let moving = false;
            if (Math.abs(inertia.rotY) > 0.00005 || Math.abs(inertia.rotX) > 0.00005) {
                cam.rotY += inertia.rotY;
                cam.rotX = clampPitch(cam.rotX + inertia.rotX);
                inertia.rotY *= INERTIA_DECAY;
                inertia.rotX *= INERTIA_DECAY;
                moving = true;
            }
            if (Math.abs(inertia.panX) > 0.05 || Math.abs(inertia.panY) > 0.05) {
                panBy(inertia.panX, inertia.panY);
                inertia.panX *= INERTIA_DECAY;
                inertia.panY *= INERTIA_DECAY;
                moving = true;
            }
            if (Math.abs(inertia.zoom) > 0.0004) {
                cam.dist = clampDist(cam.dist * (1 + inertia.zoom));
                inertia.zoom *= 0.93;
                moving = true;
            }
            if (moving) {
                notifyViewChange();
            } else if (features.full3D) {
                // 持续缓慢自转 0.1°/帧
                cam.rotY += AUTO_ROTATE_SPEED;
            }
        }

        // 背景视差（CSS transform，无重绘开销）
        updateParallax();

        // 星际尘埃粒子层
        drawNebula(now, dt);

        // ----- 星辰层 -----
        sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        sctx.clearRect(0, 0, width, height);

        // 第一步：投影全部星辰并缓存（供绘制、连线、拾取共用）
        projById = new Map();
        const projected = []; // {item, pr} 用于深度排序
        const x1 = -width * 0.2, x2 = width * 1.2;
        const y1 = -height * 0.2, y2 = height * 1.2;
        for (let i = 0; i < starList.length; i++) {
            const item = starList[i];
            if (item.hidden) continue;
            const pr = project(item.x, item.y, item.z);
            if (!pr) continue;
            if (pr.sx < x1 || pr.sx > x2 || pr.sy < y1 || pr.sy > y2) continue; // 视锥裁剪
            // 缓存一份独立投影对象（复用 _proj 会被覆盖）
            const copy = { sx: pr.sx, sy: pr.sy, depth: pr.depth, scaleF: pr.scaleF };
            projById.set(item.id, copy);
            projected.push({ item: item, pr: copy });
        }
        // 深度排序：从远到近（画家算法）
        projected.sort(function (a, b) { return b.pr.depth - a.pr.depth; });

        // 第二步：星座连线（位于星辰之下）
        drawConstellationLines(now);

        // 第三步：按深度顺序绘制星辰
        const simpleModeThreshold = 0.35; // scaleF 小于此值降级为圆点
        for (let i = 0; i < projected.length; i++) {
            const p = projected[i];
            drawStar3D(p.item, p.pr, now, p.pr.scaleF < simpleModeThreshold);
        }

        // 第四步：特效（最上层）
        drawEffects(now);
    }

    // ---------- 尺寸适配 ----------

    function resize() {
        const rect = container.getBoundingClientRect();
        width = rect.width;
        height = rect.height;
        dpr = window.devicePixelRatio || 1;
        [bgCanvas, particleCanvas, starCanvas].forEach(function (c) {
            c.width = Math.round(width * dpr);
            c.height = Math.round(height * dpr);
            c.style.width = width + 'px';
            c.style.height = height + 'px';
        });
        // 屏幕变大超出纹理尺寸时重新生成星云纹理（否则复用缓存）
        if (bgTexture && (width * 1.5 > bgTexW || height * 1.5 > bgTexH)) {
            generateBackgroundTexture();
        }
        drawBackground();
        notifyViewChange();
    }

    // ---------- 拾取 ----------

    /** 命中检测：基于最近一帧投影后的屏幕坐标（最小 12px 命中半径） */
    function pickStar(sx, sy) {
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < starList.length; i++) {
            const item = starList[i];
            if (item.hidden) continue;
            const pr = projById.get(item.id);
            if (!pr) continue;
            const dx = pr.sx - sx;
            const dy = pr.sy - sy;
            const dist = Math.sqrt(dx * dx + dy * dy);
            // 命中半径：核心屏幕半径 4 倍，至少 12px
            const coreScreen = Math.max(2, item.visual.coreRadius * pr.scaleF);
            const hitR = Math.max(coreScreen * 4, 12);
            if (dist < hitR && dist < bestDist) {
                bestDist = dist;
                best = item;
            }
        }
        return best;
    }

    // ---------- 交互事件 ----------

    function pointerPos(e) {
        const rect = starCanvas.getBoundingClientRect();
        return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    function onPointerDown(e) {
        const pos = pointerPos(e);
        // 右键：星辰上弹出上下文菜单（不拖动）；空白处进入平移模式
        if (e.button === 2) {
            const hit = pickStar(pos.x, pos.y);
            if (hit) {
                if (handlers.onStarLongPress) handlers.onStarLongPress(hit.id, pos.x, pos.y);
                return;
            }
            starCanvas.setPointerCapture(e.pointerId);
            dragMode = 'pan';
            dragging = true;
            dragMoved = false;
            lastPointer = pos;
            userInteracting = true;
            camTween = null;
            resetInertia();
            return;
        }
        starCanvas.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, pos);
        if (pointers.size === 2) {
            // 双指：捏合缩放 + 中心平移并存
            const pts = Array.from(pointers.values());
            pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            pinchStartCamDist = cam.dist;
            pinchStartCenter = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
            cancelLongPress();
            dragging = false;
            return;
        }
        dragMode = 'rotate';
        dragging = true;
        dragMoved = false;
        lastPointer = pos;
        userInteracting = true;
        camTween = null; // 用户操作时中断相机飞行
        resetInertia();
        // 触摸设备：长按检测
        if (e.pointerType === 'touch') {
            const hit = pickStar(pos.x, pos.y);
            if (hit) {
                longPressStar = hit;
                longPressTimer = setTimeout(function () {
                    if (longPressStar && handlers.onStarLongPress) {
                        handlers.onStarLongPress(longPressStar.id, pos.x, pos.y);
                    }
                    longPressStar = null;
                    dragging = false;
                }, 500);
            }
        }
    }

    function cancelLongPress() {
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
        longPressStar = null;
    }

    function onPointerMove(e) {
        const pos = pointerPos(e);
        mouseScreen = pos; // 粒子扰动用
        if (pointers.has(e.pointerId)) pointers.set(e.pointerId, pos);

        // 双指：捏合缩放 + 中心拖动平移并存
        if (pointers.size === 2) {
            const pts = Array.from(pointers.values());
            const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            const center = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
            if (pinchStartDist > 0) {
                // 捏合放大 = 相机推近
                cam.dist = clampDist(pinchStartCamDist * (pinchStartDist / Math.max(1, dist)));
                // 双指中心移动 = 平移
                if (pinchStartCenter) {
                    panBy(center.x - pinchStartCenter.x, center.y - pinchStartCenter.y);
                }
                pinchStartCenter = center;
                notifyViewChange();
            }
            return;
        }

        if (dragging && lastPointer) {
            const dx = pos.x - lastPointer.x;
            const dy = pos.y - lastPointer.y;
            if (Math.abs(dx) + Math.abs(dy) > 3) {
                dragMoved = true;
                cancelLongPress();
            }
            if (dragMoved) {
                if (dragMode === 'pan') {
                    // 右键拖拽 = 平移视角（记录惯性速度）
                    panBy(dx, dy);
                    inertia.panX = dx;
                    inertia.panY = dy;
                } else {
                    // 左键拖拽 = 旋转视角（绕 Y 轴）+ 俯仰（绕 X 轴，记录惯性速度）
                    cam.rotY += dx * 0.005;
                    cam.rotX = clampPitch(cam.rotX + dy * 0.005);
                    inertia.rotY = dx * 0.005;
                    inertia.rotX = dy * 0.005;
                }
                notifyViewChange();
            }
            lastPointer = pos;
            return;
        }

        // 非拖拽：悬停检测
        const hit = pickStar(pos.x, pos.y);
        const newHover = hit ? hit.id : null;
        if (newHover !== hoveredId) {
            hoveredId = newHover;
            starCanvas.style.cursor = hoveredId ? 'pointer' : 'grab';
            if (handlers.onStarHover) handlers.onStarHover(hoveredId);
        }
    }

    function onPointerUp(e) {
        pointers.delete(e.pointerId);
        cancelLongPress();
        if (pointers.size < 2) { pinchStartDist = 0; pinchStartCenter = null; }
        if (pointers.size === 0) userInteracting = false;
        // 仅左键（旋转模式）的点击才触发选中；右键平移后不触发
        if (dragging && !dragMoved && dragMode !== 'pan') {
            const pos = pointerPos(e);
            const hit = pickStar(pos.x, pos.y);
            if (hit) {
                if (handlers.onStarClick) handlers.onStarClick(hit.id);
            } else if (handlers.onCanvasClick) {
                handlers.onCanvasClick();
            }
        }
        dragging = false;
        dragMode = null;
        lastPointer = null;
    }

    function onPointerCancel(e) {
        pointers.delete(e.pointerId);
        cancelLongPress();
        dragging = false;
        dragMode = null;
        lastPointer = null;
        userInteracting = false;
        if (pointers.size < 2) { pinchStartDist = 0; pinchStartCenter = null; }
    }

    /** 滚轮：相机前后推进（即时响应 + 惯性滑行） */
    function onWheel(e) {
        e.preventDefault();
        // 负脉冲 = 推近，正脉冲 = 拉远
        const impulse = (e.deltaY < 0 ? -1 : 1) * 0.06;
        cam.dist = clampDist(cam.dist * (1 + impulse)); // 即时响应
        // 叠加惯性速度（多次滚动会累积，封顶防止冲出）
        inertia.zoom = Math.max(-0.25, Math.min(0.25, inertia.zoom + impulse * 0.6));
        notifyViewChange();
    }

    /** 双击：复位视角 */
    function onDblClick() {
        resetView(null);
    }

    // ---------- 相机飞行 ----------

    /** 启动相机 tween（easeInOutCubic，0.8 秒，含 pan 插值） */
    function startCamTween(toRotY, toRotX, toDist, toPanX, toPanY, toPanZ, onDone) {
        resetInertia(); // 飞行期间清零惯性
        camTween = {
            fromRotY: cam.rotY, fromRotX: cam.rotX, fromDist: cam.dist,
            fromPanX: cam.panX, fromPanY: cam.panY, fromPanZ: cam.panZ,
            toRotY: toRotY, toRotX: toRotX, toDist: toDist,
            toPanX: toPanX, toPanY: toPanY, toPanZ: toPanZ,
            start: performance.now(),
            duration: 800,
            onDone: onDone
        };
    }

    /**
     * 相机平滑飞到某颗星辰前方（0.8 秒 easeInOutCubic）
     * 将观察目标点平移到星辰位置使其居中，距离收敛到舒适区间
     */
    function flyToStar(x, y, z, onDone) {
        const toDist = Math.max(300, Math.min(1600, cam.dist));
        startCamTween(cam.rotY, cam.rotX, toDist, x, y, z, onDone);
    }

    /** 复位视角（回星图中心：旋转/俯仰/距离/平移全部归零） */
    function resetView(onDone) {
        startCamTween(0, 0, DEFAULT_DIST, 0, 0, 0, onDone);
    }

    // ---------- 公开特效 API ----------

    /** 生成流星：从星系边缘随机方向飞向 3D 目标点（导入动画） */
    function spawnMeteor(targetX, targetY, targetZ, onArrive) {
        // 在目标外侧随机方向取起点
        const ang = Math.random() * Math.PI * 2;
        const r = 700 + Math.random() * 400;
        meteors.push({
            x: targetX + Math.cos(ang) * r,
            y: targetY + (Math.random() - 0.5) * 400,
            z: targetZ + Math.sin(ang) * r,
            tx: targetX, ty: targetY, tz: targetZ,
            start: performance.now(),
            duration: 600 + Math.random() * 400,
            onArrive: onArrive
        });
    }

    /** 星辰诞生：从面板屏幕位置发射光束（粒子流）到 3D 目标点 */
    function spawnBirthBeam(screenX, screenY, targetX, targetY, targetZ, onDone) {
        beams.push({
            sx: screenX, sy: screenY,
            tx: targetX, ty: targetY, tz: targetZ,
            start: performance.now(),
            duration: 700,
            onDone: onDone
        });
    }

    /** 星辰湮灭：收缩为一点后爆发为粒子消散 */
    function spawnAnnihilation(x, y, z, color) {
        annihilations.push({
            x: x, y: y, z: z,
            color: color || '#dbe6ff',
            start: performance.now(),
            shrinkDuration: 300,
            burstDuration: 700,
            burst: false,
            particles: null
        });
    }

    /**
     * 超新星合并：伴星向主星汇聚，碰撞爆发强光
     * @param {object} mainStar 主星（含 x,y,z）
     * @param {Array} companions 伴星星辰数组
     * @param {Function} onDone 全部汇聚爆发完成回调
     */
    function spawnSupernova(mainStar, companions, onDone) {
        const now = performance.now();
        const orbs = companions.map(function (c, idx) {
            return {
                x: c.x, y: c.y, z: c.z,
                color: Stars.PLATFORM_COLORS[c.platformType] || '#90a4ae',
                start: now + idx * 120, // 依次出发
                duration: 600
            };
        });
        supernovas.push({
            tx: mainStar.x, ty: mainStar.y, tz: mainStar.z,
            color: Stars.PLATFORM_COLORS[mainStar.platformType] || '#dbe6ff',
            orbs: orbs,
            exploded: false,
            onDone: onDone
        });
    }

    /** 显示虫洞（螺旋粒子漩涡） */
    function showWormhole() {
        wormhole = { start: performance.now(), particles: [] };
        wormholeBurst = null;
    }

    /** 隐藏虫洞（burst=true 播放收缩爆发光环） */
    function hideWormhole(burst) {
        wormhole = null;
        if (burst) wormholeBurst = { start: performance.now() };
    }

    /** 星座视图聚焦：飞向一组星辰的质心 */
    function focusStars(ids) {
        if (!ids || ids.length === 0) return;
        let sx = 0, sy = 0, sz = 0, n = 0;
        ids.forEach(function (id) {
            const s = Stars.getById(id);
            if (s) { sx += s.x; sy += s.y; sz += (s.z || 0); n++; }
        });
        if (n === 0) return;
        flyToStar(sx / n, sy / n, sz / n, null);
    }

    // ---------- 公开 API ----------

    /** 初始化引擎：创建三层画布并启动渲染循环 */
    function init(containerEl) {
        container = containerEl;
        bgCanvas = document.createElement('canvas');
        particleCanvas = document.createElement('canvas');
        starCanvas = document.createElement('canvas');
        bgCanvas.className = 'cosmos-layer bg-layer';
        particleCanvas.className = 'cosmos-layer particle-layer';
        starCanvas.className = 'cosmos-layer star-layer';
        container.appendChild(bgCanvas);
        container.appendChild(particleCanvas);
        container.appendChild(starCanvas);
        bctx = bgCanvas.getContext('2d');
        pctx = particleCanvas.getContext('2d');
        sctx = starCanvas.getContext('2d');

        generateNebulaSprites();
        generateStarGlowSprite();
        // 尘埃粒子池按最大容量构建（稀疏尘埃，数量远小于旧版星云粒子）
        buildNebulaPool(isMobile ? 120 : 240);
        applyPerfSettings();
        resize();
        // 尺寸确定后生成写实星云纹理并重绘背景
        generateBackgroundTexture();
        drawBackground();
        window.addEventListener('resize', resize);

        // 绑定交互事件
        starCanvas.addEventListener('pointerdown', onPointerDown);
        starCanvas.addEventListener('pointermove', onPointerMove);
        starCanvas.addEventListener('pointerup', onPointerUp);
        starCanvas.addEventListener('pointercancel', onPointerCancel);
        starCanvas.addEventListener('wheel', onWheel, { passive: false });
        starCanvas.addEventListener('dblclick', onDblClick);
        // 阻止画布上的右键默认菜单（右键用于平移/星辰上下文菜单）
        starCanvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
        starCanvas.style.touchAction = 'none';
        // 鼠标离开时取消扰动
        starCanvas.addEventListener('pointerleave', function () {
            mouseScreen = { x: -9999, y: -9999 };
        });

        rafId = requestAnimationFrame(renderLoop);
    }

    /** 注入渲染列表（每项含 id/x/y/z/color/visual/dim/hidden/platform/strength） */
    function setStars(items) {
        starList = items;
        pruneBreathSeeds();
    }

    function setSelected(id) { selectedId = id; }
    function setHovered(id) { hoveredId = id; }

    /** 注册事件回调 */
    function on(name, fn) {
        if (name in handlers) handlers[name] = fn;
    }

    /** 设置性能模式：auto / high / medium / low */
    function setPerfMode(mode) {
        if (['auto', 'high', 'medium', 'low'].indexOf(mode) === -1) return;
        perfMode = mode;
        degradeLevel = 0; // 手动切换时重置降级等级
        lowFpsFrames = 0;
        applyPerfSettings();
    }

    /** 获取当前帧率 */
    function getFps() { return currentFps; }

    /** 当前相机信息 */
    function getView() {
        return { rotY: cam.rotY, rotX: cam.rotX, dist: cam.dist, fps: currentFps };
    }

    return {
        init: init,
        setStars: setStars,
        setSelected: setSelected,
        setHovered: setHovered,
        on: on,
        flyToStar: flyToStar,
        resetView: resetView,
        focusStars: focusStars,
        spawnMeteor: spawnMeteor,
        spawnBirthBeam: spawnBirthBeam,
        spawnAnnihilation: spawnAnnihilation,
        spawnSupernova: spawnSupernova,
        showWormhole: showWormhole,
        hideWormhole: hideWormhole,
        setPerfMode: setPerfMode,
        getFps: getFps,
        getView: getView
    };
})();
