import { modelRoute } from "./models/routes.mjs";
import { profiles, modelConfig } from "./models/providers.mjs";
import { fillMiddle } from "./models/fim.mjs";
import { isSessionRunning } from "./agent/run.mjs";
import { removeTranscript } from "./agent/queue.mjs";
import { sessionStore } from "./agent/history.mjs";
import { discardUpload, releaseSources, trackUpload } from "./agent/upload-lifecycle.mjs";
import { agentRoute } from "./agent/routes.mjs";
import {
  installSkill,
  removeSkill,
  skillPackage,
  migrateWritingRule,
} from "./skills.mjs";
import { storedDocumentType, workspaceSaveBytes } from "../shared/workspace-files.mjs";
import {
  fileShareState,
  lookupShare,
  legacyShareToken,
  shareTokens,
  updateFileShares,
} from "./sharing/files.mjs";
import { imageAttachment, textAttachment, uploadAttachment, uploadBytes } from "./attachments/attachments.mjs";
import { storeImage } from "./attachments/image-store.mjs";
import { publicDocument, imageResource, linkDocumentImages } from "./attachments/document-images.mjs";
import { serveResource, uploadVideo } from "./attachments/resources.mjs";
import { capturePath, captureResource } from "./capture/assets.mjs";
import { createCaptureService } from "./capture/service.mjs";
import { host, port, origin } from "./address.mjs";
import http from "node:http";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { send } from "./http-response.mjs";
import { speechRoute } from "./asr/routes.mjs";
import { attachSpeechRealtime } from "./asr/realtime.mjs";
import { workspaceRow, filesOf, reviewFilesOf, replaceWorkspace, migrateWorkspace, workspaceIndex, fileDetail, expandWorkspace, branchWorkspace } from "./workspace/state.mjs";
import { directoryExpansion, setDirectoryExpansion, pruneDirectoryExpansion } from "./workspace/directory-view.mjs";
import { filePage, serveAsset } from "./workspace/web.mjs";
import { db, session, login, fault, faultBody, transaction, setting } from "./storage.mjs";
import {
  generationRuns,
  pendingDelivery,
  acknowledgeDeliveries,
} from "./workspace/generation-log.mjs";
import { agentCatalog } from "./agent/tools.mjs";

import { serveStaticDelivery } from "./static-delivery.mjs";
const clients = new Map(),
  limits = new Map();
