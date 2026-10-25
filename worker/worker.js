/**
 * VHax 下载站后端 API（防御加强版）
 * 部署域名：https://vhaxt.zft1145.top
 * 前端域名：*.zft1145.top、*.xtz1.top
 */

const DEFAULT_CONFIG = {
    latestVersion: 'V1.0.20',
    moduleMode: 'version',
    moduleUrl: '',
    lowFrameworkUrl: 'https://plum.now61.cn/f/L6MUy/LSPatch_1.2.apk',
    lowPatchedUrl: 'https://plum.now61.cn/f/dpyU6/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.0.6.apk',
    highFrameworkUrl: 'https://plum.now61.cn/f/L6MUy/LSPatch_1.2.apk',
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

// 失败阈值
const FAIL_LOCK_THRESHOLD = 5; // 5 次失败开始锁定
const FAIL_LOCK_DURATION = 900; // 锁 15 分钟
const FAIL_BAN_10_THRESHOLD = 10; // 10 次失败自动 ban 7 天
const FAIL_BAN_20_THRESHOLD = 20; // 20 次失败自动 ban 30 天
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

// Referer 检查：空 Referer 放行（curl/隐私模式），否则 host 必须在白名单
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

// 超详细指纹：IP + UA + 语言 + 编码 + 国家 + Client Hints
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
        // 降级：用简单哈希（几乎不会走到这里）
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
        return {
            allowed: true,
            remaining: max
        };
    }
    if (current >= max) return {
        allowed: false,
        remaining: 0
    };
    try {
        await env.CONFIG_KV.put(kvKey, String(current + 1), {
            expirationTtl: Math.max(windowSec * 2, 60)
        });
    } catch (e) {}
    return {
        allowed: true,
        remaining: max - current - 1
    };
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

