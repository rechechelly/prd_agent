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

const sheet = str({ minLength: 1, description: "工作表的 id 或名称。" });
const name = str({ minLength: 1, maxLength: 31 });
const value = nullable(union([str(), num(), bool()]));
const cell = str({ pattern: "^[A-Z]{1,3}[1-9]\\d*$" });
const joinKey = str({pattern:"^(?:[A-Za-z]{1,3}|@.{1,128})$", description:"优先用 @加该侧唯一表头（如 @编号、@SKU）；也可用该侧实际列字母。"});
const column = str({pattern:"^(?:lookup\\.)?[A-Za-z]{1,3}$", description:"主表用原列号（如 B），关联表用 lookup. 加原列号（如 lookup.C）。"});
const metricName = str({ minLength: 1, maxLength: 100 });
const operand = union([metricName, num()]);
const condition = obj({
  column,
  op: oneOf(["eq", "ne", "lt", "lte", "gt", "gte"]),
  value,
});
const fillAxis = opt(oneOf(["row", "column"], {
  description: "row 向下，column 向右。单行默认向右，其余范围默认向下。矩形的另一方向重复同一序列。",
}));
export const workbookFillSeries = union([
  obj({ start: num(), step: num(), axis: fillAxis }),
  obj({ values: arr(value, { minItems: 1, maxItems: 2000 }), axis: fillAxis }),
], { description: "等差数列用 start、step（可为负数或小数）；循环序列用 values，从范围左上角开始。" });
const tableLookup = obj({
  id: opt(str({minLength:1, description:"关联表所属在线文件 ID，省略时使用当前文件。"})),
  sheet: opt(sheet), table: opt(str({pattern:"^T[1-9]\\d*$"})),
  range: str({description:"关联表范围，首行是表头。"}),
  key: joinKey, foreign_key: joinKey,
});
export const workbookQueryFields = {
  lookup: opt(tableLookup),
  where: opt(arr(condition, { maxItems: 16, description: "所有条件同时满足才纳入统计；日期值传 YYYY-MM-DD。" })),
  group_by: opt(arr(obj({ column, period: opt(oneOf(["month", "quarter", "year"])) }), {
    maxItems: 4, description: "每个维度组合输出一行，按用户要求的汇总粒度选列。例如按地区汇总时只传地区列，商品编码在 lookup 中作关联键。",
  })),
  metrics: arr(obj({
    name: metricName,
    column,
    op: oneOf(["sum", "count", "avg", "min", "max"]),
    multiply_by: opt(column),
    adjustments: opt(arr(obj({
      where: arr(condition, { minItems: 1, maxItems: 16 }),
      multiply: num({ description: "仅对该指标匹配的行乘此系数。" }),
    }), { maxItems: 8, description: "同一实付指标可包含多个调整；连续期间适用同一折扣时，用一个起止日期条件覆盖整段。未匹配行按原值计入该指标。" })),
  }), { minItems: 1, maxItems: 12 }),
  calculated: opt(arr(obj({
    name: metricName,
    left: operand,
    right: operand,
    op: oneOf(["add", "subtract", "multiply", "divide"]),
    percent: opt(bool({ description: "仅用于 divide。设为 true 将比值乘 100，得到百分数。" })),
  }), { maxItems: 12, description: "在每组和合计上计算。操作数使用前面定义的指标名或数值；空值和零分母返回 null。" })),
  decimals: opt(int({ minimum: 0, maximum: 12, description: "结果保留的小数位数，默认 2。" })),
  rounding: opt(oneOf(["final", "group"], { description: "final 按原始精度聚合再舍入；group 的 sum 合计累加已舍入的分组金额。" })),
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
  }, {description:"从另一工作簿（source.id）或本簿一次复制矩形值到目标 sheet 的左上格 cell，包含空格。保留目标格式。"}),
  obj({ op: oneOf(["sort_range"]), sheet, range: str({minLength:1}),
    by: arr(obj({ column: str({pattern:"^[A-Z]{1,3}$"}), direction: oneOf(["asc", "desc"]) }), {minItems:1,maxItems:16}),
  }, {description:"按多个键依次排序整个数据区域，不含表头和合计。保留位置格式，区域内同行相对引用随行平移，外部来源保持原引用。请放在最后一步。"}),
  obj({ op: oneOf(["merge_cells"]), sheet,
    range: str({description:"合并矩形区域，如 A1:D1，保留左上角内容。"}),
    discard_covered: opt(bool({description:"明确同意丢弃其他格的已有内容时传 true；默认遇到已有值或公式会报告其坐标。"})),
  }),
  obj({ op: oneOf(["unmerge_cells"]), sheet, range: str({description:"传合并区内任一单格或包含完整合并区的矩形。"}) }),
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
    range: str({ description: "如 C2:C200。value、formula、series 选择一项；style 可独立使用。公式以左上角为基准平移，$ 锁定行或列。" }),
    only_empty: opt(bool({description:"只填空格，保留区域内已有值和公式。"})),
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
    range: str({description:"源工作表中包含表头的范围。"}), query: obj(workbookQueryFields),
    name: str({minLength:1,maxLength:31,description:"当前工作簿尚未使用的表名。query_to_sheet 会在同一项操作中创建这张新工作表并写入汇总。"}),
    pivot_column: opt({...column, description:"从 group_by 的两个维度中指定横向展开的列，例如 A 或 lookup.B。仅支持一个 sum 或 count 指标。缺少的组合留空；group 按各交叉格舍入后汇总，final 按源值汇总后舍入。"}),
  }),
  obj({ op: oneOf(["rename_sheet"]), sheet, name }),
  obj({ op: oneOf(["delete_sheet"]), sheet }),
];

// New workbooks use the same validators without repeating the complete edit
// schema twice in the single-file and batch forms of write_online_file.
export const initialOperations = opt(arr(obj({
  op: oneOf(workbookOperations.flatMap(schema => schema.properties.op.enum)),
}, { additionalProperties: true }), {
  minItems: 1, maxItems: 100, description: "仅 spreadsheet，初始表 Sheet1。各项字段同 edit_online_table 的工作簿操作。"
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
