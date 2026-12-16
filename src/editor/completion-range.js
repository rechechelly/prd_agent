import { ui } from "../i18n.js";
import { targetCount, targetChars } from "../../shared/completion-targets.mjs";
import { cellAddress, cellIndices, completionTableLimit, tableCellLimit, tableCellTextLimit, tableTextLimit } from "../../shared/table-cells.mjs";
import { TableMap } from "@tiptap/pm/tables";
import { sparseCellContext } from "../../shared/table-completion-context.mjs";
import { documentTableIndex, referenceTablesAt } from "./completion-reference-tables";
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

function* tableEntries(node, map) {
  for (let index = 0; index < map.map.length; index++) {
    const pos = map.map[index];
    const col = index % map.width, row = Math.floor(index / map.width);
    // Merged cells have exactly one editable address: their top-left anchor.
    if ((col && map.map[index - 1] === pos) || (row && map.map[index - map.width] === pos)) continue;
    const cell = node.nodeAt(pos);
    // A nested table has its own address space. Never flatten its content into an outer cell.
    if (cell.children.some(child => !child.isTextblock)) continue;
    const text = cell.textBetween(0, cell.content.size, " ");
    if (text.length <= tableCellTextLimit) yield { key:cellAddress(row + 1, col + 1), cell, pos, text };
  }
}

function documentCellContext(node, map, focus, table) {
  const cells = Object.create(null);
  let hasUnrepresentedCells = false;
  node.forEach((row, rowStart, r) => {
    let col = 0;
    row.forEach((cell, offset) => {
      const pos = rowStart + 1 + offset;
      while (col < map.width && map.map[r * map.width + col] !== pos) col++;
      if (col >= map.width) return;
      if (cell.attrs.rowspan > 1 || cell.attrs.colspan > 1 || !plainCell(cell)) hasUnrepresentedCells = true;
      const text = cell.children.every(child => child.isTextblock) ?
        cell.textBetween(0, cell.content.size, " ", child => child.type.name === "image" ? "[Image]" : " ") : "";
      if (cell.attrs.formula || text.trim()) cells[cellAddress(r + 1, col + 1)] = {
        value:text, ...(cell.attrs.formula && {formula:cell.attrs.formula}),
      };
      col += cell.attrs.colspan;
    });
  });
  const context = sparseCellContext(cells, cellAddress(focus.top + 1, focus.left + 1));
  const cell = node.nodeAt(map.map[focus.top * map.width + focus.left]);
  return { ...context, cursorEmpty:plainCell(cell) && !cell.attrs.formula && !cell.textContent.trim(),
    truncated:context.truncated || hasUnrepresentedCells, table };
}

// Resolve only addresses proposed by the model, against the document that requested them.
export function resolveCellTargets(doc, span, context, changes, caret) {
  const table = doc.nodeAt(span.start), map = TableMap.get(table);
  const cursor = cellIndices(context.cursor);
  return changes.flatMap(({target, old_text}) => {
    const {row,column} = cellIndices(target);
    const scope = context.selection;
    if (row < cursor.row || row >= map.height || column >= map.width || (row === cursor.row && column < cursor.column) ||
        (scope && (row+1 > scope.bottom || column+1 < scope.left || column+1 > scope.right)))
      throw Error(ui("建议超出当前表格的补全范围"));
    const i = row * map.width + column, pos = map.map[i];
    if ((column && map.map[i - 1] === pos) || (row && map.map[i - map.width] === pos))
      return [];
    const cell = table.nodeAt(pos);
    if (!plainCell(cell)) return [];
    const text = cell.textContent, entry = context.cells[target];
    if (entry?.clipped || ((cell.attrs.formula || text.trim()) && (entry?.value !== text || old_text !== text)))
      return [];
    const start = span.start + pos + 3, atCursor = target === context.cursor;
    return {key:target, start, text, append:!atCursor, ...(atCursor && {caretOffset:caret - start})};
  });
}