// 记录失败，达阈值自动升级到黑名单
async function recordFailure(env, fp, ip) {
    const current = await getFailCount(env, fp);
    const next = current + 1;
    try {
        await env.CONFIG_KV.put(`fail:${fp}`, String(next), {
            expirationTtl: FAIL_LOCK_DURATION // 15 分钟，与锁定时间一致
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

// 添加黑名单（fp 是必须的；ip 可选，用于手动封 IP）
async function addBan(env, fp, ip, ttl, reason) {
    const record = JSON.stringify({
        fp: fp || '',
        ip: ip || '',
        reason: reason || 'manual',
        at: new Date().toISOString()
    });
    try {
        if (fp) {
            await env.CONFIG_KV.put(`ban:${fp}`, record, {
                expirationTtl: ttl
            });
        }
        if (ip) {
            await env.CONFIG_KV.put(`banip:${ip}`, record, {
                expirationTtl: ttl
            });
        }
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

// ============ 密钥 ============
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
        const method = request.method;
        const corsHeaders = getCorsHeaders(request);
        const ip = getClientIP(request);

        if (method === 'OPTIONS') {
            return new Response(null, {
                status: 204,
                headers: corsHeaders
            });
        }

        // 计算指纹（所有请求都算）
        const fp = await getClientFingerprint(request);

        try {
            // ===== 黑名单拦截（最先） =====
            if (await isBanned(env, fp, ip)) {
                return jsonResponse({
                    error: 'Forbidden'
                }, 403, corsHeaders);
            }

            // ===== Referer 检查（写操作 + 敏感 POST） =====
            if (method === 'PUT' || method === 'DELETE') {
                const referer = request.headers.get('Referer') || '';
                if (!isRefererAllowed(referer)) {
                    return jsonResponse({
                        error: 'Invalid referer'
                    }, 403, corsHeaders);
                }
            }
            if (method === 'POST' && path !== '/api/admin/verify') {
                const referer = request.headers.get('Referer') || '';
                if (!isRefererAllowed(referer)) {
                    return jsonResponse({
                        error: 'Invalid referer'
                    }, 403, corsHeaders);
                }
            }

            // ===== 诊断 =====
            if (path === '/api/_diag') {
                const rl = await checkRateLimit(env, fp, 'diag', 30, 60);
                if (!rl.allowed) return jsonResponse({
                    error: 'Too Many Requests'
                }, 429, corsHeaders);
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
                if (!rl.allowed) return jsonResponse({
                    error: 'Too Many Requests'
                }, 429, corsHeaders);

                let existing;
                try {
                    existing = await env.CONFIG_KV.get(ADMIN_KEY_KEY);
                } catch (e) {
                    return jsonResponse({
                        error: 'Service unavailable'
                    }, 503, corsHeaders);
                }
                if (existing) return jsonResponse({
                    error: 'Already initialized'
                }, 403, corsHeaders);

                let body;
                try {
                    body = await readJsonBody(request, MAX_BODY_SIZE);
                } catch (e) {
                    return jsonResponse({
                        error: 'Invalid request'
                    }, 400, corsHeaders);
                }

                const key = body && body.key;
                if (typeof key !== 'string' || key.length < MIN_ADMIN_KEY_LENGTH || key.length > 128) {
                    return jsonResponse({
                        error: 'Key must be ' + MIN_ADMIN_KEY_LENGTH + '-128 characters'
                    }, 400, corsHeaders);
                }
                try {
                    await env.CONFIG_KV.put(ADMIN_KEY_KEY, key);
                } catch (e) {
                    return jsonResponse({
                        error: 'Failed to save'
                    }, 500, corsHeaders);
                }
                return jsonResponse({
                    success: true
                }, 200, corsHeaders);
            }

            // ===== 配置读取 / 写入 =====
            if (path === '/api/config') {
                if (method === 'GET') {
                    const rl = await checkRateLimit(env, fp, 'cfg-read', 60, 60);
                    if (!rl.allowed) return jsonResponse({
                        error: 'Too Many Requests'
                    }, 429, corsHeaders);
                    let config = DEFAULT_CONFIG;
                    try {
                        const stored = await env.CONFIG_KV.get(CONFIG_KEY, 'json');
                        if (stored) config = stored;
                    } catch (e) {}
                    return jsonResponse(config, 200, corsHeaders);
                }

                if (method === 'PUT') {
                    const rl = await checkRateLimit(env, fp, 'cfg-write', RL_MAX_WRITE, 60);
                    if (!rl.allowed) return jsonResponse({
                        error: 'Too Many Requests'
                    }, 429, corsHeaders);

                    const adminKey = request.headers.get('X-Admin-Key');
                    const ok = await isAuthorized(adminKey, env);

                    // ✅ 密钥正确：清空失败记录后继续
                    if (ok) {
                        await clearFailCount(env, fp);
                    } else {
                        // ❌ 密钥错误：才检查锁定并记录失败
                        const fails = await getFailCount(env, fp);
                        if (fails >= FAIL_LOCK_THRESHOLD) {
                            return jsonResponse({
                                error: 'Too many failed attempts, try later'
                            }, 429, corsHeaders);
                        }
                        const n = await recordFailure(env, fp, ip);
                        const msg = n >= FAIL_LOCK_THRESHOLD ?
                            'Locked due to too many failures' :
                            'Unauthorized';
                        return jsonResponse({
                            error: msg
                        }, 401, corsHeaders);
                    }

                    let newConfig;
                    try {
                        newConfig = await readJsonBody(request, MAX_BODY_SIZE);
                    } catch (e) {
                        if (e.message === 'BODY_TOO_LARGE') return jsonResponse({
                            error: 'Request too large'
                        }, 413, corsHeaders);
                        return jsonResponse({
                            error: 'Invalid JSON'
                        }, 400, corsHeaders);
                    }

                    if (!newConfig || typeof newConfig !== 'object') {
                        return jsonResponse({
                            error: 'Invalid payload'
                        }, 400, corsHeaders);
                    }

                    const cleanConfig = {};
                    for (const field of REQUIRED_FIELDS) {
                        const v = newConfig[field];
                        if (typeof v !== 'string') {
                            return jsonResponse({
                                error: 'Missing field: ' + field
                            }, 400, corsHeaders);
                        }
                        cleanConfig[field] = v.trim();
                    }

                    if (cleanConfig.moduleMode !== 'url' && cleanConfig.moduleMode !== 'version') {
                        return jsonResponse({
                            error: 'moduleMode must be url or version'
                        }, 400, corsHeaders);
                    }
                    if (!cleanConfig.latestVersion || cleanConfig.latestVersion.length > MAX_VERSION_LENGTH) {
                        return jsonResponse({
                            error: 'Invalid latestVersion'
                        }, 400, corsHeaders);
                    }
                    for (const field of URL_FIELDS) {
                        if (!cleanConfig[field] || !isValidHttpUrl(cleanConfig[field])) {
                            return jsonResponse({
                                error: 'Invalid URL: ' + field
                            }, 400, corsHeaders);
                        }
                    }
                    if (cleanConfig.moduleMode === 'url') {
                        if (!cleanConfig.moduleUrl || !isValidHttpUrl(cleanConfig.moduleUrl)) {
                            return jsonResponse({
                                error: 'Invalid URL: moduleUrl'
                            }, 400, corsHeaders);
                        }
                    } else {
                        cleanConfig.moduleUrl = '';
                    }

                    try {
                        await env.CONFIG_KV.put(CONFIG_KEY, JSON.stringify(cleanConfig));
                    } catch (e) {
                        return jsonResponse({
                            error: 'Failed to save'
                        }, 500, corsHeaders);
                    }

                    return jsonResponse({
                        success: true,
                        config: cleanConfig
                    }, 200, corsHeaders);
                }

                return jsonResponse({
                    error: 'Method not allowed'
                }, 405, corsHeaders);
            }

            // ===== 密钥验证 =====
            if (path === '/api/admin/verify' && method === 'POST') {
                const rl = await checkRateLimit(env, fp, 'verify', RL_MAX_VERIFY, RL_WINDOW_SEC);
                if (!rl.allowed) return jsonResponse({
                    success: false,
                    error: 'Too Many Requests'
                }, 429, corsHeaders);

                let body;
                try {
                    body = await readJsonBody(request, MAX_BODY_SIZE);
                } catch (e) {
                    return jsonResponse({
                        success: false
                    }, 400, corsHeaders);
                }

                const key = body && body.key;
                const ok = await isAuthorized(key, env);

                // ✅ 密钥正确：直接放行，并清空失败记录
                if (ok) {
                    await clearFailCount(env, fp);
                    return jsonResponse({
                        success: true
                    }, 200, corsHeaders);
                }

                // ❌ 密钥错误：才检查锁定并记录失败
                const fails = await getFailCount(env, fp);
                if (fails >= FAIL_LOCK_THRESHOLD) {
                    return jsonResponse({
                        success: false,
                        error: 'Locked'
                    }, 429, corsHeaders);
                }
                await recordFailure(env, fp, ip);
                return jsonResponse({
                    success: false
                }, 401, corsHeaders);
            }

            // ===== 修改密钥 =====
            if (path === '/api/admin/change-key' && method === 'POST') {
                const rl = await checkRateLimit(env, fp, 'change-key', 5, 3600);
                if (!rl.allowed) return jsonResponse({
                    error: 'Too Many Requests'
                }, 429, corsHeaders);

                let body;
                try {
                    body = await readJsonBody(request, MAX_BODY_SIZE);
                } catch (e) {
                    return jsonResponse({
                        error: 'Invalid request'
                    }, 400, corsHeaders);
                }

                const oldKey = body && body.oldKey;
                const newKey = body && body.newKey;

                const ok = await isAuthorized(oldKey, env);
                if (!ok) {
                    const fails = await getFailCount(env, fp);
                    if (fails >= FAIL_LOCK_THRESHOLD) return jsonResponse({
                        error: 'Locked'
                    }, 429, corsHeaders);
                    await recordFailure(env, fp, ip);
                    return jsonResponse({
                        error: 'Unauthorized'
                    }, 401, corsHeaders);
                }

                // ✅ 校验新密钥
                if (typeof newKey !== 'string' || newKey.length < MIN_ADMIN_KEY_LENGTH || newKey.length > 128) {
                    return jsonResponse({
                        error: 'New key must be ' + MIN_ADMIN_KEY_LENGTH + '-128 characters'
                    }, 400, corsHeaders);
                }

                try {
                    await env.CONFIG_KV.put(ADMIN_KEY_KEY, newKey);
                } catch (e) {
                    return jsonResponse({
                        error: 'Failed to save'
                    }, 500, corsHeaders);
                }

                await clearFailCount(env, fp);
                return jsonResponse({
                    success: true
                }, 200, corsHeaders);
            }

            // ===== 黑名单列表 =====
            if (path === '/api/admin/bans' && method === 'GET') {
                const adminKey = request.headers.get('X-Admin-Key');
                if (!await isAuthorized(adminKey, env)) {
                    return jsonResponse({
                        error: 'Unauthorized'
                    }, 401, corsHeaders);
                }
                const listFp = await env.CONFIG_KV.list({
                    prefix: 'ban:'
                });
                const listIp = await env.CONFIG_KV.list({
                    prefix: 'banip:'
                });
                const items = [];
                for (const k of listFp.keys) {
                    const v = await env.CONFIG_KV.get(k.name);
                    items.push({
                        type: 'fp',
                        key: k.name,
                        value: v ? JSON.parse(v) : null
                    });
                }
                for (const k of listIp.keys) {
                    const v = await env.CONFIG_KV.get(k.name);
                    items.push({
                        type: 'ip',
                        key: k.name,
                        value: v ? JSON.parse(v) : null
                    });
                }
                return jsonResponse({
                    total: items.length,
                    items: items
                }, 200, corsHeaders);
            }

            if (path === '/api/admin/ban' && method === 'POST') {
                const adminKey = request.headers.get('X-Admin-Key');
                if (!await isAuthorized(adminKey, env)) {
                    return jsonResponse({
                        error: 'Unauthorized'
                    }, 401, corsHeaders);
                }
                let body;
                try {
                    body = await readJsonBody(request, MAX_BODY_SIZE);
                } catch (e) {
                    return jsonResponse({
                        error: 'Invalid request'
                    }, 400, corsHeaders);
                }

                const targetFp = body && body.fp;
                const targetIp = body && body.ip;
                const ttl = Math.max(60, Math.min(365 * 86400, parseInt(body && body.ttl, 10) || 7 * 86400));
                const reason = (body && body.reason) ? String(body.reason).slice(0, 200) : 'manual';

                if (!targetFp && !targetIp) {
                    return jsonResponse({
                        error: 'Need fp or ip'
                    }, 400, corsHeaders);
                }
                await addBan(env, targetFp, targetIp, ttl, reason);
                return jsonResponse({
                    success: true,
                    ttl: ttl
                }, 200, corsHeaders);
            }

            if (path === '/api/admin/ban' && method === 'DELETE') {
                const adminKey = request.headers.get('X-Admin-Key');
                if (!await isAuthorized(adminKey, env)) {
                    return jsonResponse({
                        error: 'Unauthorized'
                    }, 401, corsHeaders);
                }
                let body;
                try {
                    body = await readJsonBody(request, MAX_BODY_SIZE);
                } catch (e) {
                    return jsonResponse({
                        error: 'Invalid request'
                    }, 400, corsHeaders);
                }

                const targetFp = body && body.fp;
                const targetIp = body && body.ip;
                if (!targetFp && !targetIp) {
                    return jsonResponse({
                        error: 'Need fp or ip'
                    }, 400, corsHeaders);
                }
                await removeBan(env, targetFp, targetIp);
                return jsonResponse({
                    success: true
                }, 200, corsHeaders);
            }

            if (path === '/' || path === '/health') {
                return jsonResponse({
                    status: 'ok',
                    service: 'vhax-api'
                }, 200, corsHeaders);
            }

            return jsonResponse({
                error: 'Not found'
            }, 404, corsHeaders);

        } catch (e) {
            return jsonResponse({
                error: 'Internal server error'
            }, 500, corsHeaders);
        }
    }
};