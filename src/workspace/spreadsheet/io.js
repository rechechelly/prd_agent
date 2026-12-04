import { maxAttachmentBytes } from "../../../shared/assistant-context.mjs";
import { validateWorkbook } from "../../../shared/workbook.mjs";
import { readCsv, writeCsv } from "./csv";
import { readExcel, writeExcel } from "./excel";

export async function readSpreadsheet(file) {
  if (file.size > maxAttachmentBytes) throw RangeError("表格文件最多 50 MB");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let book;
  if (/\.xlsx$/i.test(file.name)) book = await readExcel(bytes);
  else if (/\.(csv|tsv)$/i.test(file.name)) book = readCsv(bytes, file.name);
  else throw Error("请选择 XLSX 或 CSV 文件");
  validateWorkbook(book);
  return book;
}
export async function writeSpreadsheet(book, format, sheetId) {
  validateWorkbook(book);
  if (format === "xlsx") return writeExcel(book);
  if (format !== "csv") throw Error("请选择 XLSX 或 CSV 格式");
  const sheet = sheetId == null ? book.sheets[0] : book.sheets.find(s => s.id === sheetId);
  if (!sheet) throw Error("工作表不存在");
  return writeCsv(book, sheet);
}
