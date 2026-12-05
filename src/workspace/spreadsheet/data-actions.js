import { translateFormula } from "../../../shared/workbook-formulas.mjs";
import { address, readAddress, ROWS, COLS } from "./geometry";
import { rangeLabel, checkSize } from "./ranges";
import { control } from "./toolbar";

const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export function sortedCells(sheet, geo, area, column, direction, value) {
  const top = area.top === area.bottom ? 1 : Math.max(1, area.top);
  const bottom = area.top === area.bottom ? geo.lastRow : area.bottom;
  if (geo.merges.some((m) => m.bottom >= top && m.top <= bottom))
    throw Error("排序范围内有合并单元格，请先拆分");
  const records = new Map();
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const p = readAddress(key);
    if (p.row < top || p.row > bottom || geo.rank(p.row) == null || geo.hiddenRows.has(p.row)) continue;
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

export function summaryCells(sheet, area, fn) {
  const { top, bottom, left, right } = area;
  if (top === bottom && left === right) {
    const has = (r, c) => {
      const cell = sheet.cells[address(r, c)];
      return cell?.formula || (cell?.value != null && typeof cell.value !== "string");
    };
    let firstRow = top,
      firstCol = left;
    while (firstRow && has(firstRow - 1, left)) firstRow--;
    if (firstRow === top) while (firstCol && has(top, firstCol - 1)) firstCol--;
    if (firstRow === top && firstCol === left) throw Error("请选择汇总区域，或在连续数据下方、右侧选择空格");
    if (has(top, left) || sheet.cells[address(top, left)]?.value != null)
      throw Error("当前单元格已有内容，请选中数据区域或空白结果格");
    const last = firstRow < top ? address(top - 1, left) : address(top, left - 1);
    return [
      { address: address(top, left), formula: "=" + fn + "(" + address(firstRow, firstCol) + ":" + last + ")" },
    ];
  }
  const across = top === bottom;
  if ((across && right + 1 >= COLS) || (!across && bottom + 1 >= ROWS)) throw Error("结果超出工作表范围");
  const count = across ? 1 : right - left + 1;
  checkSize(count, 1);
  const cells = [];
  for (let i = 0; i < count; i++) {
    const key = across ? address(top, right + 1) : address(bottom + 1, left + i);
    if (sheet.cells[key]?.value != null || sheet.cells[key]?.formula)
      throw Error(key + " 已有内容，请留出空白结果格");
    const range = across ? area : { ...area, left: left + i, right: left + i };
    cells.push({ address: key, formula: "=" + fn + "(" + rangeLabel(range) + ")" });
  }
  return cells;
}

export function showFind(panel, matches, reveal) {
  const field = document.createElement("input"),
    status = document.createElement("output");
  field.type = "search";
  field.setAttribute("aria-label", "查找工作表内容");
  field.placeholder = "查找值或公式";
  panel.replaceChildren(field);
  let keys = [],
    index = 0;
  function show() {
    status.textContent = keys.length ? index + 1 + "/" + keys.length : field.value ? "无匹配" : "";
    if (keys.length) reveal(readAddress(keys[index]));
  }
  function move(step) {
    if (keys.length) index = (index + step + keys.length) % keys.length;
    show();
  }
  field.oninput = () => {
    keys = field.value ? matches(field.value.toLowerCase()) : [];
    index = 0;
    show();
  };
  field.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      move(e.shiftKey ? -1 : 1);
    }
    if (e.key === "Escape") panel.hidden = true;
  };
  panel.append(status);
  control(panel, "上一处", () => move(-1));
  control(panel, "下一处", () => move(1));
  control(
    panel,
    "关闭查找",
    () => {
      panel.hidden = true;
    },
    "close",
  );
  panel.hidden = false;
  field.focus();
}
