import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";
import { mockCompletionProvider } from "./completion-provider.mjs";

async function worksheet(t, ...sheets) {
  const page = await savedWorkspace(t, await launchBrowser(t));
  const file = { id:randomUUID(), title:"订阅收入", type:"表格", workbook:{ sheets } };
  const { complete } = await mockCompletionProvider(t, page, [file]);
  const at = key => page.locator(`.ss-grid [data-cell="${key}"]`);
  async function saved(index = 0) {
    await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
    const response = await page.request.get("/api/workspace/file", {params:{id:file.id}});
    assert.ok(response.ok(), await response.text());
    return (await response.json()).file.workbook.sheets[index];
  }
  return { page, at, complete, saved };
}

test("工作簿补全提示新公式错误时区分原有报错和普通文本，仍支持取消和采纳", async t => {
  const cells = { A1:{formula:"=1/0"}, B2:{value:2}, B3:{value:0} };
  const {page,at,complete,saved} = await worksheet(t,{id:"sales",name:"费用",cells});
  const status = page.locator("#completionToggle");
  await at("C2").click();
  await complete({operations:[{op:"fill_range",sheet:"sales",range:"C2:C3",formula:"=1/B2"}]});
  await status.filter({hasText:"费用!C3 #DIV/0!"}).waitFor();
  assert.match(await status.textContent(),/Tab/);
  await page.keyboard.press("Escape");
  await at("C3").locator("ins").waitFor({state:"detached"});
  assert.doesNotMatch(await status.textContent(),/⚠/);
  assert.deepEqual((await saved()).cells,cells);
  const formula = '="#DIV/0!"';
  await complete({operations:[{op:"set_cells",sheet:"sales",cells:[{cell:"C2",formula}]}]});
  await at("C2").locator("ins").waitFor();
  assert.doesNotMatch(await status.textContent(),/⚠/);
  await page.keyboard.press("Tab");
  await at("C2").locator("ins").waitFor({state:"detached"});
  assert.deepEqual((await saved()).cells.C2,{formula});
});

test("反向框选补全跳过隐藏行列、筛掉的行和合并从格，按原始坐标计算公式", async t => {
  const cells = {
    A1:{value:"渠道"}, B1:{value:"数量"}, C1:{value:"费用"},
    A2:{value:"线上"}, B2:{value:3}, E2:{value:200},
    A3:{value:"线上"}, B3:{value:4}, C3:{value:300},
    A4:{value:"线下"}, B4:{value:5}, C4:{value:400},
    A5:{value:"线上"}, B5:{value:6}, E5:{value:500},
  };
  const { page, at, complete, saved } = await worksheet(t, {
    id:"sales", name:"费用", cells, merges:["C2:D2"], hiddenRows:[3], hiddenColumns:[5],
    filterHeaderRow:1, filterRange:"A1:F5", filters:{A:{values:["线上"]}},
  });
  await at("F5").waitFor();
  const [from, to] = await page.locator(".ss-grid").evaluate(grid =>
    ["F5","C2"].map(key => grid.querySelector(`[data-cell="${key}"]`).getBoundingClientRect().toJSON()));
  await page.mouse.move(from.x+8, from.y+8);
  await page.mouse.down();
  await page.mouse.move(to.x+8, to.y+8, {steps:5});
  await page.mouse.up();
  assert.equal(await page.locator(".ss-address").inputValue(), "C2:F5");
  const fill = formula => ({operations:[{op:"fill_range", sheet:"sales", range:"C2:F5", formula}]});
  const { input } = await complete(fill("=$B2*2"));
  assert.equal(input.cellContext.cursor, "C2");
  assert.deepEqual(input.cellContext.mergedRanges, ["C2:D2"]);
  assert.deepEqual(input.cellContext.writableRanges, ["C2:F5"]);
  await at("C2").locator("ins").waitFor();
  assert.equal(await page.locator(".ss-grid .ss-proposed").count(), 5);
  assert.equal(await at("D5").locator("ins").textContent(), "12");
  assert.equal(await at("D5").evaluate(el => el.style.textAlign), "right");
  assert.deepEqual((await saved()).cells, cells);

  const next = await complete(fill("=$B2*3"));
  const previous = typeof next.input.previousSuggestion === "string" ?
    JSON.parse(next.input.previousSuggestion) : next.input.previousSuggestion;
  assert.deepEqual(previous.fills, [{range:"C2:F5", formula:"=$B2*2"}]);
  assert.ok(!previous.cellEdits?.length);
  await at("D5").locator("ins").filter({hasText:"18"}).waitFor();
  await page.keyboard.press("Tab");
  await at("D5").locator("ins").waitFor({state:"detached"});
  assert.equal(await at("D5").evaluate(el => el.style.textAlign), "right");
  const sheet = await saved();
  assert.deepEqual(sheet.merges, ["C2:D2"]);
  assert.deepEqual(sheet.cells, {
    ...cells, C2:{formula:"=$B2*3"}, F2:{formula:"=$B2*3"},
    C5:{formula:"=$B5*3"}, D5:{formula:"=$B5*3"}, F5:{formula:"=$B5*3"},
  });
});

