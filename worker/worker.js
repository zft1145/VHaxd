/**
 * Cloudflare Worker: 将 *.zft1145.top 静默重定向到 *.xtz1.top
 * - 无界面，仅保留标题 "域名已更换"
 * - 立即跳转，保留原路径与查询参数
 * - 无前缀（根域名）不跳转 → 404
 * - 非 .zft1145.top 域名 → 404
 * - 忽略 vhaxdkm.zft1145.top → 404
 */

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const hostname = url.hostname;

    // 防御1：只处理 *.zft1145.top
    if (!hostname.endsWith('.zft1145.top')) {
      return new Response('Not Found', { status: 404 });
    }

    // 提取前缀
    const prefix = hostname.slice(0, -'.zft1145.top'.length);

    // 防御2：无前缀（根域名）不跳转
    if (prefix === '') {
      return new Response('Not Found', { status: 404 });
    }

    // 防御3：忽略 vhaxdkm 子域名
    if (prefix === 'vhaxdkm') {
      return new Response('Not Found', { status: 404 });
    }

    // 构造新地址：保留 path 与 search
    const newHostname = `${prefix}.xtz1.top`;
    const newUrl = `https://${newHostname}${url.pathname}${url.search}`;

    // 极简页面：仅标题 + 立即静默跳转
    const html =
      `<!DOCTYPE html><html><head><meta charset="UTF-8">` +
      `<title>域名已更换</title>` +
      `<meta http-equiv="refresh" content="0;url=${escapeHtml(newUrl)}">` +
      `<script>location.replace(${JSON.stringify(newUrl)});</script>` +
      `</head><body></body></html>`;

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      },
    });
  },
};

function escapeHtml(unsafe) {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}