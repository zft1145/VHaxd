'use strict';

const API_BASE = 'https://vhaxt.zft1145.top';
const MODULE_VERSION_BASE = 'https://plum.now61.cn/f/L6MUy/VHax_';

// ===================== 兜底配置 =====================
// 页面渲染不再依赖接口：这份静态数据先让版本号和下载链接立即可用，
// /api/config 成功返回后再覆盖。接口慢、挂掉、返回空都不会让整站不可用。
const SITE_CONFIG = {
    latestVersion: 'V1.0.19',
    moduleMode: 'version',
    moduleUrl: '',
    lowFrameworkUrl: 'https://plum.now61.cn/f/B0eiY/LSPatch_0.6.apk',
    lowPatchedUrl: 'https://plum.now61.cn/f/dpyU6/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.0.6.apk',
    highFrameworkUrl: 'https://plum.now61.cn/f/mryhX/LSPatch0.8.apk',
    highPatchedUrl: 'https://plum.now61.cn/f/9LgcP/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.LSPatch0.8.apk',
    backupFrameworkUrl: 'https://plum.now61.cn/f/KAMuy/%E5%8E%9F%E5%AD%90_1.8.apk',
    backupPatchedUrl: 'https://plum.now61.cn/f/OE1f1/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.%E5%8E%9F%E5%AD%901.8.apk'
};

// 只接受这些字段，避免接口返回的任意键污染配置
const CONFIG_FIELDS = [
    'latestVersion', 'moduleMode', 'moduleUrl',
    'lowFrameworkUrl', 'lowPatchedUrl',
    'highFrameworkUrl', 'highPatchedUrl',
    'backupFrameworkUrl', 'backupPatchedUrl'
];

const versionDisplay = document.getElementById('v1');
const mainPanel = document.getElementById('p1');
const downloadOverlay = document.getElementById('o1');
const downloadTitle = document.getElementById('o3');
const downloadItemsEl = document.getElementById('o4');
const backBtn = document.getElementById('b1');
const globalGlow = document.getElementById('g1');
const detectResultEl = document.getElementById('d1');
const cardLow = document.getElementById('c2');
const cardHigh = document.getElementById('c3');
const particleCanvas = document.getElementById('c1');

versionDisplay.textContent = SITE_CONFIG.latestVersion;

// ===================== 模块链接 =====================
function getModuleUrl() {
    if (SITE_CONFIG.moduleMode === 'url') {
        return SITE_CONFIG.moduleUrl || '';
    }
    const ver = String(SITE_CONFIG.latestVersion || '').replace(/^V/i, '');
    if (!ver || ver === '加载中...') return '';
    return MODULE_VERSION_BASE + encodeURIComponent(ver) + '.apk';
}

// 把真实 URL 写到 module 卡片的 href 上（不要 target="_blank"）
function updateModuleCardHref() {
    const url = getModuleUrl();
    if (!url) return;
    const cards = document.querySelectorAll('.opt-x[data-type="module"]');
    for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        card.setAttribute('href', url);
        // 关键：去掉 target，让浏览器同页处理（APK 会自动触发下载）
        card.removeAttribute('target');
        card.removeAttribute('rel');
    }
}

// 首屏就先把兜底链接写进去，保证"点了能跳"
updateModuleCardHref();

// ===================== 下载数据 =====================
function getDownloadData() {
    return {
        low: {
            title: '低版本适配端 + 框架',
            items: [
                { name: 'LSPatch 0.6 框架', desc: '低版本安卓框架', url: SITE_CONFIG.lowFrameworkUrl },
                { name: '修补后的适配端', desc: '我的世界3.9.5 精简修补 LSPatch0.6', url: SITE_CONFIG.lowPatchedUrl }
            ]
        },
        high: {
            title: '高版本适配端 + 框架',
            items: [
                { name: 'LSPatch 0.8 框架', desc: '高版本安卓框架', url: SITE_CONFIG.highFrameworkUrl },
                { name: '修补后的适配端', desc: '我的世界3.9.5 精简修补 LSPatch0.8', url: SITE_CONFIG.highPatchedUrl }
            ]
        },
        backup: {
            title: '高版本备用框架 + 适配端',
            items: [
                { name: '原子 1.8 框架', desc: '高版本备用框架', url: SITE_CONFIG.backupFrameworkUrl },
                { name: '修补后的适配端', desc: '我的世界3.9.5 精简修补 原子1.8', url: SITE_CONFIG.backupPatchedUrl }
            ]
        }
    };
}

