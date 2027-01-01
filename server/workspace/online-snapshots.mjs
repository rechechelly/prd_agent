import { boardType } from "../../shared/workspace-files.mjs";
import { createWorkbook } from "../../shared/workbook.mjs";
import { contentVersion } from "./online-files.mjs";
import { projectImages } from "./online-images.mjs";
import { effectiveCanvas } from "./canvas-tools.mjs";
import { recordSnapshots } from "./fork-snapshots.mjs";

// Only IDs from the resolved workspace reach this point. Legacy IDs may contain
// punctuation or differ only in case on a case-insensitive filesystem.
function snapshotName({ id, version, file }, node, selection) {
  const key = /^[a-z0-9][a-z0-9_-]{0,110}$/.test(id) ? id : "id." + contentVersion(id);
  if (version !== undefined) return key + ".v" + version + "." + file + ".html";
  if (selection) return key + (selection.cells ? ".selection.json" : ".selection.html");
  if (node.type === "表格") return key + ".workbook.json";
  return key + (boardType(node.type) ? ".canvas.json" : ".html");
}

// Rebuild each task view from the effective workspace and authorized references.
export function onlineSnapshots(online, workspace, scope, selections) {
  const mounted = new Map();

  async function expose({ id, version, file }) {
    const ref = version === undefined ? { id } : { id, version, file };
    const node = workspace.source(ref);
    if (node.type === "文件夹") return {};
    const selection = version === undefined && scope?.fileId === id ? scope : undefined;
    const name = snapshotName(ref, node, selection);
    const previous = mounted.get(name);
    const workbook = node.type === "表格";
    const canvas = boardType(node.type);
    const source = workbook ? node.workbook : canvas ? node.scene : node.html;
    if (previous && previous.source === source && previous.drawing === node.drawing)
      return previous.info;
    let body, revision, projectedSource;
    if (workbook) body = JSON.stringify(node.workbook ?? createWorkbook());
    else if (canvas) body = JSON.stringify({ elements: [...effectiveCanvas(node).values()] });
    else {
      const projected = (workspace.projectHtml ?? projectImages)(node.html || "");
      await workspace.flushImages?.();
      body = selection ? selection.read(projected) : projected;
      if (selection) revision = contentVersion(projected);
      else if (projected !== node.html) projectedSource = node.html;
    }
    const digest = contentVersion(body);
    const alias = !scope && version === undefined && selections?.get(id);
    let path, fragment;
    try {
      path = await online.put(name, body, digest);
      if (alias) {
        const key = snapshotName(ref, node, alias.selection);
        if (alias.digest === (projectedSource === undefined ? digest : contentVersion(projectedSource))) {
          await online.put(key, await alias.read(), alias.selection.digest);
          fragment = alias.selection;
        } else if (previous?.selection) await online.remove(key);
      }
    } catch {
      // A storage failure must not turn a committed edit into a retry (e.g.
      // inserting the same rows twice). Withdraw the previous path instead.
      mounted.delete(name);
      await online.remove(name).catch(() => {});
      return { content_version: revision ?? digest,
        path_warning: "Read-only snapshot unavailable. Do not repeat a committed edit." };
    }
    const info = { path, content_version: revision ?? digest, ...(selection && { path_scope: "selection" }) };
    mounted.set(name, { ref, info, digest, source, projectedSource, selection: fragment, drawing: node.drawing });
    return info;
  }

  async function prepare(id, references, previous = []) {
    const current = await expose({ id });
    for (const ref of references) {
      if (ref.kind !== "sheet_range" && ref.kind !== "file" && !(scope && ref.id === scope.fileId)) continue;
      if (ref.type === "文件夹") continue;
      const input = ref.kind === "file" && ref.version !== undefined ? ref : { id:ref.id };
      if (workspace.files && input.version === undefined) {
        const info = await workspace.files.get(input.id);
        ref.path = info.path;
        if (info.recovery_path) ref.recovery_path = info.recovery_path;
      } else Object.assign(ref, await expose(input));
    }
    for (const input of previous) {
      // A secondary file may have disappeared while paused.
      try { workspace.readTarget(input); } catch { continue; }
      await expose(input);
    }
    return current;
  }

  async function receipt(input, result) {
    const id = input.id ?? input.document_id ?? result.id;
    const info = await expose({ id, version: input.version, file: input.file });
    if (!info.path && !info.path_warning) return result;
    return typeof result === "string" ? { id, status: result, ...info } : { ...result, ...info };
  }

  return {
    prepare, receipt, expose,
    references: () => [...mounted.values()].map(item => item.ref),
    record: (identity, entry, completed = true) => recordSnapshots(identity, entry, mounted, workspace, completed),
  };
}
