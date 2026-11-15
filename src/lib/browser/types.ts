import type { Browser } from "puppeteer-core";

/** A browser we can drive: either a local Chrome launch or a remote CDP session. */
export interface BrowserSession {
  browser: Browser;
  /** Human readable origin, printed by `feishu login` (e.g. which remote session). */
  describe: string;
  /** Release the browser and, for remote sessions, the remote session itself. */
  close(): Promise<void>;
}

export type BrowserProvider = "local" | "cloudflare";

export const BROWSER_PROVIDERS: BrowserProvider[] = ["local", "cloudflare"];

export function parseBrowserProvider(value: string): BrowserProvider {
  const normalized = value.trim().toLowerCase();
  if (normalized === "local" || normalized === "cloudflare") {
    return normalized;
  }
  throw new Error(
    `未知的浏览器来源 "${value}"，可选：${BROWSER_PROVIDERS.join(" / ")}`,
  );
}
