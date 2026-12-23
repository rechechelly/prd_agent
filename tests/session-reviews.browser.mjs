import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { sceneVersion } from "../shared/canvas-model.mjs";
import { createWorkbook } from "../shared/workbook.mjs";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

test("同一会话跨文件审阅，切换到其他会话不串提案，刷新后可继续逐个处理", { timeout: 30000 }, async t => {
  const chatId = randomUUID(), runId = randomUUID();
  const prd = { id: randomUUID(), title: "订单需求", type: "文档", html: "<p>原需求</p>" };
  const html = { id: randomUUID(), title: "订单原型", type: "交互 HTML", html: "<main>原型原文</main>" };
  const sheet = { id: randomUUID(), title: "订单明细", type: "表格", workbook: createWorkbook() };
  const board = { id: randomUUID(), title: "订单流程", type: "画布", scene: [] };
  const canvasPatch = { remove: [], elements: [{ id: "payment", type: "rectangle", x: 0, y: 0, width: 120, height: 60 }] };
  sheet.workbook.sheets[0].cells.A1 = { value: "原表头" };
  const proposedBook = structuredClone(sheet.workbook);
  proposedBook.sheets[0].cells.A1.value = "订单编号";
  html.externalReviews = [{ chatId, runId, base: html.html, proposed: "<main>原型新内容</main>" }];
  sheet.externalReviews = [{ chatId, runId, workbookBase: sheet.workbook, workbook: proposedBook }];
  board.externalReviews = [{ chatId, runId, canvasBase: sceneVersion(board.scene), canvasPatch }];
  const written = [html.id, sheet.id, board.id];
  const source = { id: chatId, sourceId: prd.id, updatedAt: Date.now(), messages: [{
    q: "同步调整订单需求和原型", answer: "请逐一审阅", fileId: prd.id,
    base: prd.html, proposed: "<p>新需求</p>", written, refs: written,
  }] };
  // Opening the HTML file normally would select this more recent session.
  const other = { id: randomUUID(), sourceId: html.id, updatedAt: source.updatedAt + 1,
    messages: [{ q: "另一个会话", answer: "仅查看原型" }] };
  const files = [prd, html, sheet, board];
  const page = await savedWorkspace(t, await launchBrowser(t), files, { chats: [source, other] });
  const nav = page.locator("#sessionReviews");
  const review = page.locator("#agentReview");
  const tab = session => page.getByRole("tab", { name: session.messages[0].q });
  const saved = () => page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
  async function pending(...expected) {
    if (!expected.length) return nav.waitFor({ state: "hidden" });
    await nav.waitFor();
    const ids = await nav.locator("button[data-file-id]").evaluateAll(buttons => buttons.map(b => b.dataset.fileId));
    assert.deepEqual(ids.sort(), expected.map(f => f.id).sort());
  }
  async function open(file) {
    await nav.locator(`button[data-file-id="${file.id}"]`).click();
    await page.waitForURL("/qa/" + file.id);
    await review.filter({ hasText: file.title }).waitFor();
    assert.equal(await tab(source).getAttribute("aria-selected"), "true");
    assert.equal(await nav.locator('[aria-current="page"]').getAttribute("data-file-id"), file.id);
  }

  await page.locator("#draftPreview").getByText("新需求").waitFor();
  await pending(...files);
  await open(html);
  const preview = page.frameLocator("#resultFrame");
  await preview.getByText("原型新内容").waitFor();
  await tab(other).click();
  await pending();
  assert.ok(await review.isHidden());
  await preview.getByText("原型原文").waitFor();
  await tab(source).click();
  await pending(...files);
  await review.locator("#adoptAgentEdit").click();
  await pending(prd, sheet, board);
  await saved();

  // Reload on the source file so the sheet is still deferred when the list is built.
  await page.goto("/qa/" + prd.id);
  await pending(prd, sheet, board);
  await open(sheet);
  await page.locator('[data-cell="A1"]').filter({ hasText: "订单编号" }).waitFor();
  await review.locator("#discardAgentEdit").click();
  await pending(prd, board);
  await open(board);
  await review.locator("#adoptAgentEdit").click();
  await pending(prd);
  await open(prd);
  await review.locator("#discardAgentEdit").click();
  await pending();
  assert.ok(await review.isHidden());
  await saved();

  const response = await page.request.post("/api/workspace/snapshot", {
    data: { fileIds: files.map(f => f.id), chatIds: [chatId] },
  });
  assert.ok(response.ok());
  const { docs } = (await response.json()).data;
  const stored = file => docs.find(d => d.id === file.id);
  assert.equal(stored(prd).html, prd.html);
  assert.equal(stored(html).html, html.externalReviews[0].proposed);
  assert.equal(stored(sheet).workbook.sheets[0].cells.A1.value, "原表头");
  assert.deepEqual(stored(board).scene.map(e => e.id), ["payment"]);
  await page.reload();
  await tab(source).waitFor();
  await pending();
  assert.ok(await review.isHidden());
});

