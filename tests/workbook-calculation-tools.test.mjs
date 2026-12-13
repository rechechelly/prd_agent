import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createWorkbook } from "../shared/workbook.mjs";
import { replayWorkbookEdit } from "../shared/workbook-review.mjs";

const directory = await mkdtemp(path.join(tmpdir(), "xuye-calculation-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { onlineWorkspace } = await import("../server/workspace/online-files.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
const { onlineTableTool } = await import("../server/agent/table-tool.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

const id = "budget", sheet = "销售'额";
const set = (...cells) => ({ op: "set_cells", sheet, cells });
const create = { type: "spreadsheet", parent_id: null, title: "新账簿" };
function fixture() {
  const workbook = { sheets: [
    { id: "main", name: sheet, cells: { A1: { value: 1 }, A2: { value: 0 }, A3: { value: 2 }, B1: { formula: "=A1+A3" }, Z9: { formula: "=1/0" } } },
    { id: "extra", name: "预算 表", cells: { B2: { value: 12 } } },
  ] };
  const workspace = onlineWorkspace([{ id, type: "表格", title: "预算", workbook }], id);
  const [write, read] = onlineFileTools(workspace);
  const edit = onlineTableTool(workspace);
  const base_version = workspace.read({ id }).content_version;
  return { workspace, base_version, write: args => write.execute(args), read: args => read.execute({ id, ...args }),
    edit: args => edit.execute({ id, base_version, ...args }) };
}
function ok(response) {
  assert.equal(response.isError, false, response.output[0].text);
  return JSON.parse(response.output[0].text);
}
function fails(response, pattern) {
  assert.equal(response.isError, true, response.output[0].text);
  assert.match(response.output[0].text, pattern);
}

test("evaluate uses the selected sheet, preserves full-column references and never creates review changes", async () => {
  const { read, workspace, base_version } = fixture();
  const evaluate = ["=SUM(A:A)", "='预算 表'!B2/B1", "=B1=3", "=1/0", '="#DIV/0!"', "=SUM($A$1;$A$3)"]
    .map((formula, i) => ({ name: String(i), formula }));
  const result = ok(await read({ sheet: "main", evaluate }));
  assert.equal(result.content_version, base_version);
  assert.deepEqual(result.results.map(x => x.value), [3, 4, true, null, "#DIV/0!", 3]);
  assert.equal(result.results[3].error, "#DIV/0!");
  assert.equal(result.results[4].error, undefined);
  const both = ok(await read({ sheet, evaluate, range: "B1" }));
  assert.equal(both.cells[0].value, 3);
  assert.deepEqual(both.results, result.results);
  fails(await read({ sheet, evaluate, search: "预算" }), /单独传/);
  fails(await read({ sheet, evaluate: [evaluate[0], evaluate[0]] }), /重复/);
  fails(await read({ sheet, evaluate: [{ name: "x", formula: "1+1" }] }), /evaluate/);
  const batch = ok(await read({ list: [{ sheet, evaluate }, { sheet: "extra", evaluate: [{ name: "预算", formula: "=B2" }] }] }));
  assert.equal(batch[1].results[0].value, 12);
  assert.deepEqual(workspace.changes, []);
  assert.equal(workspace.read({ id }).content_version, base_version);
});

test("all formulas are checked after the final operation, including interior cells, without blocking unrelated old errors", async () => {
  const { edit, workspace, base_version } = fixture();
  const operations = [{ op: "fill_range", sheet, range: "C1:C3", formula: "=12/A1" }, set({ cell: "D1", value: "总计" })];
  fails(await edit({ operations }), /C2 #DIV\/0!/);
  for (const formula of ["=D1", "=UNKNOWNFN(2)", "=缺失!A1", "=1+"]) {
    fails(await edit({ operations: [set({ cell: "D1", formula })] }), /D1 #/);
  }
  assert.deepEqual(workspace.changes, []);
  assert.equal(workspace.read({ id }).content_version, base_version);
  const result = ok(await edit({ operations: [...operations, set({ cell: "A2", value: 4 }, { cell: "C3", style: { bold: true } })],
    assertions: [{ sheet, formula: "=SUM(C1:C3)=21" }], return_ranges: [{ sheet, range: "C1:C3" }] }));
  assert.deepEqual(result.results.map(x => x.value), [12, 3, 6]);
  assert.deepEqual(result.calculation, { formula_count: 3, error_count: 0, errors: [], assertions_passed: 1 });
});

test("verify the final coordinates after a move, skip overwritten and only_empty formulas", async () => {
  const { edit } = fixture();
  const operations = [set({ cell: "D1", formula: "=1/0" }, { cell: "D2", formula: "=1/0" }),
    { op: "insert_rows", sheet, at: 1 }, set({ cell: "D2", value: 9 })];
  fails(await edit({ operations }), /D3 #DIV\/0!/);
  const result = ok(await edit({ operations: [
    { op: "fill_range", sheet, range: "Z8:Z10", only_empty: true, formula: '=IF(TRUE,"#VALUE!",0)' },
    set({ cell: "Z8", value: 2 })] }));
  assert.equal(result.calculation.formula_count, 1);
});

test("failed business checks and invalid result addresses leave no partial changes", async () => {
  const { edit, workspace } = fixture();
  const operations = [set({ cell: "C1", formula: "=B1*4" })];
  for (const formula of ["=C1=0", "=1", '="TRUE"', "=1/0"]) {
    fails(await edit({ operations, assertions: [{ sheet, formula, message: "预算不符" }] }), /预算不符/);
  }
  fails(await edit({ operations, return_ranges: [{ sheet, range: "A1:A2001" }] }), /2000/);
  fails(await edit({ operations, return_ranges: [{ sheet: "不存在", range: "A1" }] }), /工作表不存在/);
  assert.deepEqual(workspace.changes, []);
  const receipt = ok(await edit({ operations, assertions: [{ sheet, formula: "=ABS(C1-'预算 表'!B2)<0.005" }],
    return_ranges: [{ sheet: "main", range: "C1" }, { sheet: "extra", range: "B2" }] }));
  assert.deepEqual(receipt.results, [{ sheet, cell: "C1", value: 12 }, { sheet: "预算 表", cell: "B2", value: 12 }]);
});

test("write initializes sheets atomically with the same validation, retries and compact replay as edit", async () => {
  const { write, workspace } = fixture();
  const request = { ...create, operations: [
    { op: "rename_sheet", sheet: "Sheet1", name: sheet },
    set({ cell: "A1", value: 106 }, { cell: "A2", formula: "=A1/1.06" }),
    { op: "add_sheet", name: "经营" },
    { op: "set_cells", sheet: "经营", cells: [{ cell: "D1", formula: "=ROUND('销售''额'!A2,2)" }] },
  ], return_ranges: [{ sheet: "经营", range: "D1" }], assertions: [{ sheet: "经营", formula: "=D1=100" }] };
  fails(await write({ list: [{ ...create, title: "先创建" }, { ...request, assertions: [{ sheet, formula: "=FALSE()" }] }] }), /第 2 项.*回滚/);
  fails(await write({ ...create, operations: [{ op: "set_cells", sheet: "Sheet1", cells: [{ cell: "A1", bad: 2 }] }] }), /参数/);
  assert.deepEqual(workspace.entries, []);
  const result = ok(await write(request));
  assert.equal(result.results[0].value, 100);
  assert.equal(result.calculation.formula_count, 2);
  assert.equal(ok(await write(request)).id, result.id);
  fails(await write({ ...create, operations: [{ op: "add_sheet", name: "其他" }] }), /同名/);
  assert.equal(workspace.entries.length, 1);
  const [delivery] = workspace.deliveryFiles;
  assert.equal(delivery.workbook, undefined);
  assert.deepEqual(replayWorkbookEdit(createWorkbook(), delivery.workbookEdit), workspace.target(result.id).workbook);
  assert.equal(workspace.read({ id: result.id }).content_version, result.content_version);
});

test("copy_values snapshots foreign formulas and sort_range uses computed keys, ties and stable replay", async () => {
  const { write, workspace } = fixture();
  const target = "Sheet1";
  const request = { ...create, operations: [
    { op: "copy_values", source: { id, sheet, range: "A1:B3" }, sheet: target, cell: "C1" },
    { op: "set_cells", sheet: target, cells: [
      { cell: "A1", value: "03" }, { cell: "A2", value: "02" }, { cell: "A3", value: "01" },
    ] },
    { op: "fill_range", sheet: target, range: "B1:B3", formula: "=IF(C1=0,0,10)" },
    { op: "sort_range", sheet: target, range: "A1:D3", by: [
      { column: "B", direction: "desc" }, { column: "A", direction: "asc" },
    ] },
  ], return_ranges: [{ sheet: target, range: "A1:D3" }],
    assertions: [{ sheet: target, formula: "=AND(A1=\"01\",D2=3,C2=1,B3=0)" }] };
  const result = ok(await write(request));
  assert.deepEqual(result.results.map(x => x.value), ["01", 10, 2, null, "03", 10, 1, 3, "02", 0, 0, null]);
  const [file] = workspace.deliveryFiles;
  const replay = replayWorkbookEdit(createWorkbook(), file.workbookEdit);
  assert.deepEqual(replay, workspace.target(result.id).workbook);
  assert.deepEqual(replay.sheets[0].cells.D2, { value: 3 });
  assert.equal(replay.sheets[0].cells.B3.formula, "=IF(C3=0,0,10)");
  assert.deepEqual(workspace.changes, []);
});

test("invalid sort and copy inputs, a merged area, or a rejected business check cannot partially write", async () => {
  const { edit, workspace } = fixture();
  const first = set({ cell: "E1", formula: "=A1*2" });
  const sort = { op: "sort_range", sheet, range: "A1:C3", by: [{column:"A", direction:"asc"}] };
  fails(await edit({operations:[first, { ...sort, range:"D1:E3" }]}), /排序列/);
  fails(await edit({operations:[first, { op:"merge_cells", sheet, range:"B2:C2" }, sort]}), /合并/);
  fails(await edit({operations:[first, { op:"copy_values", sheet, cell:"C1", source:{sheet, range:"Z9"} }]}), /Z9 #DIV/);
  fails(await edit({operations:[first], assertions:[{sheet, formula:"=E1=5"}], return_ranges:[{sheet,range:"E1"}]}), /未保存.*E1=2/);
  assert.deepEqual(workspace.changes, []);
});

test("document tables evaluate, return ranges and validate the final batch across multiple tables", async () => {
  const html = "<table><tr><td>3</td><td></td></tr></table><p>说明</p><table><tr><td>4</td><td></td></tr></table>";
  const workspace = onlineWorkspace([{ id, type:"文档", title:"对账", html }], id);
  const [, read] = onlineFileTools(workspace);
  const preview = ok(await read.execute({id,table:"T2",evaluate:[{name:"预算",formula:"=A1*3"}]}));
  assert.equal(preview.results[0].value, 12);
  const edit = onlineTableTool(workspace);
  const request = { id, base_version:preview.content_version,
    operations:["T1","T2"].map(table => ({op:"set_cells",table,cells:[{cell:"B1",formula:"=A1*2"}]})),
    return_ranges:["T1","T2"].map(table => ({table,range:"B1"})) };
  fails(await edit.execute({...request,assertions:[{table:"T2",formula:"=B1=0"}]}), /回滚/);
  const bad = {op:"set_cells",table:"T1",cells:[{cell:"B1",formula:"=1/0"}]};
  fails(await edit.execute({...request,operations:[...request.operations, bad]}), /T1!B1 #DIV/);
  assert.equal(workspace.target(id).html, html);
  const result = ok(await edit.execute({...request,operations:[bad,...request.operations],assertions:[{table:"T2",formula:"=B1=8"}]}));
  assert.equal(result.calculation.formula_count, 2);
  assert.deepEqual(result.results, [{ table:"T1",cell:"B1",value:6 },{ table:"T2",cell:"B1",value:8 }]);
  assert.match(workspace.target(id).html, /说明/);
});

test("missing worksheet query range uses the reported bounds and first row as headers", async () => {
  const { read } = fixture();
  const query = { metrics: [{ name: "总额", column: "A", op: "sum" }] };
  const result = ok(await read({ sheet, query }));
  assert.equal(result.range, "A1:Z9");
  assert.equal(result.totals["总额"], 2);
});

test("temporary calculations preserve SHEETS(), quoted strings and worksheet discovery", async () => {
  const { edit, read } = fixture();
  const result = ok(await edit({ operations: [set({ cell: "D2", formula: "=SHEETS()" })],
    return_ranges: [{ sheet, range: "D2" }], assertions: [{ sheet, formula: "=D2=2" }] }));
  assert.equal(result.results[0].value, 2);
  const expressions = ["=SHEETS()", '="SHEETS()"', "=D2"].map((formula,i) => ({ name: String(i), formula }));
  assert.deepEqual(ok(await read({ sheet, evaluate: expressions })).results.map(x => x.value), [2, "SHEETS()", 2]);
  assert.deepEqual(ok(await read({ view: "tables", search: "预算" })).sheets.map(x => x.id), ["extra"]);
});

test("sorting keeps source keys attached to records while moving local references", async () => {
  const { edit, workspace } = fixture();
  const operations = [
    { op: "set_cells", sheet:"extra", cells: [
      {cell:"A1",value:"E01"}, {cell:"A2",value:"E02"},
      {cell:"C1",value:8}, {cell:"C2",value:12},
    ] },
    { op: "fill_range", sheet, range:"E1:E2", formula:"='预算 表'!A1" },
    { op: "fill_range", sheet, range:"F1:F2", formula:"='预算 表'!C1+A1" },
    { op: "fill_range", sheet, range:"G1:G2", formula:"=F1*2" },
    { op: "sort_range", sheet, range:"E1:G2", by:[{column:"G",direction:"desc"}] },
  ];
  const result = ok(await edit({ operations, return_ranges:[{sheet,range:"E1:G2"}] }));
  assert.deepEqual(result.results.map(x => x.value), ["E02",12,24,"E01",9,18]);
  const cells = workspace.target(id).workbook.sheets[0].cells;
  assert.equal(cells.E1.formula, "='预算 表'!A2");
  assert.equal(cells.F1.formula, "='预算 表'!C2+A2");
  assert.equal(cells.G1.formula, "=F1*2");
});

test("reject unstable sort keys and do not publish the interim formula writes", async () => {
  const { edit, workspace } = fixture();
  fails(await edit({ operations:[
    {op:"fill_range",sheet,range:"D1:D3",formula:"=ROW()"},
    {op:"sort_range",sheet,range:"D1:D3",by:[{column:"D",direction:"desc"}]},
  ] }), /排序键发生变化/);
  assert.deepEqual(workspace.changes, []);
});

test("the same single-cell shorthand works for create and edit while contradictory fields fail", async () => {
  const { edit, write } = fixture();
  const op = { op:"set_cells", sheet, cell:"E2", formula:"=2*3" };
  fails(await edit({operations:[{...op, cells:[{cell:"D1",value:8}]}]}), /不支持字段/);
  fails(await edit({operations:[{...op,value:8}]}), /无效|不支持/);
  assert.equal(ok(await edit({operations:[op]})).sample[0].value, 6);
  assert.equal(ok(await write({...create,operations:[{...op,sheet:"Sheet1"}]})).sample[0].value, 6);
});

test("status warnings explain mixed records without silently imposing a filter", async () => {
  const { read, edit } = fixture();
  const query = {metrics:[{name:"合计",op:"sum",column:"B"}]};
  ok(await edit({operations:[set({cell:"A1",value:"订单状态"},{cell:"A2",value:"有效"},{cell:"A3",value:"撤销"},
    {cell:"B1",value:"金额"},{cell:"B2",value:21},{cell:"B3",value:5})]}));
  const all = ok(await read({sheet,query}));
  assert.equal(all.totals["合计"],26);
  assert.match(all.warnings[0], /A 列.*有效.*撤销/);
  const valid = ok(await read({sheet,query:{...query,where:[{column:"A",op:"eq",value:"有效"}]}}));
  assert.equal(valid.totals["合计"],21);
  assert.equal(valid.warnings, undefined);
});

test("formula failures explain unavailable worksheets and conditional extrema without another read", async () => {
  const { edit, read } = fixture();
  fails(await edit({ operations: [set({ cell: "D1", formula: "='供应商报价'!B2" })] }), /供应商报价.*copy_values/);
  fails(await edit({ operations: [set({ cell: "D1", formula: '=INDIRECT("缺失!A1")' })] }), /动态地址.*直接引用/);
  const { results } = ok(await read({ sheet, evaluate: [
    { name: "低价", formula: '=MIN(IF(1=2,5,""),IF(1=1,2,""))' },
    { name: "核对", formula: "=1+2" },
  ] }));
  assert.match(results[0].hint, /辅助列/);
  assert.deepEqual(results[1], { name: "核对", value: 3 });
});

test("mixed edits identify the exact embedded image and HTML search tolerates a redundant range", async () => {
  const html = '<p>旧标题</p><table><tr><td>单价</td><td><img alt="一"><img alt="二"></td></tr></table>';
  const workspace = onlineWorkspace([{ id, type: "文档", html }, { id: "page", type: "交互 HTML", html: "render(0)" }], id);
  const [, read, edit] = onlineFileTools(workspace);
  fails(await edit.execute({ id, list: [
    { old_text: "旧标题", new_text: "新标题" }, { old_text: 'alt="二"', new_text: 'alt="修改"' },
  ] }), /第 2 项位于 T1!B1.*edit_image.*image_index 为 2/);
  assert.equal(workspace.read({ id }).content, html);
  const result = ok(await read.execute({ id: "page", range: "A1:A1", search: "render" }));
  assert.equal(result.matches[0].offset, 0);
  assert.match(result.warning, /range/);
  fails(await read.execute({ id, range: "A1:A1", search: "单价" }), /search/);
});
