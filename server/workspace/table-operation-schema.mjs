import { arr, int, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";

export const table = str({pattern:"^T[1-9]\\d*$", description:"Table ID in this document version, e.g. T1."});
export const cell = str({pattern:"^[A-Z]{1,4}[1-9]\\d*$"});
export function importOperation(destination) {
  return obj({
    op: oneOf(["import_file"]),
    path: str({ pattern: "\\S", description: "Task-relative CSV, TSV, XLS or XLSX file. For uploads, use originalFile." }),
    source_sheet: opt(str({ minLength: 1, description: "Excel source sheet name. Defaults to the first sheet." })),
    source_range: opt(str({ minLength: 1, description: "Source rectangle such as A2:C100. Defaults to the used range." })),
    ...destination,
    cell: opt({ ...cell, description: "Destination top-left cell. Defaults to A1." }),
  }, { description: "Overwrite a rectangle including blanks with values only. Excel formulas require cached values. Unmerge destination cells first." });
}
const column = str({pattern:"^[A-Z]{1,4}$"});
const side = oneOf(["before","after"]);
const count = opt(int({minimum:1}));
export const calc = obj({
  op:oneOf(["sum","difference","product","quotient","average","value"]),
  refs:arr(union([str(),num()]), {minItems:1,maxItems:128}), unit:opt(str()),
});

export const columnOperations = [
  obj({op:oneOf(["format_dates"]), table, column, format:oneOf(["YYYY-MM"]),
    example_year:opt(int({minimum:1000,maximum:9999,description:"Four-digit year explicitly shown in a user example to resolve a two-digit year."}))}),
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
    description:"Logical document cell coordinates. Merge a complete rectangle such as A1:B2. To unmerge use any cell inside it or the whole rectangle."});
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
