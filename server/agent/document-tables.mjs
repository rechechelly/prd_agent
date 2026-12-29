import { parse, parseFragment, serializeOuter } from "parse5";
import { cellImages, editCellImage } from "./cell-images.mjs";
import { cellAddress, forEachTableOperation, tableId } from "../../shared/table-cells.mjs";
import { VIDEO_ID_PATTERN } from "../../shared/document-video.mjs";
import { maxTableSlots } from "../../shared/table-grid.mjs";
import { FormulaErrors } from "../workspace/formula-errors.mjs";
import { describeCells, formulaAudit, isCellEdit, recalculateCells, tableEntries, updateCells } from "./cell-content.mjs";
import { applyTableStructure, documentTableRange, isTableCell, tableGrid, tableRows } from "./table-structure.mjs";

const locationOptions = {sourceCodeLocationInfo:true};
const tablePageSize = 12, blockPageSize = 32;
const blockContainers = new Set(["div","article","section","main"]);
const blockTag = /^(?:div|article|section|main|p|h[1-6]|table|pre|ol|ul|blockquote|figure|hr)$/;
const hiddenElements = new Set(["head","script","style","template","title","link","meta"]);

function excerpt(node, limit) {
  let text = "";
  function visit(n) {
    if (!n || text.length >= limit || hiddenElements.has(n.tagName)) return;
    if (n.nodeName === "#text") text += n.value.slice(0, limit - text.length);
    else for (const child of n.childNodes || []) {
      visit(child);
      if (text.length >= limit) break;
    }
  }
  visit(node);
  return text.trim();
}

function documentIndex(html) {
  const document = parse(html, locationOptions);
  const root = document.childNodes.find(n => n.tagName === "html");
  const body = root.childNodes.find(n => n.tagName === "body");
  const appendAt = body?.sourceCodeLocation?.endTag?.startOffset ?? root.sourceCodeLocation?.endTag?.startOffset ?? html.length;
  const tables = new Map(), blocks = new Map();
  let heading = "";
  function visit(node, inBlock) {
    if (hiddenElements.has(node.tagName)) return;
    if (node.tagName && node.sourceCodeLocation) {
      const isHeading = /^h[1-6]$/.test(node.tagName);
      if (isHeading && !inBlock) heading = excerpt(node, 100);
      if (node.tagName === "table") tables.set(tableId(tables.size), {node,heading});
      if (!inBlock && (!blockContainers.has(node.tagName) || !node.childNodes.some(c => blockTag.test(c.tagName)))) {
        blocks.set("B" + (blocks.size + 1), node);
        inBlock = true;
      }
    }
    for (const child of node.childNodes || []) visit(child, inBlock);
  }
  for (const child of body?.childNodes || []) visit(child, false);
  return {tables, blocks, appendAt};
}

// Only index the source locations on a rejected edit. Point to the exact
// replacement and image so the next request can keep the other body edits.
function tableEditHint(before, matches) {
  if (!matches.length) return "";
  for (const [table, { node }] of documentIndex(before).tables) {
    const { startOffset, endOffset } = node.sourceCodeLocation;
    const match = matches.find(m => m.from >= startOffset && m.to <= endOffset &&
      before.slice(m.from, m.to) !== m.content);
    if (!match) continue;
    const item = "第 " + (match.index + 1) + " 项位于 " + table;
    let grid;
    try { grid = tableGrid(node); } catch { return item + "。"; }
    for (const [address, { node: cell }] of grid.cells) {
      const loc = cell.sourceCodeLocation;
      if (!loc || loc.startOffset > match.from || loc.endOffset < match.to) continue;
      const index = cellImages(cell).findIndex(img =>
        img.sourceCodeLocation?.startOffset <= match.from && img.sourceCodeLocation.endOffset >= match.to);
      return item + "!" + address + "。" + (index < 0 ? "" :
        "修改该图片属性用 edit_online_doc 的 edit_image，image_index 为 " + (index + 1) + "。");
    }
    return item + "。";
  }
  return "";
}

