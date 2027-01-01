import { createHash, randomUUID } from "node:crypto";
import { onlineFileTypes, onlineFileTypeKey, sameFileSlot, storedDocumentType } from "../../shared/workspace-files.mjs";
import { resolveFile } from "../../shared/assistant-context.mjs";
import { createWorkbook } from "../../shared/workbook.mjs";
import { workbookDeliveryChange } from "../../shared/workbook-review.mjs";
import { sceneVersion } from "../../shared/canvas-model.mjs";

export function checkOnlineFileSize(content) {
  const size = typeof content === "number" ? content : Buffer.byteLength(content);
  if (size > 12_000_000) throw Error("单文件超过 12 MB");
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
  const parent = nodes.find(node => node.id === id);
  if (!parent)
    throw Error("父节点不存在，请用 list_online_files({parent_id:null}) 核对 ID");
  if (parent.pendingDelete || parent.delete) throw Error("The destination has a pending deletion.");
  return id;
}

function keepNetChange(change) {
  // A field restored to its original value must not conflict with subsequent user edits.
  for (const field of ["title", "parent"]) {
    if (change[field] === change.base[field]) delete change[field];
  }
  if (change.html !== undefined && change.html === change.base.html) delete change.html;
  if (change.html === undefined) delete change.base.html;
  if (!change.workbookEdit) delete change.workbookEdit;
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
export function onlineWorkspace(nodes, currentId, current, { entries = [], changes = [], images, readImportFile, drafts } = {}) {
  changes = changes.filter(keepNetChange);
  function projectNode(node) {
    if (!images || !node.html) return node;
    const imageUrls = new Set();
    const html = images.projectHtml(node.html, id => imageUrls.add(id));
    return imageUrls.size || html !== node.html ? { ...node, html, imageUrls } : node;
  }
  // A single submission publishes its content and metadata together after validation.
  async function transaction(apply) {
    const pending = {};
    const batchDrafts = drafts && new Map(drafts);
    const draft = onlineWorkspace(nodes, currentId, current && {
      read: () => ({ ...current.read(), ...pending }),
      write: html => { pending.html = html; },
      ...(current.writeDrawing && { writeDrawing: drawing => { pending.drawing = drawing; } }),
    }, {
      images, readImportFile, drafts: batchDrafts,
      entries: entries.map(entry => ({ ...entry })),
      changes: changes.map(change => ({ ...change, base: { ...change.base } })),
    });
    const rollback = [];
    draft.onRollback = fn => rollback.push(fn);
    try {
      const result = await apply(draft);
      if (Object.hasOwn(pending, "html")) await current.write(pending.html);
      if (Object.hasOwn(pending, "drawing")) current.writeDrawing(pending.drawing);
      entries = draft.entries;
      changes = draft.changes;
      drafts = batchDrafts;
      return result;
    } catch (error) {
      await Promise.allSettled(rollback.map(fn => fn()));
      throw error;
    }
  }
  function effective() {
    return [...nodes, ...entries].map((n) => ({
      ...n,
      ...drafts?.get(n.id),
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
    // A revert can remove the net change entirely. Don't let the inherited
    // value resurface underneath it, even when the restored value is empty.
    if (update.html !== undefined || update.workbook || Object.hasOwn(update, "drawing")) drafts?.delete(node.id);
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

  // A checked-out XLSX is already validated as a complete workbook. Discard
  // any older operation log: replaying it would mask the new materialization.
  function saveWorkbook(node, workbook) {
    if (node.type !== onlineFileTypes.spreadsheet) throw Error("Expected a workbook");
    recordUpdate(node, { workbook, workbookEdit: undefined });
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

  function list({ parent_id = null, offset = 0, limit = 100 }) {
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
        type: onlineFileTypeKey(node.type),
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

  function checkedMarkup(html) {
    checkOnlineFileSize(html);
    return html;
  }

  function create({title, type, parent_id, content}) {
    if (!Object.hasOwn(onlineFileTypes, type)) throw Error("Unsupported file type");
    const all = effective();
    const item = {id: randomUUID(), title:fileName(title), parent:parentKey(parent_id, all), type:onlineFileTypes[type]};
    const duplicate = all.find(n => sameFileSlot(n, item));
    if (duplicate)
      throw Error("同名文件已存在（ID " + duplicate.id + "）。请使用这个 ID 获取并编辑已有文件，或更换名称。");
    if (type === "html" || type === "document") item.html = checkedMarkup(content);
    if (type === "spreadsheet") item.workbook = createWorkbook();
    entries.push(item);
    return item;
  }

  function proposeDeletion(id) {
    const node = rawTarget(id);
    if (node.type === "文件夹" || node.pendingCreate || !nodes.some(f => f.id === id))
      throw Error("Only an existing saved file can be proposed for deletion.");
    if (effective().some(f => f.parent === id))
      throw Error("This file has children. A single-file deletion cannot remove them.");
    if (node.pendingDelete || node.delete || changes.some(c => c.id === id) || drafts?.has(id) ||
        node.externalReviews?.some(r => !r.resolved))
      throw Error("This file already has pending changes. Finish its review first.");
    recordUpdate(node, {delete:true});
  }
  function move({id, title, parent_id}) {
    const n = rawTarget(id), all = effective(), update = {};
    if (title !== undefined) {
      const name = fileName(title);
      if (name !== n.title) update.title = name;
    }
    const oldParent = n.parent || "";
    if (parent_id && nodes.some(f => f.id === id && !f.pendingCreate) &&
        (!nodes.some(f => f.id === parent_id && !f.pendingCreate)))
      throw Error("A saved file cannot be moved into a pending new file.");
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
    if (pathChanged) recordUpdate(n, update);
  }

  async function saveDocumentHtml(id, baseVersion, content) {
    const node = target(id);
    if (!["文档","交互 HTML"].includes(storedDocumentType(node.type)))
      throw Error("Expected a document or HTML prototype");
    if (baseVersion !== contentVersion(node.html || ""))
      throw Error("File changed while editing. Refresh the working file.");
    const html = checkedMarkup(content);
    if (id === currentId && current) await current.write(html);
    else recordUpdate(node, {html});
    return "已登记修改 " + id;
  }

  return {
    get entries() { return entries; },
    get deliveryFiles() { return entries.map(workbookDeliveryChange); },
    get changes() { return changes; },
    get deliveryChanges() { return changes.map(workbookDeliveryChange); },
    get inheritedIds() { return [...(drafts?.keys() ?? [])]; },
    original: id => nodes.find(node => node.id === id),
    effective, target, source, readTarget, readImportFile, list, create, move, proposeDeletion, saveDrawing, saveWorkbook, saveDocumentHtml, transaction,
    flushImages: images?.flush, projectHtml: images?.projectHtml,
  };
}
