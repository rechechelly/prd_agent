import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

// Exercise the real composer, queue, Agent route and Pi prompt. Only the provider is local.
async function fixture(t, docs) {
  const prompts = [];
  let directory;
  const provider = createServer(async (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    const { messages } = JSON.parse(body);
    const { content } = messages.findLast(message => message.role === "user");
    const parts = Array.isArray(content) ? content : [{type: "text", text: content}];
    const prompt = parts.find(part => part.type === "text").text;
    const current = JSON.parse(prompt.match(/^Current online file: (.+)$/m)[1]);
    const refs = JSON.parse(prompt.match(/^References: (.+)$/m)[1]);
    const work = path.join(directory,"agent-work");
    const active = readdirSync(work).find(stage => [current, ...refs].every(({path:file, file:upload}) =>
      (file && path.dirname(file) === "../online" || upload && path.dirname(upload) === ".") &&
      statSync(path.resolve(work,stage,"work",file || upload), {throwIfNoEntry:false})?.isFile()));
    const uploads = active && refs.filter(r => r.characters != null).map(r =>
      readFileSync(path.join(work,active,"work",r.file), "utf8"));
    prompts.push({ prompt, active, refs, uploads, requestSize: body.length,
      images: parts.filter(part => part.type === "image_url").map(part => part.image_url.url) });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const delta of [{ role: "assistant", content: "已核验引用" + prompts.length }, {}]) {
      res.write("data: " + JSON.stringify({ id: "fixture", model: "fixture", object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason: delta.content ? null : "stop" }] }) + "\n\n");
    }
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => { provider.closeAllConnections(); provider.close(); });
  const browser = await launchBrowser(t);
  const page = await savedWorkspace(t, browser, docs[0], dir => { directory = dir; });
  const { revision } = await (await page.request.get("/api/workspace")).json();
  for (const [endpoint, data] of [
    ["workspace", { revision, data: { docs, folders: [], chats: [], completionEnabled: false } }],
    ["providers/save", { name: "Local", base: "http://127.0.0.1:" + provider.address().port + "/v1",
      apiKey: "local-fixture", models: ["fixture"] }],
  ]) {
    const response = await page.request.post("/api/" + endpoint, { data });
    assert.ok(response.ok(), await response.text());
  }
  await page.reload();
  const chips = page.locator("#references .ref");
  async function quote(file) {
    const row = page.locator(".tree-row").filter({ has: page.locator('[data-node="' + file.id + '"]') });
    await row.hover();
    await row.locator(".node-quote").click();
    await chips.filter({ hasText: file.title }).waitFor();
  }
  async function send(file, question) {
    await page.locator("#question .ProseMirror").fill(question);
    return submit(file, question);
  }
  async function submit(file, question) {
    const previous = prompts.length;
    const [response] = await Promise.all([page.waitForResponse(r =>
      r.url().endsWith("/api/agent") && r.request().postDataJSON()?.mode === "chat"),
      page.locator("#askForm .send").click()]);
    const input = response.request().postDataJSON();
    assert.equal(input.doc, file.id);
    assert.equal(input.question, question);
    // Chrome may discard the body of a streamed response. Verify delivery in the UI below.
    assert.ok(response.ok(), "Agent request returned HTTP " + response.status());
    await page.locator("#conversation").getByText("已核验引用" + (previous + 1)).waitFor();
    assert.equal(prompts.length, previous + 1);
    assert.equal(await chips.count(), 0);
    const {prompt, active, refs, images, uploads, requestSize} = prompts.at(-1);
    assert.ok(prompt.includes("User: " + question));
    assert.ok(active, "current file and references must resolve in the same task");
    return { sent: input.refs, refs, images, uploads, requestSize, prompt };
  }
  return { page, chips, quote, send, submit };
}

