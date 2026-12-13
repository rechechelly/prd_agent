import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

async function share(t, browser, file) {
  const owner = await savedWorkspace(t, browser, file);
  const toggle = enabled => owner.request.post("/api/share", {data: {doc: file.id, enabled}});
  const response = await toggle(true);
  assert.ok(response.ok(), await response.text());
  const {url, token} = await response.json();
  const guest = await browser.newPage({locale: "zh-CN",
    viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
  });
  t.after(() => guest.close());
  guest.setDefaultTimeout(8000);
  await guest.goto(url);
  await guest.getByRole("heading", {name: file.title}).waitFor();
  assert.equal(await guest.locator(".prd-discussion").count(), 0);
  assert.equal(await owner.locator("#commentsToggle, #reviewPanel").count(), 0);
  const data = await owner.request.get("/api/public/" + token);
  assert.ok(data.ok());
  assert.equal("comments" in await data.json(), false);
  return {guest, toggle};
}

test("访客分享页", async t => {
  const browser = await launchBrowser(t);
  await t.test("高像素密度手机完整显示 HTML，切换源码保留页内位置，关闭分享立即失效", async sub => {
    const html = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<a href="#route">路线图</a><div style="height:1100px"></div><h2 id="route">目的地</h2>';
    const {guest, toggle} = await share(sub, browser, {
      id: randomUUID(), type: "交互 HTML", title: "行程攻略".repeat(8), html,
    });
    const frame = guest.frameLocator("#view");
    const content = frame.locator("body");
    await frame.getByText("路线图").tap();
    await guest.waitForFunction(() => document.querySelector("#view").contentDocument === null);
    await guest.locator("#sourceMode").tap();
    assert.equal(await guest.locator("#source").textContent(), html);
    await guest.locator("#renderMode").tap();
    assert.ok(await content.evaluate(() => location.hash === "#route" && scrollY > 0));
    for (const [width, height] of [[390,844], [844,390], [320,640]]) {
      await guest.setViewportSize({width, height});
      const header = await guest.locator("header").boundingBox();
      const viewport = await content.evaluate(() => [innerWidth, innerHeight]);
      assert.deepEqual(viewport, [width, Math.round(height - header.height)]);
      assert.equal(await guest.evaluate(() => document.documentElement.scrollWidth), width);
    }
    assert.ok((await toggle(false)).ok());
    await guest.getByRole("heading", {name: "分享链接不可用"}).waitFor();
    assert.equal(await guest.locator("#view").isVisible(), false);
  });
  for (const [type, extra, selector] of [
    ["文档", {html: "<p>只读文档</p>"}, "#view"],
    ["画布", {scene: []}, ".excalidraw"],
    ["表格", {workbook: {sheets: [{id: "s", name: "明细", cells: {}}]}}, "#publicSheet"],
  ]) {
    await t.test(type + "分享占满可用宽度", async sub => {
      const {guest} = await share(sub, browser, {id: randomUUID(), title: "测试" + type, type, ...extra});
      const box = await guest.locator(selector).first().boundingBox();
      assert.equal(box.width, 390);
      assert.ok(box.height > 750);
      if (type === "文档") await guest.frameLocator("#view").getByText("只读文档").waitFor();
    });
  }
});
