import { withDocumentOperations } from "../workspace/document-import.mjs";
import { VIDEO_ID_PATTERN } from "../../shared/document-video.mjs";
import { arr, bool, compile, int, nullable, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { documentCellInstructions, toolDescriptions } from "../../shared/agent-catalog.mjs";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { imageIdPattern } from "../attachments/image-source.mjs";
import { defineOnlineTool } from "../workspace/batch-tool.mjs";
import { loadImports } from "../workspace/table-import.mjs";
import { contentVersion } from "../workspace/online-files.mjs";
import { cell, createTableOperation, formatDatesOperation, importOperation, structureOperations, table } from "../workspace/table-operation-schema.mjs";
import { editDocumentTables } from "./document-tables.mjs";
import { normalizeTableRequest, workbookFillSeries, workbookOperations } from "../workspace/spreadsheet.mjs";

const value = nullable(union([str(),num(),bool()]));
const formula = str({pattern:"^=",minLength:2,maxLength:8192});
const align = oneOf(["left","center","right"]);
const cellChange = union([
  ...[{value},{formula}].map(fields => obj({cell, ...fields, align:opt(align)})),
  obj({cell,align}),
]);
const imageId = str({pattern:imageIdPattern.source});
const path = str({minLength:1});
const imageSources = [{image_id:imageId},{path}];
const pixels = opt(int({minimum:1}));
const imageAttrs = {alt:opt(str()), width:pixels, height:pixels};
const imageIndex = int({minimum:1, description:"One-based image index in this cell."});
const documentOperations = [
  ...structureOperations(),
  obj({op:oneOf(["set_cells"]), table, cells:arr(cellChange, {minItems:1,maxItems:2000})}),
  ...[{value},{formula},{series:workbookFillSeries}].map(fields =>
    obj({op:oneOf(["fill_range"]), table, range:str({minLength:1}), ...fields, only_empty:opt(bool())})),
  formatDatesOperation,
  ...imageSources.map(source => obj({op:oneOf(["insert_image"]), table, cell, ...source, ...imageAttrs})),
  obj({op:oneOf(["edit_image"]), table, cell, image_index:imageIndex, image_id:opt(imageId), ...imageAttrs}),
  obj({op:oneOf(["delete_image"]), table, cell, image_index:imageIndex}),
];
const placement = {
  anchor:opt(str({pattern:"^[BT][1-9]\\d*$",description:"Existing block B or table T identifier. Use with side for placement. Omit both to append."})),
  side:opt(oneOf(["before","after"])),
};
const importTable = importOperation({
  table: str({pattern:"^(?:T[1-9]\\d*|new)$", description:"Document table ID, or 'new' to append a table at A1 using the first row as headers. Edit the new table in a later call."}),
});

const documentTables = [...documentOperations, createTableOperation(placement), importTable];
const documentEdits = [
  ...documentTables,
  ...imageSources.map(source => obj({op:oneOf(["insert_image"]), ...source, ...imageAttrs, ...placement})),
  ...[{video_id:str({pattern:VIDEO_ID_PATTERN.source})},{path}].map(source =>
    obj({op:oneOf(["insert_video"]), ...source, ...placement})),
];
// Advertise supported operation names once. The discriminated union remains
// authoritative for all fields (including nested ranges, cells and images).
function compactOperations(operations) {
  const names = [...new Set(operations.flatMap(schema => schema.properties.op.enum))];
  return arr(obj({op:oneOf(names)}, {open:true}), {minItems:1,maxItems:100});
}

export function documentParameters(fields) {
  return {
    parameters: obj({...fields, operations:opt(compactOperations(documentEdits))}),
    validation: obj({...fields, operations:opt(arr(union(documentEdits), {minItems:1,maxItems:100}))}),
    strict:true,
    normalize: normalizeTableRequest,
    refineErrors:(args, errors) => operationErrors(documentEdits, args, errors),
  };
}

// Match the operation and destination before reporting required fields. Otherwise the
// union can suggest e.g. a missing column for an import that actually needs a path.
function operationErrors(schemas, args, errors) {
  const index = /^\/operations\/(\d+)(?:\/|$)/.exec(errors[0]?.path ?? "")?.[1];
  const item = args?.operations?.[index];
  if (!item?.op) return;
  const supported = schemas.filter(({ properties }) => properties.op.enum.includes(item.op));
  if (!supported.length) return [{ keyword: "enum", path: "/operations/" + index + "/op" }];
  const matches = supported.filter(({ properties }) =>
    !!properties.table === (item.table !== undefined) &&
    (!["insert_image","insert_video"].includes(item.op) || !!properties.path === (item.path !== undefined)));
  if (matches.length !== 1) return;
  const validator = compile(matches[0]);
  if (!validator.check(item)) return validator.errors(item).map(error => ({ ...error, path: "/operations/" + index + error.path }));
}

export function onlineTableTool(workspace, scope) {
  const operations = scope
    ? [...documentOperations, importOperation({ table })]
    : workbookOperations;
  const version = str({minLength:1});
  const target = {
    id:str({minLength:1}),
    ...(scope ? {base_version:version} : {
      base_version:opt(version), title:opt(str({minLength:1})), parent_id:opt(nullable(str({minLength:1}))),
    }),
  };
  const requiredForCells = schema => scope ? schema : opt(schema);
  return defineOnlineTool({
    workspace,
    name:scope ? "edit_online_doc" : "edit_online_table",
    description:scope
      ? "Edit selected document cells only. Pass id, content_version as base_version, and operations. " + documentCellInstructions +
        " import_file takes CSV/Excel path, table and top-left cell. The entire destination must fit the selection. On formula errors correct and retry the whole batch with the same base_version."
      : toolDescriptions.edit_online_table,
    parameters:obj({...target, operations:requiredForCells(compactOperations(operations))}),
    validation:obj({...target, operations:requiredForCells(arr(union(operations), {minItems:1,maxItems:100}))}),
    strict:true,
    normalize:normalizeTableRequest,
    refineErrors:(args, errors) => operationErrors(operations, args, errors),
    addressHint:"Pass id, base_version and operations. Merge by range. Use edit_online_doc with table for document tables or edit_online_table with sheet for workbooks.",
    execute(args) {
      if (!scope) {
        if (workspace.target(args.id).type !== "表格")
          throw Error("edit_online_table 仅适用于独立工作簿。文档内表格请用 edit_online_doc。");
        if (!args.operations) return workspace.edit(args);
        if (!args.base_version || args.title !== undefined || args.parent_id !== undefined)
          throw Error("编辑工作簿请传 id、base_version 和 operations。移动或重命名请单独提交。");
      }
      return editTable(workspace, scope, args);
    },
  });
}

export async function editTable(workspace, scope, {id, base_version, operations}) {
  if (scope && (id !== scope.fileId || operations.some(op => op.table !== scope.table || op.op === "create_table")))
    throw Error("只能修改本轮选中的表格和单元格。");
  const node = workspace.target(id);
  if (!scope && node.type === "表格") {
    if (operations.some(op => op.table !== undefined)) throw Error("工作簿使用 sheet 指定目标工作表。");
    const imports = await loadImports(operations, workspace.readImportFile);
    return workspace.editWorkbook(workspace.target(id),base_version,operations,imports);
  }
  if (storedDocumentType(node.type) !== "文档") throw Error("表格操作用于文档内表格或独立工作簿。HTML 源码请用 edit_online_html。");
  if (operations.some(op=>op.sheet !== undefined || op.op.endsWith("_sheet"))) throw Error("文档内表格使用 table 编号。工作表操作需要独立表格文件的 ID。");
  const html = node.html || "";
  if (contentVersion(html) !== base_version) throw Error("正文版本已变化，请重新读取当前表格位置和 content_version 后重试。");
  return withDocumentOperations(workspace, operations, async resolved => {
    const save = next => workspace.saveDocumentHtml(id, base_version, next);
    let status, results;
    if (scope) {
      results = resolved.map(({table,op,data}) => ({table,op,...data?.report}));
      status = await scope.structure(html, resolved.map(({table,...op}) => op), save, results);
    } else {
      const edited = editDocumentTables(html, resolved);
      results = edited.results;
      status = await save(edited.html);
    }
    return {id, status, content_version:contentVersion(workspace.target(id).html || ""), results};
  });
}
