import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { capturePreview } from "../src/review/capture-preview.js";
import { launchBrowser } from "./browser-workspace.mjs";

const data = await mkdtemp(path.join(tmpdir(), "capture-modules-"));
process.env.XUYE_DATA = data;
const { db } = await import("../server/storage.mjs");
const { createCaptureService } = await import("../server/capture/service.mjs");
const { openCaptureBrowser } = await import("../server/capture/browser.mjs");
const { captureResource, capturePath, captureDirectory } = await import("../server/capture/assets.mjs");
after(async () => {
  db.close();
  await rm(data, { recursive: true, force: true });
});

const origin = "https://workspace.example/prd";
const source = "https://reports.example/admin/summary";

async function save(t, routes, ready) {
  let remote;
  const service = createCaptureService(origin, async size => {
    const instance = await openCaptureBrowser(size);
    instance.context.on("page", tab => { remote = tab; });
    await instance.context.route("**/*", route => {
      const request = route.request(), url = new URL(request.url());
      const fixture = routes[request.method() + " " + url.pathname + url.search];
      return url.origin === new URL(source).origin && fixture ? route.fulfill(fixture) : route.abort();
    });
    return instance;
  });
  t.after(() => service.close("owner"));
  const { id } = await service.action("owner", "start", { url: source });
  await remote.getByText(ready, { exact: true }).waitFor();
  const result = await service.action("owner", "save", { id });
  assert.ok(remote.isClosed());
  return result;
}

test("saved HTML runs inline modules with relative imports, re-exports and dynamic imports", async t => {
  const js = body => ({ contentType: "application/javascript", body });
  const { html, interactive } = await save(t, {
    "GET /admin/summary": { contentType: "text/html", body: `<!doctype html><main></main>
      <script type="module">
        import { mount } from "./modules/app.js";
        mount(document.querySelector("main"));
      </script>` },
    "GET /admin/modules/app.js": js(`
      import { format } from "./index.js";
      const { total } = await import("../metrics.js?v=2");
      export function mount(root) {
        const button = document.createElement("button");
        button.textContent = "View total";
        button.onclick = () => root.textContent = format(total);
        root.append(button);
      }`),
    "GET /admin/modules/index.js": js("export { format } from '../currency.js';"),
    "GET /admin/currency.js": js("export const format = value => 'USD ' + value.toFixed(2);"),
    "GET /admin/metrics.js?v=2": js("export const total = 42;"),
  }, "View total");
  assert.equal(interactive, true);
  const browser = await launchBrowser(t);
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(5000);
  const requests = [];
  const prefix = origin + capturePath;
  await page.route("**/*", async route => {
    const url = route.request().url();
    if (url === origin + "/") return route.fulfill({
      // Commit the sandbox before loading modules so Playwright routes the first import.
      contentType: "text/html", body: '<iframe sandbox="allow-scripts allow-forms" srcdoc="<!doctype html>"></iframe>',
    });
    requests.push(url);
    if (!url.startsWith(prefix)) return route.abort();
    await route.fulfill(await captureResource(url.slice(prefix.length)));
  });
  await page.goto(origin + "/");
  await page.locator("iframe").evaluate((el, content) => { el.srcdoc = content; }, capturePreview(html));
  const frame = page.frameLocator("iframe").frameLocator("iframe[data-capture]");
  await frame.getByRole("button", { name: "View total" }).click();
  await frame.getByText("USD 42.00", { exact: true }).waitFor();
  assert.equal(requests.length, 4);
  assert.ok(requests.every(url => url.startsWith(prefix) && url.endsWith(".js")));
});

test("a missing startup response saves the visible report instead of the offline login screen", async t => {
  const batches = () => readdir(captureDirectory).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  const before = await batches();
  // No login or credential fields on this page. Only running the candidate offline reveals the failure.
  const { html, interactive } = await save(t, {
    "GET /admin/summary": { contentType: "text/html", body: '<main></main><script src="./load.js"></script>' },
    "GET /admin/load.js": { contentType: "application/javascript", body: `
      const main = document.querySelector("main");
      fetch("/summary", { method: "POST" }).then(res => res.json())
        .then(data => { main.textContent = data.message; })
        .catch(() => { main.textContent = "Please sign in"; });` },
    "POST /summary": { json: { message: "Quarterly usage report available" } },
  }, "Quarterly usage report available");
  assert.equal(interactive, false);
  assert.match(html, /Quarterly usage report available/);
  assert.doesNotMatch(html, /<script|Please sign in|data-papersail-capture/);
  assert.deepEqual(await batches(), before);
});

test("matching dashboard labels cannot hide missing chart surfaces during offline preflight", async t => {
  const { html, interactive } = await save(t, {
    "GET /admin/summary": { contentType: "text/html", body: `<h1>Monthly data</h1>
      <div _echarts_instance_="report"></div>
      <script>
        if (location.protocol === "https:") {
          const canvas = document.createElement("canvas");
          canvas.getContext("2d").fillRect(0, 0, 30, 60);
          document.querySelector("div").append(canvas);
        }
      </script>` },
  }, "Monthly data");
  assert.equal(interactive, false);
  assert.match(html, /<img[^>]*web-captures/);
  assert.doesNotMatch(html, /<script|data-papersail-capture/);
});