async function pasteInto(composer, text) {
  await composer.evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

test("粘贴页面时保留修改要求，原件可预览和跨轮读取，不把大段源码传给模型", { timeout: 30000 }, async t => {
  const html = { id: randomUUID(), title: "算力集群.html", type: "交互 HTML", html: "<p>请编辑你的 HTML 文档</p>" };
  const { page, submit, send } = await fixture(t, [html]);
  const source = '<!doctype html>\r\n<html><body><script>window.untrusted = true</script>\r\n' +
    '<img src="bad" onerror="window.untrusted = true"><section>沐曦 Token 资源包</section>\r\n'.repeat(5400) +
    '</body></html>';
  const instruction = "改成算力集群页面，保留原模型，新增三个可租用算力卡片。";
  const composer = page.locator("#question .ProseMirror");
  await composer.click();
  await pasteInto(composer, source + instruction);
  const chip = page.locator("#references .textRef");
  await chip.getByText("pasted-1.html").click();
  const preview = page.locator("dialog.textPreview");
  await preview.getByText("下一页").click();
  assert.ok((await preview.locator(".questionExcerpt").textContent()).includes("沐曦 Token"));
  assert.equal(await preview.locator("img,script,section").count(), 0);
  assert.equal(await page.evaluate(() => window.untrusted), undefined);
  await preview.getByText("关闭").click();
  assert.equal(await composer.textContent(), instruction);
  const { sent, refs, uploads, requestSize, prompt } = await submit(html, instruction);
  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(sent[0]).sort(), ["characters","id","kind","title"]);
  assert.equal(sent[0].characters, source.length);
  assert.match(refs[0].file, /^upload-[a-f0-9]{64}\.html$/);
  assert.ok(uploads[0] === source);
  assert.doesNotMatch(prompt, /untrusted|沐曦 Token/);
  assert.ok(requestSize < source.length / 4);
  t.diagnostic("HTML " + source.length + " characters. First model request " + requestSize + " characters including tool schemas.");
  await page.locator("#conversation .textRef").getByText("pasted-1.html").click();
  await preview.getByText("下一页").waitFor();
  assert.equal(await preview.getByText("还原为正文").count(), 0);
  await preview.getByText("关闭").click();
  const later = await send(html, "只使用模拟数据");
  assert.equal(later.refs[0].historyOnly, true);
  assert.equal(later.refs[0].file, refs[0].file);
  assert.ok(later.uploads[0] === source);
  // Compare the same input in a fresh chat, opting into the old inline behavior.
  await page.click("#newChat");
  await pasteInto(composer, source + instruction);
  await chip.getByText("pasted-1.html").click();
  await preview.getByText("还原为正文").click();
  const inline = await submit(html, source.replaceAll("\r\n", "\n") + instruction);
  assert.equal(inline.sent.length, 0);
  assert.ok(inline.requestSize > 10 * requestSize);
  t.diagnostic("Same HTML restored inline. First model request " + inline.requestSize + " characters.");
});

test("8,192 字符的边界、连续粘贴、重试与移除附件不会丢失用户指令", { timeout: 30000 }, async t => {
  const file = { id: randomUUID(), title: "方案", type: "文档", html: "<p>原文</p>" };
  const { page, chips, submit } = await fixture(t, [file]);
  const composer = page.locator("#question .ProseMirror");
  await composer.click();
  const short = "a".repeat(8192);
  await pasteInto(composer, short);
  assert.equal(await chips.count(), 0);
  assert.equal((await composer.textContent()).length, 8192);
  const instruction = "只比较这两份文件";
  await composer.fill(instruction);
  const source = short + "1";
  await page.route("**/api/attachments?*", route => route.fulfill({
    status: 503, json: {error: "模拟断网"},
  }), {times: 1});
  await pasteInto(composer, source);
  const retry = page.getByRole("button", {name: "重试上传"});
  await retry.waitFor();
  await page.click("#askForm .send");
  await page.locator("#toast").getByText(/附件上传失败/).waitFor();
  assert.equal(await composer.textContent(), instruction);
  await retry.click();
  const csv = "model,price\n" + "mock,0\n".repeat(1500);
  const js = "const a = '" + short + "';";
  await pasteInto(composer, csv);
  await pasteInto(composer, js);
  await chips.nth(2).waitFor();
  assert.deepEqual(await chips.locator("button:first-child span:first-of-type").allTextContents(),
    ["pasted-1.txt", "pasted-2.csv", "pasted-3.js"]);
  const [preview] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/text")),
    page.getByText("pasted-3.js", {exact:true}).click(),
  ]);
  assert.match(preview.headers()["content-type"], /^text\/plain/);
  assert.match(preview.headers()["content-security-policy"], /sandbox/);
  await page.locator("dialog.textPreview").getByText("关闭").click();
  const [removed] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/attachments/discard")),
    page.getByRole("button", {name:"移除附件 pasted-3.js"}).click(),
  ]);
  assert.ok(removed.ok());
  assert.equal((await page.request.get(preview.url())).status(), 404);
  const result = await submit(file, instruction);
  assert.deepEqual(result.uploads, [source, csv]);
  assert.equal(result.refs[1].file, result.refs[1].originalFile);
  assert.ok(result.refs.every(r => !r.content && !r.preview));
});

