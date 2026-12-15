import XLSX from "xlsx";
import { csvValue, readCsvRows } from "../../shared/delimited.mjs";
import { cellAddress } from "../../shared/table-cells.mjs";
import { WORKBOOK_LIMITS } from "../../shared/workbook-limits.mjs";

function checkSize(rows, columns, remaining) {
  if (rows > WORKBOOK_LIMITS.rows || columns > WORKBOOK_LIMITS.columns)
    throw Error("文件行列数超出工作表范围。");
  if (rows * columns > remaining)
    throw Error("单批操作最多修改 20 万个单元格，请缩小 source_range 或分批导入。");
}

function csvData(ext, bytes, { range, remaining }) {
  let height = 0, width = 0;
  const rows = [];
  readCsvRows(bytes, "." + ext, fields => {
    height++;
    width = Math.max(width, fields.length);
    if (!range) checkSize(height, width, remaining);
    if (range && (height < range.top || height > range.bottom)) return;
    const data = range ? fields.slice(range.left - 1, range.right) : fields;
    rows.push(data.map(text => {
      if (text.includes("\0")) throw Error("CSV 文件包含无效字符，请检查文件格式。");
      return text === "" ? null : csvValue(text);
    }));
  });
  if (range && (range.bottom > height || range.right > width)) throw Error("source_range 超出 CSV 文件范围。");
  const columns = range ? range.right - range.left + 1 : width;
  for (const row of rows) while (row.length < columns) row.push(null);
  return { rows, columns };
}

function excelValue(cell, address, date1904) {
  if (cell?.t === "e") throw Error(address + " 包含 Excel 错误值，请修正后重试。");
  if (cell?.v == null || cell.v === "") return null;
  if (typeof cell.v === "number" && !Number.isFinite(cell.v))
    throw Error(address + " 包含无效数字，请检查源文件。");
  if (cell.t === "n" && XLSX.SSF.is_date(cell.z)) {
    const date = XLSX.SSF.parse_date_code(cell.v, { date1904 });
    if (!date) throw Error(address + " 的日期无效。");
    const pad = value => String(value).padStart(2, "0");
    const time = [date.H, date.M, date.S].map(pad).join(":");
    if (date.D === 0 && !date1904) return time;
    const day = [date.y, date.m, date.d].map(pad).join("-");
    return date.T ? day + " " + time : day;
  }
  return cell.v;
}

function excelData(ext, bytes, { sheet, range, remaining }) {
  const signature = bytes.subarray(0, 8).toString("hex");
  if (ext === "xls" ? signature !== "d0cf11e0a1b11ae1" : !signature.startsWith("504b0304"))
    throw Error("Excel 文件内容与扩展名不符，或文件已加密。");
  function read(cellFormula) {
    try {
      return XLSX.read(bytes, {
        type: "buffer", sheets: [sheet ?? 0], dense: true, cellNF: true, sheetStubs: true,
        cellFormula, cellHTML: false, cellText: false, nodim: true,
      });
    } catch { throw Error("无法解析 Excel 文件，请检查格式、密码或文件完整性。"); }
  }
  const book = read(true);
  const name = sheet ? book.SheetNames.find(s => s.toLowerCase() === sheet.toLowerCase()) : book.SheetNames[0];
  const tab = book.Sheets[name];
  if (!tab) throw Error("找不到 source_sheet。可选工作表：" + book.SheetNames.slice(0, 25).join("、"));
  if (!tab["!ref"]) throw Error("源工作表为空。");
  const { s, e } = XLSX.utils.decode_range(tab["!ref"]);
  const { top, left, bottom, right } = range ?? { top: s.r + 1, left: s.c + 1, bottom: e.r + 1, right: e.c + 1 };
  if (bottom > e.r + 1 || right > e.c + 1) throw Error("source_range 超出源工作表范围 " + tab["!ref"]);
  checkSize(bottom - top + 1, right - left + 1, remaining);
  let cached;
  const rows = [], date1904 = !!book.Workbook?.WBProps?.date1904;
  for (let r = top; r <= bottom; r++) {
    const row = [];
    for (let c = left; c <= right; c++) {
      const cell = tab["!data"]?.[r - 1]?.[c - 1], address = cellAddress(r, c);
      if (cell?.f || cell?.F) {
        // SheetJS substitutes 0 for an untyped formula with an empty <v> (openpyxl).
        // A values-only pass distinguishes that placeholder from an actual cached 0.
        if (ext === "xlsx" && cell.v === 0) cached ??= read(false).Sheets[name]?.["!data"] ?? [];
        if (cell.v == null || (cached && cell.v === 0 && cached[r - 1]?.[c - 1]?.v == null))
          throw Error(address + " 的公式缺少缓存结果，请先重算并保存，或将结果导出为 CSV。");
      }
      row.push(excelValue(cell, address, date1904));
    }
    rows.push(row);
  }
  return { rows, columns: right - left + 1, source_sheet: name };
}

export function readImportData(ext, bytes, options) {
  const result = ext === "csv" || ext === "tsv" ? csvData(ext, bytes, options) : excelData(ext, bytes, options);
  if (!result.rows.some(row => row.some(value => value != null))) throw Error("导入范围为空，请检查文件与 source_range。");
  return result;
}
