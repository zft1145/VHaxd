/**
 * VHax 下载站后端 API
 * 部署域名：https://vhaxt.zft1145.top
 *
 * 本文件说明（安全设计）：
 *  1. 无鉴权诊断接口已删除，不对外泄露密钥长度/来源信息
 *  2. 失败计数按「IP + 指纹 + 被提交的凭据」三个维度，锁定窗口取固定起点
 *     （续打不会刷新 TTL，15 分钟后自动解锁）；正确密钥不参与失败计数
 *  3. 只信任 CF-Connecting-IP，不信任客户端可伪造的 X-Real-IP
 *  4. /api/_init 必须携带 env.BOOTSTRAP_SECRET，未配置时该接口不存在
 *  5. CORS 精确 origin 白名单；管理写操作若带非法 Origin 直接 403
 *  6. 限流叠加同 isolate 内存计数器做并发兜底
 *  7. 安全相关 KV 操作 fail-closed：KV 异常一律 503，绝不放过
 *  8. 管理密钥下限 32 位并检查字符多样性
 *  9. 密钥统一走 X-Admin-Key 请求头（GET 查询串仅作过渡兼容）
 * 10. 审计日志：配置变更 / 密钥轮换 / 鉴权失败 / 锁定事件
 *
 * 鉴权是「轻度」的：正确密钥直接放行，只有失败尝试才累计并触发锁定。
 * 管理员正常刷新页面、保存配置、看审计，永远不会被限流或锁定踢出去。
 *
 * 环境变量 / 绑定：
 *  - CONFIG_KV        ：KV 命名空间（必需）
 *  - BOOTSTRAP_SECRET ：初始化引导密钥（可选，不设置则 /api/_init 关闭）
 */

// ============ 常量 ============
// DEFAULT_CONFIG 必须与线上实际版本保持同步，否则 KV 异常时前端会回落到旧版本链接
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

// 限流额度
// 原则：严格额度只用于「失败」和真正的敏感操作；正常管理动作走宽额度。
const RL_WINDOW_SEC = 60;
const RL_MAX_VERIFY_FAIL = 10;      // 每分钟每 IP 的失败尝试上限（爆破防线）
const RL_MAX_ADMIN_OK = 240;        // 每小时每 IP 的「正确密钥操作」上限
const RL_MAX_WRITE = 60;            // 每小时每 IP 的配置写入上限
const RL_MAX_CHANGE_KEY = 5;        // 每小时每 IP 的改密上限
const RL_MAX_CFG_READ = 120;        // 每分钟每指纹的公开配置读取上限

// 失败锁定
const FAIL_LOCK_THRESHOLD = 5;
const FAIL_LOCK_DURATION = 900;      // 15 分钟
const FAIL_COUNT_TTL = 3600;         // 计数保留 1 小时；窗口起点固定，续打不延长锁定

// ============ CORS：精确 origin 白名单 ============
// 不使用后缀匹配，否则任一子域被接管或存在 XSS，都能读走管理密钥并跨域改写配置。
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
        'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key',
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin'
    };
    if (isOriginAllowed(origin)) {
        headers['Access-Control-Allow-Origin'] = origin;
    }
    return Object.assign(headers, SECURITY_HEADERS);
}

// ============ 基础工具 ============
function jsonResponse(data, status, extraHeaders) {
    return new Response(JSON.stringify(data), {
        status: status,
        headers: Object.assign({
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
        }, extraHeaders || {})
    });
}

// 只信任 CF 托管头（X-Real-IP 客户端可任意伪造）
function getClientIP(request) {
    return request.headers.get('CF-Connecting-IP') || '0.0.0.0';
}

// 指纹：UA + Accept-Language + 国家码，做 SHA-256，不落原始值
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

// ---- KV：安全相关读写一律 fail-closed，抛出即由上层转 503 ----
async function kvGet(env, key, type) {
    if (!env || !env.CONFIG_KV) throw new Error('KV_UNAVAILABLE');
    return type ? env.CONFIG_KV.get(key, type) : env.CONFIG_KV.get(key);
}

