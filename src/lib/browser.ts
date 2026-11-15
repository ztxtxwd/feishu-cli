import { execSync } from "node:child_process";
import { openSession } from "./browser/index.js";
import type { BrowserProvider, BrowserSession } from "./browser/index.js";

const LOGIN_URL =
  "https://accounts.feishu.cn/accounts/page/login?app_id=11&force_login=1&no_trap=1&redirect_uri=https%3A%2F%2Fwww.feishu.cn%2F";

const QR_INIT_URL = "/accounts/qrlogin/init";
const SCAN_TIMEOUT = readTimeout("FEISHU_SCAN_TIMEOUT_MS", 120_000); // 2 minutes for QR scan
const TOKEN_TIMEOUT = readTimeout("FEISHU_TOKEN_TIMEOUT_MS", 30_000);
const NAV_TIMEOUT = readTimeout("FEISHU_NAV_TIMEOUT_MS", 45_000);

function readTimeout(env: string, fallback: number): number {
  const raw = Number(process.env[env]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

export interface LoginOptions {
  /** Where the browser runs: this machine or Cloudflare Browser Run. */
  provider?: BrowserProvider;
  /** Called once the browser is attached, before the page loads. */
  onBrowserReady?: (session: BrowserSession) => void;
}

export async function loginWithQR(options: LoginOptions = {}): Promise<string> {
  const session = await openSession(options.provider ?? "local");
  options.onBrowserReady?.(session);

  try {
    const browser = session.browser;
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 }).catch(() => {});

    // Intercept qrlogin/init response to get token
    const tokenPromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("等待 QR token 超时")),
        TOKEN_TIMEOUT,
      );
      page.on("response", async (response) => {
        if (response.url().includes(QR_INIT_URL)) {
          try {
            const body = (await response.json()) as {
              data?: { step_info?: { token?: string } };
            };
            if (body?.data?.step_info?.token) {
              clearTimeout(timer);
              resolve(body.data.step_info.token);
            }
          } catch {}
        }
      });
    });

    try {
      await page.goto(LOGIN_URL, { waitUntil: "networkidle2", timeout: NAV_TIMEOUT });
    } catch (error) {
      // A remote browser on a slow link can miss the networkidle window even
      // though the login page is up; keep going and let the token race decide.
      if (!page.url().includes("accounts.feishu.cn")) {
        throw error;
      }
    }

    const token = await tokenPromise;
    const qrData = JSON.stringify({ qrlogin: { token } });
    displayQRCode(qrData);
    console.log("\n请使用飞书 App 扫描上方二维码登录...\n");

    // After initial load, detect page reload via CDP frameStartedLoading.
    // When QR login succeeds the page reloads — this fires at the instant
    // the unload happens, before any new resources are fetched.
    const cdp = await page.createCDPSession();
    await cdp.send("Page.enable");
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("扫码超时")), SCAN_TIMEOUT);
      cdp.once("Page.frameStartedLoading", () => {
        clearTimeout(timer);
        resolve();
      });
    });

    // Cookies are already set before the reload — grab them immediately
    const cookies = await browser.cookies();
    const cookieString = cookies
      .filter((c) => c.domain.includes("feishu.cn"))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");

    if (!cookieString) {
      throw new Error("未能获取到飞书 cookies，登录可能未成功");
    }

    return cookieString;
  } finally {
    await session.close();
  }
}

function displayQRCode(data: string): void {
  try {
    const encoded = encodeURIComponent(data);
    const result = execSync(`curl -s "https://qrenco.de/${encoded}"`, {
      encoding: "utf-8",
      timeout: 10_000,
    });
    // qrenco.de returns QR with a █ border (quiet zone):
    //   - top/bottom: 2 full rows of █
    //   - left/right: 4 █ per side on each content row
    // Trim to keep only 1 row top/bottom and 1 █ left/right as minimal quiet zone.
    const lines = result.split("\n").filter((l) => l.length > 0);

    // Remove 1 of the 2 border rows from top and bottom
    const fullBlockRow = (s: string) => /^█+$/.test(s.trimEnd());
    if (fullBlockRow(lines[0])) lines.shift();
    if (lines.length > 0 && fullBlockRow(lines[lines.length - 1])) lines.pop();

    // Trim 3 █ from left and right of each line (keep 1 as quiet zone)
    const trimmed = lines.map((line) =>
      line.replace(/^█{1,3}/, "").replace(/█{1,3}$/, ""),
    );
    console.log(trimmed.join("\n"));
  } catch {
    console.log("无法生成终端二维码，QR 数据：");
    console.log(data);
  }
}
