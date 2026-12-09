import { cellAddress } from "./table-cells.mjs";
import { coordinate } from "./workbook-formulas.mjs";

export function workbookRange(range) {
  const parts = String(range).toUpperCase().split(":");
  if (parts.length > 2 || parts.some(part => !/^\$?[A-Z]{1,3}\$?[1-9]\d*$/.test(part)))
    throw Error("范围请使用 A1 或 A1:B10，也可使用 $A$1 这样的固定引用");
  const a = coordinate(parts[0]),
    b = coordinate(parts[1] ?? parts[0]);
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.column, b.column),
    right: Math.max(a.column, b.column),
  };
}

export function intersectingMerges(sheet, box) {
  return (sheet.merges ?? []).filter(range => overlaps(workbookRange(range), box));
}

function overlaps(a, b) {
  return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
}

export function mergeSummary(merges, limit = 32) {
  return { merge_count: merges.length, merges: merges.slice(0, limit),
    ...(merges.length > limit && { merges_truncated: true }) };
}

// Merge arrays are replaced when the sheet layout changes. Index only sheets with merges.
const anchorIndexes = new WeakMap();
export function coveredCellAnchor(sheet, address) {
  if (!sheet.merges?.length) return;
  let index = anchorIndexes.get(sheet.merges);
  if (!index) {
    index = new Map();
    for (const range of sheet.merges) {
      const { top, bottom, left, right } = workbookRange(range);
      const anchor = cellAddress(top, left);
      for (let row = top; row <= bottom; row++)
        for (let col = left; col <= right; col++)
          if (row !== top || col !== left) index.set(cellAddress(row, col), anchor);
    }
    anchorIndexes.set(sheet.merges, index);
  }
  return index.get(address);
}

export function changeWorkbookMerge(sheet, op, maxCells) {
  const box = workbookRange(op.range);
  const anchor = cellAddress(box.top, box.left);
  const end = cellAddress(box.bottom, box.right);
  const range = anchor + ":" + end;
  const unmerge = op.op === "unmerge_cells";
  if (!unmerge && anchor === end) throw Error("合并至少需要两个单元格，请提供矩形范围");
  const matches = new Set(intersectingMerges(sheet, box));
  if (unmerge && !matches.size) return sheet;
  if (!unmerge && matches.has(range)) return sheet;
  if (anchor !== end) {
    for (const existing of matches) {
      const m = workbookRange(existing);
      if (m.left < box.left || m.right > box.right || m.top < box.top || m.bottom > box.bottom)
        throw Error("选区只覆盖了合并区域 " + existing + " 的一部分，请先取消该区域的合并或调整范围");
    }
  }
  const merges = (sheet.merges ?? []).filter(item => !matches.has(item));
  if (unmerge) {
    if (merges.length) return { ...sheet, merges };
    const { merges: removed, ...rest } = sheet;
    return rest;
  }
  if ((box.right - box.left + 1) * (box.bottom - box.top + 1) > maxCells)
    throw Error("合并范围超过单批 " + maxCells + " 格，请缩小范围");
  let cells = sheet.cells;
  for (let row = box.top; row <= box.bottom; row++) {
    for (let col = box.left; col <= box.right; col++) {
      const address = cellAddress(row, col), cell = cells[address];
      if (address === anchor || !cell || (cell.value == null && !cell.formula)) continue;
      if (!op.discard_covered) {
        const error = new Error(address + " 已有内容。请先移走需要保留的内容。确定只保留左上格时可传 discard_covered:true");
        error.code = "MERGE_OCCUPIED";
        throw error;
      }
      if (cells === sheet.cells) cells = { ...cells };
      const { value, formula, excelError, excelValue, ...format } = cell;
      if (Object.keys(format).length) cells[address] = format;
      else delete cells[address];
    }
  }
  return { ...sheet, cells, merges: [...merges, range] };
}
