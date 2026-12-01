import { arr, nullable, obj, oneOf, opt, str, int, bool } from "@earendil-works/pi-schema";
import { onlineFileTypes } from "../../shared/workspace-files.mjs";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { defineOnlineTool, onlineBatchTool } from "./batch-tool.mjs";

const id = str({ pattern: "\\S", description: "在线文件 ID，单项必填" });
const parentId = nullable(str({ pattern: "\\S" }), { description: "父节点 ID；根目录传 null" });

// Recover exactly what the model sent to write, even if the task filesystem
// rejected its destination. Never open the supplied path or cross a user turn.
function htmlDraft(messages, title) {
  const completed = new Set();
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === "toolResult" && message.toolName === "write")
      completed.add(message.toolCallId);
    if (message.role !== "assistant" || message.stopReason !== "toolUse") continue;
    for (const block of message.content.toReversed()) {
      if (block.type === "toolCall" && block.name === "write" && completed.has(block.id) &&
          typeof block.arguments?.path === "string" && block.arguments.path.split("/").pop() === title &&
          typeof block.arguments.content === "string" && block.arguments.content.trim())
        return block.arguments.content;
    }
  }
  throw Error("本轮没有找到同名的完整 write 调用。请核对原调用的文件名，或直接用 content 提交原型。");
}

export function onlineFileTools(workspace, currentMessages) {
  return [
    onlineBatchTool(workspace, {
      name: "write_online_file",
      description: toolDescriptions.write_online_file,
      addressHint: "请传 parent_id、title 和 type。根目录传 parent_id:null，title 只填单个名称。",
      parameters: obj({
        parent_id: parentId,
        title: str({ minLength: 1 }),
        type: oneOf(Object.keys(onlineFileTypes)),
        reuse_html_draft: opt(bool({ description: "仅创建 HTML。复用本轮最近一次同文件名本地 write 调用的原始正文（包括写入失败），与 content 互斥。" })),
        content: opt(
          str({
            description:
              "文档富文本 HTML、单文件 HTML 源码或画布 JSON（含 elements 数组）；省略创建空文件。",
          }),
        ),
      }),
      async execute(target, { reuse_html_draft, ...args }) {
        if (reuse_html_draft) {
          if (args.type !== "html" || args.content !== undefined)
            throw Error("复用 HTML 草稿需传 type:html 和原文件名 title，并省略 content。");
          args.content = htmlDraft(await currentMessages(), args.title);
        }
        return target.create(args);
      },
    }),
    onlineBatchTool(workspace, {
      name: "read_online_file",
      readOnly: true,
      description: toolDescriptions.read_online_file,
      parameters: obj({ id, version: opt(int()), file: opt(oneOf(["prd", "html"])), offset: opt(int()), limit: opt(int()) }),
      maxResultBytes: 256 * 1024,
      execute: (target, args, count) => target.read(args, Math.floor(40000 / count)),
    }),
    defineOnlineTool({
      name: "edit_online_file",
      description: toolDescriptions.edit_online_file,
      addressHint: "单处替换用 {id,old_text,content}，多处用 {id,list:[{old_text,new_text}]}。移动传 id 和 parent_id，根目录用 null。",
      parameters: obj({
        id,
        title: opt(str()),
        parent_id: opt(parentId),
        content: opt(str({ description: "单处替换或追加的内容。整篇替换另传 replace_all:true 和 base_version。" })),
        replace_all: opt(bool({ description: "整篇替换时显式设为 true。" })),
        base_version: opt(str({ description: "整篇替换目标在当前文件快照或读取结果中的 content_version。" })),
        append: opt(bool({ description: "向文档末尾追加，保留已有正文。" })),
        old_text: opt(str()),
        list: opt(arr(obj({ old_text: str({ description: "原文中唯一匹配的非空片段。" }), new_text: str() }), { minItems: 1 })),
      }),
      execute: workspace.edit,
    }),
    defineOnlineTool({
      name: "list_online_files",
      replay: "safe",
      description: toolDescriptions.list_online_files,
      addressHint: "请传 parent_id；列根目录用 {parent_id:null}，列某个节点的后代时传该节点 ID。",
      parameters: obj({ parent_id: parentId, offset: opt(int()), limit: opt(int()) }),
      execute: workspace.list,
    }),
  ];
}