function fetchRemoteConfig() {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(function () { controller.abort(); }, 8000) : null;

    return fetch(API_BASE + '/api/config', {
        cache: 'no-store',
        signal: controller ? controller.signal : undefined
    })
        .then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
        })
        .then(function (cfg) {
            // 只挑白名单字段，且必须是字符串；接口返回残缺数据时保留兜底值
            if (!cfg || typeof cfg !== 'object') return;
            let changed = false;
            CONFIG_FIELDS.forEach(function (f) {
                if (typeof cfg[f] === 'string' && cfg[f]) {
                    SITE_CONFIG[f] = cfg[f];
                    changed = true;
                }
            });
            // moduleMode 允许是空字符串之外的两个合法值
            if (cfg.moduleMode !== 'url' && cfg.moduleMode !== 'version') {
                SITE_CONFIG.moduleMode = SITE_CONFIG.moduleMode || 'version';
            }
            if (!changed) return;
            versionDisplay.textContent = SITE_CONFIG.latestVersion;
            updateModuleCardHref();
        })
        .catch(function (e) {
            // 关键：失败时保留兜底版本号与链接，不再把界面改成"加载失败"
            console.warn('[VHax] 远程配置加载失败，已使用内置兜底配置', e);
        })
        .finally(function () {
            if (timer) clearTimeout(timer);
        });
}

// ===================== 下载面板 =====================
function openDownload(type) {
    const data = getDownloadData()[type];
    if (!data) return;

    downloadTitle.textContent = data.title;
    downloadItemsEl.innerHTML = '';

    data.items.forEach(function (item) {
        const container = document.createElement('div');
        container.className = 'dl-item';

        const infoDiv = document.createElement('div');
        const nameDiv = document.createElement('div');
        nameDiv.className = 'dl-in';
        nameDiv.textContent = item.name;
        const descDiv = document.createElement('div');
        descDiv.className = 'dl-id';
        descDiv.textContent = item.desc;
        infoDiv.appendChild(nameDiv);
        infoDiv.appendChild(descDiv);

        const btn = document.createElement('a');
        btn.className = 'dl-bt';
        btn.href = item.url;
        btn.rel = 'noopener';
        btn.textContent = '下载';

        container.appendChild(infoDiv);
        container.appendChild(btn);
        downloadItemsEl.appendChild(container);
    });

    downloadOverlay.classList.add('on');
    mainPanel.classList.add('off');
}

function closeDownload() {
    downloadOverlay.classList.remove('on');
    mainPanel.classList.remove('off');
    globalGlow.classList.remove('off');
    mainPanel.style.animation = 'none';
    void mainPanel.offsetWidth;
    mainPanel.style.animation = 'pIn 0.8s cubic-bezier(0.16,1,0.3,1) forwards';
}

backBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    closeDownload();
});

downloadOverlay.addEventListener('click', function (e) {
    if (e.target === downloadOverlay) closeDownload();
});

document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && downloadOverlay.classList.contains('on')) closeDownload();
});

// ===================== 辉光球 =====================
function updateGlowPosition(x, y) {
    document.documentElement.style.setProperty('--s', x + 'px');
    document.documentElement.style.setProperty('--t', y + 'px');
}
window.addEventListener('mousemove', function (e) {
    updateGlowPosition(e.clientX, e.clientY);
}, { passive: true });
window.addEventListener('touchmove', function (e) {
    if (e.touches.length > 0) updateGlowPosition(e.touches[0].clientX, e.touches[0].clientY);
}, { passive: true });

// ===================== 署名 =====================
const footerBar = document.createElement('div');
footerBar.className = 'fb-x';
footerBar.textContent = 'by 代理XTZ';
document.body.appendChild(footerBar);

// ===================== 彩蛋 =====================
let longPressTimer = null;
let pressStartX = 0;
let pressStartY = 0;
let isPressing = false;
const MOVEMENT_THRESHOLD = 10;
const eggTextParts = ['D', 'e', 'v', '左', '良', '玉', ':', '后', '面', '更', '!'];

