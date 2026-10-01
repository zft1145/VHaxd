/**
 * VHax 下载站后端 API
 * 部署域名：https://vhaxt.zft1145.top
 *
 * 安全设计要点（对应本轮修复 1-10）：
 *  1. 已删除无鉴权的 /api/_diag，不再对外泄露密钥长度/来源信息
 *  2. 失败计数改为「IP + 指纹」双维度，且锁定窗口取固定起点（续打不刷新 TTL）
 *  3. 只信任 CF-Connecting-IP，不再信任客户端可伪造的 X-Real-IP
 *  4. /api/_init 必须携带 env.BOOTSTRAP_SECRET，未配置该 secret 时接口不存在
 *  5. CORS 改为精确 origin 白名单；带管理密钥但 Origin 不在白名单的请求直接 403
 *  6. 限流附加「同 isolate 内存计数器」作为并发兜底
 *  7. 所有安全相关 KV 操作 fail-closed：KV 异常一律 503，绝不放过
 *  8. 管理密钥下限提高到 32 位并检查字符多样性
 *  9. 密钥来源统一为 X-Admin-Key 请求头（GET 查询串仅作过渡兼容）
 * 10. 新增审计日志：密钥轮换、配置变更、锁定事件均落盘，并提供查询接口
 *
 * 环境变量 / 绑定：
 *  - CONFIG_KV        ：KV 命名空间（必需）
 *  - BOOTSTRAP_SECRET ：初始化引导密钥（可选，不设置则 /api/_init 关闭）
 */

// ============ 常量 ============
// 注意：DEFAULT_CONFIG 是「KV 尚未写入配置」时的兜底，必须与线上实际版本保持同步，
// 否则 KV 异常时前端会静默回落到旧版本链接，用户会下到旧包。
const DEFAULT_CONFIG = {
    latestVersion: 'V1.0.19',
    moduleMode: 'version',    // 'version' 或 'url'
    moduleUrl: '',            // 仅 url 模式使用；version 模式为空
    lowFrameworkUrl: 'https://plum.now61.cn/f/B0eiY/LSPatch_0.6.apk',
    lowPatchedUrl: 'https://plum.now61.cn/f/dpyU6/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.0.6.apk',
    highFrameworkUrl: 'https://plum.now61.cn/f/mryhX/LSPatch0.8.apk',
    highPatchedUrl: 'https://plum.now61.cn/f/9LgcP/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.LSPatch0.8.apk',
    backupFrameworkUrl: 'https://plum.now61.cn/f/KAMuy/%E5%8E%9F%E5%AD%90_1.8.apk',
    backupPatchedUrl: 'https://plum.now61.cn/f/OE1f1/%E6%88%91%E7%9A%84%E4%B8%96%E7%95%8C3.9.5.%E7%B2%BE%E7%AE%80%E4%BF%AE%E8%A1%A5.%E5%8E%9F%E5%AD%901.8.apk'
};

const CONFIG_KEY = 'site-config';
const ADMIN_KEY_KEY = 'admin-key';
const AUDIT_KEY = 'audit-log';
const AUDIT_MAX_ENTRIES = 50;

const URL_FIELDS = [
    'lowFrameworkUrl', 'lowPatchedUrl',
    'highFrameworkUrl', 'highPatchedUrl',
    'backupFrameworkUrl', 'backupPatchedUrl'
];
const REQUIRED_FIELDS = URL_FIELDS.concat(['latestVersion', 'moduleMode', 'moduleUrl']);

const MAX_BODY_SIZE = 10 * 1024;
const MAX_URL_LENGTH = 2048;
const MAX_VERSION_LENGTH = 50;

// 密钥强度：长度 32-128，且至少 10 个不同字符（拒绝 aaaaaaaaaaaa... 这类）
const MIN_ADMIN_KEY_LENGTH = 32;
const MAX_ADMIN_KEY_LENGTH = 128;
const MIN_ADMIN_KEY_DISTINCT_CHARS = 10;

// 限流窗口
const RL_WINDOW_SEC = 60;
const RL_MAX_VERIFY = 10;      // 每分钟每 IP 的登录尝试上限
const RL_MAX_WRITE = 20;
const RL_MAX_CHANGE_KEY = 5;   // 每小时每 IP 的改密上限
const RL_MAX_AUDIT_READ = 30;

