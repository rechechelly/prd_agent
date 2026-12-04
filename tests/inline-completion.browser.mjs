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
    calls.push({ input, images:Array.isArray(content) ? content.slice(1).map(part => part.image_url.url) : [], tools:body.tools });
    const expected = reply;
    reply = undefined;
    if (!expected || req.url !== "/v1/chat/completions") {
      res.writeHead(500).end("Unexpected model request");
      return;
    }
    expected.received.resolve(input);
    await expected.gate;
    res.setHeader("Content-Type", "application/json");
    const {output} = expected;
    const message = {role:"assistant", content:typeof output === "string" ? output : null};
    if (typeof output !== "string") {
      const fileEdit = Array.isArray(output);
      message.tool_calls = [{id:"edit",type:"function",function:{
        name:fileEdit ? "edit_online_file" : "edit_online_table",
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
  const context = await chrome.newContext({ baseURL: origin });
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

test("Document and HTML inline completion in Chromium", { timeout: 60000 }, async t => {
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
  await post("workspace", { revision: 0, data: { docs: [doc, source, costs], folders: [], chats: [], completionEnabled: false } });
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
    assert.ok(input.before.includes("［图片］"));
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
      {cell:"C2",calc:{op:"product",refs:["A2","B2"]}}, {cell:"C3",missing:["B3"]},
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
    await complete(setCells([{cell:"C3",calc:{op:"product",refs:["A3","B3"]}}]));
    await accept(prose);
    const html = await saved(costs.id);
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
  for (const {input, tools} of calls) {
    const names = tools.map(tool => tool.function.name);
    if (input.cellContext) assert.deepEqual(names, ["edit_online_table"]);
    else assert.ok(names.includes("edit_online_file"));
  }
});
