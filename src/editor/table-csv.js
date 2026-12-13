import { ui } from "../i18n.js";
import { cellAddress } from "../../shared/table-cells.mjs";

function csvField(text) {
  // Keep formulas as literal text when a spreadsheet opens the download.
  const value = text.trim();
  if (/^[=+@-]/.test(value) && !/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(value))
    text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function downloadCellRange({top, bottom, left, right}, title, textAt) {
  const rows = [];
  for (let row = top; row < bottom; row++) {
    const fields = [];
    for (let col = left; col < right; col++) fields.push(csvField(textAt(row, col)));
    rows.push(fields.join(","));
  }
  const start = cellAddress(top + 1, left + 1), end = cellAddress(bottom, right);
  const name = (title || "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().slice(0, 80) || ui("表格");
  const link = document.createElement("a");
  link.download = name + "-" + start + (start === end ? "" : "-" + end) + ".csv";
  link.href = URL.createObjectURL(new Blob(["\uFEFF", rows.join("\r\n")], {type:"text/csv;charset=utf-8"}));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
