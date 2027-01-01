import { parse, parseFragment, serializeOuter } from "parse5";

function* tablesIn(node) {
  if (node.tagName === "table") yield serializeOuter(node);
  else for (const child of node.childNodes || []) yield* tablesIn(child);
}

// A text selection must not bypass the separate cell selection constraints.
export function preserveDocumentTables(before, after) {
  if (!/<table\b/i.test(before)) return;
  const original = tablesIn(parseFragment(before));
  let table = original.next();
  if (table.done) return;
  for (const markup of tablesIn(parseFragment(after))) {
    if (markup === table.value) table = original.next();
    if (table.done) return;
  }
  throw Error("正文选区请原样保留已有表格。需要编辑表格时请选择目标单元格。");
}

export function documentTableAt(html, index) {
  const stack = [parse(html, {sourceCodeLocationInfo:true})];
  let count = 0;
  while (stack.length) {
    const node = stack.pop();
    if (["head","script","style","template","title","link","meta"].includes(node.tagName)) continue;
    if (node.tagName === "table" && node.sourceCodeLocation && count++ === index) return node;
    for (let i = (node.childNodes?.length ?? 0) - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
}
