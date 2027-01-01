import { createHash, randomUUID } from "node:crypto";
import { db, fault, transaction } from "../storage.mjs";
import { migrateDirectory } from "../../shared/migrate-directory.mjs";
import { migrateExternalReviews } from "./migrate-reviews.mjs";
import { DEFAULT_CONTEXT_WINDOW, isContextWindow, relatedFiles, reviewChatIds } from "../../shared/chat-sessions.mjs";
import { forkSession } from "../agent/branches.mjs";
import { removeTranscript } from "../agent/queue.mjs";
import { chatStorageId, sessionStore } from "../agent/history.mjs";
import { directoryExpansion } from "./directory-view.mjs";
import { createWorkbook, validateWorkbook } from "../../shared/workbook.mjs";
import { workbookReviewParts } from "../../shared/workbook-review-parts.mjs";
import { replayWorkbookEdit } from "../../shared/workbook-review.mjs";
import { pendingWorkbookEdit } from "./generation-log.mjs";

export const filesOf = w => [...(w?.docs || []), ...(w?.folders || [])];
// New files have stable review IDs, but only enter the saved directory on Keep.
// The directory UI can see every proposal. Agents only see their own new files.
export function reviewFilesOf(w, chatId) {
  return [...filesOf(w), ...(w?.pendingFiles || []).filter(f => chatId === undefined || f.pendingCreate === chatId)];
}
let cached;
export function workspaceRow() {
  if (cached) return cached;
  const row = db.prepare("SELECT revision,body FROM state WHERE id=1").get();
  cached = { revision: row?.revision || 0, data: row ? JSON.parse(row.body) : null };
  return cached;
}
export function replaceWorkspace(revision, data) {
  db.prepare("INSERT OR REPLACE INTO state VALUES(1,?,?)").run(revision, JSON.stringify(data));
}
export function invalidateWorkspace() { cached = undefined; }

export function migrateWorkspace() {
  const { revision, data } = workspaceRow();
  if (!data || Array.isArray(data.chats)) return;
  migrateDirectory(data.docs, data.folders);
  data.chats = [];
  for (const file of filesOf(data)) {
    file.key = randomUUID();
    migrateExternalReviews(file);
    for (const old of file.chatSessions || (file.messages?.length ? [{ id: "legacy", messages: file.messages }] : [])) {
      const messages = old.messages || [];
      for (const m of messages) {
        m.fileId = file.id;
        if (m.refs?.length && (m.answerEntry || m.toolCalls?.length)) m.written = m.refs;
      }
      data.chats.push({ ...old, id: randomUUID(), sourceId: file.id, storeDoc: chatStorageId(file),
        storeChat: old.id, messages, updatedAt: old.updatedAt || messages.at(-1)?.createdAt || 0 });
    }
    delete file.chatSessions;
    delete file.selectedChat;
    delete file.messages;
  }
  transaction(() => replaceWorkspace(revision + 1, data));
  invalidateWorkspace();
}

// A directory deletion must also detect edits to a body the client never opened.
const versions = new WeakMap();
function hiddenVersion(record, fields) {
  if (!versions.has(record)) {
    const hidden = Object.fromEntries(Object.entries(record).filter(([key]) => !Object.hasOwn(fields, key)));
    versions.set(record, createHash("sha256").update(JSON.stringify(hidden)).digest("base64url"));
  }
  return versions.get(record);
}
function snapshotRecord(record, fields, full) {
  const recordVersion = hiddenVersion(record, fields);
  return full ? { ...record, recordVersion } : { ...fields, recordVersion, deferred: true };
}
export function workspaceIndex(data, fileIds = new Set(), chatIds = new Set()) {
  if (!data) return null;
  function file(record) {
    const { id, key, title, type, parent, position, origin, pendingCreate, pendingDelete } = record;
    const snapshot = snapshotRecord(record, { id, key, title, type, parent, position, origin, pendingCreate, pendingDelete }, fileIds.has(id));
    if (snapshot.deferred && record.externalReviews) snapshot.reviewChatIds = reviewChatIds(record);
    return snapshot;
  }
  function chat(record) {
    const { id, updatedAt, lastAskedAt } = record;
    const linked = relatedFiles(record);
    return snapshotRecord(record, { id, fileIds: linked, updatedAt, lastAskedAt },
      chatIds.has(id) || linked.some(fileId => fileIds.has(fileId)));
  }
  const pending = data.pendingFiles || [];
  return { directoryExpansion: directoryExpansion(), completionEnabled: data.completionEnabled,
    docs: [...data.docs, ...pending.filter(f => f.type !== "文件夹")].map(file),
    folders: [...data.folders, ...pending.filter(f => f.type === "文件夹")].map(file), chats: data.chats.map(chat) };
}
export function fileDetail(data, id) {
  const file = reviewFilesOf(data).find(f => f.id === id);
  if (!file) fault("文件不存在", 404);
  return { file, chats: data.chats.filter(s => relatedFiles(s).includes(id)) };
}

