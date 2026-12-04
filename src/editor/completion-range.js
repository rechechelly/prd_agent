import { targetCount, targetChars } from "../../shared/completion-targets.mjs";
import { cellAddress, completionTableLimit, tableCellLimit, tableCellTextLimit, tableId, tableTextLimit } from "../../shared/table-cells.mjs";
import { TableMap } from "@tiptap/pm/tables";
import { sparseCellContext } from "../../shared/table-completion-context.mjs";
import { DOMSerializer, Slice } from "@tiptap/pm/model";

// Expose nearby editable text up to the first embedded object or container boundary.
export function completionSuffix($from) {
  let text = "", boundary, parent = $from.parent, offset = $from.parentOffset;
  const siblings = $from.node(-1);
  let index = $from.index(-1);
  while (parent && parent.isTextblock) {
    parent.forEach((child, at) => {
      if (boundary || at + child.nodeSize <= offset || text.length >= 1000) return;
      const value = child.isText ? child.text : child.type.name === "hardBreak" ? "\n" : null;
      if (value === null) { boundary = child.type.name; return; }
      const left = Math.max(0, offset - at);
      text += value.slice(left, left + 1000 - text.length);
    });
    const next = siblings.maybeChild(++index);
    if (boundary || text.length >= 1000 || !next) break;
    if (!next.isTextblock || !parent.sameMarkup(next)) { boundary = next.type.name; break; }
    text += "\n";
    parent = next;
    offset = 0;
  }
  return { text, boundary };
}

// Use the visible header and nearby examples even when the cursor is deep in a large table.
function* tableIndexes(map, focus, columns) {
  if (focus) {
    const index = focus.top * map.width + focus.left;
    yield index;
    for (const row of [0, Math.max(0, focus.top - 1), focus.top])
      for (const col of columns) yield row * map.width + col;
    for (let i = index + 1; i < map.map.length; i++) yield i;
    for (let row = 1; row < focus.top; row++) yield row * map.width + focus.left;
  }
  for (let i = 0; i < map.map.length; i++) yield i;
}

function* tableEntries(node, map, indexes) {
  const seen = new Set();
  for (const index of indexes) {
    const pos = map.map[index];
    if (seen.has(pos)) continue;
    const col = index % map.width, row = Math.floor(index / map.width);
    // Merged cells have exactly one editable address: their top-left anchor.
    if ((col && map.map[index - 1] === pos) || (row && map.map[index - map.width] === pos)) continue;
    seen.add(pos);
    const cell = node.nodeAt(pos);
    // A nested table has its own address space. Never flatten its content into an outer cell.
    if (cell.children.some(child => !child.isTextblock)) continue;
    const text = cell.textBetween(0, cell.content.size, " ");
    if (text.length <= tableCellTextLimit) yield { key:cellAddress(row + 1, col + 1), cell, pos, text };
  }
}

function documentCellContext(node, map, focus, table) {
  const cells = Object.create(null);
  node.forEach((row, rowStart, r) => {
    let col = 0;
    row.forEach((cell, offset) => {
      const pos = rowStart + 1 + offset;
      while (col < map.width && map.map[r * map.width + col] !== pos) col++;
      if (col >= map.width) return;
      if (col <= focus.left + 4 && cell.children.every(child => child.isTextblock)) {
        const text = cell.textBetween(0, cell.content.size, " ");
        if (text.trim()) cells[cellAddress(r + 1, col + 1)] = text;
      }
      col += cell.attrs.colspan;
    });
  });
  return { ...sparseCellContext(cells, cellAddress(focus.top + 1, focus.left + 1)), table };
}

