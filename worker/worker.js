/**
 * VHax 下载站后端 API
 * 管理员密钥存储在 KV 的 admin-key 键中（不再依赖 Secret）
 */

const DEFAULT_CONFIG = {
    moduleUrl: 'https://plum.now61.cn/f/5rXfp/VHax_1.0.15.apk',
    lowFrameworkUrl: 'https://plum.now61.cn/f/B0eiY/LSPatch_0.6.apk',
    lowPatchedUrl: 'https://plum.now61.cn/f/dpyU6/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.0.6.apk',
    highFrameworkUrl: 'https://plum.now61.cn/f/mryhX/LSPatch0.8.apk',
    highPatchedUrl: 'https://plum.now61.cn/f/9LgcP/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.LSPatch0.8.apk',
    backupFrameworkUrl: 'https://plum.now61.cn/f/KAMuy/%E5%8E%9F%E5%AD%90_1.8.apk',
    backupPatchedUrl: 'https://plum.now61.cn/f/OE1f1/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.%E5%8E%9F%E5%AD%901.8.apk',
    latestVersion: 'V1.0.15'
};

const CONFIG_KEY = 'site-config';
const ADMIN_KEY_KEY = 'admin-key';
const REQUIRED_FIELDS = [
    'moduleUrl', 'lowFrameworkUrl', 'lowPatchedUrl',
    'highFrameworkUrl', 'highPatchedUrl',
    'backupFrameworkUrl', 'backupPatchedUrl',
    'latestVersion'
];

const ALLOWED_ORIGINS = [
    'https://vhax.zft1145.top',
    'https://vhaxt.zft1145.top',
    'http://localhost:8080',
    'http://127.0.0.1:8080'
];

