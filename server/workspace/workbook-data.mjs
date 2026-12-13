import { cellAddress, columnLabel } from "../../shared/table-cells.mjs";
import { coordinate, sortedRowFormula, workbookCellDetails } from "../../shared/workbook-formulas.mjs";
import { intersectingMerges } from "../../shared/workbook-ranges.mjs";
import { workbookRange, workbookSheet } from "../../shared/workbook.mjs";

const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

function dataArea(sheet, range, remaining) {
  const box = workbookRange(range);
  const height = box.bottom - box.top + 1, width = box.right - box.left + 1;
  if (width * height > remaining) throw Error("单批操作最多修改 20 万个单元格");
  if (intersectingMerges(sheet, box).length) throw Error("数据区域存在合并格，请先拆分或调整范围");
  return { ...box, height, width };
}

function valueAt(read, tab, cell) {
  const { value, error } = read(tab.id, cell);
  if (error) throw Error(tab.name + "!" + cell + " " + error);
  return value;
}

// Resolve external values now. Review and recovery replay ordinary cell edits,
// even if the source file changes or is removed after this turn.
export function copyValues(book, op, remaining, resolve, reports) {
  const source = op.source.id ? resolve(op.source.id).workbook : book;
  if (!source) throw Error("source.id 需要指向工作簿");
  const from = workbookSheet(source, op.source.sheet), to = workbookSheet(book, op.sheet);
  const area = dataArea(from, op.source.range, remaining);
  const { row, column } = coordinate(op.cell);
  const range = op.cell + ":" + cellAddress(row + area.height - 1, column + area.width - 1);
  dataArea(to, range, remaining);
  const read = workbookCellDetails(source), cells = [];
  for (let r = 0; r < area.height; r++) {
    for (let c = 0; c < area.width; c++) {
      const value = valueAt(read, from, cellAddress(area.top + r, area.left + c));
      cells.push({ address: cellAddress(row + r, column + c), value });
    }
  }
  const columns = Array.from({ length: Math.min(area.width, 30) }, (_, i) =>
    columnLabel(area.left + i) + "→" + columnLabel(column + i));
  reports.push({ op: op.op, sheet: to.name, range, columns });
  return cells;
}

const empty = value => value == null || value === "";
function compare(a, b, direction) {
  if (empty(a) || empty(b)) return Number(empty(a)) - Number(empty(b));
  const diff = typeof a === "number" && typeof b === "number" ? a - b : collator.compare(String(a), String(b));
  return direction === "asc" ? diff : -diff;
}

export function sortedValues(book, op, remaining, reports) {
  const tab = workbookSheet(book, op.sheet);
  const { top, left, right, height } = dataArea(tab, op.range, remaining);
  for (const { column } of op.by) {
    const index = coordinate(column + "1").column;
    if (index < left || index > right) throw Error("排序列 " + column + " 不在 " + op.range + " 内");
  }
  const read = workbookCellDetails(book);
  const rows = Array.from({ length: height }, (_, i) => ({
    row: top + i, keys: op.by.map(key => valueAt(read, tab, key.column + (top + i))),
  }));
  rows.sort((a, b) => {
    for (const [i, key] of op.by.entries()) {
      const order = compare(a.keys[i], b.keys[i], key.direction);
      if (order) return order;
    }
    return 0;
  });
  const cells = [];
  for (const [i, { row }] of rows.entries()) {
    const destination = top + i;
    if (destination === row) continue;
    for (let col = left; col <= right; col++) {
      const source = tab.cells[cellAddress(row, col)];
      const address = cellAddress(destination, col);
      if (source?.excelError) throw Error("排序范围内有导入的错误值，请先检查 " + cellAddress(row, col));
      cells.push(source?.formula
        ? { address, formula: sortedRowFormula(source.formula, tab.name, row, destination, left, right) }
        : { address, value: source?.value ?? null });
    }
  }
  reports.push({ op: op.op, sheet: tab.name, range: op.range, rows: height });
  function verify(describe) {
    for (const [i, { keys }] of rows.entries()) {
      for (const [j, key] of op.by.entries()) {
        const address = key.column + (top + i);
        if (valueAt(describe, tab, address) !== keys[j])
          throw Error("排序后 " + tab.name + "!" + address + " 的排序键发生变化，整批已回滚。请用稳定主键匹配来源。");
      }
    }
  }
  return { cells, verify };
}
