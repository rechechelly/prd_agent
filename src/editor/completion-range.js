import { targetCount, targetChars } from "../../shared/completion-targets.mjs";
import { cellAddress, completionTableLimit, tableCellLimit, tableTextLimit } from "../../shared/table-cells.mjs";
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

// Model addresses stay independent of ProseMirror's local node positions.
function tableContext(table, map, focus, groupSize, visitCell) {
  const focusRow = focus?.top ?? 0, focusCol = focus?.left ?? 0;
  const value = (row, col) => {
    const cell = table.nodeAt(map.map[row * map.width + col]);
    return cell?.textBetween(0, cell.content.size, " ").slice(0, 200) || "";
  };
  const columns = Array.from({ length: Math.min(map.width, 32) }, (_, i) => i);
  if (!columns.includes(focusCol)) columns.push(focusCol);
  const cells = Object.create(null);
  const maxCells = Math.floor(tableCellLimit / groupSize), maxChars = Math.floor(tableTextLimit / groupSize);
  let used = 0, count = 0;
  function add(row, col) {
    if (count >= maxCells || used >= maxChars) return;
    const key = cellAddress(row + 1, col + 1);
    if (key in cells) return;
    const pos = map.map[row * map.width + col];
    // Store a spanning cell once. A covered or omitted address cannot be used as zero.
    if ((row && map.map[(row - 1) * map.width + col] === pos) ||
        (col && map.map[row * map.width + col - 1] === pos)) return;
    const cell = table.nodeAt(pos);
    const text = cell.textBetween(0, cell.content.size, " ");
    if (text.length > 200 || used + text.length > maxChars) return;
    visitCell({key, text, pos, cell, row, col});
    cells[key] = text;
    used += text.length;
    count++;
  }
  // Keep the target column, row labels and headers first when the table is large.
  for (const col of columns) { add(0, col); add(focusRow, col); }
  for (let row = 0; row < map.height && count < maxCells && used < maxChars; row++) {
    add(row, 0);
    add(row, focusCol);
  }
  for (let row = 0; row < map.height && count < maxCells && used < maxChars; row++)
    for (let col = 0; col < map.width && count < maxCells && used < maxChars; col++) add(row, col);
  return {
    height: map.height, width: map.width, cells,
    ...(focus && { target: {row: focusRow + 1, column: focusCol + 1, header: value(0, focusCol)},
      fields: columns.map(col => [value(0,col), value(focusRow,col)]) }),
  };
}

// Only inspect neighboring sibling blocks, without crossing a container boundary.
function nextTable(doc, pos, end) {
  const from = pos;
  for (let i = 0; i <= 5 && pos < end && pos-from <= 1000; i++) {
    const node = doc.nodeAt(pos);
    if (node.type.spec.tableRole === "table") return pos;
    if (!["paragraph", "heading", "image"].includes(node.type.name)) break;
    pos += node.nodeSize;
  }
}

export function documentCompletionRange($from) {
  let start, focus;
  const doc = $from.doc;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.spec.tableRole !== "cell" && $from.node(d).type.spec.tableRole !== "header_cell") continue;
    start = $from.before(d - 2);
    focus = TableMap.get($from.node(d - 2)).findCell($from.before(d) - start - 1);
    break;
  }
  const lines = focus ? [] : forwardTargets($from);
  if (!focus) {
    const last = doc.resolve(lines.at(-1).start);
    start = nextTable(doc, last.after(), last.end(last.depth - 1));
    if (start === undefined || last.parentOffset + lines.at(-1).text.length !== last.parent.content.size)
      return {targets:lines};
  }
  const spans = [];
  const end = doc.resolve(start).end();
  let position = start;
  while (position !== undefined && spans.length < completionTableLimit) {
    const node = doc.nodeAt(position);
    const after = position + node.nodeSize;
    spans.push({start:position, after, node});
    position = nextTable(doc, after, end);
  }
  const multi = spans.length > 1;
  const available = [];
  const tables = spans.map((span, index) => {
    const id = "T" + (index + 1);
    const active = index === 0 ? focus : undefined;
    const candidates = [];
    const grid = tableContext(span.node, TableMap.get(span.node), active, spans.length, ({key, text, pos, cell, row, col}) => {
      const contentStart = span.start + pos + 3;
      const atCursor = active && row === active.top && col === active.left;
      if (cell.attrs.rowspan !== 1 || cell.attrs.colspan !== 1 || cell.childCount !== 1 ||
          cell.firstChild.type.name !== "paragraph" || cell.firstChild.content.size !== cell.firstChild.textContent.length ||
          (active && !atCursor && contentStart < $from.pos) || (!atCursor && row === 0)) return;
      const offset = atCursor ? $from.parentOffset : 0;
      candidates.push({key:multi ? id + "." + key : key, text:text.slice(offset), start:contentStart + offset, append:!atCursor,
        priority:atCursor ? 0 : !text ? (active && col === active.left ? 1 : 2) : 3});
    });
    candidates.sort((a,b) => a.priority-b.priority || a.start-b.start);
    candidates.forEach((t, rank) => available.push({...t, rank}));
    const previous = index ? spans[index-1].after : Math.max(0,start-1500);
    const leadIn = multi || active ? doc.textBetween(previous, span.start, "\n", " ").trim().slice(-1500) : "";
    return {...grid, id, leadIn};
  });
  const after = spans.at(-1).after, next = doc.nodeAt(after);
  const tail = next?.type.name === "paragraph" ? forwardTargets(doc.resolve(after + 1))[0] : null;
  const trailing = tail && tail.text.length === next.content.size ? {...tail, key:"pAfter", append:true} :
    {key:"pAfter", text:"", start:after};
  // Reserve room for results from each table and for the final prose suggestion.
  const leading = lines.slice(0, targetCount - spans.length - 1).map((line,i) => ({...line,key:"p" + (i+1)}));
  available.sort((a,b) => Number(a.priority === 3) - Number(b.priority === 3) ||
    a.rank-b.rank || a.priority-b.priority || a.start-b.start);
  const targets = [...leading, ...available.slice(0,targetCount-leading.length-1), trailing];
  const standalone = focus && start === 0 && (!next || (next.type.name === "paragraph" &&
    !next.content.size && after + next.nodeSize === doc.content.size));
  return {...(multi ? {tables} : {table:{...tables[0], standalone:!!standalone}}), targets, documentLayout:true,
    tableSpans:spans.map(({start,after},i) => ({start,after,id:multi ? tables[i].id : undefined}))};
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
  if ($from.parent.inlineContent && !separator && blocks.childCount === 1 && beginsWithParagraph) {
    const inline = blocks.firstChild.content;
    preview.append(DOMSerializer.fromSchema(editor.schema).serializeFragment(inline));
    if (inline.childCount === 1 && inline.firstChild.isText && !inline.firstChild.marks.length)
      return inline.firstChild.text;
    return new Slice(inline, 0, 0);
  }
  preview.classList.add("completionBlocks");
  preview.append(DOMSerializer.fromSchema(editor.schema).serializeFragment(blocks));
  return new Slice(blocks, !separator && beginsWithParagraph && $from.parent.inlineContent && $from.parentOffset > 0 ? 1 : 0, 0);
}
