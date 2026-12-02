import { marked } from "marked";
import { parseFragment, serialize } from "parse5";
import { opt, oneOf } from "@earendil-works/pi-schema";

export const documentFormat = opt(oneOf(["markdown"], { description: "富文本文档可传 markdown，按段落、标题和列表写入；省略时按 HTML 原文处理。" }));

export function documentContent(content, format, isDocument) {
  if (format === undefined) return content;
  if (format !== "markdown" || !isDocument || typeof content !== "string")
    throw Error("format:markdown 仅用于富文本文档的正文。");
  return serialize(parseFragment(marked.parse(content).trimEnd()));
}