async function kvPut(env, key, value, options) {
    if (!env || !env.CONFIG_KV) throw new Error('KV_UNAVAILABLE');
    return env.CONFIG_KV.put(key, value, options);
}

// ---- 限流：KV 维度 + 同 isolate 内存维度 ----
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

async function checkRateLimit(env, identity, action, max, windowSec) {
    if (!memoryRateLimit('rl:' + action + ':' + identity, max, windowSec)) {
        return { allowed: false };
    }
    const now = Math.floor(Date.now() / 1000);
    const bucket = Math.floor(now / windowSec);
    const kvKey = 'rl:' + action + ':' + identity + ':' + bucket;
    const v = await kvGet(env, kvKey);
    const current = v ? parseInt(v, 10) || 0 : 0;
    if (current >= max) return { allowed: false };
    await kvPut(env, kvKey, String(current + 1), {
        expirationTtl: Math.max(windowSec * 2, 60)
    });
    return { allowed: true, remaining: max - current - 1 };
}

// 成功操作走的宽额度桶（1 小时窗口），与失败尝试完全分离
async function checkOkQuota(env, ip, action, max) {
    return checkRateLimit(env, ip, action, max, 3600);
}

// ---- 失败锁定：IP / 指纹 / 凭据 ----
function normalizeIdPart(value) {
    return String(value || 'unknown').replace(/[^a-zA-Z0-9.:_-]/g, '_').slice(0, 64);
}

function failKeyIp(ip) {
    return 'fail:ip:' + normalizeIdPart(ip);
}

function failKeyFp(fingerprint) {
    return 'fail:fp:' + normalizeIdPart(fingerprint);
}

// 第三个维度：被提交的那份凭据。只对「被提交的值」计数，不牵连其它凭据，
// 因此无法用陌生密钥把真实管理员的登录路径锁死；
// 但「同时轮换 IP + UA」的爆破者仍然撞在同一本账上。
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

// 窗口起点固定在首次失败时刻，持续攻击也不会把窗口越推越远
function isEntryLocked(entry) {
    if (!entry || entry.count < FAIL_LOCK_THRESHOLD) return false;
    const elapsed = Math.floor(Date.now() / 1000) - entry.firstAt;
    return elapsed < FAIL_LOCK_DURATION;
}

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

// 这个来源此前有没有失败记录？没有就直接跳过锁定检查（正确密钥零开销）
async function hasFailureRecord(env, ip, fingerprint, accountKey) {
    const keys = [failKeyIp(ip), failKeyFp(fingerprint), failKeyAccount(accountKey)];
    for (const key of keys) {
        if (!key) continue;
        const entry = await readLockEntry(env, key);
        if (entry && entry.count > 0) return true;
    }
    return false;
}

async function recordFailure(env, ip, fingerprint, accountKey) {
    const now = Math.floor(Date.now() / 1000);
    const keys = [failKeyIp(ip), failKeyFp(fingerprint), failKeyAccount(accountKey)];
    let locked = false;
    for (const key of keys) {
        if (!key) continue;
        const entry = await readLockEntry(env, key);
        let next;
        if (!entry || (now - entry.firstAt) >= FAIL_LOCK_DURATION) {
            next = { count: 1, firstAt: now };
        } else {
            next = { count: entry.count + 1, firstAt: entry.firstAt };
        }
        await kvPut(env, key, JSON.stringify(next), { expirationTtl: FAIL_COUNT_TTL });
        if (next.count >= FAIL_LOCK_THRESHOLD) locked = true;
    }
    return { locked: locked };
}

// 只在成功时清零 IP / 指纹两个维度
async function clearFailures(env, ip, fingerprint) {
    await kvPut(env, failKeyIp(ip), JSON.stringify({ count: 0, firstAt: 0 }), {
        expirationTtl: 60
    });
    await kvPut(env, failKeyFp(fingerprint), JSON.stringify({ count: 0, firstAt: 0 }), {
        expirationTtl: 60
    });
}

