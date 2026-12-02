import { documentFormat } from "../workspace/document-format.mjs";
import { bool, arr, int, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { defineOnlineTool } from "../workspace/batch-tool.mjs";
import { contentVersion } from "../workspace/online-files.mjs";

const cell = str({pattern:"^[A-Z]{1,4}[1-9][0-9]*$", description:"当前操作执行前的单元格坐标，例如 C1。"});
const count = opt(int({minimum:1, description:"连续行或列数，默认 1。"}));
const calc = obj({
  op:oneOf(["sum", "difference", "product", "quotient", "average", "value"]),
  refs:arr(union([str(), num()]), {minItems:1, maxItems:128}), unit:opt(str()),
});
const cellChange = obj({cell, text:opt(str()), align:opt(oneOf(["left","center","right"])), calc:opt(calc)});
const tableOps = arr(union([
  obj({op:oneOf(["insert_rows","insert_columns"]), cell, side:oneOf(["before","after"]), count}),
  obj({op:oneOf(["delete_rows","delete_columns"]), cell, count}),
  obj({op:oneOf(["split_cell"]), cell}),
  obj({op:oneOf(["set_cells"]), cells:arr(cellChange, {minItems:1, maxItems:2000})}),
]), {minItems:1, description:"按顺序执行，后续坐标以执行前一步后的表格为准，整批提交。"});

export function selectionEditTool(workspace, scope) {
  return defineOnlineTool({
    name:"edit_online_file",
    description:scope.cells
      ? "按文件 id 修改本轮选中的表格。table_ops 可插入或删除整行、整列，拆开已合并的单元格，并用 set_cells 填写选中或新建的格子。将一列内容拆为两列时，在原列旁 insert_columns，然后 set_cells 写入两列。仅改值、对齐或计算也可以用 content 传单元格修改数组的 JSON 字符串。"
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
