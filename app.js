'use strict';

const API_BASE = 'https://vhaxt.zft1145.top';
const DEFAULT_DOWNLOAD_BASE = 'https://plum.now61.cn/f/L6MUy/';
const DEFAULT_FALLBACK_URL = 'https://www.mediafire.com/folder/fd88l4mczq3y1/Release';
const DEFAULT_FALLBACK_HINT = '网盘页面里点击文件，再点下载图标即可获取';

function joinDownloadUrl(base, filename) {
    const b = (typeof base === 'string' && base.trim()) ? base.trim() : DEFAULT_DOWNLOAD_BASE;
    return b.replace(/\/+$/, '') + '/' + filename;
}

const SITE_CONFIG = {
    latestVersion: '加载中...',
    moduleMode: 'version',
    moduleUrl: '',
    downloadBase: DEFAULT_DOWNLOAD_BASE,
    noticeTitle: '',
    noticeText: '',
    fallbackUrl: DEFAULT_FALLBACK_URL,
    fallbackHint: DEFAULT_FALLBACK_HINT,
    lowFrameworkUrl: '',
    lowPatchedUrl: '',
    highFrameworkUrl: '',
    highPatchedUrl: '',
    backupFrameworkUrl: '',
    backupPatchedUrl: ''
};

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

const noticeBox = document.getElementById('nt1');
const noticeTitleEl = document.getElementById('nt2');
const noticeBodyEl = document.getElementById('nt3');

const fallbackOverlay = document.getElementById('f1');
const fallbackMsgEl = document.getElementById('f3');
const fallbackHintEl = document.getElementById('f4');
const fallbackGoEl = document.getElementById('f5');
const fallbackCloseBtn = document.getElementById('f6');
const fallbackRetryBtn = document.getElementById('f7');

versionDisplay.textContent = SITE_CONFIG.latestVersion;

function getModuleUrl() {
    if (SITE_CONFIG.moduleMode === 'url') {
        return SITE_CONFIG.moduleUrl || '';
    }
    const ver = (SITE_CONFIG.latestVersion || '').replace(/^V/i, '');
    if (!ver || ver === '加载中...') return '';
    return joinDownloadUrl(SITE_CONFIG.downloadBase, 'VHax_' + ver + '.apk');
}

function updateModuleCardHref() {
    const url = getModuleUrl();
    if (!url) return;
    const cards = document.querySelectorAll('.opt-x[data-type="module"]');
    for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        card.setAttribute('href', url);
        card.removeAttribute('target');
        card.removeAttribute('rel');
    }
}

function renderNotice() {
    const title = (SITE_CONFIG.noticeTitle || '').trim();
    const text = (SITE_CONFIG.noticeText || '').trim();
    if (!title && !text) {
        noticeBox.hidden = true;
        return;
    }
    noticeTitleEl.textContent = title || '公告';
    noticeBodyEl.textContent = text;
    noticeBodyEl.hidden = !text;
    noticeBox.hidden = false;
    noticeBox.style.animation = 'none';
    void noticeBox.offsetWidth;
    noticeBox.style.animation = 'fadeInDown 0.6s ease forwards';
}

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
                { name: 'LSPatch 1.2 框架', desc: '高版本安卓框架', url: SITE_CONFIG.highFrameworkUrl },
                { name: '修补后的适配端', desc: '我的世界3.9.5 精简修补 LSPatch1.2', url: SITE_CONFIG.highPatchedUrl }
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
    return fetch(API_BASE + '/api/config', { cache: 'no-store' })
        .then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
        })
        .then(function (cfg) {
            Object.assign(SITE_CONFIG, cfg);
            
            // 自动将文件名拼接为真实链接，并处理中文编码
            const urlFields = [
                'lowFrameworkUrl', 'lowPatchedUrl',
                'highFrameworkUrl', 'highPatchedUrl',
                'backupFrameworkUrl', 'backupPatchedUrl'
            ];
            
            urlFields.forEach(function(f) {
                const val = SITE_CONFIG[f];
                if (val && !val.startsWith('http')) {
                    SITE_CONFIG[f] = joinDownloadUrl(SITE_CONFIG.downloadBase, encodeURIComponent(val));
                }
            });

            versionDisplay.textContent = SITE_CONFIG.latestVersion;
            updateModuleCardHref();
            renderNotice();
        })
        .catch(function (e) {
            console.warn('配置加载失败', e);
            versionDisplay.textContent = '加载失败';
        });
}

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
    if (e.key !== 'Escape') return;
    if (fallbackOverlay.classList.contains('on')) { closeFallback(); return; }
    if (downloadOverlay.classList.contains('on')) closeDownload();
});

