import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const root = new URL("../", import.meta.url);
const { chromium } = createRequire(new URL("server/package.json", root))("playwright-core");
const local = "127.0.0.1";
const image = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const review = "当前只能看到「机器与网络」算力表及后续两张表，充值金额 11500000 与其余月份量级差异明显，建议先补充汇总规则，再出具体续写或修正。";

const edit = (new_text, old_text = "", target = "L1") => [{target, old_text, new_text}];

async function listen(server) {
  server.listen(0, local);
  await once(server, "listening");
  return server.address().port;
}

// Run the actual HTTP route and provider client. Only the external model is substituted.
async function fixture(t) {
  const data = await mkdtemp(path.join(tmpdir(), "xuye-completion-"));
  const calls = [];
  let expectedRequests = 0;
  let reply;
  const model = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const content = body.messages.at(-1).content;
    const input = JSON.parse(Array.isArray(content) ? content[0].text : content);
    calls.push({ input, system:body.messages.find(m => m.role === "system")?.content, images:Array.isArray(content) ? content.slice(1).map(part => part.image_url.url) : [],
      tools:body.tools, choice:body.tool_choice, parallel:body.parallel_tool_calls });
    const expected = reply;
    reply = undefined;
    if (!expected || req.url !== "/v1/chat/completions") {
      res.writeHead(500).end("Unexpected model request");
      return;
    }
    expected.received.resolve(input);
    await expected.gate;
    res.setHeader("Content-Type", "application/json");
    const output = typeof expected.output === "function" ? expected.output(input) : expected.output;
    const message = {role:"assistant", content:typeof output === "string" ? output : null};
    if (typeof output !== "string") {
      const fileEdit = Array.isArray(output);
      message.tool_calls = [{id:"edit",type:"function",function:{
        name:input.blockPath === "source" ? "edit_online_html" : input.cellContext?.sheet ? "edit_online_table" : "edit_online_doc",
        arguments:JSON.stringify({id:input.id,...(fileEdit ? {list:output} : output)}),
      }}];
    }
    res.end(JSON.stringify({choices:[{message, finish_reason:message.tool_calls ? "tool_calls" : "stop"}]}));
  });
  let app, chrome;
  t.after(async () => {
    try {
      await chrome?.close();
      if (app && app.exitCode === null && app.signalCode === null) {
        const stopped = once(app, "exit");
        app.kill();
        await stopped;
      }
    } finally {
      model.closeAllConnections();
      if (model.listening) await new Promise(resolve => model.close(resolve));
      await rm(data, { recursive: true, force: true });
    }
    assert.equal(calls.length, expectedRequests, "Unexpected provider request outside a completion trigger");
  });

  const modelPort = await listen(model);
  const probe = createServer();
  const port = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  const origin = "http://" + local + ":" + port;
  app = spawn(process.execPath, ["server/index.mjs"], {
    cwd: root, stdio: ["ignore", "pipe", "inherit"],
    env: { PATH: process.env.PATH, HOST: local, PORT: String(port),
      XUYE_DATA: data, XUYE_ORIGIN: origin, XUYE_USERNAME: "qa", XUYE_PASSWORD: "local-fixture" },
  });
  await Promise.race([
    once(app.stdout, "data"),
    once(app, "exit").then(([code]) => { throw Error("Workspace exited with code " + code); }),
  ]);
  const executablePath = process.env.XUYE_CHROME || [chromium.executablePath(),
    "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(file => existsSync(file));
  chrome = await chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
  const context = await chrome.newContext({locale: "zh-CN",  baseURL: origin });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  async function post(endpoint, input) {
    const res = await context.request.post("/api/" + endpoint, { data: input });
    assert.ok(res.ok(), await res.text());
  }
  await post("login", { username: "qa", password: "local-fixture" });
  await post("providers/save", { name: "Fixture", base: "http://" + local + ":" + modelPort + "/v1",
    apiKey: "local-fixture", models: ["completion"] });
  return { page, calls, post,
    expect(output, gate) {
      assert.equal(reply, undefined, "Previous expected model request was not received");
      expectedRequests++;
      const received = Promise.withResolvers();
      reply = { output, gate, received };
      return received.promise;
    },
    async saved(id) {
      await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
      const res = await context.request.get("/api/workspace/file", { params: { id } });
      assert.ok(res.ok(), await res.text());
      return (await res.json()).file.html;
    },
  };
}

