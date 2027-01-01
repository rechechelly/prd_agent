import fs from "node:fs/promises";
import path from "node:path";
import { sessionCache } from "../runtime/session-online.mjs";
import { contentVersion } from "./online-files.mjs";
import { effectiveCanvas } from "./canvas-tools.mjs";
import { boardType } from "../../shared/workspace-files.mjs";
import { createWorkbook } from "../../shared/workbook.mjs";

const history = identity => path.join(sessionCache(identity), ".turns");
const manifest = (root, entry) => path.join(root, entry + ".json");
const blob = (root, digest) => {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error("无效的草稿版本");
  return path.join(root, digest);
};

async function readIndex(file) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function publish(target, body, mode = 0o600) {
  await fs.writeFile(target + ".tmp", body, { mode });
  await fs.rename(target + ".tmp", target);
}

// Each chat owns a link to its immutable bytes. Updating a draft replaces
// the link in the task view, leaving earlier turns and sibling chats untouched.
async function pin(file, target) {
  try { await fs.link(file, target); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
}

async function store(root, text) {
  const digest = contentVersion(text);
  const target = blob(root, digest);
  try { await fs.access(target); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    await publish(target, text, 0o400);
  }
  return digest;
}

async function load(root, digest) {
  const text = await fs.readFile(blob(root, digest), "utf8");
  if (contentVersion(text) !== digest) throw Error("分支草稿与记录版本不一致");
  return text;
}

function bodyOf(node) {
  if (node.type === "表格") return JSON.stringify(node.workbook ?? createWorkbook());
  if (boardType(node.type)) return JSON.stringify({ elements: [...effectiveCanvas(node).values()] });
  return node.html || "";
}

export async function recordSnapshots(identity, entry, mounted, workspace, completed) {
  if (!Number.isSafeInteger(entry)) return;
  const root = history(identity), files = [];
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  for (const [name, {ref, digest, info, selection, projectedSource}] of mounted) {
    await pin(path.join(sessionCache(identity), name, digest), blob(root, digest));
    if (ref.version !== undefined) {
      files.push({ ...ref, digest });
      continue;
    }
    const node = workspace.source(ref);
    // New submissions enter review on an empty file. Pin that same base so
    // forking before Keep still carries the submitted body into the branch.
    const base = workspace.original(ref.id) ?? (workspace.files && {
      type:node.type, html:node.type === "文档" ? "<p></p>" : "",
    });
    const item = { id: ref.id, type: node.type, digest };
    // Keep the original revision for branches of older inline-image documents.
    if (projectedSource !== undefined) item.digest = await store(root, projectedSource);
    if (info.path_scope) {
      // Only the fragment is exposed during a scoped task. Keep its full
      // parent revision host-side for subsequent unrestricted forks.
      item.selection = { digest, cells: name.endsWith(".json") };
      item.digest = await store(root, bodyOf(node));
    } else if (selection) item.selection = selection;
    if (base && (node.html !== base.html || node.workbook !== base.workbook || node.drawing)) {
      item.base = node.workbookEdit?.baseVersion ?? contentVersion(bodyOf(base));
      const patch = node.workbookEdit || node.drawing;
      if (patch) item.patch = await store(root, JSON.stringify(patch));
    }
    files.push(item);
  }
  await publish(manifest(root, entry), JSON.stringify(files));
  if (!completed) return;
  // A new review (including a revert) supersedes the inherited version.
  // Only an unchanged draft remains active after this turn.
  const index = manifest(root, "fork");
  const inherited = await readIndex(index);
  if (!inherited) return;
  const versions = new Map(files.filter(f => f.version === undefined).map(f => [f.id, f.digest]));
  let changed = false;
  for (const item of inherited) {
    if (item.version !== undefined || !versions.has(item.id) || versions.get(item.id) === item.digest) continue;
    delete item.base;
    delete item.patch;
    delete item.selection;
    item.digest = versions.get(item.id);
    changed = true;
  }
  if (changed) await publish(index, JSON.stringify(inherited));
}

// Copy only the visible prefix. Pi renumbers entries when importing a branch.
export async function forkSnapshots(parent, branch, ids, cutoff) {
  const src = history(parent), dst = history(branch);
  const available = new Set(await fs.readdir(src).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  }));
  await fs.mkdir(dst, { recursive: true, mode: 0o700 });
  const copied = new Set(), visible = new Map();
  for (const [from, to] of ids) {
    if (from > cutoff || !available.has(from + ".json")) continue;
    const files = await readIndex(manifest(src, from));
    for (const item of files) {
      visible.set(JSON.stringify([item.id, item.version, item.file]), item);
      for (const digest of [item.digest, item.selection?.digest, item.patch]) {
        if (!digest || copied.has(digest)) continue;
        await pin(blob(src, digest), blob(dst, digest));
        copied.add(digest);
      }
    }
    await fs.link(manifest(src, from), manifest(dst, to));
  }
  await fs.writeFile(manifest(dst, "fork"), JSON.stringify([...visible.values()]), { flag: "wx", mode: 0o600 });
}

export async function forkDrafts(identity, docs) {
  const root = history(identity), drafts = new Map(), refs = [], selections = new Map();
  const files = await readIndex(manifest(root, "fork"));
  for (const item of files || []) {
    const node = docs.find(doc => doc.id === item.id);
    if (node && item.version !== undefined) {
      refs.push({ id: item.id, version: item.version, file: item.file });
      continue;
    }
    if (!node || node.type !== item.type) continue;
    refs.push({ id: item.id });
    // Manual edits and accepted reviews take precedence over inherited drafts.
    if (item.base && item.base !== item.digest && contentVersion(bodyOf(node)) === item.base) {
      const body = await load(root, item.digest);
      const patch = item.patch && JSON.parse(await load(root, item.patch));
      if (node.type === "表格") drafts.set(node.id, { workbook: JSON.parse(body), workbookEdit: patch });
      else if (boardType(node.type)) drafts.set(node.id, { drawing: patch });
      else drafts.set(node.id, { html: body });
    }
    if (item.selection) selections.set(item.id, {
      digest: item.digest, selection: item.selection, read: () => load(root, item.selection.digest),
    });
  }
  return { drafts, refs, selections };
}
