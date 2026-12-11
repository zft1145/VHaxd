/**
 * VHax 下载站后端 API（防御加强版 + 文件名模式）
 * 部署域名：https://vhaxt.zft1145.top
 * 前端域名：*.zft1145.top、*.xtz1.top
 */

const DEFAULT_CONFIG = {
    latestVersion: 'V1.0.15',
    moduleMode: 'version',
    moduleUrl: '',
    downloadBase: 'https://plum.now61.cn/f/L6MUy/',
    lowFrameworkUrl: 'LSPatch_0.6.apk', 
    lowPatchedUrl: '我的世界3.9.5.精简修补.0.6.apk',
    highFrameworkUrl: 'LSPatch_1.2.apk', 
    highPatchedUrl: '我的世界3.9.5.精简修补.LSPatch0.8.apk',
    backupFrameworkUrl: '原子_1.8.apk',
    backupPatchedUrl: '我的世界3.9.5.精简修补.原子1.8.apk',
    // 公告（留空则不显示）
    noticeTitle: '',
    noticeText: '',
    // 模块下载失败时显示的备用链接
    fallbackUrl: 'https://www.mediafire.com/folder/fd88l4mczq3y1/Release',
    fallbackHint: '网盘页面里点击文件，再点下载图标即可获取'
};

const CONFIG_KEY = 'site-config';
const ADMIN_KEY_KEY = 'admin-key';

const URL_FIELDS = [
    'lowFrameworkUrl', 'lowPatchedUrl',
    'highFrameworkUrl', 'highPatchedUrl',
    'backupFrameworkUrl', 'backupPatchedUrl'
];
const REQUIRED_FIELDS = URL_FIELDS.concat(['latestVersion', 'moduleMode', 'moduleUrl']);

const MAX_BODY_SIZE = 10 * 1024;
const MAX_URL_LENGTH = 2048;
const MAX_VERSION_LENGTH = 50;
const MAX_NOTICE_TITLE_LENGTH = 40;
const MAX_NOTICE_TEXT_LENGTH = 400;
const MAX_FALLBACK_HINT_LENGTH = 200;
const MIN_ADMIN_KEY_LENGTH = 12;

const RL_WINDOW_SEC = 60;
const RL_MAX_VERIFY = 10;
const RL_MAX_WRITE = 20;
const RL_MAX_INIT = 3;

// 失败阈值
const FAIL_LOCK_THRESHOLD = 5; 
const FAIL_LOCK_DURATION = 900; 
const FAIL_BAN_10_THRESHOLD = 10; 
const FAIL_BAN_20_THRESHOLD = 20; 
const AUTO_BAN_10_TTL = 7 * 86400;
const AUTO_BAN_20_TTL = 30 * 86400;

// CORS 白名单
const ALLOWED_ORIGINS_EXACT = [
    'http://localhost:8080',
    'http://127.0.0.1:8080',
    'http://localhost:3000',
    'http://127.0.0.1:3000'
];
const ALLOWED_ORIGIN_SUFFIXES = [
    '.zft1145.top',
    '.xtz1.top'
];

function isOriginAllowed(origin) {
    if (!origin || typeof origin !== 'string') return false;
    if (ALLOWED_ORIGINS_EXACT.indexOf(origin) !== -1) return true;
    let host;
    try {
        host = new URL(origin).hostname.toLowerCase();
    } catch (e) {
        return false;
    }
    for (let i = 0; i < ALLOWED_ORIGIN_SUFFIXES.length; i++) {
        const suffix = ALLOWED_ORIGIN_SUFFIXES[i];
        const bare = suffix.slice(1);
        if (host === bare || host.endsWith(suffix)) return true;
    }
    return false;
}

function isRefererAllowed(referer) {
    if (!referer) return true;
    let host;
    try {
        host = new URL(referer).hostname.toLowerCase();
    } catch (e) {
        return false;
    }
    for (let i = 0; i < ALLOWED_ORIGIN_SUFFIXES.length; i++) {
        const suffix = ALLOWED_ORIGIN_SUFFIXES[i];
        const bare = suffix.slice(1);
        if (host === bare || host.endsWith(suffix)) return true;
    }
    return false;
}

// 安全 + CSP 响应头
const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' https://vhaxt.zft1145.top https://plum.now61.cn; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
};