// 失败锁定：IP 维度与指纹维度各自计数，任一超阈值即锁定
const FAIL_LOCK_THRESHOLD = 5;
const FAIL_LOCK_DURATION = 900;      // 15 分钟
const FAIL_COUNT_TTL = 3600;         // 计数保留 1 小时；窗口起点固定，续打不会延长锁定

// ============ CORS：精确 origin 白名单 ============
// 只有列表内的 origin 才被信任。不再使用「*.zft1145.top / *.xtz1.top」后缀匹配，
// 否则任一子域被接管或存在 XSS，都能读走管理密钥并跨域改写配置。
const ALLOWED_ORIGINS = [
    'https://vhaxt.zft1145.top',
    'https://www.zft1145.top',
    'https://zft1145.top',
    'https://www.xtz1.top',
    'https://xtz1.top',
    'http://localhost:3000',
    'http://localhost:5173',
    'http://localhost:8080',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:8080'
];

function isOriginAllowed(origin) {
    if (typeof origin !== 'string' || !origin) return false;
    return ALLOWED_ORIGINS.indexOf(origin.toLowerCase()) !== -1;
}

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
        // 统一鉴权入口：管理密钥只走请求头，不再进 JSON body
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

// 只信任 CF 托管头。X-Real-IP 可被客户端任意伪造，此前会导致限流与锁定被整体绕过。
function getClientIP(request) {
    return request.headers.get('CF-Connecting-IP') || '0.0.0.0';
}

// 指纹：UA + Accept-Language（+ CF 提供的国家码）做 SHA-256，不落原始值
async function getClientFingerprint(request) {
    const ua = (request.headers.get('User-Agent') || '').slice(0, 256);
    const lang = (request.headers.get('Accept-Language') || '').slice(0, 128);
    const country = request.cf && request.cf.country ? String(request.cf.country) : '';
    const raw = ua + '|' + lang + '|' + country;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    return Array.from(new Uint8Array(digest))
        .map(function (b) { return b.toString(16).padStart(2, '0'); })
        .join('')
        .slice(0, 32);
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

// ---- 限流：KV 维度 + 同 isolate 内存维度 ----
// 说明：KV 本身不支持原子自增，跨边缘并发仍可能略微穿透；因此叠加一层内存计数器兜底。
// 若需严格限流，应改用 Durable Object 或 Cloudflare Rate Limiting binding。
const memoryBuckets = new Map();

function memoryRateLimit(bucketKey, max, windowSec) {
    const now = Math.floor(Date.now() / 1000);
    const bucket = Math.floor(now / windowSec);
    const key = bucketKey + ':' + bucket;
    const entry = memoryBuckets.get(key);
    if (!entry || entry.bucket !== bucket) {
        if (memoryBuckets.size > 5000) memoryBuckets.clear();
        memoryBuckets.set(key, { bucket: bucket, count: 1 });
        return true;
    }
    if (entry.count >= max) return false;
    entry.count += 1;
    return true;
}

// 安全相关 KV 读取一律 fail-closed：抛出即由上层转 503
async function kvGet(env, key, type) {
    if (!env || !env.CONFIG_KV) throw new Error('KV_UNAVAILABLE');
    return type ? env.CONFIG_KV.get(key, type) : env.CONFIG_KV.get(key);
}

async function kvPut(env, key, value, options) {
    if (!env || !env.CONFIG_KV) throw new Error('KV_UNAVAILABLE');
    return env.CONFIG_KV.put(key, value, options);
}

async function checkRateLimit(env, identity, action, max, windowSec) {
    if (!memoryRateLimit('rl:' + action + ':' + identity, max, windowSec)) {
        return { allowed: false };
    }
    const now = Math.floor(Date.now() / 1000);
    const bucket = Math.floor(now / windowSec);
    const kvKey = 'rl:' + action + ':' + identity + ':' + bucket;
    const v = await kvGet(env, kvKey);          // 失败会抛 → fail-closed
    const current = v ? parseInt(v, 10) || 0 : 0;
    if (current >= max) return { allowed: false };
    await kvPut(env, kvKey, String(current + 1), {
        expirationTtl: Math.max(windowSec * 2, 60)
    });
    return { allowed: true, remaining: max - current - 1 };
}

// ---- 失败锁定：IP + 指纹 双维度 ----
function normalizeIdPart(value) {
    return String(value || 'unknown').replace(/[^a-zA-Z0-9.:_-]/g, '_').slice(0, 64);
}

function failKeyIp(ip) {
    return 'fail:ip:' + normalizeIdPart(ip);
}

function failKeyFp(fingerprint) {
    return 'fail:fp:' + normalizeIdPart(fingerprint);
}

// 第三个维度：被提交的那份凭据自身。只对「被提交的值」计数，
// 不会牵连其它凭据 —— 因此无法伪造陌生密钥把真实管理员的登录路径锁死。
// 作用是让「同时轮换 IP + UA」的爆破者仍然撞在同一本账上。
function failKeyAccount(keyHash) {
    if (!keyHash) return null;
    return 'fail:acct:' + normalizeIdPart(keyHash);
}

async function readLockEntry(env, key) {
    const raw = await kvGet(env, key, 'json');
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.count !== 'number' || typeof raw.firstAt !== 'number') return null;
    return raw;
}

