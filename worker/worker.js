const DEFAULT_CONFIG = {
    moduleUrl: 'VHax_1.0.15',
    moduleMode: 'version', // 'url' 或 'version'
    lowFrameworkUrl: 'https://plum.now61.cn/f/B0eiY/LSPatch_0.6.apk',
    lowPatchedUrl: 'https://plum.now61.cn/f/dpyU6/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.0.6.apk',
    highFrameworkUrl: 'https://plum.now61.cn/f/mryhX/LSPatch0.8.apk',
    highPatchedUrl: 'https://plum.now61.cn/f/9LgcP/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.LSPatch0.8.apk',
    backupFrameworkUrl: 'https://plum.now61.cn/f/KAMuy/%E5%8E%9F%E5%AD%90_1.8.apk',
    backupPatchedUrl: 'https://plum.now61.cn/f/OE1f1/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.%E5%8E%9F%E5%AD%901.8.apk',
    latestVersion: 'V1.0.15'
};

const URL_FIELDS = [
    'lowFrameworkUrl', 'lowPatchedUrl',
    'highFrameworkUrl', 'highPatchedUrl',
    'backupFrameworkUrl', 'backupPatchedUrl'
];
const TEXT_FIELDS = ['latestVersion', 'moduleMode', 'moduleUrl'];
const REQUIRED_FIELDS = URL_FIELDS.concat(TEXT_FIELDS);

// 安全限制
const MAX_BODY_SIZE = 10 * 1024; // 请求体最大 10KB
const MAX_URL_LENGTH = 2048; // URL 最大长度
const MAX_VERSION_LENGTH = 50; // 版本号最大长度
const MIN_ADMIN_KEY_LENGTH = 12; // 密钥最小长度

// 速率限制
const RL_WINDOW_SEC = 60; // 窗口 60 秒
const RL_MAX_VERIFY = 10; // 每 IP 每窗口最多 10 次验证
const RL_MAX_WRITE = 20; // 每 IP 每窗口最多 20 次写操作
const RL_MAX_INIT = 3; // /api/_init 每 IP 每小时最多 3 次

// 失败锁定
const FAIL_LOCK_THRESHOLD = 5; // 连续失败 5 次
const FAIL_LOCK_DURATION = 900; // 锁定 15 分钟

// 允许跨域的来源
const ALLOWED_ORIGINS = [
    'https://vhax.zft1145.top',
    'https://vhaxt.zft1145.top',
    'http://localhost:8080',
    'http://127.0.0.1:8080'
];

// 安全响应头（所有响应都加）
const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'geolocation=(), microphone=(), camera=()'
};

function getCorsHeaders(request) {
    const origin = request.headers.get('Origin') || '';
    const allowed = ALLOWED_ORIGINS.indexOf(origin) !== -1 ? origin : ALLOWED_ORIGINS[0];
    return Object.assign({
        'Access-Control-Allow-Origin': allowed,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key',
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin'
    }, SECURITY_HEADERS);
}

// 统一 JSON 响应
function jsonResponse(data, status, extraHeaders) {
    return new Response(JSON.stringify(data), {
        status: status,
        headers: Object.assign({
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
        }, extraHeaders || {})
    });
}

// 获取客户端 IP
function getClientIP(request) {
    return request.headers.get('CF-Connecting-IP') ||
        request.headers.get('X-Real-IP') ||
        '0.0.0.0';
}

// 读取请求体（带大小限制）
async function readJsonBody(request, maxSize) {
    const contentLength = parseInt(request.headers.get('Content-Length') || '0', 10);
    if (contentLength > maxSize) {
        throw new Error('BODY_TOO_LARGE');
    }
    const text = await request.text();
    if (text.length > maxSize) {
        throw new Error('BODY_TOO_LARGE');
    }
    try {
        return JSON.parse(text);
    } catch (e) {
        throw new Error('INVALID_JSON');
    }
}

