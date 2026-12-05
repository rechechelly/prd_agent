import { translateFormula } from "../../../shared/workbook.mjs";
import { address } from "./geometry";
import { checkSize, rowsBetween, forCells } from "./ranges";

export function fillExtent(source, point) {
  const top = Math.min(source.top, point.row),
    bottom = Math.max(source.bottom, point.row);
  const left = Math.min(source.left, point.column),
    right = Math.max(source.right, point.column);
  if (source.top - top + bottom - source.bottom >= source.left - left + right - source.right) {
    return { area: { ...source, top, bottom }, direction: "down" };
  }
  return { area: { ...source, left, right }, direction: "right" };
}

export function adjacentFillEnd(sheet, area, geo) {
  if (!area.left) return;
  let bottom = area.bottom;
  for (let r = bottom + 1; r <= geo.lastRow; r++) {
    const cell = sheet.cells[address(r, area.left - 1)];
    if (!cell?.formula && (cell?.value == null || cell.value === "")) break;
    if (!geo.hiddenRows.has(r) && geo.rank(r) != null) bottom = r;
  }
  if (bottom > area.bottom) return { row:bottom, column:area.right };
}

export function fillCells(sheet, source, geo, direction, dest) {
  const bounds = dest ? fillExtent(source, dest) : { area: source, direction };
  const area = bounds.area,
    down = bounds.direction === "down";
  checkSize(
    (geo.rank(area.bottom) ?? area.bottom) - (geo.rank(area.top) ?? area.top) + 1,
    area.right - area.left + 1,
  );
  const rows = rowsBetween(geo, source),
    visible = rowsBetween(geo, area);
  const first = visible.indexOf(rows[0]),
    width = source.right - source.left + 1;
  const rank = new Map(visible.map((r, i) => [r, i])),
    series = new Map();
  function sequence(cross) {
    if (series.has(cross)) return series.get(cross);
    const numbers = down
      ? rows.map((r) => sheet.cells[address(r, cross)]?.value)
      : Array.from({ length: width }, (_, i) => sheet.cells[address(cross, source.left + i)]?.value);
    const step = numbers[1] - numbers[0];
    const linear =
      numbers.length >= 2 &&
      numbers.every(
        (v, i) =>
          typeof v === "number" && Math.abs(v - (numbers[0] + step * i)) <= 1e-10 * Math.max(1, Math.abs(v)),
      );
    const result = linear ? { start: numbers[0], step } : null;
    series.set(cross, result);
    return result;
  }
  const mod = (n, k) => ((n % k) + k) % k;
  const cells = forCells(geo, area, (row, col) => {
    if (dest && row >= source.top && row <= source.bottom && col >= source.left && col <= source.right)
      return;
    const offset = down ? rank.get(row) - first : col - source.left;
    const r = down ? (dest ? rows[mod(offset, rows.length)] : rows[0]) : row;
    const c = down ? col : dest ? source.left + mod(offset, width) : source.left;
    if (r === row && c === col) return;
    const cell = sheet.cells[address(r, c)];
    const style = cell?.style ?? null;
    if (cell?.formula) return { formula: translateFormula(cell.formula, row - r, col - c), style };
    const values = dest && sequence(down ? col : row);
    return { value: values ? values.start + values.step * offset : (cell?.value ?? null), style };
  });
  return {
    area,
    cells: cells.flatMap((cell) =>
      sheet.cells[cell.address]?.style && cell.style
        ? [{ address: cell.address, style: null }, cell]
        : [cell],
    ),
  };
}
