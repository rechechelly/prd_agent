import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withCaptureMedia } from "../shared/html-preview.mjs";

// Both the capture and the replay run in disposable profiles with intercepted
// requests. No external site, signed-in profile or production data is used.
test("capture restores preview quality, releases the browser and saves offline interactions", { timeout: 45000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "papersail-capture-"));
  process.env.XUYE_DATA = root;
  delete process.env.XUYE_REQUIRE_EXISTING_DATA;
  if (process.env.CHROME_PATH) process.env.XUYE_CHROME = process.env.CHROME_PATH;
  const { launchChromium } = await import("../server/chromium.mjs");
  const { db } = await import("../server/storage.mjs");
  const { createCaptureService } = await import("../server/capture/service.mjs");
  const { captureDirectory, captureResource, capturePath } = await import("../server/capture/assets.mjs");
  const origin = "https://papersail.example.org/prd";
  const url = "https://source.example.org/app";
  const html = `<!doctype html><html><body>
    <button id="open">Open details</button><dialog>Order details</dialog>
    <script src="/app.js"></script>
  </body></html>`;
  const script = 'document.querySelector("button").onclick = () => document.querySelector("dialog").showModal()';
  let browser, replay;
  const service = createCaptureService(origin, async viewport => {
    browser = await launchChromium();
    const context = await browser.newContext({ viewport });
    await context.route("**/*", route => {
      const address = route.request().url();
      if (address === url) return route.fulfill({ contentType: "text/html", body: html });
      if (address === url + ".js") return route.fulfill({ contentType: "application/javascript", body: script });
      return route.abort();
    });
    return { context, close: () => browser.close() };
  });
  t.after(async () => {
    await service.close("owner");
    await replay?.close();
    await browser?.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const run = (action, input) => service.action("owner", action, input);
  const { id } = await run("start", { url, width: 720, height: 480 });
  const page = browser.contexts()[0].pages()[0];
  await page.waitForLoadState();
  const qualities = [];
  const screenshot = page.screenshot.bind(page);
  page.screenshot = options => {
    qualities.push(options.quality);
    return screenshot(options);
  };
  await assert.rejects(service.action("other", "frame", { id }), { status: 410 });
  const moved = await run("frame", { id, moving: true });
  const [a, b] = await Promise.all([run("frame", { id }), run("frame", { id })]);
  assert.deepEqual(qualities, [65, 80]);
  assert.equal(a.fingerprint, b.fingerprint);
  assert.notEqual(a.fingerprint, moved.fingerprint);
  assert.equal((await run("frame", { id, previous: a.fingerprint })).image, null);
  assert.ok(!(await readdir(root)).includes("web-captures"));
  await run("close", { id });
  assert.equal(browser.isConnected(), false);
  await assert.rejects(run("frame", { id }), { status: 410 });

  // Save a fresh page without first opening the dialog.
  const second = await run("start", { url });
  await browser.contexts()[0].pages()[0].waitForLoadState();
  const saved = await run("save", { id: second.id });
  assert.equal(browser.isConnected(), false);
  assert.equal(saved.interactive, true);
  assert.equal((await readdir(captureDirectory)).length, 1);
  replay = await launchChromium();
  const view = await replay.newPage({ offline: true });
  const mediaRoot = origin + "/api/resources/";
  const imageURL = mediaRoot + "a".repeat(64);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
  await view.route("**/*", async route => {
    const path = route.request().url();
    if (path === imageURL) return route.fulfill({body:png,contentType:"image/png"});
    if (!path.startsWith(origin + capturePath)) return route.abort();
    const resource = await captureResource(path.slice((origin + capturePath).length));
    return route.fulfill({ body: resource.body, headers: resource.headers });
  });
  await view.setContent(saved.html);
  assert.equal(await view.locator("dialog").isVisible(), false);
  await view.locator("#open").click({ timeout: 3000 });
  assert.equal(await view.locator("dialog").isVisible(), true);
  assert.equal(await view.evaluate(async address => {
    const image = new Image();
    image.src = address;
    await image.decode();
    return image.naturalWidth;
  }, imageURL),1);
  const old = saved.html.replace(" " + mediaRoot + "; media-src " + mediaRoot, "") + '<img src="' + imageURL + '">';
  const upgraded = withCaptureMedia(old,mediaRoot);
  assert.notEqual(old,upgraded);
  assert.equal(withCaptureMedia(upgraded,mediaRoot),upgraded);
  assert.equal(withCaptureMedia(old,"https://unrelated.test/api/resources/"),old);
  await view.setContent(upgraded);
  assert.equal(await view.locator("img").first().evaluate(async image => {
    await image.decode();
    return image.naturalWidth;
  }),1);
});
