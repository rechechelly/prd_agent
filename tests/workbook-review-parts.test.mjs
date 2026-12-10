import assert from "node:assert/strict";
import test from "node:test";
import { applyWorkbookOperations } from "../shared/workbook.mjs";
import { workbookReviewParts } from "../shared/workbook-review-parts.mjs";

const base = {sheets: [{id: "detail", name: "明细", cells: {
  A1: {value: "原值"}, B1: {value: "保留相邻数据"}, C2: {value: 3},
}}]};
function review(operations) {
  const next = applyWorkbookOperations(base, operations);
  const parts = workbookReviewParts(base, next, {batches: [operations]});
  return {next, parts, mark: (row, col) => parts.delta(false, next.sheets[0], row, col)};
}

test("逐格审阅后，全部 Keep 或 Undo 只处理剩余修改", () => {
  const {parts, mark} = review([{op: "set_cells", sheet: "detail", cells: [
    {address: "A1", value: "新版"}, {address: "D2", formula: "=C2*2"},
  ]}]);
  assert.equal(parts.count(), 2);
  const choices = {[mark(0, 0).part]: "undo"};
  const kept = parts.materialize(choices, true).sheets[0].cells;
  assert.equal(kept.A1.value, "原值");
  assert.equal(kept.D2.formula, "=C2*2");
  assert.deepEqual(parts.materialize(choices, false).sheets[0].cells, base.sheets[0].cells);
});

test("回滚插列连同该列的数据，同时保留位置独立的已采纳改动", () => {
  const {next, parts, mark} = review([
    {op: "insert_columns", sheet: "detail", at: 2, count: 1},
    {op: "set_cells", sheet: "detail", cells: [
      {address: "A1", value: "已批准"}, {address: "B1", formula: "=A1"},
    ]},
  ]);
  const column = parts.delta(false, next.sheets[0], null, 1);
  assert.equal(column.kind, "add");
  assert.equal(mark(0, 1).part, column.part);
  assert.equal(mark(0, 2), undefined);
  const mixed = parts.materialize({[mark(0, 0).part]: "keep"}, false).sheets[0].cells;
  assert.deepEqual(mixed, {...base.sheets[0].cells, A1: {value: "已批准"}});
});
