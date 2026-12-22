import { generatedFiles, generatedId } from "../../shared/workspace-files.mjs";
import { suggestCompletion } from "../models/completion.mjs";
import { modelConfig } from "../models/providers.mjs";
import { fault, faultBody } from "../storage.mjs";
import { recordWorkspaceFiles } from "../workspace/generation-log.mjs";
import { workspaceRow } from "../workspace/state.mjs";
import { relatedFiles, targetsFile } from "../../shared/chat-sessions.mjs";
import { agentHistory, pausedRequest, sessionStore, transcriptPath } from "./history.mjs";
import { messageQueue, workspaceSnapshot } from "./queue.mjs";
import { readDraft } from "./workspace-checkpoint.mjs";
import { pauseAgent, stopAgentTool, recoverableRequest, runAgent, runningRequest } from "./run.mjs";
import { agentStream } from "./stream.mjs";
import { retainSources } from "./upload-lifecycle.mjs";

function requireFileId(fields, id) {
  if (Object.keys(fields).some(key => /^(?:(?:display|file|parent|relative|absolute)_?)?path$/i.test(key)))
    fault("请移除文件路径字段，使用在线文件 ID");
  if (typeof id !== "string" || !id.trim() || id === "." || id === ".." || /[\\/]/.test(id))
    fault("请提供有效的在线文件 ID");
}

function resolveChatFile(files, id, version) {
  const file = files.find(f => f.id === id);
  if (!file) fault("文档不存在", 404);
  if (version === undefined || version === 0) return file;

  // Old clients address a PRD by its parent ID and delivery version.
  const child = files.find(f => f.id === generatedId(id, version, "prd"));
  if (child) return child;
  const output = file.outputs?.find(o => o.version === version);
  if (!output?.prd) fault("未找到指定版本的图文 PRD", 404);
  const children = generatedFiles(file, output);
  files.push(...children.filter(f => !files.some(existing => existing.id === f.id)));
  return children.find(f => f.origin.file === "prd");
}

function queueCommand(path, input) {
  const { action, requestId, question, refs = [], modelId, doc } = input;
  if (!["list", "add", "prioritize", "recall"].includes(action)) fault("未知的队列操作");
  if (action !== "list" && !/^[0-9a-f-]{36}$/i.test(requestId || "")) fault("消息编号无效");
  if (action !== "add") return messageQueue(path, action, { requestId });
  if (typeof question !== "string" || !question.trim() || !Array.isArray(refs)) fault("消息内容无效");
  retainSources(input.chatId, refs);
  return messageQueue(path, action, { requestId, question, refs, doc, ...(modelId && { modelId }), createdAt: Date.now() });
}

function archiveResponse(file, out, input) {
  if (!out.workspaceFiles) return out;
  const { workspaceFiles, workspaceChanges, finishedDelivery, ...chat } = out;
  chat.written = [...new Set([...workspaceFiles, ...(workspaceChanges || [])].map(f => f.id))];
  const delivery = recordWorkspaceFiles(file.id, workspaceFiles, workspaceChanges, input.question,
    input.chatId, out.conversationId, out.answerEntry ?? input.requestId);
  // An acknowledged delivery is already present in the saved workspace.
  if (!delivery || finishedDelivery) return { ...chat, ...(delivery && { delivery }) };
  const summary = [];
  if (delivery.files.length) summary.push("已创建 " + delivery.files.map(f => f.title).join("、"));
  if (delivery.changes.length) summary.push("已处理 " + delivery.changes.length + " 个文件的修改，可打开对应文件预览");
  return { ...chat, answer: summary.join("。") + "。", delivery };
}