function* tablesIn(node) {
  if (node.tagName === "table") yield serializeOuter(node);
  else for (const child of node.childNodes || []) yield* tablesIn(child);
}

export function preserveDocumentTables(before, after, matches = []) {
  if (!/<table\b/i.test(before)) return;
  const original = tablesIn(parseFragment(before));
  let table = original.next();
  if (table.done) return;
  for (const markup of tablesIn(parseFragment(after))) {
    if (markup === table.value) table = original.next();
    if (table.done) return;
  }
  throw Error("本批正文未修改。" + tableEditHint(before, matches) +
    "正文编辑请原样保留已有表格，移除涉及表格内部的项再批量提交其余项。表格修改用 edit_online_doc，位置不明时用 read_online_doc 的 tables 视图。");
}

export function documentTableAt(html, index) {
  return documentIndex(html).tables.get(tableId(index))?.node;
}

// A whole paragraph can also occur verbatim inside a cell. Include an
// adjacent tag when it makes old_text unique without changing the edit API.
function distinguishParagraph(html, hit) {
  const {snippet, snippet_offset:start} = hit;
  if (!snippet || hit.truncated || html.indexOf(snippet) === html.lastIndexOf(snippet)) return;
  const end = start + snippet.length;
  const left = html.slice(Math.max(0, hit.offset - 240), start).match(/(?:<[^<>]+>)?\s*$/)[0];
  const right = html.slice(end, hit.offset + hit.content.length + 240).match(/^\s*(?:<[^<>]+>)?/)[0];
  for (const [before,after] of [[left,""],["",right],[left,right]]) {
    if (!before && !after) continue;
    const candidate = before + snippet + after;
    if (html.indexOf(candidate) !== html.lastIndexOf(candidate)) continue;
    hit.snippet = candidate;
    hit.snippet_offset = start - before.length;
    return;
  }
}

// Map grep's UTF-16 positions to the same block and cell IDs that edits
// accept. Look up only hits wholly contained in a block or a single cell.
export function describeDocumentHits(html, hits, {selection, table, context}) {
  if (!hits.length || (selection && !table)) return;
  hits.sort((a, b) => a.offset - b.offset);
  function* within({startOffset, endOffset}) {
    let lo = 0, hi = hits.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (hits[mid].offset < startOffset) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < hits.length && hits[i].offset < endOffset; i++) {
      const hit = hits[i];
      if (hit.offset + (hit.length ?? hit.content.length) <= endOffset) yield hit;
    }
  }
  function attach(hit, table, {address, content, value, header}) {
    Object.assign(hit, {table, address, content, ...(value !== undefined && {value}), ...(header && {header})});
  }
  // Editors often serialize the whole document on one line. Distinguish
  // prose and cells in the preview even if they contain identical words.
  function clip(hit, {startOffset, endOffset}) {
    if (context) return;
    const start = Math.max(startOffset, hit.snippet_offset);
    hit.snippet = hit.snippet.slice(start - hit.snippet_offset, endOffset - hit.snippet_offset);
    hit.snippet_offset = start;
  }
  if (selection) {
    // Cell selections are projected as a compact JSON array by the scope.
    // Never look outside that projection, even when a keyword occurs twice.
    let startOffset = 1;
    for (const cell of JSON.parse(html)) {
      const endOffset = startOffset + JSON.stringify(cell).length;
      for (const hit of within({startOffset, endOffset})) {
        clip(hit, {startOffset, endOffset});
        attach(hit, table, cell);
      }
      startOffset = endOffset + 1;
    }
    return;
  }
  const {blocks, tables} = documentIndex(html);
  for (const [anchor, node] of blocks) {
    if (node.tagName === "table") continue;
    for (const hit of within(node.sourceCodeLocation)) {
      hit.anchor = anchor;
      clip(hit, node.sourceCodeLocation);
    }
  }
  // Later nested tables override outer owners. Keep lengths in source
  // coordinates until all matches are assigned.
  const owners = new Map();
  for (const [id, {node}] of tables) {
    const matches = [...within(node.sourceCodeLocation)];
    if (!matches.length) continue;
    for (const hit of matches) {
      delete hit.anchor;
      hit.table = id;
    }
    let grid;
    try { grid = tableGrid(node); }
    catch { continue; } // Malformed spans should not prevent a source search.
    const entries = [], targets = [];
    for (const [address, entry] of grid.cells) {
      if (!entry.node.sourceCodeLocation) continue;
      const found = [...within(entry.node.sourceCodeLocation)];
      if (!found.length) continue;
      for (const hit of found) clip(hit, entry.node.sourceCodeLocation);
      entries.push({...entry, address, header:excerpt(grid.matrix[0][entry.column], 100)});
      targets.push(found);
    }
    if (!entries.length) continue;
    const cells = describeCells(entries, tableEntries(grid));
    cells.forEach((cell, index) => {
      for (const hit of targets[index]) owners.set(hit, {id, cell});
    });
  }
  for (const [hit, {id, cell}] of owners) if (hit.table === id) attach(hit, id, cell);
  if (tables.size && !context) {
    for (const hit of hits) if (hit.anchor) distinguishParagraph(html, hit);
  }
}