// ========== 模块直链失败 → 提示备用链接 ==========
const FALLBACK_TEXT = {
    not_found: '模块直链当前返回 404，文件可能已被移除或改名。',
    gone: '模块直链已失效（410）。',
    network_error: '连接下载服务器失败，可能是网络或服务器异常。',
    no_url: '还没有配置模块下载地址。',
    method_not_allowed: '下载服务器拒绝访问该直链。',
    forbidden: '下载服务器拒绝访问该直链（403）。'
};

function fallbackMessageFor(reason, status) {
    if (FALLBACK_TEXT[reason]) return FALLBACK_TEXT[reason];
    if (status) return '模块直链当前无法访问（HTTP ' + status + '）。';
    return '模块直链当前无法访问。';
}

function getFallbackUrl() {
    const u = (SITE_CONFIG.fallbackUrl || '').trim();
    return u || DEFAULT_FALLBACK_URL;
}

function getFallbackHint() {
    const h = (SITE_CONFIG.fallbackHint || '').trim();
    return h;
}

function openFallback(reason, status) {
    const url = getFallbackUrl();
    fallbackMsgEl.textContent = fallbackMessageFor(reason, status);
    const hint = getFallbackHint();
    if (hint) {
        fallbackHintEl.textContent = hint;
        fallbackHintEl.hidden = false;
    } else {
        fallbackHintEl.hidden = true;
        fallbackHintEl.textContent = '';
    }
    if (url) {
        fallbackGoEl.href = url;
        fallbackGoEl.hidden = false;
    } else {
        fallbackGoEl.removeAttribute('href');
        fallbackGoEl.hidden = true;
    }
    fallbackOverlay.classList.add('on');
}

function closeFallback() {
    fallbackOverlay.classList.remove('on');
}

fallbackCloseBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    closeFallback();
});

fallbackOverlay.addEventListener('click', function (e) {
    if (e.target === fallbackOverlay) closeFallback();
});

// 检测模块直链是否可下载；网络异常时按「未知」处理，不拦用户
let moduleStatusPromise = null;

function fetchModuleStatus() {
    if (moduleStatusPromise) return moduleStatusPromise;
    moduleStatusPromise = fetch(API_BASE + '/api/module/status', { cache: 'no-store' })
        .then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
        })
        .then(function (data) {
            if (data && typeof data.fallbackUrl === 'string' && data.fallbackUrl) {
                SITE_CONFIG.fallbackUrl = data.fallbackUrl;
            }
            if (data && typeof data.fallbackHint === 'string') {
                SITE_CONFIG.fallbackHint = data.fallbackHint;
            }
            return data;
        })
        .catch(function () {
            moduleStatusPromise = null;
            return null;
        });
    return moduleStatusPromise;
}

function goWithFallbackOrBlock(reason, status) {
    openFallback(reason, status);
}

fallbackRetryBtn.addEventListener('click', function () {
    const btn = fallbackRetryBtn;
    btn.disabled = true;
    btn.textContent = '检测中...';
    moduleStatusPromise = null;
    fetchModuleStatus().then(function (data) {
        btn.disabled = false;
        btn.textContent = '重试直链';
        if (!data) {
            fallbackMsgEl.textContent = '检测服务没有响应，请稍后再试或直接用备用链接。';
            return;
        }
        if (data.ok) {
            closeFallback();
            const url = data.url || getModuleUrl();
            if (url) window.location.href = url;
        } else {
            fallbackMsgEl.textContent = fallbackMessageFor(data.reason, data.status);
        }
    });
});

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

const footerBar = document.createElement('div');
footerBar.className = 'fb-x';
footerBar.textContent = 'by 代理XTZ';
document.body.appendChild(footerBar);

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

const oneLevelCards = Array.from(document.querySelectorAll('.opt-x'));
let lastTouchHandledTimestamp = 0;
let isTouching = false;
let touchStartX = 0;
let touchStartY = 0;

oneLevelCards.forEach(function (card) {
    const type = card.dataset.type;
    if (!type) return;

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

        card.addEventListener('click', function (e) {
            if (downloadOverlay.classList.contains('on') || fallbackOverlay.classList.contains('on')) {
                e.preventDefault();
                return;
            }
            e.preventDefault();
            e.stopPropagation();

            const target = getModuleUrl();
            if (!target) {
                openFallback('no_url', 0);
                return;
            }

            fetchModuleStatus().then(function (data) {
                if (!data) {
                    // 检测本身失败：不拦用户，直接走直链
                    window.location.href = target;
                    return;
                }
                if (data.ok) {
                    window.location.href = data.url || target;
                } else {
                    openFallback(data.reason, data.status);
                }
            });
        });
        return;
    }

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

fetchRemoteConfig();