test("同一光标连续粘贴，切换会话后可按原顺序还原，英文窄屏预览保持可操作", { timeout: 30000 }, async t => {
  const file = { id: randomUUID(), title: "来源", type: "文档", html: "<p>正文</p>" };
  const page = await savedWorkspace(t, await launchBrowser(t), file);
  await page.evaluate(() => localStorage.setItem("papersail.language", "en"));
  await page.reload();
  const composer = page.locator("#question .ProseMirror");
  const chips = page.locator("#references .textRef");
  const first = "a".repeat(8200);
  const second = "b".repeat(9300);
  await composer.click();
  await pasteInto(composer, first);
  await pasteInto(composer, second);
  await page.keyboard.insertText("Explain");
  await chips.nth(1).waitFor();
  await page.click("#newChat");
  assert.equal(await chips.count(), 0);
  assert.equal(await composer.textContent(), "");
  await page.locator("#chatTabs [role=tab]").first().click();
  await chips.nth(1).waitFor();
  await page.setViewportSize({ width: 360, height: 750 });
  if (await page.locator("#agent").isHidden()) await page.locator("#assistantToggle").click();
  for (const n of [1, 2]) {
    await page.getByRole("button", {name:"Preview attachment pasted-" + n + ".txt"}).click();
    const dialog = page.locator(".textPreview");
    await dialog.getByRole("button", {name:"Next"}).waitFor();
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await dialog.getByRole("button", {name:"Restore as text"}).click();
  }
  assert.ok((await composer.textContent()) === first + second + "Explain");
  assert.equal(await chips.count(), 0);
});

test("主动还原为正文后，原始 HTML 和末尾输入的请求完整到达模型", { timeout: 30000 }, async t => {
  const html = { id: randomUUID(), title: "资源包.html", type: "交互 HTML", html: "<main>资源包</main>" };
  const { page, submit } = await fixture(t, [html]);
  const source = '<html lang="zh-CN">\n<body>\n' +
    '<section class="card"><a href="?plan=one&amp;lang=zh">购买资源包</a></section>\n'.repeat(1800) +
    '</body>\n</html>';
  const request = "请把购买资源包的入口改为余额充值。";
  const composer = page.locator("#question .ProseMirror");
  await composer.click();
  await pasteInto(composer, source);
  await page.locator("#references .textRef").getByText("pasted-1.html").click();
  await page.locator(".textPreview").getByText("还原为正文").click();
  await page.keyboard.insertText("<!--原型-->");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.insertText(request);
  await submit(html, source + "<!--原型-->\n\n" + request);
  const body = page.locator("#conversation .userTurn .questionBody");
  const preview = await body.textContent();
  assert.ok(preview.includes('<html lang="zh-CN">'));
  assert.ok(preview.length < source.length / 2);
  assert.equal(await body.locator("section, a").count(), 0);
});

