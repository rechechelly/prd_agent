import { ui } from "../../i18n.js";
import { translateFormula } from "../../../shared/workbook-formulas.mjs";
import { address, readAddress } from "./geometry";

const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export function sortedCells(sheet, geo, column, direction, value) {
  const top = geo.filterHeaderRow, bottom = geo.filterLastRow;
  const {filterFirstColumn: left, filterLastColumn: right} = geo;
  if (geo.merges.some((m) => m.bottom >= top && m.top <= bottom && m.right >= left && m.left <= right))
    throw Error(ui("排序范围内有合并单元格，请先拆分"));
  const records = new Map();
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const p = readAddress(key);
    if (p.row < top || p.row > bottom || p.column < left || p.column > right ||
        geo.rank(p.row) == null || geo.hiddenRows.has(p.row)) continue;
    if (!records.has(p.row)) records.set(p.row, []);
    records.get(p.row).push({ column: p.column, cell });
  }
  const rows = [...records.keys()].sort((a, b) => a - b);
  const ordered = rows.map((row) => ({ row, value: value(sheet.id, address(row, column)) }));
  ordered.sort((a, b) => {
    if (a.value === "" || b.value === "") return Number(a.value === "") - Number(b.value === "");
    const diff =
      typeof a.value === "number" && typeof b.value === "number"
        ? a.value - b.value
        : collator.compare(String(a.value), String(b.value));
    return direction === "asc" ? diff : -diff;
  });
  const cells = { ...sheet.cells };
  rows.forEach((row, i) => {
    const source = ordered[i].row;
    if (source === row) return;
    for (const record of records.get(row)) delete cells[address(row, record.column)];
    for (const { column, cell } of records.get(source)) {
      cells[address(row, column)] = cell.formula
        ? { ...cell, formula: translateFormula(cell.formula, row - source, 0) }
        : cell;
    }
  });
  return cells;
}