function paragraphTargets(doc, lines, spans) {
  const targets = lines.map((line,i) => ({...line,key:"p" + (i+1)}));
  let chars = targets.reduce((n,t) => n + t.text.length, 0);
  for (let i = 0; i < spans.length && targets.length < targetCount; i++) {
    const after = spans[i].after, last = i === spans.length - 1;
    let pos = after;
    const end = spans[i+1]?.start ?? doc.resolve(after).end();
    const next = doc.nodeAt(after);
    if (last && !["paragraph","heading"].includes(next?.type.name))
      targets.push({key:"pAfter", text:"", start:after});
    while (pos < end && targets.length < targetCount && chars < targetChars) {
      const node = doc.nodeAt(pos);
      if (node.type.name === "image") { pos += node.nodeSize; continue; }
      if (!["paragraph","heading"].includes(node.type.name)) break;
      const group = forwardTargets(doc.resolve(pos + 1));
      for (const line of group) {
        if (chars + line.text.length > targetChars || targets.length === targetCount) return targets;
        const key = last && line.start === after + 1 ? "pAfter" : "p" + (targets.length + 1);
        targets.push({...line,key,append:true});
        chars += line.text.length;
      }
      pos = doc.resolve(group.at(-1).start).after();
    }
  }
  return targets;
}

function plainCell(cell) {
  return cell?.childCount === 1 && cell.firstChild.type.name === "paragraph" &&
    cell.firstChild.children.every(child => child.isText);
}

// Read the introduction in this container without collecting cells from adjacent tables.
function tableLeadIn(doc, start) {
  const edge = doc.resolve(start);
  const lines = [];
  for (let offset = 1; offset <= 4; offset++) {
    const node = edge.parent.maybeChild(edge.index() - offset);
    if (!node) break;
    if (node.type.name === "image" || node.type.name === "video") continue;
    if (!node.isTextblock) break;
    const line = node.textContent.trim();
    if (line) lines.unshift(line.slice(-600));
    if (node.type.name === "heading") break;
  }
  return lines.join("\n").slice(-600) || undefined;
}

function activeCellRange(doc, tableNode, start, pos, caret) {
  const map = TableMap.get(tableNode), focus = map.findCell(pos);
  const id = documentTableIndex(doc).find(t => t.start === start).id;
  const cellContext = documentCellContext(tableNode, map, focus, id);
  const cell = tableNode.nodeAt(pos), contentStart = start + pos + 3;
  const targets = plainCell(cell) && !cellContext.cells[cellContext.cursor]?.clipped ?
    [{key:cellContext.cursor, text:cell.textContent, start:contentStart, caretOffset:caret-contentStart}] : [];
  return {
    cellContext, documentLayout:true, targets,
    table:{id, height:map.height, width:map.width, target:{row:focus.top+1,column:focus.left+1}, leadIn:tableLeadIn(doc,start)},
    tableSpans:[{id,start,after:start+tableNode.nodeSize,complete:!map.problems && map.width * map.height <= tableCellLimit}],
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
  const doc = $from.doc;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.spec.tableRole !== "cell" && $from.node(d).type.spec.tableRole !== "header_cell") continue;
    const start = $from.before(d - 2);
    return activeCellRange(doc, $from.node(d - 2), start, $from.before(d) - start - 1, $from.pos);
  }
  if (!$from.parent.isTextblock)
    return {targets:[{key:"L1",text:"",start:$from.pos}], referenceTables:referenceTablesAt($from)};
  const lines = forwardTargets($from);
  const last = doc.resolve(lines.at(-1).start);
  const start = nextTable(doc, last.after(), last.end(last.depth - 1));
  if (start === undefined || last.parentOffset + lines.at(-1).text.length !== last.parent.content.size)
    return {targets:lines, referenceTables:referenceTablesAt($from)};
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
  const ids = new Map(documentTableIndex(doc).map(({start,id}) => [start,id]));
  const contexts = spans.map((span, i) => {
    const previous = i ? spans[i-1].after : Math.max(0, start - 1500);
    const leadIn = doc.textBetween(previous, span.start, "\n", " ").trim().slice(-1500);
    const map = TableMap.get(span.node);
    return { entries:tableEntries(span.node, map), start:span.start,
      grid:{id:ids.get(span.start), leadIn, height:map.height, width:map.width, cells:Object.create(null)} };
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
    if (plainCell(cell)) available.push({key:multi ? context.grid.id + "." + key : key, text,
      start:contentStart, append:true});
  }
  const tables = contexts.map(context => context.grid);
  const targets = [...paragraphTargets(doc, lines, spans), ...available].sort((a,b) => a.start - b.start);
  const tableSpans = spans.map(({start,after,node}, i) => {
    const {id,cells} = tables[i];
    const map = TableMap.get(node);
    const complete = map.width * map.height <= tableCellLimit && !map.problems &&
      Object.keys(cells).length === new Set(map.map).size;
    return {start, after, id, complete};
  });
  return {...(multi ? {tables} : {table:tables[0]}), targets, documentLayout:true, tableSpans,
    referenceTables:referenceTablesAt($from, spans.map(span => span.start))};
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