function required(map, key, kind) {
  const entry = map.get(key);
  if (!entry) throw Error("找不到" + kind + " " + (key || "") + "，请用 read_online_doc 的 tables 视图确认编号");
  return entry;
}

function mergeRange({row,column,rowspan,colspan}) {
  if (rowspan === 1 && colspan === 1) return;
  return cellAddress(row + 1,column + 1) + ":" + cellAddress(row + rowspan,column + colspan);
}

function summary(table, {node,heading}, range) {
  let grid;
  try { grid = tableGrid(node); }
  catch (error) {
    if (range) throw error;
    return {table,heading,rows:tableRows(node).length,error:error.message};
  }
  const sample = grid.matrix.slice(0, 3).map((row,i) =>
    Array.from(row.slice(0, i ? 8 : 24), cell => excerpt(cell, 60)));
  const result = {table, heading, rows:grid.height, columns:grid.width, headers:sample.shift() || [], sample};
  if (range) return {...result, range, ...rangeCells(grid, range)};
  const merges = [];
  let count = 0;
  for (const entry of grid.cells.values()) {
    if (entry.rowspan === 1 && entry.colspan === 1) continue;
    count++;
    if (merges.length < 32) merges.push(mergeRange(entry));
  }
  return {...result, merge_count:count, merges, ...(count > merges.length && {merges_truncated:true})};
}

function rangeCells(grid, range) {
  const {top,left,bottom,right} = documentTableRange(grid, range);
  if ((bottom - top) * (right - left) > 100)
    throw Error("一次最多读取 100 格，请缩小 range");
  const seen = new Set(), entries = [], merges = [];
  for (let r = top; r < bottom; r++) {
    for (let c = left; c < right; c++) {
      const cell = grid.matrix[r][c];
      if (!cell || seen.has(cell)) continue;
      seen.add(cell);
      const entry = grid.byNode.get(cell), merge = mergeRange(entry);
      if (merge) merges.push(merge);
      entries.push({...entry, address:cellAddress(entry.row + 1,entry.column + 1), header:excerpt(grid.matrix[0][entry.column],100)});
    }
  }
  return { cells: describeCells(entries, tableEntries(grid)), merges };
}

function windowOf(map, offset, size) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error("分页偏移须为非负整数");
  return [...map].slice(offset, offset + size);
}

export function readDocumentTables(html, {table,range,block_offset=0,table_offset=0} = {}) {
  const {tables,blocks} = documentIndex(html);
  const counts = {table_count:tables.size, block_count:blocks.size};
  if (table) {
    const entry = required(tables, table, "表格");
    return {...counts, ...summary(table, entry, range)};
  }
  if (range) throw Error("读取单元格范围请同时传 table 和 range");
  return {...counts,
    tables:windowOf(tables,table_offset,tablePageSize).map(([id,entry]) => summary(id,entry)),
    blocks:windowOf(blocks,block_offset,blockPageSize).map(([anchor,node]) =>
      ({anchor, type:node.tagName, text:excerpt(node,80)})),
    ...(table_offset + tablePageSize < tables.size && {next_table_offset:table_offset + tablePageSize}),
    ...(block_offset + blockPageSize < blocks.size && {next_block_offset:block_offset + blockPageSize}),
  };
}

