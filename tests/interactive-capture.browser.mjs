import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

const site = "https://console.example";
const catalog = "/catalog?scope=page";
const chunk = "/admin/_next/static/chunks/summary.js";
const report = "Monthly report: /admin/tasks";
const fixtures = {
  "/admin/tasks": {
    contentType: "text/html",
    headers: { "Set-Cookie": "sid=capture-only-cookie; Secure; HttpOnly" },
    body: `<!doctype html><meta charset="utf-8">
      <link rel="stylesheet" href="/css/catalog.css"><script defer src="/app.js"></script>
      <header><img alt="Logo" src="/mark.svg">Tasks</header>
      <button role="tab" data-target="tasks">Tasks</button>
      <button role="tab" data-target="report">Report</button>
      <section id="tasks">
        <select aria-label="Status"><option>All</option><option>Running</option><option>Paused</option></select>
        <ul></ul><button id="settings">Settings</button>
      </section>
      <section id="report" hidden></section>`,
  },
  "/mark.svg": {
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="12"><rect width="17" height="12" fill="red"/></svg>',
  },
  "/css/catalog.css": { contentType: "text/css", body: "header { color: #123456; background-image: url(../mark.svg) }" },
  [catalog]: {
    json: { tasks: ["A Running", "B Paused"], access_token: "capture-only-token" },
  },
  [chunk]: {
    contentType: "application/javascript",
    body: `
      const panel = document.querySelector("#report");
      panel.dataset.chunk = document.currentScript.getAttribute("src");
      panel.textContent = "Monthly report: " + new URL(window.location.href).pathname;`,
  },
  "/app.js": {
    contentType: "application/javascript",
    body: `
      const statusFilter = document.querySelector("select");
      const list = document.querySelector("ul");
      const summary = document.createElement("script");
      summary.src = "${chunk}";
      document.head.append(summary);
      fetch("${catalog}").then(response => response.json()).then(data => {
        const render = () => {
          list.replaceChildren();
          for (const task of data.tasks) {
            if (statusFilter.value !== "All" && !task.endsWith(statusFilter.value)) continue;
            const row = document.createElement("li");
            row.textContent = task;
            list.append(row);
          }
        };
        statusFilter.onchange = render;
        render();
      });
      document.querySelector("#settings").onclick = () => {
        const dialog = document.createElement("dialog");
        dialog.innerHTML = "<p>Task settings</p><button>Cancel</button>";
        dialog.querySelector("button").onclick = () => dialog.close();
        dialog.onclose = () => dialog.remove();
        document.body.append(dialog);
        dialog.showModal();
      };
      for (const tab of document.querySelectorAll('[role=tab]')) {
        tab.onclick = () => {
          for (const panel of document.querySelectorAll("section"))
            panel.hidden = panel.id !== tab.dataset.target;
        };
      }`,
  },
};

async function verifySavedFile(page, selector, origin) {
  assert.doesNotMatch(await page.getAttribute(selector, "sandbox"), /allow-same-origin/);
  const frame = page.frameLocator(selector).frameLocator("iframe[data-capture]");
  await frame.getByText("B Paused").waitFor();
  const browserState = await frame.locator("body").evaluate(() =>
    [window.origin, document.cookie, localStorage.getItem("access_token")]);
  assert.deepEqual(browserState, ["null", "", null]);
  const icon = frame.getByAltText("Logo");
  await icon.evaluate(el => el.decode());
  assert.equal(await icon.evaluate(el => el.naturalWidth), 17);
  const url = await icon.getAttribute("src");
  assert.ok(url.startsWith(origin + "/api/web-captures/"));
  const styles = await frame.locator("header").evaluate(el => {
    const style = getComputedStyle(el);
    return [style.color, style.backgroundImage];
  });
  assert.deepEqual(styles, ["rgb(18, 52, 86)", 'url("' + url + '")']);

  assert.equal(await frame.locator("dialog").count(), 0);
  await frame.getByRole("button", { name: "Settings" }).click();
  const modal = frame.getByRole("dialog");
  await modal.getByText("Task settings").waitFor();
  await modal.getByRole("button", { name: "Cancel" }).click();
  await modal.waitFor({ state: "hidden" });

  const status = frame.getByRole("combobox", { name: "Status" });
  await status.selectOption("Paused");
  const rows = frame.getByRole("listitem");
  assert.deepEqual(await rows.allTextContents(), ["B Paused"]);
  await frame.getByRole("tab", { name: "Report" }).click();
  await frame.getByText(report).waitFor();
  assert.equal(await frame.locator("#report").getAttribute("data-chunk"), chunk);
  const scripts = await frame.locator("script[src]").evaluateAll(tags => tags.map(tag => tag.src));
  assert.equal(scripts.length, 2);
  assert.ok(scripts.every(src => src.startsWith(origin + "/api/web-captures/")));
  assert.equal(await status.isVisible(), false);
  await frame.getByRole("tab", { name: "Tasks" }).click();
  assert.equal(await status.inputValue(), "Paused");
  await status.selectOption("All");
  assert.deepEqual(await rows.allTextContents(), ["A Running", "B Paused"]);

  const result = await frame.locator("body").evaluate(async (_, url) => {
    async function read(target, method) {
      try {
        const response = await fetch(target, { method });
        return response.ok ? await response.json() : null;
      } catch { return null; }
    }
    return [await read(url, "GET"), await read(url + "&q=missing", "GET"), await read(url, "POST")];
  }, catalog);
  assert.deepEqual(result, [{ tasks: ["A Running", "B Paused"] }, null, null]);
  // Fetch overrides do not cover direct iframe navigations. Verify the enclosing CSP.
  await Promise.all([
    page.waitForEvent("console", msg => msg.text().includes("frame-src") && msg.text().includes(site)),
    frame.locator("body").evaluate((_, href) => { location.href = href; }, site + "/outside"),
  ]);
}

