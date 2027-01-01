import { ui } from "./i18n.js";
import { packWorkspace, rememberChat, rememberWorkspace, savedWorkspace, updateWorkspaceRecords } from "./workspace/save-records";
import { mergeWorkspace } from "../shared/workspace-merge.mjs";
import { $, dialog, esc, toast } from "./shared";
export const online =
  location.protocol === "http:" || location.protocol === "https:";
export async function api(path, body, options) {
  let request;
  if (body !== undefined) {
    const headers = { "content-type": "application/json" };
    let payload = JSON.stringify(body);
    if (path === "workspace" && typeof CompressionStream === "function") {
      const source = new Blob([payload]);
      if (source.size >= 1024 * 1024) {
        payload = await new Response(source.stream().pipeThrough(new CompressionStream("gzip"))).blob();
        headers["content-encoding"] = "gzip";
      }
    }
    request = { ...options, method: "POST", headers, body: payload };
  }
  const res = await fetch("./api/" + path, request);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== "login") location.reload();
    throw Object.assign(new Error(ui(data?.error) || ui("请求失败（HTTP ") + res.status + "）"), {
      status: res.status,
      code: data?.code,
    });
  }
  return res.json();
}
export async function streamChat(body, controller, onProgress) {
  const { signal } = controller;
  let timer;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(Error(ui("与工作台的进度连接已中断，请重新发送。"))),
      45000,
    );
  };
  touch();
  try {
    const response = await fetch("./api/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/x-ndjson",
      },
      body: JSON.stringify(body),
      signal,
    });
    if (
      !response.ok ||
      !response.headers.get("content-type")?.includes("application/x-ndjson")
    ) {
      const data = await response.json();
      if (!response.ok) throw Object.assign(Error(ui(data.error) || ui("请求失败")), { status: response.status, code: data.code });
      return data;
    }
    const reader = response.body.getReader(),
      decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw Error(ui("进度连接已关闭，未收到最终结果。"));
      touch();
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        const packet = JSON.parse(line);
        if (packet.type === "result") return packet.data;
        if (packet.type === "error") throw Object.assign(Error(ui(packet.data.error)), {
          code: packet.data.code,
          selectionExpired: !!packet.data.selectionExpired,
          tokenUsage: packet.data.tokenUsage,
        });
        if (packet.type === "progress") onProgress(packet.data);
      }
    }
  } finally {
    clearTimeout(timer);
  }
}
let revision = 0, timer, pending, readState, beforeSync, conflict, uncertainSave;
let dirty = false, saving = false;

export const storageFailure = error => error?.code === "storage_full" || error?.code === "storage_unavailable";

function renderSaveStatus(error) {
  const label = $("saved");
  $("retryWorkspaceSave").hidden = !!conflict || !storageFailure(error);
  const text = conflict ? ui("存在保存冲突") : error ? ui("保存失败 · ") + error.message :
    saving ? ui("正在保存中") : dirty ? ui("未保存") : ui("已保存");
  if (label.textContent !== text) label.textContent = text;
}

function exclusive(operation) {
  const task = (pending || Promise.resolve()).catch(() => {}).then(operation);
  pending = task;
  return task.finally(() => { if (pending === task) pending = null; });
}
function setConflict(value) {
  conflict = value;
  $("resolveSaveConflict").hidden = !conflict;
  renderSaveStatus();
}
function showConflict() {
  if (!conflict) return;
  const seen = conflict;
  const list = seen.locations.map(name => "<li>" + esc(name) + "</li>").join("");
  dialog(ui("处理保存冲突"), "<ul class='saveConflictList'>" + list + "</ul>" +
    `<p>${ui("选择所有冲突项要使用的版本。双方独立的修改会合并。")}</p><label>${ui("冲突项")}<select name="prefer"><option value="local">${ui("保留本页修改")}</option><option value="remote">${ui("使用线上修改")}</option></select></label>`,
    ({ prefer }) => {
      exclusive(async () => {
        await synchronize(prefer, seen);
        await saveChanges();
      }).catch(error => toast(error.message));
    }, ui("应用并保存"));
}

