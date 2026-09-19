/**
 * VHax 下载站后端
 * 通过 Cloudflare KV 存储下载链接与版本配置
 * 管理员密钥来自环境变量 ADMIN_KEY（禁止硬编码）
 */

// 默认配置（KV 中无配置时返回，避免空数据）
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
const REQUIRED_FIELDS = [
    'moduleUrl', 'lowFrameworkUrl', 'lowPatchedUrl',
    'highFrameworkUrl', 'highPatchedUrl',
    'backupFrameworkUrl', 'backupPatchedUrl',
    'latestVersion'
];

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        const path = url.pathname;

        // CORS 响应头
        const corsHeaders = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key',
            'Access-Control-Max-Age': '86400'
        };

        // 预检请求
        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: corsHeaders });
        }

        try {
            // ====== GET / PUT /api/config ======
            if (path === '/api/config') {
                if (request.method === 'GET') {
                    let config = await env.CONFIG_KV.get(CONFIG_KEY, 'json');
                    if (!config) {
                        config = DEFAULT_CONFIG;
                    }
                    return jsonResponse(config, 200, corsHeaders);
                }

                if (request.method === 'PUT') {
                    // 验证管理员密钥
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

                    // 字段校验
                    for (const field of REQUIRED_FIELDS) {
                        if (typeof newConfig[field] !== 'string' || !newConfig[field].trim()) {
                            return jsonResponse({ error: `Invalid or missing field: ${field}` }, 400, corsHeaders);
                        }
                    }

                    // 只保留允许的字段，避免注入
                    const cleanConfig = {};
                    for (const field of REQUIRED_FIELDS) {
                        cleanConfig[field] = newConfig[field].trim();
                    }

                    await env.CONFIG_KV.put(CONFIG_KEY, JSON.stringify(cleanConfig));
                    return jsonResponse({ success: true, config: cleanConfig }, 200, corsHeaders);
                }

                return jsonResponse({ error: 'Method not allowed' }, 405, corsHeaders);
            }

            // ====== POST /api/admin/verify ======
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

            // ====== 默认返回 404 ======
            return jsonResponse({ error: 'Not found' }, 404, corsHeaders);

        } catch (e) {
            return jsonResponse({ error: 'Internal server error', message: e.message }, 500, corsHeaders);
        }
    }
};

/**
 * 校验管理员密钥（使用常量时间比较，避免时序攻击）
 * @param {string|null} provided - 请求中提供的密钥
 * @param {Object} env - 环境变量
 * @returns {boolean}
 */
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

/**
 * 统一 JSON 响应
 */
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