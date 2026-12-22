import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import { launchBrowser } from "./browser-workspace.mjs";
import { trackCapture } from "../server/capture/snapshot.mjs";

const origin = "https://capture.invalid";
const icon = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="12"><path fill="red" d="M0 0H14V12H0Z"/></svg>';
const gif = "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";

test("capture ignores worker responses without frames", () => {
  const context = new EventEmitter();
  trackCapture(context);
  assert.doesNotThrow(() => context.emit("response", {
    request: () => ({ frame() { throw Error("Service worker request has no frame"); } }),
  }));
});

async function scene(t, html, resources) {
  const browser = await launchBrowser(t);
  const context = await browser.newContext();
  const capture = trackCapture(context);
  const page = await context.newPage();
  const saved = new Map(), requests = [];
  const server = createServer((req, res) => {
    if (req.url === "/prd/user") {
      res.setHeader("Content-Type", "text/html");
      return res.end('<base href="/prd/"><iframe sandbox="allow-scripts allow-forms"></iframe>');
    }
    const asset = saved.get(base + req.url);
    if (!asset) { res.writeHead(404); return res.end(); }
    requests.push(base + req.url);
    res.writeHead(200, { "Content-Type": asset.contentType, "Access-Control-Allow-Origin": "*" });
    res.end(asset.body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const store = async (bytes, mime) => {
    const url = base + "/prd/api/web-captures/" + (saved.size + 1);
    saved.set(url, { body: bytes, contentType: mime });
    return url;
  };
  await page.route("**/*", async route => {
    const url = route.request().url();
    requests.push(url);
    if (url === origin + "/") return route.fulfill({ contentType: "text/html", body: html });
    const asset = resources[url.slice(origin.length)];
    if (asset) return route.fulfill(asset);
    return route.abort();
  });
  await page.goto(origin);
  await page.evaluate(() => document.fonts.ready);
  return { page, capture, saved, store, requests, base };
}

test("capture keeps local images, backgrounds, SVGs and fonts after the source page closes", async t => {
  const font = await readFile(new URL("../node_modules/@excalidraw/excalidraw/dist/prod/fonts/Assistant/Assistant-Regular.woff2", import.meta.url));
  const { page, capture, saved, store, requests, base } = await scene(t, `<!doctype html>
  <style>
    @font-face{font-family:Dashboard;src:url('/dashboard.woff2') format('woff2')}
    html{background:#abcdef}
    body{font-family:Dashboard,sans-serif;margin:0}
    #note{display:flex;width:50%;background-image:url('/bg.svg')}
    #note:before{content:'Ready';color:purple}
    svg{width:20px;height:20px;fill:#f0a}
  </style>
  <img id="logo" src="/pic.svg?token=private">
  <img src="/pic.svg?token=private">
  <img id="inline" src="${gif}">
  <img src="data:image/svg+xml,${encodeURIComponent(icon)}">
  <div id="note">Orders</div>
  <div hidden><svg><symbol id="box"><rect width="12" height="8"/></symbol></svg></div>
  <svg><use id="local" href="#box"/></svg>
  <svg><use id="external" href="/sprite.svg#box"/></svg>
  <table><tr><td>Amount</td><td>23</td></tr></table>
  <canvas width="24" height="18"></canvas>`, {
    "/dashboard.woff2": { contentType: "font/woff2", body: font },
    "/pic.svg?token=private": { contentType: "image/svg+xml", body: icon },
    "/bg.svg": { contentType: "image/svg+xml", body: icon.replace("red", "blue") },
    "/sprite.svg": { contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="box" viewBox="0 0 12 8"><rect width="12" height="8"/></symbol></svg>' },
  });
  const n = requests.length;
  const { html, missing } = await capture(page, store);
  assert.equal(requests.length, n);
  assert.equal(missing, 0);
  assert.doesNotMatch(html, /capture\.invalid|private|base64|<base\b/);
  assert.equal(saved.size, 7);
  assert.equal([...saved.values()].filter(v => v.contentType === "image/svg+xml").length, 4);
  assert.match(html, /font-face/);
  const preview = await page.context().newPage();
  await page.close();
  await preview.goto(base + "/prd/user");
  await preview.locator("iframe").evaluate((el, html) => el.srcdoc = html, html);
  const frame = preview.frameLocator("iframe");
  await frame.locator("table").waitFor();
  const view = await frame.locator("body").evaluate(async body => {
    await body.ownerDocument.fonts.ready;
    await Promise.all([...body.querySelectorAll("img")].map(image => image.decode()));
    return {
      backgroundColor: getComputedStyle(body.ownerDocument.documentElement).backgroundColor,
      margin: getComputedStyle(body).margin,
      size: [...body.querySelectorAll("img")].map(image => image.naturalWidth),
      local: body.querySelector("#local").getBBox().width,
      fill: getComputedStyle(body.querySelector("#local")).fill,
      background: getComputedStyle(body.querySelector("#note")).backgroundImage,
      before: getComputedStyle(body.querySelector("#note"), "::before").content,
      font: [...body.ownerDocument.fonts].map(f => f.status),
    };
  });
  assert.equal(view.backgroundColor, "rgb(171, 205, 239)");
  assert.equal(view.margin, "0px");
  assert.deepEqual(view.size, [14, 14, 1, 14, 24]);
  assert.equal(view.local, 12);
  assert.equal(view.fill, "rgb(255, 0, 170)");
  assert.match(view.background, /prd\/api\/web-captures/);
  assert.equal(view.before, '"Ready"');
  assert.deepEqual(view.font, ["loaded"]);
  assert.ok(requests.slice(n).every(url => saved.has(url)));
});

test("capture removes active content and credentials and ignores missing resources without re-fetching", async t => {
  const { page, capture, saved, store, requests } = await scene(t, `<!doctype html>
    <base href="https://capture.invalid/">
    <script>window.active = "confidential"; document.createElement = () => {throw Error("untrusted")};</script>
    <a href="https://example.invalid/secret" onclick="alert('secret')">Details</a>
    <form action="/secret"><input value="secret"><input type="password" value="secret"><input type="hidden" value="secret">
    <textarea>secret</textarea><button formaction="/secret">Save</button></form>
    <style>.hide {display:none}p {background-image:url('https://example.invalid/secret')}</style>
    <p>Safe</p><span class="hide">secret</span>
    <img src="/missing.svg" onerror="void 0" data-token="secret">
    <img src="/logo.svg">
    <svg><script>void 0</script><circle r="10" onload="void 0"/></svg>`,
    { "/logo.svg": { body: icon, contentType: "image/svg+xml" } });
  const n = requests.length;
  const { html, missing } = await capture(page, store);
  assert.equal(requests.length, n);
  assert.equal(missing, 2);
  assert.equal(saved.size, 1);
  assert.match(html, /Details/);
  assert.match(html, /Save/);
  assert.doesNotMatch(html, /<script|onerror|onload|onclick|formaction|<form|secret|confidential|capture\.invalid|example\.invalid|<base\b/);
  const skipped = await capture(page, async () => { throw Object.assign(Error("unsupported"), { status: 415 }); });
  assert.equal(skipped.missing, 3);
  await assert.rejects(capture(page, async () => { throw Object.assign(Error("quota"), { status: 413 }); }), { status: 413 });
  await page.evaluate(() => {
    document.body.innerHTML = "<div>".repeat(165) + "Deep tree" + "</div>".repeat(165);
  });
  await assert.rejects(capture(page, store), { status: 413, message: "网页过大，无法保存" });
});

test("an open modal keeps its position and backdrop without the original script", async t => {
  const { page, capture, store } = await scene(t, `<!doctype html>
    <style>body {font:14px/20px sans-serif} dialog {width:300px;padding:12px;border:none} dialog::backdrop {background:#09204755}</style>
    <main>Dashboard</main><dialog><h3>Change quota</h3><button>Confirm</button></dialog>
    <script>document.querySelector("dialog").showModal()</script>`, {});
  const original = await page.locator("dialog").boundingBox();
  const {html} = await capture(page, store);
  await page.setContent(html);
  const dialog = page.locator("dialog[open]");
  assert.deepEqual(await dialog.boundingBox(), original);
  await page.setViewportSize({width: 420, height: 720});
  const mobile = await dialog.boundingBox();
  assert.equal(mobile.x + mobile.width / 2, 210);
  assert.equal(await dialog.evaluate(el => getComputedStyle(el.previousElementSibling).backgroundColor),
    "rgba(9, 32, 71, 0.333)");
  assert.equal(await page.locator("script").count(), 0);
});