function getCorsHeaders(request) {
    const origin = request.headers.get('Origin') || '';
    const allowed = ALLOWED_ORIGINS.indexOf(origin) !== -1 ? origin : ALLOWED_ORIGINS[0];
    return {
        'Access-Control-Allow-Origin': allowed,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key',
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin'
    };
}

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        const path = url.pathname;
        const corsHeaders = getCorsHeaders(request);

        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: corsHeaders });
        }

        try {
            // ===== 诊断路由 =====
            if (path === '/api/_diag') {
                const kvKey = await env.CONFIG_KV.get(ADMIN_KEY_KEY);
                return jsonResponse({
                    hasKV: !!env.CONFIG_KV,
                    hasAdminKeyInKV: typeof kvKey === 'string' && kvKey.length > 0,
                    adminKeyLen: kvKey ? kvKey.length : 0,
                    hasSecret: typeof env.ADMIN_KEY === 'string' && env.ADMIN_KEY.length > 0
                }, 200, corsHeaders);
            }

            // ===== 一次性初始化管理员密钥 =====
            // 用法：curl -X POST https://vhaxt.zft1145.top/api/_init \
            //         -H "Content-Type: application/json" \
            //         -d '{"key":"你的强密码"}'
            // 只有 KV 中还没有 admin-key 时才能调用，一旦设置就锁定
            if (path === '/api/_init' && request.method === 'POST') {
                const existing = await env.CONFIG_KV.get(ADMIN_KEY_KEY);
                if (existing) {
                    return jsonResponse({ error: 'Already initialized' }, 403, corsHeaders);
                }
                let body;
                try {
                    body = await request.json();
                } catch (e) {
                    return jsonResponse({ error: 'Invalid JSON' }, 400, corsHeaders);
                }
                if (!body.key || typeof body.key !== 'string' || body.key.length < 8) {
                    return jsonResponse({ error: 'Key must be at least 8 characters' }, 400, corsHeaders);
                }
                await env.CONFIG_KV.put(ADMIN_KEY_KEY, body.key);
                return jsonResponse({ success: true, message: 'Admin key initialized' }, 200, corsHeaders);
            }

            // ===== GET / PUT /api/config =====
            if (path === '/api/config') {
                if (request.method === 'GET') {
                    let config = DEFAULT_CONFIG;
                    try {
                        const stored = await env.CONFIG_KV.get(CONFIG_KEY, 'json');
                        if (stored) config = stored;
                    } catch (e) {}
                    return jsonResponse(config, 200, corsHeaders);
                }

                if (request.method === 'PUT') {
                    const adminKey = request.headers.get('X-Admin-Key');
                    const ok = await isAuthorized(adminKey, env);
                    if (!ok) {
                        return jsonResponse({ error: 'Unauthorized' }, 401, corsHeaders);
                    }

                    let newConfig;
                    try {
                        newConfig = await request.json();
                    } catch (e) {
                        return jsonResponse({ error: 'Invalid JSON' }, 400, corsHeaders);
                    }

                    for (const field of REQUIRED_FIELDS) {
                        if (typeof newConfig[field] !== 'string' || !newConfig[field].trim()) {
                            return jsonResponse({ error: 'Invalid or missing field: ' + field }, 400, corsHeaders);
                        }
                    }

                    const cleanConfig = {};
                    for (const field of REQUIRED_FIELDS) {
                        cleanConfig[field] = newConfig[field].trim();
                    }

                    await env.CONFIG_KV.put(CONFIG_KEY, JSON.stringify(cleanConfig));
                    return jsonResponse({ success: true, config: cleanConfig }, 200, corsHeaders);
                }

                return jsonResponse({ error: 'Method not allowed' }, 405, corsHeaders);
            }

            // ===== POST /api/admin/verify =====
            if (path === '/api/admin/verify' && request.method === 'POST') {
                let body;
                try {
                    body = await request.json();
                } catch (e) {
                    return jsonResponse({ success: false }, 400, corsHeaders);
                }
                const key = body && body.key;
                const ok = await isAuthorized(key, env);
                if (!ok) {
                    return jsonResponse({ success: false }, 401, corsHeaders);
                }
                return jsonResponse({ success: true }, 200, corsHeaders);
            }

            // ===== POST /api/admin/change-key =====
            // 已登录用户修改密钥
            if (path === '/api/admin/change-key' && request.method === 'POST') {
                let body;
                try {
                    body = await request.json();
                } catch (e) {
                    return jsonResponse({ error: 'Invalid JSON' }, 400, corsHeaders);
                }
                const oldKey = body.oldKey;
                const newKey = body.newKey;

                const ok = await isAuthorized(oldKey, env);
                if (!ok) {
                    return jsonResponse({ error: 'Unauthorized' }, 401, corsHeaders);
                }
                if (!newKey || typeof newKey !== 'string' || newKey.length < 8) {
                    return jsonResponse({ error: 'New key must be at least 8 characters' }, 400, corsHeaders);
                }

                await env.CONFIG_KV.put(ADMIN_KEY_KEY, newKey);
                return jsonResponse({ success: true }, 200, corsHeaders);
            }

            // ===== 健康检查 =====
            if (path === '/' || path === '/health') {
                return jsonResponse({ status: 'ok', service: 'vhax-api' }, 200, corsHeaders);
            }

            return jsonResponse({ error: 'Not found' }, 404, corsHeaders);

        } catch (e) {
            return jsonResponse({ error: 'Internal server error', message: String(e && e.message || e) }, 500, corsHeaders);
        }
    }
};

/**
 * 校验管理员密钥
 * 优先从 KV 读取，KV 没有时回退到 env.ADMIN_KEY
 */
async function isAuthorized(provided, env) {
    if (typeof provided !== 'string' || !provided) return false;

    let expected = null;
    try {
        expected = await env.CONFIG_KV.get(ADMIN_KEY_KEY);
    } catch (e) {}

    if (!expected) {
        expected = env.ADMIN_KEY;
    }

    if (typeof expected !== 'string' || !expected) return false;
    if (provided.length !== expected.length) return false;

    let mismatch = 0;
    for (let i = 0; i < expected.length; i++) {
        mismatch |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
    }
    return mismatch === 0;
}

function jsonResponse(data, status, extraHeaders) {
    return new Response(JSON.stringify(data), {
        status: status,
        headers: Object.assign({
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
        }, extraHeaders || {})
    });
}