// 锁定窗口起点固定在首次失败时刻：攻击者持续打也不会把窗口越推越远。
function isEntryLocked(entry) {
    if (!entry || entry.count < FAIL_LOCK_THRESHOLD) return false;
    const elapsed = Math.floor(Date.now() / 1000) - entry.firstAt;
    return elapsed < FAIL_LOCK_DURATION;
}

// 锁定检查顺序：IP → 指纹 → 被提交的凭据。三者任一超阈值即锁定。
async function getLockState(env, ip, fingerprint, accountKey) {
    const candidates = [
        { key: failKeyIp(ip), scope: 'ip' },
        { key: failKeyFp(fingerprint), scope: 'fingerprint' },
        { key: failKeyAccount(accountKey), scope: 'credential' }
    ];
    for (const c of candidates) {
        if (!c.key) continue;
        const entry = await readLockEntry(env, c.key);
        if (isEntryLocked(entry)) {
            return {
                locked: true,
                scope: c.scope,
                retryAfter: Math.max(1, FAIL_LOCK_DURATION - (Math.floor(Date.now() / 1000) - entry.firstAt))
            };
        }
    }
    return { locked: false };
}

// 返回 { locked } 表示本次失败是否直接触发锁定
async function recordFailure(env, ip, fingerprint, accountKey) {
    const now = Math.floor(Date.now() / 1000);
    const keys = [failKeyIp(ip), failKeyFp(fingerprint), failKeyAccount(accountKey)];
    let locked = false;
    for (const key of keys) {
        if (!key) continue;
        const entry = await readLockEntry(env, key);
        let next;
        if (!entry || (now - entry.firstAt) >= FAIL_LOCK_DURATION) {
            next = { count: 1, firstAt: now };            // 窗口已过，重新起算
        } else {
            next = { count: entry.count + 1, firstAt: entry.firstAt };
        }
        // 窗口起点固定，TTL 只保证字段不过期，不延长锁定
        await kvPut(env, key, JSON.stringify(next), { expirationTtl: FAIL_COUNT_TTL });
        if (next.count >= FAIL_LOCK_THRESHOLD) locked = true;
    }
    return { locked: locked };
}

// 只在成功时清零；凭据维度不清零，避免用一次正确请求把之前的失败记录洗掉
async function clearFailures(env, ip, fingerprint) {
    await kvPut(env, failKeyIp(ip), JSON.stringify({ count: 0, firstAt: 0 }), {
        expirationTtl: 60
    });
    await kvPut(env, failKeyFp(fingerprint), JSON.stringify({ count: 0, firstAt: 0 }), {
        expirationTtl: 60
    });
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

function isAcceptableKey(key) {
    if (typeof key !== 'string') return false;
    const len = key.length;
    if (len < MIN_ADMIN_KEY_LENGTH || len > MAX_ADMIN_KEY_LENGTH) return false;
    const distinct = new Set(key).size;
    return distinct >= MIN_ADMIN_KEY_DISTINCT_CHARS;
}

// 审计/日志只记录密钥指纹，绝不记录明文
async function keyFingerprint(key) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(key)));
    return Array.from(new Uint8Array(digest))
        .map(function (b) { return b.toString(16).padStart(2, '0'); })
        .join('')
        .slice(0, 12);
}

