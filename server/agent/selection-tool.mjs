import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { preserveDocumentTables } from "./document-tables.mjs";
import { documentFormat } from "../workspace/document-format.mjs";
import { defineOnlineTool } from "../workspace/online-tool.mjs";
import { contentVersion } from "../workspace/online-files.mjs";

export function selectionEditTool(workspace, scope) {
  const html = storedDocumentType(workspace.target(scope.fileId).type) === "交互 HTML";
  return defineOnlineTool({
    workspace,
    name:"edit_selection",
    description:html ? "Replace only the selected HTML fragment with content. Preserve surrounding markup." : "Replace the selected fragment in file id with complete content. Preserve markup and tables. To edit table data, ask for a cell selection. Use format:markdown for whole blocks. For new paragraphs or lists after the selected block pass append:true, format:markdown and content.",
    parameters:obj({id:str(), content:str(), ...(!html && scope.canAppend && {append:opt(bool()), format:documentFormat})}),
    addressHint:"Pass the selected file id and content.",
    execute({id, content, append, format}) {
      if (id !== scope.fileId) throw Error("文件 id 与本轮选区不符，请使用本轮选区的 id");
      const {html} = workspace.target(id);
      const save = next => {
        if (workspace.target(id).type === "文档") preserveDocumentTables(html,next);
        return workspace.saveDocumentHtml(id,contentVersion(html),next);
      };
      return append ? scope.append(html, content, format, save) : save(scope.replace(html, content, format));
    },
  });
}