export async function boot(read, setModels, setOwner, onSync) {
  if (!online) return;
  const data = await api("workspace");
  readState = read;
  beforeSync = onSync;
  revision = data.revision;
  if (data.data) rememberWorkspace(data.data);
  setModels(data);
  setOwner(data.owner);
  renderSaveStatus();
  $("resolveSaveConflict").onclick = showConflict;
  $("retryWorkspaceSave").onclick = () => flush().catch(error => toast(error.message));
  $("logout").hidden = false;
  $("logout").onclick = async () => {
    try {
      await flush();
      await api("logout", {});
      location.reload();
    } catch (e) {
      toast(e.message);
    }
  };
  window.addEventListener("beforeunload", e => {
    if (dirty || pending || conflict) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  return data.data;
}
export function changed() {
  if (!online || !readState) return;
  dirty = true;
  if (conflict) return;
  renderSaveStatus();
  clearTimeout(timer);
  timer = setTimeout(() => flush().catch(e => toast(e.message)), 600);
}

function detailIds(base, local) {
  const fullIds = items => items.filter(item => !item.deferred).map(item => item.id);
  return {
    fileIds: [...new Set(fullIds([...base.docs, ...base.folders, ...local.docs, ...local.folders]))],
    chatIds: [...new Set(fullIds([...base.chats, ...local.chats]))],
  };
}
async function synchronize(prefer, confirmed) {
  const base = savedWorkspace();
  const latest = await api("workspace/snapshot", detailIds(base, readState()));
  if (latest.revision === revision && !conflict) return;
  const remote = latest.data || { docs: [], folders: [], chats: [], completionEnabled: true };
  const local = readState();
  function rebase(options) {
    if (!uncertainSave) return mergeWorkspace(base, local, remote, options);
    try { return mergeWorkspace(base, local, remote); }
    catch (error) {
      // A lost response may have committed exactly the snapshot we sent, followed by more typing here.
      if (error.code !== "workspace_conflict") throw error;
      const sent = uncertainSave.snapshot();
      return mergeWorkspace(sent, local, mergeWorkspace(base, sent, remote, options), options);
    }
  }
  let merged;
  try { merged = rebase(); }
  catch (error) {
    if (error.code !== "workspace_conflict") throw error;
    const positions = new Set();
    rebase({ prefer: "remote", onConflict: name => positions.add(name) });
    const locations = [...positions];
    if (!prefer || latest.revision !== confirmed.revision ||
        JSON.stringify(locations) !== JSON.stringify(confirmed.locations)) {
      setConflict({ error, revision: latest.revision, locations });
      throw error;
    }
    merged = rebase({ prefer });
  }
  const render = beforeSync?.();
  updateWorkspaceRecords(local, merged);
  rememberWorkspace(remote);
  revision = latest.revision;
  uncertainSave = undefined;
  dirty = true;
  setConflict(null);
  render?.(merged);
}

async function saveChanges() {
  clearTimeout(timer);
  if (conflict) throw conflict.error;
  if (!dirty) return;
  let failure;
  saving = true;
  renderSaveStatus();
  try {
    for (let conflicts = 0; dirty;) {
      dirty = false;
      const data = readState();
      const batch = packWorkspace(data);
      if (!batch.modified && !uncertainSave) break;
      try {
        const result = await api("workspace", { revision, data: batch.packed });
        revision = result.revision;
        const render = result.linked?.length ? beforeSync?.() : null;
        batch.saved(result.keys, result.linked);
        for (const file of [...data.docs, ...data.folders]) if (result.keys?.[file.id]) file.key = result.keys[file.id];
        uncertainSave = undefined;
        render?.(data);
      } catch (error) {
        if (error.code === "workspace_revision" && ++conflicts <= 4) {
          dirty = true;
          await synchronize();
          continue;
        }
        if (!error.status || error.status >= 500) uncertainSave = batch;
        throw error;
      }
    }
  } catch (error) {
    dirty = true;
    failure = error;
    throw error;
  } finally {
    saving = false;
    renderSaveStatus(failure);
  }
}
export async function flush() {
  if (!online || !readState) return;
  if (!dirty && !pending) return;
  return exclusive(saveChanges);
}

export function hasNewWorkspace(remoteRevision) {
  return remoteRevision > revision;
}
export async function refreshSavedWorkspace(remoteRevision) {
  if (!hasNewWorkspace(remoteRevision)) return;
  return exclusive(async () => {
    if (!hasNewWorkspace(remoteRevision)) return;
    if (conflict) throw conflict.error;
    await synchronize();
    await saveChanges();
  });
}
export async function readFileDetail(id) {
  return exclusive(async () => {
    await saveChanges();
    let result = await api("workspace/file?id=" + encodeURIComponent(id));
    if (result.revision !== revision) {
      await synchronize();
      await saveChanges();
      result = await api("workspace/file?id=" + encodeURIComponent(id));
      if (result.revision !== revision) throw Error(ui("文件正在更新，请再打开一次"));
    }
    return result;
  });
}
export function forkChat(input, add) {
  const messageAt = () => readState().chats.find(s => s.id === input.chatId)?.messages?.[input.index];
  const selected = JSON.stringify(messageAt());
  return exclusive(async () => {
    await saveChanges();
    const fork = () => {
      if (input.index >= 0 && JSON.stringify(messageAt()) !== selected)
        throw Error(ui("这条消息已变更，请重新选择分支位置"));
      return api("agent/fork", { ...input, revision });
    };
    let result;
    try { result = await fork(); }
    catch (error) {
      if (error.code !== "workspace_revision") throw error;
      await synchronize();
      await saveChanges();
      result = await fork();
    }
    revision = result.revision;
    rememberChat(result.branch);
    add(result.branch);
    return result.branch;
  });
}
