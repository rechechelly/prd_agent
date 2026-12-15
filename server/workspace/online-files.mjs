import { readTableQuery } from "./table-query.mjs";
import { documentContent } from "./document-format.mjs";
import { createHash, randomUUID } from "node:crypto";
import { boardType, onlineFileTypes, sameFileSlot, storedDocumentType } from "../../shared/workspace-files.mjs";
import { preserveDocumentTables, queryDocumentSheet, readDocumentTables } from "../agent/document-tables.mjs";
import { editSourceBody, textEditOperations } from "../../shared/online-file-edit.mjs";
import { changedSourceRanges, searchSource } from "./source-search.mjs";
import { resolveFile } from "../../shared/assistant-context.mjs";
import { applyWorkbookOperations, createWorkbook, workbookSheet } from "../../shared/workbook.mjs";
import { workbookDeliveryChange } from "../../shared/workbook-review.mjs";
import { importWorkbookCells } from "./table-import.mjs";
import { copyValues, sortedValues } from "./workbook-data.mjs";
import { calculationReceipt, evaluateWorkbook } from "./workbook-calculation.mjs";
import { querySheetCells, readWorkbook, validateInitialOperations } from "./spreadsheet.mjs";
import {
  describeCanvas,
  sceneVersion,
  validateDrawing,
} from "../../shared/canvas-model.mjs";

function checkOnlineFileSize(content) {
  if (Buffer.byteLength(content) > 12_000_000) throw Error("单文件超过 12 MB");
}

export function contentVersion(body) {
  return createHash("sha256").update(body).digest("hex");
}

function fileName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name === "." || name === ".." || /[\/\\\x00-\x1f]/.test(name))
    throw Error("请输入有效的在线文件名，不能使用路径分隔符、空段或上级目录");
  return name;
}

function parentKey(id, nodes) {
  if (id === null) return "";
  if (typeof id !== "string" || !id.trim())
    throw Error("请传父节点的 parent_id；根目录使用 null");
  if (!nodes.some(node => node.id === id))
    throw Error("父节点不存在，请用 list_online_files({parent_id:null}) 核对 ID");
  return id;
}

function checkFields(extra) {
  const fields = Object.keys(extra);
  if (fields.length)
    throw Error("不支持字段 " + fields.join("、") + "。已有文件用 id，列目录和新建文件用 parent_id。");
}

function keepNetChange(change) {
  // A field restored to its original value must not conflict with subsequent user edits.
  for (const field of ["title", "parent"]) {
    if (change[field] === change.base[field]) delete change[field];
  }
  if (change.html !== undefined && change.html === change.base.html) delete change.html;
  if (change.html === undefined) delete change.base.html;
  if (change.workbook && (change.workbookEdit
    ? change.workbookEdit.version === change.workbookEdit.baseVersion
    : JSON.stringify(change.workbook) === JSON.stringify(change.base.workbook))) {
    delete change.workbook;
    delete change.base.workbook;
    delete change.workbookEdit;
  }
  return Object.keys(change).length > 2; // id and base alone are not a change
}

