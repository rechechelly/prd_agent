import { cellFromText, cellText } from "../../../shared/workbook.mjs";
import { occurrences } from "../../editor/find-replace";
import { readAddress } from "./geometry";

export function sheetSearchMatches(sheet, geo, display, pattern, editing) {
  const groups = [];
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const pos = readAddress(key);
    if (geo.rank(pos.row) == null || geo.hiddenRows.has(pos.row) || geo.hiddenCols.has(pos.column)) continue;
    const raw = cellText(cell);
    let hits = occurrences(editing ? raw : display(key), pattern);
    if (!editing && !hits.length && cell.formula) hits = occurrences(raw, pattern);
    if (hits.length) groups.push({ ...pos, hits:hits.map(hit => ({ ...hit, key, pos })) });
  }
  return groups.sort((a,b) => a.row - b.row || a.column - b.column).flatMap(group => group.hits);
}

export function sheetReplacements(sheet, hits, replacement) {
  const values = new Map();
  for (let i = hits.length - 1; i >= 0; i--) {
    const {key,from,to} = hits[i], raw = values.get(key) ?? cellText(sheet.cells[key]);
    values.set(key, raw.slice(0,from) + replacement + raw.slice(to));
  }
  return [...values].map(([key,raw]) => {
    const cell = sheet.cells[key];
    if (cell.formula && !raw.startsWith("=")) throw Error("公式必须以 = 开头");
    const change = cell.formula ? {formula:raw} : typeof cell.value === "string" ? {value:raw} : cellFromText(raw);
    return {address:key, ...change};
  });
}
