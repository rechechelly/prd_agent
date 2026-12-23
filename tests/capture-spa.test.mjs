import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { capturePreview } from "../src/review/capture-preview.js";
import { launchBrowser } from "./browser-workspace.mjs";

const data = await mkdtemp(path.join(tmpdir(), "capture-spa-"));
process.env.XUYE_DATA = data;
const { db } = await import("../server/storage.mjs");
const { openCaptureBrowser } = await import("../server/capture/browser.mjs");
const { createCaptureService } = await import("../server/capture/service.mjs");
after(async () => {
  db.close();
  await rm(data, { recursive: true, force: true });
});

const report = "/reports?month=2026-08&count=3";
const api = "/api/monthly?month=2026-08&count=3";
const rows = [["Aug", 80, 30], ["Sep", 90, 110], ["Oct", 100, 60]];
// The two routes share their heading. Matching text alone cannot tell whether
// the chart was restored or the app booted back into its original route.
const chart = `async function showReport() {
  const rows = await (await fetch("${api}")).json();
  document.querySelector("main").innerHTML =
    '<div _echarts_instance_="chart"><canvas width="300" height="120"></canvas><output hidden></output></div>';
  const canvas = document.querySelector("canvas"), card = document.querySelector("output");
  rows.forEach(([, income], i) => canvas.getContext("2d").fillRect(i * 100, 120 - income, 90, income));
  canvas.onmousemove = event => {
    const [month, income, cost] = rows[Math.floor(event.offsetX * rows.length / canvas.clientWidth)];
    card.textContent = month + " Income " + income + " Cost " + cost + " Profit " + (income - cost);
    card.hidden = false;
  };
  canvas.onmouseleave = () => card.hidden = true;
}`;

test("saving after SPA navigation restores chart hover without reopening the dashboard or querying live data", async t => {
  const requests = [];
  const fixture = http.createServer((req, res) => {
    if (req.url === "/favicon.ico") return res.writeHead(204).end();
    requests.push([req.method, req.url]);
    const heading = "<!doctype html><h1>Monthly revenue report</h1>";
    if (req.url === "/admin") {
      res.setHeader("Set-Cookie", "sid=fixture-only; HttpOnly; Path=/");
      res.setHeader("Content-Type", "text/html");
      return res.end(heading + `<main><button>Open</button></main><script>${chart}
        document.querySelector("button").onclick = () => {
          history.pushState({}, "", "${report}");
          showReport();
        };
      </script>`);
    }
    if (req.headers.cookie !== "sid=fixture-only") return res.writeHead(401).end();
    if (req.url === api) return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(rows));
    if (req.url === report)
      return res.writeHead(200, { "Content-Type": "text/html" }).end(heading + `<main></main><script>${chart} showReport()</script>`);
    res.writeHead(404).end();
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(() => { fixture.close(); fixture.closeAllConnections(); });
  // Exercise the browser's real capture proxy with a local HTTP server.
  const fakeIP = "93.184.216.34", connect = net.connect;
  t.mock.method(dns, "lookup", async host => ({ address: host === "reports.example" ? fakeIP : "127.0.0.1", family: 4 }));
  t.mock.method(net, "connect", (port, address, ready) => {
    if (address !== fakeIP || port !== 80) throw Error("Unexpected connection");
    return connect(fixture.address().port, "127.0.0.1", ready);
  });

  let remote;
  const service = createCaptureService("https://workspace.example/prd", async size => {
    const instance = await openCaptureBrowser(size);
    instance.context.once("page", page => { remote = page; });
    return instance;
  });
  t.after(() => service.close("owner"));
  const { id } = await service.action("owner", "start", { url: "http://reports.example/admin" });
  await remote.getByRole("button", { name: "Open" }).click();
  await remote.locator("canvas").waitFor();
  assert.equal(await remote.locator("output").textContent(), "");
  const { html, interactive } = await service.action("owner", "save", { id });
  assert.ok(remote.isClosed());
  assert.equal(interactive, true);
  assert.doesNotMatch(html, /fixture-only/);
  assert.deepEqual(requests, [["GET", "/admin"], ["GET", api], ["GET", report]]);

  const browser = await launchBrowser(t);
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(5000);
  const outside = [];
  const workspace = "https://workspace.example/prd/";
  await page.route("**/*", route => {
    if (route.request().url() === workspace) return route.fulfill({
      contentType: "text/html", body: '<iframe width="640" height="380" sandbox="allow-scripts allow-forms" srcdoc="<!doctype html>"></iframe>',
    });
    outside.push(route.request().url());
    return route.abort();
  });
  await page.goto(workspace);
  await page.locator("iframe").evaluate((el, content) => el.srcdoc = content, capturePreview(html));
  const frame = page.frameLocator("iframe").frameLocator("iframe[data-capture]");
  const canvas = frame.locator("canvas"), card = frame.locator("output");
  await canvas.waitFor();
  assert.equal(await card.isVisible(), false);
  for (const [i, [month, income, cost]] of rows.entries()) {
    await canvas.hover({ position: { x: 50 + i * 100, y: 60 } });
    await card.waitFor();
    assert.equal(await card.textContent(), `${month} Income ${income} Cost ${cost} Profit ${income - cost}`);
  }
  await frame.getByRole("heading").hover();
  await card.waitFor({ state: "hidden" });
  assert.deepEqual(outside, []);
});
