import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { onlineFileTypes, onlineFileTypeKey, sameFileSlot } from "../../shared/workspace-files.mjs";
import { createWorkbook } from "../../shared/workbook.mjs";
import { workingFile } from "../runtime/file-tools.mjs";
import { contentVersion } from "./online-files.mjs";
import { canvasSource, readWorkingCanvas } from "./working-canvas.mjs";
import { workbookBytes, readWorkingWorkbook } from "./working-workbook.mjs";
import { workingMarkup } from "./working-markup.mjs";
import { renderDelivery } from "../render.mjs";
import { linkDocumentImages } from "../attachments/document-images.mjs";

const suffix = { document: ".doc.html", html: ".html", spreadsheet: ".xlsx", canvas: ".excalidraw" };
const fileType = node => onlineFileTypeKey(node.type);
function destination(id, type) {
  const key = /^[a-z0-9][a-z0-9_-]{0,110}$/.test(id) ? id : "id." + contentVersion(id);
  return "files/" + key + suffix[type];
}
function revision(node) {
  const type = fileType(node);
  const source = type === "spreadsheet" ? JSON.stringify(node.workbook ?? createWorkbook()) :
    type === "canvas" ? canvasSource(node) : node.html || "";
  return contentVersion(JSON.stringify([node.id, type, node.parent || "", node.title]) + "\n" + source +
    (node.pendingDelete || node.delete ? "\n[pending deletion]" : ""));
}
function markup(bytes) {
  const text = new TextDecoder("utf-8", {fatal:true}).decode(bytes);
  if (text.includes("\0")) throw Error("Expected a UTF-8 text file.");
  return text;
}
function localPath(file) {
  if (typeof file !== "string" || !file || path.isAbsolute(file) || /[\\\x00-\x1f]/.test(file) ||
      file.split("/").includes("..")) throw Error("Use a path relative to the working directory.");
  const key = path.normalize(file);
  if (key.startsWith(".") || key.startsWith("skills/")) throw Error("Use an ordinary working file.");
  return key;
}

