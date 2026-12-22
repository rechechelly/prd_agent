import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const root = new URL("../", import.meta.url);
const { chromium } = createRequire(new URL("server/package.json", root))("playwright-core");

export async function launchBrowser(t) {
  const executablePath = process.env.XUYE_CHROME || [chromium.executablePath(),
    "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(existsSync);
  const browser = await chromium.launch(executablePath ? {executablePath} : {channel: "chrome"});
  t.after(() => browser.close());
  return browser;
}

// Seed complete fixtures before navigation. A second write after opening
// the editor can race its first autosave and fail the revision check.
export async function savedWorkspace(t, browser, file, {onDirectory, ...settings} = {}) {
  const data = await mkdtemp(path.join(tmpdir(), "xuye-workspace-"));
  onDirectory?.(data);
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const server = spawn(process.execPath, ["server/index.mjs"], {cwd: root, stdio: ["ignore", "pipe", "inherit"],
    env: {PATH: process.env.PATH, HOST: "127.0.0.1", PORT: String(port), XUYE_ORIGIN: origin,
      XUYE_DATA: data, XUYE_USERNAME: "qa", XUYE_PASSWORD: "fixture-local"}});
  t.after(async () => {
    if (server.exitCode == null && server.signalCode == null) {
      const ended = once(server, "exit");
      server.kill();
      await ended;
    }
    await rm(data, {recursive: true, force: true});
  });
  await Promise.race([once(server.stdout, "data"),
    once(server, "exit").then(([code]) => { throw Error("Workspace exited with code " + code); })]);
  const page = await browser.newPage({locale: "zh-CN", baseURL: origin, viewport: {width: 1500, height: 950}});
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const docs = Array.isArray(file) ? file : file ? [file] : [];
  for (const [endpoint, body] of [["login", {username: "qa", password: "fixture-local"}],
    ["workspace", {revision: 0, data: {docs, folders: [], chats: [], ...settings}}]]) {
    const response = await page.request.post("/api/" + endpoint, {data: body});
    assert.ok(response.ok(), await response.text());
  }
  await page.goto(docs.length ? "/qa/" + docs[0].id : "/");
  return page;
}
