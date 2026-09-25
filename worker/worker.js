/**
 * VHax 下载站后端 API（多域名兼容版）
 * 管理员密钥存储在 KV 的 admin-key 键中
 */

const DEFAULT_CONFIG = {
    latestVersion: 'V1.0.15',
    moduleMode: 'version',
    moduleUrl: '',
    lowFrameworkUrl: 'https://plum.now61.cn/f/B0eiY/LSPatch_0.6.apk',
    lowPatchedUrl: 'https://plum.now61.cn/f/dpyU6/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.0.6.apk',
    highFrameworkUrl: 'https://plum.now61.cn/f/mryhX/LSPatch0.8.apk',
    highPatchedUrl: 'https://plum.now61.cn/f/9LgcP/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.LSPatch0.8.apk',
    backupFrameworkUrl: 'https://plum.now61.cn/f/KAMuy/%E5%8E%9F%E5%AD%90_1.8.apk',
    backupPatchedUrl: 'https://plum.now61.cn/f/OE1f1/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.%E5%8E%9F%E5%AD%901.8.apk'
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
const MIN_ADMIN_KEY_LENGTH = 12;

const RL_WINDOW_SEC = 60;
const RL_MAX_VERIFY = 10;
const RL_MAX_WRITE = 20;
const RL_MAX_INIT = 3;

const FAIL_LOCK_THRESHOLD = 5;
const FAIL_LOCK_DURATION = 900;

// ============ CORS：多域名白名单 ============
// 精确匹配的完整来源（含协议和端口）
const ALLOWED_ORIGINS_EXACT = [
    'http://localhost:8080',
    'http://127.0.0.1:8080',
    'http://localhost:3000',
    'http://127.0.0.1:3000'
];

// 允许的域名后缀（会匹配顶级域名本身及其所有子域）
// 例如 '.zft1145.top' 会放行 zft1145.top、vhax.zft1145.top、vhaxt.zft1145.top 等
const ALLOWED_ORIGIN_SUFFIXES = [
    '.zft1145.top',
    '.xtz1.top'
];

// 判断 Origin 是否允许
function isOriginAllowed(origin) {
    if (!origin || typeof origin !== 'string') return false;

    // 精确匹配
    if (ALLOWED_ORIGINS_EXACT.indexOf(origin) !== -1) return true;

    // 解析主机名
    let host;
    try {
        host = new URL(origin).hostname.toLowerCase();
    } catch (e) {
        return false;
    }

    // 后缀匹配
    for (let i = 0; i < ALLOWED_ORIGIN_SUFFIXES.length; i++) {
        const suffix = ALLOWED_ORIGIN_SUFFIXES[i]; // 形如 ".zft1145.top"
        const bare = suffix.slice(1);              // 形如 "zft1145.top"
        if (host === bare || host.endsWith(suffix)) {
            return true;
        }
    }
    return false;
}

// ============ 安全响应头 ============
const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'geolocation=(), microphone=(), camera=()'
};

