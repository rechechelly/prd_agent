import { cellAddress, columnLabel } from "../../shared/table-cells.mjs";
import { coordinate } from "../../shared/workbook-formulas.mjs";
import { createWorkbook, sheetBounds, workbookRange, workbookSheet } from "../../shared/workbook.mjs";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { queryDocumentSheet } from "../agent/document-tables.mjs";
import { queryCellReader, queryWorkbook } from "./workbook-query.mjs";

function source(node, {sheet, table, range}) {
  if (!range || Boolean(sheet) === Boolean(table)) throw Error("统计需要 range，以及工作表 sheet 或文档表号 table。");
  let book, tab;
  if (node.type === "表格" && sheet) {
    book = node.workbook ?? createWorkbook();
    tab = workbookSheet(book, sheet);
  } else if (storedDocumentType(node.type) === "文档" && table) {
    tab = queryDocumentSheet(node.html || "", table);
    book = {sheets:[tab]};
  } else throw Error("文件类型与查询的 sheet 或 table 不符。");
  return {book, tab, box:workbookRange(range)};
}

function rangeColumn(label, box, read) {
  if (label.startsWith("@")) {
    const header = label.slice(1), matches = [];
    for (let i = box.left; i <= box.right; i++) {
      const col = columnLabel(i);
      if (String(read(col + box.top) ?? "").trim() === header) matches.push(col);
    }
    if (matches.length !== 1) throw Error("关联键 " + label + " 在选定范围的表头中匹配 " + matches.length + " 列，请核对范围或指定列字母。");
    return matches[0];
  }
  const column = String(label).toUpperCase(), index = coordinate(column + "1").column;
  if (index < box.left || index > box.right) throw Error(column + " 列超出关联范围。");
  return column;
}

function lookupColumns(main, other, spec, readMain) {
  const readForeign = main.book === other.book ? readMain : queryCellReader(other.book);
  const mainValue = address => readMain(main.tab, address);
  const foreignValue = address => readForeign(other.tab, address);
  const index = new Map();
  const key = rangeColumn(spec.key,main.box,mainValue), foreignKey = rangeColumn(spec.foreign_key,other.box,foreignValue);
  for (const addr in other.tab.cells) {
    if (addr.replace(/\d+$/, "") !== foreignKey) continue;
    const row = coordinate(addr).row;
    if (row <= other.box.top || row > other.box.bottom) continue;
    const k = foreignValue(addr);
    if (k == null || k === "") continue;
    const text = String(k);
    if (index.has(text)) throw Error("关联表 " + addr + " 的键重复，需使用唯一键进行匹配。");
    index.set(text,row);
  }
  let lastRow, targetRow;
  function match(row) {
    if (row === main.box.top) return other.box.top;
    if (row !== lastRow) {
      targetRow = index.get(String(mainValue(key + row) ?? ""));
      if (targetRow === undefined) throw Error("主表 " + key + row + " 找不到匹配的关联行。");
      lastRow = row;
    }
    return targetRow;
  }
  return {key, foreignKey, box:other.box, date1904:!!other.book.date1904, match,
    value: (col, row) => foreignValue(col + match(row))};
}

export function queryTable(node, selector, query, resolve, pivotColumn, maxResultCells) {
  const main = source(node,selector);
  const readCell = queryCellReader(main.book);
  const spec = query.lookup;
  // In a write batch the current workbook includes all preceding operations.
  const foreign = spec && (spec.id && spec.id !== node.id ? resolve(spec.id) : node);
  const lookup = spec && lookupColumns(main, source(foreign,spec),spec, readCell);
  const result = queryWorkbook(main.book,main.tab,selector.range,query,pivotColumn,lookup,{ readCell, maxResultCells });
  return {
    ...(selector.sheet ? {sheet:main.tab.id,name:main.tab.name} : {table:selector.table}),range:selector.range,
    ...(spec && {lookup:{id:foreign.id,title:foreign.title,...(spec.sheet ? {sheet:spec.sheet} : {table:spec.table}),
      range:spec.range,key:lookup.key,foreign_key:lookup.foreignKey}}),...result};
}

export function readTableQuery(node, selector, query, resolve, version, maxChars) {
  if (node.type === "表格" && selector.sheet && selector.range === undefined) {
    const { rows, columns } = sheetBounds(workbookSheet(node.workbook ?? createWorkbook(), selector.sheet));
    if (rows < 2 || !columns) throw Error("工作表缺少表头或数据行，请明确指定统计范围");
    selector = { ...selector, range: "A1:" + cellAddress(rows, columns) };
  }
  const result = {id:node.id,title:node.title,type:node.type,content_version:version,
    ...queryTable(node, selector, query, resolve, undefined, maxChars)};
  if (JSON.stringify(result).length > maxChars) throw Error("聚合结果超出读取预算，请使用 top 读取排名、减少分组或用 where 缩小范围。");
  return result;
}