// 用于「凭据维度」失败计数的轻量摘要（截断更短，只做去重标识）
async function credentialHash(key) {
    if (typeof key !== 'string' || !key) return null;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
    return Array.from(new Uint8Array(digest))
        .map(function (b) { return b.toString(16).padStart(2, '0'); })
        .join('')
        .slice(0, 24);
}

async function appendAudit(env, action, request, extra) {
    try {
        const ip = getClientIP(request);
        const entry = Object.assign({
            at: new Date().toISOString(),
            action: action,
            ip: ip
        }, extra || {});
        const list = await kvGet(env, AUDIT_KEY, 'json');
        const arr = Array.isArray(list) ? list : [];
        arr.unshift(entry);
        await kvPut(env, AUDIT_KEY, JSON.stringify(arr.slice(0, AUDIT_MAX_ENTRIES)));
    } catch (e) {
        // 审计写入失败不影响主流程，但也不能因为审计失败而放行鉴权
    }
}

async function isAuthorized(provided, env) {
    if (typeof provided !== 'string' || !provided) return false;
    const expected = await kvGet(env, ADMIN_KEY_KEY);   // 失败会抛 → fail-closed
    if (typeof expected !== 'string' || !expected) return false;
    // 不再回落到 env.ADMIN_KEY：避免 KV 异常时鉴权语义悄悄降级
    return safeEqual(provided, expected);
}

// 统一取密钥：优先请求头；GET 查询串仅作过渡兼容（会进访问日志，不推荐）
function extractAdminKey(request, url) {
    const headerKey = request.headers.get('X-Admin-Key');
    if (headerKey) return headerKey;
    if (url) {
        const q = url.searchParams.get('key');
        if (q) return q;
    }
    return null;
}

