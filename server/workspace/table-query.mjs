import { columnLabel } from "../../shared/table-cells.mjs";
import { coordinate, workbookCellDetails } from "../../shared/workbook-formulas.mjs";
import { createWorkbook, workbookRange, workbookSheet } from "../../shared/workbook.mjs";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { queryDocumentSheet } from "../agent/document-tables.mjs";
import { queryWorkbook } from "./workbook-query.mjs";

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

function cellReader({book, tab}) {
  const read = workbookCellDetails(book);
  return address => {
    const cell = read(tab.id, address);
    if (cell.error) throw Error(tab.name + "!" + address + " 公式错误：" + cell.error);
    return cell.value;
  };
}

function lookupColumns(main, other, spec) {
  const foreignValue = cellReader(other), mainValue = cellReader(main), index = new Map();
  const key = rangeColumn(spec.key,main.box,mainValue), foreignKey = rangeColumn(spec.foreign_key,other.box,foreignValue);
  for (const addr of Object.keys(other.tab.cells)) {
    if (addr.replace(/\d+$/, "") !== foreignKey) continue;
    const row = coordinate(addr).row;
    if (row <= other.box.top || row > other.box.bottom) continue;
    const k = foreignValue(addr);
    if (k == null || k === "") continue;
    const text = String(k);
    if (index.has(text)) throw Error("关联表 " + addr + " 的键重复，需使用唯一键进行匹配。");
    index.set(text,row);
  }
  return {key, foreignKey, box:other.box, date1904:!!other.book.date1904, value(col,row) {
    const target = row === main.box.top ? other.box.top : index.get(String(mainValue(key+row) ?? ""));
    if (target === undefined) throw Error("主表 " + key + row + " 找不到匹配的关联行。");
    return foreignValue(col+target);
  }};
}

export function readTableQuery(node, selector, query, resolve, version, maxChars) {
  const main = source(node,selector);
  const spec = query.lookup;
  const foreign = spec && (spec.id ? resolve(spec.id) : node);
  const lookup = spec && lookupColumns(main, source(foreign,spec),spec);
  const result = queryWorkbook(main.book,main.tab,selector.range,query,undefined,lookup);
  if (JSON.stringify(result).length > maxChars) throw Error("聚合结果超出读取预算，请减少分组或用 where 缩小范围。");
  return {id:node.id,title:node.title,type:node.type,content_version:version,
    ...(selector.sheet ? {sheet:main.tab.id,name:main.tab.name} : {table:selector.table}),range:selector.range,
    ...(spec && {lookup:{id:foreign.id,title:foreign.title,...(spec.sheet ? {sheet:spec.sheet} : {table:spec.table}),
      range:spec.range,key:lookup.key,foreign_key:lookup.foreignKey}}),...result};
}