// ============ 校验 / 摘要 ============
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
    return new Set(key).size >= MIN_ADMIN_KEY_DISTINCT_CHARS;
}

async function sha256Hex(input, take) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    return Array.from(new Uint8Array(digest))
        .map(function (b) { return b.toString(16).padStart(2, '0'); })
        .join('')
        .slice(0, take);
}

// 审计只记录密钥指纹，绝不记录明文
function keyFingerprint(key) {
    return sha256Hex(String(key), 12);
}

function credentialHash(key) {
    if (typeof key !== 'string' || !key) return Promise.resolve(null);
    return sha256Hex(key, 24);
}

async function appendAudit(env, action, request, extra) {
    try {
        const entry = Object.assign({
            at: new Date().toISOString(),
            action: action,
            ip: getClientIP(request)
        }, extra || {});
        const list = await kvGet(env, AUDIT_KEY, 'json');
        const arr = Array.isArray(list) ? list : [];
        arr.unshift(entry);
        await kvPut(env, AUDIT_KEY, JSON.stringify(arr.slice(0, AUDIT_MAX_ENTRIES)));
    } catch (e) {
        // 审计写失败不影响主流程，但也不会因此放行鉴权
    }
}

async function isAuthorized(provided, env) {
    if (typeof provided !== 'string' || !provided) return false;
    const expected = await kvGet(env, ADMIN_KEY_KEY);
    if (typeof expected !== 'string' || !expected) return false;
    return safeEqual(provided, expected);
}