test("多文件引用与选区通过 Agent 队列到达模型", { timeout: 60000 }, async t => {
  const doc = { id: randomUUID(), title: "订阅需求", type: "文档",
    html: "<p>退款规则</p><table><tr><td>第一张表</td></tr></table><p>按渠道展示</p>" +
      "<table><tr><td>渠道</td><td>实付</td></tr><tr><td>网页</td><td>725</td></tr></table><p>保留结尾</p>" };
  const book = { id: randomUUID(), title: "订单台账", type: "表格", workbook: { sheets: [
    { id: "orders", name: "订单", cells: { A1: { value: "渠道" }, B1: { value: "金额" }, A2: { value: "网页" },
      B2: { value: 725 }, C2: { formula: "=B2*2" }, D2: { value: "未引用字段" } } },
    { id: "refunds", name: "退款", cells: { A1: { value: "已退" }, B2: { value: 87 } } },
  ] } };
  const html = { id: randomUUID(), title: "退款原型.html", type: "交互 HTML", html: "<button>确认退款</button>" };
  const board = { id: randomUUID(), title: "退款流程", type: "画布", scene: [
    { id: "state", type: "text", text: "待审批", x: 20, y: 20, width: 120, height: 36, version: 1, versionNonce: 4 },
  ] };
  const image = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
  const screenshot = { id: randomUUID(), title: "审批截图", type: "文档",
    html: '<p>截图</p><img src="' + image + '" alt="审批示意" width="80" height="60"><p>结束</p>' };
  const { page, chips, quote, send } = await fixture(t, [doc, book, html, board, screenshot]);
  const editor = page.locator("#editor .ProseMirror");
  const table = editor.locator("table").nth(1);
  const cellTools = page.getByRole("toolbar", { name: "单元格工具" });
  await t.test("目录引用、去重与移除，四种在线文件的引用内容和读取路径", async () => {
    for (const file of [doc, html, book, board, book]) await quote(file);
    assert.equal(await chips.count(), 4);
    await chips.filter({ hasText: board.title }).click();
    assert.equal(await chips.count(), 3);
    await quote(board);
    const { refs, sent } = await send(doc, "对照这些材料说明退款流程");
    const ids = [doc, html, book, board].map(file => file.id);
    assert.deepEqual(sent.map(r => r.id), ids);
    assert.deepEqual(refs.map(r => r.read_online_file.id), ids);
    assert.deepEqual(refs.map(r => r.type), ["document", "html", "spreadsheet", "canvas"]);
    assert.equal(refs[0].content, doc.html);
    assert.equal(refs[1].content, html.html);
    assert.match(refs[2].content, /订单.*退款/);
    assert.match(refs[3].content, /待审批/);
    assert.equal(new Set(refs.map(ref => ref.path)).size, ids.length);
    for (const ref of refs) assert.ok(path.basename(ref.path).startsWith(ref.read_online_file.id + "."));
  });
  await t.test("正文划词工具可替换先前选区，只引用最后一次所选片段", async () => {
    for (const text of ["退款规则", "按渠道展示"]) {
      await editor.getByText(text, { exact: true }).click({clickCount: 3});
      await page.getByRole("toolbar", {name: "选中文字样式"}).getByText("问 Agent").click();
      await chips.filter({hasText: text}).waitFor();
    }
    assert.equal(await chips.count(), 1);
    const { sent, refs } = await send(doc, "解释所选文字");
    assert.equal(sent.length, 1);
    assert.equal(doc.html.slice(sent[0].start, sent[0].end), "按渠道展示");
    assert.equal(refs[0].whole_blocks, true);
    assert.equal(refs[0].fragment, "<p>按渠道展示</p>");
  });
  await t.test("文档单元格与整表提问，第二张表不串到第一张", async () => {
    const value = table.getByText("725", {exact: true});
    await value.click();
    await cellTools.getByText("问 Agent").click();
    await chips.filter({ hasText: "B2" }).waitFor();
    const one = await send(doc, "说明当前单元格的值");
    assert.equal(one.sent[0].tableIndex, 1);
    assert.equal(one.refs[0].table, "T2");
    assert.deepEqual(JSON.parse(one.refs[0].fragment).map(c => [c.address, c.header, c.content]), [["B2", "实付", 725]]);
    await value.hover();
    await page.getByRole("button", { name: "选中全部单元格" }).click();
    await cellTools.getByText("问 Agent").click();
    await chips.filter({ hasText: "A1" }).waitFor();
    const all = await send(doc, "复核整张表");
    assert.equal(all.refs[0].table, "T2");
    assert.deepEqual(JSON.parse(all.refs[0].fragment).map(c => c.address), ["A1", "B1", "A2", "B2"]);
  });
  await t.test("工作簿点选公式、拖选范围、跨 Sheet 同地址，保留独立引用", async () => {
    await page.goto("/qa/" + book.id);
    const ask = page.getByRole("toolbar", { name: "选区工具" }).getByText("问 Agent");
    const cell = address => page.locator('.ss-cell[data-cell="' + address + '"]');
    await cell("C2").click();
    await ask.click();
    await chips.filter({hasText: "C2"}).waitFor();
    await cell("A1").hover();
    await page.mouse.down();
    await cell("B2").hover();
    await page.mouse.up();
    await ask.click();
    await chips.filter({hasText: "A1:B2"}).waitFor();
    await page.getByRole("tab", { name: "退款", exact: true }).click();
    await cell("B2").click();
    await ask.click();
    await chips.filter({hasText: "退款"}).waitFor();
    const {refs, sent} = await send(book, "解释这两张工作表的数值差异");
    assert.deepEqual(sent.map(r => [r.sheet, r.ranges]), [["orders", ["C2","A1:B2"]],["refunds", ["B2"]]]);
    assert.deepEqual(refs.map(r => r.content_version), sent.map(r => r.version));
    assert.deepEqual(refs.map(r => r.sheet_name), ["订单","退款"]);
    assert.deepEqual(refs.map(r => r.cells.find(c => c.address === "B2").content), [725,87]);
    const formula = refs[0].cells.find(c => c.address === "C2");
    assert.equal(formula.content, "=B2*2");
    assert.equal(formula.value, 1450);
    assert.equal(refs[0].cells.length, 5);
  });
  await t.test("HTML 源码选区的起止位置与片段", async () => {
    await page.goto("/qa/" + html.id);
    await page.locator("#sourceMode").click();
    const code = page.locator("#htmlInput");
    await code.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.getByRole("toolbar", {name: "所选源码"}).getByText("问 Agent").click();
    await chips.first().waitFor();
    const {refs} = await send(html, "说明这个按钮的作用");
    assert.equal(refs[0].fragment, html.html);
    assert.deepEqual([refs[0].start, refs[0].end], [0,html.html.length]);
  });
  await t.test("画布会话接收目录拖入的 HTML 和按钮引用的文档", async () => {
    await page.goto("/qa/" + board.id);
    await page.locator("#boardPage .excalidraw").waitFor();
    await quote(doc);
    await page.locator('[data-node="' + html.id + '"]').dragTo(page.locator("#question .ProseMirror"));
    await chips.filter({hasText: html.title}).waitFor();
    const {refs} = await send(board, "核对画布与需求和页面的差异");
    assert.deepEqual(refs.map(r => r.read_online_file.id), [doc.id, html.id]);
    assert.deepEqual(refs.map(r => r.content), [doc.html, html.html]);
  });
  await t.test("文档图片选区对应正确的图像 ID 和模型图片参数", async () => {
    await page.goto("/qa/" + screenshot.id);
    // An unmodified click opens the image viewer instead of keeping the selection.
    await editor.locator("img").click({ modifiers: ["Alt"] });
    await page.getByRole("toolbar", {name: "选中文字样式"}).getByText("问 Agent").click();
    await chips.filter({hasText: "审批示意"}).waitFor();
    const { sent, refs, images } = await send(screenshot, "检查这张图片");
    assert.deepEqual(refs[0].image_ids, sent[0].imageIds);
    assert.ok(refs[0].fragment.includes(sent[0].imageIds[0]));
    assert.deepEqual(images, [image]);
  });
});
