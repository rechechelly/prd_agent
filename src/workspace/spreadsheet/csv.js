import { ui } from "../../i18n.js";
import { cellAddress, cellIndices } from "../../../shared/table-cells.mjs";
import { maxAttachmentBytes } from "../../../shared/assistant-context.mjs";
import { WORKBOOK_LIMITS, workbookCellLimitMessage } from "../../../shared/workbook.mjs";
import { csvValue, readCsvRows, quoteField } from "../../../shared/delimited.mjs";

export function readCsv(bytes, filename) {
  const name = filename.replace(/\.[^.]*$/, "").replace(/[\\/:*?\[\]]/g, "_").replace(/^'+|'+$/g, "").slice(0, 31) || "Sheet1";
  const sheet = { id: crypto.randomUUID(), name, cells: {} };
  let row = 0, count = 0;
  readCsvRows(bytes, filename, fields => {
    if (++row > WORKBOOK_LIMITS.rows || fields.length > WORKBOOK_LIMITS.columns) throw RangeError(ui("CSV 行列数超出工作表范围"));
    fields.forEach((field, col) => {
      if (!field) return;
      if (++count > WORKBOOK_LIMITS.cells) throw RangeError(workbookCellLimitMessage);
      sheet.cells[cellAddress(row, col + 1)] = { value: csvValue(field) };
    });
  }, ui);
  return { sheets: [sheet] };
}
export function csvText(sheet, get) {
  const rows = new Map();
  let height = 0, width = 0;
  for (const address of Object.keys(sheet.cells)) {
    const cell = sheet.cells[address];
    if (!cell.formula && cell.value == null) continue;
    const { row, column } = cellIndices(address);
    let fields = rows.get(row);
    if (!fields) rows.set(row, fields = []);
    const value = cell.formula ? get(sheet.id, address) : cell.value;
    let text = String(value ?? "");
    if (typeof value === "boolean") text = value ? "TRUE" : "FALSE";
    if (typeof value === "string" && /^[=+@-]/.test(text.trimStart())) text = "'" + text;
    fields[column] = quoteField(text, ",");
    width = Math.max(width, column + 1);
    height = Math.max(height, row + 1);
  }
  if (height * (width + 1) > maxAttachmentBytes) throw RangeError(ui("CSV 展开后超过 50 MB，请导出 XLSX"));
  const lines = [], empty = ",".repeat(Math.max(0, width - 1));
  for (let r = 0; r < height; r++) {
    const fields = rows.get(r);
    if (fields) fields.length = width;
    lines.push(fields ? fields.join(",") : empty);
  }
  return "\uFEFF" + lines.join("\r\n");
}
