import ExcelJS from "exceljs";
import { cellAddress } from "../../../shared/table-cells.mjs";
import { WORKBOOK_LIMITS } from "../../../shared/workbook.mjs";
import { workbookCellDetails } from "../../../shared/workbook-formulas.mjs";
import { fromExcelFormula, toExcelFormula } from "../../../shared/excel-formula-syntax.mjs";
import { numberFormat } from "./cell-format";

const rgb = color => /^[\da-f]{8}$/i.test(color?.argb) ? "#" + color.argb.slice(2) : undefined;
function asArgb(color) {
  if (/^#[\da-f]{3}$/i.test(color)) color = "#" + [...color.slice(1)].map(c => c + c).join("");
  const channels = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,[^)]*)?\)$/i.exec(color);
  if (channels) color = "#" + channels.slice(1).map(c => Math.min(255, Number(c)).toString(16).padStart(2, "0")).join("");
  return /^#[\da-f]{6}$/i.test(color) ? { argb: "FF" + color.slice(1).toUpperCase() } : undefined;
}
function sheetStyle(native) {
  const style = {}, font = native?.font;
  for (const key of ["bold", "italic", "underline", "strike"]) if (font?.[key]) style[key] = true;
  if (rgb(font?.color)) style.color = rgb(font.color);
  if (native?.fill?.pattern === "solid" && rgb(native.fill.fgColor)) style.background = rgb(native.fill.fgColor);
  if (["left", "center", "right"].includes(native?.alignment?.horizontal)) style.align = native.alignment.horizontal;
  const format = native?.numFmt;
  if (format && format !== "General") {
    style.numberFormat = format;
    if (format.includes("%")) style.format = "percent";
    else if (/[¥￥€£$]/.test(format)) style.format = "currency";
    else if (/[#0]/.test(format)) style.format = "number";
  }
  return style;
}
function nativeStyle(cell, book) {
  const native = structuredClone(book.excelStyles?.[cell.excelStyle] || {});
  const before = sheetStyle(native), style = cell.style || {};
  for (const key of ["bold", "italic", "underline", "strike", "color"]) {
    if (style[key] === before[key]) continue;
    native.font ||= {};
    if (!style[key]) delete native.font[key];
    else native.font[key] = key === "color" ? asArgb(style.color) : style[key];
  }
  if (style.background !== before.background) {
    if (style.background) native.fill = { type: "pattern", pattern: "solid", fgColor: asArgb(style.background) };
    else delete native.fill;
  }
  if (style.align !== before.align) {
    native.alignment ||= {};
    if (style.align) native.alignment.horizontal = style.align;
    else delete native.alignment.horizontal;
  }
  if (style.numberFormat !== before.numberFormat || style.format !== before.format)
    native.numFmt = numberFormat(style);
  return native;
}
function importCell(source, date1904) {
  const v = source.value;
  if (source.type === ExcelJS.ValueType.Merge || v == null) return {};
  if (source.type === ExcelJS.ValueType.Formula) return { formula: "=" + fromExcelFormula(source.formula) };
  if (v instanceof Date) return { value: v.getTime() / 86400000 + (date1904 ? 24107 : 25569) };
  if (v.error) return { value: v.error, excelError: true };
  if (v.richText || v.hyperlink) return { value: source.text, excelValue: v };
  return { value: v };
}
export async function readExcel(bytes) {
  const excel = new ExcelJS.Workbook();
  await excel.xlsx.load(bytes);
  const date1904 = !!excel.properties.date1904;
  if (excel.worksheets.length > WORKBOOK_LIMITS.sheets) throw RangeError("工作表数量超过上限");
  const sheets = [], styles = [], indexes = new Map();
  let count = 0;
  for (const source of excel.worksheets) {
    const sheet = { id: crypto.randomUUID(), name: source.name, cells: {} }, model = source.model;
    for (const col of model.cols || []) if (col.width != null) {
      for (let index = col.min; index <= col.max; index++)
        (sheet.columnWidths ||= {})[cellAddress(1, index).slice(0, -1)] = col.width;
    }
    for (const row of model.rows) {
      if (row.height != null) (sheet.rowHeights ||= {})[row.number] = row.height;
      for (const item of row.cells) {
        const native = source.getCell(item.address), cell = importCell(native, date1904);
        if (Object.keys(native.style).length) {
          const key = JSON.stringify(native.style);
          if (!indexes.has(key)) { indexes.set(key, styles.length); styles.push(native.style); }
          cell.excelStyle = indexes.get(key);
          const style = sheetStyle(native.style);
          if (Object.keys(style).length) cell.style = style;
        }
        if (!Object.keys(cell).length) continue;
        if (++count > WORKBOOK_LIMITS.cells) throw RangeError("工作簿单元格数量超过上限");
        sheet.cells[item.address] = cell;
      }
    }
    if (model.merges.length) sheet.merges = model.merges;
    sheets.push(sheet);
  }
  return { sheets, ...(date1904 && { date1904 }), ...(styles.length && { excelStyles: styles }) };
}
const excelErrors = new Set(["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"]);
export async function writeExcel(book) {
  const excel = new ExcelJS.Workbook(), describe = workbookCellDetails(book);
  excel.properties.date1904 = !!book.date1904;
  excel.calcProperties.fullCalcOnLoad = true;
  for (const sheet of book.sheets) {
    const target = excel.addWorksheet(sheet.name);
    for (const [col, width] of Object.entries(sheet.columnWidths || {})) target.getColumn(col).width = width;
    for (const [row, height] of Object.entries(sheet.rowHeights || {})) target.getRow(Number(row)).height = height;
    for (const range of sheet.merges || []) target.mergeCells(range);
    for (const [address, cell] of Object.entries(sheet.cells)) {
      const native = target.getCell(address);
      native.style = nativeStyle(cell, book);
      if (native.type === ExcelJS.ValueType.Merge) continue;
      if (cell.formula) {
        const { value, error } = describe(sheet.id, address);
        const result = excelErrors.has(error) ? { error } : error ?? value;
        native.value = { formula: toExcelFormula(cell.formula), result };
      } else if (cell.excelError) native.value = { error: cell.value };
      else if (cell.excelValue && cell.value === (cell.excelValue.text ?? cell.excelValue.richText?.map(r => r.text).join("")))
        native.value = cell.excelValue;
      else native.value = cell.value ?? null;
    }
  }
  return new Blob([await excel.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
