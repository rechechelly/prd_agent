import { ui } from "../../i18n.js";
import { cellFromText, cellText } from "../../../shared/workbook.mjs";
import { occurrences } from "../../editor/find-replace";
import { readAddress } from "./geometry";

export function sheetSearchMatches(sheet, geo, display, pattern, editing) {
  const groups = [];
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const pos = readAddress(key);
    if (geo.rank(pos.row) == null || geo.hiddenRows.has(pos.row) || geo.hiddenCols.has(pos.column)) continue;
    const shown = editing ? undefined : display(key), raw = cellText(cell);
    let source = editing ? raw : shown;
    let hits = occurrences(source, pattern);
    if (!hits.length && !editing && cell.formula && raw !== shown) {
      source = raw;
      hits = occurrences(raw, pattern);
    }
    if (!hits.length || geo.merges.some(m => (m.top !== pos.row || m.left !== pos.column) &&
      m.top <= pos.row && pos.row <= m.bottom && m.left <= pos.column && pos.column <= m.right)) continue;
    const inFormulaBar = source !== (shown ?? display(key));
    groups.push({ ...pos, hits: hits.map(hit => ({ ...hit, key, pos, inFormulaBar })) });
  }
  return groups.sort((a,b) => a.row - b.row || a.column - b.column).flatMap(group => group.hits);
}

export function markedSheetText(text, hits, current) {
  const label = document.createElement("span");
  label.className = "ss-search-text";
  let start = 0;
  for (const hit of hits) {
    const mark = document.createElement("mark");
    if (hit === current) mark.className = "ss-search-current";
    mark.textContent = text.slice(hit.from, hit.to);
    label.append(text.slice(start, hit.from), mark);
    start = hit.to;
  }
  label.append(text.slice(start));
  return label;
}

// Scroll only the clipped text within its cell or formula bar, keeping the search input focused.
export function revealSheetMark(label, zoom = 1) {
  const mark = label?.querySelector(".ss-search-current");
  if (!mark) return;
  const bounds = label.getBoundingClientRect(), hit = mark.getBoundingClientRect();
  if (hit.right > bounds.right) label.scrollLeft += Math.min(hit.right - bounds.right, hit.left - bounds.left) / zoom;
  else if (hit.left < bounds.left) label.scrollLeft += (hit.left - bounds.left) / zoom;
  if (hit.bottom > bounds.bottom) label.scrollTop += Math.min(hit.bottom - bounds.bottom, hit.top - bounds.top) / zoom;
  else if (hit.top < bounds.top) label.scrollTop += (hit.top - bounds.top) / zoom;
}

export function sheetReplacements(sheet, hits, replacement) {
  const values = new Map();
  for (let i = hits.length - 1; i >= 0; i--) {
    const {key,from,to} = hits[i], raw = values.get(key) ?? cellText(sheet.cells[key]);
    values.set(key, raw.slice(0,from) + replacement + raw.slice(to));
  }
  return [...values].map(([key,raw]) => {
    const cell = sheet.cells[key];
    if (cell.formula && !raw.startsWith("=")) throw Error(ui("公式必须以 = 开头"));
    const change = cell.formula ? {formula:raw} : typeof cell.value === "string" ? {value:raw} : cellFromText(raw);
    return {address:key, ...change};
  });
}
