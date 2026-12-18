import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

test("百万字提问多次失败后，历史会话可预览、切换和单独删除", { timeout: 30000 }, async t => {
  const file = { id: randomUUID(), type: "交互 HTML", title: "工作台.html", html: "<main>预览</main>" };
  const page = await savedWorkspace(t, await launchBrowser(t), file);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const { revision } = await (await page.request.get("/api/workspace")).json();
  const prefix = '&lt;html lang="zh-CN"&gt;\n';
  const q = prefix.padEnd(99, "a") + "🌊" + "b".repeat(8090) + "🚀" +
    "&lt;div class=card&gt;".repeat(60000) + "\n请改成余额充值";
  const now = Date.now();
  const failed = { id: randomUUID(), sourceId: file.id, messages: [], updatedAt: now,
    failedAttempts: Array.from({ length: 3 }, (_, i) => ({
      fileId: file.id, requestId: randomUUID(), q, createdAt: now - i, failure: "模拟失败",
    })) };
  const keep = { id: randomUUID(), sourceId: file.id, updatedAt: now - 1000,
    messages: [{ q: "普通提问", answer: "**保留此对话**", createdAt: now - 1000 }] };
  const result = await page.request.post("/api/workspace", { data: {
    revision, data: { docs: [file], folders: [], chats: [failed, keep], completionEnabled: false },
  } });
  assert.ok(result.ok());
  await page.reload();
  const bodies = page.locator("#conversation .questionBody");
  await bodies.nth(2).waitFor();
  const body = bodies.last();
  const preview = await body.textContent();
  assert.ok(preview.length < 500 && preview.includes("请改成余额充值"));
  const tab = page.locator("#chatTabs .current [role=tab]");
  const title = await tab.getAttribute("title");
  assert.ok(title.length <= 100 && title.startsWith("&lt;html") && title.endsWith("…") && title.isWellFormed());
  await body.getByText("展开提问").click();
  const excerpt = body.locator(".questionExcerpt");
  const first = await excerpt.textContent();
  await body.getByText("下一页").click();
  const second = await excerpt.textContent();
  assert.ok(first.isWellFormed() && second.isWellFormed() && q.startsWith(first + second));
  await body.getByText("收起提问").click();
  assert.equal(await body.textContent(), preview);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      async writeText(value) { window.copiedQuestion = value; },
    } });
  });
  await body.getByText("复制全文").click();
  assert.ok(await page.evaluate(() => window.copiedQuestion) === q);
  await page.locator("#chatHistory").click();
  const list = page.locator("#historyList");
  await list.getByText("普通提问").click();
  await page.locator("#conversation strong").getByText("保留此对话").waitFor();
  for (const width of [1500, 375]) {
    await page.setViewportSize({ width, height: 800 });
    if (await page.locator("#agent").isHidden()) await page.locator("#assistantToggle").click();
    await page.locator("#chatHistory").click();
    const row = list.locator(":scope > div").first();
    assert.equal(await row.locator("b").textContent(), title);
    const trash = row.getByRole("button", { name: "删除会话" });
    assert.ok(await row.evaluate(el => el.offsetHeight < 85 && el.parentElement.scrollWidth <= el.parentElement.clientWidth));
    assert.ok(await trash.evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.x >= 0 && r.right <= innerWidth && r.y >= 0 && r.bottom <= innerHeight &&
        el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }));
    await trash.click();
    const confirmation = await page.locator("#modal #fields").textContent();
    assert.ok(confirmation.includes(title) && confirmation.length < 220);
    if (width === 1500) {
      await page.locator("#modal #cancel").click();
      const saved = await page.request.get("/api/workspace/file", { params: { id: file.id } });
      const original = (await saved.json()).chats.find(s => s.id === failed.id);
      assert.equal(original.failedAttempts.length, 3);
      assert.ok(original.failedAttempts.every(m => m.q === q));
      await page.locator("#chatHistory").click();
      await list.locator("b").first().click();
      await bodies.nth(2).waitFor();
    }
  }
  const [removed] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/api/workspace") && r.request().method() === "POST"),
    page.locator("#modal #submit").click(),
  ]);
  assert.ok(removed.ok());
  await page.reload();
  await page.locator("#conversation strong").getByText("保留此对话").waitFor({ state: "attached" });
  const saved = await page.request.get("/api/workspace/file", { params: { id: file.id } });
  assert.deepEqual((await saved.json()).chats.map(s => s.id), [keep.id]);
  assert.deepEqual(errors, []);
});
