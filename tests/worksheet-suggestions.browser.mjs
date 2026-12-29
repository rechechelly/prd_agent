import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";
import { mockCompletionProvider } from "./completion-provider.mjs";

async function worksheet(t, cells) {
  const page = await savedWorkspace(t, await launchBrowser(t));
  const file = { id:randomUUID(), title:"月度订阅", type:"表格",
    workbook:{ sheets:[{ id:"sales", name:"付费渠道", cells }] } };
  const { calls, complete } = await mockCompletionProvider(t, page, [file]);
  const at = key => page.locator(`.ss-grid [data-cell="${key}"]`);
  async function saved() {
    await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
    const response = await page.request.get("/api/workspace/file", {params:{id:file.id}});
    return (await response.json()).file.workbook.sheets[0].cells;
  }
  return { page, file, at, saved, calls, complete };
}

test("空表选中不自动请求，双 Tab 使用标题、工作表和光标，刷新不落盘", async t => {
  const { page, file, at, saved, calls, complete } = await worksheet(t, {});
  const toggle = page.locator("#completionToggle");
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  await at("B2").click();
  await page.waitForTimeout(1000); // Beyond the grid's automatic completion debounce.
  assert.equal(calls.length, 0);
  for (const value of ["地区","渠道"]) {
    const { input, body } = await complete({B2:value});
    assert.equal(body.max_tokens,1800);
    assert.equal(input.title, file.title);
    assert.equal(input.cellContext.sheet, undefined);
    assert.equal(input.cellContext.sheetName, "付费渠道");
    assert.equal(input.cellContext.cursor, "B2");
    assert.deepEqual(input.cellContext.cells, {});
    assert.deepEqual(input.cellContext.writableRanges, ["B2:XFD2","A3:XFD1048576"]);
    await at("B2").locator("ins").filter({hasText:value}).waitFor();
    assert.deepEqual(await saved(), {});
  }
  await page.keyboard.press("Tab");
  await at("B2").locator("ins").waitFor({state:"detached"});
  assert.deepEqual(await saved(), {B2:{value:"渠道"}});
});

test("同值数字换成公式仍能预览，可取消、批量采纳和重载", async t => {
  const cells = { A2:{value:3}, B2:{value:5}, C2:{value:15}, A3:{value:4}, B3:{value:5}, C3:{value:20} };
  const { page, at, saved, complete } = await worksheet(t, cells);
  await at("C2").click();
  const formula = "=A2*B2";
  const first = at("C2").locator("ins");
  await complete({C2:formula});
  await first.waitFor();
  assert.equal(await first.textContent(), "15");
  assert.equal(await at("C2").getAttribute("title"), formula);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await first.waitFor({state:"detached"});
  assert.deepEqual(await saved(), cells);
  await complete({"C2:C3":formula});
  await at("C3").locator("ins").waitFor();
  assert.equal(await at("C3").getAttribute("title"), "=A3*B3");
  await page.keyboard.press("Tab");
  await first.waitFor({state:"detached"});
  assert.deepEqual(await saved(), {...cells, C2:{formula}, C3:{formula:"=A3*B3"}});
  await page.reload();
  await at("C2").click();
  assert.equal(await page.locator(".ss-formula label input").inputValue(), formula);
  await page.keyboard.press("Tab");
  await page.locator('.ss-grid [data-cell="D2"][aria-selected="true"]').waitFor();
});

test("工作表自动补全和双 Tab 共享 FIM，移动选区或关闭开关不采纳预览", async t => {
  const cells = {A1:{value:"单价"},B1:{value:"数量"},C1:{value:"总价"},A2:{value:2},B2:{value:3}};
  const {page,at,calls,complete,saved} = await worksheet(t,cells);
  const toggle = page.locator("#completionToggle");
  await toggle.click();
  const proposal = await complete({C2:"=A2*B2"},()=>at("C2").click());
  assert.equal(proposal.body.max_tokens,420);
  assert.equal(proposal.input.cellContext.cursor,"C2");
  await at("C2").locator("ins").filter({hasText:"6"}).waitFor();
  await at("D2").click();
  await at("C2").locator("ins").waitFor({state:"detached"});
  await toggle.click();
  await page.waitForTimeout(650);
  assert.equal(calls.length,1);
  assert.deepEqual(await saved(),cells);
  await at("C2").click();
  const manual = await complete({C2:"=A2*B2"});
  assert.equal(manual.body.max_tokens,1800);
  assert.equal(manual.body.model,proposal.body.model);
  assert.deepEqual(manual.input.cellContext,proposal.input.cellContext);
  await at("C2").locator("ins").waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(await saved(),cells);
});