function getCorsHeaders(request) {
    const origin = request.headers.get('Origin') || '';
    const headers = {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key',
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin'
    };
    if (isOriginAllowed(origin)) headers['Access-Control-Allow-Origin'] = origin;
    return Object.assign(headers, SECURITY_HEADERS);
}

// ============ 工具函数 ============
function jsonResponse(data, status, extraHeaders) {
    return new Response(JSON.stringify(data), {
        status: status,
        headers: Object.assign({
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
        }, extraHeaders || {})
    });
}

function getClientIP(request) {
    return request.headers.get('CF-Connecting-IP') ||
        request.headers.get('X-Real-IP') ||
        '0.0.0.0';
}

async function getClientFingerprint(request) {
    const parts = [
        getClientIP(request),
        request.headers.get('User-Agent') || '',
        request.headers.get('Accept-Language') || '',
        request.headers.get('Accept-Encoding') || '',
        request.headers.get('CF-IPCountry') || '',
        request.headers.get('sec-ch-ua') || '',
        request.headers.get('sec-ch-ua-platform') || '',
        request.headers.get('sec-ch-ua-mobile') || ''
    ];
    const raw = parts.join('|');
    try {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
    } catch (e) {
        let h = 0;
        for (let i = 0; i < raw.length; i++) {
            h = ((h << 5) - h) + raw.charCodeAt(i);
            h |= 0;
        }
        return 'fb' + Math.abs(h).toString(16);
    }
}

async function readJsonBody(request, maxSize) {
    const contentLength = parseInt(request.headers.get('Content-Length') || '0', 10);
    if (contentLength > maxSize) throw new Error('BODY_TOO_LARGE');
    const text = await request.text();
    if (text.length > maxSize) throw new Error('BODY_TOO_LARGE');
    try {
        return JSON.parse(text);
    } catch (e) {
        throw new Error('INVALID_JSON');
    }
}

async function checkRateLimit(env, fp, action, max, windowSec) {
    const now = Math.floor(Date.now() / 1000);
    const bucket = Math.floor(now / windowSec);
    const kvKey = `rl:${action}:${fp}:${bucket}`;
    let current = 0;
    try {
        const v = await env.CONFIG_KV.get(kvKey);
        current = v ? parseInt(v, 10) : 0;
    } catch (e) {
        return { allowed: true, remaining: max };
    }
    if (current >= max) return { allowed: false, remaining: 0 };
    try {
        await env.CONFIG_KV.put(kvKey, String(current + 1), {
            expirationTtl: Math.max(windowSec * 2, 60)
        });
    } catch (e) {}
    return { allowed: true, remaining: max - current - 1 };
}

// ============ 失败 / 黑名单 ============
async function getFailCount(env, fp) {
    try {
        const v = await env.CONFIG_KV.get(`fail:${fp}`);
        return v ? parseInt(v, 10) : 0;
    } catch (e) {
        return 0;
    }
}

async function recordFailure(env, fp, ip) {
    const current = await getFailCount(env, fp);
    const next = current + 1;
    try {
        await env.CONFIG_KV.put(`fail:${fp}`, String(next), {
            expirationTtl: FAIL_LOCK_DURATION 
        });
    } catch (e) {}

    if (next >= FAIL_BAN_20_THRESHOLD) {
        await addBan(env, fp, ip, AUTO_BAN_20_TTL, 'auto: ' + next + ' failures');
    } else if (next >= FAIL_BAN_10_THRESHOLD) {
        await addBan(env, fp, ip, AUTO_BAN_10_TTL, 'auto: ' + next + ' failures');
    }
    return next;
}

async function clearFailCount(env, fp) {
    try {
        await env.CONFIG_KV.delete(`fail:${fp}`);
    } catch (e) {}
}

async function addBan(env, fp, ip, ttl, reason) {
    const record = JSON.stringify({
        fp: fp || '',
        ip: ip || '',
        reason: reason || 'manual',
        at: new Date().toISOString()
    });
    try {
        if (fp) await env.CONFIG_KV.put(`ban:${fp}`, record, { expirationTtl: ttl });
        if (ip) await env.CONFIG_KV.put(`banip:${ip}`, record, { expirationTtl: ttl });
    } catch (e) {}
}

async function removeBan(env, fp, ip) {
    try {
        if (fp) await env.CONFIG_KV.delete(`ban:${fp}`);
        if (ip) await env.CONFIG_KV.delete(`banip:${ip}`);
    } catch (e) {}
}

