import { selectedRect } from "@tiptap/pm/tables";
import { cellAddress } from "../../shared/table-cells.mjs";

function csvField(cell) {
  let text = cell.textBetween(0, cell.content.size, "\n", node =>
    node.type.name === "hardBreak" ? "\n" : node.attrs.alt || "");
  // Keep formulas as literal text when a spreadsheet opens the download.
  const value = text.trim();
  if (/^[=+@-]/.test(value) && !/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(value))
    text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function downloadSelectedCells(state, title) {
  const { table, map, top, bottom, left, right } = selectedRect(state);
  const rows = [];
  table.forEach((row, rowOffset, index) => {
    if (index < top || index >= bottom) return;
    const fields = Array(right - left).fill("");
    let column = 0;
    row.forEach((cell, cellOffset) => {
      // Row spans occupy logical columns even though the row has no node there.
      const anchor = rowOffset + 1 + cellOffset;
      while (column < right && map.map[index * map.width + column] !== anchor) column++;
      if (column >= left && column < right) fields[column - left] = csvField(cell);
      column += cell.attrs.colspan;
    });
    rows.push(fields.join(","));
  });
  const start = cellAddress(top + 1, left + 1), end = cellAddress(bottom, right);
  const name = (title || "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().slice(0, 80) || "表格";
  const link = document.createElement("a");
  link.download = name + "-" + start + (start === end ? "" : "-" + end) + ".csv";
  link.href = URL.createObjectURL(new Blob(["\uFEFF", rows.join("\r\n")], {type:"text/csv;charset=utf-8"}));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
