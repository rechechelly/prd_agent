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
    const {input,trigger} = await complete({operations:[
      {op:"set_cells", sheet:"sales", cells:[{cell:"B2",value}]},
    ]});
    assert.equal(trigger, "manual");
    assert.equal(input.id, file.id);
    assert.equal(input.title, file.title);
    assert.equal(input.cellContext.sheet, "sales");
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
  await complete({operations:[{op:"set_cells", sheet:"sales", cells:[{cell:"C2",formula}]}]});
  await first.waitFor();
  assert.equal(await first.textContent(), "15");
  assert.equal(await at("C2").getAttribute("title"), formula);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await first.waitFor({state:"detached"});
  assert.deepEqual(await saved(), cells);
  await complete({operations:[{op:"fill_range", sheet:"sales", range:"C2:C3", formula}]});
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
