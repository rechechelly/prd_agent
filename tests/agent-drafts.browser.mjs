import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

// Only the model is scripted. Hold each request until the test has inspected
// the committed tools so the real pause endpoint interrupts a live generation.
async function fixture(t, initial = { title: "项目说明", type: "文档", html: "<p>已保存的原文</p>" }) {
  const source = { id: randomUUID(), ...initial };
  const server = createServer();
  let calls = 0;
  server.on("request", () => calls++);
  const requests = on(server, "request", { signal: t.signal });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const page = await savedWorkspace(t, await launchBrowser(t), source, { completionEnabled: false });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  const saved = await page.request.post("/api/providers/save", { data: {
    name: "Local", base: "http://127.0.0.1:" + server.address().port + "/v1", apiKey: "local", models: ["fixture"],
  } });
  assert.ok(saved.ok(), await saved.text());
  const fim = await page.request.post("/api/providers/save", {data:{
    kind:"fim", name:"FIM", base:"http://127.0.0.1:" + server.address().port + "/v1", apiKey:"fixture", models:["fim-only"],
  }});
  assert.ok(fim.ok(), await fim.text());
  await page.reload();
  async function send(text) {
    await page.locator("#question .ProseMirror").fill(text);
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/api/agent") && r.request().postDataJSON()?.mode === "chat"),
      page.locator("#askForm .send").click(),
    ]);
    assert.ok(response.ok());
    return response.request().postDataJSON();
  }
  async function request() {
    const [req, res] = (await requests.next()).value;
    let body = "";
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    return { res, path:req.url, payload, messages:payload.messages };
  }
  async function next() {
    const { res, messages } = await request();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.flushHeaders();
    function replyTools(tools) {
      const delta = tools ? { tool_calls: tools.map(([name, args], index) => ({
        index, id: "call_" + randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
      })) } : { content: "核验完成" };
      for (const [part, finish_reason] of [[{ role: "assistant", ...delta }, null], [{}, tools ? "tool_calls" : "stop"]])
        res.write("data: " + JSON.stringify({ id: "test", model: "fixture", object: "chat.completion.chunk",
          choices: [{ index: 0, delta: part, finish_reason }] }) + "\n\n");
      res.end("data: [DONE]\n\n");
    }
    return {
      messages,
      result() {
        const last = messages.at(-1);
        assert.equal(last.role, "tool");
        return JSON.parse(last.content);
      },
      replyTools,
      reply: (name, args) => replyTools(name ? [[name, args]] : undefined),
    };
  }
  const row = title => page.locator(".agentDraftRow").filter({ hasText: title });
  const card = page.locator("#conversation .agentDraftCard");
  async function pause(button = page.locator("#agentTaskBar .requestControl").filter({ hasText: "暂停" })) {
    await button.click();
    await card.locator(".draftTakeover").first().waitFor();
    await savedState();
  }
  async function savedState() {
    await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
  }
  async function snapshot(ids = []) {
    const response = await page.request.post("/api/workspace/snapshot", { data: { fileIds: ids, chatIds: [] } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  }
  return { page, source, send, next, request, row, card, pause, snapshot, savedState, calls: () => calls };
}

const document = { parent_id: null, title: "结算需求", content: "<p>初版规则</p>" };

test("PRD 截图采纳和手动编辑后可按原视图再次截图，普通图片保持不变", { timeout: 45000 }, async t => {
  const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  const { page, send, next, source, snapshot, savedState } = await fixture(t, {
    type: "文档", title: "课程发布需求", html: '<p>任务库</p><img alt="标志" src="' + logo + '">' +
      '<img data-prd-shot="task-list" alt="列表" width="220"><img data-prd-shot="007" alt="弹窗">' +
      '<img data-prd-shot="task-list" alt="列表副本">',
  });
  const editor = page.locator("#editor .ProseMirror");
  const stored = async () => (await snapshot([source.id])).docs.find(d => d.id === source.id).html;
  async function editParagraph(text) {
    await editor.locator("p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(text);
    await savedState();
    const html = await stored();
    assert.ok(html.includes(text));
    assert.deepEqual([...html.matchAll(/data-prd-shot="([^"]*)"/g)].map(m => m[1]), ["task-list", "007", "task-list"]);
    await page.reload();
  }
  async function capture(turn, htmlId) {
    turn.reply("embed_view_screenshots", { document_id: source.id, html_id: htmlId });
    const result = await next();
    assert.deepEqual(result.result().captured_views, ["task-list", "007"]);
    result.reply();
    await page.locator("#adoptAgentEdit").click({timeout: 10000});
    await page.locator("#agentReview").waitFor({state: "hidden"});
    await savedState();
    assert.equal(await editor.locator("img:not([data-prd-shot])").count(), 1);
    assert.equal(await editor.locator('img[alt="标志"]').getAttribute("src"), logo);
    const savedWidth = await page.evaluate(html =>
      new DOMParser().parseFromString(html, "text/html").querySelector('img[alt="列表"]').getAttribute("width"), await stored());
    assert.equal(savedWidth, "220");
    const shots = await editor.locator("img[data-prd-shot]").evaluateAll(images => images.map(img => img.src));
    assert.equal(shots.length, 3);
    assert.ok(shots.every(src => src.startsWith("data:image/png;base64,")));
    assert.equal(shots[0], shots[2]);
    return shots;
  }
  await editParagraph("截图前的说明");
  await send("创建课程原型并更新需求文档截图");
  (await next()).reply("write_online_html", { parent_id: null, title: "课程原型",
    content: '<div data-prd-view="task-list">任务库</div><div data-prd-view="007">添加任务</div>' });
  const created = await next();
  const htmlId = created.result().id;
  const first = await capture(created, htmlId);
  await page.reload();
  await editParagraph("手工备注");
  await send("修改任务库标题并刷新原来的截图");
  (await next()).reply("edit_online_html", { id: htmlId, old_text: "任务库", new_text: "未绑定任务列表" });
  const edited = await next();
  assert.equal(edited.result().id, htmlId);
  const second = await capture(edited, htmlId);
  assert.notEqual(second[0], first[0]);
  assert.equal(second[1], first[1]);
  assert.ok((await stored()).includes("手工备注"));
});

test("展开长工具记录时暂停始终固定在输出区底部，切换会话后只控制当前任务", { timeout: 30000 }, async t => {
  const { page, source, send, next, savedState } = await fixture(t);
  await page.setViewportSize({ width: 1260, height: 620 });
  const input = await send("逐段检查项目说明");
  let pending = await next();
  for (let i = 0; i < 20; i++) {
    pending.reply("read_online_doc", { id: source.id, offset: i % 5, limit: 6 });
    pending = await next();
    assert.equal(pending.result().id, source.id);
  }
  const dock = page.locator("#agentTaskBar");
  const pause = dock.getByRole("button", { name: "暂停" });
  await pause.waitFor();
  assert.equal(await page.locator(".userTurn .requestControl").count(), 0);
  await page.locator("#newChat").click();
  await dock.waitFor({ state: "hidden" });
  await page.locator(".sessionTab:not(.current) [role=tab]").click();
  await pause.waitFor();
  await page.locator("#question .ProseMirror").fill("等上一条完成后再总结");
  await page.locator("#askForm .send").click();
  await page.locator("#messageQueue li").waitFor();
  await page.locator(".chatToolCalls > summary").click();
  await page.locator(".toolTraceRow").nth(19).waitFor();
  const area = page.locator("#conversation");
  assert.ok(await area.evaluate(el => el.scrollHeight > el.clientHeight));
  await area.evaluate(el => el.scrollTop = 0);
  const first = await pause.boundingBox();
  await area.evaluate(el => el.scrollTop = el.scrollHeight);
  assert.ok(await area.evaluate(el => el.scrollTop > 0));
  const last = await pause.boundingBox();
  assert.deepEqual(last, first);
  const output = await area.boundingBox();
  assert.ok(last.y >= output.y + output.height);
  assert.ok(last.y + last.height <= (await page.locator("#askForm").boundingBox()).y);
  assert.ok(await page.locator("#askForm .send").isEnabled());
  const sent = page.waitForRequest(r => r.url().endsWith("/api/agent/pause"));
  await pause.click();
  assert.equal((await sent).postDataJSON().attemptId, input.attemptId);
  await dock.getByRole("button", { name: "继续" }).waitFor();
  assert.equal(await page.locator("#messageQueue li").count(), 1);
  await page.locator("#messageQueue button").filter({hasText:"撤回"}).click();
  await page.locator("#messageQueue").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#question .ProseMirror").innerText(), "等上一条完成后再总结");
  await dock.getByRole("button", { name: "继续" }).click();
  (await next()).reply();
  await dock.waitFor({ state: "hidden" });
  await page.locator(".agentReply").getByText("核验完成").waitFor();
  await savedState();
});

test("另一窗口可在英文窄屏中暂停同一会话，草稿标识和底部按钮同步更新", { timeout: 30000 }, async t => {
  const { page, send, next, row } = await fixture(t);
  const input = await send("创建结算需求");
  (await next()).reply("write_online_doc", document);
  await next();
  await row(document.title).waitFor();
  const viewer = await page.context().browser().newPage({
    locale:"en-US", storageState:await page.context().storageState(), viewport:{width:390,height:740},
  });
  t.after(() => viewer.close());
  viewer.setDefaultTimeout(7500);
  await viewer.addInitScript(() => localStorage.setItem("papersail.language", "en"));
  await viewer.goto(page.url());
  await viewer.locator("#assistantToggle").click();
  const bar = viewer.locator("#agentTaskBar");
  const pause = bar.getByRole("button", { name:"Pause" });
  await pause.waitFor();
  assert.ok(await bar.evaluate(el => el.scrollWidth === el.clientWidth));
  const sent = viewer.waitForRequest(r => r.url().endsWith("/api/agent/pause"));
  await pause.click();
  assert.equal((await sent).postDataJSON().attemptId, input.attemptId);
  await bar.getByRole("button", { name:"Resume" }).waitFor();
  await page.locator("#agentTaskBar").getByRole("button", { name:"继续" }).waitFor();
  assert.equal(await row(document.title).locator(".draftBadge").textContent(), "已暂停");
  await viewer.locator("#menu").click();
  await viewer.locator(".agentDraftRow").filter({hasText:"Paused"}).click();
  await viewer.locator(".draftPreviewBar").filter({hasText:"Read-only"}).waitFor();
  assert.ok(await viewer.locator(".draftPreviewActions").evaluate(el => el.scrollWidth === el.clientWidth));
});

test("接手的文档正常支持双 Tab 补全、保存并基于该文件新开会话", { timeout: 30000 }, async t => {
  const { page, send, next, request, row, card, pause, savedState, snapshot } = await fixture(t);
  const original = await send("创建一份结算需求");
  (await next()).reply("write_online_doc", document);
  const { id } = (await next()).result();
  await row(document.title).waitFor();
  await pause();
  await card.locator(".draftTakeover").click();
  const editor = page.locator("#editor .ProseMirror");
  await editor.getByText("初版规则").waitFor();
  assert.ok(await editor.isEditable());
  assert.equal(await row(document.title).count(), 0);
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const { path, payload, res } = await request();
  assert.equal(path,"/v1/completions");
  assert.equal(payload.model,"fim-only");
  assert.ok(payload.prompt.endsWith("初版规则"));
  assert.equal(payload.suffix,"");
  assert.ok(!JSON.stringify(payload).includes(id));
  assert.equal(payload.tools,undefined);
  res.writeHead(200, { "Content-Type":"application/json" });
  res.end(JSON.stringify({ choices:[{text:"，按月结算。", finish_reason:"stop"}] }));
  await editor.locator(".completionAddition").first().waitFor();
  await page.keyboard.press("Tab");
  await editor.locator(".completionAddition").first().waitFor({ state: "detached" });
  await savedState();
  assert.match((await snapshot([id])).docs.find(f => f.id === id).html, /初版规则，按月结算/);
  await page.locator("#newChat").click();
  const fresh = await send("解释这份需求");
  assert.equal(fresh.doc, id);
  assert.notEqual(fresh.chatId, original.chatId);
  const question = await next();
  assert.match(JSON.stringify(question.messages.at(-1)), /初版规则，按月结算/);
  question.reply();
  await page.locator("#agentTaskBar").waitFor({ state: "hidden" });
});

test("一次新建、四次编辑只更新同一份只读草稿，任务完成后才可直接编辑", { timeout: 30000 }, async t => {
  const { page, source, send, next, row, snapshot, savedState } = await fixture(t);
  await send("生成并逐步修订结算需求");
  (await next()).reply("write_online_doc", document);
  let pending = await next();
  const { id, content_version } = pending.result();
  let version = content_version;
  let text = "初版规则";
  await row(document.title).click();
  const preview = page.locator(".draftPreview[open]");
  const frame = preview.frameLocator("iframe");
  await frame.getByText(text, { exact: true }).waitFor();
  for (let i = 1; i <= 4; i++) {
    const revised = "第" + i + "次修订";
    pending.reply("edit_online_doc", { id, base_version: version, old_text: text, new_text: revised });
    pending = await next();
    const edit = pending.result();
    assert.equal(edit.id, id);
    assert.notEqual(edit.content_version, version);
    version = edit.content_version;
    text = revised;
    await frame.getByText(text, { exact: true }).waitFor();
    assert.equal(await frame.locator("body").evaluate(node => node.isContentEditable), false);
    assert.equal(await row(document.title).count(), 1);
    assert.equal(await page.locator("#agentReview").isVisible(), false);
    assert.equal(await preview.locator(".draftTakeover").count(), 0);
  }
  assert.deepEqual((await snapshot()).docs.map(d => d.id), [source.id]);
  pending.reply();
  await preview.waitFor({ state: "hidden" });
  await page.locator('[data-node="' + id + '"]').click();
  await page.locator("#editor .ProseMirror").getByText(text, { exact: true }).waitFor();
  assert.equal(await page.locator("#editor .ProseMirror").isEditable(), true);
  await savedState();
  const files = (await snapshot([id])).docs.filter(f => f.title === document.title);
  assert.equal(files.length, 1);
  assert.match(files[0].html, /第4次修订/);
});

test("后续编辑失败时暂停并接手，保留上一次成功的内容", { timeout: 30000 }, async t => {
  const { page, send, next, row, pause, snapshot, savedState, calls } = await fixture(t);
  await send("生成结算需求并更新规则");
  (await next()).reply("write_online_doc", document);
  const write = await next();
  const { id, content_version } = write.result();
  write.reply("edit_online_doc", { id, base_version: content_version, old_text: "初版规则", new_text: "已修订规则" });
  const edit = await next();
  assert.notEqual(edit.result().content_version, content_version);
  await row(document.title).click();
  const preview = page.locator(".draftPreview[open]");
  const frame = preview.frameLocator("iframe");
  await frame.getByText("已修订规则").waitFor();
  edit.reply("edit_online_doc", { id, base_version: content_version, old_text: "初版规则", new_text: "过期写入" });
  const failed = (await next()).messages.at(-1);
  assert.equal(failed.role, "tool");
  assert.match(failed.content, /版本|version/i);
  await pause(preview.locator(".draftPause"));
  await preview.locator(".draftTakeover").waitFor();
  await frame.getByText("已修订规则", { exact: true }).waitFor();
  assert.equal(await frame.locator("body").evaluate(node => node.isContentEditable), false);
  await preview.locator(".draftTakeover").click();
  await page.locator("#editor .ProseMirror").getByText("已修订规则", { exact: true }).waitFor();
  await savedState();
  assert.equal(calls(), 4);
  const doc = (await snapshot([id])).docs.find(f => f.id === id);
  assert.equal(doc.html, "<p>已修订规则</p>");
});

test("本地 HTML 导入后实时预览，替换同一份草稿，暂停接手保留最后一次导入", { timeout: 30000 }, async t => {
  const { page, send, next, row, pause, snapshot, savedState } = await fixture(t);
  const file = { title: "账户余额.html", parent_id: null, import_file: "view.html" };
  await send("新建一个余额充值的 HTML 原型");
  (await next()).reply("write", { path: file.import_file, content: "<button>充值</button>" });
  (await next()).reply("write_online_html", file);
  const created = await next();
  const { id, content_version } = created.result();
  await row(file.title).click();
  const preview = page.locator(".draftPreview[open]");
  const frame = preview.frameLocator("iframe");
  await frame.getByRole("button", { name: "充值" }).waitFor();
  const html = '<button onclick="this.textContent=\'已点击\'">余额充值</button>';
  created.reply("write", { path: file.import_file, content: html });
  (await next()).reply("edit_online_html", { id, base_version: content_version, replace_all: true, import_file: file.import_file });
  const edited = (await next()).result();
  assert.equal(edited.id, id);
  assert.notEqual(edited.content_version, content_version);
  await frame.getByRole("button", { name: "余额充值" }).click();
  await frame.getByRole("button", { name: "已点击" }).waitFor();
  assert.equal(await row(file.title).count(), 1);
  await pause(preview.locator(".draftPause"));
  await preview.locator(".draftTakeover").click();
  await page.locator('[data-node="' + id + '"]').waitFor();
  await savedState();
  assert.equal((await snapshot([id])).docs.find(d => d.id === id).html, html);
});

test("四类新文件实时预览，暂停刷新后直接接手，原会话按用户新保存的正文修改", { timeout: 45000 }, async t => {
  const { page, source, send, next, row, card, pause, snapshot, savedState, calls } = await fixture(t);
  const files = {
    html: { parent_id: null, title: "结算页.html", content: "<button>提交账单</button>" },
    doc: document,
    table: { parent_id: null, title: "结算清单", operations: [
      { op: "set_cells", sheet: "Sheet1", cells: [{ cell: "A1", value: 12 }, { cell: "B1", formula: "=A1*2" }] },
    ] },
    canvas: { parent_id: null, title: "结算流程", elements: [
      { id: "bill", type: "rectangle", text: "生成账单", x: 20, y: 20, width: 160, height: 60 },
    ] },
  };
  const input = await send("新建需求文档、结算页、表格和画布");
  (await next()).replyTools(Object.entries(files).map(([type, file]) => ["write_online_" + type, file]));
  const written = await next();
  const receipts = written.messages.filter(m => m.role === "tool").map(m => JSON.parse(m.content));
  assert.deepEqual(receipts.map(r => r.title), Object.values(files).map(f => f.title));
  const ids = receipts.map(r => r.id);
  const [, notes] = receipts;
  const preview = page.locator(".draftPreview[open]");
  for (const [type, file] of Object.entries(files)) {
    await card.filter({ hasText: file.title }).first().waitFor();
    assert.equal(await row(file.title).locator(".draftBadge").textContent(), "正在生成");
    assert.equal(await row(file.title).locator("i").getAttribute("data-ico"),
      { html:"code", doc:"doc", table:"table", canvas:"board" }[type]);
    assert.equal(await row(file.title).getAttribute("aria-haspopup"), "dialog");
    await row(file.title).click();
    await preview.waitFor();
    assert.match(await preview.locator(".draftPreviewBar [role=status]").textContent(), /只读/);
    assert.equal(await page.locator("#newChat").evaluate(el => document.elementFromPoint(
      el.getBoundingClientRect().left + 2, el.getBoundingClientRect().top + 2)?.closest("#newChat") != null), false);
    if (type === "doc") await preview.frameLocator("iframe").getByText("初版规则").waitFor();
    if (type === "html") {
      const frame = preview.frameLocator("iframe");
      await frame.getByRole("button", { name: "提交账单" }).waitFor();
      assert.ok(await preview.locator("iframe").evaluate(el => el.contentDocument === null));
    }
    if (type === "table") await preview.locator(".ss-cell[data-cell=B1]").filter({ hasText: "24" }).waitFor();
    if (type === "canvas") await preview.locator("img").waitFor();
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
  }
  assert.deepEqual((await snapshot()).docs.map(d => d.id), [source.id]);
  await card.locator(".agentDraftFile").filter({ hasText: document.title }).click();
  const frame = preview.frameLocator("iframe");
  await frame.getByText("初版规则").waitFor();
  assert.equal(await frame.locator("body").evaluate(node => node.isContentEditable), false);
  assert.equal(await preview.locator(".draftTakeover").count(), 0);
  written.reply("edit_online_doc", { id: notes.id, old_text: "初版规则", new_text: "修订规则" });
  const edited = (await next()).result();
  assert.notEqual(edited.content_version, notes.content_version);
  await frame.getByText("修订规则").waitFor();
  assert.equal(await frame.locator("[contenteditable=true]").count(), 0);
  await pause(preview.locator(".draftPause"));
  await preview.locator(".draftTakeover").waitFor();
  await page.reload();
  await row(document.title).click();
  await preview.frameLocator("iframe").getByText("修订规则").waitFor();
  assert.equal(await page.locator(".agentDraftRow").count(), 4);
  assert.deepEqual(await page.locator(".agentDraftRow .draftBadge").allTextContents(), Array(4).fill("已暂停"));
  assert.deepEqual((await snapshot()).docs.map(d => d.id), [source.id]);
  await preview.locator(".draftTakeover").click();
  await page.locator(".agentDraftRow").first().waitFor({ state: "hidden" });
  await page.locator('[data-node="' + notes.id + '"]').waitFor();
  await savedState();
  assert.equal(calls(), 3, "接手不应再请求模型");
  const state = await snapshot(ids);
  assert.equal(state.docs.length, 5);
  const [html, doc, book, board] = ids.map(id => state.docs.find(d => d.id === id));
  assert.match(doc.html, /修订规则/);
  assert.equal(html.html, files.html.content);
  assert.equal(book.workbook.sheets[0].cells.B1.formula, "=A1*2");
  assert.ok(board.scene.some(e => e.text === "生成账单"));
  assert.ok(state.chats.find(c => c.id === input.chatId).messages.some(m => ids.every(id => m.written?.includes(id))));

  const editor = page.locator("#editor .ProseMirror");
  await editor.getByText("修订规则").waitFor();
  assert.ok(page.url().endsWith("/" + (doc.key || doc.id)));
  await editor.fill("手工修订，仅计算有效合同");
  await savedState();
  const saved = (await snapshot([doc.id])).docs.find(d => d.id === doc.id);
  assert.match(saved.html, /手工修订/);
  const follow = await send("在最新正文补充续租规则");
  assert.equal(follow.chatId, input.chatId);
  assert.equal(follow.doc, doc.id);
  const change = await next();
  const { content } = change.messages.findLast(m => m.role === "user");
  const prompt = typeof content === "string" ? content : content[0].text;
  const current = JSON.parse(prompt.match(/^Current online file: (.+)$/m)[1]);
  assert.equal(current.content, saved.html);
  assert.notEqual(current.content_version, edited.content_version);
  assert.equal(current.path, notes.path);
  change.reply("read", { path: notes.path });
  const read = await next();
  assert.equal(read.messages.at(-1).content, saved.html);
  read.reply("edit_online_doc", { id: doc.id, base_version: current.content_version,
    old_text: "有效合同", new_text: "有效合同，续租时新增一条记录" });
  const review = await next();
  assert.equal(review.result().id, doc.id);
  review.reply();
  await page.locator("#adoptAgentEdit").click();
  await savedState();
  assert.match((await snapshot([doc.id])).docs.find(d => d.id === doc.id).html, /手工修订.*续租时新增一条记录/);
});

test("已有文件拒绝同名新建，多次编辑保留正式文件，完成时合并审阅", { timeout: 30000 }, async t => {
  const { page, source, send, next, snapshot, savedState } = await fixture(t);
  await send("更新现有项目说明");
  (await next()).reply("write_online_doc", { ...document, title:source.title });
  const duplicate = await next();
  assert.match(duplicate.messages.at(-1).content, /同名文件已存在/);
  duplicate.reply("edit_online_doc", { id:source.id, old_text:"已保存的原文", new_text:"中间版本" });
  const first = await next();
  assert.equal(first.result().id, source.id);
  first.reply("edit_online_doc", { id:source.id, old_text:"中间版本", new_text:"最后修订" });
  const done = await next();
  assert.equal(done.result().id, source.id);
  assert.equal(await page.locator(".agentDraftRow, .agentDraftCard").count(), 0);
  assert.equal(await page.locator("#agentReview").isVisible(), false);
  assert.ok(await page.locator("#editor .ProseMirror").isEditable());
  assert.equal((await snapshot([source.id])).docs[0].html, source.html);
  await page.locator("#agentTaskBar .requestControl").filter({hasText:"暂停"}).waitFor();
  done.reply();
  await page.locator("#adoptAgentEdit").waitFor();
  await savedState();
  const before = await snapshot([source.id]);
  assert.equal(before.docs.length, 1);
  assert.equal(before.docs[0].html, source.html);
  assert.equal(before.chats[0].messages.at(-1).base, source.html);
  assert.equal(before.chats[0].messages.at(-1).proposed, "<p>最后修订</p>");
  await page.locator("#adoptAgentEdit").click();
  await savedState();
  assert.equal((await snapshot([source.id])).docs[0].html, "<p>最后修订</p>");
});

test("接手新增 PRD 时原 HTML 改动仍须审阅，Undo 仅撤回原文件提案", { timeout: 30000 }, async t => {
  const { page, source, send, next, card, pause, snapshot, savedState, calls } = await fixture(t, {
    title: "续租原型.html", type: "交互 HTML", html: "<main>原始列表</main>",
  });
  const input = await send("按当前原型生成一份 PRD，同时修改原型中的列表标题");
  (await next()).reply("write_online_doc", { ...document, parent_id: source.id });
  const write = await next();
  const { id } = write.result();
  write.reply("edit_online_html", { id: source.id, old_text: "原始列表", new_text: "续租列表" });
  assert.equal((await next()).result().id, source.id);
  assert.equal(await page.locator("#agentReview").isVisible(), false);
  await pause();
  assert.equal(await page.locator("#agentReview").isVisible(), false);
  await card.locator(".draftTakeover").click();
  await page.locator("#editor .ProseMirror").getByText("初版规则").waitFor();
  assert.equal(await page.locator("#agentReview").isVisible(), false);
  await savedState();
  const before = await snapshot([source.id, id]);
  assert.equal(before.docs.find(f => f.id === source.id).html, source.html);
  assert.equal(before.docs.find(f => f.id === id).parent, source.id);
  const proposed = before.chats.find(c => c.id === input.chatId).messages.at(-1);
  assert.equal(proposed.base, source.html);
  assert.equal(proposed.proposed, "<main>续租列表</main>");

  await page.locator('[data-node="' + source.id + '"]').click();
  await page.frameLocator("#resultFrame").getByText("续租列表").waitFor();
  await page.locator("#adoptAgentEdit").waitFor();
  assert.ok(await page.locator("#adoptAgentEdit").isEnabled());
  await page.locator("#discardAgentEdit").click();
  await page.frameLocator("#resultFrame").getByText("原始列表").waitFor();
  await savedState();
  const after = await snapshot([source.id, id]);
  assert.equal(after.docs.find(f => f.id === source.id).html, source.html);
  assert.match(after.docs.find(f => f.id === id).html, /初版规则/);
  assert.equal(after.chats.find(c => c.id === input.chatId).messages.at(-1).proposed, undefined);
  assert.equal(calls(), 3);
});

for (const discard of [true, false]) {
  test(discard ? "放弃草稿不会归档文件或再次调用模型" : "继续执行使用同一份新建草稿并只交付一次", { timeout: 30000 }, async t => {
    const { page, send, next, row, card, pause, snapshot, savedState, calls } = await fixture(t);
    await send("生成结算需求文档");
    (await next()).reply("write_online_doc", document);
    const { id, content_version } = (await next()).result();
    await row(document.title).waitFor();
    await pause();
    if (discard) {
      await card.locator(".draftDiscard").click();
      await page.locator("#modal #cancel").click();
      await row(document.title).waitFor();
      await card.locator(".draftDiscard").click();
      await page.locator("#modal #submit").click();
    } else {
      await page.locator("#agentTaskBar .requestControl").filter({ hasText: "继续" }).click();
      (await next()).reply("edit_online_doc", { id, base_version: content_version, old_text: "初版规则", new_text: "恢复后的规则" });
      const final = await next();
      assert.equal(final.result().id, id);
      final.reply();
      await page.locator('[data-node="' + id + '"]').waitFor();
    }
    await row(document.title).waitFor({ state: "hidden" });
    await savedState();
    await page.reload();
    await page.locator("#conversation .userTurn").first().waitFor();
    assert.equal(await row(document.title).count(), 0);
    assert.equal(await card.count(), 0);
    assert.equal(calls(), discard ? 2 : 4);
    const files = (await snapshot([id])).docs.filter(f => f.title === document.title);
    assert.equal(files.length, discard ? 0 : 1);
    if (!discard) assert.match(files[0].html, /恢复后的规则/);
  });
}

test("真实 Bash 进度可见，停止单个工具后原会话继续接收回答", { timeout: 20000 }, async t => {
  const { page, send, next } = await fixture(t);
  await send("查看工具运行进度");
  (await next()).reply("bash", { command: "echo progress-marker; sleep 25" });
  const panel = page.locator("#agentLiveTools");
  await panel.getByText("progress-marker").waitFor({ timeout: 8000 });
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/api/agent/stop-tool")),
    panel.locator("button").click(),
  ]);
  assert.ok(response.ok(), await response.text());
  const follow = await next();
  assert.equal(follow.messages.at(-1).role, "tool");
  assert.match(follow.messages.at(-1).content, /abort|interrupt|cancel|stopped/i);
  await panel.waitFor({ state: "hidden" });
  follow.reply();
  await page.locator("#conversation").getByText("核验完成").first().waitFor();
});
