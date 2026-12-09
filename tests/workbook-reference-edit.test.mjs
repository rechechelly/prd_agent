import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// The Agent tools initialize storage on import. Keep the test away from the user's workspace.
const directory = await mkdtemp(path.join(tmpdir(), "xuye-workbook-reference-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});
const { createAgentTools } = await import("../server/agent/tools.mjs");
const { selectionScope } = await import("../server/agent/selection.mjs");
const { workbookReferences } = await import("../server/agent/workbook-references.mjs");
const { onlineWorkspace } = await import("../server/workspace/online-files.mjs");

const sheet = "成本分摊总表";
const writeIncome = [
  { op: "set_cells", sheet, cells: [{ cell: "E2", value: "收入金额（税后）" }] },
  { op: "fill_range", sheet, range: "E3:E13", formula: "=ROUND(C3/1.06,2)" },
];

function fixture(extraCells = {}) {
  const cells = {
    A1: { value: sheet }, A2: { value: "月份" }, B2: { value: "项目" },
    C2: { value: "收入金额" }, D2: { value: "成本" }, ...extraCells,
  };
  for (let row = 3; row <= 13; row++) cells["C" + row] = { value: row * 106 };
  const tab = { id: "sheet-1", name: sheet, cells };
  const doc = { id: "costs", type: "表格", title: sheet, workbook: { sheets: [tab] } };
  const workspace = onlineWorkspace([doc], doc.id);
  const version = workspace.read({ id: doc.id }).content_version;
  const ref = { kind: "sheet_range", id: doc.id, sheet: tab.id, ranges: ["A1:D13"], version };
  const references = workbookReferences([ref], doc);
  const tools = createAgentTools({
    workspace, scope: selectionScope([ref], doc.id, doc), sheetReferences: references,
    env: { cwd: directory }, network: {}, imageTool: { name: "read_online_image" },
    compactTool: { name: "compact_context" },
  });
  const tool = tools.find(tool => tool.name === "edit_online_table");
  const edit = (operations, base_version = version) => tool.execute({ id: doc.id, base_version, operations });
  return { workspace, doc, references, ref, edit };
}

test("a workbook reference supplies context for a new column beyond A1:D13", async () => {
  const { workspace, doc, references, edit } = fixture();
  const originalCells = structuredClone(doc.workbook.sheets[0].cells);
  assert.deepEqual(references[0].ranges, ["A1:D13"]);
  assert.equal(references[0].cells.find(cell => cell.address === "C13").value, 1378);
  const reply = await edit(writeIncome);
  assert.equal(reply.isError, false, reply.output[0].text);

  const saved = workspace.target(doc.id).workbook.sheets[0].cells;
  for (const [address, cell] of Object.entries(originalCells)) assert.deepEqual(saved[address], cell);
  assert.equal(saved.E2.value, "收入金额（税后）");
  const result = workspace.read({ id: doc.id, sheet, range: "E3:E13" });
  assert.equal(result.cells.length, 11);
  for (const [i, cell] of result.cells.entries()) {
    assert.equal(cell.formula, "=ROUND(C" + (i + 3) + "/1.06,2)");
    assert.equal(cell.value, (i + 3) * 100);
  }
});

test("inserting a column preserves existing data to the right of the reference", async () => {
  const previous = { value: "保留备注", style: { bold: true } };
  const { workspace, doc, edit } = fixture({ E3: previous });
  const reply = await edit([{ op: "insert_columns", sheet, at: 5 }, ...writeIncome]);
  assert.equal(reply.isError, false, reply.output[0].text);
  const { cells } = workspace.target(doc.id).workbook.sheets[0];
  assert.deepEqual(cells.F3, previous);
  assert.equal(cells.E3.formula, "=ROUND(C3/1.06,2)");
});

test("stale selections, stale writes and invalid batches preserve the workbook", async () => {
  const { workspace, doc, ref, edit } = fixture();
  const badBatch = await edit([writeIncome[0], { ...writeIncome[1], sheet: "缺少的工作表" }]);
  assert.equal(badBatch.isError, true);
  assert.match(badBatch.output[0].text, /第 2 项/);
  assert.deepEqual(workspace.changes, []);
  assert.equal(workspace.read({ id: doc.id }).content_version, ref.version);

  const changed = await edit([{ op: "set_cells", sheet, cells: [{ cell: "C3", value: 350 }] }]);
  assert.equal(changed.isError, false, changed.output[0].text);
  const newVersion = JSON.parse(changed.output[0].text).content_version;
  assert.notEqual(newVersion, ref.version);
  assert.throws(() => workbookReferences([ref], workspace.target(doc.id)), { status: 409 });
  const staleWrite = await edit(writeIncome, ref.version);
  assert.equal(staleWrite.isError, true);
  assert.match(staleWrite.output[0].text, /版本已变化/);
  assert.equal(workspace.read({ id: doc.id }).content_version, newVersion);
});

test("merged ranges round trip through Agent writes, versioned reads and a quote inside the merge", async () => {
  const { workspace, doc, edit, ref } = fixture();
  const merge = { op: "merge_cells", sheet, range: "F2:H4" };
  const reply = await edit([
    { op: "set_cells", sheet, cells: [{ cell: "F2", formula: "=C3+C4" }] }, merge,
  ]);
  assert.equal(reply.isError, false, reply.output[0].text);
  const version = JSON.parse(reply.output[0].text).content_version;
  assert.deepEqual(workspace.read({ id: doc.id }).sheets[0].merges, ["F2:H4"]);
  const inner = workspace.read({ id: doc.id, sheet, range: "H4" });
  assert.deepEqual(inner.merges, ["F2:H4"]);
  assert.equal(inner.cells.length, 1);
  assert.equal(inner.cells[0].address, "F2");
  assert.equal(inner.cells[0].value, 742);
  const [quoted] = workbookReferences([{ ...ref, ranges: ["H4"], version }], workspace.target(doc.id));
  assert.deepEqual(quoted.merges, inner.merges);
  assert.equal(quoted.cells[0].address, "F2");
  assert.equal(quoted.cells[0].formula, "=C3+C4");

  const again = await edit([merge], version);
  assert.equal(JSON.parse(again.output[0].text).content_version, version);
  for (const invalid of [
    { ...merge, range: "D4:F5" },
    { op: "unmerge_cells", sheet, range: "F2:G3" },
    { op: "set_cells", sheet, cells: [{ cell: "H4", value: "看不见" }] },
  ]) {
    const rejected = await edit([{ op: "set_cells", sheet, cells: [{ cell: "E1", value: "撤销本批" }] }, invalid], version);
    assert.equal(rejected.isError, true);
    assert.match(rejected.output[0].text, /第 2 项/);
    assert.equal(workspace.read({ id: doc.id }).content_version, version);
  }
  const split = await edit([{ op: "unmerge_cells", sheet, range: "H4" },
    { op: "set_cells", sheet, cells: [{ cell: "H4", value: 0 }] }], version);
  assert.equal(split.isError, false, split.output[0].text);
  assert.equal(workspace.read({ id: doc.id, sheet, range: "F2" }).cells[0].value, 742);
  assert.equal(workspace.read({ id: doc.id, sheet, range: "H4" }).cells[0].value, 0);
});

test("workbook merge protects occupied cells, preserves styles, and checks limits before expanding", async () => {
  const { workspace, doc, edit, ref } = fixture({
    G3: {value: false, style: {bold: true}}, H3: {formula: "=0"},
  });
  const merge = { op: "merge_cells", sheet, range: "F2:H4" };
  for (const invalid of [merge, { ...merge, range: "A1:XFD1048576" }, { ...merge, range: "F2" }]) {
    const reply = await edit([invalid]);
    assert.equal(reply.isError, true, JSON.stringify(invalid));
    assert.equal(workspace.read({id:doc.id}).content_version, ref.version);
  }
  const ok = await edit([{ ...merge, discard_covered: true }]);
  assert.equal(ok.isError, false, ok.output[0].text);
  const cells = workspace.target(doc.id).workbook.sheets[0].cells;
  assert.deepEqual(cells.G3, {style:{bold:true}});
  assert.equal(cells.H3, undefined);
});

test("read a merge beyond the bounded summary and report its full extent in a sparse sheet", () => {
  const book = {sheets:[{id:"s", name:"明细", cells:{}, merges:Array.from({length:45}, (_,i) => "E"+(50+i)+":G"+(50+i))}]};
  const doc = {id:"sparse",title:"稀疏表", type:"表格", workbook:book};
  const workspace = onlineWorkspace([doc], doc.id);
  const [summary] = workspace.read({id:doc.id}).sheets;
  assert.deepEqual([summary.merge_count, summary.merges.length, summary.merges_truncated, summary.rows, summary.columns],
    [45,32,true,94,7]);
  const block = workspace.read({id:doc.id,sheet:"s",range:"F90:G94"});
  assert.deepEqual(block.merges, book.sheets[0].merges.slice(-5));
  assert.deepEqual(block.cells.map(c => c.address), ["E90","E91","E92","E93","E94"]);
});

test("a malformed worksheet operation points to the unsupported field and gives a valid retry shape", async () => {
  const { edit } = fixture();
  const wrong = await edit([{ op: "merge_cells", sheet, cell: "F1", end: "G1" }]);
  assert.equal(wrong.isError, true);
  assert.doesNotMatch(wrong.output[0].text, /不支持字段 operations\.0\.sheet/);
  assert.match(wrong.output[0].text, /range/);
  const corrected = await edit([{ op: "merge_cells", sheet, range: "F1:G1" }]);
  assert.equal(corrected.isError, false, corrected.output[0].text);
});

test("merging empty neighbours then splitting again leaves no pending change", async () => {
  const { workspace, edit, ref } = fixture();
  const result = await edit([
    { op:"merge_cells", sheet, range:"F2:G2" }, { op:"unmerge_cells", sheet, range:"G2" },
  ]);
  assert.equal(result.isError, false);
  assert.equal(JSON.parse(result.output[0].text).content_version, ref.version);
  assert.deepEqual(workspace.changes, []);
});

test("last Excel cell, formula errors and out-of-bounds retries use the real Agent tool", async () => {
  const { workspace, doc, edit, ref } = fixture();
  const far = { op: "set_cells", sheet, cells: [{ cell: "XFD1048576", formula: "=1/0" }] };
  const batch = await edit([far, { op:"fill_range", sheet, range:"XFD1048576:XFE1048576", value:0 }]);
  assert.equal(batch.isError, true);
  assert.match(batch.output[0].text, /第 2 项.*范围/);
  assert.equal(workspace.read({ id:doc.id }).content_version, ref.version);
  const invalid = await edit([far]);
  const result = JSON.parse(invalid.output[0].text);
  assert.equal(result.sample[0].formula_status, "error");
  assert.equal(result.sample[0].error, "#DIV/0!");
  assert.equal(result.sample[0].value, null);
  const fixed = await edit([{ op:"set_cells",sheet,cells:[{cell:"XFD1048576",formula:"=$C$3+1"}] }], result.content_version);
  assert.equal(fixed.isError, false);
  assert.equal(workspace.read({id:doc.id,sheet,range:"$XFD$1048576"}).cells[0].value, 319);
});

test("only_empty fills skip merged neighbours and retain the physical series offsets", async () => {
  const {workspace,doc,edit} = fixture();
  const result = await edit([
    {op:"merge_cells",sheet,range:"A1:B1"},
    {op:"fill_range",sheet,range:"A1:C1",series:{start:1,step:1},only_empty:true},
  ]);
  assert.equal(result.isError,false,result.output[0].text);
  assert.deepEqual(workspace.read({id:doc.id,sheet,range:"A1:C1"}).cells.map(c => c.value), [sheet,3]);
});
