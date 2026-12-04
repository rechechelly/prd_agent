import { marked } from "marked";
import { parseFragment, serialize, serializeOuter } from "parse5";
import { opt, oneOf } from "@earendil-works/pi-schema";

export const documentFormat = opt(oneOf(["markdown"], { description: "富文本文档可传 markdown，按段落、标题和列表写入；省略时按 HTML 原文处理。" }));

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
  throw Error("修改已有文档表格时，先用 read_online_file 的 tables 视图确认位置和版本。单格用 edit_online_cell，连续区域用 fill_online_range，结构或批量修改用 edit_online_table。正文编辑请原样保留已有表格。");
}
