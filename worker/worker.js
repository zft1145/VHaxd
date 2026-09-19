/**
 * VHax 下载站后端 API
 * 部署域名：https://vhaxt.zft1145.top
 * 前端 Pages 域名：https://vhax.zft1145.top
 */

const DEFAULT_CONFIG = {
    moduleUrl: 'https://plum.now61.cn/f/5rXfp/VHax_1.0.15.apk',
    lowFrameworkUrl: 'https://plum.now61.cn/f/B0eiY/LSPatch_0.6.apk',
    lowPatchedUrl: 'https://example.com/f/dpyU6/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.0.6.apk',
    highFrameworkUrl: 'https://plum.now61.cn/f/mryhX/LSPatch0.8.apk',
    highPatchedUrl: 'https://example.com/f/9LgcP/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.LSPatch0.8.apk',
    backupFrameworkUrl: 'https://plum.now61.cn/f/KAMuy/%E5%8E%9F%E5%AD%90_1.8.apk',
    backupPatchedUrl: 'https://example.com/f/OE1f1/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.%E5%8E%9F%E5%AD%901.8.apk',
    latestVersion: 'V1.0.15'
};

const CONFIG_KEY = 'site-config';
const REQUIRED_FIELDS = [
    'moduleUrl', 'lowFrameworkUrl', 'lowPatchedUrl',
    'highFrameworkUrl', 'highPatchedUrl',
    'backupFrameworkUrl', 'backupPatchedUrl',
    'latestVersion'
];

// 允许访问 API 的前端来源
const ALLOWED_ORIGINS = [
    'https://vhax.zft1145.top',
    'https://vhaxt.zft1145.top',
    'http://localhost:8080',
    'http://127.0.0.1:8080'
];

function getCorsHeaders(request) {
    const origin = request.headers.get('Origin') || '';
    const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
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
        if (path === '/api/_diag') {
    return jsonResponse({
        hasSecret: typeof env.ADMIN_KEY === 'string' && env.ADMIN_KEY.length > 0,
        secretLen: env.ADMIN_KEY ? env.ADMIN_KEY.length : 0,
        secretType: typeof env.ADMIN_KEY,
        envKeys: Object.keys(env).filter(function(k) {
            return k !== 'CONFIG_KV';
        })
    }, 200, corsHeaders);
        }
        const url = new URL(request.url);
        const path = url.pathname;
        const corsHeaders = getCorsHeaders(request);

        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: corsHeaders });
        }

        try {
            // ===== GET / PUT /api/config =====
            if (path === '/api/config') {
                if (request.method === 'GET') {
                    let config = await env.CONFIG_KV.get(CONFIG_KEY, 'json');
                    if (!config) config = DEFAULT_CONFIG;
                    return jsonResponse(config, 200, corsHeaders);
                }

                if (request.method === 'PUT') {
                    const adminKey = request.headers.get('X-Admin-Key');
                    if (!isAuthorized(adminKey, env)) {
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
                if (!isAuthorized(key, env)) {
                    return jsonResponse({ success: false }, 401, corsHeaders);
                }
                return jsonResponse({ success: true }, 200, corsHeaders);
            }

            // ===== 健康检查 =====
            if (path === '/' || path === '/health') {
                return jsonResponse({ status: 'ok', service: 'vhax-api' }, 200, corsHeaders);
            }

            return jsonResponse({ error: 'Not found' }, 404, corsHeaders);

        } catch (e) {
            return jsonResponse({ error: 'Internal server error', message: e.message }, 500, corsHeaders);
        }
    }
};

function isAuthorized(provided, env) {
    const expected = env && env.ADMIN_KEY;
    if (!expected || typeof provided !== 'string') return false;
    if (provided.length !== expected.length) return false;

    let mismatch = 0;
    for (let i = 0; i < expected.length; i++) {
        mismatch |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
    }
    return mismatch === 0;
}

function jsonResponse(data, status, extraHeaders) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...extraHeaders
        }
    });
                }