function createEggLayer() {
    const layer = document.createElement('div');
    layer.style.cssText = 'position:fixed;inset:0;z-index:200;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.85);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);';
    const content = document.createElement('div');
    content.textContent = eggTextParts.join('');
    content.style.cssText = 'font-size:36px;color:#ffd700;text-shadow:0 0 40px rgba(255,215,0,1);font-family:-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;animation:eggBounce 0.8s ease infinite alternate;';
    layer.appendChild(content);
    document.body.appendChild(layer);
    return layer;
}

function showEasterEgg() {
    if (downloadOverlay.classList.contains('on')) return;
    const eggLayer = createEggLayer();
    setTimeout(function () { eggLayer.remove(); }, 2000);
}

function cancelLongPress() {
    if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
    }
    isPressing = false;
}

function startLongPress(e) {
    if (downloadOverlay.classList.contains('on')) return;
    cancelLongPress();
    isPressing = true;
    if (e.touches) {
        pressStartX = e.touches[0].clientX;
        pressStartY = e.touches[0].clientY;
    } else {
        pressStartX = e.clientX;
        pressStartY = e.clientY;
    }
    longPressTimer = setTimeout(function () {
        if (isPressing) showEasterEgg();
        cancelLongPress();
    }, 1000);
}

function moveLongPress(e) {
    if (!isPressing) return;
    let currentX, currentY;
    if (e.touches) {
        currentX = e.touches[0].clientX;
        currentY = e.touches[0].clientY;
    } else {
        currentX = e.clientX;
        currentY = e.clientY;
    }
    const dx = currentX - pressStartX;
    const dy = currentY - pressStartY;
    if (dx * dx + dy * dy > MOVEMENT_THRESHOLD * MOVEMENT_THRESHOLD) {
        cancelLongPress();
    }
}

footerBar.addEventListener('touchstart', startLongPress, { passive: true });
footerBar.addEventListener('touchmove', moveLongPress, { passive: true });
footerBar.addEventListener('touchend', cancelLongPress, { passive: true });
footerBar.addEventListener('touchcancel', cancelLongPress, { passive: true });
footerBar.addEventListener('mousedown', startLongPress);
footerBar.addEventListener('mousemove', moveLongPress);
footerBar.addEventListener('mouseup', cancelLongPress);
footerBar.addEventListener('mouseleave', cancelLongPress);

// ===================== 卡片滑动描边 =====================
function getHoverableCards() {
    return Array.from(document.querySelectorAll('.opt-x, .dl-item'));
}
function clearAllHoverEffects() {
    getHoverableCards().forEach(function (card) { card.classList.remove('hv'); });
}
function isPointInElement(el, x, y) {
    const rect = el.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}
document.addEventListener('touchmove', function (e) {
    if (!e.touches || e.touches.length === 0) return;
    const touch = e.touches[0];
    const x = touch.clientX;
    const y = touch.clientY;
    let hovered = null;
    const cards = getHoverableCards();
    for (let i = 0; i < cards.length; i++) {
        if (isPointInElement(cards[i], x, y)) { hovered = cards[i]; break; }
    }
    const currentHovered = document.querySelector('.hv');
    if (currentHovered !== hovered) {
        clearAllHoverEffects();
        if (hovered) hovered.classList.add('hv');
    }
}, { passive: true });
document.addEventListener('touchend', function () {
    setTimeout(clearAllHoverEffects, 400);
}, { passive: true });

// ===================== 一级卡片交互 =====================
const oneLevelCards = Array.from(document.querySelectorAll('.opt-x'));
let lastTouchHandledTimestamp = 0;
let isTouching = false;
let touchStartX = 0;
let touchStartY = 0;

