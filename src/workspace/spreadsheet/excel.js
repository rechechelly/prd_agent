import { ui } from "../../i18n.js";
import ExcelJS from "exceljs";
import SSF from "ssf";
import { WORKBOOK_LIMITS, workbookCellLimitMessage } from "../../../shared/workbook.mjs";
import { workbookCellDetails } from "../../../shared/workbook-formulas.mjs";
import { fromExcelFormula, toExcelFormula } from "../../../shared/excel-formula-syntax.mjs";
import { numberFormat } from "./cell-format";
import { excelFilterReader, restoreExcelFilters } from "./excel-filters";
import { setExcelFilter, writeFilteredExcel } from "./excel-filter-export";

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
  if (font?.name) style.fontFamily = font.name;
  if (font?.size) style.fontSize = font.size;
  const alignment = native?.alignment;
  if (["top","middle","bottom"].includes(alignment?.vertical)) style.vertical = alignment.vertical;
  if (alignment?.indent) style.indent = alignment.indent;
  if (alignment?.wrapText) style.wrap = true;
  const border = ["top","right","bottom","left"].reduce((n,side,i) => n | (native?.border?.[side]?.style ? 1 << i : 0),0);
  if (border) style.border = border;
  if (rgb(font?.color)) style.color = rgb(font.color);
  if (native?.fill?.pattern === "solid" && rgb(native.fill.fgColor)) style.background = rgb(native.fill.fgColor);
  if (["left", "center", "right", "justify"].includes(native?.alignment?.horizontal)) style.align = native.alignment.horizontal;
  const format = native?.numFmt;
  if (format && format !== "General") {
    style.numberFormat = format;
    if (SSF.is_date(format)) style.format = /[yd]/i.test(format) ? "date" : "time";
    else if (format === "@") style.format = "text";
    else if (format.includes("%")) style.format = "percent";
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
  for (const [key,group,attr] of [
    ["fontFamily","font","name"], ["fontSize","font","size"], ["align","alignment","horizontal"],
    ["vertical","alignment","vertical"], ["wrap","alignment","wrapText"], ["indent","alignment","indent"],
  ]) {
    if (style[key] === before[key]) continue;
    native[group] ||= {};
    if (style[key]) native[group][attr] = style[key];
    else delete native[group][attr];
  }
  if (style.border !== before.border) {
    native.border = {};
    ["top","right","bottom","left"].forEach((side,i) => {
      if (style.border & (1 << i)) native.border[side] = {style:"thin",color:{argb:"FF454752"}};
    });
  }
  if (style.numberFormat !== before.numberFormat || style.format !== before.format)
    native.numFmt = numberFormat(style);
  return native;
}
function importCell(source, item, date1904) {
  if (item.type === ExcelJS.ValueType.Formula)
    return { formula: "=" + fromExcelFormula(item.formula ?? source.getCell(item.address).formula) };
  if (item.type === ExcelJS.ValueType.RichText || item.type === ExcelJS.ValueType.Hyperlink) {
    const native = source.getCell(item.address);
    return { value: native.text, excelValue: native.value };
  }
  const v = item.value;
  if (v == null) return {};
  if (v instanceof Date) return { value: v.getTime() / 86400000 + (date1904 ? 24107 : 25569) };
  if (v.error) return { value: v.error, excelError: true };
  return { value: v };
}
export async function readExcel(bytes) {
  const excel = new ExcelJS.Workbook();
  const filters = await excelFilterReader(bytes);
  await excel.xlsx.load(filters.bytes, { ignoreNodes: ["tableParts"] });
  const date1904 = !!excel.properties.date1904;
  if (excel.worksheets.length > WORKBOOK_LIMITS.sheets) throw RangeError(ui("工作表数量超过上限"));
  const sheets = [], styles = [], styleCache = new WeakMap(), stylesByContent = new Map();
  function styleFields(native) {
    let fields = styleCache.get(native);
    if (fields) return fields;
    const key = JSON.stringify(native);
    fields = stylesByContent.get(key);
    if (!fields) {
      fields = { excelStyle: styles.length };
      styles.push(native);
      const style = sheetStyle(native);
      if (Object.keys(style).length) fields.style = style;
      stylesByContent.set(key, fields);
    }
    styleCache.set(native, fields);
    return fields;
  }
  let count = 0;
  for (const source of excel.worksheets) {
    const sheet = { id: crypto.randomUUID(), name: source.name, cells: {} };
    const pane = source.views?.find(view => view.state === "frozen");
    if (pane) sheet.freeze = {rows:pane.ySplit || 0,columns:pane.xSplit || 0};
    const mergeEnds = new Map();
    for (const col of source.columns || []) {
      if (!col.isDefault && col.width != null) (sheet.columnWidths ||= {})[col.letter] = col.width;
      if (col.hidden) (sheet.hiddenColumns ||= []).push(col.number);
    }
    const lastRow = source.rowCount;
    for (let number = 1; number <= lastRow; number++) {
      const row = source.findRow(number);
      if (!row) continue;
      if (row.hidden) (sheet.hiddenRows ||= []).push(row.number);
      if (row.height != null) (sheet.rowHeights ||= {})[row.number] = row.height;
      for (const item of row.model?.cells ?? []) {
        if (item.type === ExcelJS.ValueType.Merge) mergeEnds.set(item.master, item.address);
        const cell = importCell(source, item, date1904);
        if (Object.keys(item.style).length) Object.assign(cell, styleFields(item.style));
        if (!Object.keys(cell).length) continue;
        if (++count > WORKBOOK_LIMITS.cells) throw RangeError(workbookCellLimitMessage);
        sheet.cells[item.address] = cell;
      }
    }
    if (mergeEnds.size) sheet.merges = Array.from(mergeEnds, ([start, end]) => start + ":" + end);
    restoreExcelFilters(sheet, source, await filters.sheet(source), date1904);
    sheets.push(sheet);
  }
  return { sheets, ...(date1904 && { date1904 }), ...(styles.length && { excelStyles: styles }) };
}
const excelErrors = new Set(["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"]);
export async function writeExcel(book) {
  const excel = new ExcelJS.Workbook(), describe = workbookCellDetails(book);
  const filters = new Map();
  excel.properties.date1904 = !!book.date1904;
  excel.calcProperties.fullCalcOnLoad = true;
  for (const sheet of book.sheets) {
    const target = excel.addWorksheet(sheet.name);
    if (sheet.freeze?.columns || sheet.freeze?.rows)
      target.views = [{state:"frozen",xSplit:sheet.freeze.columns,ySplit:sheet.freeze.rows}];
    for (const [col, width] of Object.entries(sheet.columnWidths || {})) target.getColumn(col).width = width;
    for (const [row, height] of Object.entries(sheet.rowHeights || {})) target.getRow(Number(row)).height = height;
    for (const col of sheet.hiddenColumns || []) target.getColumn(col).hidden = true;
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
    for (const number of sheet.hiddenRows || []) {
      const row = target.getRow(number);
      row.hidden = true;
      // ExcelJS omits empty rows unless they have an explicit height.
      if (!row.cellCount && !row.height) row.height = target.properties.defaultRowHeight;
    }
    const criteria = setExcelFilter(target, sheet, !!book.date1904, describe);
    if (criteria !== undefined) filters.set(target.id, criteria);
  }
  return new Blob([await writeFilteredExcel(excel, filters)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
