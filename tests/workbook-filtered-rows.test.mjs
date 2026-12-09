import assert from "node:assert/strict";
import test from "node:test";
import { applyWorkbookOperations, deleteFilteredRows, workbookValues } from "../shared/workbook.mjs";

test("deleting filtered rows preserves other rows, layout and cross-sheet references", () => {
  const sheet = {
    id: "data", name: "交易", freeze: {rows: 4, columns: 1}, merges: ["E2:E7"],
    filterRange: "A1:D8", filterHeaderRow: 1, filters: {A: {hiddenRows: [3, 5, 7]}},
    rowHeights: {2: 30, 3: 41, 5: 47}, hiddenRows: [5], cells: {},
  };
  for (let r = 1; r <= 8; r++) {
    sheet.cells["A" + r] = {value: r};
    sheet.cells["B" + r] = {formula: "=A" + r + "*$D$1"};
  }
  sheet.cells.D1 = {value: 10};
  const formulas = [
    "='交易'!A2", "='交易'!$B$3", "=SUM('交易'!A2:A6)", "=SUM('交易'!A:A)",
    "=SUM('交易'!3:7)", "=SUM('交易'!B1048570:B1048576)", "=SUM('交易'!A7:A3)",
  ];
  const other = {id: "result", name: "汇总", cells: Object.fromEntries(
    formulas.map((formula, i) => ["A" + (i + 1), {formula}]))};
  const book = {sheets: [sheet, other]};
  for (const rows of [[1, 3, 5], [0, 3, 4, 7], [3], [0, 1, 2, 3, 4, 5, 6, 7]]) {
    const sequential = applyWorkbookOperations(book, rows.toReversed().map(row => ({
      sheet: sheet.id, op: "delete_rows", at: row + 1, count: 1,
    })));
    assert.deepEqual(deleteFilteredRows(book, sheet, rows), sequential);
  }
  const retained = deleteFilteredRows(book, sheet, [1, 3, 5]);
  const value = workbookValues(retained);
  assert.equal(value("result", "A1"), "#REF!");
  assert.equal(value("result", "A2"), 30);
  assert.equal(value("result", "A3"), 8);
  assert.equal(deleteFilteredRows(book, sheet, []), book);
});

test("alternating filtered records across a large range can be removed in one pass", () => {
  const count = 20000, cells = {}, visible = [];
  for (let row = 1; row <= count; row++) {
    cells["A" + row] = {value: row};
    if (row % 2 === 0) visible.push(row - 1);
  }
  const sheet = {id: "data", name: "交易", cells};
  const {sheets: [result]} = deleteFilteredRows({sheets: [sheet]}, sheet, visible);
  assert.equal(Object.keys(result.cells).length, count / 2);
  for (let row = 1; row <= count / 2; row++) assert.equal(result.cells["A" + row].value, 2 * row - 1);
});
