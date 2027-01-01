import { existsSync } from "node:fs";
import { fault } from "./storage.mjs";

export async function launchChromium(options = {}) {
  const { chromium } = await import("playwright-core");
  const executablePath = process.env.XUYE_CHROME || [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium", "/usr/bin/google-chrome", "/usr/bin/chromium-browser",
    chromium.executablePath(),
  ].find(existsSync);
  if (!executablePath) fault("未找到 Chromium，请在服务器配置 XUYE_CHROME", 503);
  return chromium.launch({
    executablePath, chromiumSandbox: true,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "zh_CN.UTF-8" },
    ...options,
  });
}
