import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Credential discovery for Cloudflare Browser Run (remote Chromium over CDP).
 *
 * Order:
 *   1. CLOUDFLARE_API_TOKEN / CF_API_TOKEN  (API token with "Browser Rendering - Edit")
 *   2. the `cf` CLI's own OAuth token      (whatever `cf auth login` is using right now)
 *   3. the OAuth token stored by `cf` / `wrangler`, refreshed when expired
 *
 * Account id comes from CLOUDFLARE_ACCOUNT_ID / CF_ACCOUNT_ID, else from /accounts.
 */

export const CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4";

const TOKEN_ENDPOINT = "https://dash.cloudflare.com/oauth2/token";
/** Public OAuth client id used by wrangler; refresh tokens in the wrangler store belong to it. */
const WRANGLER_CLIENT_ID = "54d11594-84e4-41aa-b438-e81b8fa78ee7";

export interface CloudflareAuth {
  accountId: string;
  token: string;
  /** Where the token came from, for logging. */
  source: string;
}

interface OAuthStore {
  path: string;
  format: "json" | "toml";
  token?: string;
  refreshToken?: string;
  expiresAt?: number;
}

function configHome(): string {
  return process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
}

function oauthStoreCandidates(): OAuthStore[] {
  const home = homedir();
  const xdg = configHome();
  return [
    { path: join(xdg, "cloudflare", "config", "default.json"), format: "json" },
    { path: join(xdg, ".wrangler", "config", "default.toml"), format: "toml" },
    { path: join(home, ".wrangler", "config", "default.toml"), format: "toml" },
    { path: join(xdg, "cloudflare", "config", "default.toml"), format: "toml" },
  ];
}

function readTomlField(text: string, key: string): string | undefined {
  const match = text.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m"));
  return match?.[1];
}

function writeTomlField(text: string, key: string, value: string): string {
  const pattern = new RegExp(`^(\\s*${key}\\s*=\\s*)"[^"]*"`, "m");
  if (pattern.test(text)) return text.replace(pattern, `$1"${value}"`);
  return `${text.trimEnd()}\n${key} = "${value}"\n`;
}

function loadStore(candidate: OAuthStore): OAuthStore | null {
  if (!existsSync(candidate.path)) return null;
  let text: string;
  try {
    text = readFileSync(candidate.path, "utf-8");
  } catch {
    return null;
  }

  if (candidate.format === "json") {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const expires = parsed.expiration_time ?? parsed.expiry;
      return {
        ...candidate,
        token: typeof parsed.oauth_token === "string" ? parsed.oauth_token : undefined,
        refreshToken:
          typeof parsed.refresh_token === "string" ? parsed.refresh_token : undefined,
        expiresAt: expires ? Date.parse(String(expires)) : undefined,
      };
    } catch {
      return null;
    }
  }

  const expires = readTomlField(text, "expiration_time");
  return {
    ...candidate,
    token: readTomlField(text, "oauth_token"),
    refreshToken: readTomlField(text, "refresh_token"),
    expiresAt: expires ? Date.parse(expires) : undefined,
  };
}

function saveStore(store: OAuthStore, token: string, refreshToken: string): void {
  const text = readFileSync(store.path, "utf-8");
  const expires = new Date(Date.now() + 3_600_000).toISOString();

  if (store.format === "json") {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    parsed.oauth_token = token;
    parsed.refresh_token = refreshToken;
    parsed.expiration_time = expires;
    writeFileSync(store.path, JSON.stringify(parsed, null, "\t"));
    return;
  }

  let next = text;
  next = writeTomlField(next, "oauth_token", token);
  next = writeTomlField(next, "expiration_time", expires);
  next = writeTomlField(next, "refresh_token", refreshToken);
  writeFileSync(store.path, next);
}

async function refreshStore(store: OAuthStore): Promise<string | null> {
  if (!store.refreshToken) return null;

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: store.refreshToken,
    client_id: WRANGLER_CLIENT_ID,
  });
  const response = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!response.ok) return null;

  const json = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
  };
  if (!json.access_token) return null;

  // OAuth refresh tokens rotate: write the new pair back so `cf` / `wrangler`
  // keep working with the same grant.
  try {
    saveStore(store, json.access_token, json.refresh_token ?? store.refreshToken);
  } catch {
    // read-only store: the token is still usable for this run
  }
  return json.access_token;
}

