# feishu-cli

飞书扫码登录 + 多 profile 凭据管理。扫码流程可以用**本机 Chrome**，也可以交给
**Cloudflare Browser Run**（跑在 Cloudflare 边缘的 Chromium，通过 CDP 远程驱动）。

```bash
npm install && npm run build
node dist/index.js --help
```

## 命令

```bash
feishu login [name]        # 扫码登录并保存 profile（默认 name=default）
feishu list | ls           # 列出所有 profile
feishu use <name>          # 切换活跃 profile
feishu whoami              # 看当前活跃 profile
feishu cookie [name]       # 输出 cookie 字符串，适合 $( ) 管道
feishu logout <name>       # 删除 profile
```

## 浏览器来源

`feishu login` 用 `--browser` 选择浏览器（也可用 `FEISHU_BROWSER` 环境变量）：

| 取值 | 行为 |
| --- | --- |
| `local`（默认） | 启动本机 Chrome/Chromium（`puppeteer.launch`），需要系统里装了 Chrome |
| `cloudflare` | 在 Cloudflare 边缘开一个 Chromium 会话，通过 CDP WebSocket 远程驱动；本机不需要浏览器 |

```bash
feishu login work --browser cloudflare
FEISHU_BROWSER=cloudflare feishu login work
```

两条路径共用同一套登录逻辑：拦截 `/accounts/qrlogin/init` 拿 QR token → 终端画二维码 →
监听 CDP `Page.frameStartedLoading` 判断「扫码后页面重载」→ 立刻抓 cookie。

### Cloudflare 模式

会话创建走 REST（`POST /accounts/{id}/browser-rendering/devtools/browser`），随后
`puppeteer.connect()` 连到该会话的 DevTools WebSocket，结束后 `DELETE` 关闭会话。
实现见 `src/lib/browser/cloudflare.ts` 与 `src/lib/browser/cloudflare-auth.ts`。

凭据按以下顺序自动解析：

1. `CLOUDFLARE_API_TOKEN`（+ `CLOUDFLARE_ACCOUNT_ID`）—— API 令牌，权限选 **Browser Rendering - Edit**
2. 本机 `cf` CLI 的登录态（`cf auth login`，读 `cf` 包里的 token 模块）
3. `cf` / `wrangler` 落盘的 OAuth 凭据（`~/.config/cloudflare/config/default.json`、
   `~/.config/.wrangler/config/default.toml`），过期则用 refresh_token 刷新并写回

账号 id 未显式给出时会 `GET /accounts` 自动推断（多个账号时报错并列出）。

相关环境变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` / `CF_API_TOKEN` | – | API 令牌（Browser Rendering - Edit） |
| `CLOUDFLARE_ACCOUNT_ID` / `CF_ACCOUNT_ID` | 自动推断 | 账号 id |
| `CLOUDFLARE_BROWSER_KEEP_ALIVE_MS` | `180000` | 远程会话空闲存活时间（上限 20 分钟） |
| `FEISHU_SCAN_TIMEOUT_MS` | `120000` | 等扫码的超时 |
| `FEISHU_NAV_TIMEOUT_MS` | `45000` | 打开登录页的超时 |
| `FEISHU_TOKEN_TIMEOUT_MS` | `30000` | 等 `qrlogin/init` 里 token 的超时 |

> Cloudflare Workers 免费计划的 Browser Run 限制：**每天 10 分钟**浏览器时长、
> 3 个并发会话、**每 20 秒最多新开 1 个**。撞限流时接口返回 429 + `retry-after`，
> 每日额度按 UTC 零点重置。

## 凭据存储

- `~/.feishu-cli/credentials.json`（`chmod 0600`）：各 profile 的 cookie 字符串
- `~/.feishu-cli/config.json`：`activeProfile`

## 代码结构

```
src/lib/browser.ts            # 登录编排：QR 拦截、二维码、扫码完成检测、抓 cookie
src/lib/browser/index.ts      # openSession(provider) 入口
src/lib/browser/types.ts      # BrowserSession / provider 枚举
src/lib/browser/local.ts      # 本机 Chrome
src/lib/browser/cloudflare.ts # Cloudflare Browser Run（CDP）
src/lib/browser/cloudflare-auth.ts # Cloudflare 凭据解析 / OAuth 刷新
```
