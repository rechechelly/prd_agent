import { ui } from "../../i18n.js";
import { maxAttachmentBytes } from "../../../shared/assistant-context.mjs";
import { validateWorkbook, workbookValues } from "../../../shared/workbook.mjs";
import { readCsv, csvText } from "./csv";

export async function readSpreadsheet(file) {
  if (file.size > maxAttachmentBytes) throw RangeError(ui("表格文件最多 50 MB"));
  const bytes = new Uint8Array(await file.arrayBuffer());
  let book;
  if (/\.xlsx$/i.test(file.name)) {
    const { readExcel } = await import("../../../shared/excel.mjs");
    book = await readExcel(bytes, ui);
  }
  else if (/\.(csv|tsv)$/i.test(file.name)) book = readCsv(bytes, file.name);
  else throw Error(ui("请选择 XLSX 或 CSV 文件"));
  validateWorkbook(book);
  return book;
}
function fileStem(name, fallback) {
  const stem = (name || "").normalize("NFC").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .trim().slice(0, 80).replace(/^[. ]+|[. ]+$/g, "") || fallback;
  return /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(stem) ? "_" + stem : stem;
}

export async function writeSpreadsheet(book, format, title) {
  validateWorkbook(book);
  const name = fileStem(title?.replace(/\.(xlsx|csv|zip)$/i, ""), ui("表格"));
  if (format === "xlsx") {
    const { writeExcel } = await import("../../../shared/excel.mjs");
    return { filename: name + ".xlsx", blob: await writeExcel(book) };
  }
  if (format !== "csv") throw Error(ui("请选择 XLSX 或 CSV 格式"));
  const value = workbookValues(book);
  if (book.sheets.length === 1) {
    const blob = new Blob([csvText(book.sheets[0], value)], { type: "text/csv;charset=utf-8" });
    return { filename: name + ".csv", blob };
  }
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip(), used = new Set();
  for (const sheet of book.sheets) {
    const stem = fileStem(sheet.name, "Sheet");
    let entry = stem;
    for (let i = 2; used.has(entry.toLowerCase()); i++) entry = stem + " (" + i + ")";
    used.add(entry.toLowerCase());
    zip.file(entry + ".csv", csvText(sheet, value));
  }
  const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE" });
  return { filename: name + ".zip", blob };
}
