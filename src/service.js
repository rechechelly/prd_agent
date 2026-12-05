import { packWorkspace, rememberChat, rememberFile, updateSavedRecords } from "./workspace/save-records";
import { $, toast } from "./shared";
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
    throw Object.assign(new Error(data?.error || "请求失败（HTTP " + res.status + "）"), {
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
      () => controller.abort(Error("与工作台的进度连接已中断，请重新发送。")),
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
      if (!response.ok) throw Object.assign(Error(data.error || "请求失败"), { status: response.status, code: data.code });
      return data;
    }
    const reader = response.body.getReader(),
      decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw Error("进度连接已关闭，未收到最终结果。");
      touch();
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        const packet = JSON.parse(line);
        if (packet.type === "result") return packet.data;
        if (packet.type === "error") throw Object.assign(Error(packet.data.error), {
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
let revision = 0,
  timer,
  pending,
  dirty = false,
  readState,
  conflict = false;
export async function boot(read, setModels, setOwner) {
  if (!online) return;
  const data = await api("workspace");
  readState = read;
  revision = data.revision;
  setModels(data);
  setOwner(data.owner);
  $("saved").textContent = "已保存";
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
  window.addEventListener("beforeunload", (e) => {
    if (dirty || pending) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  return data.data;
}
export function changed() {
  if (!online || !readState || conflict) return;
  dirty = true;
  $("saved").textContent = "待保存";
  clearTimeout(timer);
  timer = setTimeout(() => flush().catch((e) => toast(e.message)), 600);
}
export async function flush() {
  if (!online || !readState) return;
  if (conflict) throw Error("另一个窗口已保存修改，请保留修改并刷新");
  clearTimeout(timer);
  if (pending) await pending;
  if (!dirty) return;
  dirty = false;
  const data = readState();
  const { packed, saved } = packWorkspace(data);
  pending = api("workspace", { revision, data: packed })
    .then((r) => {
      revision = r.revision;
      saved();
      for (const file of [...data.docs, ...data.folders]) if (r.keys?.[file.id]) file.key = r.keys[file.id];
      $("saved").textContent = dirty ? "待保存" : "已保存";
    })
    .catch((e) => {
      dirty = true;
      conflict = e.status === 409;
      $("saved").textContent = "保存失败 · " + e.message;
      throw e;
    })
    .finally(() => (pending = null));
  await pending;
  if (dirty) await flush();
}

export async function readFileDetail(id) {
  await flush();
  const expected = revision;
  const result = await api("workspace/file?id=" + encodeURIComponent(id));
  if (result.revision !== expected && result.revision !== revision)
    throw Error("工作区已在其他窗口更新，请刷新后继续");
  return result;
}

export function hasNewWorkspace(remoteRevision) {
  return remoteRevision > revision;
}
export async function refreshSavedWorkspace(remoteRevision) {
  if (!hasNewWorkspace(remoteRevision)) return;
  await flush();
  const expected = revision;
  const latest = await api("workspace");
  if (latest.revision === expected) return;
  const local = readState(), files = [...local.docs, ...local.folders];
  const loaded = new Set(files.filter(f => !f.deferred).map(f => f.id));
  const index = latest.data;
  const details = await Promise.all([...index.docs, ...index.folders].filter(f => loaded.has(f.id))
    .map(f => api("workspace/file?id=" + encodeURIComponent(f.id))));
  if (dirty || pending || conflict || revision !== expected || details.some(d => d.revision !== latest.revision))
    throw Error("工作区正在更新，请在保存完成后重试");
  const bodies = new Map(details.map(d => [d.file.id, d.file]));
  const sessions = new Map(details.flatMap(d => d.chats.map(s => [s.id, s])));
  for (const group of ["docs", "folders"])
    updateSavedRecords(local[group], index[group].map(f => bodies.get(f.id) || f), rememberFile);
  updateSavedRecords(local.chats, index.chats.map(s => sessions.get(s.id) || s), rememberChat);
  revision = latest.revision;
  return index;
}

export async function forkChat(input, add) {
  await flush();
  while (pending) await pending;
  pending = api("agent/fork", { ...input, revision }).then(result => {
    revision = result.revision;
    add(result.branch);
    return result.branch;
  }).finally(() => { pending = null; });
  return pending;
}
