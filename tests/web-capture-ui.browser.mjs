import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

const html = title => ({ id: randomUUID(), title, type: "交互 HTML", html: "<p>" + title + "</p>" });

async function setup(t) {
  const browser = await launchBrowser(t);
  const page = await savedWorkspace(t, browser, [html("初始原型"), html("另一个页面")]);
  const events = [], starts = [], closed = [];
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 600;
    canvas.height = 400;
    return canvas.toDataURL("image/jpeg");
  });
  let url;
  await page.route("**/api/web-capture/*", async route => {
    const action = route.request().url().split("/").pop(), body = route.request().postDataJSON();
    if (action === "start") {
      starts.push(body);
      url = body.url;
      return route.fulfill({json:{id:String(starts.length), url, width:600, height:400}});
    }
    if (action === "input") {
      events.push(...body.events);
      url = body.events.find(e => e.type === "navigate")?.url || url;
    }
    if (action === "frame") return route.fulfill({json:{
      image:body.previous === "same-screen" ? null : image, url, fingerprint:"same-screen",
    }});
    if (action === "save") return route.fulfill({json:{html:"<p>页面快照</p>", missing:1}});
    if (action === "close") closed.push(body.id);
    return route.fulfill({json:{ok:true}});
  });
  const enter = async () => {
    await page.fill("#captureUrl", "example.org/login");
    await page.press("#captureUrl", "Enter");
    await page.locator("#captureFrame").waitFor();
  };
  const preview = text => page.frameLocator("#resultFrame").getByText(text).waitFor();
  return {page, enter, events, starts, closed, preview};
}

test("HTML capture sends scaled clicks, text, keys and wheel events, then saves into the online file", async t => {
  const {page, enter, events, starts, preview} = await setup(t);
  await preview("初始原型");
  await page.click("#sourceMode");
  assert.equal(await page.isVisible("#captureUrl"), false);
  await page.click("#renderMode");
  await page.fill("#captureUrl", "javascript:alert(1)");
  await page.press("#captureUrl", "Enter");
  await page.getByText("请输入有效的 HTTP 或 HTTPS 网页地址").waitFor();
  assert.equal(starts.length, 0);
  await enter();
  assert.equal(starts[0].url, "https://example.org/login");
  assert.ok(starts[0].width > 300 && starts[0].height > 300);
  const prior = await page.getAttribute("#captureFrame", "src");
  await page.waitForResponse(r => r.url().endsWith("/web-capture/frame") &&
    r.request().postDataJSON().previous === "same-screen");
  assert.equal(await page.getAttribute("#captureFrame", "src"), prior);
  await page.setViewportSize({width:390, height:750});
  await page.click("#captureFrame");
  await page.keyboard.insertText("测试登录");
  await page.keyboard.press("Tab");
  await page.keyboard.type("abc");
  await page.keyboard.press("Enter");
  await page.mouse.wheel(0, 110);
  await page.click("#captureNav [data-action=back]");
  await page.fill("#captureUrl", "https://example.org/target");
  await page.press("#captureUrl", "Enter");
  await page.click("#captureSave");
  await preview("页面快照");
  const click = events.find(e => e.type === "click");
  assert.ok(Math.abs(click.x - 300) < 3 && Math.abs(click.y - 200) < 3);
  assert.equal(events.map(e => e.text).join(""), "测试登录abc");
  assert.deepEqual(events.filter(e => e.key).map(e => e.key), ["Tab", "Enter"]);
  assert.equal(events.find(e => e.type === "wheel").deltaY, 110);
  assert.ok(events.some(e => e.type === "back"));
  assert.equal(events.find(e => e.type === "navigate").url, "https://example.org/target");
  await page.getByText("已保存，部分资源未能捕获").waitFor();
  assert.equal(await page.inputValue("#captureUrl"), "");
  await page.reload();
  await preview("页面快照");
});