oneLevelCards.forEach(function (card) {
    const type = card.dataset.type;
    if (!type) return;

    // ============ module 类型：走 <a href> 同页跳转 ============
    if (type === 'module') {
        card.addEventListener('touchstart', function () {
            if (downloadOverlay.classList.contains('on')) return;
            card.classList.add('prs');
        }, { passive: true });
        card.addEventListener('touchend', function () {
            setTimeout(function () { card.classList.remove('prs'); }, 200);
        }, { passive: true });
        card.addEventListener('touchcancel', function () {
            card.classList.remove('prs');
        }, { passive: true });
        card.addEventListener('mousedown', function () {
            if (downloadOverlay.classList.contains('on')) return;
            card.classList.add('prs');
        });
        card.addEventListener('mouseup', function () {
            card.classList.remove('prs');
        });
        card.addEventListener('mouseleave', function () {
            card.classList.remove('hv');
            card.classList.remove('prs');
        });

        // 兜底：如果 href 还是 "#"，用 JS 同步跳转
        card.addEventListener('click', function (e) {
            if (downloadOverlay.classList.contains('on')) {
                e.preventDefault();
                return;
            }
            const href = card.getAttribute('href');
            if (!href || href === '#' || href.indexOf('http') !== 0) {
                e.preventDefault();
                const url = getModuleUrl();
                if (url) {
                    window.location.href = url;
                }
            }
            // href 有效则不阻止，浏览器同页跳转
        });
        return;
    }

    // ============ 其他类型：打开下载面板 ============
    function handleActivate() {
        card.classList.add('prs');
        setTimeout(function () {
            card.classList.remove('prs');
            openDownload(type);
        }, 180);
    }

    card.addEventListener('touchstart', function (e) {
        if (downloadOverlay.classList.contains('on')) return;
        isTouching = true;
        if (e.touches.length > 0) {
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
        }
        card.classList.add('prs');
    }, { passive: true });

    card.addEventListener('touchmove', function (e) {
        if (!isTouching || downloadOverlay.classList.contains('on')) return;
        if (e.touches.length > 0) {
            const dx = e.touches[0].clientX - touchStartX;
            const dy = e.touches[0].clientY - touchStartY;
            if (dx * dx + dy * dy > 100) card.classList.remove('prs');
        }
    }, { passive: true });

    card.addEventListener('touchend', function () {
        if (downloadOverlay.classList.contains('on')) {
            isTouching = false;
            card.classList.remove('prs');
            return;
        }
        const wasPressed = card.classList.contains('prs');
        card.classList.remove('prs');
        if (isTouching && wasPressed) {
            lastTouchHandledTimestamp = Date.now();
            handleActivate();
        }
        isTouching = false;
    }, { passive: true });

    card.addEventListener('touchcancel', function () {
        isTouching = false;
        card.classList.remove('prs');
    }, { passive: true });

    card.addEventListener('mousedown', function () {
        if (downloadOverlay.classList.contains('on')) return;
        card.classList.add('prs');
    });
    card.addEventListener('mouseup', function () {
        card.classList.remove('prs');
    });
    card.addEventListener('mouseleave', function () {
        card.classList.remove('hv');
        card.classList.remove('prs');
    });
    card.addEventListener('click', function (e) {
        e.preventDefault();
        if (downloadOverlay.classList.contains('on')) return;
        e.stopPropagation();
        if (Date.now() - lastTouchHandledTimestamp < 300) return;
        handleActivate();
    });
});

// ===================== 设备检测 =====================
(function detectDevice() {
    const ua = navigator.userAgent || '';
    const isMacOS = /Macintosh|Mac OS X/i.test(ua) && !/iPhone|iPad|iPod|iOS/i.test(ua);
    const isWindows = /Windows/i.test(ua);
    const isAppleDevice = /iPhone|iPad|iPod|iOS/i.test(ua);
    const isAndroid = /Android/i.test(ua);

    function show(msg, className) {
        detectResultEl.className = 'dt-x on ' + (className || '');
        detectResultEl.innerHTML = msg;
    }

    if (isMacOS) { show('<strong>检测到 macOS</strong> — VHax是安卓Xposed模块，不支持macOS系统。', 'w1'); return; }
    if (isWindows) { show('<strong>检测到 Windows</strong> — VHax是安卓Xposed模块，不支持Windows系统。', 'w1'); return; }
    if (isAppleDevice) { show('<strong>检测到苹果设备</strong> — VHax是安卓Xposed模块，不支持苹果IOS系统。', 'w1'); return; }
    if (isAndroid) {
        const m = ua.match(/Android\s+([0-9]+)/i);
        if (m && m[1]) {
            const ver = parseInt(m[1], 10);
            if (ver < 9) {
                show('<strong>您的安卓版本过老</strong> — 检测到Android ' + ver + '，需要升级至安卓9及以上才能使用。', 'w2');
                return;
            }
            if (ver >= 15) {
                cardHigh.classList.add('rec');
                show('<strong>推荐高版本适配端</strong> — Android ' + ver + ' · 请下载绿色标记版本。');
            } else {
                cardLow.classList.add('rec');
                show('<strong>推荐低版本适配端</strong> — Android ' + ver + ' · 请下载绿色标记版本。');
            }
        }
        return;
    }
    show('<strong>请使用安卓设备访问</strong> — VHax是安卓Xposed模块，需要安卓9及以上系统。', 'w3');
})();