async function caret(editor, text, offset) {
  // A highlighted source line can contain several DOM text nodes.
  await editor.evaluate((el, { text, offset }) => {
    el.focus();
    const start = el.textContent.indexOf(text);
    if (start < 0) throw Error("Missing caret anchor: " + text);
    const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let remaining = start + offset;
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      if (remaining < node.length || (remaining === node.length && offset > 0)) {
        getSelection().collapse(node, remaining);
        return;
      }
      remaining -= node.length;
    }
    throw Error("Caret offset exceeds editor text");
  }, { text, offset });
}

test("Online file inline completion in Chromium", { timeout: 90000 }, async t => {
  const { page, calls, post, expect, saved } = await fixture(t);
  const first = "现状：仅支持全额还款", second = "二、规则", last = "允许分期。";
  const doc = { id: randomUUID(), title: "含图片的说明", type: "文档",
    html: '<p>' + first + '</p><img src="' + image + '" alt="账单示意" width="20" height="15"><h2>' + second + '</h2><p>' + last + '</p>' };
  const source = { id: randomUUID(), title: "示例.html", type: "交互 HTML",
    html: "<!doctype html>\n<title\n<style>.item { color: greeen; } .item { display: block; }</style>" };
  const costs = { id: randomUUID(), title: "金额计算", type: "文档", html: "<p>金额 = 单价 × 数量。保留已填数字。</p>" +
    "<table><tr><th>单价</th><th>数量</th><th>金额</th></tr>" +
    "<tr><td>8</td><td>3</td><td></td></tr><tr><td>10</td><td></td><td></td></tr>" +
    "<tr><td>100</td><td>2</td><td>11500000</td></tr></table>" };
  const report = { id:randomUUID(), title:"周报", type:"文档", html:"<p>本周销量如下。</p>" +
    "<table><tr><th>商品</th><th>数量</th><th>单价</th><th>金额</th></tr>" +
    "<tr><td>甲</td><td>3</td><td>7</td><td></td></tr><tr><td></td><td>2</td><td>4</td><td></td></tr></table><p>待总结。</p>" };
  const sheet = { id:"sales", name:"本周", cells:{A1:{value:"商品"},B1:{value:"数量"},C1:{value:"单价"},D1:{value:"金额"},
    A2:{value:"甲"},B2:{value:3},C2:{value:7},B3:{value:2},C3:{value:4}} };
  const book = { id:randomUUID(), title:"销售", type:"表格", workbook:{sheets:[sheet]} };
  const billSheet = { id:"bills",name:"账单",cells:{A7:{value:"总计"},E1:{value:"账单金额"},
    E2:{value:4219.62},E3:{value:66291.1},E4:{value:66348.9},E5:{value:9760.39},E6:{value:0}} };
  const bills = { id:randomUUID(),title:"工作簿账单",type:"表格",workbook:{sheets:[billSheet,sheet]} };
  const thumbnail = '<img src="' + image + '" alt="验收截图">';
  const metricTable = '<table><tr><th>项目</th><th>金额</th></tr><tr><td>甲</td><td>8</td></tr></table>';
  const totals = { id:randomUUID(), title:"连续账单", type:"文档", html:metricTable +
    "<table><tr><th>供应商</th><th>月份</th><th>充值金额</th><th>付款金额</th><th>账单金额</th><th>状态</th></tr>" +
    [4219.62,66291.1,66348.9,9760.39,0].map((n,i) =>
      `<tr><td>甲</td><td>2026-0${i+2}</td><td>0</td><td>${n}</td><td>${n}</td><td>已结算</td></tr>`).join("") +
    "<tr><td>总计</td><td></td><td></td><td></td><td></td><td></td></tr></table>" + metricTable };
  const mixed = { id:randomUUID(), title:"图文混排", type:"文档", html:"<p>经营简报。</p>" +
    thumbnail.repeat(2) + metricTable.repeat(2) + thumbnail + metricTable + thumbnail + "<p>销售额下降说明增长。</p>" };
  const goal = "同一台设备只能登记一次";
  const sections = {id:randomUUID(), title:"设备登记", type:"文档", html:
    "<h2>1. 目标</h2>" + thumbnail + "<ol><li><p>选择设备</p></li><li><p>检查状态</p></li><li><p>" +
    goal + "</p></li></ol><h2>2. 登记表</h2>" + thumbnail.repeat(2) +
    "<p>弹框说明</p><ol><li><p>设备厂商</p></li><li><p>设备型号</p></li><li><p>设备编号</p></li></ol>"};
  await post("workspace", { revision: 0, data: { docs: [doc, source, costs, report, book, mixed, totals, bills, sections], folders: [], chats: [], completionEnabled: false } });
  const prose = page.getByRole("textbox", { name: "文档正文" });
  const code = page.locator("#htmlInput");
  const toggle = page.locator("#completionToggle");
  async function doubleTab() {
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
  }
  async function complete(output, trigger = doubleTab, expectedStatus = 200) {
    const before = calls.length;
    const modelInput = expect(output);
    const response = page.waitForResponse(r => r.url().endsWith("/api/agent") && r.request().method() === "POST");
    await trigger();
    const res = await response;
    assert.equal(calls.length, before + 1, "Each trigger sends exactly one provider request, including failures");
    const {system, tools} = calls.at(-1);
    assert.ok(system);
    assert.doesNotMatch(system + JSON.stringify(tools), /\p{Script=Han}/u);
    assert.equal(res.status(), expectedStatus, await res.text());
    return { result: await res.json(), input: await modelInput, trigger: res.request().postDataJSON().trigger };
  }
  async function accept(editor) {
    const added = editor.locator(".completionAddition").first();
    await added.waitFor();
    await page.keyboard.press("Tab");
    await added.waitFor({ state: "detached" });
  }
  async function noPreview(editor, result) {
    assert.deepEqual(result.changes ?? [], []);
    assert.deepEqual(result.tables ?? [], []);
    assert.equal(result.advice, undefined);
    await page.locator(".completionPending").waitFor({ state:"detached" });
    assert.equal(await editor.locator("[data-inline-delta]").count(), 0);
    assert.doesNotMatch(await toggle.textContent(), /Tab 采纳/);
  }
  async function checkDocument(expected) {
    const html = await saved(doc.id);
    const nodes = await page.evaluate(html => {
      const body = new DOMParser().parseFromString(html, "text/html").body;
      const img = body.querySelector("img");
      return { blocks: [...body.children].map(el => [el.localName, el.textContent]),
        strong: body.querySelector("strong")?.textContent,
        image: ["src", "alt", "width", "height"].map(attr => img?.getAttribute(attr)) };
    }, html);
    assert.deepEqual(nodes.blocks, expected);
    assert.equal(nodes.strong, "变更点");
    assert.deepEqual(nodes.image, [image, "账单示意", "20", "15"]);
  }
  const beforeImage = [["p", first + "。"], ["p", "变更点：支持分期。"], ["img", ""], ["h2", second]];

  await t.test("manual Markdown at paragraph end before an image with auto off", async () => {
    await page.goto("/qa/" + doc.id);
    await prose.getByText(first, { exact: true }).waitFor();
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    await caret(prose, first, first.length);
    await page.keyboard.insertText("。");
    // The workspace save debounce is longer than the autocomplete debounce.
    assert.ok((await saved(doc.id)).includes(first + "。"));
    assert.equal(calls.length, 0);
    const { input, trigger } = await complete(edit("\n\n**变更点**：支持分期。"));
    assert.equal(trigger, "manual");
    assert.ok(input.before.endsWith(first + "。"));
    assert.equal(input.after, "");
    assert.equal(input.boundary, "image");
    assert.deepEqual(calls.at(-1).images, [image]);
    assert.ok(!JSON.stringify(input).includes(image));
    await accept(prose);
    await checkDocument([...beforeImage, ["p", last]]);
  });

  await t.test("keep the image boundary and leave prose untouched on invalid, empty or advice-only replies", async () => {
    await caret(prose, "支持分期。", "支持分期。".length);
    const before = await saved(doc.id);
    await noPreview(prose, (await complete(edit("另一个标题", second), doubleTab, 502)).result);
    await noPreview(prose, (await complete([])).result);
    await noPreview(prose, (await complete(review, doubleTab, 502)).result);
    await noPreview(prose, (await complete(edit(review))).result);
    assert.equal(await page.getByText(review, {exact:true}).count(), 0);
    assert.equal(await saved(doc.id), before);
  });

  await t.test("auto completion after the image; send image as a separate model input", async () => {
    await toggle.click();
    await caret(prose, last, last.length);
    const { input, trigger } = await complete(edit("建议在月底核对账单。"), () => page.keyboard.insertText("另："));
    assert.equal(trigger, "auto");
    assert.ok(!input.before.includes("[Image]"));
    assert.deepEqual(input.structure.mediaBefore, ["image"]);
    assert.deepEqual(calls.at(-1).images, [image]);
    assert.ok(!JSON.stringify(input).includes(image));
    await accept(prose);
    await checkDocument([...beforeImage, ["p", last + "另：建议在月底核对账单。"]]);
    await toggle.click();
    await saved(doc.id);
  });

  await t.test("paragraph start insertion and a mid-paragraph correction after Chinese IME commit", async () => {
    await prose.getByText(first + "。", { exact: true }).click();
    await page.keyboard.press("Home");
    const start = await complete(edit("1. 【旧版】"));
    assert.equal(start.input.cursorAt, "start", JSON.stringify(start.input));
    assert.equal(start.input.before, "");
    await accept(prose);
    assert.ok((await saved(doc.id)).includes("【旧版】" + first + "。"));

    await toggle.click();
    await prose.getByText("【旧版】" + first + "。", { exact: true }).click();
    await caret(prose, "全额还款", 0);
    const ime = await page.context().newCDPSession(page);
    try {
      const correction = await complete(edit("期还款", "全额还款"), async () => {
        const count = calls.length;
        await ime.send("Input.imeSetComposition", { text: "an", selectionStart: 2, selectionEnd: 2 });
        await page.waitForTimeout(500); // Hold preedit beyond the automatic completion debounce.
        assert.equal(calls.length, count, "Uncommitted IME input must not trigger completion");
        await ime.send("Input.insertText", { text: "按" });
      });
      assert.equal(correction.trigger, "auto");
      assert.equal(correction.input.cursorAt, "middle");
      assert.ok(correction.input.before.endsWith("按"));
      assert.ok(correction.input.editableAfter.startsWith("全额还款。"));
      await accept(prose);
      await checkDocument([["p", "【旧版】现状：仅支持按期还款。"], ...beforeImage.slice(1), ["p", last + "另：建议在月底核对账单。"]]);
    } finally {
      await ime.detach();
    }
    await toggle.click();
    await saved(doc.id);
  });

  let html = source.html;
  await t.test("complete an unfinished HTML tag at the caret in Raw Text", async () => {
    await page.goto("/qa/" + source.id);
    await page.locator("#sourceMode").click();
    await code.waitFor();
    await caret(code, "<title", 6);
    const { input, trigger } = await complete(edit(">测试</title>"));
    assert.equal(trigger, "manual");
    assert.equal(input.codeLanguage, "html");
    assert.equal(input.blockPath, "source");
    assert.ok(input.before.endsWith("<title"));
    assert.ok(input.after.startsWith("\n<style>"));
    await accept(code);
    html = html.replace("<title", "<title>测试</title>");
    assert.equal(await saved(source.id), html);
  });

  await t.test("insert at the start of the first source line and at the end of the file", async () => {
    await caret(code, "<!doctype", 0);
    const opening = "<!-- 示例 -->\n";
    const start = await complete(edit(opening));
    assert.equal(start.input.cursorAt, "start");
    assert.equal(start.input.before, "");
    await accept(code);
    html = opening + html;
    assert.equal(await saved(source.id), html);

    await caret(code, "</style>", "</style>".length);
    const closing = "\n<main></main>";
    const end = await complete(edit(closing));
    assert.equal(end.input.cursorAt, "end");
    assert.equal(end.input.atFileEnd, true);
    assert.equal(end.input.after, "");
    await accept(code);
    html += closing;
    assert.equal(await saved(source.id), html);
  });

  await t.test("reject a duplicate source anchor, then apply a unique correction after typing", async () => {
    await caret(code, ".item", 0);
    const bad = await complete(edit(".card", ".item"), doubleTab, 502);
    await noPreview(code, bad.result);
    await noPreview(code, (await complete("请确认选择器的用途。", doubleTab, 502)).result);
    assert.equal(await saved(source.id), html);
    await toggle.click();
    await caret(code, "greeen", 0);
    const fix = await complete(edit("green", "greeen"),
      () => page.keyboard.insertText(" "));
    assert.equal(fix.trigger, "auto");
    await accept(code);
    html = html.replace("greeen", " green");
    assert.equal(await saved(source.id), html);
  });

  await t.test("cancel an outstanding suggestion when the caret moves", async () => {
    await caret(code, "color", 2);
    const release = Promise.withResolvers();
    const arrived = expect(edit("STALE"), release.promise);
    const cancelled = page.waitForEvent("requestfailed", req => req.url().endsWith("/api/agent"));
    try {
      await doubleTab();
      await arrived;
      await page.keyboard.press("ArrowRight");
      await cancelled;
    } finally {
      release.resolve();
    }
    assert.equal(await code.locator(".completionAddition").count(), 0);
    assert.equal(await saved(source.id), html);
  });
  await t.test("only preview applicable table edits, cancel them with Esc or accept the batch with one Tab", async () => {
    await page.goto("/qa/" + costs.id);
    const rows = prose.locator("table tr");
    const cell = (row, col) => rows.nth(row-1).locator("th,td").nth(col-1);
    await cell(4,3).waitFor();
    if (await toggle.getAttribute("aria-pressed") === "true") await toggle.click();
    await cell(2,3).click();
    const original = await saved(costs.id);
    await noPreview(prose, (await complete(review, doubleTab, 502)).result);
    const setCells = cells => ({operations:[{op:"set_cells",table:"T1",cells}]});
    const fill = setCells([
      {cell:"C2",value:24}, {cell:"C3",missing:["B3"]},
    ]);
    await complete(fill);
    const additions = prose.locator(".completionAddition");
    await additions.first().waitFor();
    assert.deepEqual(await additions.allTextContents(), ["24", "数据缺失"]);
    assert.equal(await page.getByText(review, {exact:true}).count(), 0);
    await page.keyboard.press("Escape");
    await additions.first().waitFor({state:"detached"});
    assert.equal(await saved(costs.id), original);

    await complete(fill);
    await accept(prose);
    assert.equal(await cell(2,3).textContent(), "24");
    assert.equal(await cell(3,3).textContent(), "数据缺失");
    await cell(3,2).click();
    await page.keyboard.insertText("4");
    await cell(3,3).click();
    await complete(setCells([{cell:"C3",formula:"=A3*B3"}]));
    await accept(prose);
    const html = await saved(costs.id);
    assert.ok(html.includes('data-formula="=A3*B3"'));
    const amounts = await page.evaluate(html => [...new DOMParser().parseFromString(html, "text/html")
      .querySelectorAll("tr td:last-child")].map(el => el.textContent), html);
    assert.deepEqual(amounts, ["24", "40", "11500000"]);
    await cell(4,3).click();
    await noPreview(prose, (await complete(edit(review, "", "pAfter"), doubleTab, 502)).result);
    assert.equal(await saved(costs.id), html);
    assert.ok(!html.includes(review));

    await toggle.click();
    const rule = "保留已填数字。";
    await caret(prose, rule, rule.length);
    const auto = await complete(review, () => page.keyboard.insertText(" "), 502);
    assert.equal(auto.trigger, "auto");
    await noPreview(prose, auto.result);
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    assert.ok(!(await saved(costs.id)).includes(review));
  });
  await t.test("complete E7 in the middle table even when the model totals the whole row", async () => {
    await page.goto("/qa/" + totals.id);
    const tables = prose.locator("table");
    const row = tables.nth(1).locator("tr").last().locator("td");
    const cell = row.nth(4);
    await cell.waitFor();
    if (await toggle.getAttribute("aria-pressed") === "true") await toggle.click();
    await cell.click();
    const formula = "=SUM(E2:E6)";
    const {input, result} = await complete({operations:[{op:"set_cells",table:"T2",cells:[
      {cell:"D7",formula:"=SUM(D2:D6)"},{cell:"E7",formula},{cell:"E8",value:99},
    ]}]});
    assert.equal(input.cellContext.cursor,"E7");
    assert.deepEqual(input.cellContext.writableRanges,["E7:F7"]);
    assert.equal(input.cellContext.writable.left,5);
    assert.deepEqual(result.cellEdits,[{target:"E7",old_text:"",formula}]);
    await cell.locator(".completionAddition").waitFor();
    await page.keyboard.press("Escape");
    await cell.locator(".completionAddition").waitFor({state:"detached"});
    assert.equal(await cell.textContent(),"");
    await noPreview(prose,(await complete({operations:[{op:"set_cells",table:"T3",cells:[{cell:"E7",formula}]}]},doubleTab,502)).result);
    await page.keyboard.insertText("\u00a0");
    await complete({operations:[{op:"fill_range",table:"T2",range:"C7:E7",formula:"=SUM(C2:C6)",only_empty:true}]});
    await accept(prose);
    assert.equal(await cell.getAttribute("data-formula"),formula);
    assert.deepEqual(await row.allTextContents(),["总计","","","","146620.01",""]);
    assert.equal(await tables.count(),3);
    assert.equal(await tables.locator("[data-formula]").count(),1);
    assert.ok((await saved(totals.id)).includes(formula));
  });
  await t.test("from C2 in a document table preview the right column and the next row, protecting the prefix", async () => {
    await page.goto("/qa/" + report.id);
    const rows = prose.locator("table tr");
    const focus = rows.nth(1).locator("td").nth(2);
    await focus.waitFor();
    if (await toggle.getAttribute("aria-pressed") === "true") await toggle.click();
    await caret(prose,"7",1);
    const setCells = cells => ({operations:[{op:"set_cells",table:"T1",cells}]});
    await noPreview(prose,(await complete(setCells([{cell:"D2",value:99},{cell:"B2",value:99}]), doubleTab, 502)).result);
    const {input} = await complete({operations:[
      {op:"fill_range",table:"T1",range:"D2:D3",formula:"=B2*C2"},
      {op:"set_cells",table:"T1",cells:[{cell:"A3",value:"乙"}]},
    ]});
    assert.equal(input.cellContext.cursor,"C2");
    assert.deepEqual(input.cellContext.writableRanges,["C2:D2","A3:D3"]);
    assert.equal(input.cellContext.cells.D1.value,"金额");
    assert.ok(!JSON.stringify(input).includes("待总结"));
    await accept(prose);
    assert.deepEqual(await rows.nth(1).locator("td").allTextContents(),["甲","3","7","21"]);
    assert.deepEqual(await rows.nth(2).locator("td").allTextContents(),["乙","2","4","8"]);
    assert.equal(await rows.nth(2).locator("td").last().getAttribute("data-formula"),"=B3*C3");
  });
  await t.test("from prose generate a Markdown table and edit a later paragraph with one file tool call", async () => {
    await caret(prose,"本周销量如下。","本周销量如下。".length);
    const {input} = await complete([
      ...edit("\n\n| 分类 | 金额 |\n| --- | --- |\n| 合计 | 29 |","","p1"),
      ...edit("两项合计 29 元。","待总结。","pAfter"),
    ]);
    assert.equal(input.table.cells.D2,"21");
    await accept(prose);
    assert.equal(await prose.locator("table").count(),2);
    assert.equal(await prose.locator("table").first().locator("tr").last().innerText().then(s=>s.replace(/\s+/g,"")),"合计29");
    assert.ok((await saved(report.id)).includes("两项合计 29 元。"));
  });
  await t.test("on the active worksheet keep cells before C2 and accept a sparse forward batch", async () => {
    await page.goto("/qa/"+book.id);
    const grid=page.locator(".ss-grid");
    const at=key=>grid.locator('[data-cell="'+key+'"]');
    await at("C2").click();
    const changes = {operations:[
      {op:"fill_range",sheet:"sales",range:"D2:D3",formula:"=B2*C2"},
      {op:"set_cells",sheet:"sales",cells:[{cell:"A3",value:"乙"},{cell:"C99999",value:"远端"}]},
    ]};
    await complete({operations:[...changes.operations,{op:"set_cells",sheet:"sales",cells:[{cell:"B2",value:99}]}]},doubleTab,502);
    assert.equal(await grid.locator(".ss-proposed").count(),0);
    const {input} = await complete(changes);
    assert.equal(input.cellContext.cursor,"C2");
    assert.equal(input.cellContext.cells.D1.value,"金额");
    await at("D2").locator("ins").waitFor();
    await page.keyboard.press("Escape");
    await at("D2").locator("ins").waitFor({state:"detached"});
    assert.equal(await at("D2").textContent(),"");
    await complete(changes);
    await at("D2").locator("ins").waitFor();
    await page.keyboard.press("Tab");
    await at("D2").locator("ins").waitFor({state:"detached"});
    assert.equal(await at("D2").textContent(),"21");
    assert.equal(await at("A3").textContent(),"乙");
    assert.equal(await at("B2").textContent(),"3");
    await saved(book.id);
    const res=await page.context().request.get("/api/workspace/file",{params:{id:book.id}});
    const cells=(await res.json()).file.workbook.sheets[0].cells;
    assert.equal(cells.C99999.value,"远端");
    assert.equal(cells.D3.formula,"=B3*C3");
  });
  await t.test("worksheet E7 keeps cursor totals, clips to the selection and protects other sheets", async () => {
    await page.goto("/qa/"+bills.id);
    const grid = page.locator(".ss-grid");
    const at = key => grid.locator('[data-cell="'+key+'"]');
    const set = (...cells) => ({op:"set_cells",sheet:"bills",cells});
    const total = {cell:"E7",formula:"=SUM(E2:E6)"};
    const before = {cell:"D7",value:100};
    const below = {cell:"E8",value:200};
    await at("E7").click();
    const {input,result} = await complete({operations:[set(before,total,below)]});
    assert.deepEqual(input.cellContext.writableRanges,["E7:XFD7","A8:XFD1048576"]);
    assert.deepEqual(result.cellEdits.map(edit => edit.address),["E7","E8"]);
    await at("E7").locator("ins").waitFor();
    assert.equal(await at("D7").textContent(),"");
    await page.keyboard.press("Escape");
    await at("E7").locator("ins").waitFor({state:"detached"});
    assert.equal(await at("E7").textContent(),"");
    for (const operations of [[set(before)],[set(total,total)],[set(total),{...set(total),sheet:"sales"}]]) {
      await complete({operations},doubleTab,502);
      assert.equal(await grid.locator(".ss-proposed").count(),0);
    }
    await page.keyboard.press("Shift+ArrowRight");
    const selected = await complete({operations:[set(before,total,below)]});
    assert.deepEqual(selected.input.cellContext.writableRanges,["E7:F7"]);
    assert.deepEqual(selected.result.cellEdits.map(edit => edit.address),["E7"]);
    await at("E7").locator("ins").waitFor();
    await page.keyboard.press("Escape");
    await at("E7").locator("ins").waitFor({state:"detached"});
    const {result:clipped} = await complete({operations:[
      {op:"fill_range",sheet:"bills",range:"C7:E8",formula:"=SUM(C2:C6)",only_empty:true}
    ]});
    assert.deepEqual(clipped.fills,[{range:"E7",formula:total.formula,only_empty:true}]);
    await at("E7").locator("ins").waitFor();
    await page.keyboard.press("Tab");
    await at("E7").locator("ins").waitFor({state:"detached"});
    assert.equal(await at("E7").textContent(),"146620.01");
    await saved(bills.id);
    const response = await page.request.get("/api/workspace/file",{params:{id:bills.id}});
    const [active,other] = (await response.json()).file.workbook.sheets;
    assert.deepEqual(active.cells,{...billSheet.cells,E7:{formula:total.formula}});
    assert.deepEqual(other.cells,sheet.cells);
  });
  await t.test("correct prose beyond consecutive images and tables while preserving each embedded object", async () => {
    await page.goto("/qa/"+mixed.id);
    await prose.getByText("经营简报。").waitFor();
    await caret(prose,"经营简报。",5);
    let summaryKey;
    const {input} = await complete(context => {
      summaryKey = context.targets.find(t => t.text === "销售额下降说明增长。")?.key;
      return edit("销售额下降说明收入减少。","销售额下降说明增长。",summaryKey);
    });
    assert.ok(summaryKey);
    assert.deepEqual(input.tables.map(t => t.id),["T1","T2","T3"]);
    assert.deepEqual(calls.at(-1).images,[image]);
    await accept(prose);
    const html = await saved(mixed.id);
    assert.ok(html.includes("销售额下降说明收入减少。"));
    assert.equal(html.match(/<img\b/g)?.length,4);
    assert.equal(html.match(/<table\b/g)?.length,3);
  });
  await t.test("列表末尾识别下一节，拦截复述并保留正常编辑和媒体", async () => {
    await page.goto("/qa/"+sections.id);
    await prose.getByText(goal).waitFor();
    await caret(prose,goal,goal.length);
    const original = await saved(sections.id);
    const {input,result} = await complete(edit("2. 登记表\n[Image] [Image]\n弹框说明\n- 设备厂商\n- 设备型号"));
    assert.equal(input.structure.itemIndex,3);
    assert.equal(input.structure.currentHeading,"1. 目标");
    assert.equal(input.structure.nextHeading,"2. 登记表");
    assert.equal(input.structure.atSectionEnd,true);
    assert.deepEqual(input.structure.mediaAfter,["image","image"]);
    assert.equal(input.recentEdits,undefined);
    assert.match(input.after,/弹框说明/);
    assert.doesNotMatch(input.after,/\[Image\]/);
    await noPreview(prose,result);
    await noPreview(prose,(await complete(edit("## 2. 登记表"))).result);
    assert.equal(await saved(sections.id),original);
    await complete(edit("。"));
    await accept(prose);
    const html = await saved(sections.id);
    assert.ok(html.includes(goal+"。"));
    assert.equal(html.match(/<img\b/g)?.length,3);
    assert.equal(html.match(/2\. 登记表/g)?.length,1);
  });
  await t.test("连续编辑保留字段规律，双 Tab 换一版不会重复，取消后可以重新请求", async () => {
    const suffix = "：自动带出，不可修改。";
    for (const field of ["设备厂商","设备型号"]) {
      await caret(prose,field,field.length);
      await page.keyboard.insertText(suffix);
    }
    await caret(prose,"设备编号",4);
    const {input} = await complete(edit("设备编号"+suffix));
    assert.deepEqual(input.recentEdits, ["设备厂商","设备型号"].map(before=>({before,after:before+suffix})));
    const added = prose.locator(".completionAddition");
    await added.waitFor();
    assert.equal(await added.textContent(),suffix);
    const again = await complete(edit(suffix));
    assert.ok(again.input.previousSuggestion);
    await added.waitFor({state:"detached"});
    assert.equal(await page.locator("#completionToggle").textContent(),"暂无可采纳的补全");
    await complete(edit("：只读。"));
    await added.waitFor();
    await page.keyboard.press("Escape");
    await added.waitFor({state:"detached"});
    await complete(edit("：只读。"));
    await accept(prose);
    assert.ok((await saved(sections.id)).includes("设备编号：只读。"));
  });
  await t.test("删除的句子留在本地，原位置不直接恢复它", async () => {
    const text = "设备编号：只读。";
    await caret(prose,text,text.length);
    await prose.evaluate(() => {
      const s = getSelection();
      s.extend(s.anchorNode,s.anchorOffset-4);
    });
    await page.keyboard.press("Backspace");
    const {input} = await complete(edit("：只读。"));
    assert.deepEqual(input.recentEdits.at(-1),{deleted:true,after:"设备编号"});
    assert.ok(!JSON.stringify(input).includes("设备编号：只读。"));
    await prose.locator(".completionPending").waitFor({state:"detached"});
    assert.equal(await prose.locator(".completionAddition").count(),0);
    await complete(edit("：必填。"));
    await accept(prose);
    assert.ok((await saved(sections.id)).includes("设备编号：必填。"));
  });
  for (const {input, tools, choice, parallel, system} of calls) {
    const names = tools.map(tool => tool.function.name);
    const expected = input.id === source.id ? "edit_online_html" :
      [book.id, bills.id].includes(input.id) ? "edit_online_table" : "edit_online_doc";
    assert.deepEqual(names, [expected]);
    assert.ok(system.includes("Call " + expected + " "));
    assert.equal(choice,"required");
    assert.equal(parallel,false);
  }
});