function getCorsHeaders(request) {
    const origin = request.headers.get('Origin') || '';
    const headers = {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key',
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin'
    };
    if (isOriginAllowed(origin)) {
        headers['Access-Control-Allow-Origin'] = origin;
    }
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
    return request.headers.get('CF-Connecting-IP')
        || request.headers.get('X-Real-IP')
        || '0.0.0.0';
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

async function checkRateLimit(env, ip, action, max, windowSec) {
    const now = Math.floor(Date.now() / 1000);
    const bucket = Math.floor(now / windowSec);
    const kvKey = `rl:${action}:${ip}:${bucket}`;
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

async function getFailCount(env, ip) {
    try {
        const v = await env.CONFIG_KV.get(`fail:${ip}`);
        return v ? parseInt(v, 10) : 0;
    } catch (e) {
        return 0;
    }
}

async function incFailCount(env, ip) {
    const current = await getFailCount(env, ip);
    const next = current + 1;
    try {
        await env.CONFIG_KV.put(`fail:${ip}`, String(next), {
            expirationTtl: FAIL_LOCK_DURATION
        });
    } catch (e) {}
    return next;
}

async function clearFailCount(env, ip) {
    try {
        await env.CONFIG_KV.delete(`fail:${ip}`);
    } catch (e) {}
}

function isValidHttpUrl(str) {
    if (typeof str !== 'string' || str.length === 0 || str.length > MAX_URL_LENGTH) return false;
    try {
        const u = new URL(str);
        return u.protocol === 'https:' || u.protocol === 'http:';
    } catch (e) {
        return false;
    }
}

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
        const corsHeaders = getCorsHeaders(request);
        const ip = getClientIP(request);

        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: corsHeaders });
        }

        try {
            // ===== 诊断 =====
            if (path === '/api/_diag') {
                const rl = await checkRateLimit(env, ip, 'diag', 30, 60);
                if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);
                const kvKey = await env.CONFIG_KV.get(ADMIN_KEY_KEY);
                return jsonResponse({
                    hasKV: !!env.CONFIG_KV,
                    hasAdminKeyInKV: typeof kvKey === 'string' && kvKey.length > 0,
                    adminKeyLen: kvKey ? kvKey.length : 0,
                    hasSecret: typeof env.ADMIN_KEY === 'string' && env.ADMIN_KEY.length > 0
                }, 200, corsHeaders);
            }

            // ===== 一次性初始化密钥 =====
            if (path === '/api/_init' && request.method === 'POST') {
                const rl = await checkRateLimit(env, ip, 'init', RL_MAX_INIT, 3600);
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

            // ===== 配置 =====
            if (path === '/api/config') {
                if (request.method === 'GET') {
                    const rl = await checkRateLimit(env, ip, 'cfg-read', 60, 60);
                    if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);
                    let config = DEFAULT_CONFIG;
                    try {
                        const stored = await env.CONFIG_KV.get(CONFIG_KEY, 'json');
                        if (stored) config = stored;
                    } catch (e) {}
                    return jsonResponse(config, 200, corsHeaders);
                }

                if (request.method === 'PUT') {
                    const rl = await checkRateLimit(env, ip, 'cfg-write', RL_MAX_WRITE, 60);
                    if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

                    const fails = await getFailCount(env, ip);
                    if (fails >= FAIL_LOCK_THRESHOLD) {
                        return jsonResponse({ error: 'Too many failed attempts, try later' }, 429, corsHeaders);
                    }

                    const adminKey = request.headers.get('X-Admin-Key');
                    const ok = await isAuthorized(adminKey, env);
                    if (!ok) {
                        const n = await incFailCount(env, ip);
                        const msg = n >= FAIL_LOCK_THRESHOLD
                            ? 'Locked due to too many failures'
                            : 'Unauthorized';
                        return jsonResponse({ error: msg }, 401, corsHeaders);
                    }
                    await clearFailCount(env, ip);

                    let newConfig;
                    try { newConfig = await readJsonBody(request, MAX_BODY_SIZE); }
                    catch (e) {
                        if (e.message === 'BODY_TOO_LARGE') {
                            return jsonResponse({ error: 'Request too large' }, 413, corsHeaders);
                        }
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

                    if (cleanConfig.moduleMode !== 'url' && cleanConfig.moduleMode !== 'version') {
                        return jsonResponse({ error: 'moduleMode must be url or version' }, 400, corsHeaders);
                    }

                    if (!cleanConfig.latestVersion) {
                        return jsonResponse({ error: 'Missing field: latestVersion' }, 400, corsHeaders);
                    }
                    if (cleanConfig.latestVersion.length > MAX_VERSION_LENGTH) {
                        return jsonResponse({ error: 'latestVersion too long' }, 400, corsHeaders);
                    }

                    for (const field of URL_FIELDS) {
                        if (!cleanConfig[field]) {
                            return jsonResponse({ error: 'Missing field: ' + field }, 400, corsHeaders);
                        }
                        if (!isValidHttpUrl(cleanConfig[field])) {
                            return jsonResponse({ error: 'Invalid URL: ' + field }, 400, corsHeaders);
                        }
                    }

                    if (cleanConfig.moduleMode === 'url') {
                        if (!cleanConfig.moduleUrl) {
                            return jsonResponse({ error: 'Custom URL required for url mode' }, 400, corsHeaders);
                        }
                        if (!isValidHttpUrl(cleanConfig.moduleUrl)) {
                            return jsonResponse({ error: 'Invalid URL: moduleUrl' }, 400, corsHeaders);
                        }
                    } else {
                        cleanConfig.moduleUrl = '';
                    }

                    try { await env.CONFIG_KV.put(CONFIG_KEY, JSON.stringify(cleanConfig)); }
                    catch (e) { return jsonResponse({ error: 'Failed to save' }, 500, corsHeaders); }

                    return jsonResponse({ success: true, config: cleanConfig }, 200, corsHeaders);
                }

                return jsonResponse({ error: 'Method not allowed' }, 405, corsHeaders);
            }

            // ===== 密钥验证 =====
            if (path === '/api/admin/verify' && request.method === 'POST') {
                const rl = await checkRateLimit(env, ip, 'verify', RL_MAX_VERIFY, RL_WINDOW_SEC);
                if (!rl.allowed) return jsonResponse({ success: false, error: 'Too Many Requests' }, 429, corsHeaders);

                const fails = await getFailCount(env, ip);
                if (fails >= FAIL_LOCK_THRESHOLD) {
                    return jsonResponse({ success: false, error: 'Locked' }, 429, corsHeaders);
                }

                let body;
                try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                catch (e) { return jsonResponse({ success: false }, 400, corsHeaders); }

                const key = body && body.key;
                const ok = await isAuthorized(key, env);
                if (!ok) {
                    await incFailCount(env, ip);
                    return jsonResponse({ success: false }, 401, corsHeaders);
                }
                await clearFailCount(env, ip);
                return jsonResponse({ success: true }, 200, corsHeaders);
            }

            // ===== 修改密钥 =====
            if (path === '/api/admin/change-key' && request.method === 'POST') {
                const rl = await checkRateLimit(env, ip, 'change-key', 5, 3600);
                if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

                const fails = await getFailCount(env, ip);
                if (fails >= FAIL_LOCK_THRESHOLD) return jsonResponse({ error: 'Locked' }, 429, corsHeaders);

                let body;
                try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                catch (e) { return jsonResponse({ error: 'Invalid request' }, 400, corsHeaders); }

                const oldKey = body && body.oldKey;
                const newKey = body && body.newKey;

                const ok = await isAuthorized(oldKey, env);
                if (!ok) {
                    await incFailCount(env, ip);
                    return jsonResponse({ error: 'Unauthorized' }, 401, corsHeaders);
                }

                if (typeof newKey !== 'string' || newKey.length < MIN_ADMIN_KEY_LENGTH || newKey.length > 128) {
                    return jsonResponse({ error: 'New key must be ' + MIN_ADMIN_KEY_LENGTH + '-128 characters' }, 400, corsHeaders);
                }

                try { await env.CONFIG_KV.put(ADMIN_KEY_KEY, newKey); }
                catch (e) { return jsonResponse({ error: 'Failed to save' }, 500, corsHeaders); }

                await clearFailCount(env, ip);
                return jsonResponse({ success: true }, 200, corsHeaders);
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