import { arr, bool, compile, int, nullable, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import XLSX from "xlsx";
import { workbookCellDetails } from "../../shared/workbook-formulas.mjs";
import { formatCellValue } from "../../shared/workbook-format.mjs";
import { cellAddress } from "../../shared/table-cells.mjs";
import { coveredCellAnchor, intersectingMerges } from "../../shared/workbook-ranges.mjs";
import { queryTable } from "./table-query.mjs";
import {
  createWorkbook,
  workbookRange,
  workbookSheet,
  workbookSummary,
} from "../../shared/workbook.mjs";

const sheet = str({ minLength: 1, description: "Worksheet ID or name." });
const name = str({ minLength: 1, maxLength: 31 });
const value = nullable(union([str(), num(), bool()]));
const cell = str({ pattern: "^[A-Z]{1,3}[1-9]\\d*$" });
const joinKey = str({pattern:"^(?:[A-Za-z]{1,3}|@.{1,128})$", description:"Use @ followed by a unique header on this side, e.g. @SKU, or the actual column letter."});
const column = str({pattern:"^(?:lookup\\.)?[A-Za-z]{1,3}$", description:"Use actual column letters. Main B, lookup table lookup.C."});
const metricName = str({ minLength: 1, maxLength: 100 });
const operand = union([metricName, num()]);
const condition = obj({
  column,
  op: oneOf(["eq", "ne", "lt", "lte", "gt", "gte"]),
  value,
});
const fillAxis = opt(oneOf(["row", "column"], {
  description: "row fills down, column fills right. Single rows default right and others down. Repeat the sequence on the other axis.",
}));
export const workbookFillSeries = union([
  obj({ start: num(), step: num(), axis: fillAxis }),
  obj({ values: arr(value, { minItems: 1, maxItems: 2000 }), axis: fillAxis }),
], { description: "Use start and step for arithmetic series (including negative or fractional steps), values for cyclic lists. Start at the top left." });
const tableLookup = obj({
  id: opt(str({minLength:1, description:"Online file ID of the lookup source. Defaults to this file."})),
  sheet: opt(sheet), table: opt(str({pattern:"^T[1-9]\\d*$"})),
  range: str({description:"Lookup range including its header row."}),
  key: joinKey, foreign_key: joinKey,
});
export const workbookQueryFields = {
  lookup: opt(tableLookup),
  where: opt(arr(condition, { maxItems: 16, description: "All filters must match. Use YYYY-MM-DD for dates." })),
  group_by: opt(arr(obj({ column, period: opt(oneOf(["month", "quarter", "year"])) }), {
    maxItems: 4, description: "One row per dimension combination. For regional totals group only by region and join on product ID in lookup.",
  })),
  metrics: arr(obj({
    name: metricName,
    column,
    op: oneOf(["sum", "count", "avg", "min", "max"]),
    multiply_by: opt(column),
    adjustments: opt(arr(obj({
      where: arr(condition, { minItems: 1, maxItems: 16 }),
      multiply: num({ description: "Multiply matching rows by this factor for this metric only." }),
    }), { maxItems: 8, description: "A metric may have several adjustments. Cover consecutive periods with one date interval for a common discount. Unmatched rows keep their original value." })),
  }), { minItems: 1, maxItems: 12 }),
  calculated: opt(arr(obj({
    name: metricName,
    left: operand,
    right: operand,
    op: oneOf(["add", "subtract", "multiply", "divide"]),
    percent: opt(bool({ description: "Only for divide. Set true to multiply the ratio by 100." })),
  }), { maxItems: 12, description: "Calculate for every group and the total. Operands are prior metric names or numeric constants. Missing values and zero denominators produce null." })),
  decimals: opt(int({ minimum: 0, maximum: 12, description: "Decimal places in results. Default 2." })),
  rounding: opt(oneOf(["final", "group"], { description: "final aggregates before rounding. For group, sum totals add rounded group values." })),
};

export const workbookCellStyle = obj({
  fontFamily: opt(str({maxLength:255})),
  fontSize: opt(num({minimum:1,maximum:409})),
  vertical: opt(oneOf(["top", "middle", "bottom"])),
  wrap: opt(bool()),
  indent: opt(int({minimum:0, maximum:250})),
  border: opt(int({minimum:0, maximum:15})),
  bold: opt(bool()),
  italic: opt(bool()),
  underline: opt(bool()),
  strike: opt(bool()),
  align: opt(oneOf(["left", "center", "right"])),
  color: opt(str({maxLength:255})),
  background: opt(str({maxLength:255})),
  format: opt(oneOf(["general", "number", "currency", "accounting", "date", "time", "percent", "fraction", "scientific", "text", "special", "custom"])),
  numberFormat: opt(str({maxLength:255})),
});
const entry = {
  value: opt(value),
  formula: opt(str({pattern:"^=", minLength:2, maxLength:8192})),
  style: opt(nullable(workbookCellStyle)),
};
export const workbookOperations = [
  obj({ op: oneOf(["copy_values"]), sheet, cell,
    source: obj({ id: opt(str({minLength:1})), sheet, range: str({minLength:1}) }),
  }, {description:"Copy a rectangle of values including blanks from source.id or this workbook to the top-left cell on sheet. Preserve destination formatting."}),
  obj({ op: oneOf(["sort_range"]), sheet, range: str({minLength:1}),
    by: arr(obj({ column: str({pattern:"^[A-Z]{1,3}$"}), direction: oneOf(["asc", "desc"]) }), {minItems:1,maxItems:16}),
  }, {description:"Sort entire detail rows by the supplied keys in order. Exclude headers and totals. Keep formatting in place, shift relative row references inside the range and preserve external references. Sort last."}),
  obj({ op: oneOf(["merge_cells"]), sheet,
    range: str({description:"Merge a rectangle such as A1:D1. Keep top-left content."}),
    discard_covered: opt(bool({description:"Set true only with permission to discard other cells. Otherwise occupied cells are reported."})),
  }),
  obj({ op: oneOf(["unmerge_cells"]), sheet, range: str({description:"Any cell in the merged range, or a rectangle covering the entire merge."}) }),
  obj({
    op: oneOf(["set_cells"]),
    sheet,
    cells: arr(obj({cell, ...entry}, {minProperties:2, not:{required:["value","formula"]}}), {
      minItems: 1,
      maxItems: 2000,
    }),
  }),
  obj({
    op: oneOf(["fill_range"]),
    sheet,
    range: str({ description: "Example C2:C200. Choose value, formula or series. style may be used alone. Formulas shift relative to the top left. Lock rows or columns with $." }),
    only_empty: opt(bool({description:"Fill blanks only, preserving existing values and formulas."})),
    ...entry,
    series: opt(workbookFillSeries),
  }),
  obj({
    op: oneOf(["insert_rows", "delete_rows", "insert_columns", "delete_columns"]),
    sheet,
    at: int({ minimum: 1 }),
    count: opt(int({ minimum: 1 })),
  }),
  obj({ op: oneOf(["add_sheet"]), name }),
  obj({
    op: oneOf(["query_to_sheet"]), sheet,
    range: str({description:"Source range including headers."}), query: obj(workbookQueryFields),
    name: str({minLength:1,maxLength:31,description:"Unused worksheet name. query_to_sheet creates and populates the new sheet in one operation."}),
    pivot_column: opt({...column, description:"Choose one of two group_by dimensions to expand horizontally, e.g. A or lookup.B. Requires one sum or count."}),
  }),
  obj({ op: oneOf(["rename_sheet"]), sheet, name }),
  obj({ op: oneOf(["delete_sheet"]), sheet }),
];

// New workbooks use the same validators without repeating the complete edit
// schema twice in the single-file and batch forms of write_online_file.
export const initialOperations = opt(arr(obj({
  op: oneOf(workbookOperations.flatMap(schema => schema.properties.op.enum)),
}, { additionalProperties: true }), {
  minItems: 1, maxItems: 100, description: "Spreadsheet only. Initial sheet is Sheet1. Use the workbook operations of edit_online_table."
}));
const worksheetValidators = new Map(workbookOperations.flatMap(schema => {
  const validator = compile(schema);
  return schema.properties.op.enum.map(op => [op, validator]);
}));

// Only normalize unambiguous shorthand, then validate against the canonical
// schema. Conflicting fields still reach the validator and fail atomically.
export function normalizeTableRequest(args) {
  if (!Array.isArray(args?.operations)) return args;
  const operations = args.operations.map(item => {
    if (item?.op === "set_cells" && item.cell !== undefined && !Object.hasOwn(item, "cells")) {
      const { op, sheet, table, ...entry } = item;
      return { op, ...(sheet !== undefined && {sheet}), ...(table !== undefined && {table}), cells: [entry] };
    }
    if (item?.op === "delete_sheet" && item.name === item.sheet && typeof item.sheet === "string") {
      const { name, ...operation } = item;
      return operation;
    }
    return item;
  });
  return { ...args, operations };
}

export function worksheetErrors(args, errors) {
  const match = /^\/operations\/(\d+)(?:\/|$)/.exec(errors[0]?.path ?? "");
  const op = match && args?.operations?.[match[1]];
  if (op?.table !== undefined) return;
  const validator = worksheetValidators.get(op?.op);
  if (!validator || validator.check(op)) return;
  return validator.errors(op).map(error => ({ ...error, path: "/operations/" + match[1] + error.path }));
}

export function validateInitialOperations(operations) {
  for (const [i, op] of operations.entries()) {
    const validator = worksheetValidators.get(op.op);
    if (!validator?.check(op)) {
      const error = validator?.errors(op)[0];
      throw Error(`第 ${i+1} 项 ${op.op} 参数无效 ${error?.path ?? ""}。请按 edit_online_table 工作簿格式填写。`);
    }
  }
}

export function querySheetCells(node, op, reports, resolve) {
  if (op.query?.top !== undefined)
    throw Error("前 N 名排名和占比请用 read_online_file 的 query.top。query_to_sheet 保存完整分组或交叉汇总。");
  const result = queryTable(node, op, op.query, resolve, op.pivot_column);
  const groups = op.query.group_by?.length ?? 0;
  const total = result.footer ?? result.columns.map((label, index) =>
    index < groups ? (index === 0 ? "合计" : null) : result.totals[label]);
  const values = [result.columns, ...(groups ? result.rows : []), total];
  reports.push({ name: op.name, matched_rows: result.matched_rows, totals: result.totals, ...(result.warnings && {warnings:result.warnings}),
    range: "A1:" + cellAddress(values.length, result.columns.length), total_row: values.length });
  return values.flatMap((row, r) => row.flatMap((value, c) =>
    value == null ? [] : [{address:cellAddress(r + 1, c + 1), value,
      ...((r === 0 || (groups && r === values.length - 1)) && {style:{bold:true}})}]));
}

export function describeWorkbookCells(book, projectFormula) {
  return workbookCellDetails(book, (value, style, date1904) =>
    formatCellValue(XLSX.SSF.format, value, style, date1904), projectFormula);
}

export function readWorkbook(node, sheet, range, version, maxChars, reader) {
  const book = node.workbook ?? createWorkbook();
  const meta = { id: node.id, title: node.title, type: node.type, content_version: version };
  if (!sheet) {
    if (range) throw Error("请同时提供 sheet 和 range 来定位工作表中的范围");
    return { ...meta, sheets: workbookSummary(book) };
  }
  const tab = workbookSheet(book, sheet);
  const box = workbookRange(range ?? "A1:J15");
  if ((box.bottom - box.top + 1) * (box.right - box.left + 1) > 2000)
    throw Error("一次最多读取 2000 个格，请缩小 range");
  const describe = reader ?? describeWorkbookCells(book), cells = [];
  const merges = intersectingMerges(tab, box);
  const anchors = new Set(merges.map(range => range.split(":")[0]));
  let size = JSON.stringify(merges).length;
  function add(address) {
    const cell = tab.cells[address];
    const entry = { address, ...describe(tab.id, address), ...(cell?.style && { style: cell.style }) };
    size += JSON.stringify(entry).length;
    if (size > maxChars) throw Error("单元格内容超出读取预算，请缩小 range");
    cells.push(entry);
  }
  for (let row = box.top; row <= box.bottom; row++) {
    for (let col = box.left; col <= box.right; col++) {
      const address = cellAddress(row, col);
      if (coveredCellAnchor(tab, address)) continue;
      const isAnchor = anchors.delete(address);
      if (isAnchor || tab.cells[address] || (!merges.length && box.top === box.bottom && box.left === box.right))
        add(address);
    }
  }
  for (const address of anchors) add(address);
  return { ...meta, sheet: tab.id, name: tab.name, range: range ?? "A1:J15", merges, cells };
}
