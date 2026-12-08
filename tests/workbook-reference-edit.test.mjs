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
