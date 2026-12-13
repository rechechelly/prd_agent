import { compute, errorText } from "xlcalc";
import { engineFormula, normalizeFormulaSeparators } from "./excel-formula-syntax.mjs";
import { formulaTokens, renaming, rewriteFormula } from "../node_modules/xlcalc/dist/structure/rewrite.js";
import { copyTransform, deleteSpan, insertSpan } from "../node_modules/xlcalc/dist/structure/transform.js";
import { shiftTransform } from "../node_modules/xlcalc/dist/structure/shift.js";
import { sheetKey } from "../node_modules/xlcalc/dist/syntax/print.js";
import { cellIndices } from "./table-cells.mjs";
import { applyRowVisibility } from "./workbook-formula-visibility.mjs";
import { WORKBOOK_LIMITS } from "./workbook-limits.mjs";

export const { rows: MAX_ROWS, columns: MAX_COLS } = WORKBOOK_LIMITS;
export function coordinate(address) {
  const { row, column } = cellIndices(String(address).replaceAll("$", "").toUpperCase());
  if (row >= MAX_ROWS || column >= MAX_COLS) throw RangeError("单元格超出工作表范围");
  return { row: row + 1, column: column + 1 };
}

// The engine tokenizes without the leading "=". Normalizing separators preserves
// token offsets, so the edits can be applied to the user's original spelling.
function rewriteReferences(formula, owner, nextOwner, transform) {
  const source = formula.slice(1);
  const tokens = formulaTokens(normalizeFormulaSeparators(source), false);
  if (!tokens) return formula;
  const names = new Map();
  for (const token of tokens) {
    if (token.sheet) names.set(sheetKey(token.sheet), token.sheet);
  }
  return "=" + rewriteFormula(source, owner, nextOwner, transform, names, tokens);
}

export function referencedSheets(formula) {
  const tokens = formulaTokens(normalizeFormulaSeparators(formula.slice(1)), false) ?? [];
  return new Set(tokens.map(token => token.sheet).filter(Boolean));
}

// Bind local references when evaluating a standalone expression outside the source sheet.
export function qualifyFormula(formula, owner, destination) {
  return rewriteReferences(formula, owner, destination, { ref: () => undefined });
}

// Sorting moves whole records. Only references into the moving record
// follow it. References to a separate source sheet or lookup block stay put.
export function sortedRowFormula(formula, owner, row, destination, left, right) {
  const shift = copyTransform(destination - row, 0);
  return rewriteReferences(formula, owner, owner, {
    copy: true,
    ref(site) {
      const { r, c } = site.area;
      if (sheetKey(site.sheet) === sheetKey(owner) && r.lo.i === row - 1 && r.hi.i === row - 1 &&
          c.lo.i >= left - 1 && c.hi.i <= right - 1) return shift.ref(site);
    },
  });
}

export function translateFormula(formula, rows, columns) {
  if (!rows && !columns) return formula;
  return rewriteReferences(formula, "", "", copyTransform(rows, columns));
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
export function restructureFormula(formula, owner, target, op, adjustSpan) {
  const key = sheetKey(target);
  if (op.op === "rename_sheet") {
    const nextOwner = sheetKey(owner) === key ? op.name : owner;
    return rewriteReferences(formula, owner, nextOwner, renaming(new Map([[key, op.name]])));
  }
  if (op.op === "delete_sheet") {
    return rewriteReferences(formula, owner, owner, {
      ref: ({ sheet }) => sheetKey(sheet) === key ? "gone" : undefined,
      sheet: name => sheetKey(name) === key ? null : undefined,
    });
  }
  const axis = op.op.endsWith("_rows") ? "r" : "c";
  const adjust = adjustSpan ?? (op.op.startsWith("insert_") ? insertSpan : deleteSpan);
  return rewriteReferences(formula, owner, owner, shiftTransform(target, axis, op.at - 1, op.count ?? 1, adjust));
}

class FormulaError extends Error {}

// SUMIFS materializes each criteria range. It must be able to read a full
// worksheet column even though writing a large spilled array has a lower limit.
const calcLimits = { formulas: WORKBOOK_LIMITS.cells, cells: MAX_ROWS, spill: 100000 };
const excelError = /^#(?:DIV\/0!|N\/A|NAME\?|VALUE!|REF!|NUM!|NULL!|SPILL!|CALC!)$/;

function formulaResults(book, projectFormula) {
  let usesVisibility = false;
  const sheets = book.sheets.map(sheet => {
    const cells = Object.create(null);
    for (const key of Object.keys(sheet.cells)) {
      const cell = sheet.cells[key];
      if (cell.formula) {
        const formula = engineFormula(cell.formula);
        cells[key] = { formula: projectFormula ? projectFormula(formula) : formula };
        usesVisibility ||= /\b(?:SUBTOTAL|AGGREGATE)\s*\(/i.test(cells[key].formula);
      } else if (cell.excelError) cells[key] = { formula: excelError.test(cell.value) ? cell.value : "#VALUE!" };
      else if (cell.value != null) cells[key] = { value: cell.value };
    }
    return { name: sheet.name, cells, ...(sheet.merges?.length && { merges: sheet.merges }) };
  });
  const input = { dateSystem: book.date1904 ? 1904 : 1900, sheets };
  // Excel's NOW serial represents local wall time, without a timezone offset.
  const now = new Date();
  const clock = { now: new Date(+now - now.getTimezoneOffset() * 60000).toISOString(), seed: Math.floor(Math.random() * 0x100000000) };
  const options = { execution: "closures", display: false, limits: calcLimits, clock };
  if (usesVisibility) applyRowVisibility(book, sheets, () => computeProjection(input, options));
  return computeProjection(input, options);
}

function computeProjection(input, options) {
  const { sheets } = input;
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

function workbookReader(workbook, projectFormula) {
  const names = new Map(workbook.sheets.map(s => [s.name.toLowerCase(), s]));
  const ids = new Map(workbook.sheets.map(s => [s.id, s]));
  const sheetById = id => ids.get(id) ?? names.get(String(id).toLowerCase());
  let calculated;
  function read(sheet, address) {
    const cell = sheet.cells[address];
    if (cell?.excelError) throw new FormulaError(String(cell.value));
    if (!cell?.formula) return cell?.value ?? null;
    calculated ??= formulaResults(workbook, projectFormula);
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
  ? String(value).toUpperCase() : String(value ?? ""), projectFormula) {
  const { sheetById, read } = workbookReader(workbook, projectFormula);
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
