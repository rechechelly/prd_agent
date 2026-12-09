// ExcelJS preserves formula text verbatim. Use the pinned xlcalc XLSX codec for
// formula names and LET/LAMBDA bindings without decoding the workbook twice.
import { fromFile } from "../node_modules/xlcalc/dist/xlsx/formulas/from-file.js";
import { repairPrefixes } from "../node_modules/xlcalc/dist/xlsx/formulas/repair.js";

export function fromExcelFormula(formula) {
  return /_xl(?:fn|pm|op)\./i.test(formula) ? fromFile(formula).formula : formula;
}

export function normalizeFormulaSeparators(text) {
  if (!text.includes(";")) return text;
  let depth = 0;
  return text.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\]|[{};]/g, token => {
    if (token === "{") depth++;
    if (token === "}") depth--;
    return token === ";" && !depth ? "," : token;
  });
}

export function engineFormula(formula) {
  return normalizeFormulaSeparators(fromExcelFormula(formula));
}

export function toExcelFormula(formula) {
  const text = engineFormula(formula).slice(1);
  return repairPrefixes(text)?.formula ?? text;
}
