/**
 * Cloudflare Worker: 将 *.zft1145.top 静默跳转到 *.xtz1.top
 *
 * 规则：
 * - 非 .zft1145.top 域名 → 404
 * - 根域名 zft1145.top（无前缀）→ 404，不跳转
 * - 忽略前缀：vhaxdkm、vhaxt → 404，不跳转
 * - 其他前缀 → 301 静默跳转到 前缀.xtz1.top，保留路径与查询参数
 */

// 忽略的子域名前缀列表（不跳转）
const IGNORED_PREFIXES = new Set(['vhaxdkm', 'vhaxt']);

const OLD_SUFFIX = '.zft1145.top';
const NEW_SUFFIX = '.xtz1.top';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const hostname = url.hostname;

    // 只处理 .zft1145.top 域名
    if (!hostname.endsWith(OLD_SUFFIX)) {
      return new Response('Not Found', { status: 404 });
    }

    // 提取前缀
    const prefix = hostname.slice(0, -OLD_SUFFIX.length);

    // 无前缀（根域名）→ 404，不跳转
    if (prefix === '') {
      return new Response('Not Found', { status: 404 });
    }

    // 忽略列表 → 404，不跳转
    if (IGNORED_PREFIXES.has(prefix.toLowerCase())) {
      return new Response('Not Found', { status: 404 });
    }

    // 构建新 URL（保留路径与查询参数）
    const newUrl = `https://${prefix}${NEW_SUFFIX}${url.pathname}${url.search}`;

    // 静默 301 跳转
    return Response.redirect(newUrl, 301);
  },
};
