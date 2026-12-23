import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";
import { mockCompletionProvider, savedDocument } from "./completion-provider.mjs";

const image = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const start = line => line.click({ position: { x: 1, y: 10 } });
const left = async line => (await line.boundingBox()).x;
const markerStyles = items => items.evaluateAll(rows => rows.map(row => getComputedStyle(row).listStyleType));

test("文档行首独立缩进，不依赖上一项，也不触发双 Tab 补全", async t => {
  const browser = await launchBrowser(t);
  const page = await savedWorkspace(t, browser);
  const doc = {
    id: randomUUID(), type: "文档", title: "缩进验收",
    html: '<ul><li>需求</li><li>筛选条件</li><li>结果</li></ul>' +
      '<ol start="5"><li>登录</li><li>选择模型</li><li>调用</li></ol>' +
      '<img src="' + image + '" alt="模型选择" data-prd-shot="007" width="96" height="48"><p>正文</p>',
  };
  const { calls, complete } = await mockCompletionProvider(t, page, [doc]);
  const editor = page.locator("#editor .tiptap");
  const press = key => page.keyboard.press(key);
  const offsets = list => list.locator(":scope > li > p").evaluateAll(lines =>
    lines.map(line => Math.round(line.getBoundingClientRect().left - lines[0].parentElement.parentElement.getBoundingClientRect().left)));

  for (const tag of ["ul", "ol"]) await t.test(tag + " 首项、跳级、撤销和回退互不干扰", async () => {
    const list = editor.locator(tag);
    const lines = list.locator("li > p");
    const marker = await lines.nth(1).boundingBox();
    await page.mouse.click(marker.x - 13, marker.y + marker.height / 2);
    const [base] = await offsets(list);
    await press("Tab");
    const step = (await offsets(list))[1] - base;
    assert.ok(step > 0);
    await press("Tab");
    await press("Tab");
    assert.deepEqual(await offsets(list), [base, base + step * 3, base]);
    await press("ControlOrMeta+z");
    assert.deepEqual(await offsets(list), [base, base + step * 2, base]);
    await press("ControlOrMeta+Shift+z");
    await start(lines.first());
    await press("Tab");
    await press("Tab");
    assert.deepEqual(await offsets(list), [base + step * 2, base + step * 3, base]);
    await start(lines.nth(1));
    await press("Shift+Tab");
    await press("Shift+Tab");
    assert.deepEqual(await offsets(list), [base + step * 2, base + step, base]);
    await press("End");
    await press("Enter");
    assert.deepEqual(await offsets(list), [base + step * 2, base + step, base + step, base]);
    await press("Shift+Tab");
    await press("Shift+Tab");
    assert.deepEqual(await offsets(list), [base + step * 2, base + step, base, base]);
    await press("Tab");
    await press("Tab");
    await press("Tab");
    await page.keyboard.insertText("新条目");
    assert.equal(await lines.nth(2).textContent(), "新条目");
    assert.deepEqual(await offsets(list), [base + step * 2, base + step, base + step * 3, base]);
    assert.equal(await list.locator("ul, ol").count(), 0);
  });

  const picture = editor.locator("img");
  await t.test("单击选图，图片与缩放手柄一起移动，双击预览", async () => {
    const before = await picture.boundingBox();
    await picture.click();
    await press("Tab");
    await press("Tab");
    const after = await picture.boundingBox();
    assert.ok(after.x > before.x);
    assert.equal(after.width, before.width);
    assert.equal(after.height, before.height);
    assert.equal(await left(editor.locator("[data-resize-wrapper]")), after.x);
    await press("Shift+Tab");
    assert.equal(await left(picture), (before.x + after.x) / 2);
    await picture.dblclick();
    await page.locator("#imageViewer[open]").waitFor();
    await press("Escape");
  });

  await t.test("保存、重开和访客分享保留缩进、起始编号与截图标记", async () => {
    const html = await savedDocument(page, doc.id);
    assert.match(html, /<img [^>]*data-prd-shot="007"/);
    assert.doesNotMatch(html, /list-style-type|<li\b[^>]*\bvalue=/);
    assert.equal(calls.length, 0);
    await page.reload();
    await picture.waitFor();
    const share = await page.request.post("/api/share", { data: { doc: doc.id, enabled: true } });
    assert.ok(share.ok(), await share.text());
    const guest = await browser.newPage();
    t.after(() => guest.close());
    await guest.goto((await share.json()).url);
    for (const body of [editor, guest.frameLocator("#view").locator("body")]) {
      await body.locator("img").waitFor();
      assert.equal(await body.locator("ol").getAttribute("start"), "5");
      assert.deepEqual(await markerStyles(body.locator("ul > li")), ["square", "circle", "disc", "disc"]);
      assert.deepEqual(await markerStyles(body.locator("ol > li")), ["lower-roman", "lower-alpha", "decimal", "decimal"]);
      assert.deepEqual(await body.locator("ol > li").evaluateAll(rows => rows.map(row => row.value)), [1, 1, 1, 5]);
      assert.ok(await body.locator("li").evaluateAll(items =>
        items.every(item => getComputedStyle(item, "::marker").color === "rgb(0, 0, 0)")));
      for (const tag of ["ul", "ol"]) {
        const [a, b, c, d] = await offsets(body.locator(tag));
        assert.ok(c > a && a > b && b > d);
      }
      assert.ok(await left(body.locator("img")) > await left(body.getByText("正文", { exact: true })));
    }
  });

  await t.test("列表文字末尾双 Tab 仍可补全并采纳", async () => {
    const line = editor.locator("ul > li > p").first();
    await start(line);
    await press("End");
    await complete(input => [{ target: input.cursor.target, old_text: "", new_text: "说明" }]);
    const suggestion = editor.locator(".completionAddition").first();
    await suggestion.waitFor();
    await press("Tab");
    await suggestion.waitFor({ state: "detached" });
    assert.equal(await line.textContent(), "需求说明");
    assert.equal(await editor.locator("ul > li").first().getAttribute("data-indent"), "2");
  });
});