test("Slow frames and input progress independently, and saving drains input in order", {timeout: 20000}, async t => {
  const {page, enter, events, preview} = await setup(t);
  const secondFrame = Promise.withResolvers(), lastFrame = Promise.withResolvers();
  const typing = Promise.withResolvers(), key = Promise.withResolvers();
  const order = [];
  let frames = 0;
  await page.route("**/api/web-capture/*", route => {
    const request = route.request(), action = request.url().split("/").pop();
    if (action === "frame") {
      if (++frames === 2) return secondFrame.resolve(route);
      if (frames === 3) return lastFrame.resolve(route);
    }
    if (action === "input") {
      const batch = request.postDataJSON().events;
      for (const event of batch) if (event.type !== "move") order.push(event.type);
      if (batch.some(event => event.type === "text")) return typing.resolve(route);
      if (batch.some(event => event.type === "key")) key.resolve();
    }
    if (action === "save") order.push("save");
    return route.fallback();
  });
  await enter();
  const frame = await secondFrame.promise;
  await page.click("#captureFrame");
  await page.keyboard.insertText("新内容");
  const input = await typing.promise;
  assert.equal(frames, 2);
  assert.deepEqual(order, ["click", "text"]);

  // A key queued behind the held input must not block the next frame or overtake the text.
  await page.keyboard.press("Enter");
  await frame.fallback();
  const last = await lastFrame.promise;
  await page.click("#captureSave");
  assert.deepEqual(order, ["click", "text"]);
  await input.fallback();
  await key.promise;
  assert.equal(frames, 3);
  assert.deepEqual(order, ["click", "text", "key"]);
  await last.fallback();
  await preview("页面快照");
  assert.deepEqual(order, ["click", "text", "key", "save"]);
  assert.deepEqual(events.filter(e => e.key).map(e => e.key), ["Enter"]);
});

test("Web capture releases on exit and discards a late save after file navigation", async t => {
  const {page, enter, closed, preview} = await setup(t);
  await enter();
  const close = page.waitForResponse("**/api/web-capture/close");
  await page.click("#captureClose");
  await close;
  await preview("初始原型");
  assert.deepEqual(closed, ["1"]);
  await enter();
  const pending = Promise.withResolvers();
  await page.route("**/api/web-capture/save", route => pending.resolve(route));
  await page.click("#captureSave");
  const route = await pending.promise;
  await page.locator("#tree").getByText("另一个页面").click();
  await preview("另一个页面");
  await route.fulfill({json:{html:"<p>延迟结果</p>", missing:0}});
  await page.locator("#tree").getByText("初始原型").click();
  await preview("初始原型");
  assert.deepEqual(closed, ["1", "2"]);
});

test("Web capture rolls back failed workspace writes and fits the English mobile toolbar", async t => {
  const {page, enter, preview} = await setup(t);
  await Promise.all([page.waitForEvent("load"), page.click("#languageSwitch")]);
  await page.getByPlaceholder("Enter a URL to capture").waitFor();
  const fits = () => page.locator("#fileToolbar").evaluate(el => el.scrollWidth <= el.clientWidth + 1);
  await page.setViewportSize({width:320, height:700});
  assert.ok(await fits());
  await enter();
  assert.ok(await fits());
  await page.route("**/api/workspace", route => route.fulfill({status:413, json:{error:"Too large"}}), {times:1});
  await page.click("#captureSave");
  await page.locator("#toast").getByText("Too large").waitFor();
  await preview("初始原型");
  await page.click("#sourceMode");
  assert.match(await page.innerText("#htmlSourceEditor"), /初始原型/);
});

test("An unresolved HTML review blocks capture even from a new chat", async t => {
  const file = html("初始原型");
  const chat = { id:randomUUID(), sourceId:file.id, updatedAt:Date.now(),
    messages:[{q:"修改页面", answer:"请审阅", base:file.html, proposed:"<p>新的提案</p>"}] };
  const page = await savedWorkspace(t, await launchBrowser(t), file, {chats:[chat]});
  const preview = text => page.frameLocator("#resultFrame").getByText(text).waitFor();
  await preview("新的提案");
  assert.equal(await page.isVisible("#captureBar"), false);
  await page.click("#newChat");
  await preview("初始原型");
  assert.equal(await page.isVisible("#captureBar"), false);
  await page.getByRole("tab", {name:"修改页面"}).click();
  await page.click("#discardAgentEdit");
  await page.locator("#captureBar").waitFor();
});