// Only the host can change checkout identities and base revisions. Each worker
// edits a private copy. The shared Pi workspace queue serializes check + stage.
export function workingFiles(workspace, root, { opened = [], submitted = [], conflicts = [], liveFiles } = {}) {
  const openedIds = new Set(opened), clients = new Map();
  const touched = new Set(), commits = new Set(submitted);
  const unresolved = new Map(conflicts);
  const project = workspace.projectHtml ?? (html => html);
  function material(node) {
    const type = fileType(node);
    if (type === "spreadsheet") return workbookBytes(node.workbook);
    return Buffer.from(type === "canvas" ? canvasSource(node) : project(node.html ?? ""));
  }
  async function client(work) {
    if (clients.has(work)) return clients.get(work);
    const index = path.join(path.dirname(work), ".checkout-" + path.basename(work));
    const entries = await fs.readFile(index, "utf8").then(JSON.parse).catch(e => {
      if (e.code !== "ENOENT") throw e;
      return [];
    });
    const records = new Map(entries);
    const api = {
      records, bases:new Map(),
      async save(id, record) {
        const copy = new Map(records).set(id, record);
        const temp = index + "." + randomUUID();
        await fs.writeFile(temp, JSON.stringify([...copy]), { flag: "wx", mode: 0o600 });
        await fs.rename(temp, index);
        records.set(id, record);
      },
    };
    clients.set(work, api);
    return api;
  }

  // Only the conflicting files cross the worker boundary. They keep the
  // same relative names for the coordinator and the worker that needs them.
  async function keepRecovery(work, type, bytes) {
    const name = "recovery/" + randomUUID() + suffix[type];
    await workingFile(work, name, {data:bytes, expected:"missing"});
    if (work !== root) await workingFile(root, name, {data:bytes, expected:"missing"});
    return name;
  }

  async function get(id, work = root) {
    const node = workspace.source({id}), type = fileType(node);
    if (!Object.hasOwn(suffix,type)) throw Error("Use list_online_files for folders.");
    const target = {id, type, title:node.title, parent_id:node.parent || null};
    const account = await client(work), entry = account.records.get(id);
    const file = destination(id, type), base = revision(node);
    const { digest } = await workingFile(work, file, {digestOnly:true});
    const exists = digest !== "missing";
    const dirty = exists && digest !== entry?.digest;
    const outdated = entry?.base !== base || (["document","html"].includes(type) && !entry?.imageRefs);
    if (!exists || outdated) {
      const data = await material(node), latestDigest = contentVersion(data);
      // A simultaneous commit, a manual edit, or a later accepted review must
      // never silently erase local progress, even on an automatic refresh.
      if (dirty && digest !== latestDigest) {
        const local = await workingFile(work, file);
        if (local.digest !== digest) throw Error("File changed during refresh. Retry get_online_file.");
        target.recovery_path = await keepRecovery(work, type, local.data);
        target.notice = "Latest version loaded. Merge any needed changes from recovery_path.";
        const original = account.bases.get(id);
        if (original) {
          target.status = "version_conflict";
          target.base_path = await keepRecovery(work, type, await material(original));
          target.local_path = target.recovery_path;
          unresolved.set(path.basename(work) + "/" + id, {
            status:target.status, id, path:file, local_path:target.local_path, base_path:target.base_path,
          });
        }
      }
      if (digest !== latestDigest) await workingFile(work, file, {data, expected:digest});
      await account.save(id, {file, base, digest:latestDigest, imageRefs:true});
    } else if (dirty) target.status = "local_changes";
    account.bases.set(id, node);
    const {imageUrls} = workspace.readTarget({id});
    await workspace.flushImages?.();
    if (imageUrls?.size) {
      target.image_urls = [...imageUrls].slice(0,8);
      if (imageUrls.size > 8) target.image_count = imageUrls.size;
    }
    await workspace.snapshots?.expose({id});
    openedIds.add(id);
    if (work === root) touched.add(id);
    return {...target, path:file};
  }

  async function conflict(id, work) {
    const current = await get(id, work);
    const info = {status:"version_conflict", id, path:current.path};
    let action = "The working path now holds the latest draft. Check it before retrying.";
    if (current.recovery_path) {
      info.local_path = current.recovery_path;
      info.base_path = current.base_path;
      action += " Compare your local_path" + (info.base_path ? " against base_path" : "") +
        ", merge your changes into path without dropping peer edits, then resubmit.";
    }
    throw Object.assign(Error(action), { conflict:info });
  }

  async function commit(args, work = root, signal) {
    const {id, title, parent_id, type:requested, path:input} = args;
    const account = await client(work);
    const node = id && workspace.source({id});
    if (args.delete && (!id || [input,title,parent_id,requested].some(v => v !== undefined)))
      throw Error("A deletion proposal only takes id, delete:true and optional final_answer.");
    if (node?.pendingDelete || node?.delete) throw Error("This file is already pending deletion.");
    const type = node ? fileType(node) : requested;
    if (args.delete && type === "folder") throw Error("Deletion proposals are for saved files only, not folders.");
    if (node && requested && requested !== type) throw Error("Keep the online file type: " + type);
    if (!node && (!Object.hasOwn(onlineFileTypes, type) || !title?.trim() || parent_id === undefined))
      throw Error("New files need type, title and parent_id (null at the root).");
    const entry = node && account.records.get(id);
    if (node && type !== "folder" && !entry) throw Error("Call get_online_file with the full id first.");
    if (entry && entry.base !== revision(node)) return conflict(id, work);
    if (type === "folder" && input !== undefined) throw Error("Folders have no file content.");
    const file = type === "folder" ? undefined : localPath(input ?? entry?.file);
    if (entry && file !== entry.file) throw Error("Edit and commit the checked-out path " + entry.file);
    if (!node && file && [...account.records.values()].some(record => record.file === file))
      throw Error("This is a checked-out file. Use its id to update it, or create a separate file for a new copy.");
    if (file && !file.toLowerCase().endsWith(type === "document" ? ".html" : suffix[type]))
      throw Error("Use " + suffix[type] + " for a " + type + " file.");
    const source = file && await workingFile(work, file, {signal});
    if (source?.digest === "missing") throw Error("File missing: " + file + ". Restore it with get_online_file or write it first.");
    const changed = source && source.digest !== entry?.digest;
    if (args.delete) {
      if (changed || commits.has(id)) throw Error("Do not combine local edits and a deletion.");
      await workspace.transaction(draft => {
        signal?.throwIfAborted();
        const live = liveFiles?.();
        if (live && (live.some(f => f.parent === id) ||
            !live.some(f => f.id === id && revision(f) === entry.base)))
          throw Error("The saved file or its children changed. Refresh before proposing deletion.");
        draft.proposeDeletion(id);
      });
      commits.add(id);
      return {id, type, status:"submitted_for_review", action:"delete"};
    }
    let report, resultId = id;
    if (!changed && node && (title === undefined || title.trim() === node.title) &&
        (parent_id === undefined || (parent_id || "") === (node.parent || "")))
      return {id, path:file, status:"unchanged"};
    await workspace.transaction(async draft => {
      let update;
      if (changed) {
        const bytes = source.data;
        if (type === "spreadsheet") update = await readWorkingWorkbook(bytes, node?.workbook);
        else if (type === "canvas") update = readWorkingCanvas(markup(bytes), node);
        else {
          update = await workingMarkup(markup(bytes), type === "document", draft, node && project(node.html || ""));
          update.html = await linkDocumentImages(update.html);
        }
        report = update.report;
      }
      if (node) {
        if (title !== undefined || parent_id !== undefined) draft.move({id, title, parent_id});
        if (update?.html !== undefined)
          await draft.saveDocumentHtml(id, contentVersion(draft.target(id).html || ""), update.html);
      } else {
        resultId = draft.create({title, parent_id, type, content:update?.html}).id;
      }
      const target = draft.source({id:resultId});
      if (changed && type === "canvas") draft.saveDrawing(target, update.drawing);
      if (changed && type === "spreadsheet") draft.saveWorkbook(target, update.workbook);
      if (source && (await workingFile(work, file, {digestOnly:true, signal})).digest !== source.digest)
        throw Error("Local file changed during validation. Read the latest changes and retry.");
      signal?.throwIfAborted();
      if (entry && entry.base !== revision(workspace.source({id}))) return conflict(id, work);
      if (liveFiles) {
        const live = liveFiles();
        const before = workspace.original(resultId);
        const latest = live.find(item => item.id === resultId);
        if (before && (!latest || (latest !== before && revision(latest) !== revision(before))))
          throw Error("The user updated this file. Its local changes are saved. Start a new request to merge with the saved version.");
        if (live.some(item => item.id !== resultId && sameFileSlot(item, target)))
          throw Error("A file of this type and name already exists at the destination.");
      }
    });

    const result = { id:resultId, type, status:"submitted_for_review", ...report };
    openedIds.add(resultId);
    if (changed || !node) {
      commits.add(resultId);
      for (const [key, report] of unresolved) {
        if (report.id === resultId && (work === root || key === path.basename(work) + "/" + resultId))
          unresolved.delete(key);
      }
    }
    if (type === "folder") return result;
    try {
      const current = workspace.source({id:resultId});
      if (entry) {
        let digest = source.digest;
        // Media, calculated cells and native canvas captions may be
        // normalized. Start subsequent edits from the reviewed contents.
        if (changed && type !== "spreadsheet") {
          const canonical = material(current);
          if (!canonical.equals(source.data)) {
            await workingFile(work, file, {data:canonical, expected:digest});
            digest = contentVersion(canonical);
            result.normalized = true;
          }
        }
        await account.save(id, {file,base:revision(current),digest,imageRefs:true});
        account.bases.set(id, current);
        result.path = file;
        await workspace.snapshots?.expose({id});
      } else {
        result.path = (await get(resultId, work)).path;
      }
    } catch {
      // The transaction has already succeeded. Never ask the model to repeat it.
      result.warning = "Submitted. Use get_online_file to refresh before further edits.";
    }
    return result;
  }

  async function embed({document_path, html_path}, work, signal) {
    const file = localPath(document_path);
    const doc = await workingFile(work, file, {signal});
    const html = await workingFile(work, localPath(html_path), {signal});
    if (!doc.data?.length || !html.data?.length) throw Error("Both local files must be populated.");
    const result = await renderDelivery({prd:markup(doc.data), html:markup(html.data)});
    signal?.throwIfAborted();
    await workingFile(work, file, {data:Buffer.from(result.prd), expected:doc.digest, signal});
    return { path:file, views:result.views, image_urls:result.image_urls, status:"local_changes" };
  }

  async function pending(except) {
    const {records} = await client(root);
    const ids = [];
    for (const id of touched) {
      const entry = records.get(id);
      if (id === except || !entry) continue;
      const {digest} = await workingFile(root, entry.file, {digestOnly:true}).catch(() => ({digest:"unreadable"}));
      if (digest !== entry.digest && digest !== "missing") ids.push(id);
    }
    return ids;
  }
  return { get, commit, embed, pending, conflicts:() => [...unresolved], submitted:() => [...commits], opened:() => [...openedIds] };
}