export async function agentRoute(url, req, res, files, chats, input) {
  const path = url.pathname;
  const findSession = (file, id) => chats.find(s => s.id === id && relatedFiles(s).includes(file.id));
  if (["/api/agent/history", "/api/agent/draft"].includes(path) && req.method === "GET") {
    requireFileId(Object.fromEntries(url.searchParams), url.searchParams.get("doc"));
    const version = url.searchParams.get("prdVersion");
    const file = resolveChatFile(files, url.searchParams.get("doc"), version === null ? undefined : Number(version));
    const chatId = url.searchParams.get("chatId");
    const session = findSession(file, chatId);
    if (!session)
      fault("会话不存在", 404);
    const storeId = session.storeDoc ?? session.sourceId, storeChat = session.storeChat ?? chatId, tool = url.searchParams.get("tool");
    const identity = transcriptPath(storeId, storeChat);
    if (path === "/api/agent/draft") {
      const id = url.searchParams.get("id");
      requireFileId({}, id);
      const run = (await workspaceSnapshot(identity))?.current ?? pausedRequest(identity);
      if (!run || run.status === "completed" || run.requestId !== url.searchParams.get("requestId") ||
          (run.fileId || session.sourceId) !== file.id) fault("草稿不存在或已结束", 404);
      return readDraft(identity, run, id);
    }
    const work = tool === null && await recoverableRequest(identity);
    const history = agentHistory(storeId, storeChat, tool);
    if (tool === null) {
      const turn = work && history.turns.findLast(t => t.requestId === work.requestId);
      if (turn && !session?.messages.some(m => m.requestId === turn.requestId)) {
        turn.control = work.status === "completed" ? "ready" : "paused";
        turn.editIndex = work.editIndex;
        turn.refsUsed = work.refs;
        turn.fileId = work.fileId || session.sourceId;
      }
    }
    return history;
  }
  if (req.method !== "POST" || !["/api/agent", "/api/agent/pause", "/api/agent/stop-tool", "/api/agent/queue"].includes(path))
    fault("无此接口", 404);
  requireFileId(input, input.doc);
  if (Array.isArray(input.refs)) {
    for (const ref of input.refs) {
      if (["file", "range", "sheet_range"].includes(ref?.kind)) requireFileId(ref, ref.id);
    }
  }
  // Old bookmarks may still carry task-scoped API credentials. New callers use their message.
  delete input.externalApi;
  if (path === "/api/agent" && input.mode === "complete") {
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    // A new file can request suggestions before its first workspace save.
    const title = typeof input.title === "string" ? input.title : resolveChatFile(files, input.doc, input.prdVersion).title;
    return suggestCompletion(title, input, controller.signal);
  }
  const file = resolveChatFile(files, input.doc, input.prdVersion);
  if (path === "/api/agent" && input.mode !== "chat") fault("请通过 Agent 对话创建文件");
  const session = findSession(file, input.chatId);
  if (!session) fault("会话不存在，请刷新工作区", 409);
  const storeId = session.storeDoc ?? session.sourceId, storeChat = session.storeChat ?? session.id;
  if (path === "/api/agent/stop-tool") return stopAgentTool(storeId, storeChat, input.attemptId, input.taskId);
  if (path === "/api/agent/pause") return pauseAgent(storeId, storeChat, input.attemptId);
  if (path === "/api/agent/queue" || input.queued) {
    const store = transcriptPath(storeId, storeChat);
    if (path === "/api/agent/queue")
      return { items: await queueCommand(store, { ...input, doc: file.id }), running: runningRequest(store),
        workspaceRevision: workspaceRow().revision };
    const [head] = await messageQueue(store);
    if (head?.requestId === input.requestId) {
      if ((head.doc || session.sourceId) !== file.id) fault("排队消息与目标文件不符", 409);
      Object.assign(input, { question: head.question, refs: head.refs, modelId: head.modelId });
    } else if (runningRequest(store)?.requestId !== input.requestId) {
      const stored = await recoverableRequest(store);
      if (stored?.requestId !== input.requestId) fault("消息队列已更新", 409, "queue_changed");
    }
    // Deletion can win while the queue is being read, before runAgent claims the session.
    const current = workspaceRow().data?.chats.find(s => s.id === session.id);
    if (!current || sessionStore(current) !== store) fault("会话不存在，请刷新工作区", 409);
  }
  if (input.editIndex !== undefined) {
    if (!Number.isSafeInteger(input.editIndex) || input.editIndex < 0 || input.editIndex >= session.messages.length)
      fault("要编辑的消息不存在", 409);
    if (!targetsFile(session.messages[input.editIndex], session, file))
      fault("重新发送历史提问时需要使用原文件", 409);
  }

  const live = req.headers.accept === "application/x-ndjson" ? agentStream(res) : null;
  try {
    const out = await runAgent({ doc: file, docs: files, session }, input, id => modelConfig("agent", id), live || undefined);
    const result = archiveResponse(file, out, input);
    if (live) live.end("result", result);
    return result;
  } catch (error) {
    if (!live) throw error;
    live.end("error", {
      ...faultBody(error),
      ...(error.tokenUsage && { tokenUsage: error.tokenUsage }),
      ...(error.selectionExpired && { selectionExpired: true }),
    });
  }
}