function tableContext(span, focus, leadIn, id) {
  const map = TableMap.get(span.node);
  const columns = Array.from({length:Math.min(map.width, 32)}, (_, i) => i);
  if (focus && !columns.includes(focus.left)) columns.push(focus.left);
  const value = (row, col) => {
    const cell = span.node.nodeAt(map.map[row * map.width + col]);
    return cell?.children.every(child => child.isTextblock) ?
      cell.textBetween(0, cell.content.size, " ").slice(0, 200) : "";
  };
  const entries = tableEntries(span.node, map, tableIndexes(map, focus, columns));
  return {
    entries, start:span.start, cellContext:focus && documentCellContext(span.node, map, focus, id),
    grid: { id, leadIn, height:map.height, width:map.width, cells:Object.create(null),
      ...(focus && {target:{row:focus.top + 1, column:focus.left + 1, header:value(0, focus.left)},
        fields:columns.map(col => [value(0, col), value(focus.top, col)])}) },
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
  const ids = new Map();
  let index = 0;
  doc.nodesBetween(0, spans.at(-1).start + 1, (node, pos) => {
    if (node.type.spec.tableRole === "table") ids.set(pos, tableId(index++));
    return !node.isTextblock;
  });
  const contexts = spans.map((span, i) => {
    const previous = i ? spans[i-1].after : Math.max(0, start - 1500);
    const leadIn = doc.textBetween(previous, span.start, "\n", " ").trim().slice(-1500);
    return tableContext(span, i ? undefined : focus, leadIn, ids.get(span.start));
  });
  const available = [];
  // Share the snapshot budget across tables. A small table leaves its unused capacity to the rest.
  let cellsLeft = tableCellLimit, charsLeft = tableTextLimit;
  const pending = [...contexts];
  while (pending.length && cellsLeft && charsLeft) {
    const context = pending.shift();
    const {done, value} = context.entries.next();
    if (done) continue;
    pending.push(context);
    const {key, cell, pos, text} = value;
    if (text.length > charsLeft) continue;
    context.grid.cells[key] = text;
    charsLeft -= text.length;
    cellsLeft--;
    const contentStart = context.start + pos + 3;
    if (cell.childCount !== 1 || cell.firstChild.type.name !== "paragraph" ||
        cell.firstChild.children.some(child => !child.isText) || contentStart + text.length < $from.pos) continue;
    const atCursor = contentStart <= $from.pos;
    const offset = atCursor ? $from.pos - contentStart : 0;
    available.push({key:multi ? context.grid.id + "." + key : key, text,
      start:contentStart, append:!atCursor, ...(atCursor && {caretOffset:offset})});
  }
  const tables = contexts.map(context => context.grid);
  const after = spans.at(-1).after, next = doc.nodeAt(after);
  const tail = next?.type.name === "paragraph" ? forwardTargets(doc.resolve(after + 1))[0] : null;
  const trailing = tail && tail.text.length === next.content.size ? {...tail, key:"pAfter", append:true} :
    {key:"pAfter", text:"", start:after};
  const leading = lines.map((line,i) => ({...line,key:"p" + (i+1)}));
  available.sort((a,b) => a.start - b.start);
  const targets = [...leading, ...available, trailing];
  const standalone = focus && start === 0 && (!next || (next.type.name === "paragraph" &&
    !next.content.size && after + next.nodeSize === doc.content.size));
  const tableSpans = spans.map(({start,after,node}, i) => {
    const {id,cells} = tables[i];
    const map = TableMap.get(node);
    const complete = map.width * map.height <= tableCellLimit && !map.problems &&
      Object.keys(cells).length === new Set(map.map).size;
    return {start, after, id, complete};
  });
  return {...(multi ? {tables} : {table:{...tables[0], standalone:!!standalone}}), targets, documentLayout:true,
    tableSpans, cellContext:contexts[0].cellContext};
}

// Local positions never leave the editor. Stop at embedded objects and at container boundaries.
export function forwardTargets($from) {
  const targets = [];
  const prose = node => node?.type.name === "paragraph" || node?.type.name === "heading";
  const follows = node => node?.sameMarkup($from.parent) || (prose($from.parent) && prose(node));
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
    if (follows(next)) start = at.after() + 1;
    else if (!next && ["listItem", "taskItem"].includes(container.type.name)) {
      const item = at.node(-2).maybeChild(at.index(-2) + 1);
      if (item?.type !== container.type || !follows(item.firstChild)) break;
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

const leadingBreak = /^[ \t]*\r?\n([ \t]*\r?\n)?/;

// A list insertion can finish the current sentence before adding items or starting a new block.
function listInsertion(editor, $from, blocks, markdown, separator) {
  if ($from.depth < 3 || $from.parentOffset !== $from.parent.content.size) return;
  const item = $from.node(-1), list = $from.node(-2);
  if (!["listItem", "taskItem"].includes(item.type.name) || $from.index(-1) + 1 !== item.childCount) return;
  let prefix;
  if (!separator && blocks.firstChild.type.name === "paragraph" && blocks.childCount > 1) {
    const [first] = editor.markdown.instance.lexer(markdown);
    const remaining = markdown.slice(first.raw.trimEnd().length);
    separator = leadingBreak.exec(remaining);
    if (!separator) return;
    markdown = remaining.slice(separator[0].length);
    prefix = blocks.firstChild.content;
    blocks = blocks.cut(blocks.firstChild.nodeSize);
  }
  if (/^[ \t]/.test(markdown)) return;
  const lastItem = $from.index(-2) + 1 === list.childCount;
  const first = blocks.firstChild, blankLine = !!separator?.[1];
  if (first.type === list.type && blocks.childCount === 1 && !(blankLine && lastItem))
    return {at:$from.after($from.depth - 1), blocks:first.content, prefix};
  if (lastItem && (blankLine || !first.isTextblock || first.type.name === "heading"))
    return {at:$from.after($from.depth - 2), blocks, prefix};
}

// The same fragment supplies the preview DOM and the accepted edit at each position.
export function markdownInsertion(editor, source, $from, insertion) {
  const separator = leadingBreak.exec(source);
  const markdown = separator ? source.slice(separator[0].length) : source;
  const blocks = editor.schema.nodeFromJSON(editor.markdown.parse(markdown)).content;
  const serializer = DOMSerializer.fromSchema(editor.schema);
  function fragment(nodes, inline, openStart = 0, at) {
    const plain = inline && nodes.childCount === 1 && nodes.firstChild.isText && !nodes.firstChild.marks.length;
    return {at, block:!inline, dom:serializer.serializeFragment(nodes),
      content:plain ? nodes.firstChild.text : new Slice(nodes, openStart, 0)};
  }
  const beginsWithParagraph = blocks.firstChild?.type.name === "paragraph";
  if ($from.parent.inlineContent && !separator && blocks.childCount === 1 && beginsWithParagraph)
    return [fragment(blocks.firstChild.content, true)];
  const peer = insertion && blocks.childCount && listInsertion(editor, $from, blocks, markdown, separator);
  if (peer) {
    const next = fragment(peer.blocks, false, 0, peer.at);
    return peer.prefix ? [fragment(peer.prefix, true), next] : [next];
  }
  const openStart = !separator && beginsWithParagraph && $from.parent.inlineContent && $from.parentOffset > 0 ? 1 : 0;
  return [fragment(blocks, false, openStart)];
}
