import { arr, bool, compile, int, nullable, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { cellContent, workbookCellDetails } from "../../shared/workbook-formulas.mjs";
import { cellAddress } from "../../shared/table-cells.mjs";
import { coveredCellAnchor, intersectingMerges } from "../../shared/workbook-ranges.mjs";
import { importOperation } from "./table-operation-schema.mjs";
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
const fillAxis = opt(oneOf(["row", "column"], {
  description: "row fills down, column fills right. Single rows default right and others down. Repeat the sequence on the other axis.",
}));
export const workbookFillSeries = union([
  obj({ start: num(), step: num(), axis: fillAxis }),
  obj({ values: arr(value, { minItems: 1, maxItems: 2000 }), axis: fillAxis }),
], { description: "Use start and step for arithmetic series (including negative or fractional steps), values for cyclic lists. Start at the top left." });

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
  importOperation({ sheet }),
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

export function validateInitialOperations(operations) {
  for (const [i, op] of operations.entries()) {
    const validator = worksheetValidators.get(op.op);
    if (!validator?.check(op)) {
      const error = validator?.errors(op)[0];
      throw Error(`第 ${i+1} 项 ${op.op} 参数无效 ${error?.path ?? ""}。请按 edit_online_table 工作簿格式填写。`);
    }
  }
}

export function readWorkbook(node, sheet, range, version) {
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
  const describe = workbookCellDetails(book), cells = [];
  const merges = intersectingMerges(tab, box);
  const anchors = new Set(merges.map(range => range.split(":")[0]));
  function add(address) {
    const cell = tab.cells[address];
    cells.push({ address, ...cellContent(describe(tab.id, address)), ...(cell?.style && { style: cell.style }) });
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