// ===================== 粒子 =====================
(function initParticles() {
    const ctx = particleCanvas.getContext('2d');
    let particles = [];
    let animationId = null;
    let isAnimating = false;
    let initialized = false;

    function resizeCanvas() {
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        particleCanvas.width = window.innerWidth * dpr;
        particleCanvas.height = window.innerHeight * dpr;
        particleCanvas.style.width = window.innerWidth + 'px';
        particleCanvas.style.height = window.innerHeight + 'px';
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function spawnParticles() {
        resizeCanvas();
        const rect = mainPanel.getBoundingClientRect();
        particles = [];
        for (let i = 0; i < 25; i++) {
            particles.push({
                x: rect.left + Math.random() * rect.width,
                y: rect.top + Math.random() * rect.height,
                r: Math.random() * 2 + 0.5,
                vx: (Math.random() - 0.5) * 0.4,
                vy: (Math.random() - 0.5) * 0.4
            });
        }
    }

    function draw() {
        animationId = null;
        if (!isAnimating) return;
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        const rect = mainPanel.getBoundingClientRect();
        const left = rect.left, top = rect.top;
        const right = rect.left + rect.width;
        const bottom = rect.top + rect.height;

        ctx.beginPath();
        particles.forEach(function (p) {
            p.x += p.vx; p.y += p.vy;
            if (p.x < left) p.x = right;
            if (p.x > right) p.x = left;
            if (p.y < top) p.y = bottom;
            if (p.y > bottom) p.y = top;
            ctx.moveTo(p.x + p.r, p.y);
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        });
        ctx.fillStyle = 'rgba(200,220,255,0.8)';
        ctx.fill();
        animationId = requestAnimationFrame(draw);
    }

    function startAnimation() {
        if (isAnimating) return;
        isAnimating = true;
        if (animationId === null) animationId = requestAnimationFrame(draw);
    }

    function stopAnimation() {
        isAnimating = false;
        if (animationId !== null) {
            cancelAnimationFrame(animationId);
            animationId = null;
        }
    }

    setTimeout(function () {
        if (!initialized) {
            spawnParticles();
            initialized = true;
            startAnimation();
        }
    }, 700);

    let resizeTimeout;
    window.addEventListener('resize', function () {
        clearTimeout(resizeTimeout);
        resizeTimeout = setTimeout(function () {
            if (initialized) spawnParticles();
        }, 200);
    }, { passive: true });

    document.addEventListener('visibilitychange', function () {
        if (document.hidden) stopAnimation();
        else startAnimation();
    });

    window.addEventListener('pagehide', stopAnimation);
})();

// ===================== 启动 =====================
// 自检：如果关键节点对不上（典型情况是部署时 app.js 与 index.html 版本不一致，
// 或浏览器缓存了旧文件），明确报出来，避免出现"版本号空白 + 链接点不动"这种哑故障。
(function selfCheck() {
    const missing = [];
    if (!versionDisplay) missing.push('#v1（版本号）');
    if (!mainPanel) missing.push('#p1（主面板）');
    if (!downloadItemsEl) missing.push('#o4（下载列表）');
    if (!particleCanvas) missing.push('#c1（背景画布）');
    if (missing.length) {
        console.error('[VHax] 页面结构不匹配，缺少节点：' + missing.join('、') +
            ' —— 请确认 index.html 与 app.js 是同一版本，并强制刷新（Ctrl+F5）清缓存。');
    }
    if (!versionDisplay) return;   // 缺关键节点就退出，避免脚本整体中断
    fetchRemoteConfig();
})();