/**
 * Ask the installed `cf` CLI for the token it would use. `cf` refreshes its own
 * OAuth token in memory, so this is the only way to reuse a `cf auth login`
 * without duplicating its credential handling.
 */
async function tokenFromCfCli(): Promise<string | null> {
  let binPath: string;
  try {
    const lookup = process.platform === "win32" ? "where" : "which";
    binPath = execFileSync(lookup, ["cf"], { encoding: "utf-8", timeout: 3_000 })
      .trim()
      .split("\n")[0];
  } catch {
    return null;
  }
  if (!binPath) return null;

  let packageDir: string;
  try {
    packageDir = resolve(realpathSync(binPath), "..", "..");
  } catch {
    return null;
  }

  const manifestPath = join(packageDir, "package.json");
  if (!existsSync(manifestPath)) return null;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as { name?: string };
    if (manifest.name !== "cf") return null;
  } catch {
    return null;
  }

  const distDir = join(packageDir, "dist");
  if (!existsSync(distDir)) return null;

  const candidates = readdirSync(distDir).filter(
    (file) => file.startsWith("auth-token-") && file.endsWith(".mjs"),
  );
  for (const file of candidates) {
    try {
      const mod = (await import(pathToFileURL(join(distDir, file)).href)) as Record<
        string,
        unknown
      >;
      for (const value of Object.values(mod)) {
        if (typeof value !== "function") continue;
        try {
          const token = await (value as () => Promise<unknown>)();
          if (typeof token === "string" && token.length > 40) return token;
        } catch {}
      }
    } catch {}
  }
  return null;
}

async function fetchAccountId(token: string): Promise<string> {
  const configured =
    process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || process.env.CF_ACCOUNT_ID?.trim();
  if (configured) return configured;

  const response = await fetch(`${CLOUDFLARE_API_BASE}/accounts`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await response.json().catch(() => null)) as
    | { success: boolean; result?: Array<{ id: string; name?: string }>; errors?: unknown }
    | null;

  if (!response.ok || !json?.success || !json.result?.length) {
    throw new Error(
      `无法用该凭据列出 Cloudflare 账号 (HTTP ${response.status})，请设置 CLOUDFLARE_ACCOUNT_ID`,
    );
  }
  if (json.result.length > 1) {
    const list = json.result.map((a) => `  - ${a.id}  ${a.name ?? ""}`).join("\n");
    throw new Error(
      `该凭据可见多个账号，请用 CLOUDFLARE_ACCOUNT_ID 指定其一：\n${list}`,
    );
  }
  return json.result[0].id;
}

export async function resolveCloudflareAuth(): Promise<CloudflareAuth> {
  const envToken =
    process.env.CLOUDFLARE_API_TOKEN?.trim() || process.env.CF_API_TOKEN?.trim();
  if (envToken) {
    return {
      accountId: await fetchAccountId(envToken),
      token: envToken,
      source: "env CLOUDFLARE_API_TOKEN",
    };
  }

  const cfToken = await tokenFromCfCli();
  if (cfToken) {
    return {
      accountId: await fetchAccountId(cfToken),
      token: cfToken,
      source: "cf CLI 登录态",
    };
  }

  for (const candidate of oauthStoreCandidates()) {
    const store = loadStore(candidate);
    if (!store) continue;

    const stillValid =
      store.token && store.expiresAt !== undefined && store.expiresAt - Date.now() > 60_000;
    if (stillValid) {
      return {
        accountId: await fetchAccountId(store.token!),
        token: store.token!,
        source: `OAuth 凭据 ${store.path}`,
      };
    }

    const refreshed = await refreshStore(store);
    if (refreshed) {
      return {
        accountId: await fetchAccountId(refreshed),
        token: refreshed,
        source: `OAuth 凭据 ${store.path}（已刷新）`,
      };
    }
  }

  throw new Error(
    [
      "未找到可用的 Cloudflare 凭据。任选一种方式：",
      "  1) export CLOUDFLARE_API_TOKEN=...   # API 令牌，权限选 Browser Rendering - Edit",
      "     export CLOUDFLARE_ACCOUNT_ID=...",
      "  2) cf auth login                     # 复用 cf CLI 的登录态",
    ].join("\n"),
  );
}