const captures = createCaptureService(origin);
const cookiePath = new URL(origin).pathname.replace(/\/+$/, "") + "/";
const secure = origin.startsWith("https:") ? "; Secure" : "";
function throttle(id, count, window) {
  const now = Date.now();
  let entry = limits.get(id);
  if (!entry || entry.end < now) {
    entry = { n: 0, end: now + window };
    limits.set(id, entry);
  }
  if (++entry.n > count) fault("请求太频繁，请稍后重试", 429);
}
setInterval(() => {
  for (const [k, v] of limits) if (v.end < Date.now()) limits.delete(k);
}, 60000).unref();
const unzipBody = promisify(gunzip);
async function body(req, { workspaceSave = false, limit = workspaceSave ? workspaceSaveBytes : 50e6 } = {}) {
  if (!req.headers["content-type"]?.startsWith("application/json"))
    fault("需要 JSON 请求", 415);
  const encoding = (req.headers["content-encoding"] || "identity").toLowerCase();
  if (encoding !== "identity" && !(workspaceSave && encoding === "gzip"))
    fault("不支持此请求的内容编码", 415);
  function tooLarge() {
    req.resume();
    fault(workspaceSave ? "工作区单次保存最多 128 MiB" : "工作区超出单次保存大小", 413);
  }
  if (Number(req.headers["content-length"]) > limit) tooLarge();
  let n = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    n += chunk.length;
    if (n > limit) tooLarge();
    chunks.push(chunk);
  }
  let bytes = Buffer.concat(chunks, n);
  chunks.length = 0;
  if (encoding === "gzip") {
    try {
      bytes = await unzipBody(bytes, { maxOutputLength: limit });
    } catch (error) {
      if (error.code === "ERR_BUFFER_TOO_LARGE") tooLarge();
      fault("工作区保存请求的 gzip 数据损坏或不完整");
    }
  }
  try {
    return JSON.parse(bytes);
  } catch {
    fault("请求格式不正确");
  }
}
function notify(token) {
  for (const r of clients.get(token) || []) r.write("data: changed\n\n");
}
function notifyShare(key, docs) {
  const subscribers = clients.get(key);
  if (!subscribers?.size) return;
  if (lookupShare(key, docs)) notify(key);
  else for (const response of subscribers) response.end("data: changed\n\n");
}
function stream(res, key) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "x-accel-buffering": "no",
  });
  res.write(": connected\n\n");
  if (!clients.has(key)) clients.set(key, new Set());
  clients.get(key).add(res);
  const timer = setInterval(() => res.write(": keepalive\n\n"), 20000);
  res.on("close", () => {
    clearInterval(timer);
    clients.get(key)?.delete(res);
    if (!clients.get(key)?.size) clients.delete(key);
  });
}
const workspace = () => workspaceRow().data || {};
async function saveWorkspace(input) {
  const state = workspaceRow();
  if (input.revision !== state.revision) fault("工作区已更新，请刷新", 409, "workspace_revision");
  const w = expandWorkspace(input.data, state.data);
  const kept = new Set(w.chats.map(s => s.id));
  const removed = state.data?.chats.filter(s => !kept.has(s.id)) || [];
  if (removed.some(isSessionRunning)) fault("请先暂停正在运行的会话再删除", 409);
  const changed = [];
  function document(file) {
    const type = file && typeof file === "object" && !Array.isArray(file) && storedDocumentType(file.type);
    if (!type) fault("在线文件类型无效，文件夹请保存到文件夹列表");
    return file.type === type ? file : { ...file, type };
  }
  w.docs = w.docs.map(document);
  if (w.pendingFiles) w.pendingFiles = w.pendingFiles.map(file => file.type === "文件夹" ? file : document(file));
  w.folders = w.folders.map(folder => {
    if (!folder || typeof folder !== "object" || Array.isArray(folder) ||
        (folder.type != null && folder.type !== "文件夹")) fault("文件夹类型无效");
    return folder.type === "文件夹" ? folder : { ...folder, type: "文件夹" };
  });
  // Convert legacy pastes and hand-authored HTML before the workspace write.
  // Avoid mutating cached records or acknowledging a save based on stale data.
  const unchanged = new Set(reviewFilesOf(state.data));
  const linked = [];
  for (const group of [w.docs, w.pendingFiles || []]) {
    for (const [i, file] of group.entries()) {
      if (unchanged.has(file) || !["文档", "交互 HTML"].includes(file.type) || typeof file.html !== "string" ||
          !/data:image\//i.test(file.html)) continue;
      const html = await linkDocumentImages(file.html);
      if (html !== file.html) {
        group[i] = {...file, html};
        linked.push({id:file.id, html});
      }
    }
  }
  if (workspaceRow().revision !== state.revision) fault("工作区已更新，请刷新", 409, "workspace_revision");
  const docs = filesOf(w), previousFiles = filesOf(state.data);
  const revision = state.revision + 1;
  replaceWorkspace(revision, w, () => {
    releaseSources(removed, w.chats);
    pruneDirectoryExpansion(previousFiles, docs);
    updateFileShares(previousFiles, docs, changed);
    acknowledgeDeliveries(reviewFilesOf(w));
  });
  changed.forEach(key => notifyShare(key, docs));
  const stores = new Set(w.chats.map(sessionStore));
  await Promise.all(removed.map(sessionStore).filter(path => !stores.has(path)).map(removeTranscript));
  return { revision, keys: Object.fromEntries(docs.filter(f => f.key !== f.id).map(f => [f.id, f.key])),
    ...(linked.length && { linked }) };
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost"),
      p = url.pathname,
      method = req.method;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    if (p.startsWith(capturePath)) {
      if (method !== "GET" && method !== "HEAD") fault("不支持此方法", 405);
      const { headers, body } = await captureResource(p.slice(capturePath.length));
      res.writeHead(200, headers);
      return res.end(method === "HEAD" ? undefined : body);
    }
    const resource = /^\/api\/resources\/([^/]+)$/.exec(p);
    if (resource) {
      if (!["GET", "HEAD"].includes(method)) fault("不支持此方法", 405);
      return await serveResource(req, res, resource[1], url.searchParams.get("download") === "1");
    }
    if (!["GET", "POST"].includes(method)) fault("不支持此方法", 405);
    if (
      method === "POST" &&
      req.headers.origin &&
      req.headers.origin !== new URL(origin).origin
    )
      fault("来源与工作区地址不一致", 403);
    if (method === "GET" && p.startsWith("/deliveries/")) {
      if (await serveStaticDelivery(p, res)) return;
      fault("交付文件不存在", 404);
    }
    const auth = session(req.headers.cookie);
    if (method === "GET" && serveAsset(p, req, res)) return;
    const owner = setting("username");
    const ownerPath = "/" + encodeURIComponent(owner);
    const renderPage = (kind, key) => send(res, filePage(cookiePath, kind, key), 200, "text/html");
    function renderShare(data, key) {
      // Give the HTML viewer and its sandboxed frame consistent viewport scaling on high-DPI Chromium.
      if (data.kind === "html") res.setHeader("Content-Security-Policy", "sandbox allow-scripts allow-forms");
      return renderPage(data.kind === "board" ? "board" : "review", key);
    }
    if (p === "/" && method === "GET") {
      if (!auth) return renderPage("login");
      res.writeHead(302, { Location: cookiePath + ownerPath.slice(1) });
      return res.end();
    }
    if (method === "GET" && (p === ownerPath || p === ownerPath + "/" || p.startsWith(ownerPath + "/") && /^[-a-f0-9]{36}$/.test(p.slice(ownerPath.length + 1)))) {
      const key = p.slice(ownerPath.length + 1);
      if (!key) return renderPage(auth ? "edit" : "login");
      const docs = filesOf(workspace()), file = docs.find(f => f.key === key);
      if (auth) {
        if (!file && !workspace().pendingFiles?.some(f => f.key === key)) fault("文件不存在", 404);
        return renderPage("edit");
      }
      if (file) {
        const ref = file.origin || { doc: file.id, version: 0, file: "document" };
        const shared = fileShareState(docs, ref);
        if (shared) {
          const token = fileShareState(docs, ref, true);
          const data = lookupShare(token, docs);
          if (data) return renderShare(data, token);
        }
      }
      return renderPage("login");
    }
    if (p === "/api/login" && method === "POST") {
      throttle("login:" + req.socket.remoteAddress, 18, 5 * 60000);
      const b = await body(req);
      const s = login(b.username, b.password, !!b.remember);
      res.setHeader(
        "Set-Cookie",
        "xuye=" +
          s.id +
          "; Path=" +
          cookiePath +
          "; HttpOnly; SameSite=Strict" +
          secure +
          (b.remember ? "; Max-Age=" + s.seconds : ""),
      );
      return send(res, { ok: true });
    }
    const pub = p.match(
      /^\/(s|api\/public)\/([\w-]{43})(?:\/(events))?$/,
    );
    if (pub) {
      const [, kind, key, action] = pub;
      // Sandboxed viewers have an opaque origin. Only token-scoped, public GETs support it.
      if (kind === "api/public" && method === "GET" && req.headers.origin === "null")
        res.setHeader("Access-Control-Allow-Origin", "null");
      const data = lookupShare(key, filesOf(workspace()));
      if (!data) fault("链接不存在", 404);
      if (kind === "s" && method === "GET" && !action)
        return renderShare(data, key);
      if (kind !== "api/public") fault("无此页面", 404);
      if (method === "GET" && action === "events") return stream(res, key);
      if (method === "GET" && !action) return send(res, await publicDocument(data));
      fault("无此页面", 404);
    }
    if (!auth) fault("请登录后再继续", 401);
    if (method === "POST" && p.startsWith("/api/web-capture/")) {
      const action = p.slice("/api/web-capture/".length);
      if (action === "start") throttle("capture:" + auth, 20, 60000);
      const input = await body(req, { limit: 512 * 1024 });
      const result = await captures.action(auth, action, input);
      if (action === "start" && res.destroyed) return captures.close(auth, result.id);
      return send(res, result);
    }
    if (p === "/api/images" && method === "POST") {
      const raw = req.headers["content-type"]?.startsWith("image/");
      const image = raw ? await storeImage(await uploadBytes(req)) : await imageResource((await body(req))?.src);
      if (!image) fault("图片格式无效", 415);
      // Older clients use the filename when copying a link from inline content.
      return send(res, raw ? {url:image.url} : {id:image.name, url:image.url});
    }
    if (p === "/api/videos" && method === "POST")
      return send(res, await uploadVideo(req));
    const imageRoute = /^\/api\/attachments\/([a-f0-9]{64})$/.exec(p);
    if (imageRoute && method === "GET") {
      const image = await imageAttachment(imageRoute[1]);
      res.writeHead(200, { "Content-Type": image.mime });
      return res.end(image.bytes);
    }
    const textRoute = /^\/api\/attachments\/([a-f0-9]{64})\/text$/.exec(p);
    if (textRoute && method === "GET") {
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      return send(res, textAttachment(textRoute[1]), 200, "text/plain");
    }
    if (p === "/api/attachments" && method === "POST") {
      const item = await uploadAttachment(req, url.searchParams.get("name"), url.searchParams.get("pasted") === "1");
      trackUpload(url.searchParams.get("chatId"), item);
      return send(res, item);
    }
    if (p === "/api/attachments/discard" && method === "POST") {
      const { chatId, id } = await body(req);
      transaction(() => discardUpload(chatId, id, workspace().chats || []));
      return send(res, { ok: true });
    }
    if (p === "/api/logout" && method === "POST") {
      db.prepare("DELETE FROM sessions WHERE token=?").run(auth);
      await captures.close(auth);
      res.setHeader(
        "Set-Cookie",
        "xuye=; Path=" +
          cookiePath +
          "; HttpOnly; SameSite=Strict; Max-Age=0" +
          secure,
      );
      return send(res, { ok: true });
    }
    if (p === "/api/workspace") {
      if (method === "GET") {
        const w = workspaceRow();
        return send(res, {
          revision: w.revision, owner,
          data: workspaceIndex(w.data),
          ...profiles(),
        });
      }
      return send(res, await saveWorkspace(await body(req, { workspaceSave: true })));
    }
    if (p === "/api/workspace/file" && method === "GET")
      return send(res, { ...fileDetail(workspace(), url.searchParams.get("id")), revision: workspaceRow().revision });
    if (p === "/api/workspace/snapshot" && method === "POST") {
      const { fileIds, chatIds } = await body(req) || {};
      if (![fileIds, chatIds].every(ids => Array.isArray(ids) && ids.every(id => typeof id === "string")))
        fault("请提供文件与会话编号列表");
      const { revision, data } = workspaceRow();
      return send(res, { revision, data: workspaceIndex(data, new Set(fileIds), new Set(chatIds)) });
    }
    if (p === "/api/workspace/directory") {
      if (method === "GET") return send(res, directoryExpansion());
      setDirectoryExpansion(await body(req), reviewFilesOf(workspace()));
      return send(res, { ok: true });
    }
    if (p === "/api/skills/import" && method === "POST")
      return send(res, installSkill(await body(req)));
    if (p === "/api/skills/delete" && method === "POST")
      return send(res, removeSkill(await body(req)));
    if (p === "/api/skills/export" && method === "GET") {
      const name = url.searchParams.get("name");
      const files = skillPackage(name);
      const {
        default: { CFB },
      } = await import("xlsx");
      const zip = CFB.utils.cfb_new();
      for (const file of files)
        CFB.utils.cfb_add(zip, name + "/" + file.path, file.data);
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="' + name + '.zip"',
      );
      res.setHeader("Content-Type", "application/zip");
      return res.end(
        CFB.write(zip, { type: "buffer", fileType: "zip", compression: true }),
      );
    }
    if (p === "/api/fim" && method === "POST") {
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      const input = await body(req, {limit:320000});
      if (res.destroyed) return;
      const result = await fillMiddle(modelConfig("completion", input?.modelId), input, controller.signal);
      if (!res.destroyed) send(res, result);
      return;
    }
    if (p === "/api/agent-catalog" && method === "GET")
      return send(res, agentCatalog());
    if (p.startsWith("/api/asr/")) {
      throttle("asr:" + auth, 240, 60000);
      return await speechRoute(p, req, res, () => body(req));
    }
    if (
      p === "/api/models" ||
      p.startsWith("/api/models/") ||
      p.startsWith("/api/providers/")
    )
      return send(res, await modelRoute(p, method, () => body(req)));
    if (p === "/api/share" && method === "POST") {
      const b = await body(req);
      const docs = filesOf(workspace());
      const ref = { doc: b.doc, version: b.version ?? 0, file: b.file ?? "document" };
      if (typeof ref.doc !== "string" || !Number.isSafeInteger(ref.version)) fault("文件标识无效");
      if (b.enabled !== undefined && typeof b.enabled !== "boolean") fault("分享状态无效");
      let key;
      const legacy = b.file === undefined && ref.version > 0;
      if (legacy) {
        if (b.enabled !== undefined) fault("切换分享状态时请指定 prd 或 html 文件");
        key = legacyShareToken(docs, ref.doc, ref.version, b.lookup);
      } else {
        key = fileShareState(docs, ref, b.lookup ? undefined : (b.enabled ?? true));
        if (!b.lookup) for (const link of shareTokens(docs, ref)) notifyShare(link, docs);
      }
      const node = docs.find(f => f.id === ref.doc && !ref.version || f.origin?.doc === ref.doc && f.origin.version === ref.version && f.origin.file === ref.file);
      return send(res, { enabled: !!key, token: key, url: key ? (node && !legacy ? origin + ownerPath + "/" + node.key : origin + "/s/" + key) : null });
    }
    if (p === "/api/pending-delivery" && method === "GET") {
      const id = url.searchParams.get("doc");
      const pair =
        reviewFilesOf(workspace()).some((f) => f.id === id) &&
        pendingDelivery(url.searchParams.get("run"), id);
      if (!pair) fault("没有待恢复的生成文件", 404);
      return send(res, pair);
    }
    if (p === "/api/generation-runs" && method === "GET") {
      const id = url.searchParams.get("doc");
      if (!reviewFilesOf(workspace()).some((d) => d.id === id))
        fault("文档不存在", 404);
      return send(res, { runs: generationRuns(id) });
    }
    if (p === "/api/agent/fork" && method === "POST") return send(res, await branchWorkspace(await body(req)));
    if (p === "/api/agent" || p.startsWith("/api/agent/")) {
      const input = method === "POST" ? await body(req) : undefined;
      const chatId = input?.chatId ?? url.searchParams.get("chatId");
      const result = await agentRoute(url, req, res, reviewFilesOf(workspace(), chatId), workspace().chats || [], input);
      if (!res.writableEnded && !res.destroyed) send(res, result);
      return;
    }
    fault("无此页面", 404);
  } catch (e) {
    if (!res.headersSent)
      send(
        res,
        faultBody(e),
        e.status || 500,
      );
    else res.end();
  }
});
attachSpeechRealtime(server, { origin, authenticate: session, throttle });
migrateWorkspace();
migrateWritingRule();
server.listen(port, host, () => console.log("PaperSail " + origin));
