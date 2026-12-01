import { targetCount, targetChars } from "../../shared/completion-targets.mjs";
import { cellAddress, tableCellLimit, tableTextLimit } from "../../shared/table-cells.mjs";
import { TableMap } from "@tiptap/pm/tables";
import { DOMSerializer, Slice } from "@tiptap/pm/model";

// Editable text stops at embedded objects and container boundaries. Each offset
// points back into the original document, including across paragraph breaks.
export function completionSuffix($from) {
  const positions = [$from.pos];
  let text = "", boundary, parent = $from.parent, offset = $from.parentOffset, start = $from.start();
  const siblings = $from.node(-1);
  let index = $from.index(-1);
  while (parent && parent.isTextblock) {
    parent.forEach((child, at) => {
      if (boundary || at + child.nodeSize <= offset || text.length >= 1000) return;
      const value = child.isText ? child.text : child.type.name === "hardBreak" ? "\n" : null;
      if (value === null) { boundary = child.type.name; return; }
      const left = Math.max(0, offset - at);
      const piece = value.slice(left, left + 1000 - text.length);
      text += piece;
      for (let i = 1; i <= piece.length; i++) positions.push(start + at + left + i);
    });
    const next = siblings.maybeChild(++index);
    if (boundary || text.length >= 1000 || !next) break;
    if (!next.isTextblock || !parent.sameMarkup(next)) { boundary = next.type.name; break; }
    start += parent.nodeSize;
    text += "\n";
    positions.push(start);
    parent = next;
    offset = 0;
  }
  return { text, positions, boundary };
}

export function completionTable($from, targets) {
  for (let depth = $from.depth; depth >= 1; depth--) {
    if (!["cell", "header_cell"].includes($from.node(depth).type.spec.tableRole)) continue;
    const table = $from.node(depth - 2);
    const map = TableMap.get(table);
    const rect = map.findCell($from.before(depth) - $from.start(depth - 2));
    if (targets && $from.parent.content.size === 0) {
      for (let row = rect.top; row < Math.min(map.height, rect.top + targetCount); row++) {
        const pos = map.map[row * map.width + rect.left], cell = table.nodeAt(pos);
        if (cell.attrs.rowspan !== 1 || cell.attrs.colspan !== 1 || cell.childCount !== 1 ||
            cell.firstChild.type.name !== "paragraph" || cell.firstChild.content.size) break;
        targets.push({ key: cellAddress(row + 1, rect.left + 1), text: "", start: $from.start(depth - 2) + pos + 2 });
      }
    }
    const value = (row, col) => {
      const cell = table.nodeAt(map.map[row * map.width + col]);
      return cell?.textBetween(0, cell.content.size, " ").slice(0, 200) || "";
    };
    const columns = Array.from({ length: Math.min(map.width, 32) }, (_, i) => i);
    if (!columns.includes(rect.left)) columns.push(rect.left);
    const cells = Object.create(null);
    let used = 0, count = 0;
    function add(row, col) {
      if (count >= tableCellLimit || used >= tableTextLimit) return;
      const key = cellAddress(row + 1, col + 1);
      if (key in cells) return;
      const pos = map.map[row * map.width + col];
      // Store a spanning cell once. A covered or omitted address cannot be used as zero.
      if ((row && map.map[(row - 1) * map.width + col] === pos) ||
          (col && map.map[row * map.width + col - 1] === pos)) return;
      const cell = table.nodeAt(pos);
      const text = cell.textBetween(0, cell.content.size, " ");
      if (text.length > 200 || used + text.length > tableTextLimit) return;
      cells[key] = text;
      used += text.length;
      count++;
    }
    // Keep the target column, row labels and headers first when the table is large.
    for (const col of columns) { add(0, col); add(rect.top, col); }
    for (let row = 0; row < map.height && count < tableCellLimit && used < tableTextLimit; row++) {
      add(row, 0);
      add(row, rect.left);
    }
    for (let row = 0; row < map.height && count < tableCellLimit && used < tableTextLimit; row++)
      for (let col = 0; col < map.width && count < tableCellLimit && used < tableTextLimit; col++) add(row, col);
    return {
      target: { row: rect.top + 1, column: rect.left + 1, header: value(0, rect.left) },
      height: map.height, width: map.width, cells,
      fields: columns.map(col => [value(0, col), value(rect.top, col)]),
    };
  }
}

// Local positions never leave the editor. Stop at embedded objects and at container boundaries.
export function forwardTargets($from) {
  const targets = [];
  let remaining = targetChars;
  let start = $from.pos;
  let at = $from;
  while (remaining > 0 && targets.length < targetCount) {
    const node = at.parent;
    const offset = at.parentOffset;
    let text = "", boundary = false;
    node.forEach((child, pos) => {
      if (boundary || pos + child.nodeSize <= offset || text.length >= remaining) return;
      const value = child.isText ? child.text : child.type.name === "hardBreak" ? "\n" : null;
      if (value === null) { boundary = true; return; }
      text += value.slice(Math.max(0, offset - pos), Math.max(0, offset - pos) + remaining - text.length);
    });
    const clipped = text.length < node.content.size - offset;
    const lines = text.split("\n");
    if (clipped && (targets.length || lines.length > 1)) lines.pop();
    for (const line of lines) {
      if (targets.length >= targetCount) break;
      targets.push({ key: "L" + (targets.length + 1), text: line, start,
        append: targets.length > 0 });
      start += line.length + 1;
    }
    remaining -= text.length + 1;
    if (boundary || clipped) break;
    const container = at.node(-1);
    const next = container.maybeChild(at.index(-1) + 1);
    if (next?.sameMarkup($from.parent)) start = at.after() + 1;
    else if (!next && ["listItem", "taskItem"].includes(container.type.name)) {
      const item = at.node(-2).maybeChild(at.index(-2) + 1);
      if (item?.type !== container.type || !item.firstChild?.sameMarkup($from.parent)) break;
      start = at.after(at.depth - 1) + 2;
    } else break;
    at = at.doc.resolve(start);
  }
  return targets;
}

export function blockPathAt($from) {
  const names = [];
  for (let depth = 1; depth <= $from.depth; depth++) {
    const node = $from.node(depth);
    names.push(node.type.name === "heading" ? "H" + node.attrs.level : node.type.name);
  }
  return names.join(" / ");
}

// Build the accepted slice and its preview from the same Markdown parse.
export function markdownInsertion(editor, source, $from, preview) {
  const separator = /^[ \t]*\r?\n(?:[ \t]*\r?\n)?/.exec(source);
  const markdown = separator ? source.slice(separator[0].length) : source;
  const blocks = editor.schema.nodeFromJSON(editor.markdown.parse(markdown)).content;
  const beginsWithParagraph = blocks.firstChild?.type.name === "paragraph";
  if (!separator && blocks.childCount === 1 && beginsWithParagraph) {
    const inline = blocks.firstChild.content;
    preview.append(DOMSerializer.fromSchema(editor.schema).serializeFragment(inline));
    if (inline.childCount === 1 && inline.firstChild.isText && !inline.firstChild.marks.length)
      return inline.firstChild.text;
    return new Slice(inline, 0, 0);
  }
  preview.classList.add("completionBlocks");
  preview.append(DOMSerializer.fromSchema(editor.schema).serializeFragment(blocks));
  return new Slice(blocks, !separator && beginsWithParagraph && $from.parentOffset > 0 ? 1 : 0, 0);
}
