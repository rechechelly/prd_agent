import { marked } from "marked";
import { parseFragment, serialize, serializeOuter } from "parse5";
import { opt, oneOf } from "@earendil-works/pi-schema";

export const documentFormat = opt(oneOf(["markdown"], { description: "仅文档的 Markdown 正文传 markdown；写 HTML 源码或其他文件类型时省略 format。" }));

export function documentContent(content, format, isDocument) {
  if (format === undefined) return content;
  if (format !== "markdown" || !isDocument || typeof content !== "string")
    throw Error("format:markdown 仅用于富文本文档的正文。");
  return serialize(parseFragment(marked.parse(content).trimEnd()));
}

function* tablesIn(node) {
  if (node.tagName === "table") yield serializeOuter(node);
  else for (const child of node.childNodes || []) yield* tablesIn(child);
}

export function preserveDocumentTables(before, after) {
  if (!/<table\b/i.test(before)) return;
  const original = tablesIn(parseFragment(before));
  let table = original.next();
  if (table.done) return;
  for (const markup of tablesIn(parseFragment(after))) {
    if (markup === table.value) table = original.next();
    if (table.done) return;
  }
  throw Error("修改已有文档表格时，先用 read_online_file 的 tables 视图确认位置和版本。用 edit_online_table 提交结构变更、set_cells 或 fill_range。正文编辑请原样保留已有表格。");
}