// File IDs identify nodes even when siblings or files in different folders share a title.
export function onlineWorkspace(nodes, currentId, current, { entries = [], changes = [], images, readImportFile } = {}) {
  const currentBaseHtml = current?.baseHtml ?? current?.read().html;
  changes = changes.filter(keepNetChange);
  function projectNode(node) {
    if (!images || !node.html) return node;
    const imageIds = new Set();
    const html = images.projectHtml(node.html, id => imageIds.add(id));
    return imageIds.size ? { ...node, html, imageIds } : node;
  }
  // A batch sees its own earlier writes. Publish its draft only after every item succeeds.
  async function transaction(apply) {
    const pending = {};
    const draft = onlineWorkspace(nodes, currentId, current && {
      baseHtml: currentBaseHtml,
      read: () => ({ ...current.read(), ...pending }),
      write: html => { pending.html = html; },
      ...(current.writeDrawing && { writeDrawing: drawing => { pending.drawing = drawing; } }),
    }, {
      images, readImportFile,
      entries: entries.map(entry => ({ ...entry })),
      changes: changes.map(change => ({ ...change, base: { ...change.base } })),
    });
    const result = await apply(draft);
    if (Object.hasOwn(pending, "html")) await current.write(pending.html);
    if (Object.hasOwn(pending, "drawing")) current.writeDrawing(pending.drawing);
    entries = draft.entries;
    changes = draft.changes;
    return result;
  }
  function effective() {
    return [...nodes, ...entries].map((n) => ({
      ...n,
      ...(n.id === currentId && current?.read()),
      ...changes.find((c) => c.id === n.id),
    }));
  }
  function rawTarget(id) {
    if (typeof id !== "string" || !id.trim())
      throw Error("请传在线文件的 id；可用 list_online_files({parent_id:null}) 查询");
    const node = effective().find(n => n.id === id);
    if (!node) throw Error("文件 ID 不存在，请用 list_online_files({parent_id:null}) 核对 ID");
    return node;
  }
  const target = id => projectNode(rawTarget(id));
  function recordUpdate(node, update) {
    const original = nodes.find((f) => f.id === node.id);
    if (!original) {
      Object.assign(
        entries.find((f) => f.id === node.id),
        update,
      );
      return;
    }
    let item = changes.find((c) => c.id === node.id);
    if (!item) {
      item = {
        id: node.id,
        base: { title: original.title, parent: original.parent || "" },
      };
      changes.push(item);
    }
    if (update.html !== undefined) item.base.html ??= original.html || "";
    if (update.workbook) item.base.workbook ??= original.workbook ?? createWorkbook();
    Object.assign(item, update);
    if (Object.hasOwn(update, "drawing")) {
      if (update.drawing) item.base.scene ??= sceneVersion(original.scene);
      else {
        delete item.drawing;
        delete item.base.scene;
      }
    }
    if (!keepNetChange(item)) changes.splice(changes.indexOf(item), 1);
  }
  function saveDrawing(node, patch) {
    if (node.id === currentId && current?.writeDrawing)
      current.writeDrawing(patch);
    else recordUpdate(node, { drawing: patch });
  }

  function source({ id, version, file }) {
    if (version !== undefined || file !== undefined) {
      if (typeof id !== "string" || !id.trim() || !Number.isSafeInteger(version) || !file)
        throw Error("读取当前版本请只传 id，移除 version 和 file。若需读取历史交付，请按引用同时提供 id、version、file");
      const revision = resolveFile(nodes, { id, version, file });
      if (!revision) throw Error("找不到此版本的交付文件");
      return { ...revision, id, html: revision.content };
    }
    return rawTarget(id);
  }
  const readTarget = ref => projectNode(source(ref));

  function read({ id, selection, version, file, view, table, sheet, range, query, evaluate, search, table_offset, block_offset, offset, limit, ...extra }, scope) {
    checkFields(extra);
    if (selection !== undefined && (selection !== true || !scope || id !== scope.fileId || version !== undefined || file !== undefined))
      throw Error("补读选区须传本轮选区的 id 和 selection:true。读取整个文件请省略 selection。");
    const n = readTarget({ id, version, file });
    if (evaluate !== undefined) {
      const embedded = storedDocumentType(n.type) === "文档" && table && sheet === undefined;
      if (!(embedded || (n.type === onlineFileTypes.spreadsheet && sheet && table === undefined)) ||
          [selection, version, file, view, query, search, table_offset, block_offset, offset, limit].some(v => v !== undefined))
        throw Error("只读公式计算请单独传 id、sheet 或 table 和 evaluate:[{name,formula}]。");
      if (embedded) {
        const tab = queryDocumentSheet(n.html || "", table);
        const { results } = evaluateWorkbook({ sheets: [tab] }, tab.id, evaluate);
        return { id, table, content_version: contentVersion(n.html || ""),
          ...(range !== undefined && readDocumentTables(n.html || "", {table, range})), results };
      }
      const book = n.workbook ?? createWorkbook();
      const revision = contentVersion(JSON.stringify(book));
      const { results, describe } = evaluateWorkbook(book, sheet, evaluate);
      if (range === undefined) return { id, sheet, content_version: revision, results };
      return { ...readWorkbook(n, sheet, range, revision, describe), results };
    }
    if (n.type === onlineFileTypes.spreadsheet && search !== undefined &&
        [selection, table, sheet, range, query, table_offset, block_offset, offset, limit].every(v => v === undefined)) {
      const result = readWorkbook(n, null, null, contentVersion(JSON.stringify(n.workbook ?? createWorkbook())));
      const term = search?.trim().toLowerCase();
      if (term) result.sheets = result.sheets.filter(tab =>
        [tab.id, tab.name, ...Object.values(tab.first_row ?? {})].some(label => label.toLowerCase().includes(term)));
      return { ...result, search_scope: "工作表名、ID 和首行表头摘要" };
    }
    const htmlSearch = search !== undefined && storedDocumentType(n.type) === onlineFileTypes.html;
    const ignoredRange = htmlSearch && range !== undefined;
    if (ignoredRange) range = undefined;
    if (search !== undefined && (boardType(n.type) || n.type === "文件夹" || n.type === onlineFileTypes.spreadsheet ||
      [query,view,table,sheet,range,table_offset,block_offset].some(v => v !== undefined)))
      throw Error("search 用于查找文档正文或 HTML 源码。查表请使用 table 或 sheet、range、query。");
    if (query !== undefined) {
      if ([selection,version,file,table_offset,block_offset,offset,limit].some(v => v !== undefined) || (view && !table))
        throw Error("统计使用当前表的 id、sheet 或 table、range 和 query。");
      const revision = contentVersion(n.type === "表格" ? JSON.stringify(n.workbook ?? createWorkbook()) : n.html || "");
      return readTableQuery(n,{sheet,table,range},query,target,revision);
    }
    if (n.type === onlineFileTypes.spreadsheet) {
      if ([view, table, selection, table_offset, block_offset, offset, limit].some(v=>v!==undefined))
        throw Error("独立工作簿的工作表清单用 read_online_file({id}) 读取，再用 {id,sheet,range} 读取单元格。view:'tables' 和 table 用于文档内表格。");
      return readWorkbook(n,sheet,range,contentVersion(JSON.stringify(n.workbook ?? createWorkbook())));
    }
    if (sheet !== undefined) throw Error("sheet 参数仅用于独立表格文件");
    if (view === "tables" || (view === undefined && table !== undefined)) {
      if (selection || version !== undefined || storedDocumentType(n.type) !== "文档" || offset !== undefined || limit !== undefined)
        throw Error("view:tables 用于当前富文本文档。表和正文块清单用 table_offset、block_offset 翻页，单元格用 table 和 range 读取。");
      return {id:n.id, title:n.title, content_version:contentVersion(n.html || ""),
        ...readDocumentTables(n.html || "",{table,range,table_offset,block_offset})};
    }
    if ([view,table,range,table_offset,block_offset].some(v => v !== undefined)) throw Error("读取表格请传 view:tables。");
    offset ??= 0;
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)))
      throw Error("offset 需为非负整数，limit 需为正整数。");
    let body = n.html || "", content_version;
    if (selection) {
      content_version = contentVersion(body);
      body = scope.read(body);
    }
    else if (n.type === "文件夹") {
      const children = effective().filter(child => child.parent === n.id);
      body = JSON.stringify(children.map(({ id, type, title }) => ({ id, type, title })));
    } else if (boardType(n.type)) {
      body = JSON.stringify({ elements: describeCanvas(n.scene), pending: n.drawing });
    } else if (version === undefined) content_version = contentVersion(body);
    const end = limit === undefined ? body.length : offset + limit;
    return {
      id: n.id,
      title: n.title,
      type: n.type,
      ...(selection && { selection: true, ...(scope.table && {table:scope.table}) }),
      ...(version === undefined && { parent_id: n.parent || null }),
      content_version,
      length: body.length,
      ...(ignoredRange && { warning: "HTML 按源码搜索，已忽略单元格范围 range。" }),
      ...(search !== undefined ? { search, ...searchSource(body, search, offset, limit) }
        : { content: body.slice(offset, end), next_offset: end < body.length ? end : null }),
    };
  }

  function list({ parent_id, offset = 0, limit = 100, ...extra }) {
    checkFields(extra);
    if (offset < 0 || limit < 1) throw Error("分页参数无效");
    const children = new Map();
    const nodes = effective();
    const root = parentKey(parent_id, nodes);
    for (const node of nodes) {
      const key = node.parent || "";
      if (!children.has(key)) children.set(key, []);
      children.get(key).push(node);
    }
    const rows = [],
      seen = new Set([root]);
    const stack = (children.get(root) || [])
      .map((node) => ({ node, depth: 0 }))
      .reverse();
    while (stack.length) {
      const { node, depth } = stack.pop();
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      rows.push({
        id: node.id,
        parent_id: node.parent || null,
        title: node.title,
        type: node.type,
        depth,
      });
      for (const child of [...(children.get(node.id) || [])].reverse())
        stack.push({ node: child, depth: depth + 1 });
    }
    const end = offset + Math.min(limit, 300);
    return {
      current_id: currentId,
      parent_id,
      total: rows.length,
      next_offset: end < rows.length ? end : null,
      files: rows.slice(offset, end),
    };
  }

  function create({ title, type, parent_id, content, format, operations, assertions, return_ranges, ...extra }, imports) {
    checkFields(extra);
    if (!Object.hasOwn(onlineFileTypes, type)) throw Error("不支持的文件类型");
    title = fileName(title);
    const working = effective();
    const parent = parentKey(parent_id, working);
    if (type === "folder" && content !== undefined) throw Error("文件夹不能设置正文");
    if (type !== "spreadsheet" && (operations || assertions || return_ranges)) throw Error("仅新建工作簿支持 operations、assertions 和 return_ranges");
    if (type === "spreadsheet" && content !== undefined) throw Error("工作簿请省略 content，直接传 operations 设置工作表、数值和公式");
    if (!operations && (assertions || return_ranges)) throw Error("请同时传入工作簿 operations");
    content = documentContent(content, format, onlineFileTypes[type] === "文档");
    if (images && typeof content === "string" && type !== "canvas") content = images.restoreHtml(content);
    const material = { html: content };
    let receipt;
    if (type === "spreadsheet") {
      material.workbook = createWorkbook();
      if (operations) {
        validateInitialOperations(operations);
        const initial = prepareWorkbook({ ...material, type: onlineFileTypes.spreadsheet, title },
          contentVersion(JSON.stringify(material.workbook)), operations, { assertions, return_ranges }, imports);
        Object.assign(material, initial.update);
        receipt = initial.result;
      }
    }
    if (content !== undefined) checkOnlineFileSize(content);
    if (type === "canvas" && material.html) {
      const parsed = JSON.parse(material.html);
      if (!Array.isArray(parsed?.elements))
        throw Error("画布内容需要 elements 数组");
      if (parsed.remove !== undefined && (!Array.isArray(parsed.remove) || parsed.remove.length))
        throw Error("新画布没有可删除的图元，remove 应为空数组");
      if (parsed.elements.length)
        material.drawing = validateDrawing(parsed, []);
      delete material.html;
    }
    const destination = { parent, title, type: onlineFileTypes[type] };
    const siblings = working.filter(n => sameFileSlot(n, destination));
    if (siblings.length > 1)
      throw Error(`该父节点下有 ${siblings.length} 个同名文件「${title}」。请用 list_online_files 传入相同的 parent_id 核对各文件 ID，或更换 title 新建。`);
    let item = siblings[0];
    if (item) {
      const retry = entries.some(f => f.id === item.id) &&
        item.html === material.html &&
        JSON.stringify(item.drawing) === JSON.stringify(material.drawing) &&
        (!operations || contentVersion(JSON.stringify(item.workbook)) === receipt.content_version);
      if (!retry)
        throw Error("同名文件已存在：「" + title + "」（ID " + item.id +
          "）。同一父节点下已有该类型的文件。请直接使用此 ID 读取并编辑已有文件，或更换 title 新建。");
    } else {
      item = { id: randomUUID(), ...destination, ...material };
      entries.push(item);
    }
    const source = type === "html" || type === "document" ? projectNode(item).html ?? "" : undefined;
    return {
      ...receipt,
      id: item.id, parent_id, title, type,
      ...(source !== undefined && { content_version: contentVersion(source), length: source.length }),
      ...(type === "spreadsheet" && {
        content_version: receipt?.content_version ?? contentVersion(JSON.stringify(item.workbook)),
        sheets: item.workbook.sheets.map(({ id, name }) => ({ id, name })),
      }),
      status: "已登记，任务完成后归档",
    };
  }

  async function applyEdit({ id, title, parent_id, content, format, append, old_text, new_text, list, replace_all, base_version, ...extra }, checkDocumentBody) {
    checkFields(extra);
    if (new_text !== undefined) {
      if (old_text === undefined || content !== undefined) throw Error("new_text 须与 old_text 搭配，并且只传一个新值。");
      content = new_text;
    }
    const n = target(id),
      all = effective();
    const update = {};
    if (list !== undefined && (!Array.isArray(list) || !list.length ||
      content !== undefined || old_text !== undefined || append !== undefined))
      throw Error("list 需要至少一项替换，且不能与 content、old_text 或 append 混用");
    const fileType = storedDocumentType(n.type);
    const richDocument = fileType === onlineFileTypes.document;
    if (
      append &&
      (!richDocument ||
        content === undefined ||
        old_text !== undefined)
    )
      throw Error("append 需要文档和正文，并与 old_text 互斥");
    if (format !== undefined && (old_text !== undefined || list !== undefined))
      throw Error("局部源码替换请使用原文 HTML。用 format:markdown、append:true 和 content 可另起文档块。");
    content = documentContent(content, format, richDocument);
    const wholeBody = content !== undefined && old_text === undefined && !append && list === undefined;
    const partial = old_text !== undefined || list !== undefined;
    if (!wholeBody && replace_all) throw Error("replace_all 仅用于整篇替换。");
    if (!wholeBody && !partial && !append && base_version !== undefined) throw Error("base_version 用于替换正文。");
    let receipt;
    if (title !== undefined) {
      const name = fileName(title);
      if (name !== n.title) update.title = name;
    }
    const oldParent = n.parent || "";
    const destination = parent_id === undefined ? oldParent : parentKey(parent_id, all);
    if (destination !== oldParent) {
      let parent = destination;
      const seen = new Set([n.id]);
      while (parent) {
        if (seen.has(parent)) throw Error("文件不能移到自身或后代之下");
        seen.add(parent);
        const ancestor = all.find((f) => f.id === parent);
        if (!ancestor) throw Error("父文件不存在");
        parent = ancestor.parent;
      }
      update.parent = destination;
    }
    const pathChanged = update.title !== undefined || update.parent !== undefined;
    if (pathChanged) {
      const moved = { ...n, ...update };
      if (all.some(f => f.id !== n.id && sameFileSlot(f, moved)))
        throw Error("目标位置有同名文件");
    }
    if (
      content !== undefined ||
      old_text !== undefined ||
      list !== undefined
    ) {
      if (fileType === onlineFileTypes.spreadsheet) throw Error("修改工作簿请用 edit_online_table：零散单元格用 set_cells，连续区域用 fill_range。");
      if (fileType === onlineFileTypes.canvas)
        throw Error("编辑画布图元请使用 draw_online_canvas");
      if ((!richDocument && fileType !== onlineFileTypes.html) || (content === undefined && list === undefined))
        throw Error("该类型不支持此正文操作");
      const body = n.html || "";
      if (wholeBody && (replace_all !== true || !base_version))
        throw Error("局部替换请传 list 或 old_text。整篇替换需先用 read_online_file 读取目标，再传 replace_all:true、base_version（读取结果的 content_version）和完整 content");
      if (base_version !== undefined && base_version !== contentVersion(body))
        throw Error("正文版本不匹配，请用 read_online_file 重读目标片段，基于最新内容修订后使用新的 content_version 作为 base_version");
      const edits = list
        ? textEditOperations(list)
        : [{ content, oldText: old_text, append }];
      let edited;
      try { edited = editSourceBody(n.id, body, edits); }
      catch (error) {
        if (error.code === "ambiguous_text" && richDocument && /<table\b/i.test(body))
          error.message += "\n按表或列统一修改时，请用 read_online_file({id,view:'tables'}) 取得表号，再用 edit_online_table 按范围批量处理。";
        throw error;
      }
      const after = edited.content;
      if (after !== body) {
        const original = images ? images.restoreHtml(after) : after;
        checkOnlineFileSize(original);
        if (richDocument) checkDocumentBody?.(body, after, partial ? edited.matches : []);
        update.html = original;
        const projected = images ? images.projectHtml(original) : after;
        receipt = { content_version: contentVersion(projected), length: projected.length,
          ...(partial && changedSourceRanges(body, after, edited.matches, projected === after)) };
      }
    }
    if (!Object.keys(update).length) {
      if ([title, parent_id, content, list].every(value => value === undefined))
        throw Error("请提供要修改的内容");
      return "文件无变化 " + n.id + "。本次操作没有产生新修改。";
    }
    if (n.id === currentId && current && update.html !== undefined) {
      await current.write(update.html);
      delete update.html;
    }
    if (Object.keys(update).length) recordUpdate(n, update);
    const currentState = n.id === currentId && current?.read();
    const pending = entries.some(f => f.id === n.id) || changes.some(c => c.id === n.id) ||
      (currentState && (currentState.html !== currentBaseHtml || currentState.drawing));
    if (!pending) return "文件已恢复原状 " + n.id + "，没有待提交的修改。";
    return receipt ? { id: n.id, status: "已登记修改", ...receipt } : "已登记修改 " + n.id;
  }

  function editWorkbook(node, baseVersion, operations, checks = {}, imports) {
    const { result, update } = prepareWorkbook(node, baseVersion, operations, checks, imports);
    if (update) recordUpdate(node, update);
    return result;
  }
  function prepareWorkbook(node, baseVersion, operations, checks, imports) {
    const book = node.workbook ?? createWorkbook();
    const original = JSON.stringify(book);
    if (contentVersion(original) !== baseVersion)
      throw Error("工作簿版本已变化，请按文件 ID 重新读取后操作");
    const reports = [];
    const updates = operations.map(op => op.op === "set_cells"
      ? {...op, cells:op.cells.map(({cell, ...content}) => ({...content, address:cell}))}
      : op);
    const resolved = new Map(), written = new WeakSet();
    let verifySort;
    function resolveCells(snapshot, op, remaining) {
      let cells;
      if (op.op === "import_file") {
        cells = importWorkbookCells(snapshot, op, imports?.get(op), reports);
      } else if (op.op === "sort_range") {
        const sorted = sortedValues(snapshot, op, remaining, reports);
        cells = sorted.cells;
        if (op === updates.at(-1)) verifySort = sorted.verify;
      } else {
        cells = copyValues(snapshot, op, remaining, id => id === node.id ? { workbook: snapshot } : target(id), reports);
      }
      resolved.set(op, cells.length ? [{ op: "set_cells", sheet: op.sheet, cells }] : []);
      return cells;
    }
    const next = applyWorkbookOperations(book, updates, (snapshot, op) => {
      const cells = querySheetCells({ ...node, workbook: snapshot }, op, reports, target);
      resolved.set(op, [{ op: "add_sheet", name: op.name },
        ...(cells.length ? [{ op: "set_cells", sheet: op.name, cells }] : [])]);
      return cells;
    }, { writtenFormulas: written, resolveCells });
    const { receipt, describe } = calculationReceipt(next, checks, { previous: book, written });
    verifySort?.(describe);
    const content = JSON.stringify(next);
    const last = operations.at(-1);
    const result = {
      id: node.id,
      status: original === content ? "工作簿无变化" : "已登记工作簿修改",
      content_version: contentVersion(content),
      ...receipt,
      ...(reports.length && {reports}),
    };
    if (!receipt.results && (last.op === "set_cells" || last.op === "fill_range")) {
      const sheet = workbookSheet(next, last.sheet);
      result.sheet = sheet.id;
      if (last.op === "fill_range") result.range = last.range;
      const addresses = last.op === "fill_range"
        ? [...new Set(last.range.replaceAll("$", "").toUpperCase().split(":"))]
        : last.cells.slice(0, 24).map(entry => entry.cell);
      result.sample = addresses.map(address => {
        const result = { address, ...describe(sheet.id, address) };
        for (const field of ["value", "formula", "display"]) {
          if (typeof result[field] === "string" && result[field].length > 600) {
            result[field] = result[field].slice(0, 600);
            result.truncated = true;
          }
        }
        return result;
      });
    }
    if (operations.some(item => item.op.endsWith("_sheet")))
      result.sheets = next.sheets.map(({ id, name }) => ({ id, name }));
    if (receipt.results && Buffer.byteLength(JSON.stringify(result)) > 48000)
      throw Error("回执过长，请减少 return_ranges。整批已回滚。");
    if (original !== content) {
      const update = { workbook: next };
      // A new file starts from createWorkbook(). Keep a full snapshot only for older
      // resumed drafts whose previous edits were not recorded as operations.
      const newFile = entries.some(file => file.id === node.id);
      if (node.workbookEdit || (!node.base?.workbook && (!newFile || original === JSON.stringify(createWorkbook())))) {
        const batch = updates.flatMap(op => resolved.get(op) ?? [op]);
        update.workbookEdit = { baseVersion: node.workbookEdit?.baseVersion ?? baseVersion,
          version: result.content_version, batches: [...(node.workbookEdit?.batches ?? []), batch] };
      }
      return { result, update };
    }
    return { result };
  }
  return {
    get entries() { return entries; },
    get deliveryFiles() { return entries.map(workbookDeliveryChange); },
    get changes() { return changes; },
    get deliveryChanges() { return changes.map(workbookDeliveryChange); },
    effective, target, source, readTarget, readImportFile, saveDrawing, read, list, create, editWorkbook, transaction,
    edit: args => applyEdit(args, preserveDocumentTables),
    async saveDocumentHtml(id, base_version, content) {
      const result = await applyEdit({ id, base_version, content, replace_all: true });
      return typeof result === "string" ? result : result.status + " " + id;
    },
  };
}
