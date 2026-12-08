import { Marked, Renderer } from "marked";
import { parseFragment, serialize, serializeOuter } from "parse5";
import { opt, oneOf } from "@earendil-works/pi-schema";

export const documentFormat = opt(oneOf(["markdown"], { description: "仅文档的 Markdown 正文传 markdown；写 HTML 源码或其他文件类型时省略 format。" }));

class DocumentRenderer extends Renderer {
  list(token) {
    if (!token.items.some(item => item.task)) return super.list(token);
    // The editor represents checklists and ordinary lists as different block types.
    const groups = [];
    for (const item of token.items) {
      if (!groups.length || groups.at(-1)[0].task !== item.task) groups.push([]);
      groups.at(-1).push(item);
    }
    let offset = 0;
    return groups.map(items => {
      const start = Number(token.start) + offset;
      offset += items.length;
      if (!items[0].task) return super.list({ ...token, items, start });
      const rows = items.map(item => {
        const checkbox = this.checkbox({ checked:item.checked });
        const body = this.parser.parse(item.tokens.filter(t => t.type !== "checkbox"));
        return `<li data-type="taskItem" data-checked="${!!item.checked}"><label>${checkbox}</label><div>${body}</div></li>`;
      });
      return '<ul data-type="taskList">' + rows.join("") + '</ul>\n';
    }).join("");
  }
}
const markdown = new Marked().setOptions({ renderer: new DocumentRenderer() });

export function documentContent(content, format, isDocument) {
  if (format === undefined) return content;
  if (format !== "markdown" || !isDocument || typeof content !== "string")
    throw Error("format:markdown 仅用于富文本文档的正文。");
  return serialize(parseFragment(markdown.parse(content).trimEnd()));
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
