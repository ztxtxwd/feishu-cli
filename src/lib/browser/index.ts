import { openCloudflareSession } from "./cloudflare.js";
import { openLocalSession } from "./local.js";
import type { BrowserProvider, BrowserSession } from "./types.js";

export async function openSession(provider: BrowserProvider): Promise<BrowserSession> {
  switch (provider) {
    case "cloudflare":
      return openCloudflareSession();
    case "local":
    default:
      return openLocalSession();
  }
}

export { BROWSER_PROVIDERS, parseBrowserProvider } from "./types.js";
export type { BrowserProvider, BrowserSession } from "./types.js";
