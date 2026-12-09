import assert from "node:assert/strict";
import test from "node:test";
import { applyWorkbookOperations, WORKBOOK_LIMITS } from "../shared/workbook.mjs";
import { translateFormula, workbookCellDetails, workbookValues } from "../shared/workbook-formulas.mjs";

function fixture() {
  return {sheets: [
    {id: "detail", name: "成本 明细", cells: {
      A1: {value: "分类"}, B1: {value: "成本"}, C1: {value: "收入"},
      A2: {value: "教育"}, B2: {value: 2}, C2: {value: 6},
      A3: {value: "教育"}, B3: {value: 3}, C3: {value: 7},
    }},
    {id: "summary", name: "汇总", cells: {A1: {value: "教育"}}},
  ]};
}

test("a full batch of formulas calculates alongside an existing cross-sheet formula", () => {
  const rows = WORKBOOK_LIMITS.batchCells;
  const book = applyWorkbookOperations({sheets: [
    {id: "detail", name: "Detail", cells: {}},
    {id: "summary", name: "Summary", cells: {A1: {formula: "=Detail!A" + rows + "+1"}}},
  ]}, [{op: "fill_range", sheet: "detail", range: "A1:A" + rows, formula: "=ROW()"}]);
  const value = workbookValues(book);
  for (let row = 1; row <= rows; row++) assert.equal(value("detail", "A" + row), row);
  assert.equal(value("summary", "A1"), rows + 1);
});

test("conditional totals can read a full column past row 100000", () => {
  const data = fixture();
  Object.assign(data.sheets[0].cells, {
    A125005: {value: "教育"}, B125005: {value: 1.5}, C125005: {value: 6},
    A125006: {value: "教育"}, B125006: {value: 4}, C125006: {value: 9},
  });
  const sums = data.sheets[1].cells;
  sums.B1 = {formula: "=SUMIFS('成本 明细'!B:B,'成本 明细'!A:A,A1,'成本 明细'!C:C,6)"};
  sums.C1 = {formula: "=COUNTIFS('成本 明细'!A1:A150000,A1,'成本 明细'!C1:C150000,6)"};
  const value = workbookValues(data);
  assert.equal(value("summary", "B1"), 3.5);
  assert.equal(value("summary", "C1"), 2);
});

test("visible totals reflect hidden rows and filters on formatted formulas, including cross-sheet totals", () => {
  const data = fixture(), source = data.sheets[0], summary = data.sheets[1].cells;
  source.cells.C2 = {formula: "=B2/10", style: {format: "percent"}};
  source.cells.C3 = {formula: "=B3/10", style: {format: "percent"}};
  source.cells.A4 = {value: "教育"};
  source.cells.B4 = {value: 11};
  summary.B1 = {formula: "=SUBTOTAL(9,'成本 明细'!B2:B4)"};
  summary.C1 = {formula: "=SUBTOTAL(109,'成本 明细'!B2:B4)"};
  summary.D1 = {formula: "=AGGREGATE(9,5,'成本 明细'!B2:B4)"};
  summary.E1 = {formula: "=SUMIFS('成本 明细'!B:B,'成本 明细'!A:A,A1)"};
  const totals = () => {
    const read = workbookValues(data);
    return ["B1", "C1", "D1", "E1"].map(key => read("summary", key));
  };
  source.hiddenRows = [2];
  assert.deepEqual(totals(), [16, 14, 14, 16]);
  delete source.hiddenRows;
  source.filterHeaderRow = 1;
  source.filterRange = "A1:C3";
  source.filters = {C: {values: ["20.00%"]}};
  assert.deepEqual(totals(), [13, 13, 13, 16]);
  source.hiddenRows = [2];
  summary.F1 = {formula: "=AGGREGATE(9,4,'成本 明细'!B2:B4)"};
  summary.G1 = {formula: "=SUBTOTAL(9,'成本 明细'!B2,'成本 明细'!B3:B4)+SUBTOTAL(109,'成本 明细'!B2:B4)"};
  assert.deepEqual(totals(), [13, 11, 11, 16]);
  const mixed = workbookValues(data);
  assert.equal(mixed("summary", "F1"), 16);
  assert.equal(mixed("summary", "G1"), 24);
  delete source.hiddenRows;
  source.filters = {C: {hiddenRows: [2]}};
  assert.deepEqual(totals(), [14, 14, 14, 16]);
  delete source.filters;
  assert.deepEqual(totals(), [16, 16, 16, 16]);
});

test("filling a conditional total across columns moves only its relative ranges", () => {
  const formula = "=SUMIFS('成本 明细'!B:B;'成本 明细'!$A:$A;$A$1)";
  const book = applyWorkbookOperations(fixture(), [{op: "fill_range", sheet: "summary", range: "B1:C1", formula}]);
  assert.equal(book.sheets[1].cells.B1.formula, formula);
  assert.equal(book.sheets[1].cells.C1.formula, formula.replace("!B:B", "!C:C"));
  const value = workbookValues(book);
  assert.deepEqual(["B1", "C1"].map(key => value("summary", key)), [5, 13]);
  assert.equal(translateFormula('=SUM(2:3,$2:$3,A$1,"A:A")', 1, 1), '=SUM(3:4,$2:$3,B$1,"A:A")');
  assert.equal(translateFormula("=SUM(A:A)", 0, -1), "=SUM(#REF!)");
});

test("whole-column and whole-row totals survive sheet renames and structural edits", () => {
  const data = fixture();
  data.sheets[1].cells.B1 = {formula: "=SUMIFS('成本 明细'!B:B,'成本 明细'!$A:$A,$A$1)"};
  data.sheets[1].cells.C1 = {formula: "=SUM('成本 明细'!2:2)"};
  const book = applyWorkbookOperations(data, [
    {op: "rename_sheet", sheet: "detail", name: "Q1's 明细"},
    {op: "insert_rows", sheet: "detail", at: 2},
    {op: "insert_columns", sheet: "detail", at: 2},
  ]);
  const cells = book.sheets[1].cells;
  assert.equal(cells.B1.formula, "=SUMIFS('Q1''s 明细'!C:C,'Q1''s 明细'!$A:$A,$A$1)");
  assert.equal(cells.C1.formula, "=SUM('Q1''s 明细'!3:3)");
  const value = workbookValues(book);
  assert.deepEqual(["B1", "C1"].map(key => value("summary", key)), [5, 8]);
  const removed = applyWorkbookOperations(book, [{op: "delete_columns", sheet: "detail", at: 3}]);
  const detail = workbookCellDetails(removed)("summary", "B1");
  assert.equal(detail.formula_status, "error");
  assert.equal(detail.error, "#REF!");
  const deleted = applyWorkbookOperations(book, [{op: "delete_sheet", sheet: "detail"}]);
  assert.equal(workbookValues(deleted)("summary", "C1"), "#REF!");
});
