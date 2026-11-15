#!/usr/bin/env node

import { Command } from "commander";
import { loginCommand } from "./commands/login.js";
import { logoutCommand } from "./commands/logout.js";
import { listCommand } from "./commands/list.js";
import { useCommand } from "./commands/use.js";
import { whoamiCommand } from "./commands/whoami.js";
import { cookieCommand } from "./commands/cookie.js";
import { BROWSER_PROVIDERS, parseBrowserProvider } from "./lib/browser/index.js";
import type { BrowserProvider } from "./lib/browser/index.js";

const program = new Command();

program
  .name("feishu")
  .description("飞书命令行工具 - 多账户凭据管理")
  .version("0.1.0");

program
  .command("login [name]")
  .description("通过扫码登录飞书，保存凭据到指定 profile")
  .option(
    "--browser <provider>",
    `浏览器来源：${BROWSER_PROVIDERS.join(" | ")}（也可用 FEISHU_BROWSER 环境变量）`,
    process.env.FEISHU_BROWSER ?? "local",
  )
  .action(async (name: string | undefined, options: { browser: string }) => {
    const profileName = name ?? "default";
    let provider: BrowserProvider;
    try {
      provider = parseBrowserProvider(options.browser);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
    await loginCommand(profileName, { provider });
  });

program
  .command("logout <name>")
  .description("删除指定 profile 的凭据")
  .action((name: string) => {
    logoutCommand(name);
  });

program
  .command("list")
  .alias("ls")
  .description("列出所有已保存的 profiles")
  .action(() => {
    listCommand();
  });

program
  .command("use <name>")
  .description("切换活跃 profile")
  .action((name: string) => {
    useCommand(name);
  });

program
  .command("whoami")
  .description("显示当前活跃 profile 的信息")
  .action(() => {
    whoamiCommand();
  });

program
  .command("cookie [name]")
  .description("输出指定 profile（默认活跃）的 cookie 字符串，适合管道和 $() 调用")
  .action((name?: string) => {
    cookieCommand(name);
  });

program.parse();
