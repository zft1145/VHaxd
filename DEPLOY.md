# 部署

## 前端（静态页）

把仓库根目录的这些文件上传到站点根目录 `https://vhaxt.zft1145.top/`：

- `index.html`、`style.css`、`app.js`
- `logo.png`、`bg.jpg`
- `admin.html`、`d.html`、`d/`

## 后端（Cloudflare Worker）

```bash
cd worker
npx wrangler deploy
```

首次部署前需要：

```bash
# 设置管理密钥（必填，不要写进代码）
npx wrangler secret put ADMIN_KEY

# KV 命名空间已在 wrangler.toml 里绑定为 CONFIG_KV
```

## 本地预览

```bash
python3 -m http.server 8080
```
然后打开 `http://127.0.0.1:8080/`。
