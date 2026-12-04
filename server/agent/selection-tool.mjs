import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import { documentFormat } from "../workspace/document-format.mjs";
import { defineOnlineTool } from "../workspace/batch-tool.mjs";
import { contentVersion } from "../workspace/online-files.mjs";

export function selectionEditTool(workspace, scope) {
  return defineOnlineTool({
    name:"edit_online_file",
    description:"按文件 id 替换本轮划词选区。content 是完整的新选区片段，保留原有标签和文档表格。需要改表内数据时请用户选中单元格后提问。完整文档块可用 format:markdown 替换；新开独立段落或列表用 append:true、format:markdown 和 content，接在选区所属块之后。",
    parameters:obj({id:str(), content:str(), ...(scope.canAppend && {append:opt(bool()), format:documentFormat})}),
    addressHint:"请传本轮选区所属文件 id 和 content。",
    execute({id, content, append, format}) {
      if (id !== scope.fileId) throw Error("文件 id 与本轮选区不符，请使用本轮选区的 id");
      const {html} = workspace.target(id);
      const save = next => workspace.edit({id, content:next, replace_all:true, base_version:contentVersion(html)});
      return append ? scope.append(html, content, format, save) : save(scope.replace(html, content, format));
    },
  });
}
