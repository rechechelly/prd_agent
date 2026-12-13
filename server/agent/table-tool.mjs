import { arr, bool, int, nullable, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { imageIdPattern } from "../attachments/image-source.mjs";
import { defineOnlineTool } from "../workspace/batch-tool.mjs";
import { contentVersion } from "../workspace/online-files.mjs";
import { calc, cell, columnOperations, createTableOperation, structureOperations, table } from "../workspace/table-operation-schema.mjs";
import { editDocumentTables } from "./document-tables.mjs";
import { normalizeTableRequest, workbookFillSeries, workbookOperations, worksheetErrors } from "../workspace/spreadsheet.mjs";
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
const imageIndex = int({minimum:1, description:"该格内图片序号，从 1 开始。"});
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
  anchor:opt(str({pattern:"^[BT][1-9]\\d*$",description:"现有正文块 B 编号或现有表 T 编号。与 side 配合确定新表位置；省略两者时追加到文末。"})),
  side:opt(oneOf(["before","after"])),
});

export function onlineTableTool(workspace, scope) {
  return defineOnlineTool({
    name:"edit_online_table",
    description:toolDescriptions.edit_online_table + (scope ? "本轮只操作引用的表格选区。" : ""),
    parameters:obj({
      id:str({minLength:1}),
      base_version:str({minLength:1,description:"读取结果的 content_version。"}),
      ...(!scope && calculationFields(table)),
      operations:arr(union(scope ? documentOperations : [...documentOperations,create,...workbookOperations]), {minItems:1,maxItems:100}),
    }),
    strict:true,
    normalize:normalizeTableRequest,
    refineErrors:scope ? undefined : worksheetErrors,
    addressHint:"传 id、base_version 和 operations；文档用 table，工作簿用 sheet。set_cells 的每格传 cell 和 value 或 formula；同规律填充用 fill_range。合并或取消合并传 range（如 A1:B2）。",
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
    return workspace.editWorkbook(node,base_version,operations,checks);
  }
  if (selectors.some(item => !item.table)) throw Error("文档校验和返回范围用 table 定位。");
  if (storedDocumentType(node.type) !== "文档") throw Error("表格操作用于文档内表格或独立工作簿。HTML 源码请用 edit_online_file。");
  if (operations.some(op=>op.sheet !== undefined || op.op.endsWith("_sheet"))) throw Error("文档内表格使用 table 编号。工作表操作需要独立表格文件的 ID。");
  const html = node.html || "";
  if (contentVersion(html) !== base_version) throw Error("正文版本已变化，请重新读取当前表格位置和 content_version 后重试。");
  const save = next => workspace.saveDocumentHtml(id, base_version, next);
  let status, results, receipt;
  if (scope) {
    results = operations.map(({table,op}) => ({table,op}));
    status = await scope.structure(html, operations.map(({table,...op}) => op), save, results);
  } else {
    const edited = editDocumentTables(html, operations, (getSheet, count) => {
      const sheets = new Map();
      function convert({ table, ...item }) {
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
