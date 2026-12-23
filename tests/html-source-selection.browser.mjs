import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

test("HTML 源码从第 600 行拖到行号区时按所在行选取，滚动位置保持不变", async t => {
  const lines = Array.from({length: 1000}, (_, i) => `<p id="row-${i + 1}">内容</p>`);
  lines[0] = "<!--" + "a".repeat(300) + "-->";
  const page = await savedWorkspace(t, await launchBrowser(t), {
    id: randomUUID(), title: "原型", type: "交互 HTML", html: lines.join("\n"),
  }, {completionEnabled: false});
  await page.click("#sourceMode");
  const viewport = page.locator("#htmlSourceEditor");
  const {x, y, step, left, right, top} = await viewport.evaluate(el => {
    const gutter = el.querySelector("#htmlLineNumbers");
    const step = parseFloat(getComputedStyle(gutter).lineHeight);
    el.scrollTop = step * 580;
    const row = [...el.querySelectorAll(".codeString")].find(n => n.textContent === '"row-600"');
    const box = row.getBoundingClientRect(), {left, right} = gutter.getBoundingClientRect();
    return {x: box.right, y: box.top + box.height / 2, step, left, right, top: el.scrollTop};
  });
  assert.ok(top > 0);
  const check = async expected => {
    assert.equal(await viewport.evaluate(el => el.scrollTop), top);
    assert.equal(await page.evaluate(() => getSelection().toString()), expected);
  };
  const prefix = '<p id="row-600"';
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(right + 4, y - step, {steps: 5});
  await check(lines[598] + "\n" + prefix);
  await page.mouse.move(left + 4, y - step * 3, {steps: 4});
  await check([...lines.slice(596, 599), prefix].join("\n"));
  await page.mouse.move((left + right) / 2, y + step * 2, {steps: 5});
  await page.mouse.up();
  await check(lines[599].slice(prefix.length) + "\n" + lines[600] + "\n");
  await page.getByRole("toolbar", {name: "所选源码"}).getByText("问 Agent").click();
  await page.locator("#references").getByText(/>内容<\/p>/).waitFor();
  assert.equal(await viewport.evaluate(el => { el.scrollLeft = 300; return el.scrollLeft; }), 300);
  assert.equal(await page.locator("#htmlLineNumbers").evaluate(el => el.getBoundingClientRect().left), left);
});