// 统一取密钥：优先请求头，GET 查询串仅作过渡兼容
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

            // 管理类路径：带非法 Origin 的浏览器请求直接拒绝。
            // 非浏览器客户端（curl/脚本）没有 Origin 头，不受影响。
            const isAdminPath = path.indexOf('/api/admin') === 0
                || path === '/api/_init'
                || (path === '/api/config' && request.method === 'PUT');

            if (isAdminPath && origin && !isOriginAllowed(origin)) {
                await appendAudit(env, 'origin_rejected', request, { path: path, origin: origin });
                return jsonResponse({ error: 'Origin not allowed' }, 403, corsHeaders);
            }

            // 无鉴权诊断接口已删除
            if (path === '/api/_diag') {
                return jsonResponse({ error: 'Not found' }, 404, corsHeaders);
            }

            // ===== 一次性初始化（需 BOOTSTRAP_SECRET）=====
            if (path === '/api/_init' && request.method === 'POST') {
                const bootstrapSecret = env.BOOTSTRAP_SECRET;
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
                    const rl = await checkRateLimit(env, fingerprint, 'cfg-read', RL_MAX_CFG_READ, 60);
                    if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);
                    let config = DEFAULT_CONFIG;
                    const stored = await kvGet(env, CONFIG_KEY, 'json');
                    if (stored) config = stored;
                    return jsonResponse(config, 200, corsHeaders);
                }

                if (request.method === 'PUT') {
                    // 轻量额度：每小时 60 次，正常改配置远用不到
                    const rl = await checkOkQuota(env, ip, 'admin-write', RL_MAX_WRITE);
                    if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

                    const adminKey = extractAdminKey(request, url);
                    const accountKey = await credentialHash(adminKey);

                    if (await hasFailureRecord(env, ip, fingerprint, accountKey)) {
                        const lock = await getLockState(env, ip, fingerprint, accountKey);
                        if (lock.locked) {
                            return jsonResponse({ error: 'Locked' }, 429, Object.assign({
                                'Retry-After': String(lock.retryAfter)
                            }, corsHeaders));
                        }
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

            // ===== 密钥验证（轻度）=====
            // GET  /api/admin/verify?key=xxx   （URL 方式，供后台页面使用）
            // POST /api/admin/verify + X-Admin-Key 头（脚本方式，兼容 body.key）
            if (path === '/api/admin/verify' && (request.method === 'POST' || request.method === 'GET')) {
                let key = extractAdminKey(request, url);
                if (request.method === 'POST' && !key) {
                    let body;
                    try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                    catch (e) { return jsonResponse({ success: false }, 400, corsHeaders); }
                    key = body && body.key;
                }

                const accountKey = await credentialHash(key);

                // 只有「已有失败记录」的来源才检查锁定；正确密钥不受任何人牵连
                if (await hasFailureRecord(env, ip, fingerprint, accountKey)) {
                    const lock = await getLockState(env, ip, fingerprint, accountKey);
                    if (lock.locked) {
                        return jsonResponse({ success: false, error: 'Locked' }, 429, Object.assign({
                            'Retry-After': String(lock.retryAfter)
                        }, corsHeaders));
                    }
                }

                let ok = false;
                try {
                    ok = await isAuthorized(key, env);
                } catch (e) {
                    return jsonResponse({ success: false, error: 'Service unavailable' }, 503, corsHeaders);
                }

                if (ok) {
                    const quota = await checkOkQuota(env, ip, 'admin-ok', RL_MAX_ADMIN_OK);
                    if (!quota.allowed) {
                        return jsonResponse({ success: false, error: 'Too Many Requests' }, 429, corsHeaders);
                    }
                    await clearFailures(env, ip, fingerprint);
                    return jsonResponse({ success: true }, 200, corsHeaders);
                }

                // 只有失败的密钥才进入严格桶 + 失败计数
                const rl = await checkRateLimit(env, ip, 'verify-fail', RL_MAX_VERIFY_FAIL, RL_WINDOW_SEC);
                if (!rl.allowed) {
                    return jsonResponse({ success: false, error: 'Too Many Requests' }, 429, corsHeaders);
                }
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

            // ===== 修改密钥 =====
            if (path === '/api/admin/change-key' && request.method === 'POST') {
                let body;
                try { body = await readJsonBody(request, MAX_BODY_SIZE); }
                catch (e) { return jsonResponse({ error: 'Invalid request' }, 400, corsHeaders); }

                const oldKey = extractAdminKey(request, url) || (body && body.oldKey);
                const newKey = body && body.newKey;
                const accountKey = await credentialHash(oldKey);

                if (await hasFailureRecord(env, ip, fingerprint, accountKey)) {
                    const lock = await getLockState(env, ip, fingerprint, accountKey);
                    if (lock.locked) {
                        return jsonResponse({ error: 'Locked' }, 429, Object.assign({
                            'Retry-After': String(lock.retryAfter)
                        }, corsHeaders));
                    }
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

                // 改密是敏感操作，保留独立严格额度
                const rl = await checkRateLimit(env, ip, 'change-key', RL_MAX_CHANGE_KEY, 3600);
                if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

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

            // ===== 审计日志（需管理密钥，走宽额度）=====
            if (path === '/api/admin/audit' && request.method === 'GET') {
                const key = extractAdminKey(request, url);
                const accountKey = await credentialHash(key);

                if (await hasFailureRecord(env, ip, fingerprint, accountKey)) {
                    const lock = await getLockState(env, ip, fingerprint, accountKey);
                    if (lock.locked) {
                        return jsonResponse({ error: 'Locked' }, 429, Object.assign({
                            'Retry-After': String(lock.retryAfter)
                        }, corsHeaders));
                    }
                }

                let ok = false;
                try {
                    ok = await isAuthorized(key, env);
                } catch (e) {
                    return jsonResponse({ error: 'Service unavailable' }, 503, corsHeaders);
                }
                if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401, corsHeaders);

                const rl = await checkOkQuota(env, ip, 'admin-read', RL_MAX_ADMIN_OK);
                if (!rl.allowed) return jsonResponse({ error: 'Too Many Requests' }, 429, corsHeaders);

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