test("多选时保留较早的区域，换一版只发送有限样本，取消后不再携带", async t => {
  const { page, at, complete, saved } = await worksheet(t, {
    id:"sales", name:"费用", cells:{}, hiddenColumns:[3],
  });
  const address = page.locator(".ss-address");
  await address.fill("B2:D2,B5:B9");
  await address.press("Enter");
  const set = cells => ({operations:[{op:"set_cells", sheet:"sales", cells}]});
  const proposal = ["B2","C2","D2","B5","B6","B7","B8","B9"]
    .map(cell => ({cell, value:cell + "x".repeat(640)}));
  const { input } = await complete(set(proposal));
  assert.equal(input.cellContext.cursor, "B2");
  assert.deepEqual(input.cellContext.writableRanges, ["B2:D2","B5:B9"]);
  await at("B2").locator("ins").waitFor();
  const next = await complete(set([{cell:"B2",value:1},{cell:"C2",value:2},{cell:"B9",value:3}]));
  const previous = typeof next.input.previousSuggestion === "string" ?
    JSON.parse(next.input.previousSuggestion) : next.input.previousSuggestion;
  assert.ok(previous.truncated);
  assert.ok(previous.cellEdits.length > 0 && previous.cellEdits.length < proposal.length);
  await at("B9").locator("ins").filter({hasText:"3"}).waitFor();
  await page.keyboard.press("Escape");
  await at("B9").locator("ins").waitFor({state:"detached"});
  assert.deepEqual((await saved()).cells, {});
  const fresh = await complete(set([{cell:"B2",value:4},{cell:"C2",value:5},{cell:"B9",value:6}]));
  assert.equal(fresh.input.previousSuggestion, undefined);
  await at("B2").locator("ins").waitFor();
  await page.keyboard.press("Tab");
  await at("B2").locator("ins").waitFor({state:"detached"});
  assert.deepEqual((await saved()).cells, {B2:{value:4}, B9:{value:6}});
});

test("反向选择汇总区域，跨表公式只引用明细，预览与保存后重载一致", async t => {
  const summary = {id:"total", name:"渠道汇总", cells:{
    A1:{value:"渠道"}, B1:{value:"金额"}, A2:{value:"广告"}, A3:{value:"搜索"},
  }};
  const source = {id:"raw", name:"销售明细", filterHeaderRow:2, filterRange:"A2:B6", cells:{
    A2:{value:"渠道"}, B2:{value:"金额"}, A3:{value:"广告"}, B3:{value:10},
    A4:{value:"搜索"}, B4:{value:20}, A5:{value:"广告"}, B5:{value:15},
    A6:{value:"无需发送的明细"}, B6:{value:123},
  }};
  const { page, at, complete, saved } = await worksheet(t, summary, source);
  await at("B3").click();
  await page.keyboard.press("Shift+ArrowUp");
  const formula = "=SUMIF('销售明细'!$A$3:$A$6,A2,'销售明细'!$B$3:$B$6)";
  const { input } = await complete({operations:[{op:"fill_range", sheet:"total", range:"B2:B3", formula}]});
  assert.deepEqual(input.cellContext.referenceSheets,
    [{name:"销售明细", headers:{A2:"渠道", B2:"金额"}, filterRange:"A2:B6"}]);
  assert.doesNotMatch(JSON.stringify(input), /无需发送的明细/);
  await at("B2").locator("ins").waitFor();
  assert.equal(await at("B2").locator("ins").textContent(), "25");
  assert.equal(await at("B3").locator("ins").textContent(), "20");
  await page.keyboard.press("Tab");
  await at("B2").locator("ins").waitFor({state:"detached"});
  assert.deepEqual((await saved()).cells, {...summary.cells, B2:{formula}, B3:{formula:formula.replace("A2","A3")}});
  assert.deepEqual((await saved(1)).cells, source.cells);
  await page.reload();
  assert.equal(await at("B2").textContent(), "25");
  assert.equal(await at("B3").textContent(), "20");
});
