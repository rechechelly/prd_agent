import { arr, bool, int, nullable, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { checkReferencedCells } from "./workbook-references.mjs";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { imageIdPattern } from "../attachments/image-source.mjs";
import { defineOnlineTool } from "../workspace/batch-tool.mjs";
import { contentVersion } from "../workspace/online-files.mjs";
import { calc, cell, columnOperations, createTableOperation, structureOperations, table } from "../workspace/table-operation-schema.mjs";
import { editDocumentTables } from "./document-tables.mjs";
import { workbookFillSeries, workbookOperations } from "../workspace/spreadsheet.mjs";

const content = {value:opt(nullable(union([str(),num(),bool()]))), formula:opt(str({pattern:"^=",maxLength:8192}))};
const cellChange = obj({cell, ...content, text:opt(str()), align:opt(oneOf(["left","center","right"])), calc:opt(calc)});
const imageId = str({pattern:imageIdPattern.source});
const pixels = opt(int({minimum:1}));
const imageAttrs = {alt:opt(str()), width:pixels, height:pixels};
const imageIndex = int({minimum:1, description:"该格内图片序号，从 1 开始。"});
const operations = [
  ...structureOperations(),
  obj({op:oneOf(["set_cells"]), table, cells:arr(cellChange, {minItems:1,maxItems:2000})}),
  obj({op:oneOf(["fill_range"]), table, range:str(), ...content, series:opt(workbookFillSeries), only_empty:opt(bool())}),
  ...columnOperations,
  obj({op:oneOf(["insert_image"]), table, cell, image_id:imageId, ...imageAttrs}),
  obj({op:oneOf(["edit_image"]), table, cell, image_index:imageIndex, image_id:opt(imageId), ...imageAttrs}),
  obj({op:oneOf(["delete_image"]), table, cell, image_index:imageIndex}),
];
const create = createTableOperation({
  anchor:opt(str({pattern:"^[BT][1-9]\\d*$",description:"现有正文块 B 编号或现有表 T 编号。与 side 配合确定新表位置；省略两者时追加到文末。"})),
  side:opt(oneOf(["before","after"])),
});

const versionedTarget = {
  id: str({minLength:1}),
  base_version: str({description:"读取结果的 content_version。"}),
};
const cellTarget = {
  ...versionedTarget,
  sheet: opt(str({minLength:1, description:"独立工作簿的工作表 ID 或名称。"})),
  table: opt(table),
};

export function onlineTableTool(workspace, scope, sheetReferences) {
  return defineOnlineTool({
    name:"edit_online_table",
    description:toolDescriptions.edit_online_table + (scope ? "本轮只操作引用的表格选区。" : ""),
    parameters:obj({
      ...versionedTarget,
      operations:arr(union(scope ? operations : [...operations,create,...workbookOperations]), {minItems:1,maxItems:100}),
    }),
    addressHint:"传 id、base_version 和 operations；表和段落编号可用 read_online_file({id,view:'tables'}) 获取。",
    execute: args => editTable(workspace, scope, sheetReferences, args),
  });
}

export function onlineCellTools(workspace, scope, sheetReferences) {
  function run({ id, base_version, table, sheet }, operation) {
    if (Boolean(table) === Boolean(sheet)) throw Error("请用 table 指定文档表格，或用 sheet 指定工作表，两者选一。");
    return editTable(workspace, scope, sheetReferences, {id, base_version, operations:[
      { ...operation, ...(table ? { table } : { sheet }) },
    ]});
  }

  return [
    defineOnlineTool({
      name:"edit_online_cell", description:toolDescriptions.edit_online_cell,
      parameters:obj({...cellTarget, cell:opt(cell), ...content, cells:opt(arr(obj({cell, ...content}), {minItems:1,maxItems:2000}))}),
      execute({ id, base_version, table, sheet, cells, ...single }) {
        if (cells && Object.keys(single).length) throw Error("批量写入请将每格的 cell 和 value 或 formula 都放入 cells。");
        const updates = (cells ?? [single]).map(({cell, ...fields}) => {
          if (!cell || Object.hasOwn(fields,"value") === Object.hasOwn(fields,"formula"))
            throw Error("每格需要 cell，以及 value 或 formula 的其中一项。");
          return { ...(table ? {cell} : {address:cell}), ...fields };
        });
        return run({ id, base_version, table, sheet }, {op:"set_cells", cells:updates});
      },
    }),
    defineOnlineTool({
      name:"fill_online_range", description:toolDescriptions.fill_online_range,
      parameters:obj({...cellTarget, range:str({minLength:1}), ...content, series:opt(workbookFillSeries), only_empty:opt(bool())}),
      execute({ id, base_version, table, sheet, ...fields }) {
        if (["value", "formula", "series"].filter(key => Object.hasOwn(fields,key)).length !== 1)
          throw Error("请提供一种区域填充内容：value、formula 或 series。");
        return run({ id, base_version, table, sheet }, {op:"fill_range", ...fields});
      },
    }),
  ];
}

async function editTable(workspace, scope, sheetReferences, {id, base_version, operations}) {
  if (scope && (id !== scope.fileId || operations.some(op => op.table !== scope.table || op.op === "create_table")))
    throw Error("只能修改本轮选中的表格和单元格。");
  const node = workspace.target(id);
  if (!scope && node.type === "表格") {
    checkReferencedCells(node, sheetReferences, operations);
    return workspace.editWorkbook(node,base_version,operations);
  }
  if (storedDocumentType(node.type) !== "文档") throw Error("表格操作用于文档内表格或独立工作簿。HTML 源码请用 edit_online_file。");
  if (operations.some(op=>op.sheet !== undefined || op.op.endsWith("_sheet"))) throw Error("文档内表格使用 table 编号。工作表操作需要独立表格文件的 ID。");
  const html = node.html || "";
  if (contentVersion(html) !== base_version) throw Error("正文版本已变化，请重新读取当前表格位置和 content_version 后重试。");
  const save = next => workspace.saveDocumentHtml(id, base_version, next);
  let status, results;
  if (scope) {
    results = operations.map(({table,op}) => ({table,op}));
    status = await scope.structure(html, operations.map(({table,...op}) => op), save, results);
  } else {
    const edited = editDocumentTables(html,operations);
    results = edited.results;
    status = await save(edited.html);
  }
  return {id, status, content_version:contentVersion(workspace.target(id).html || ""), results};
}
