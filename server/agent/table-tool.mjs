import { arr, int, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { imageIdPattern } from "../attachments/image-source.mjs";
import { defineOnlineTool } from "../workspace/batch-tool.mjs";
import { contentVersion } from "../workspace/online-files.mjs";
import { calc, cell, columnOperations, createTableOperation, structureOperations, table } from "../workspace/table-operation-schema.mjs";
import { editDocumentTables } from "./document-tables.mjs";
import { workbookOperations } from "../workspace/spreadsheet.mjs";

const cellChange = obj({cell, text:opt(str()), align:opt(oneOf(["left","center","right"])), calc:opt(calc)});
const imageId = str({pattern:imageIdPattern.source});
const pixels = opt(int({minimum:1}));
const imageAttrs = {alt:opt(str()), width:pixels, height:pixels};
const imageIndex = int({minimum:1, description:"该格内图片序号，从 1 开始。"});
const operations = [
  ...structureOperations(),
  obj({op:oneOf(["set_cells"]), table, cells:arr(cellChange, {minItems:1,maxItems:2000})}),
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
      id:str({minLength:1}), base_version:str({description:"读取结果的 content_version。"}),
      operations:arr(union(scope ? operations : [...operations,create,...workbookOperations]), {minItems:1,maxItems:100}),
    }),
    addressHint:"传 id、base_version 和 operations；表和段落编号可用 read_online_file({id,view:'tables'}) 获取。",
    async execute({id, base_version, operations}) {
      if (scope && (id !== scope.fileId || operations.some(op => op.table !== scope.table || op.op === "create_table")))
        throw Error("只能修改本轮选中的表格和单元格。");
      const node = workspace.target(id);
      if (!scope && node.type === "表格") return workspace.editWorkbook(node,base_version,operations);
      if (storedDocumentType(node.type) !== "文档") throw Error("表格操作用于文档内表格或独立工作簿。HTML 源码请用 edit_online_file。");
      if (operations.some(op=>op.sheet !== undefined || op.op.endsWith("_sheet"))) throw Error("文档内表格使用 table 编号。工作表操作需要独立表格文件的 ID。");
      const html = node.html || "";
      if (contentVersion(html) !== base_version) throw Error("正文版本已变化，请重新读取当前表格位置和 content_version 后重试。");
      const save = next => workspace.edit({id, base_version, content:next, replace_all:true});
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
    },
  });
}