test("one untouched capture preserves local controls in the reopened HTML file and its public preview", async t => {
  const browser = await launchBrowser(t);
  const doc = { id: randomUUID(), type: "交互 HTML", title: "任务原型", html: "<p>Initial</p>" };
  const page = await savedWorkspace(t, browser, doc, { onDirectory: dir => { process.env.XUYE_DATA = dir; } });
  const origin = new URL(page.url()).origin;
  const { createCaptureService } = await import("../server/capture/service.mjs");
  const { openCaptureBrowser } = await import("../server/capture/browser.mjs");
  const { db } = await import("../server/storage.mjs");
  t.after(() => db.close());

  const calls = [], requests = [], unexpected = [];
  let remote;
  const service = createCaptureService(origin, async size => {
    const instance = await openCaptureBrowser(size);
    instance.context.on("page", tab => { remote = tab; });
    await instance.context.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      const key = url.pathname + url.search;
      if (url.origin !== site || request.method() !== "GET" || !Object.hasOwn(fixtures, key)) return route.abort();
      requests.push(key);
      return route.fulfill(fixtures[key]);
    });
    return instance;
  });
  t.after(() => service.close("test"));
  // Only the capture endpoint is mocked. Saving, reopening, delivery of assets and sharing use PaperSail.
  await page.route("**/api/web-capture/*", async route => {
    const request = route.request(), action = request.url().split("/").pop();
    calls.push(action);
    const json = await service.action("test", action, request.postDataJSON());
    await route.fulfill({ json });
  });
  const blockExternal = target => target.route("**/*", route => {
    const request = route.request(), url = request.url();
    if (url.startsWith(origin + "/api/web-captures/") ||
        (url.startsWith(origin + "/") && request.frame() === target.mainFrame())) return route.fallback();
    unexpected.push(url);
    return route.abort();
  });
  await blockExternal(page);
  await page.fill("#captureUrl", site + "/admin/tasks");
  await page.press("#captureUrl", "Enter");
  await page.locator("#captureFrame").waitFor({ timeout: 12000 });
  await remote.getByText("B Paused").waitFor();
  await remote.getByText(report).waitFor({ state: "attached" });
  assert.equal(await remote.locator("dialog").count(), 0);
  await remote.evaluate(() => localStorage.setItem("access_token", "capture-only-storage"));
  const before = [...requests];
  await page.click("#captureSave");
  await page.locator("#captureFrame").waitFor({ state: "hidden", timeout: 12000 });
  assert.ok(remote.isClosed());
  assert.deepEqual(requests, before);
  assert.deepEqual(calls.filter(action => action !== "frame"), ["start", "save"]);
  const response = await page.request.get("/api/workspace/file", { params: { id: doc.id } });
  const { file } = await response.json();
  assert.match(file.html, /data-papersail-capture/);
  assert.doesNotMatch(file.html, /capture-only-(cookie|storage|token)/);

  await page.reload();
  await verifySavedFile(page, "#resultFrame", origin);
  const { url } = await (await page.request.post("/api/share", { data: { doc: doc.id, enabled: true } })).json();
  const guest = await browser.newPage();
  t.after(() => guest.close());
  guest.setDefaultTimeout(5000);
  await blockExternal(guest);
  await guest.goto(url);
  await verifySavedFile(guest, "#view", origin);
  assert.deepEqual(unexpected, []);
});
