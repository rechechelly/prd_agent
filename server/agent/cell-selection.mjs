import { parseFragment, serializeOuter } from "parse5";
import { calculateCell } from "../models/table-calculation.mjs";
import { fault } from "../storage.mjs";

function collect(node, tag, result, skipTables = false) {
  for (const child of node.childNodes || []) {
    if (skipTables && child.tagName === "table") continue;
    if (child.tagName === tag) result.push(child);
    collect(child, tag, result, skipTables);
  }
}
function cellText(node) {
  if (node.nodeName === "#text") return node.value;
  if (node.tagName === "br") return "\n";
  return (node.childNodes || []).map(cellText).join(node.tagName === "td" || node.tagName === "th" ? "\n" : "");
}

export function cellSelectionScope(ref, source) {
  if (!Number.isInteger(ref.tableIndex) || ref.tableIndex < 0 || !Array.isArray(ref.cells) ||
      !ref.cells.length || ref.cells.length > 2000) fault("请选择 1 至 2000 个单元格");
  const mismatch = () => fault("表格选区或正文已变化，请重新选择", 409);
  function locate(html, checkSample = false) {
    const tables = [], rows = [];
    collect(parseFragment(html, { sourceCodeLocationInfo: true }), "table", tables);
    if (!tables[ref.tableIndex]) mismatch();
    collect(tables[ref.tableIndex], "tr", rows, true);
    const seen = new Set();
    const entries = ref.cells.map(({row, column, address, header, sample}) => {
      if (!Number.isInteger(row) || !Number.isInteger(column) || row < 0 || column < 0) mismatch();
      const node = rows[row]?.childNodes.filter(n => ["td","th"].includes(n.tagName))[column];
      const loc = node?.sourceCodeLocation;
      if (!loc ||
          !/^[A-Z]{1,4}[1-9]\d*$/.test(address) || seen.has(address)) mismatch();
      if (checkSample && cellText(node).replace(/\s/g, "").slice(0, 160) !== sample) mismatch();
      seen.add(address);
      return { node, start: loc.startOffset, end: loc.endOffset, address, header };
    }).sort((a,b) => a.start - b.start);
    let last = 0;
    const gaps = entries.map(({start,end}) => {
      if (start < last) mismatch();
      const gap = html.slice(last,start);
      last = end;
      return gap;
    });
    gaps.push(html.slice(last));
    return { entries, gaps };
  }
  const base = locate(source, true);
  function current(html) {
    const result = locate(html);
    if (result.gaps.some((s,i) => s !== base.gaps[i])) mismatch();
    return result;
  }
  const serialize = entries => JSON.stringify(entries.map(({node,address,header}) => ({
    cell: address, header, text: cellText(node),
    align: node.attrs.find(a => a.name === "style")?.value.match(/(?:^|;)\s*text-align\s*:\s*(left|center|right)/i)?.[1] ||
      node.attrs.find(a => a.name === "align")?.value || "left",
  })));
  return {
    fileId: ref.id, fragment: serialize(base.entries), cells: true,
    read: html => serialize(current(html).entries),
    replace(html, content) {
      const { entries, gaps } = current(html);
      let changes;
      try { changes = JSON.parse(content); } catch { fault("content 须为单元格修改数组的 JSON 字符串"); }
      if (!Array.isArray(changes) || !changes.length) fault("请提供要修改的单元格");
      const cells = new Map(entries.map(e => [e.address,e]));
      const grid = { cells: Object.fromEntries(entries.map(e => [e.address, cellText(e.node)])) };
      const replacements = new Map();
      for (const change of changes) {
        const entry = cells.get(change?.cell);
        if (!entry || replacements.has(entry.address)) fault("目标单元格未选中或重复");
        const {node} = entry;
        if (change.calc !== undefined && change.text !== undefined) fault("text 与 calc 请只传一项");
        const text = change.calc === undefined ? change.text : calculateCell(change.calc, grid, entry.address, true);
        if (typeof text !== "string" && change.align === undefined) fault("请提供 text、calc 或 align");
        if (change.text !== undefined && typeof change.text !== "string") fault("text 须为字符串");
        if (typeof text === "string" && text !== cellText(node)) {
          if (/<(?:table|img)\b/i.test(html.slice(entry.start,entry.end))) fault("请保留单元格内的图片和嵌套表格");
          const escaped = text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll("\n","<br>");
          node.childNodes = parseFragment("<p>" + escaped + "</p>").childNodes;
        }
        if (change.align !== undefined) {
          if (!["left","center","right"].includes(change.align)) fault("align 须为 left、center 或 right");
          let style = node.attrs.find(a => a.name === "style");
          if (!style) node.attrs.push(style = {name:"style",value:""});
          style.value = style.value.split(";").filter(rule => rule.trim() && !/^\s*text-align\s*:/i.test(rule))
            .concat("text-align:" + change.align).join(";");
        }
        replacements.set(entry.address,serializeOuter(node));
      }
      return entries.map((e,i) => gaps[i] + (replacements.get(e.address) ?? html.slice(e.start,e.end))).join("") + gaps.at(-1);
    },
  };
}
