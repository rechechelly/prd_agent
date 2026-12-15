import { boardType } from "../../shared/workspace-files.mjs";
import { createWorkbook } from "../../shared/workbook.mjs";
import { contentVersion } from "./online-files.mjs";
import { maskImages } from "./online-images.mjs";
import { effectiveCanvas } from "./canvas-tools.mjs";

// Only IDs from the resolved workspace reach this point. Legacy IDs may contain
// punctuation or differ only in case on a case-insensitive filesystem.
function snapshotName({ id, version, file }, node, selection) {
  const key = /^[a-z0-9][a-z0-9_-]{0,110}$/.test(id) ? id : "id." + contentVersion(id);
  if (version !== undefined) return key + ".v" + version + "." + file + ".html";
  if (selection) return key + (selection.cells ? ".selection.json" : ".selection.html");
  if (node.type === "表格") return key + ".workbook.json";
  return key + (boardType(node.type) ? ".canvas.json" : ".html");
}

// The session cache is a projection, never a source for edits or recovery.
// Rebuild the task's read-only view from the current workspace and Pi checkpoint.
export function onlineSnapshots(online, workspace, scope) {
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
    let body, revision;
    if (workbook) body = JSON.stringify(node.workbook ?? createWorkbook());
    else if (canvas) body = JSON.stringify({ elements: [...effectiveCanvas(node).values()] });
    else {
      // Bash can render the real embedded images. Online edits use the version
      // of the projected HTML (image IDs) that the model actually receives.
      const projected = maskImages(node.html || "");
      body = selection ? selection.read(projected) : node.html || "";
      if (selection || projected !== body) revision = contentVersion(projected);
    }
    const digest = contentVersion(body);
    let path;
    try {
      path = await online.put(name, body, digest);
    } catch {
      // A storage failure must not turn a committed edit into a retry (e.g.
      // inserting the same rows twice). Withdraw the previous path instead.
      mounted.delete(name);
      await online.remove(name).catch(() => {});
      return { content_version: revision ?? digest,
        path_warning: "Snapshot unavailable. Ignore previous paths. Use read_online_file for this version. Do not repeat the edit." };
    }
    const info = { path, content_version: revision ?? digest, ...(selection && { path_scope: "selection" }) };
    mounted.set(name, { ref, info, source, drawing: node.drawing });
    return info;
  }

  async function prepare(id, references, previous = []) {
    const current = await expose({ id });
    for (const ref of references) {
      const input = ref.kind === "sheet_range" || (scope && ref.id === scope.fileId)
        ? { id: ref.id } : ref.read_online_file;
      if (input) Object.assign(ref, await expose(input));
    }
    for (const input of previous) {
      // Restore image IDs read by the previous attempt. A secondary file may
      // have disappeared while paused.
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

  return { prepare, receipt, references: () => [...mounted.values()].map(item => item.ref) };
}
