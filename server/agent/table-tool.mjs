import { withDocumentOperations } from "../workspace/document-import.mjs";
import { arr, bool, compile, int, nullable, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { documentCellInstructions } from "../../shared/agent-catalog.mjs";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { imageUrlPattern } from "../attachments/image-store.mjs";
import { defineOnlineTool } from "../workspace/online-tool.mjs";
import { contentVersion } from "../workspace/online-files.mjs";
import { cell, formatDatesOperation, importOperation, structureOperations, table } from "../workspace/table-operation-schema.mjs";

const value = nullable(union([str(),num(),bool()]));
const fillAxis = opt(oneOf(["row", "column"]));
const workbookFillSeries = union([
  obj({start:num(), step:num(), axis:fillAxis}),
  obj({values:arr(value, {minItems:1, maxItems:2000}), axis:fillAxis}),
]);
const formula = str({pattern:"^=",minLength:2,maxLength:8192});
const align = oneOf(["left","center","right"]);
const cellChange = union([
  ...[{value},{formula}].map(fields => obj({cell, ...fields, align:opt(align)})),
  obj({cell,align}),
]);
const imageUrl = str({pattern:imageUrlPattern.source});
const path = str({minLength:1});
const imageSources = [{image_url:imageUrl},{path}];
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
  obj({op:oneOf(["edit_image"]), table, cell, image_index:imageIndex, image_url:opt(imageUrl), ...imageAttrs}),
  obj({op:oneOf(["delete_image"]), table, cell, image_index:imageIndex}),
];
// Advertise supported operation names once. The discriminated union remains
// authoritative for all fields (including nested ranges, cells and images).
function compactOperations(operations) {
  const names = [...new Set(operations.flatMap(schema => schema.properties.op.enum))];
  return arr(obj({op:oneOf(names)}, {open:true}), {minItems:1,maxItems:100});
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
    (item.op !== "insert_image" || !!properties.path === (item.path !== undefined)));
  if (matches.length !== 1) return;
  const validator = compile(matches[0]);
  if (!validator.check(item)) return validator.errors(item).map(error => ({ ...error, path: "/operations/" + index + error.path }));
}

function normalize(args) {
  if (!Array.isArray(args?.operations)) return args;
  return {...args, operations:args.operations.map(item => {
    if (item?.op !== "set_cells" || item.cell === undefined || Object.hasOwn(item, "cells")) return item;
    const {op,table,...entry} = item;
    return {op,table,cells:[entry]};
  })};
}

// A bound selection is the only mode that exposes a structured cell editor.
// Its snapshot contains just the cells the user authorized for this turn.
export function selectionTableTool(workspace, scope) {
  const operations = [...documentOperations, importOperation({table})];
  const target = {id:str({minLength:1}),base_version:str({minLength:1})};
  return defineOnlineTool({
    workspace, name:"edit_selection",
    description:"Edit selected document cells only. Pass id, content_version as base_version, and operations. " +
      documentCellInstructions +
      " import_file takes CSV/Excel path, table and top-left cell. The entire destination must fit the selection.",
    parameters:obj({...target,operations:compactOperations(operations)}),
    validation:obj({...target,operations:arr(union(operations),{minItems:1,maxItems:100})}),
    normalize, refineErrors:(args,errors)=>operationErrors(operations,args,errors),
    addressHint:"Pass id, base_version and operations with the selected table.",
    execute({id,base_version,operations}) {
      if (id !== scope.fileId || operations.some(op => op.table !== scope.table))
        throw Error("只能修改本轮选中的表格和单元格。");
      const node = workspace.target(id);
      if (storedDocumentType(node.type) !== "文档") throw Error("请选择文档内的表格。");
      const html = node.html || "";
      if (contentVersion(html) !== base_version) throw Error("正文版本已变化，请使用最新的 content_version 重试。");
      return withDocumentOperations(workspace, operations, async resolved => {
        const save = next => workspace.saveDocumentHtml(id, base_version, next);
        const results = resolved.map(({table,op,data}) => ({table,op,...data?.report}));
        const status = await scope.structure(html, resolved.map(({table,...op}) => op), save, results);
        return {id, status, content_version:contentVersion(workspace.target(id).html || ""), results};
      });
    },
  });
}
