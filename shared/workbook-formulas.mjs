import { compute, errorText } from "xlcalc";
import { engineFormula } from "./excel-formula-syntax.mjs";
import { cellAddress, cellIndices } from "./table-cells.mjs";

export const MAX_ROWS = 1048576,
  MAX_COLS = 16384;
export function coordinate(address) {
  const { row, column } = cellIndices(String(address).replaceAll("$", "").toUpperCase());
  if (row >= MAX_ROWS || column >= MAX_COLS) throw RangeError("单元格超出工作表范围");
  return { row: row + 1, column: column + 1 };
}

// Keep text literals and quoted sheet names intact when moving a formula.
const reference =
  /(?:(?:'((?:[^']|'')+)'|([\p{L}_][\p{L}\p{N}_.]*))!)?(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)(?![\p{L}\p{N}_.(])/iuy;
const literal = /"(?:[^"]|"")*"/y;
const rangeSeparator = /\s*:\s*/y;
const qualifier = (name) =>
  /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name) ? name + "!" : "'" + name.replaceAll("'", "''") + "'!";
const sameName = (left, right) => left?.toLowerCase() === right?.toLowerCase();
const within = (r, c) => r > 0 && r <= MAX_ROWS && c > 0 && c <= MAX_COLS;
function refAt(source, index) {
  reference.lastIndex = index;
  const m = reference.exec(source);
  if (!m) return;
  const label = m[4].toUpperCase(),
    r = Number(m[6]),
    c = cellIndices(label + "1").column + 1;
  if (!within(r, c)) return;
  return {
    end: reference.lastIndex,
    sheet: m[1]?.replaceAll("''", "'") ?? m[2],
    row: r,
    col: c,
    lockRow: !!m[5],
    lockCol: !!m[3],
  };
}
function printRef(ref) {
  if (!within(ref.row, ref.col)) return "#REF!";
  return (
    (ref.sheet ? qualifier(ref.sheet) : "") +
    (ref.lockCol ? "$" : "") +
    cellAddress(1, ref.col).slice(0, -1) +
    (ref.lockRow ? "$" : "") +
    ref.row
  );
}
function rewrite(formula, adjust) {
  let out = "",
    i = 0;
  while (i < formula.length) {
    literal.lastIndex = i;
    const text = literal.exec(formula);
    if (text) {
      out += text[0];
      i = literal.lastIndex;
      continue;
    }
    const ref = (i === 0 || !/[\p{L}\p{N}_.]/u.test(formula[i - 1])) && refAt(formula, i);
    if (!ref) {
      out += formula[i++];
      continue;
    }
    rangeSeparator.lastIndex = ref.end;
    const end = rangeSeparator.test(formula) && refAt(formula, rangeSeparator.lastIndex);
    const part = formula.slice(i, end ? end.end : ref.end);
    out += adjust(ref, end, part);
    i = end ? end.end : ref.end;
  }
  return out;
}
export function translateFormula(formula, rows, columns) {
  const move = (r) =>
    printRef({ ...r, row: r.row + (r.lockRow ? 0 : rows), col: r.col + (r.lockCol ? 0 : columns) });
  return rewrite(formula, (a, b) => joinReferences(move(a), b && move(b)));
}

function joinReferences(first, last) {
  if (first === "#REF!" || last === "#REF!") return "#REF!";
  return last ? first + ":" + last : first;
}

// A structural delete shrinks an intersecting range; a deleted single reference becomes #REF!.
export function moveInterval(a, b, at, count, insert) {
  const low = Math.min(a, b),
    high = Math.max(a, b);
  let first, last;
  if (insert) {
    first = low < at ? low : low + count;
    last = high < at ? high : high + count;
  } else {
    if (low >= at && high < at + count) return null;
    first = low < at ? low : Math.max(low - count, at);
    last = high < at ? high : Math.max(at - 1, high - count);
  }
  return a <= b ? [first, last] : [last, first];
}
export function restructureFormula(formula, owner, target, op) {
  return rewrite(formula, (a, b, original) => {
    const first = sameName(a.sheet || owner, target);
    const last = b && sameName(b.sheet || a.sheet || owner, target);
    if (!first && !last) return original;
    if (op.op === "rename_sheet") {
      if (a.sheet && first) a.sheet = op.name;
      if (b?.sheet && last) b.sheet = op.name;
    } else if (op.op === "delete_sheet") return "#REF!";
    else {
      const dimension = op.op.endsWith("_rows") ? "row" : "col";
      const move = (x, y) => moveInterval(x, y, op.at, op.count ?? 1, op.op.startsWith("insert_"));
      if (first && last) {
        const interval = move(a[dimension], b[dimension]);
        if (!interval) return "#REF!";
        [a[dimension], b[dimension]] = interval;
      } else {
        const changed = first ? a : b;
        const interval = move(changed[dimension], changed[dimension]);
        if (!interval) return "#REF!";
        changed[dimension] = interval[0];
      }
    }
    return joinReferences(printRef(a), b && printRef(b));
  });
}

