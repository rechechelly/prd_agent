import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { documentFormat } from "../workspace/document-format.mjs";
import { defineOnlineTool } from "../workspace/batch-tool.mjs";
import { contentVersion } from "../workspace/online-files.mjs";

export function selectionEditTool(workspace, scope) {
  const html = storedDocumentType(workspace.target(scope.fileId).type) === "交互 HTML";
  return defineOnlineTool({
    workspace,
    name:html ? "edit_online_html" : "edit_online_doc",
    description:html ? "Replace only the selected HTML fragment with content. Preserve surrounding markup." : "Replace the selected fragment in file id with complete content. Preserve markup and tables. To edit table data, ask for a cell selection. Use format:markdown for whole blocks. For new paragraphs or lists after the selected block pass append:true, format:markdown and content.",
    parameters:obj({id:str(), content:str(), ...(!html && scope.canAppend && {append:opt(bool()), format:documentFormat})}),
    strict:true,
    addressHint:"Pass the selected file id and content.",
    execute({id, content, append, format}) {
      if (id !== scope.fileId) throw Error("文件 id 与本轮选区不符，请使用本轮选区的 id");
      const {html} = workspace.target(id);
      const save = next => workspace.edit({id, content:next, replace_all:true, base_version:contentVersion(html)});
      return append ? scope.append(html, content, format, save) : save(scope.replace(html, content, format));
    },
  });
}
