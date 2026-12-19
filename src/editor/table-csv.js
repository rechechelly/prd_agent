import { ui } from "../i18n.js";
import { cellAddress } from "../../shared/table-cells.mjs";
import { quoteField } from "../../shared/delimited.mjs";

function csvField(text) {
  // Keep formulas as literal text when a spreadsheet opens the download.
  const value = text.trim();
  if (/^[=+@-]/.test(value) && !/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(value))
    text = "'" + text;
  return quoteField(text, ",");
}

function textAt({map, table}, row, col) {
  const i = row * map.width + col, offset = map.map[i];
  if ((col > 0 && map.map[i - 1] === offset) || (row > 0 && map.map[i - map.width] === offset)) return "";
  const cell = table.nodeAt(offset);
  return cell.textBetween(0, cell.content.size, "\n", node => node.type.name === "hardBreak" ? "\n" : node.attrs.alt || "");
}

export function cellRangeText(rect, delimiter = "\t") {
  const {top, bottom, left, right} = rect;
  const rows = [];
  for (let row = top; row < bottom; row++) {
    const fields = [];
    for (let col = left; col < right; col++) {
      const text = textAt(rect, row, col);
      fields.push(delimiter === "," ? csvField(text) : quoteField(text, delimiter));
    }
    // A final blank line alone is parsed as a line ending, losing the last single-column cell.
    rows.push(delimiter === "\t" && fields.length === 1 && fields[0] === "" ? '""' : fields.join(delimiter));
  }
  return rows.join(delimiter === "," ? "\r\n" : "\n");
}

export function downloadCellRange(rect, title) {
  const {top, bottom, left, right} = rect;
  const start = cellAddress(top + 1, left + 1), end = cellAddress(bottom, right);
  const name = (title || "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().slice(0, 80) || ui("表格");
  const link = document.createElement("a");
  link.download = name + "-" + start + (start === end ? "" : "-" + end) + ".csv";
  link.href = URL.createObjectURL(new Blob(["\uFEFF", cellRangeText(rect, ",")], {type:"text/csv;charset=utf-8"}));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
