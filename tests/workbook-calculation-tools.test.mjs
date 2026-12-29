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
const { cellSelectionScope } = await import("../server/agent/cell-selection.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

const id = "budget", sheet = "销售'额";
const set = (...cells) => ({ op: "set_cells", sheet, cells });
const create = { parent_id: null, title: "新账簿" };
const fileTools = workspace => Object.fromEntries(onlineFileTools(workspace).map(tool => [tool.name, tool]));
function fixture() {
  const workbook = { sheets: [
    { id: "main", name: sheet, cells: { A1: { value: 1 }, A2: { value: 0 }, A3: { value: 2 }, B1: { formula: "=A1+A3" }, Z9: { formula: "=1/0" } } },
    { id: "extra", name: "预算 表", cells: { B2: { value: 12 } } },
  ] };
  const workspace = onlineWorkspace([{ id, type: "表格", title: "预算", workbook }], id);
  const { write_online_table:write, read_online_table:read } = fileTools(workspace);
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

test("range reads expose content and only add value for existing formulas without creating changes", async () => {
  const cells = {
    A3: { value: 2 }, B3: { value: 3 }, C3: { formula: "=A3+B3" }, D3: { formula: '=A3+"Pro"' },
    E3: { value: "=A3+B3" }, F3: { value: false }, G3: { value: 0 }, H3: { value: "003" },
    I3: { formula: "=SUM(A:A)" }, J3: { formula: "='预算 表'!B2/B3" }, K3: { formula: "=A3>B3" },
    L3: { formula: "=A3-A3" }, M3: { formula: "=1/0" }, N3: { value: "#DIV/0!" },
  };
  const workbook = { sheets: [
    { id: "main", name: sheet, cells },
    { id: "extra", name: "预算 表", cells: { B2: { value: 12 } } },
  ] };
  const workspace = onlineWorkspace([{ id, type: "表格", title: "预算", workbook }], id);
  const { read_online_table:read } = fileTools(workspace);
  const version = workspace.read({ id }).content_version;
  const [row, blank] = ok(await read.execute({ id, sheet, list: [{ range: "A3:N3" }, { range: "A4" }] }));
  assert.equal(row.content_version, version);
  assert.deepEqual(row.cells, [
    { address: "A3", content: 2 }, { address: "B3", content: 3 },
    { address: "C3", content: "=A3+B3", value: 5 },
    { address: "D3", content: '=A3+"Pro"', value: "#VALUE!" },
    { address: "E3", content: "=A3+B3" }, { address: "F3", content: false },
    { address: "G3", content: 0 }, { address: "H3", content: "003" },
    { address: "I3", content: "=SUM(A:A)", value: 2 },
    { address: "J3", content: "='预算 表'!B2/B3", value: 4 },
    { address: "K3", content: "=A3>B3", value: false }, { address: "L3", content: "=A3-A3", value: 0 },
    { address: "M3", content: "=1/0", value: "#DIV/0!" }, { address: "N3", content: "#DIV/0!" },
  ]);
  assert.deepEqual(blank.cells, [{ address: "A4", content: null }]);
  assert.deepEqual(workspace.changes, []);
  assert.equal(workspace.read({ id }).content_version, version);
});

test("read schemas and execution reject removed analysis fields for single and batch requests", async () => {
  const { workspace } = fixture();
  const { read_online_table:read } = fileTools(workspace);
  const fields = { evaluate: [{ name: "预算", formula: "=B1" }], query: { metrics: [{ name: "总额", column: "A", op: "sum" }] } };
  for (const [field, input] of Object.entries(fields)) {
    assert.equal(Object.hasOwn(read.parameters.properties, field), false);
    assert.equal(Object.hasOwn(read.parameters.properties.list.items.properties, field), false);
    const invalid = { sheet, range: "A1:B3", [field]: input };
    const error = new RegExp("不支持字段 .*" + field);
    fails(await read.execute({ id, ...invalid }), error);
    fails(await read.execute({ id, list: [{ sheet, range: "B1" }, invalid] }), error);
    assert.throws(() => workspace.read({ id, ...invalid }), error);
  }
  assert.deepEqual(workspace.changes, []);
});

test("document table reads recalculate stored formulas against the entire table, not the cached HTML", async () => {
  const html = `<table><tr><td>2</td><td>3</td><td data-formula="=A1+B1">999</td>
    <td data-formula="=1/0">999</td><td data-cell-type="text">003</td></tr></table>`;
  const workspace = onlineWorkspace([{ id, type: "文档", title: "对账", html }], id);
  const { read_online_doc:read } = fileTools(workspace);
  const { cells } = ok(await read.execute({ id, table: "T1", range: "C1:E1" }));
  assert.deepEqual(cells.map(({ header, align, ...cell }) => cell), [
    { address: "C1", content: "=A1+B1", value: 5 },
    { address: "D1", content: "=1/0", value: "#DIV/0!" },
    { address: "E1", content: "003" },
  ]);
  assert.equal(workspace.read({ id }).content, html);
  assert.deepEqual(workspace.changes, []);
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
  const result = ok(await edit({ operations: [...operations, set({ cell: "A2", value: 4 }, { cell: "C3", style: { bold: true } })] }));
  assert.equal(Object.hasOwn(result, "calculation"), false);
  assert.deepEqual(workspace.read({ id, sheet, range: "C1:C3" }).cells.map(x => x.value), [12, 3, 6]);
});

test("a failed formula fill locates #VALUE! cells, bounds feedback and allows a corrected batch on the same version", async () => {
  const { edit, workspace, base_version } = fixture();
  const label = set({ cell: "E1", value: "#VALUE!" });
  const fill = { op: "fill_range", sheet, range: "D1:D12", formula: '=A1+"Pro"' };
  const failure = await edit({ operations: [label, fill] });
  fails(failure, /回滚.*12 个公式错误.*销售'额!D1 #VALUE!.*=A1.*Pro.*D8 #VALUE!.*原版本.*整批/);
  assert.doesNotMatch(failure.output[0].text, /D9 #|E1 #|Z9 #/);
  assert.equal(workspace.read({ id }).content_version, base_version);
  assert.deepEqual(workspace.changes, []);
  const result = ok(await edit({ operations: [label, { ...fill, formula: "=A1+1" }] }));
  assert.deepEqual(result.sample[0], { address: "D1", content: "=A1+1", value: 2 });
  assert.deepEqual(workspace.read({ id, sheet, range: "E1" }).cells, [{ address: "E1", content: "#VALUE!" }]);
});

test("verify the final coordinates after a move, skip overwritten and only_empty formulas", async () => {
  const { edit, workspace } = fixture();
  const operations = [set({ cell: "D1", formula: "=1/0" }, { cell: "D2", formula: "=1/0" }),
    { op: "insert_rows", sheet, at: 1 }, set({ cell: "D2", value: 9 })];
  fails(await edit({ operations }), /D3 #DIV\/0!/);
  ok(await edit({ operations: [
    { op: "fill_range", sheet, range: "Z8:Z10", only_empty: true, formula: '=IF(TRUE,"#VALUE!",0)' },
    set({ cell: "Z8", value: 2 })] }));
  assert.deepEqual(workspace.read({ id, sheet, range: "Z8:Z10" }).cells, [
    { address: "Z8", content: 2 },
    { address: "Z9", content: "=1/0", value: "#DIV/0!" },
    { address: "Z10", content: '=IF(TRUE,"#VALUE!",0)', value: "#VALUE!" },
  ]);
});

test("workbook creation rejects retired fields before creating a single file or any file in a list", async () => {
  const { write, workspace } = fixture();
  const { write_online_table:tool } = fileTools(workspace);
  assert.doesNotMatch(JSON.stringify([tool.description, tool.parameters]), /return_ranges|assertions/);
  const operations = [{ op: "set_cells", sheet: "Sheet1", cells: [{ cell: "A1", value: 3 }] }];
  const fields = { assertions: [{ sheet: "Sheet1", formula: "=A1=3" }], return_ranges: [{ sheet: "Sheet1", range: "A1" }] };
  for (const [key, value] of Object.entries(fields)) {
    const request = { ...create, operations, [key]: value };
    const unsupported = new RegExp("不支持字段 " + key);
    fails(await write(request), unsupported);
    fails(await write({ list: [{ ...create, title: "先创建" }, request] }), new RegExp("不支持字段 list\\[1\\]\\." + key));
    assert.throws(() => workspace.create({ ...request, type: "spreadsheet" }), unsupported);
  }
  assert.deepEqual(workspace.entries, []);
});

test("write initializes sheets atomically with the same validation, retries and compact replay as edit", async () => {
  const { write, workspace } = fixture();
  const request = { ...create, operations: [
    { op: "rename_sheet", sheet: "Sheet1", name: sheet },
    set({ cell: "A1", value: 106 }, { cell: "A2", formula: "=A1/1.06" }),
    { op: "add_sheet", name: "经营" },
    { op: "set_cells", sheet: "经营", cells: [{ cell: "D1", formula: "=ROUND('销售''额'!A2,2)" }] },
  ] };
  const invalid = { ...request, operations: [...request.operations, set({ cell: "A2", formula: '=A1+"Pro"' })] };
  const failed = await write({ list: [{ ...create, title: "先创建" }, invalid] });
  fails(failed, /第 2 项.*回滚.*销售'额!A2 #VALUE!.*经营!D1 #VALUE!.*创建请求/);
  assert.doesNotMatch(failed.output[0].text, /原版本/);
  fails(await write({ ...create, operations: [{ op: "set_cells", sheet: "Sheet1", cells: [{ cell: "A1", bad: 2 }] }] }), /参数/);
  assert.deepEqual(workspace.entries, []);
  const result = ok(await write(request));
  assert.deepEqual(result.sample, [{ address: "D1", content: "=ROUND('销售''额'!A2,2)", value: 100 }]);
  assert.equal(Object.hasOwn(result, "results"), false);
  assert.equal(Object.hasOwn(result, "calculation"), false);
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
  ] };
  const result = ok(await write(request));
  const { cells } = workspace.read({ id: result.id, sheet: target, range: "A1:D3" });
  assert.deepEqual(Object.fromEntries(cells.map(c => [c.address, c.value ?? c.content])), {
    A1: "01", B1: 10, C1: 2,
    A2: "03", B2: 10, C2: 1, D2: 3,
    A3: "02", B3: 0, C3: 0,
  });
  const [file] = workspace.deliveryFiles;
  const replay = replayWorkbookEdit(createWorkbook(), file.workbookEdit);
  assert.deepEqual(replay, workspace.target(result.id).workbook);
  assert.deepEqual(replay.sheets[0].cells.D2, { value: 3 });
  assert.equal(replay.sheets[0].cells.B3.formula, "=IF(C3=0,0,10)");
  assert.deepEqual(workspace.changes, []);
});

test("invalid sort and copy inputs or a merged area cannot partially write", async () => {
  const { edit, workspace } = fixture();
  const first = set({ cell: "E1", formula: "=A1*2" });
  const sort = { op: "sort_range", sheet, range: "A1:C3", by: [{column:"A", direction:"asc"}] };
  fails(await edit({operations:[first, { ...sort, range:"D1:E3" }]}), /排序列/);
  fails(await edit({operations:[first, { op:"merge_cells", sheet, range:"B2:C2" }, sort]}), /合并/);
  fails(await edit({operations:[first, { op:"copy_values", sheet, cell:"C1", source:{sheet, range:"Z9"} }]}), /Z9 #DIV/);
  assert.deepEqual(workspace.changes, []);
});

test("document tables report failures together and validate only the final formulas in a corrected batch", async () => {
  const html = "<table><tr><td>3</td><td></td></tr></table><p>说明</p><table><tr><td>4</td><td></td></tr></table>";
  const workspace = onlineWorkspace([{ id, type:"文档", title:"对账", html }], id);
  const { read_online_doc:read, edit_online_doc:edit } = fileTools(workspace);
  const preview = ok(await read.execute({id,table:"T2",range:"A1"}));
  assert.equal(preview.cells[0].content, 4);
  const request = { id, base_version:preview.content_version };
  const put = (table, formula) => ({ op:"set_cells", table, cells:[{ cell:"B1", formula }] });
  const bad = put("T1", '=A1+"Pro"');
  const operations = [bad, put("T2", "=1/0")];
  fails(await edit.execute({ ...request, operations }), /回滚.*2 个公式错误.*T1!B1 #VALUE!.*=A1.*Pro.*T2!B1 #DIV\/0!.*=1\/0/);
  const scope = cellSelectionScope({ id, tableIndex:0, cells:[{ address:"B1", row:0, column:1, sample:"" }] }, html);
  fails(await onlineTableTool(workspace, scope).execute({ ...request, operations:[bad] }), /T1!B1 #VALUE!/);
  assert.equal(workspace.target(id).html, html);
  assert.deepEqual(workspace.changes, []);
  const result = ok(await edit.execute({ ...request, operations:[bad, put("T1", "=A1*2"), put("T2", "=A1*2")] }));
  assert.equal(Object.hasOwn(result, "calculation"), false);
  assert.deepEqual(result.results.map(item => item.table), ["T1","T1","T2"]);
  assert.deepEqual(["T1","T2"].map(table => workspace.read({ id, table, range:"B1" }).cells[0].value), [6,8]);
  assert.match(workspace.target(id).html, /说明/);
});

test("workbook creation preserves SHEETS(), quoted strings and worksheet discovery", async () => {
  const { write, read, workspace } = fixture();
  const result = ok(await write({ ...create, operations: [
    { op: "rename_sheet", sheet: "Sheet1", name: sheet }, { op: "add_sheet", name: "预算 表" },
    set({ cell: "D2", formula: "=SHEETS()" }, { cell: "D3", formula: '="SHEETS()"' }, { cell: "D4", value: 0 })] }));
  assert.deepEqual(result.sample, [
    { address: "D2", content: "=SHEETS()", value: 2 },
    { address: "D3", content: '="SHEETS()"', value: "SHEETS()" },
    { address: "D4", content: 0 },
  ]);
  assert.deepEqual(ok(await read({ id:result.id, sheet, range: "D2:D3" })).cells.map(x => x.value), [2, "SHEETS()"]);
  const found = ok(await fileTools(workspace).grep_online_table.execute({ id:result.id, patterns:["预算"] }));
  assert.equal(found.results[0].count, 1);
  assert.equal(found.results[0].matches[0].name, "预算 表");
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
  ok(await edit({ operations }));
  assert.deepEqual(workspace.read({id,sheet,range:"E1:G2"}).cells.map(x => x.value), ["E02",12,24,"E01",9,18]);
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

test("retired operations are absent from edit and create schemas and invalidate the entire batch", async () => {
  const { workspace, edit, write, base_version } = fixture();
  const { write_online_table:createTool } = fileTools(workspace);
  const table = "T1";
  const html = "<table><tr><td>数量</td><td>金额</td></tr><tr><td>3</td><td></td></tr></table>";
  const doc = onlineWorkspace([{ id, type: "文档", html }], id);
  const full = fileTools(doc).edit_online_doc;
  const workbook = onlineTableTool(workspace);
  const scoped = onlineTableTool(doc, { fileId: id, table });
  for (const tool of [createTool, full, scoped, workbook]) {
    assert.doesNotMatch(JSON.stringify([tool.description, tool.parameters]), /query_to_sheet|calculate_column/);
  }
  assert.deepEqual(Object.keys(scoped.parameters.properties).sort(), ["base_version", "id", "operations"]);
  assert.deepEqual(Object.keys(workbook.parameters.properties).sort(), ["base_version", "id", "operations", "parent_id", "title"]);
  for (const tool of [full, scoped, workbook]) {
    assert.doesNotMatch(JSON.stringify(tool.parameters), /"calc"|assertions|return_ranges/);
  }
  for (const key of ["assertions", "return_ranges"]) {
    fails(await edit({ operations: [set({ cell: "A2", value: 9 })], [key]: [] }), new RegExp("不支持字段 .*" + key));
  }
  const report = { op: "query_to_sheet", sheet, name: "汇总", range: "A1:A3",
    query: { metrics: [{ name: "合计", op: "sum", column: "A" }] } };
  const invalid = /operations\.1\.op/;
  fails(await edit({ operations: [set({ cell: "A2", value: 9 }), report] }), invalid);
  fails(await write({ ...create, operations: [
    { op: "add_sheet", name: sheet }, report,
  ] }), invalid);
  assert.equal(workspace.read({ id }).content_version, base_version);
  assert.deepEqual(workspace.changes, []);
  assert.deepEqual(workspace.entries, []);

  const input = { id, base_version: doc.read({ id }).content_version, operations: [
    { op: "set_cells", table, cells: [{ cell: "A2", value: 7 }] },
    { op: "calculate_column", table, column: "B", calc: { op: "product", refs: ["A", 2] } },
  ] };
  for (const tool of [full, scoped]) {
    fails(await tool.execute(input), invalid);
    fails(await tool.execute({ ...input, operations: [
      { op: "set_cells", table, cells: [{ cell: "B2", calc: { op: "product", refs: ["A2", 2] } }] },
    ] }), /calc|cells/);
  }
  assert.equal(doc.read({ id }).content, html);
  assert.deepEqual(doc.changes, []);
});

test("document edits still support formula fills, date formatting and static values", async () => {
  const html = "<table><tr><td>日期</td><td>数量</td><td>金额</td><td>快照</td></tr>" +
    "<tr><td>2026-12-16</td><td>3</td><td></td><td></td></tr><tr><td>2027-01-03</td><td>4</td><td></td><td></td></tr></table>";
  const doc = onlineWorkspace([{ id, type: "文档", html }], id);
  const tool = fileTools(doc).edit_online_doc;
  const table = "T1";
  const receipt = ok(await tool.execute({ id, base_version: doc.read({ id }).content_version, operations: [
    { op: "format_dates", table, column: "A", format: "YYYY-MM" },
    { op: "fill_range", table, range: "C2:C3", formula: "=B2*2" },
    { op: "set_cells", table, cells: [{ cell: "D2", value: 6 }] },
    { op: "set_cells", table, cells: [{ cell: "B2", value: 5 }] },
  ] }));
  assert.equal(receipt.results.length, 4);
  const { cells } = doc.read({ id, table, range: "A2:D3" });
  assert.deepEqual(cells.map(c => c.content), ["2026-12", 5, "=B2*2", 6, "2027-01", 4, "=B3*2", null]);
  assert.equal(cells[2].value, 10);
  assert.equal(cells[6].value, 8);
  assert.equal(Object.hasOwn(cells[3], "value"), false);
});

test("formula failures explain unavailable worksheets and conditional extrema without another read", async () => {
  const { edit } = fixture();
  fails(await edit({ operations: [set({ cell: "D1", formula: "='供应商报价'!B2" })] }), /供应商报价.*copy_values/);
  fails(await edit({ operations: [set({ cell: "D1", formula: '=INDIRECT("缺失!A1")' })] }), /动态地址.*直接引用/);
  fails(await edit({ operations: [set({ cell: "D1", formula: '=MIN(IF(1=2,5,""),IF(1=1,2,""))' })] }), /辅助列/);
});

test("mixed edits identify the exact embedded image and search accepts only parameters for its file type", async () => {
  const html = '<p>旧标题</p><table><tr><td>单价</td><td><img alt="一"><img alt="二"></td></tr></table>';
  const workspace = onlineWorkspace([{ id, type: "文档", html }, { id: "page", type: "交互 HTML", html: "render(0)" }], id);
  const { edit_online_doc:edit, grep_online_html:grepHtml, grep_online_doc:grepDoc } = fileTools(workspace);
  fails(await edit.execute({ id, list: [
    { old_text: "旧标题", new_text: "新标题" }, { old_text: 'alt="二"', new_text: 'alt="修改"' },
  ] }), /第 2 项位于 T1!B1.*edit_image.*image_index 为 2/);
  assert.equal(workspace.read({ id }).content, html);
  const result = ok(await grepHtml.execute({ id: "page", patterns:["render"] }));
  assert.equal(result.results[0].matches[0].offset, 0);
  fails(await grepHtml.execute({ id: "page", range: "A1:A1", patterns:["render"] }), /range/);
  fails(await grepDoc.execute({ id, range: "A1:A1", patterns:["单价"] }), /range/);
});