// A directory rename/move can update a record whose body was never loaded.
export function expandWorkspace(input, previous) {
  if (!Array.isArray(input?.docs) || !Array.isArray(input.folders) || !Array.isArray(input.chats))
    fault("工作台版本已更新，请刷新后继续", 409);
  const oldFiles = new Map(reviewFilesOf(previous).map(f => [f.id, f]));
  const oldChats = new Map((previous?.chats || []).map(s => [s.id, s]));
  const seen = new Set(), keys = new Set();
  function expand(file) {
    if (!file || typeof file.id !== "string" || !file.id || seen.has(file.id)) fault("文件编号无效或重复");
    seen.add(file.id);
    const prior = oldFiles.get(file.id);
    if (file.deferred) {
      if (!prior) fault("文件已变更，请刷新", 409);
      file = { ...prior, title: file.title, parent: file.parent, position: file.position };
    } else if (file.type === "表格" && Object.hasOwn(file, "workbookSource")) {
      const { workbookSource: source, workbookReviewParts: parts, ...metadata } = file;
      if (file.workbook || ((source === "saved" || prior) && !prior?.workbook)) fault("找不到要保存的原工作簿", 409);
      let workbook = prior?.workbook ?? createWorkbook();
      if (source !== "saved") {
        if (typeof source !== "string" || !/^[a-f0-9]{64}$/.test(source))
          fault("工作簿建议版本无效");
        const edit = prior?.externalReviews?.find(r => r.workbookEdit?.version === source)?.workbookEdit ??
          pendingWorkbookEdit(file, source);
        const digest = book => createHash("sha256").update(JSON.stringify(book)).digest("hex");
        if (!edit || digest(workbook) !== edit.baseVersion) fault("工作簿版本已变化，无法采用此建议", 409);
        const base = workbook;
        workbook = replayWorkbookEdit(base, edit);
        if (digest(workbook) !== source) fault("工作簿建议与保存版本不一致", 409);
        if (parts) {
          if (typeof parts.keep !== "boolean" || !parts.choices || Array.isArray(parts.choices) ||
              typeof parts.choices !== "object" || Object.values(parts.choices).some(v => v !== "keep" && v !== "undo"))
            fault("工作簿逐处审阅记录无效");
          workbook = workbookReviewParts(base, workbook, edit).materialize(parts.choices, parts.keep);
          validateWorkbook(workbook);
        }
      }
      file = { ...metadata, workbook };
    } else if (file.type === "表格") {
      try { validateWorkbook(file.workbook); }
      catch (error) { fault(error.message); }
    }
    const key = prior?.key || (/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(file.id) ? file.id : randomUUID());
    if (keys.has(key)) fault("文件地址重复");
    keys.add(key);
    const { recordVersion, reviewChatIds: summary, ...body } = file;
    return { ...body, key };
  }
  const chatIds = new Set();
  const chats = input.chats.map(s => {
    if (!s || typeof s.id !== "string" || !s.id || chatIds.has(s.id)) fault("会话编号无效或重复");
    chatIds.add(s.id);
    if (s.deferred && !oldChats.has(s.id)) fault("会话已变更，请刷新", 409);
    if (s.deferred) return oldChats.get(s.id);
    const prior = oldChats.get(s.id);
    if (!Array.isArray(s.messages) || typeof s.sourceId !== "string" ||
        prior && prior.sourceId !== s.sourceId) fault("会话数据无效");
    const contextWindow = s.contextWindow === undefined ? prior?.contextWindow ?? DEFAULT_CONTEXT_WINDOW : s.contextWindow;
    if (!isContextWindow(contextWindow)) fault("会话上下文窗口必须是至少 32,000 的正整数");
    const { recordVersion, ...body } = s;
    return { ...body, contextWindow, storeDoc: prior?.storeDoc, storeChat: prior?.storeChat };
  });
  const pendingFiles = [];
  function include(file) {
    if (file.pendingDelete && !chatIds.has(file.pendingDelete)) delete file.pendingDelete;
    if (!file.pendingCreate) return true;
    if (chatIds.has(file.pendingCreate)) pendingFiles.push(file);
    return false;
  }
  const docs = input.docs.map(expand).filter(include), folders = input.folders.map(expand).filter(include);
  const saved = [...docs, ...folders];
  validateParents(saved);
  if (pendingFiles.length) validateParents([...saved, ...pendingFiles]);
  return { completionEnabled: input.completionEnabled, docs, folders, chats,
    ...(pendingFiles.length && {pendingFiles}) };
}

function validateParents(files) {
  const parents = new Map(files.map(file => [file.id, file.parent ?? ""]));
  const verified = new Set([""]);
  for (const file of files) {
    const path = new Set();
    let id = file.id;
    while (!verified.has(id)) {
      if (path.has(id)) fault("目录层级不能循环引用");
      if (!parents.has(id)) fault("目录的父节点不存在");
      path.add(id);
      id = parents.get(id);
    }
    for (const member of path) verified.add(member);
  }
}

export async function branchWorkspace(input) {
  const read = () => {
    const row = workspaceRow();
    if (input.revision !== row.revision) fault("工作区已更新，请刷新后再创建分支", 409, "workspace_revision");
    return row.data;
  };
  const data = read();
  const session = data?.chats.find(s => s.id === input.chatId && relatedFiles(s).includes(input.doc));
  if (!session) fault("会话不存在", 404);
  const branch = await forkSession(session, input.index, input.role, input.entry, input.doc);
  const revision = input.revision + 1;
  try {
    transaction(() => {
      const current = read();
      replaceWorkspace(revision, { ...current, chats: [...current.chats, branch] });
    });
    invalidateWorkspace();
    return { revision, branch };
  } catch (error) {
    await removeTranscript(sessionStore(branch));
    throw error;
  }
}
