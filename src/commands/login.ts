import chalk from "chalk";
import ora from "ora";
import { loginWithQR } from "../lib/browser.js";
import { addProfile } from "../lib/store.js";
import type { BrowserProvider } from "../lib/browser/index.js";
import type { Profile } from "../lib/types.js";

export interface LoginCommandOptions {
  provider: BrowserProvider;
}

export async function loginCommand(
  name: string,
  options: LoginCommandOptions = { provider: "local" },
): Promise<void> {
  console.log(chalk.blue(`正在为 profile "${name}" 启动登录流程...\n`));

  const spinner = ora(
    options.provider === "cloudflare"
      ? "申请 Cloudflare 远程浏览器..."
      : "启动浏览器...",
  ).start();

  let cookies: string;
  try {
    spinner.text = "等待飞书登录页面加载...";
    cookies = await loginWithQR({
      provider: options.provider,
      onBrowserReady: (session) => {
        spinner.stop();
        console.log(chalk.gray(`浏览器：${session.describe}\n`));
      },
    });
  } catch (error) {
    spinner.fail("登录失败");
    const message = error instanceof Error ? error.message : String(error);
    console.error(chalk.red(`错误: ${message}`));
    process.exit(1);
  }

  const saveSpinner = ora("保存凭据...").start();
  try {
    const profile: Profile = {
      name,
      cookies,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    addProfile(profile);
    saveSpinner.succeed(chalk.green(`登录成功！Profile "${name}" 已保存`));
  } catch (error) {
    saveSpinner.fail("保存凭据失败");
    const message = error instanceof Error ? error.message : String(error);
    console.error(chalk.red(`错误: ${message}`));
    process.exit(1);
  }
}
