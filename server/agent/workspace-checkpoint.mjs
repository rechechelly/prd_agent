import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hook, ToolTask } from "@earendil-works/pi-durable";
import { createWorkbook } from "../../shared/workbook.mjs";
import { replayWorkbookEdit, workbookDeliveryChange } from "../../shared/workbook-review.mjs";

// Only an immutable snapshot named by a committed Pi result can become a
// workspace proposal on recovery. A process may die between staging and commit.
export function workspaceCheckpoints(stage, input, draft) {
  let admission, previous;
  const recordedBases = new Set();
  const hash = (text) => createHash("sha256").update(text).digest("hex");
  async function write(text) {
    const file = randomUUID() + ".json";
    await fs.writeFile(path.join(stage, file), text, { flag: "wx", mode: 0o600, flush: true });
    return file;
  }
  function capture() {
    const state = draft(), bases = new Map();
    const changes = state.changes.map(change => {
      if (!change.workbookEdit) return change;
      const compact = workbookDeliveryChange(change);
      const version = change.workbookEdit.baseVersion;
      if (!recordedBases.has(version)) bases.set(version, change.base.workbook);
      return { ...compact, base: { ...compact.base, workbookCheckpoint: version } };
    });
    return { state: { ...state, entries: state.entries.map(workbookDeliveryChange), changes }, bases };
  }
  async function persist(text, bases) {
    for (const [version, workbook] of bases) {
      // Publish the immutable original before committing a result that refers to it.
      const temporary = await write(JSON.stringify(workbook));
      await fs.rename(path.join(stage, temporary), path.join(stage, "workbook-" + version + ".json"));
      recordedBases.add(version);
    }
    return write(text);
  }
  return {
    snapshot() {
      const { state, bases } = capture();
      return persist(JSON.stringify({ ...input, ...state }), bases);
    },
    bind(id) { admission = id; previous = hash(JSON.stringify(capture().state)); },
    resultHook: hook(ToolTask, {
      async afterTool(call, result) {
        if (call.parent || result.isError || !admission) return;
        const { state, bases } = capture();
        const text = JSON.stringify(state);
        const digest = hash(text);
        if (digest === previous) return;
        const file = await persist(text, bases);
        previous = digest;
        return { ...result, details: { ...result.details, workspaceCheckpoint: { admission, file } } };
      },
    }),
  };
}

export async function readWorkspaceCheckpoint(stage, identity, run) {
  const read = async file => JSON.parse(await fs.readFile(path.join(stage, file), "utf8"));
  const baseline = await read(run.snapshot);
  const file = committedSnapshot(identity, run);
  const draft = file === run.snapshot ? baseline : await read(file);
  const state = { ...baseline, ...draft };
  for (const entry of [...(state.entries || []), ...(state.changes || [])]) {
    if (!entry.workbookEdit || entry.workbook) continue;
    let base = createWorkbook();
    if (entry.base) {
      const key = entry.base.workbookCheckpoint;
      if (!/^[a-f0-9]{64}$/.test(key) || key !== entry.workbookEdit.baseVersion) throw Error("工作簿恢复版本无效");
      base = await read("workbook-" + key + ".json");
      entry.base.workbook = base;
      delete entry.base.workbookCheckpoint;
    }
    entry.workbook = replayWorkbookEdit(base, entry.workbookEdit);
    if (createHash("sha256").update(JSON.stringify(entry.workbook)).digest("hex") !== entry.workbookEdit.version)
      throw Error("恢复的工作簿与已提交的修改版本不一致");
  }
  if (Array.isArray(draft.extraImages)) await restoreMountedDraft(stage, state);
  return state;
}

// A paused run from before ID-based reads can still reference its original image files.
// Keep reference bytes outside Pi's mounts so reopening the same durable snapshot is safe.
async function restoreMountedDraft(stage, state) {
  const sources = new Map();
  const current = [...state.baseHtml.matchAll(/data:image\/[\w.+-]+;base64,[a-z\d+/=]+/gi)].map(m => m[0]);
  current.concat(state.extraImages).forEach((url, i) => sources.set("xuye-asset-" + (i + 1), url));
  const mirror = /^(?:current\.html|selection-target\.html|selection-\d+\.txt|xuye-asset-\d+|xuye-ref-[a-f0-9]{20}-\d+\.[\w.+-]+)$/;
  for (const dir of ["inputs", "work"]) {
    const root = path.join(stage, dir);
    for (const name of await fs.readdir(root)) {
      if (!mirror.test(name)) continue;
      if (dir === "inputs" && name.startsWith("xuye-ref-")) await fs.rename(path.join(root, name), path.join(stage, name));
      else await fs.unlink(path.join(root, name));
    }
  }
  for (const name of await fs.readdir(stage)) {
    if (!name.startsWith("xuye-ref-") || !mirror.test(name)) continue;
    const bytes = await fs.readFile(path.join(stage, name));
    sources.set(name, "data:image/" + name.slice(name.lastIndexOf(".") + 1) + ";base64," + bytes.toString("base64"));
  }
  const restore = value => value.replace(/xuye-asset-\d+|xuye-ref-[a-f0-9]{20}-\d+\.[a-z0-9.+-]+/gi, id => sources.get(id) ?? id);
  state.current = restore(state.current);
  for (const file of [...state.entries, ...state.changes]) {
    if (typeof file.html === "string") file.html = restore(file.html);
  }
}

export function committedSnapshot(identity, run) {
  if (!run.admission) return run.snapshot;
  const db = new DatabaseSync(identity, { readOnly: true });
  try {
    const row = db.prepare(`SELECT json_extract(record,'$.model[0].details.workspaceCheckpoint.file') AS file
      FROM entries WHERE conversation_id=? AND json_extract(record,'$.kind')='pi.tool-result'
      AND json_extract(record,'$.model[0].details.workspaceCheckpoint.admission')=?
      ORDER BY id DESC LIMIT 1`).get(run.conversationId, run.admission);
    if (row?.file && /^[a-f0-9-]{36}\.json$/i.test(row.file)) return row.file;
    return run.snapshot;
  } finally { db.close(); }
}