class FormulaError extends Error {}

const calcLimits = { formulas: 200000, cells: 100000, spill: 100000 };
const excelError = /^#(?:DIV\/0!|N\/A|NAME\?|VALUE!|REF!|NUM!|NULL!|SPILL!|CALC!)$/;

function formulaResults(book) {
  const sheets = book.sheets.map(sheet => {
    const cells = Object.create(null);
    for (const [key, cell] of Object.entries(sheet.cells)) {
      if (cell.formula) cells[key] = { formula: engineFormula(cell.formula) };
      else if (cell.excelError) cells[key] = { formula: excelError.test(cell.value) ? cell.value : "#VALUE!" };
      else if (cell.value != null) cells[key] = { value: cell.value };
    }
    return { name: sheet.name, cells, ...(sheet.merges?.length && { merges: sheet.merges }) };
  });
  const input = { dateSystem: book.date1904 ? 1904 : 1900, sheets };
  // Excel's NOW serial represents local wall time, without a timezone offset.
  const now = new Date();
  const clock = { now: new Date(+now - now.getTimezoneOffset() * 60000).toISOString(), seed: Math.floor(Math.random() * 0x100000000) };
  const options = { execution: "closures", display: false, limits: calcLimits, clock };
  let results;
  // A limit aborts xlcalc's whole pass. Isolate individual oversized arrays in
  // this projection, with bounded retries for a workbook full of invalid arrays.
  for (let attempt = 0; attempt <= 8; attempt++) {
    try {
      results = compute(input, options);
      break;
    } catch (error) {
      if (error.code !== "limit") throw error;
      const location = error.cell;
      const overBudget = location && sheets.find(s => s.name === location.sheet)?.cells[location.cell];
      if (!overBudget?.formula || overBudget.formula === "#NUM!") break;
      overBudget.formula = "#NUM!";
    }
  }
  if (!results) return new Map();
  const bySheet = new Map(results.sheets.map(s => [s.name, s.cells]));
  for (const issue of results.diagnostics) {
    // Excel holds the last value of stopped circular formulas. The workbench
    // exposes the diagnostic explicitly, including in downstream dependents.
    if (issue.kind === "cell" && (issue.error === "CYCLE" || issue.fromFile))
      bySheet.get(issue.sheet)[issue.cell].value = { error: issue.error };
  }
  return bySheet;
}

function workbookReader(workbook) {
  const names = new Map(workbook.sheets.map(s => [s.name.toLowerCase(), s]));
  const ids = new Map(workbook.sheets.map(s => [s.id, s]));
  const sheetById = id => ids.get(id) ?? names.get(String(id).toLowerCase());
  let calculated;
  function read(sheet, address) {
    const cell = sheet.cells[address];
    if (cell?.excelError) throw new FormulaError(String(cell.value));
    if (!cell?.formula) return cell?.value ?? null;
    calculated ??= formulaResults(workbook);
    const result = calculated.get(sheet.name)?.[address];
    if (!result) throw new FormulaError("#NUM!");
    if (result.value?.error) throw new FormulaError(errorText(result.value.error));
    return result.value;
  }
  return {sheetById, read};
}

export function workbookValues(workbook) {
  const { sheetById, read } = workbookReader(workbook);
  return function value(sheetId, address) {
    const sheet = sheetById(sheetId);
    if (!sheet) return "#REF!";
    try {
      return read(sheet, String(address).toUpperCase()) ?? "";
    } catch (e) {
      if (e instanceof FormulaError) return e.message;
      throw e;
    }
  };
}

// Retain the evaluator's error channel. A valid formula may return the text "#DIV/0!".
export function workbookCellDetails(workbook, format = value => typeof value === "boolean"
  ? String(value).toUpperCase() : String(value ?? "")) {
  const { sheetById, read } = workbookReader(workbook);
  return (sheetId, address) => {
    const sheet = sheetById(sheetId);
    if (!sheet) throw Error("找不到工作表");
    const key = String(address).toUpperCase(), cell = sheet.cells[key];
    const formula = cell?.formula;
    try {
      const value = read(sheet, key);
      const kind = formula ? "formula" : value === null ? "empty" : typeof value === "string" ? "text" : typeof value;
      return { kind, ...(formula && { formula, formula_status: "ok" }), value, display: format(value, cell?.style, !!workbook.date1904) };
    } catch (e) {
      if (!(e instanceof FormulaError)) throw e;
      return { kind: formula ? "formula" : "error", ...(formula && { formula, formula_status: "error" }),
        value: null, display: e.message, error: e.message };
    }
  };
}
