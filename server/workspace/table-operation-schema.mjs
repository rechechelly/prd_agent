import { arr, int, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";

export const table = str({pattern:"^T[1-9]\\d*$", description:"本次文档版本的表编号，例如 T1。"});
export const cell = str({pattern:"^[A-Z]{1,4}[1-9]\\d*$"});
const column = str({pattern:"^[A-Z]{1,4}$"});
const side = oneOf(["before","after"]);
const count = opt(int({minimum:1}));
export const calc = obj({
  op:oneOf(["sum","difference","product","quotient","average","value"]),
  refs:arr(union([str(),num()]), {minItems:1,maxItems:128}), unit:opt(str()),
});

export const columnOperations = [
  obj({op:oneOf(["format_dates"]), table, column, format:oneOf(["YYYY-MM"]),
    example_year:opt(int({minimum:1000,maximum:9999,description:"用户示例中明确给出的四位年份，用于消除两位年份的歧义。"}))}),
  obj({op:oneOf(["calculate_column"]), table, column, calc}),
];

export function axisOperations(axes, insertFields = {}) {
  return [
    obj({op:oneOf(axes.map(axis => "insert_" + axis)), table, cell, side, count, ...insertFields}),
    obj({op:oneOf(axes.map(axis => "delete_" + axis)), table, cell, count}),
  ];
}
export function structureOperations(insertFields = {}) {
  const range = str({pattern:"^[A-Z]{1,4}[1-9]\\d*(?::[A-Z]{1,4}[1-9]\\d*)?$",
    description:"文档表格的逻辑坐标。合并传完整矩形（如 A1:B2）；取消合并可传合并区域内任一坐标（如 B2）或完整矩形。"});
  return [
    ...axisOperations(["rows","columns"], insertFields),
    obj({op:oneOf(["merge_cells","unmerge_cells"]), table, range}),
    obj({op:oneOf(["merge_cells"]), table, cell, end:cell}),
    obj({op:oneOf(["split_cell"]), table, cell}),
    obj({op:oneOf(["delete_table"]), table}),
  ];
}

export function createTableOperation(placement, text = str()) {
  return obj({op:oneOf(["create_table"]), ...placement,
    headers:arr(text, {minItems:1}), rows:opt(arr(arr(text)))});
}