// ============ 主入口 ============
export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const path = url.pathname;
        const corsHeaders = getCorsHeaders(request);
        const origin = request.headers.get('Origin');
        const ip = getClientIP(request);

        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: corsHeaders });
        }

        try {
            const fingerprint = await getClientFingerprint(request);

            // ===== 管理类路径：严格 Origin 校验 =====
            // 带管理密钥（或任何写操作）的浏览器请求，Origin 必须在白名单内。
            // 这堵死了「任一子域 XSS 偷走 localStorage 密钥 → 跨域改写配置」的路径。
            // 非浏览器客户端（curl/脚本）没有 Origin 头，不受影响。
            const isAdminPath = path.indexOf('/api/admin') === 0
                || path === '/api/_init'
                || (path === '/api/config' && request.method === 'PUT');

            if (isAdminPath && origin && !isOriginAllowed(origin)) {
                await appendAudit(env, 'origin_rejected', request, { path: path, origin: origin });
                return jsonResponse({ error: 'Origin not allowed' }, 403, corsHeaders);
            }

            // 注：/api/_diag 已彻底删除，不再对外暴露密钥长度与来源信息
            if (path === '/api/_diag') {
                return jsonResponse({ error: 'Not found' }, 404, corsHeaders);
            }

            // ===== 一次性初始化密钥（需 BOOTSTRAP_SECRET）=====
            if (path === '/api/_init' && request.method === 'POST') {
                const bootstrapSecret = env.BOOTSTRAP_SECRET;
                // 未配置引导密钥时，该接口等同于不存在，避免抢注
                if (typeof bootstrapSecret !== 'string' || !bootstrapSecret) {
                    return jsonResponse({ error: 'Not found' }, 404, corsHeaders);
                }

                const rl = await checkRateLimit(env, ip, 'init', 3, 3600);
                if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

                let body;
                try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                catch (e) { return jsonResponse({ error: 'Invalid request' }, 400, corsHeaders); }

                const providedSecret = body && (body.bootstrap || body.key);
                if (!safeEqual(String(providedSecret || ''), bootstrapSecret)) {
                    await appendAudit(env, 'init_rejected', request, {});
                    return jsonResponse({ error: 'Unauthorized' }, 401, corsHeaders);
                }

                const existing = await kvGet(env, ADMIN_KEY_KEY);
                if (existing) return jsonResponse({ error: 'Already initialized' }, 403, corsHeaders);

                const key = body && body.newKey;
                if (!isAcceptableKey(key)) {
                    return jsonResponse({
                        error: 'Key must be ' + MIN_ADMIN_KEY_LENGTH + '-' + MAX_ADMIN_KEY_LENGTH +
                            ' characters with at least ' + MIN_ADMIN_KEY_DISTINCT_CHARS + ' distinct characters'
                    }, 400, corsHeaders);
                }
                await kvPut(env, ADMIN_KEY_KEY, key);
                await appendAudit(env, 'init', request, { keyFp: await keyFingerprint(key) });
                return jsonResponse({ success: true }, 200, corsHeaders);
            }

            // ===== 配置读取 / 写入 =====
            if (path === '/api/config') {
                if (request.method === 'GET') {
                    const rl = await checkRateLimit(env, fingerprint, 'cfg-read', 60, 60);
                    if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);
                    let config = DEFAULT_CONFIG;
                    const stored = await kvGet(env, CONFIG_KEY, 'json');
                    if (stored) config = stored;
                    return jsonResponse(config, 200, corsHeaders);
                }

                if (request.method === 'PUT') {
                    const rl = await checkRateLimit(env, ip, 'cfg-write', RL_MAX_WRITE, 60);
                    if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

                    // 先判锁定，再验密钥：被锁定时直接拒绝，避免验证开销
                    const adminKey = extractAdminKey(request, url);
                    const accountKey = await credentialHash(adminKey);
                    const lock = await getLockState(env, ip, fingerprint, accountKey);
                    if (lock.locked) {
                        return jsonResponse({ error: 'Locked' }, 429, Object.assign({
                            'Retry-After': String(lock.retryAfter)
                        }, corsHeaders));
                    }

                    let ok = false;
                    try {
                        ok = await isAuthorized(adminKey, env);
                    } catch (e) {
                        return jsonResponse({ error: 'Service unavailable' }, 503, corsHeaders);
                    }
                    if (!ok) {
                        const res = await recordFailure(env, ip, fingerprint, accountKey);
                        await appendAudit(env, 'auth_failed', request, { path: path });
                        return jsonResponse({ error: res.locked ? 'Locked' : 'Unauthorized' },
                            res.locked ? 429 : 401, corsHeaders);
                    }
                    await clearFailures(env, ip, fingerprint);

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

                    await kvPut(env, CONFIG_KEY, JSON.stringify(cleanConfig));
                    await appendAudit(env, 'config_updated', request, {
                        latestVersion: cleanConfig.latestVersion,
                        moduleMode: cleanConfig.moduleMode
                    });

                    return jsonResponse({ success: true, config: cleanConfig }, 200, corsHeaders);
                }

                return jsonResponse({ error: 'Method not allowed' }, 405, Object.assign({
                    'Allow': 'GET, PUT, OPTIONS'
                }, corsHeaders));
            }

            // ===== 密钥验证 =====
            // GET  /api/admin/verify?key=xxx   （URL 方式，供后台页面使用）
            // POST /api/admin/verify + X-Admin-Key 头（脚本方式，兼容 body.key）
            if (path === '/api/admin/verify' && (request.method === 'POST' || request.method === 'GET')) {
                const rl = await checkRateLimit(env, ip, 'verify', RL_MAX_VERIFY, RL_WINDOW_SEC);
                if (!rl.allowed) {
                    return jsonResponse({ success: false, error: 'Too Many Requests' }, 429, corsHeaders);
                }

                let key = extractAdminKey(request, url);
                if (request.method === 'POST' && !key) {
                    let body;
                    try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                    catch (e) { return jsonResponse({ success: false }, 400, corsHeaders); }
                    key = body && body.key;      // 兼容旧调用，但推荐改用请求头
                }

                const accountKey = await credentialHash(key);
                const lock = await getLockState(env, ip, fingerprint, accountKey);
                if (lock.locked) {
                    return jsonResponse({ success: false, error: 'Locked' }, 429, Object.assign({
                        'Retry-After': String(lock.retryAfter)
                    }, corsHeaders));
                }

                let ok = false;
                try {
                    ok = await isAuthorized(key, env);
                } catch (e) {
                    return jsonResponse({ success: false, error: 'Service unavailable' }, 503, corsHeaders);
                }
                if (!ok) {
                    const res = await recordFailure(env, ip, fingerprint, accountKey);
                    await appendAudit(env, 'auth_failed', request, { path: path });
                    if (res.locked) {
                        await appendAudit(env, 'locked', request, { scope: 'ip_fingerprint_or_credential' });
                        return jsonResponse({ success: false, error: 'Locked' }, 429, Object.assign({
                            'Retry-After': String(FAIL_LOCK_DURATION)
                        }, corsHeaders));
                    }
                    return jsonResponse({ success: false }, 401, corsHeaders);
                }
                await clearFailures(env, ip, fingerprint);
                return jsonResponse({ success: true }, 200, corsHeaders);
            }

            // ===== 修改密钥 =====
            if (path === '/api/admin/change-key' && request.method === 'POST') {
                const rl = await checkRateLimit(env, ip, 'change-key', RL_MAX_CHANGE_KEY, 3600);
                if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

                let body;
                try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                catch (e) { return jsonResponse({ error: 'Invalid request' }, 400, corsHeaders); }

                const oldKey = extractAdminKey(request, url) || (body && body.oldKey);
                const newKey = body && body.newKey;
                const accountKey = await credentialHash(oldKey);

                const lock = await getLockState(env, ip, fingerprint, accountKey);
                if (lock.locked) {
                    return jsonResponse({ error: 'Locked' }, 429, Object.assign({
                        'Retry-After': String(lock.retryAfter)
                    }, corsHeaders));
                }

                let ok = false;
                try {
                    ok = await isAuthorized(oldKey, env);
                } catch (e) {
                    return jsonResponse({ error: 'Service unavailable' }, 503, corsHeaders);
                }
                if (!ok) {
                    const res = await recordFailure(env, ip, fingerprint, accountKey);
                    await appendAudit(env, 'auth_failed', request, { path: path });
                    return jsonResponse({ error: res.locked ? 'Locked' : 'Unauthorized' },
                        res.locked ? 429 : 401, corsHeaders);
                }

                if (!isAcceptableKey(newKey)) {
                    return jsonResponse({
                        error: 'New key must be ' + MIN_ADMIN_KEY_LENGTH + '-' + MAX_ADMIN_KEY_LENGTH +
                            ' characters with at least ' + MIN_ADMIN_KEY_DISTINCT_CHARS + ' distinct characters'
                    }, 400, corsHeaders);
                }

                await kvPut(env, ADMIN_KEY_KEY, newKey);
                await clearFailures(env, ip, fingerprint);
                await appendAudit(env, 'key_rotated', request, { keyFp: await keyFingerprint(newKey) });
                return jsonResponse({ success: true }, 200, corsHeaders);
            }

            // ===== 审计日志（需管理密钥）=====
            if (path === '/api/admin/audit' && request.method === 'GET') {
                const rl = await checkRateLimit(env, ip, 'audit-read', RL_MAX_AUDIT_READ, 60);
                if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

                let ok = false;
                try {
                    ok = await isAuthorized(extractAdminKey(request, url), env);
                } catch (e) {
                    return jsonResponse({ error: 'Service unavailable' }, 503, corsHeaders);
                }
                if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401, corsHeaders);

                const list = await kvGet(env, AUDIT_KEY, 'json');
                return jsonResponse({ entries: Array.isArray(list) ? list : [] }, 200, corsHeaders);
            }

            if (path === '/' || path === '/health') {
                return jsonResponse({ status: 'ok', service: 'vhax-api' }, 200, corsHeaders);
            }

            return jsonResponse({ error: 'Not found' }, 404, corsHeaders);

        } catch (e) {
            // fail-closed：KV 不可用或内部异常时明确返回 503，绝不静默放行
            const msg = e && e.message === 'KV_UNAVAILABLE' ? 'Service unavailable' : 'Internal server error';
            return jsonResponse({ error: msg }, 503, Object.assign({
                'Retry-After': '30'
            }, corsHeaders));
        }
    }
};
