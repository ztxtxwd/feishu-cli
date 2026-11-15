import puppeteer from "puppeteer-core";
import { CLOUDFLARE_API_BASE, resolveCloudflareAuth } from "./cloudflare-auth.js";
import type { BrowserSession } from "./types.js";

/**
 * Cloudflare Browser Run: a Chromium running at the edge, driven over CDP.
 *
 * Docs: https://developers.cloudflare.com/browser-run/cdp/puppeteer/
 *
 * The session is created over REST (so we know its id and can always close it),
 * then Puppeteer attaches to the session's own DevTools websocket.
 */

/**
 * Idle window for the remote session (Cloudflare closes idle sessions after
 * `keep_alive`, max 20 min). Keep it just above the scan wait: on the Workers
 * free plan browser time is capped at 10 minutes per day.
 */
const DEFAULT_KEEP_ALIVE_MS = 180_000;

function keepAliveMs(): number {
  const raw = Number(process.env.CLOUDFLARE_BROWSER_KEEP_ALIVE_MS);
  if (Number.isFinite(raw) && raw >= 10_000) return Math.min(raw, 1_200_000);
  return DEFAULT_KEEP_ALIVE_MS;
}

interface SessionDescription {
  sessionId: string;
  webSocketDebuggerUrl: string;
}

async function createRemoteSession(
  accountId: string,
  token: string,
): Promise<SessionDescription> {
  const url = `${CLOUDFLARE_API_BASE}/accounts/${accountId}/browser-rendering/devtools/browser?keep_alive=${keepAliveMs()}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: "{}",
  });
  const text = await response.text();

  if (response.status === 429) {
    const retryAfter = Number(response.headers.get("retry-after"));
    const lines = [
      "Cloudflare Browser Run 触发限流（HTTP 429）。免费计划限制：",
      "  - 每 20 秒最多新开 1 个浏览器",
      "  - 最多 3 个并发浏览器会话",
      "  - 每天 10 分钟浏览器时长",
    ];
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
      const resetAt = new Date(Date.now() + retryAfter * 1000);
      if (retryAfter > 300) {
        lines.push(
          `每日额度已用完，约 ${resetAt.toISOString()}（UTC）恢复，还有 ${Math.round(retryAfter / 60)} 分钟。`,
        );
      } else {
        lines.push(`建议 ${retryAfter} 秒后重试。`);
      }
    }
    lines.push("可以清理遗留会话、换账号，或升级 Workers 计划。");
    throw new Error(lines.join("\n"));
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(
      [
        `Cloudflare 拒绝该凭据 (HTTP ${response.status})：${text.slice(0, 160)}`,
        "这份凭据多半没有 Browser Rendering 权限。可以：",
        "  - 换成带 Browser Rendering - Edit 权限的 API 令牌：export CLOUDFLARE_API_TOKEN=...",
        "  - 或先 cf auth login，让 CLI 复用 cf 的登录态",
      ].join("\n"),
    );
  }
  if (!response.ok) {
    throw new Error(
      `创建 Cloudflare 浏览器会话失败 (HTTP ${response.status})：${text.slice(0, 300)}`,
    );
  }

  let json: { success?: boolean; result?: SessionDescription; errors?: unknown };
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Cloudflare 返回了非 JSON 响应：${text.slice(0, 200)}`);
  }
  if (!json.success || !json.result?.sessionId || !json.result.webSocketDebuggerUrl) {
    throw new Error(`Cloudflare 未返回可用会话：${text.slice(0, 300)}`);
  }
  return json.result;
}

async function deleteRemoteSession(
  accountId: string,
  token: string,
  sessionId: string,
): Promise<void> {
  try {
    await fetch(
      `${CLOUDFLARE_API_BASE}/accounts/${accountId}/browser-rendering/devtools/browser/${sessionId}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${token}` } },
    );
  } catch {
    // best effort: the session also expires on its own
  }
}

/** Attach to a remote Chromium through Cloudflare Browser Run. */
export async function openCloudflareSession(): Promise<BrowserSession> {
  const { accountId, token, source } = await resolveCloudflareAuth();
  const session = await createRemoteSession(accountId, token);

  let browser: Awaited<ReturnType<typeof puppeteer.connect>>;
  try {
    browser = await puppeteer.connect({
      browserWSEndpoint: session.webSocketDebuggerUrl,
      headers: { Authorization: `Bearer ${token}` },
      defaultViewport: null,
    });
  } catch (error) {
    await deleteRemoteSession(accountId, token, session.sessionId);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`连接 Cloudflare 浏览器会话失败：${message}`);
  }

  const version = await browser.version().catch(() => "Chromium");

  return {
    browser,
    describe: `Cloudflare Browser Run ${session.sessionId.slice(0, 8)} (${version}, ${source})`,
    close: async () => {
      await browser.close().catch(() => {});
      await deleteRemoteSession(accountId, token, session.sessionId);
    },
  };
}
