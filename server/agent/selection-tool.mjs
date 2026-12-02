import { documentFormat } from "../workspace/document-format.mjs";
import { bool, arr, int, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { defineOnlineTool } from "../workspace/batch-tool.mjs";
import { contentVersion } from "../workspace/online-files.mjs";
import { imageIdPattern } from "../attachments/image-source.mjs";

const cell = str({pattern:"^[A-Z]{1,4}[1-9][0-9]*$", description:"当前操作执行前的单元格坐标，例如 C1。"});
const count = opt(int({minimum:1, description:"连续行或列数，默认 1。"}));
const calc = obj({
  op:oneOf(["sum", "difference", "product", "quotient", "average", "value"]),
  refs:arr(union([str(), num()]), {minItems:1, maxItems:128}), unit:opt(str()),
});
const cellChange = obj({cell, text:opt(str()), align:opt(oneOf(["left","center","right"])), calc:opt(calc)});
const imageId = str({pattern:imageIdPattern.source, description:"使用附件或在线文档提供的 image_id。"});
const imageIndex = int({minimum:1, description:"本格 images 中的序号，从 1 开始。"});
const pixels = opt(int({minimum:1, description:"像素。"}));
const imageAttrs = {alt:opt(str()), width:pixels, height:pixels};
const tableOps = arr(union([
  obj({op:oneOf(["insert_rows","insert_columns"]), cell, side:oneOf(["before","after"]), count}),
  obj({op:oneOf(["delete_rows","delete_columns"]), cell, count}),
  obj({op:oneOf(["split_cell"]), cell}),
  obj({op:oneOf(["delete_table"], {description:"全选整表后单独执行，删除这张表。"})}),
  obj({op:oneOf(["set_cells"]), cells:arr(cellChange, {minItems:1, maxItems:2000})}),
  obj({op:oneOf(["insert_image"]), cell, image_id:imageId, ...imageAttrs}),
  obj({op:oneOf(["edit_image"]), cell, image_index:imageIndex, image_id:opt(imageId), ...imageAttrs}),
  obj({op:oneOf(["delete_image"]), cell, image_index:imageIndex}),
]), {minItems:1, description:"按顺序执行，后续坐标以执行前一步后的表格为准，整批提交。"});

export function selectionEditTool(workspace, scope) {
  return defineOnlineTool({
    name:"edit_online_file",
    description:scope.cells
      ? "按文件 id 修改本轮选中的表格。table_ops 可插入、删除行列，拆开合并格，全选后删除整表，或用 set_cells 修改文字、对齐、计算。拆列时先 insert_columns 再填写两列。插图用 insert_image 将图片追加到格内，替换图片或修改说明、尺寸用 edit_image，移除图片用 delete_image。"
      : "按文件 id 替换本轮划词选区。content 是完整的新选区片段。保留文档片段中的原有标签。完整文档块可用 format:markdown 替换；新开独立段落或列表用 append:true、format:markdown 和 content，接在选区所属块之后。HTML 源码选区按原样替换。",
    parameters:scope.cells ? obj({id:str(), content:opt(str()), table_ops:opt(tableOps)}) : obj({id:str(), content:str(), ...(scope.canAppend && {append:opt(bool()), format:documentFormat})}),
    addressHint:scope.cells ? "请传本轮选区所属文件 id，以及 table_ops 或 content 其中一项。" : "请传本轮选区的文件 id 和 content。",
    execute({id, content, table_ops, append, format}) {
      if (id !== scope.fileId) throw Error("文件 id 与本轮选区不符，请使用本轮选区的 id");
      if ((content === undefined) === (table_ops === undefined)) throw Error("请提供 table_ops 或 content 其中一项");
      const {html} = workspace.target(id);
      const save = next => workspace.edit({id, content:next, replace_all:true, base_version:contentVersion(html)});
      if (append) return scope.append(html, content, format, save);
      return table_ops === undefined ? save(scope.replace(html, content, format)) : scope.structure(html, table_ops, save);
    },
  });
}