// 速率限制（KV 实现，滑动窗口近似）
async function checkRateLimit(env, ip, action, max, windowSec) {
    const now = Math.floor(Date.now() / 1000);
    const bucket = Math.floor(now / windowSec);
    const kvKey = `rl:${action}:${ip}:${bucket}`;

    let current = 0;
    try {
        const v = await env.CONFIG_KV.get(kvKey);
        current = v ? parseInt(v, 10) : 0;
    } catch (e) {
        // KV 读取失败时放行，避免影响正常服务
        return {
            allowed: true,
            remaining: max
        };
    }

    if (current >= max) {
        return {
            allowed: false,
            remaining: 0
        };
    }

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

// 失败次数管理（密钥错误累计）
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

// URL 合法性
function isValidHttpUrl(str) {
    if (typeof str !== 'string' || str.length === 0 || str.length > MAX_URL_LENGTH) return false;
    try {
        const u = new URL(str);
        return u.protocol === 'https:' || u.protocol === 'http:';
    } catch (e) {
        return false;
    }
}

// 常量时间比较
function safeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    if (a.length !== b.length) return false;
    let mismatch = 0;
    for (let i = 0; i < a.length; i++) {
        mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return mismatch === 0;
}

// 密钥校验（优先 KV，回退 Secret）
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

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        const path = url.pathname;
        const corsHeaders = getCorsHeaders(request);
        const ip = getClientIP(request);

        // 预检请求
        if (request.method === 'OPTIONS') {
            return new Response(null, {
                status: 204,
                headers: corsHeaders
            });
        }

        try {
            // ============ 诊断路由 ============
            if (path === '/api/_diag') {
                // 诊断本身也限速
                const rl = await checkRateLimit(env, ip, 'diag', 30, 60);
                if (!rl.allowed) {
                    return jsonResponse({
                        error: 'Too Many Requests'
                    }, 429, corsHeaders);
                }
                const kvKey = await env.CONFIG_KV.get(ADMIN_KEY_KEY);
                return jsonResponse({
                    hasKV: !!env.CONFIG_KV,
                    hasAdminKeyInKV: typeof kvKey === 'string' && kvKey.length > 0,
                    adminKeyLen: kvKey ? kvKey.length : 0,
                    hasSecret: typeof env.ADMIN_KEY === 'string' && env.ADMIN_KEY.length > 0
                }, 200, corsHeaders);
            }

            // ============ 一次性初始化密钥 ============
            if (path === '/api/_init' && request.method === 'POST') {
                const rl = await checkRateLimit(env, ip, 'init', RL_MAX_INIT, 3600);
                if (!rl.allowed) {
                    return jsonResponse({
                        error: 'Too Many Requests'
                    }, 429, corsHeaders);
                }

                let existing;
                try {
                    existing = await env.CONFIG_KV.get(ADMIN_KEY_KEY);
                } catch (e) {
                    return jsonResponse({
                        error: 'Service unavailable'
                    }, 503, corsHeaders);
                }
                if (existing) {
                    return jsonResponse({
                        error: 'Already initialized'
                    }, 403, corsHeaders);
                }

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

            // ============ 读取 / 写入配置 ============
            if (path === '/api/config') {
                // -------- GET --------
                if (request.method === 'GET') {
                    const rl = await checkRateLimit(env, ip, 'cfg-read', 60, 60);
                    if (!rl.allowed) {
                        return jsonResponse({
                            error: 'Too Many Requests'
                        }, 429, corsHeaders);
                    }
                    let config = DEFAULT_CONFIG;
                    try {
                        const stored = await env.CONFIG_KV.get(CONFIG_KEY, 'json');
                        if (stored) config = stored;
                    } catch (e) {}
                    return jsonResponse(config, 200, corsHeaders);
                }

                // -------- PUT --------
                if (request.method === 'PUT') {
                    const rl = await checkRateLimit(env, ip, 'cfg-write', RL_MAX_WRITE, 60);
                    if (!rl.allowed) {
                        return jsonResponse({
                            error: 'Too Many Requests'
                        }, 429, corsHeaders);
                    }

                    // 失败锁定检查
                    const fails = await getFailCount(env, ip);
                    if (fails >= FAIL_LOCK_THRESHOLD) {
                        return jsonResponse({
                            error: 'Too many failed attempts, try later'
                        }, 429, corsHeaders);
                    }

                    const adminKey = request.headers.get('X-Admin-Key');
                    const ok = await isAuthorized(adminKey, env);
                    if (!ok) {
                        const n = await incFailCount(env, ip);
                        const msg = n >= FAIL_LOCK_THRESHOLD ?
                            'Locked due to too many failures' :
                            'Unauthorized';
                        return jsonResponse({
                            error: msg
                        }, 401, corsHeaders);
                    }
                    // 成功则清零失败计数
                    await clearFailCount(env, ip);

                    // 解析请求体（带大小限制）
                    let newConfig;
                    try {
                        newConfig = await readJsonBody(request, MAX_BODY_SIZE);
                    } catch (e) {
                        if (e.message === 'BODY_TOO_LARGE') {
                            return jsonResponse({
                                error: 'Request too large'
                            }, 413, corsHeaders);
                        }
                        return jsonResponse({
                            error: 'Invalid JSON'
                        }, 400, corsHeaders);
                    }

                    if (!newConfig || typeof newConfig !== 'object') {
                        return jsonResponse({
                            error: 'Invalid payload'
                        }, 400, corsHeaders);
                    }

                    // 白名单字段校验
                    // 白名单字段校验
                    const cleanConfig = {};
                    for (const field of REQUIRED_FIELDS) {
                        const val = newConfig[field];
                        if (typeof val !== 'string' || !val.trim()) {
                            return jsonResponse({
                                error: 'Missing field: ' + field
                            }, 400, corsHeaders);
                        }
                        const trimmed = val.trim();

                        if (URL_FIELDS.indexOf(field) !== -1) {
                            if (!isValidHttpUrl(trimmed)) {
                                return jsonResponse({
                                    error: 'Invalid URL: ' + field
                                }, 400, corsHeaders);
                            }
                        } else if (field === 'moduleMode') {
                            if (trimmed !== 'url' && trimmed !== 'version') {
                                return jsonResponse({
                                    error: 'moduleMode must be url or version'
                                }, 400, corsHeaders);
                            }
                        } else if (field === 'moduleUrl') {
                            // 模式判定
                            const mode = newConfig.moduleMode === 'version' ? 'version' : 'url';
                            if (mode === 'url') {
                                if (!isValidHttpUrl(trimmed)) {
                                    return jsonResponse({
                                        error: 'Invalid URL: moduleUrl'
                                    }, 400, corsHeaders);
                                }
                            } else {
                                // 版本号模式：只允许字母、数字、点、横杠，最长 50
                                if (trimmed.length > 50 || !/^[A-Za-z0-9._-]+$/.test(trimmed)) {
                                    return jsonResponse({
                                        error: 'Invalid version: moduleUrl'
                                    }, 400, corsHeaders);
                                }
                            }
                        } else if (TEXT_FIELDS.indexOf(field) !== -1) {
                            if (trimmed.length > MAX_VERSION_LENGTH) {
                                return jsonResponse({
                                    error: 'Field too long: ' + field
                                }, 400, corsHeaders);
                            }
                        }
                        cleanConfig[field] = trimmed;
                    }

                    try {
                        await env.CONFIG_KV.put(CONFIG_KEY, JSON.stringify(cleanConfig));
                    } catch (e) {
                        return jsonResponse({
                            error: 'Failed to save'
                        }, 500, corsHeaders);
                    }
                    return jsonResponse({
                        success: true
                    }, 200, corsHeaders);
                }

                return jsonResponse({
                    error: 'Method not allowed'
                }, 405, corsHeaders);
            }

            // ============ 校验密钥 ============
            if (path === '/api/admin/verify' && request.method === 'POST') {
                const rl = await checkRateLimit(env, ip, 'verify', RL_MAX_VERIFY, RL_WINDOW_SEC);
                if (!rl.allowed) {
                    return jsonResponse({
                        success: false,
                        error: 'Too Many Requests'
                    }, 429, corsHeaders);
                }

                const fails = await getFailCount(env, ip);
                if (fails >= FAIL_LOCK_THRESHOLD) {
                    return jsonResponse({
                        success: false,
                        error: 'Locked'
                    }, 429, corsHeaders);
                }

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

                if (!ok) {
                    await incFailCount(env, ip);
                    return jsonResponse({
                        success: false
                    }, 401, corsHeaders);
                }

                await clearFailCount(env, ip);
                return jsonResponse({
                    success: true
                }, 200, corsHeaders);
            }

            // ============ 修改密钥 ============
            if (path === '/api/admin/change-key' && request.method === 'POST') {
                const rl = await checkRateLimit(env, ip, 'change-key', 5, 3600);
                if (!rl.allowed) {
                    return jsonResponse({
                        error: 'Too Many Requests'
                    }, 429, corsHeaders);
                }

                const fails = await getFailCount(env, ip);
                if (fails >= FAIL_LOCK_THRESHOLD) {
                    return jsonResponse({
                        error: 'Locked'
                    }, 429, corsHeaders);
                }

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
                    await incFailCount(env, ip);
                    return jsonResponse({
                        error: 'Unauthorized'
                    }, 401, corsHeaders);
                }

                if (typeof newKey !== 'string' ||
                    newKey.length < MIN_ADMIN_KEY_LENGTH ||
                    newKey.length > 128) {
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

                await clearFailCount(env, ip);
                return jsonResponse({
                    success: true
                }, 200, corsHeaders);
            }

            // ============ 健康检查 ============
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
            // 不泄露内部细节
            return jsonResponse({
                error: 'Internal server error'
            }, 500, corsHeaders);
        }
    }
};