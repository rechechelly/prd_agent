import { cellAddress, cellIndices } from "../../../shared/table-cells.mjs";
import { maxAttachmentBytes } from "../../../shared/assistant-context.mjs";
import { WORKBOOK_LIMITS, workbookCellLimitMessage, workbookValues } from "../../../shared/workbook.mjs";
import { parseDelimited, quoteField } from "./delimited";

function decode(bytes) {
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder("utf-16be").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("gb18030", { fatal: true }).decode(bytes); }
}
function separator(text) {
  const counts = new Map([[",", 0], [";", 0], ["\t", 0]]);
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) break;
    else if (!quoted && counts.has(c)) counts.set(c, counts.get(c) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}
function csvValue(text) {
  if (text === "TRUE" || text === "FALSE") return text === "TRUE";
  // Account codes and integers beyond spreadsheet precision must keep every digit.
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text) &&
      text.split(/e/i)[0].replace(/[^\d]/g, "").replace(/^0+/, "").length <= 15) {
    const value = Number(text);
    if (Number.isFinite(value)) return value;
  }
  return text;
}
export function readCsv(bytes, filename) {
  const name = filename.replace(/\.[^.]*$/, "").replace(/[\\/:*?\[\]]/g, "_").replace(/^'+|'+$/g, "").slice(0, 31) || "Sheet1";
  const sheet = { id: crypto.randomUUID(), name, cells: {} };
  const text = decode(bytes), hint = /^sep=([,;\t])\r?\n/i.exec(text);
  const delimiter = hint?.[1] || (/\.tsv$/i.test(filename) ? "\t" : separator(text));
  let row = 0, count = 0;
  parseDelimited(text.slice(hint?.[0].length || 0), delimiter, fields => {
    if (++row > WORKBOOK_LIMITS.rows || fields.length > WORKBOOK_LIMITS.columns) throw RangeError("CSV 行列数超出工作表范围");
    fields.forEach((field, col) => {
      if (!field) return;
      if (++count > WORKBOOK_LIMITS.cells) throw RangeError(workbookCellLimitMessage);
      sheet.cells[cellAddress(row, col + 1)] = { value: csvValue(field) };
    });
  });
  return { sheets: [sheet] };
}
export function writeCsv(workbook, sheet) {
  const get = workbookValues(workbook), rows = new Map();
  let height = 0, width = 0;
  for (const [address, cell] of Object.entries(sheet.cells)) {
    if (!cell.formula && cell.value == null) continue;
    const { row, column } = cellIndices(address);
    let fields = rows.get(row);
    if (!fields) rows.set(row, fields = []);
    const value = get(sheet.id, address);
    let text = String(value ?? "");
    if (typeof value === "boolean") text = value ? "TRUE" : "FALSE";
    if (typeof value === "string" && /^[=+@-]/.test(text.trimStart())) text = "'" + text;
    fields[column] = quoteField(text, ",");
    width = Math.max(width, column + 1);
    height = Math.max(height, row + 1);
  }
  if (height * (width + 1) > maxAttachmentBytes) throw RangeError("CSV 展开后超过 50 MB，请导出 XLSX");
  const lines = [], empty = ",".repeat(Math.max(0, width - 1));
  for (let r = 0; r < height; r++) {
    const fields = rows.get(r);
    if (fields) fields.length = width;
    lines.push(fields ? fields.join(",") : empty);
  }
  return new Blob(["\uFEFF", lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
}