function newTable({headers,rows = []}, typed = false) {
  if (!Array.isArray(headers) || !headers.length || !Array.isArray(rows) ||
      headers.length * (1 + rows.length) > maxTableSlots)
    throw Error("新表须有非空 headers，每行与表头等宽且表格大小在限制内");
  function row(values, tag) {
    if (!Array.isArray(values) || values.length !== headers.length || (!typed && values.some(v => typeof v !== "string")))
      throw Error("每行须为与 headers 等宽的文字数组");
    return "<tr>" + values.map(value => {
      const text = String(value ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll("\n","<br>");
      const type = typed && value != null ? ' data-cell-type="' + (typeof value === "string" ? "text" : typeof value) + '"' : "";
      return "<" + tag + type + "><p>" + text + "</p></" + tag + ">";
    }).join("") + "</tr>";
  }
  return "<table><tbody>" + row(headers,"th") + rows.map(values => row(values,"td")).join("") + "</tbody></table>";
}

function patchSource(html, patches) {
  let output = "", offset = 0;
  for (const {start,end,content} of patches.sort((a,b) => a.start - b.start || a.end - b.end)) {
    if (start < offset) throw Error("操作涉及重叠的表格或正文块，请拆分后重新读取版本");
    output += html.slice(offset,start) + content;
    offset = end;
  }
  return output + html.slice(offset);
}

function cellNodes(table) {
  return tableRows(table).flatMap(row => row.childNodes.filter(isTableCell));
}

// Structural edits reserialize rows. Restore the original source of every surviving,
// untouched cell, including imported attributes, inline markup and nested tables.
function renderStructure(state, html) {
  const body = serializeOuter(state.node);
  const rendered = cellNodes(parseFragment(body, locationOptions).childNodes[0]);
  const patches = [];
  cellNodes(state.node).forEach((node,i) => {
    if (!node.sourceCodeLocation || state.changed.has(node) ||
        state.originalAttrs.get(node) !== JSON.stringify(node.attrs)) return;
    const old = node.sourceCodeLocation, loc = rendered[i].sourceCodeLocation;
    patches.push({start:loc.startOffset, end:loc.endOffset, content:html.slice(old.startOffset,old.endOffset)});
  });
  return patchSource(body, patches);
}

function importGrid(state, grid, { bottom, right }) {
  if (bottom <= grid.height && right <= grid.width) return grid;
  if (Math.max(bottom, grid.height) * Math.max(right, grid.width) > maxTableSlots)
    throw Error("导入后表格过大，请缩小 source_range 或使用独立工作簿。");
  state.originalAttrs ??= new Map(cellNodes(state.node).map(cell => [cell, JSON.stringify(cell.attrs)]));
  // Grow at the outer edge only, keeping all existing cell addresses stable.
  for (const [op, axis, target] of [["insert_columns", "width", right], ["insert_rows", "height", bottom]]) {
    while (grid[axis] < target) {
      const tail = grid.byNode.get(grid.matrix.at(-1)?.at(-1));
      if (!tail) throw Error("无法扩展空表，请使用 table:new 新建表格。");
      const cell = cellAddress(tail.row + 1, tail.column + 1);
      const count = Math.min(10000, target - grid[axis]);
      applyTableStructure(state.node, new Set(grid.byNode.keys()), { op, cell, count, side: "after" }, state.changed);
      grid = tableGrid(state.node);
    }
  }
  return grid;
}

// Operations use the input snapshot. Report the final IDs of newly inserted tables.
function numberCreatedTables(tables, patches, states) {
  const ordered = patches.filter(item => item.created);
  if (!ordered.length) return;
  for (const { node } of tables.values()) {
    let parent = node;
    while (parent && !states.get(parent)?.deleted) parent = parent.parentNode;
    if (!parent) ordered.push({ start: node.sourceCodeLocation.startOffset, node });
  }
  ordered.sort((a,b) => a.start - b.start);
  ordered.forEach((item, i) => {
    if (item.created) item.created.table = tableId(i);
  });
}

function insertedBlock(op) {
  if (op.op === "create_table") return newTable(op);
  if (op.op === "insert_video") {
    if (!VIDEO_ID_PATTERN.test(op.video_id)) throw Error("请使用已上传视频的 video_id");
    return '<video data-video-id="' + op.video_id + '" controls playsinline preload="metadata"></video>';
  }
  const fragment = parseFragment("");
  editCellImage(fragment, op);
  return serializeOuter(fragment.childNodes[0]);
}

export function editDocumentTables(html, operations) {
  if (!Array.isArray(operations) || !operations.length) throw Error("请提供非空的表格操作数组");
  const {tables,blocks,appendAt} = documentIndex(html);
  const states = new Map(), patches = [], results = [];
  forEachTableOperation(operations, ({table, ...op}) => {
    const report = {op:op.op, ...(table && {table})};
    results.push(report);
    if (op.op === "import_file") {
      Object.assign(report, op.data.report);
      if (table === "new") {
        const [headers, ...rows] = op.data.rows;
        patches.push({start:appendAt, end:appendAt, content:newTable({headers,rows}, true), created:report});
        return;
      }
    }
    if (!table && ["create_table", "insert_image", "insert_video"].includes(op.op)) {
      let at = appendAt;
      if (op.anchor) {
        const node = op.anchor.startsWith("T") ? required(tables,op.anchor,"表格").node : required(blocks,op.anchor,"正文块");
        if (op.side !== "before" && op.side !== "after") throw Error("请用 side 指定在定位点的 before 或 after 插入");
        const loc = node.sourceCodeLocation;
        at = op.side === "before" ? loc.startOffset : loc.endOffset;
      } else if (op.side) throw Error("指定 side 时还需提供现有 B 或 T 编号作为 anchor");
      patches.push({start:at, end:at, content:insertedBlock(op), ...(op.op === "create_table" && {created:report})});
      return;
    }
    const {node} = required(tables, table, "表格");
    if (!states.has(node)) states.set(node, {node,changed:new Set(),audit:formulaAudit(table)});
    const state = states.get(node);
    if (state.deleted) throw Error(table + " 已在本批操作中删除");
    if (op.op === "delete_table") {
      state.deleted = true;
      return;
    }
    let entries, structuralEdit;
    if (isCellEdit(op)) {
      const grid = tableGrid(node);
      entries = tableEntries(op.op === "import_file" ? importGrid(state, grid, op.data.box) : grid);
      const changed = updateCells(entries, op, report, entries, state.audit);
      for (const cell of changed) state.changed.add(cell);
      report.changed ??= changed.size ?? changed.length;
    } else {
      const grid = tableGrid(node);
      const originalAttrs = state.originalAttrs ?? new Map(cellNodes(node).map(cell => [cell,JSON.stringify(cell.attrs)]));
      structuralEdit = applyTableStructure(node, new Set(grid.byNode.keys()), op, state.changed);
      if (structuralEdit === false) {
        report.changed = 0;
        return;
      }
      state.originalAttrs = originalAttrs;
      entries = tableEntries(tableGrid(node));
    }
    recalculateCells(entries,state.changed,structuralEdit,state.audit);
  });
  const errors = new FormulaErrors();
  for (const state of states.values()) {
    if (!state.deleted) errors.merge(state.audit.errors);
    if (state.deleted || state.originalAttrs) {
      const loc = state.node.sourceCodeLocation;
      patches.push({start:loc.startOffset, end:loc.endOffset, content:state.deleted ? "" : renderStructure(state,html)});
    } else {
      for (const cell of state.changed) {
        const loc = cell.sourceCodeLocation;
        patches.push({start:loc.startOffset,end:loc.endOffset,content:serializeOuter(cell)});
      }
    }
  }
  errors.verify();
  numberCreatedTables(tables, patches, states);
  return {html:patchSource(html,patches),results};
}