test("只修改其他文件时，任务完成后在发起文件也能直接进入审阅", { timeout: 30000 }, async t => {
  const source = { id: randomUUID(), title: "任务说明", type: "文档", html: "<p>检查页面标题</p>" };
  const target = { id: randomUUID(), title: "原型", type: "交互 HTML", html: "<main>旧标题</main>" };
  const page = await savedWorkspace(t, await launchBrowser(t), [source, target]);
  // Only mock the model. The edit, delivery and persistence use the local server.
  const provider = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const done = JSON.parse(body).messages.at(-1).role === "tool";
    const delta = done ? { content: "已修改原型" } : { tool_calls: [{
      index: 0, id: "call_" + randomUUID(), type: "function", function: { name: "edit_online_html",
        arguments: JSON.stringify({ id: target.id, old_text: "旧标题", new_text: "新标题" }) },
    }] };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const [part, finish_reason] of [[{ role: "assistant", ...delta }, null], [{}, done ? "stop" : "tool_calls"]])
      res.write("data: " + JSON.stringify({ id: "test", model: "mock", object: "chat.completion.chunk",
        choices: [{ index: 0, delta: part, finish_reason }] }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => { provider.closeAllConnections(); provider.close(); });
  const config = await page.request.post("/api/providers/save", { data: {
    name: "Local", base: "http://127.0.0.1:" + provider.address().port + "/v1", apiKey: "local", models: ["mock"],
  } });
  assert.ok(config.ok(), await config.text());
  await page.reload();
  await page.locator("#question .ProseMirror").fill("只更新原型的标题");
  const [request] = await Promise.all([
    page.waitForRequest(r => r.url().endsWith("/api/agent") && r.postDataJSON()?.mode === "chat"),
    page.locator("#askForm .send").click(),
  ]);
  const link = page.locator(`#sessionReviews button[data-file-id="${target.id}"]`);
  await link.waitFor({ timeout: 10000 });
  assert.ok(await page.locator("#agentReview").isHidden());
  await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
  const response = await page.request.get("/api/workspace/file", { params: { id: target.id } });
  assert.ok(response.ok());
  const { file } = await response.json();
  assert.equal(file.html, target.html);
  assert.equal(file.externalReviews.length, 1);
  assert.equal(file.externalReviews[0].chatId, request.postDataJSON().chatId);
  assert.ok(file.externalReviews[0].runId && file.workspaceChangeRuns.includes(file.externalReviews[0].runId));
  await page.reload();
  await link.click();
  await page.frameLocator("#resultFrame").getByText("新标题").waitFor();
  await page.locator("#adoptAgentEdit").waitFor();
});

test("同一文件有两份待审建议，切换会话只展示并处理自己的建议", async t => {
  const target = { id: randomUUID(), type: "交互 HTML", title: "工作台", html: "<h1>总览</h1>", externalReviews: [] };
  const sources = ["运营", "财务"].map(title => ({ id: randomUUID(), type: "文档", title, html: "<p>建议</p>" }));
  const chats = sources.map(({ id, title }, index) => {
    const chatId = randomUUID();
    target.externalReviews.push({ chatId, runId: randomUUID(), base: target.html, proposed: "<h1>" + title + "概览</h1>" });
    return { id: chatId, sourceId: id, updatedAt: index + 1,
      messages: [{ q: title + "建议", answer: "已修改标题", written: [target.id] }] };
  });
  const page = await savedWorkspace(t, await launchBrowser(t), [target, ...sources], { chats });
  const preview = text => page.frameLocator("#resultFrame").getByText(text).waitFor();
  const pending = page.locator(`#sessionReviews button[data-file-id="${target.id}"]`);
  // The most recent session owns the second proposal, not the first one stored on the file.
  await preview("财务概览");
  await pending.waitFor();
  await page.locator("#discardAgentEdit").click();
  await preview("总览");
  assert.ok(await pending.isHidden());
  assert.ok(await page.locator("#agentReview").isHidden());
  await page.getByRole("tab", { name: "运营建议" }).click();
  await preview("运营概览");
  await pending.waitFor();
  await page.locator("#adoptAgentEdit").click();
  await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
  await page.reload();
  await preview("运营概览");
  assert.ok(await pending.isHidden());
  assert.ok(await page.locator("#agentReview").isHidden());
});