async function isBanned(env, fp, ip) {
    try {
        const [byFp, byIp] = await Promise.all([
            env.CONFIG_KV.get(`ban:${fp}`),
            env.CONFIG_KV.get(`banip:${ip}`)
        ]);
        return !!(byFp || byIp);
    } catch (e) {
        return false;
    }
}

// ============ 模块链接 / 可用性探测 ============
function buildModuleUrl(config) {
    if (config.moduleMode === 'url') {
        return (config.moduleUrl || '').trim();
    }
    const ver = (config.latestVersion || '').replace(/^V/i, '');
    if (!ver) return '';
    const base = (typeof config.downloadBase === 'string' && config.downloadBase)
        ? config.downloadBase
        : DEFAULT_CONFIG.downloadBase;
    return base.replace(/\/+$/, '') + '/VHax_' + ver + '.apk';
}

// HEAD 优先，不支持时退回 GET Range 少量读取；404/410 视为文件不存在
async function probeUrl(target) {
    const headers = {
        'User-Agent': 'Mozilla/5.0 (compatible; VHaxSiteStatus/1.0)',
        'Cache-Control': 'no-cache'
    };
    const attempts = [
        { method: 'HEAD', headers: headers },
        { method: 'GET', headers: Object.assign({ Range: 'bytes=0-0' }, headers) }
    ];
    let lastStatus = 0;
    let lastReason = 'network_error';
    for (const attempt of attempts) {
        try {
            const res = await fetch(target, {
                method: attempt.method,
                headers: attempt.headers,
                redirect: 'follow'
            });
            lastStatus = res.status;
            if (res.body && typeof res.body.cancel === 'function') {
                try { await res.body.cancel(); } catch (e) {}
            }
            if (res.status >= 200 && res.status < 400) {
                return { ok: true, status: res.status, reason: 'ok' };
            }
            // 405/403 = 该服务器不接受这种探测方式，换下一种再试
            if (res.status === 405 || res.status === 403 || res.status === 501) {
                lastReason = res.status === 403 ? 'forbidden' : 'method_not_allowed';
                continue;
            }
            lastReason = res.status === 404 ? 'not_found' : (res.status === 410 ? 'gone' : 'http_' + res.status);
            return { ok: false, status: res.status, reason: lastReason };
        } catch (e) {
            lastReason = 'network_error';
        }
    }
    return { ok: false, status: lastStatus, reason: lastReason };
}

// ============ 密钥 ============
function safeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    if (a.length !== b.length) return false;
    let mismatch = 0;
    for (let i = 0; i < a.length; i++) {
        mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return mismatch === 0;
}

async function isAuthorized(provided, env) {
    if (typeof provided !== 'string' || !provided) return false;
    let expected = null;
    try {
        expected = await env.CONFIG_KV.get(ADMIN_KEY_KEY);
    } catch (e) {}
    if (!expected) expected = env.ADMIN_KEY;
    if (typeof expected !== 'string' || !expected) return false;
    return safeEqual(provided, expected);
}

