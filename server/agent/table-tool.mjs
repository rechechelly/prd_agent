import { arr, bool, compile, int, nullable, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { imageIdPattern } from "../attachments/image-source.mjs";
import { defineOnlineTool } from "../workspace/batch-tool.mjs";
import { importedCells, loadImports } from "../workspace/table-import.mjs";
import { contentVersion } from "../workspace/online-files.mjs";
import { calc, cell, columnOperations, createTableOperation, importOperation, structureOperations, table } from "../workspace/table-operation-schema.mjs";
import { editDocumentTables } from "./document-tables.mjs";
import { normalizeTableRequest, workbookFillSeries, workbookOperations } from "../workspace/spreadsheet.mjs";
import { documentTableRange } from "./table-structure.mjs";
import { calculationFields, calculationReceipt } from "../workspace/workbook-calculation.mjs";

const value = nullable(union([str(),num(),bool()]));
const formula = str({pattern:"^=",minLength:2,maxLength:8192});
const align = oneOf(["left","center","right"]);
const cellChange = union([
  ...[{value},{formula},{calc}].map(fields => obj({cell, ...fields, align:opt(align)})),
  obj({cell,align}),
]);
const imageId = str({pattern:imageIdPattern.source});
const pixels = opt(int({minimum:1}));
const imageAttrs = {alt:opt(str()), width:pixels, height:pixels};
const imageIndex = int({minimum:1, description:"One-based image index in this cell."});
const documentOperations = [
  ...structureOperations(),
  obj({op:oneOf(["set_cells"]), table, cells:arr(cellChange, {minItems:1,maxItems:2000})}),
  ...[{value},{formula},{series:workbookFillSeries}].map(fields =>
    obj({op:oneOf(["fill_range"]), table, range:str({minLength:1}), ...fields, only_empty:opt(bool())})),
  ...columnOperations,
  obj({op:oneOf(["insert_image"]), table, cell, image_id:imageId, ...imageAttrs}),
  obj({op:oneOf(["edit_image"]), table, cell, image_index:imageIndex, image_id:opt(imageId), ...imageAttrs}),
  obj({op:oneOf(["delete_image"]), table, cell, image_index:imageIndex}),
];
const create = createTableOperation({
  anchor:opt(str({pattern:"^[BT][1-9]\\d*$",description:"Existing block B or table T identifier. Use with side for placement. Omit both to append."})),
  side:opt(oneOf(["before","after"])),
});
const tableOrNew = description => str({ pattern: "^(?:T[1-9]\\d*|new)$", description });
const importTable = importOperation({
  table: tableOrNew("Document table ID, or 'new' to append a table at A1 using the first row as headers. Edit the new table in a later call."),
});
const checkTable = tableOrNew("Final document table ID, e.g. T1. Use 'new' if exactly one table is created in this call.");

// Match the operation and destination before reporting required fields. Otherwise the
// union can suggest e.g. a missing column for an import that actually needs a path.
function operationErrors(schemas, args, errors) {
  const index = /^\/operations\/(\d+)(?:\/|$)/.exec(errors[0]?.path ?? "")?.[1];
  const item = args?.operations?.[index];
  if (!item?.op) return;
  const matches = schemas.filter(({ properties }) =>
    properties.op.enum.includes(item.op) && !!properties.table === (item.table !== undefined));
  if (matches.length !== 1) return;
  const validator = compile(matches[0]);
  if (!validator.check(item)) return validator.errors(item).map(error => ({ ...error, path: "/operations/" + index + error.path }));
}

export function onlineTableTool(workspace, scope) {
  const operations = scope
    ? [...documentOperations, importOperation({ table })]
    : [...documentOperations, create, importTable, ...workbookOperations];
  return defineOnlineTool({
    workspace,
    name:"edit_online_table",
    description:scope
      ? "Atomically edit the selected document cells only. Pass id, content_version as base_version, and operations with table. Use set_cells for distinct inputs, fill_range for patterns or import_file for CSV or Excel values. The entire destination must fit the selection. Specify cell as the top left."
      : toolDescriptions.edit_online_table,
    parameters:obj({
      id:str({minLength:1}),
      base_version:str({minLength:1,description:"The content_version returned by the read."}),
      ...(!scope && calculationFields(checkTable)),
      operations:arr(union(operations), {minItems:1,maxItems:100}),
    }),
    strict:true,
    normalize:normalizeTableRequest,
    refineErrors:(args, errors) => operationErrors(operations, args, errors),
    addressHint:"Pass id, base_version and operations. Use table for document tables or sheet for workbooks. Each set_cells item needs cell and value or formula. Use fill_range for patterns and range for merges.",
    execute: args => editTable(workspace, scope, args),
  });
}

async function editTable(workspace, scope, {id, base_version, operations, ...checks}) {
  if (scope && (id !== scope.fileId || operations.some(op => op.table !== scope.table || op.op === "create_table")))
    throw Error("只能修改本轮选中的表格和单元格。");
  const node = workspace.target(id);
  const selectors = [...(checks.assertions ?? []), ...(checks.return_ranges ?? [])];
  if (!scope && node.type === "表格") {
    if (selectors.some(item => !item.sheet)) throw Error("工作簿校验和返回范围用 sheet 定位。");
    if (operations.some(op => op.table !== undefined)) throw Error("工作簿使用 sheet 指定目标工作表。");
    const imports = await loadImports(operations, workspace.readImportFile);
    return workspace.editWorkbook(workspace.target(id),base_version,operations,checks,imports);
  }
  if (selectors.some(item => !item.table)) throw Error("文档校验和返回范围用 table 定位。");
  if (storedDocumentType(node.type) !== "文档") throw Error("表格操作用于文档内表格或独立工作簿。HTML 源码请用 edit_online_file。");
  if (operations.some(op=>op.sheet !== undefined || op.op.endsWith("_sheet"))) throw Error("文档内表格使用 table 编号。工作表操作需要独立表格文件的 ID。");
  const html = node.html || "";
  if (contentVersion(html) !== base_version) throw Error("正文版本已变化，请重新读取当前表格位置和 content_version 后重试。");
  const imports = await loadImports(operations, workspace.readImportFile);
  operations = operations.map(op => {
    const data = imports.get(op);
    if (!data) return op;
    return { ...op, data, ...(op.table !== "new" && { cells: importedCells(data, "cell") }) };
  });
  const save = next => workspace.saveDocumentHtml(id, base_version, next);
  let status, results, receipt;
  if (scope) {
    results = operations.map(({table,op,data}) => ({table,op,...data?.report}));
    status = await scope.structure(html, operations.map(({table,...op}) => op), save, results);
  } else {
    const edited = editDocumentTables(html, operations, (getSheet, count, created) => {
      const sheets = new Map();
      function convert({ table, ...item }) {
        if (table === "new") {
          if (created.length !== 1) throw Error("校验中的 table:'new' 要求本批只新建一张表。请指定最终表格编号，例如 T1。");
          table = created[0];
        }
        if (!sheets.has(table)) sheets.set(table, getSheet(table));
        if (item.range) documentTableRange(sheets.get(table).grid, item.range);
        return { ...item, sheet: table };
      }
      const normalized = { assertions: checks.assertions?.map(convert), return_ranges: checks.return_ranges?.map(convert) };
      const book = { sheets: [...sheets.values()] };
      receipt = calculationReceipt(book, normalized, count).receipt;
      if (receipt.results) receipt.results = receipt.results.map(({sheet, ...cell}) => ({table:sheet, ...cell}));
    });
    results = edited.results;
    status = await save(edited.html);
  }
  return {id, status, content_version:contentVersion(workspace.target(id).html || ""),
    ...(receipt?.results ? { operations: results } : { results }), ...receipt};
}
