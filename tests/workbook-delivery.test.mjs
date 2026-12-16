import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createWorkbook, workbookFillBounds } from "../shared/workbook.mjs";
import { replayWorkbookEdit } from "../shared/workbook-review.mjs";
import { workbookPreview } from "../src/workspace/workbook-review.js";
import { packWorkspace, rememberWorkspace } from "../src/workspace/save-records.js";

const directory = await mkdtemp(path.join(tmpdir(), "xuye-workbook-delivery-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { contentVersion, onlineWorkspace } = await import("../server/workspace/online-files.mjs");
const { onlineTableTool } = await import("../server/agent/table-tool.mjs");
const { recordWorkspaceFiles, acknowledgeDeliveries } = await import("../server/workspace/generation-log.mjs");
const { expandWorkspace, replaceWorkspace, workspaceRow, invalidateWorkspace } = await import("../server/workspace/state.mjs");
const { workspaceCheckpoints, readWorkspaceCheckpoint } = await import("../server/agent/workspace-checkpoint.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});
const version = book => contentVersion(JSON.stringify(book));
const workspace = docs => ({ docs, folders: [], chats: [] });

test("newly generated workbook exceeding 12 MB can be recovered and saved by delivery ID", async () => {
  const state = workspace([{ id: "request", type: "文档", title: "任务", html: "" }]);
  const draft = onlineWorkspace(state.docs, "request");
  const created = draft.create({ title: "生成账单", type: "spreadsheet", parent_id: null });
  const run = operations => draft.editWorkbook(draft.target(created.id),
    version(draft.target(created.id).workbook), operations);
  const fill = { op: "fill_range", sheet: "Sheet1", value: "交易说明".repeat(32) };
  const result = run([{ ...fill, range: "A1:A100000" }]);
  assert.ok(Buffer.byteLength(JSON.stringify(draft.target(created.id).workbook)) > 12_000_000);
  assert.equal(draft.deliveryFiles[0].workbook, undefined);
  const output = recordWorkspaceFiles("request", draft.deliveryFiles, draft.deliveryChanges, "生成账单");
  assert.ok(Buffer.byteLength(JSON.stringify(output)) < 1200);
  const { workbookEdit, ...file } = output.files[0];
  file.workbook = await workbookPreview(createWorkbook(), workbookEdit);
  file.workspaceChangeRuns = [output.runId];
  assert.equal(file.workbook.sheets[0].cells.A100000.value, fill.value);
  rememberWorkspace(state);
  const batch = packWorkspace(workspace([...state.docs, file]));
  assert.ok(JSON.stringify(batch.packed).length < 1000);
  const saved = expandWorkspace(batch.packed, state);
  replaceWorkspace(1, saved);
  acknowledgeDeliveries(saved.docs);
  invalidateWorkspace();
  assert.equal(version(workspaceRow().data.docs.at(-1).workbook), result.content_version);
  assert.equal(db.prepare("SELECT count(*) AS n FROM pending_deliveries WHERE run=?").get(output.runId).n, 0);
});

test("fill budget counts expanded UTF-8 bytes and keeps the single-batch cell limit", () => {
  const fill = { range: "A1:A100000", series: { values: ["单".repeat(448)] } };
  assert.throws(() => workbookFillBounds(fill), /本次填充.*128 MiB/);
  assert.equal(workbookFillBounds({ ...fill, series: { values: ["单".repeat(447)] } }).count, 100000);
  assert.throws(() => workbookFillBounds({ range: "A1:A200001", value: 0 }), /20 万/);
});

test("paused workbook drafts restore from one original across repeated checkpoints", async () => {
  const file = { id: "paused-ledger", title: "账单", type: "表格", workbook: createWorkbook() };
  file.workbook.sheets[0].cells.B10 = { value: "原值".repeat(10000) };
  const draft = onlineWorkspace([file], file.id);
  const checkpoints = workspaceCheckpoints(directory, {}, () => ({ entries: draft.entries, changes: draft.changes }));
  for (const value of [1, 2]) {
    draft.editWorkbook(draft.target(file.id), version(draft.target(file.id).workbook),
      [{ op: "set_cells", sheet: "Sheet1", cells: [{ cell: "C1", value }] }]);
    const snapshot = await checkpoints.snapshot();
    assert.ok((await readFile(path.join(directory, snapshot))).length < 1500);
    const restored = await readWorkspaceCheckpoint(directory, null, { snapshot });
    assert.deepEqual(restored.changes, draft.changes);
  }
  assert.equal((await readdir(directory)).filter(file => file.startsWith("workbook-")).length, 1);
});

test("a cross-file summary of 45,000 orders replays without the external workbook", async () => {
  const source = { id: "orders", title: "交易", type: "表格", workbook: createWorkbook() };
  const report = { id: "summary", title: "月报", type: "表格", workbook: createWorkbook() };
  const cells = source.workbook.sheets[0].cells;
  const categories = ["推理", "训练", "存储"];
  const totals = categories.map(() => 0);
  for (let row = 1; row <= 45000; row++) {
    const category = row % categories.length, paid = row % 5 !== 0, amount = row % 37 + 1;
    cells["A" + row] = { value: categories[category] };
    cells["B" + row] = { value: paid ? "已付" : "撤销" };
    cells["C" + row] = { value: amount };
    if (paid) totals[category] += amount;
  }
  const draft = onlineWorkspace([source, report], report.id);
  const sheet = "业务汇总";
  const response = await onlineTableTool(draft).execute({
    id: report.id, base_version: version(report.workbook),
    operations: [
      { op: "copy_values", source: { id: source.id, sheet: "Sheet1", range: "A1:C45000" }, sheet: "Sheet1", cell: "A1" },
      { op: "add_sheet", name: sheet },
      { op: "set_cells", sheet, cells: categories.map((value, i) => ({ cell: "A" + (i + 1), value })) },
      { op: "fill_range", sheet, range: "B1:B3",
        formula: '=SUMIFS(Sheet1!$C$1:$C$45000,Sheet1!$A$1:$A$45000,A1,Sheet1!$B$1:$B$45000,"已付")' },
    ],
  });
  assert.equal(response.isError, false, response.output[0].text);
  const result = JSON.parse(response.output[0].text);
  const summary = draft.read({ id: report.id, sheet, range: "B1:B3" });
  assert.deepEqual(summary.cells.map(cell => cell.value), totals);
  assert.deepEqual(draft.deliveryChanges.map(change => change.id), [report.id]);
  const replay = replayWorkbookEdit(report.workbook, draft.deliveryChanges[0].workbookEdit);
  assert.equal(version(replay), result.content_version);
});

test("historical summary deliveries replay and protect against stale and reversed changes", async () => {
  const base = createWorkbook();
  base.sheets[0].cells = { A1: { value: "金额" }, A2: { value: 300 } };
  const file = { id: "ledger", title: "账单", type: "表格", workbook: base };
  // Previously issued reports already store resolved cell writes and their original hashes.
  const proposal = {
    baseVersion: "f1fa0001cab2bc7639dbd22fcb3568eac0f865af70b4a175b16936be2981fc09",
    version: "7726f43225f7951286745561ecf8d1b8407dc425ea872bf5b3764cd5671f1d6c",
    batches: [[
      { op: "add_sheet", name: "汇总" },
      { op: "set_cells", sheet: "汇总", cells: [
        { address: "A1", value: "合计", style: { bold: true } }, { address: "A2", value: 300 },
      ] },
    ]],
  };
  const preview = await workbookPreview(base, proposal);
  assert.equal(preview.sheets[1].cells.A2.value, 300);
  assert.equal(version(preview), proposal.version);
  assert.equal(await workbookPreview(createWorkbook(), proposal), null);
  const stale = { ...file, workbook: createWorkbook(), externalReviews: [{ workbookEdit: proposal }] };
  assert.throws(() => expandWorkspace(workspace([{ id: file.id, type: "表格", workbookSource: proposal.version }]),
    workspace([stale])), /版本已变化/);
  const legacy = { id: file.id, base: { title: file.title, parent: "", workbook: base }, workbook: preview };
  assert.deepEqual(onlineWorkspace([file], file.id, undefined, { changes: [legacy] }).deliveryChanges, [legacy]);
  const draft = onlineWorkspace([file], file.id, undefined, { changes: [{ ...legacy, workbookEdit: proposal }] });
  draft.editWorkbook(draft.target(file.id), proposal.version, [{ op: "delete_sheet", sheet: "汇总" }]);
  assert.deepEqual(draft.deliveryChanges, []);
});
