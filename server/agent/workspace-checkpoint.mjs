import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hook, ToolTask } from "@earendil-works/pi-durable";
import { createWorkbook } from "../../shared/workbook.mjs";
import { replayWorkbookEdit, workbookDeliveryChange } from "../../shared/workbook-review.mjs";
import { directory, fault } from "../storage.mjs";

export function draftManifest(entries) {
  return entries.filter(file => file.type !== "文件夹")
    .map(({ id, parent, title, type, html, workbookEdit, workbook, drawing }) => ({
      id, parent, title, type,
      revision: workbookEdit?.version ?? createHash("sha256")
        .update(drawing || workbook ? JSON.stringify(drawing || workbook) : html || "").digest("hex"),
    }));
}

export function checkpointStage(run) {
  if (!/^run-[a-zA-Z0-9]{6}$/.test(run.stage)) fault("无效的任务目录", 409);
  return path.join(directory, "agent-work", run.stage);
}

// Only an immutable snapshot named by a committed Pi result can become a
// workspace proposal on recovery. A process may die between staging and commit.
export function workspaceCheckpoints(stage, input, draft, publish) {
  let admission, previous;
  const pending = new Map();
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
    bind(id) {
      admission = id;
      pending.clear();
      previous = hash(JSON.stringify(capture().state));
    },
    // afterTool runs before Pi commits. Only publish a file once its tool
    // has a durable result, including mid-round writes followed by slow tools.
    committed(slots) {
      if (!pending.size) return;
      let drafts;
      for (const [task, files] of pending) {
        if (slots && !slots.some(slot => slot.taskId === task && slot.entry != null)) continue;
        drafts = files;
        pending.delete(task);
      }
      if (drafts) publish(drafts);
    },
    resultHook: hook(ToolTask, {
      async afterTool(call, result, api) {
        if (call.parent || result.isError || !admission) return;
        const { state, bases } = capture();
        const text = JSON.stringify(state);
        const digest = hash(text);
        if (digest === previous) return;
        const file = await persist(text, bases);
        previous = digest;
        if (publish && state.entries.length) pending.set(api.taskId, draftManifest(state.entries));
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
  await restoreWorkbooks([...(state.entries || []), ...(state.changes || [])], read);
  return state;
}

async function restoreWorkbooks(entries, read) {
  for (const entry of entries) {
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
}

// Resolve the server-owned checkpoint, never a path supplied by the client.
// A preview does not mount the task or replay edits to unrelated workbooks.
export async function readDraft(identity, run, id) {
  const stage = checkpointStage(run);
  const read = async file => JSON.parse(await fs.readFile(path.join(stage, file), "utf8"));
  try {
    const { entries = [] } = await read(committedSnapshot(identity, run));
    if (!id) return draftManifest(entries);
    const file = entries.find(item => item.id === id && item.type !== "文件夹");
    if (!file) fault("草稿不存在或已结束", 404);
    await restoreWorkbooks([file], read);
    delete file.workbookEdit;
    return file;
  } catch (error) {
    if (error.code === "ENOENT") fault("草稿不存在或已结束", 404);
    throw error;
  }
}

function committedSnapshot(identity, run) {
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