// ============ 主入口 ============
export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        const path = url.pathname;
        const method = request.method;
        const corsHeaders = getCorsHeaders(request);
        const ip = getClientIP(request);

        if (method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: corsHeaders });
        }

        const fp = await getClientFingerprint(request);

        try {
            // ===== 黑名单拦截 =====
            if (await isBanned(env, fp, ip)) {
                return jsonResponse({ error: 'Forbidden' }, 403, corsHeaders);
            }

            // ===== Referer 检查 =====
            if (method === 'PUT' || method === 'DELETE') {
                const referer = request.headers.get('Referer') || '';
                if (!isRefererAllowed(referer)) {
                    return jsonResponse({ error: 'Invalid referer' }, 403, corsHeaders);
                }
            }
            if (method === 'POST' && path !== '/api/admin/verify') {
                const referer = request.headers.get('Referer') || '';
                if (!isRefererAllowed(referer)) {
                    return jsonResponse({ error: 'Invalid referer' }, 403, corsHeaders);
                }
            }

            // ===== 模块直链可用性检测（供下载站判断是否需要提示备用链接）=====
            if (path === '/api/module/status') {
                if (method !== 'GET' && method !== 'HEAD') {
                    return jsonResponse({ error: 'Method not allowed' }, 405, corsHeaders);
                }
                const rl = await checkRateLimit(env, fp, 'module-status', 30, 60);
                if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

                let config = Object.assign({}, DEFAULT_CONFIG);
                try {
                    const stored = await env.CONFIG_KV.get(CONFIG_KEY, 'json');
                    if (stored) config = Object.assign({}, DEFAULT_CONFIG, stored);
                } catch (e) {}

                const moduleUrl = buildModuleUrl(config);
                const fallbackUrl = typeof config.fallbackUrl === 'string' ? config.fallbackUrl : DEFAULT_CONFIG.fallbackUrl;
                const fallbackHint = typeof config.fallbackHint === 'string' ? config.fallbackHint : DEFAULT_CONFIG.fallbackHint;

                if (!moduleUrl) {
                    return jsonResponse({
                        ok: false,
                        status: 0,
                        reason: 'no_url',
                        url: '',
                        fallbackUrl: fallbackUrl,
                        fallbackHint: fallbackHint
                    }, 200, corsHeaders);
                }

                // 已检测过的结果缓存 60 秒，避免每次点卡片都打一次下载站
                const cacheKey = 'ms:' + moduleUrl;
                let cached = null;
                try {
                    const raw = await env.CONFIG_KV.get(cacheKey);
                    if (raw) cached = JSON.parse(raw);
                } catch (e) {}
                if (cached && typeof cached.ok === 'boolean' && typeof cached.at === 'number'
                    && Date.now() - cached.at < 60 * 1000) {
                    return jsonResponse(Object.assign({}, cached, {
                        url: moduleUrl,
                        fallbackUrl: fallbackUrl,
                        fallbackHint: fallbackHint,
                        cached: true
                    }), 200, corsHeaders);
                }

                const probe = await probeUrl(moduleUrl);
                const result = { ok: probe.ok, status: probe.status, reason: probe.reason, at: Date.now() };
                try {
                    await env.CONFIG_KV.put(cacheKey, JSON.stringify(result), { expirationTtl: 120 });
                } catch (e) {}

                return jsonResponse({
                    ok: result.ok,
                    status: result.status,
                    reason: result.reason,
                    url: moduleUrl,
                    fallbackUrl: fallbackUrl,
                    fallbackHint: fallbackHint,
                    cached: false
                }, 200, corsHeaders);
            }

            // ===== 诊断 =====
            if (path === '/api/_diag') {
                const rl = await checkRateLimit(env, fp, 'diag', 30, 60);
                if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);
                const kvKey = await env.CONFIG_KV.get(ADMIN_KEY_KEY);
                return jsonResponse({
                    hasKV: !!env.CONFIG_KV,
                    hasAdminKeyInKV: typeof kvKey === 'string' && kvKey.length > 0,
                    adminKeyLen: kvKey ? kvKey.length : 0,
                    hasSecret: typeof env.ADMIN_KEY === 'string' && env.ADMIN_KEY.length > 0,
                    fingerprint: fp.slice(0, 8) + '...'
                }, 200, corsHeaders);
            }

            // ===== 一次性初始化密钥 =====
            if (path === '/api/_init' && method === 'POST') {
                const rl = await checkRateLimit(env, fp, 'init', RL_MAX_INIT, 3600);
                if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

                let existing;
                try { existing = await env.CONFIG_KV.get(ADMIN_KEY_KEY); }
                catch (e) { return jsonResponse({ error: 'Service unavailable' }, 503, corsHeaders); }
                if (existing) return jsonResponse({ error: 'Already initialized' }, 403, corsHeaders);

                let body;
                try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                catch (e) { return jsonResponse({ error: 'Invalid request' }, 400, corsHeaders); }

                const key = body && body.key;
                if (typeof key !== 'string' || key.length < MIN_ADMIN_KEY_LENGTH || key.length > 128) {
                    return jsonResponse({ error: 'Key must be ' + MIN_ADMIN_KEY_LENGTH + '-128 characters' }, 400, corsHeaders);
                }
                try { await env.CONFIG_KV.put(ADMIN_KEY_KEY, key); }
                catch (e) { return jsonResponse({ error: 'Failed to save' }, 500, corsHeaders); }
                return jsonResponse({ success: true }, 200, corsHeaders);
            }

            // ===== 配置读取 / 写入 =====
            if (path === '/api/config') {
                if (method === 'GET') {
                    const rl = await checkRateLimit(env, fp, 'cfg-read', 60, 60);
                    if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);
                    let config = Object.assign({}, DEFAULT_CONFIG);
                    try {
                        const stored = await env.CONFIG_KV.get(CONFIG_KEY, 'json');
                        if (stored) config = Object.assign({}, DEFAULT_CONFIG, stored);
                    } catch (e) {}
                    return jsonResponse(config, 200, corsHeaders);
                }

                if (method === 'PUT') {
                    const rl = await checkRateLimit(env, fp, 'cfg-write', RL_MAX_WRITE, 60);
                    if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

                    const adminKey = request.headers.get('X-Admin-Key');
                    const ok = await isAuthorized(adminKey, env);

                    if (ok) {
                        await clearFailCount(env, fp);
                    } else {
                        const fails = await getFailCount(env, fp);
                        if (fails >= FAIL_LOCK_THRESHOLD) {
                            return jsonResponse({ error: 'Too many failed attempts, try later' }, 429, corsHeaders);
                        }
                        const n = await recordFailure(env, fp, ip);
                        const msg = n >= FAIL_LOCK_THRESHOLD ? 'Locked due to too many failures' : 'Unauthorized';
                        return jsonResponse({ error: msg }, 401, corsHeaders);
                    }

                    let newConfig;
                    try { newConfig = await readJsonBody(request, MAX_BODY_SIZE); }
                    catch (e) {
                        if (e.message === 'BODY_TOO_LARGE') return jsonResponse({ error: 'Request too large' }, 413, corsHeaders);
                        return jsonResponse({ error: 'Invalid JSON' }, 400, corsHeaders);
                    }

                    if (!newConfig || typeof newConfig !== 'object') {
                        return jsonResponse({ error: 'Invalid payload' }, 400, corsHeaders);
                    }

                    const cleanConfig = {};
                    for (const field of REQUIRED_FIELDS) {
                        const v = newConfig[field];
                        if (typeof v !== 'string') {
                            return jsonResponse({ error: 'Missing field: ' + field }, 400, corsHeaders);
                        }
                        cleanConfig[field] = v.trim();
                    }

                    // ✅ 下载前缀链接（可选；不传或留空则沿用当前值）
                    const rawBase = newConfig.downloadBase;
                    if (rawBase !== undefined && rawBase !== null && typeof rawBase !== 'string') {
                        return jsonResponse({ error: 'Invalid downloadBase' }, 400, corsHeaders);
                    }
                    let downloadBase = (rawBase || '').trim();
                    if (downloadBase) {
                        if (!/^https?:\/\//i.test(downloadBase) || downloadBase.length > MAX_URL_LENGTH) {
                            return jsonResponse({ error: 'downloadBase must be a valid http(s) URL' }, 400, corsHeaders);
                        }
                        if (!downloadBase.endsWith('/')) downloadBase += '/';
                    } else {
                        let prev = DEFAULT_CONFIG;
                        try {
                            const stored = await env.CONFIG_KV.get(CONFIG_KEY, 'json');
                            if (stored) prev = Object.assign({}, DEFAULT_CONFIG, stored);
                        } catch (e) {}
                        downloadBase = (typeof prev.downloadBase === 'string' && prev.downloadBase)
                            ? prev.downloadBase
                            : DEFAULT_CONFIG.downloadBase;
                    }
                    cleanConfig.downloadBase = downloadBase;

                    if (cleanConfig.moduleMode !== 'url' && cleanConfig.moduleMode !== 'version') {
                        return jsonResponse({ error: 'moduleMode must be url or version' }, 400, corsHeaders);
                    }
                    if (!cleanConfig.latestVersion || cleanConfig.latestVersion.length > MAX_VERSION_LENGTH) {
                        return jsonResponse({ error: 'Invalid latestVersion' }, 400, corsHeaders);
                    }
                    
                    // ✅ 文件名格式校验
                    for (const field of URL_FIELDS) {
                        if (!cleanConfig[field]) {
                            return jsonResponse({ error: 'Missing filename: ' + field }, 400, corsHeaders);
                        }
                        // 如果误传了完整链接，自动截取文件名
                        if (cleanConfig[field].startsWith('http://') || cleanConfig[field].startsWith('https://')) {
                            const parts = cleanConfig[field].split('/');
                            cleanConfig[field] = parts[parts.length - 1];
                        }
                        // 允许中文、字母、数字、点、横杠、下划线
                        const filenameRegex = /^[a-zA-Z0-9_\-\u4e00-\u9fa5.]+$/;
                        if (!filenameRegex.test(cleanConfig[field])) {
                            return jsonResponse({ error: 'Invalid filename format: ' + field }, 400, corsHeaders);
                        }
                    }

                    if (cleanConfig.moduleMode === 'url') {
                        if (!cleanConfig.moduleUrl) {
                            return jsonResponse({ error: 'Custom URL required for url mode' }, 400, corsHeaders);
                        }
                    } else {
                        cleanConfig.moduleUrl = '';
                    }

                    // ✅ 公告与备用链接（可选字段）
                    cleanConfig.noticeTitle = (typeof newConfig.noticeTitle === 'string' ? newConfig.noticeTitle : '').trim();
                    cleanConfig.noticeText = (typeof newConfig.noticeText === 'string' ? newConfig.noticeText : '').trim();
                    cleanConfig.fallbackUrl = (typeof newConfig.fallbackUrl === 'string' ? newConfig.fallbackUrl : '').trim();
                    cleanConfig.fallbackHint = (typeof newConfig.fallbackHint === 'string' ? newConfig.fallbackHint : '').trim();

                    if (cleanConfig.noticeTitle.length > MAX_NOTICE_TITLE_LENGTH) {
                        return jsonResponse({ error: 'noticeTitle too long (max ' + MAX_NOTICE_TITLE_LENGTH + ')' }, 400, corsHeaders);
                    }
                    if (cleanConfig.noticeText.length > MAX_NOTICE_TEXT_LENGTH) {
                        return jsonResponse({ error: 'noticeText too long (max ' + MAX_NOTICE_TEXT_LENGTH + ')' }, 400, corsHeaders);
                    }
                    if (cleanConfig.fallbackHint.length > MAX_FALLBACK_HINT_LENGTH) {
                        return jsonResponse({ error: 'fallbackHint too long (max ' + MAX_FALLBACK_HINT_LENGTH + ')' }, 400, corsHeaders);
                    }
                    if (cleanConfig.fallbackUrl) {
                        if (!/^https?:\/\//i.test(cleanConfig.fallbackUrl) || cleanConfig.fallbackUrl.length > MAX_URL_LENGTH) {
                            return jsonResponse({ error: 'fallbackUrl must be a valid http(s) URL' }, 400, corsHeaders);
                        }
                    }
                    if (!cleanConfig.fallbackUrl) {
                        cleanConfig.fallbackHint = '';
                    }

                    try { await env.CONFIG_KV.put(CONFIG_KEY, JSON.stringify(cleanConfig)); }
                    catch (e) { return jsonResponse({ error: 'Failed to save' }, 500, corsHeaders); }

                    return jsonResponse({ success: true, config: cleanConfig }, 200, corsHeaders);
                }

                return jsonResponse({ error: 'Method not allowed' }, 405, corsHeaders);
            }

            // ===== 密钥验证 =====
            if (path === '/api/admin/verify' && method === 'POST') {
                const rl = await checkRateLimit(env, fp, 'verify', RL_MAX_VERIFY, RL_WINDOW_SEC);
                if (!rl.allowed) return jsonResponse({ success: false, error: 'Too Many Requests' }, 429, corsHeaders);

                let body;
                try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                catch (e) { return jsonResponse({ success: false }, 400, corsHeaders); }

                const key = body && body.key;
                const ok = await isAuthorized(key, env);

                if (ok) {
                    await clearFailCount(env, fp);
                    return jsonResponse({ success: true }, 200, corsHeaders);
                }

                const fails = await getFailCount(env, fp);
                if (fails >= FAIL_LOCK_THRESHOLD) {
                    return jsonResponse({ success: false, error: 'Locked' }, 429, corsHeaders);
                }
                await recordFailure(env, fp, ip);
                return jsonResponse({ success: false }, 401, corsHeaders);
            }

            // ===== 修改密钥 =====
            if (path === '/api/admin/change-key' && method === 'POST') {
                const rl = await checkRateLimit(env, fp, 'change-key', 5, 3600);
                if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

                let body;
                try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                catch (e) { return jsonResponse({ error: 'Invalid request' }, 400, corsHeaders); }

                const oldKey = body && body.oldKey;
                const newKey = body && body.newKey;

                const ok = await isAuthorized(oldKey, env);
                if (!ok) {
                    const fails = await getFailCount(env, fp);
                    if (fails >= FAIL_LOCK_THRESHOLD) return jsonResponse({ error: 'Locked' }, 429, corsHeaders);
                    await recordFailure(env, fp, ip);
                    return jsonResponse({ error: 'Unauthorized' }, 401, corsHeaders);
                }

                if (typeof newKey !== 'string' || newKey.length < MIN_ADMIN_KEY_LENGTH || newKey.length > 128) {
                    return jsonResponse({ error: 'New key must be ' + MIN_ADMIN_KEY_LENGTH + '-128 characters' }, 400, corsHeaders);
                }

                try { await env.CONFIG_KV.put(ADMIN_KEY_KEY, newKey); }
                catch (e) { return jsonResponse({ error: 'Failed to save' }, 500, corsHeaders); }

                await clearFailCount(env, fp);
                return jsonResponse({ success: true }, 200, corsHeaders);
            }

            // ===== 黑名单列表 =====
            if (path === '/api/admin/bans' && method === 'GET') {
                const adminKey = request.headers.get('X-Admin-Key');
                if (!await isAuthorized(adminKey, env)) {
                    return jsonResponse({ error: 'Unauthorized' }, 401, corsHeaders);
                }
                const listFp = await env.CONFIG_KV.list({ prefix: 'ban:' });
                const listIp = await env.CONFIG_KV.list({ prefix: 'banip:' });
                const items = [];
                for (const k of listFp.keys) {
                    const v = await env.CONFIG_KV.get(k.name);
                    items.push({ type: 'fp', key: k.name, value: v ? JSON.parse(v) : null });
                }
                for (const k of listIp.keys) {
                    const v = await env.CONFIG_KV.get(k.name);
                    items.push({ type: 'ip', key: k.name, value: v ? JSON.parse(v) : null });
                }
                return jsonResponse({ total: items.length, items: items }, 200, corsHeaders);
            }

            // ===== 手动封禁 =====
            if (path === '/api/admin/ban' && method === 'POST') {
                const adminKey = request.headers.get('X-Admin-Key');
                if (!await isAuthorized(adminKey, env)) {
                    return jsonResponse({ error: 'Unauthorized' }, 401, corsHeaders);
                }
                let body;
                try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                catch (e) { return jsonResponse({ error: 'Invalid request' }, 400, corsHeaders); }

                const targetFp = body && body.fp;
                const targetIp = body && body.ip;
                const ttl = Math.max(60, Math.min(365 * 86400, parseInt(body && body.ttl, 10) || 7 * 86400));
                const reason = (body && body.reason) ? String(body.reason).slice(0, 200) : 'manual';

                if (!targetFp && !targetIp) {
                    return jsonResponse({ error: 'Need fp or ip' }, 400, corsHeaders);
                }
                await addBan(env, targetFp, targetIp, ttl, reason);
                return jsonResponse({ success: true, ttl: ttl }, 200, corsHeaders);
            }

            // ===== 解除封禁 =====
            if (path === '/api/admin/ban' && method === 'DELETE') {
                const adminKey = request.headers.get('X-Admin-Key');
                if (!await isAuthorized(adminKey, env)) {
                    return jsonResponse({ error: 'Unauthorized' }, 401, corsHeaders);
                }
                let body;
                try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                catch (e) { return jsonResponse({ error: 'Invalid request' }, 400, corsHeaders); }

                const targetFp = body && body.fp;
                const targetIp = body && body.ip;
                if (!targetFp && !targetIp) {
                    return jsonResponse({ error: 'Need fp or ip' }, 400, corsHeaders);
                }
                await removeBan(env, targetFp, targetIp);
                return jsonResponse({ success: true }, 200, corsHeaders);
            }
            // ===== 快捷下载跳转 /d =====
            if (path === '/d') {
                let config = Object.assign({}, DEFAULT_CONFIG);
                try {
                    const stored = await env.CONFIG_KV.get(CONFIG_KEY, 'json');
                    if (stored) config = Object.assign({}, DEFAULT_CONFIG, stored);
                } catch (e) {}

                let targetUrl = buildModuleUrl(config);

                if (!targetUrl) {
                    return jsonResponse({ error: 'Module URL not configured' }, 404, corsHeaders);
                }

                // 返回 302 重定向
                return Response.redirect(targetUrl, 302);
            }

            if (path === '/' || path === '/health') {
                return jsonResponse({ status: 'ok', service: 'vhax-api' }, 200, corsHeaders);
            }

            return jsonResponse({ error: 'Not found' }, 404, corsHeaders);
        } catch (e) {
            return jsonResponse({ error: 'Internal server error' }, 500, corsHeaders);
        }
    }
};
