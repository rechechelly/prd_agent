import { WORKBOOK_LIMITS } from "../../../shared/workbook.mjs";
import { address, readAddress } from "./geometry";

export function checkSize(rows, columns) {
  if (rows * columns > WORKBOOK_LIMITS.batchCells) throw RangeError("选区超过工作簿支持的 20 万个单元格");
}
export function rowsBetween(geo, area) {
  if (geo.visible) return geo.visible.filter((row) => row >= area.top && row <= area.bottom);
  return Array.from({ length: area.bottom - area.top + 1 }, (_, i) => area.top + i).filter(
    (row) => !geo.hiddenRows.has(row),
  );
}
export function forCells(geo, area, fn) {
  checkSize(visibleCount(geo, area), area.right - area.left + 1);
  const changes = [];
  for (const row of rowsBetween(geo, area)) {
    for (let column = area.left; column <= area.right; column++) {
      if (geo.hiddenCols.has(column)) continue;
      const key = address(row, column),
        update = fn(row, column, key);
      if (update) changes.push({ address: key, ...update });
    }
  }
  return changes;
}

export function rangeLabel(area) {
  const first = address(area.top, area.left),
    last = address(area.bottom, area.right);
  return first === last ? first : first + ":" + last;
}

function visibleCount(geo, area) {
  return (geo.rank(area.bottom) ?? area.bottom) - (geo.rank(area.top) ?? area.top) + 1;
}

export function selectedChanges(geo, areas, update) {
  if (areas.length === 1) return forCells(geo, areas[0], update);
  const seen = new Set(),
    all = [];
  for (const area of areas) {
    const changes = forCells(geo, area, (row, col, key) => {
      if (seen.has(key)) return;
      seen.add(key);
      checkSize(seen.size, 1);
      return update(row, col, key);
    });
    for (const cell of changes) all.push(cell);
  }
  return all;
}

export function clipboardAxes(geo, areas) {
  const [first] = areas;
  const sameRows = areas.every((r) => r.top === first.top && r.bottom === first.bottom);
  const sameCols = areas.every((r) => r.left === first.left && r.right === first.right);
  if (!sameRows && !sameCols) throw Error("复制多个区域时，请选择相同行或相同列的区域");
  const rows = new Set(),
    columns = new Set();
  for (const area of areas) {
    checkSize(visibleCount(geo, area), area.right - area.left + 1);
    if (!sameRows || !rows.size) for (const r of rowsBetween(geo, area)) rows.add(r);
    if (!sameCols || !columns.size)
      for (let c = area.left; c <= area.right; c++) if (!geo.hiddenCols.has(c)) columns.add(c);
    checkSize(rows.size, columns.size);
  }
  return { rows: [...rows].sort((x, y) => x - y), columns: [...columns].sort((x, y) => x - y) };
}

export function selectionStats(sheet, geo, areas, value) {
  let count = 0,
    numbers = 0,
    sum = 0;
  function add(key) {
    const cell = sheet.cells[key];
    if (!cell || (!cell.formula && (cell.value == null || cell.value === ""))) return;
    count++;
    const v = cell.formula ? value(sheet.id, key) : cell.value;
    if (Number.isFinite(v)) {
      numbers++;
      sum += v;
    }
  }
  const size = areas.reduce((n, r) => n + (r.bottom - r.top + 1) * (r.right - r.left + 1), 0);
  if (size <= 4096) {
    const seen = new Set();
    for (const area of areas)
      for (const r of rowsBetween(geo, area)) {
        for (let c = area.left; c <= area.right; c++) {
          if (geo.hiddenCols.has(c)) continue;
          const key = address(r, c);
          if (!seen.has(key)) {
            seen.add(key);
            add(key);
          }
        }
      }
  } else {
    for (const key in sheet.cells) {
      const { row, column } = readAddress(key);
      if (
        !geo.hiddenRows.has(row) &&
        !geo.hiddenCols.has(column) &&
        geo.rank(row) != null &&
        areas.some((r) => row >= r.top && row <= r.bottom && column >= r.left && column <= r.right)
      )
        add(key);
    }
  }
  return { count, average: numbers ? sum / numbers : null, sum };
}