test("原有嵌套列表各自缩进，宽图缩进后仍在正文范围内", async t => {
  const doc = {
    id: randomUUID(), type: "文档", title: "已有层级",
    html: '<ol><li>一级<ul><li>子项</li></ul></li><li>同级</li></ol>' +
      '<img src="' + image + '" alt="大图" width="1400"><p>下文</p>',
  };
  const page = await savedWorkspace(t, await launchBrowser(t), doc, { completionEnabled: true });
  const editor = page.locator("#editor .tiptap");
  const parent = editor.getByText("一级", { exact: true });
  const child = editor.getByText("子项", { exact: true });
  const childItem = editor.locator("ul > li");
  const initial = await left(child);
  await start(parent);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.equal(await left(child), initial);
  assert.deepEqual(await markerStyles(childItem), ["circle"]);
  await start(child);
  await page.keyboard.press("Tab");
  assert.ok(await left(child) > initial);
  assert.deepEqual(await markerStyles(childItem), ["square"]);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await left(child), initial);
  assert.deepEqual(await markerStyles(childItem), ["circle"]);
  const img = editor.locator("img");
  await img.click();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const bounds = await editor.boundingBox();
  const box = await img.boundingBox();
  assert.ok(box.x > bounds.x && box.x + box.width <= bounds.x + bounds.width + 1);
  await savedDocument(page, doc.id);
  await page.reload();
  assert.equal(await left(child), initial);
  assert.equal(await left(img), box.x);
});

test("有序与无序列表按可见层级循环，回到外层接续编号", async t => {
  const items = "<li>一级</li><li>二级</li><li>三级</li><li>四级</li><li>返回二级</li><li>返回一级</li>";
  const doc = {
    id: randomUUID(), type: "文档", title: "列表标记",
    html: `<ul>${items}</ul><ol start="5">${items}</ol>` +
      '<ul><li>父项<ol><li>第二层<ul><li>第三层<ul><li>第四层</li></ul></li></ul></li></ol></li></ul>' +
      '<ol type="A" start="3"><li>原编号</li></ol>' +
      '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>待办</p></li></ul>',
  };
  const page = await savedWorkspace(t, await launchBrowser(t), doc, { completionEnabled: false });
  const editor = page.locator("#editor .tiptap");
  for (const tag of ["ul", "ol"]) {
    const lines = editor.locator(tag).first().locator("li > p");
    for (const [index, steps] of [[1, 1], [2, 2], [3, 3], [4, 1]]) {
      await start(lines.nth(index));
      for (let i = 0; i < steps; i++) await page.keyboard.press("Tab");
    }
  }
  const ordered = editor.locator("ol").first().locator("li");
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal((await markerStyles(ordered))[4], "decimal");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.insertText("继续");
  assert.deepEqual(await markerStyles(editor.locator("ul").first().locator("li")),
    ["disc", "circle", "square", "disc", "circle", "disc"]);
  assert.deepEqual(await markerStyles(ordered),
    ["decimal", "lower-alpha", "lower-roman", "decimal", "lower-alpha", "decimal"]);
  assert.deepEqual(await markerStyles(editor.locator(":scope > ul").nth(1).locator("li")),
    ["disc", "lower-alpha", "square", "disc"]);
  assert.equal(await editor.locator("ol[type=A]").getAttribute("start"), "3");
  assert.deepEqual(await markerStyles(editor.locator("[data-type=taskList]")), ["none"]);
  const session = await page.context().newCDPSession(page);
  const { nodes } = await session.send("Accessibility.getFullAXTree");
  const labels = nodes.filter(n => n.role.value === "ListMarker").map(n => n.name.value.trim());
  assert.deepEqual(labels.slice(6, 12), ["5.", "a.", "i.", "1.", "b.", "6."]);
});