test("长 HTML 补全在截断后仍识别脚本，保留右移运算符和光标外的代码", async t => {
  const {page,post,expect,saved,calls} = await fixture(t);
  const html = "<!doctype html><script>/* hidden-prefix " + "x".repeat(3800) +
    " */\nfunction ok(a,b,x){return (a<b>1))}</script>";
  const file = {id:randomUUID(),title:"demo.html",type:"交互 HTML",html};
  await post("workspace",{revision:0,data:{docs:[file],folders:[],chats:[],completionEnabled:false}});
  await page.goto("/qa/"+file.id);
  await page.locator("#sourceMode").click();
  const code = page.locator("#htmlInput");
  await code.waitFor();
  await caret(code,"a<b",3);
  const request = expect(edit(" && (x>"));
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const input = await request;
  assert.deepEqual(calls.at(-1).tools.map(tool => tool.function.name), ["edit_online_html"]);
  assert.match(calls.at(-1).system,/JavaScript expression/);
  assert.doesNotMatch(JSON.stringify(input),/hidden-prefix/);
  assert.equal(input.before.length,3500);
  const mark = code.locator(".completionAddition").first();
  await mark.waitFor();
  await page.keyboard.press("Tab");
  await mark.waitFor({state:"detached"});
  assert.equal(await saved(file.id),html.replace("a<b>1", "a<b && (x>>1"));
});
