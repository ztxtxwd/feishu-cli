import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";
import type { BrowserSession } from "./types.js";

const CHROME_PATHS = [
  // macOS
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  // Linux
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  // Windows
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];

export function findChrome(): string {
  for (const p of CHROME_PATHS) {
    if (existsSync(p)) return p;
  }
  // Try `which` as fallback on Unix
  try {
    const result = execSync(
      "which google-chrome || which chromium || which chromium-browser",
      { encoding: "utf-8", timeout: 3_000 },
    ).trim();
    if (result) return result;
  } catch {}
  throw new Error("未找到 Chrome/Chromium 浏览器，请先安装 Google Chrome");
}

/** Launch a Chrome process on this machine (the historical behaviour). */
export async function openLocalSession(): Promise<BrowserSession> {
  const executablePath = findChrome();
  const browser = await puppeteer.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  return {
    browser,
    describe: `本机 Chrome (${executablePath})`,
    close: () => browser.close(),
  };
}
