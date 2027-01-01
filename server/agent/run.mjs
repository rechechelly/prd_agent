import { sharedDrafts } from "./shared-drafts.mjs";
import { childCwd } from "./subagent.mjs";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { selectionScope } from "./selection.mjs";
import { workbookReferences } from "./workbook-references.mjs";
import { prepareReferences } from "./context.mjs";
import { retainSources, carriedUploads } from "./upload-lifecycle.mjs";
import { onlineImages } from "../workspace/online-images.mjs";
import { onlineSnapshots } from "../workspace/online-snapshots.mjs";
import { forkDrafts } from "../workspace/fork-snapshots.mjs";
import { effectiveCanvas } from "../workspace/canvas-tools.mjs";
import { conversationFor } from "./conversation.mjs";
import { createAgentTools, deliveryNote } from "./tools.mjs";
import { runtimeModels } from "./model.mjs";
import { loopPolicy, EndToolRound, compactionSettings, repeatedToolFailures } from "./policy.mjs";
import {
  agentInstructions,
  agentInput,
  pageOutputs,
  prototypeDraftStatus,
  continuationInput,
  correctToolResult,
} from "./prompts.mjs";
import { agentHistory, pausedRequest, pauseKind, transcriptPath, sessionStore, submittedUserEntry } from "./history.mjs";
import { executionTools, liveToolState } from "./tool-supervision.mjs";
import { diagnostic, toolProgress } from "./stream.mjs";
import { requestTokenMeter } from "./token-usage.mjs";
import { contentVersion, onlineWorkspace } from "../workspace/online-files.mjs";
import { captureOutline } from "../capture/assets.mjs";
import { isCapture, previewControl } from "../workspace/html-source.mjs";
import { buildsPageAtRuntime } from "../../shared/html-preview.mjs";
import { workingFiles } from "../workspace/working-files.mjs";
import { loadSessionReviews } from "./session-reviews.mjs";
import { toolReply } from "./text-tool.mjs";
import { discoverSkills, skillRuntime } from "../skills.mjs";
import { boardType } from "../../shared/workspace-files.mjs";
import { settleDraft, workspaceDelivery } from "./draft-action.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { taskEnvironment } from "../runtime/task-environment.mjs";
import { clearRunState, sessionStage } from "../runtime/session-online.mjs";
import { openTaskNetwork } from "../runtime/task-network.mjs";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { calculateContextTokens, estimateContextTokens, estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import { obj, str, opt } from "@earendil-works/pi-schema";
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  defineTool,
  GenerationTask,
  CompactionTask,
  hook,
  hookTask,
} from "@earendil-works/pi-durable";
import { openChatHarness, closeChatHarness, consumeQueued, messageQueue, WorkspaceRun, WorkspaceAnswer, workspaceSnapshot } from "./queue.mjs";
import { draftManifest, readDraft, readWorkspaceCheckpoint, workspaceCheckpoints } from "./workspace-checkpoint.mjs";
import { directory, fault, seal, unseal } from "../storage.mjs";
const active = new Map();
export const isSessionRunning = session => active.has(sessionStore(session));
export const runningRequest = identity => active.get(identity)?.request ?? null;
const validId = (id) => typeof id === "string" && /^[a-f0-9-]{36}$/i.test(id);
const paused = Symbol("paused");
export async function stopAgentTool(docId, sessionId, attemptId, taskId) {
  const run = active.get(transcriptPath(docId, sessionId));
  if (!validId(attemptId) || run?.request.attemptId !== attemptId ||
      run.pause.signal.aborted || !await run.stopTool?.(taskId))
    fault("工具已结束或当前不可停止", 409);
  return { status: "stopping", taskId };
}
export async function pauseAgent(docId, sessionId, attemptId) {
  const identity = transcriptPath(docId, sessionId);
  const run = active.get(identity);
  if (!run && validId(attemptId) && pausedRequest(identity)?.attemptId === attemptId)
    return { status: "paused" };
  if (!validId(attemptId) || !run || run.request.attemptId !== attemptId)
    fault("这次请求已结束或已切换，请查看会话记录", 409);
  run.pause.abort();
  return run.finished;
}
export async function recoverableRequest(identity) {
  const run = active.get(identity);
  if (run?.disconnected()) await run.finished;
  else if (run) return;
  return (await workspaceSnapshot(identity))?.current;
}
export async function runAgent(
  { doc, docs, session, liveFiles },
  req,
  p,
  { progress, signal, reviewDelayMs } = {},
) {
  const ownerId = doc.id;
  const storeDoc = session.storeDoc ?? session.sourceId, storeChat = session.storeChat ?? session.id;
  const identity = transcriptPath(storeDoc, storeChat);
  if (active.has(identity)) fault("这篇文档的助手正在运行", 409, "agent_busy");
  retainSources(session.id, req.refs);
  const requestId = validId(req.requestId) ? req.requestId : randomUUID();
  const attemptId = validId(req.attemptId) ? req.attemptId : requestId;
  const pause = new AbortController();
  let finish;
  active.set(identity, {
    request: { requestId, attemptId, fileId: ownerId },
    pause,
    disconnected: () => signal?.aborted,
    finished: new Promise((resolve) => {
      finish = resolve;
    }),
  });
  let h,
    stage,
    network,
    savePause,
    admitted = false,
    keepCheckpoint = false,
    didPause = false,
    meter;
  try {
    const folder = path.join(directory, "agent");
    await fs.mkdir(folder, { recursive: true });
    if (req.draftAction !== undefined &&
        (!["takeover", "discard"].includes(req.draftAction) || req.queued || req.resumeFrom !== requestId))
      fault("请选择已暂停的请求处理草稿", 409);
    const record = (await workspaceSnapshot(identity))?.current;
    if (record?.status === "completed" && record.requestId === requestId) {
      if ((record.fileId || session.sourceId) !== ownerId) fault("取回请求结果时需要使用原文件", 409);
      if (req.draftAction && (req.draftAction !== record.draftAction || req.draftAdmission !== record.draftAdmission))
        fault("该请求已经结束，请刷新会话", 409);
      return (await workspaceSnapshot(identity, WorkspaceAnswer)).result;
    }
    const bookmark = record?.status === "submitted" ? record : pausedRequest(identity);
    const recovering = bookmark?.status === "submitted" && requestId === bookmark.requestId;
    if (req.draftAction && (bookmark?.status !== "paused" || req.draftAdmission !== bookmark.admission))
      fault("暂停状态已变化，请刷新会话后继续", 409);
    if (!recovering && req.resumeFrom !== bookmark?.requestId &&
        !(record?.status === "completed" && req.resumeFrom === record.requestId))
      fault("暂停状态已变化，请刷新会话后继续", 409);
    const continuing = !!bookmark && req.requestId === bookmark.requestId;
    let saved;
    const stagedOwner = bookmark?.fileId || session.sourceId;
    if (continuing && stagedOwner !== ownerId) fault("继续请求时需要使用原文件", 409);
    // Request IDs govern Pi continuation, not the lifetime of local files.
    // Keep a prior pause recoverable if admitting the next message fails.
    keepCheckpoint = !!bookmark;
    stage = await sessionStage(identity, bookmark?.stage);
    if (bookmark && stagedOwner === ownerId) {
      saved = await readWorkspaceCheckpoint(stage, identity, bookmark);
      if (req.draftAction) {
        const result = await settleDraft(identity, bookmark, stage, req.draftAction, saved, doc, docs);
        keepCheckpoint = false;
        return result;
      }
      // A follow-up can reuse local files without pinning an untouched online
      // body to the old request. A pending edit still needs its original base.
      if (!continuing && saved.current === saved.baseHtml) {
        saved.baseHtml = doc.html ?? "";
        saved.current = saved.baseHtml;
      }
      doc = {
        ...doc,
        html: saved.baseHtml,
        ...(saved.baseScene && { scene: saved.baseScene }),
      };
      req = {
        ...req,
        editIndex: saved.editIndex,
        ...(continuing && { question: saved.question, refs: saved.refs }),
      };
      if (continuing && saved.externalApi && !req.externalApi)
        req.externalApi = JSON.parse(unseal(saved.externalApi));
    }
    if (typeof p === "function") p = p(recovering ? bookmark.modelId : req.modelId);
    // Explicit selections are bound to the saved revision the user selected.
    const scoped = req.refs?.some(ref => ref.kind === "range");
    const { drafts, refs: inherited, selections } = scoped ? { drafts: new Map(), refs: [] } : await forkDrafts(identity, docs);
    if (!scoped) loadSessionReviews(drafts, docs, session, req.editIndex);
    for (const ref of req.refs || []) if (ref.kind === "sheet_range") drafts.delete(ref.id);
    if (saved) for (const id of drafts.keys()) if (!saved.inheritedIds.includes(id)) drafts.delete(id);
    const inheritedFile = drafts.get(ownerId);
    const html = inheritedFile?.html ?? doc.html ?? "";
    let currentHtml = saved?.current ?? html;
    const images = onlineImages(), files = Object.create(null);
    let scope, sheetReferences;
    try {
      const stagedBook = !continuing && saved?.changes?.find(change => change.id === ownerId)?.workbook;
      sheetReferences = workbookReferences(req.refs, stagedBook ? { ...doc, workbook: stagedBook } : doc);
      scope = selectionScope(req.refs, ownerId, doc, continuing ? saved?.appendedLength : 0);
      if (scope && (currentHtml !== html || (continuing && saved?.tableSelection))) {
        const projected = images.projectHtml(currentHtml);
        if (scope.cells && continuing && saved?.tableSelection) scope.restore(projected, saved.tableSelection);
        scope.fragment = scope.read(projected);
      }
      if (scope?.cells) scope.contentVersion = contentVersion(images.projectHtml(currentHtml));
    } catch (error) {
      if (req.queued && error.status) {
        await messageQueue(identity, "rejectSelection", { requestId });
        error.selectionExpired = true;
      }
      throw error;
    }
    const catalog = discoverSkills();
    const priorSkills = (session?.messages || [])
      .slice(0, req.editIndex ?? session?.messages?.length)
      .flatMap((m) => m.skillsUsed || []);
    const skillSet = skillRuntime(catalog, priorSkills);
    for (const name of saved?.skills || [])
      if (catalog.skills.has(name)) skillSet.active.add(name);
    const earlierRefs = saved?.earlierRefs || [];
    if (saved && !continuing) earlierRefs.push(...saved.refs);
    const inheritedUploads = carriedUploads(earlierRefs);
    const priorTurn = continuing && agentHistory(storeDoc, storeChat).turns.findLast(turn => turn.requestId === requestId);
    meter = requestTokenMeter(progress, priorTurn?.tokenUsage);
    const { models, deepseek } = runtimeModels(p, session.contextWindow, meter);
    const model = models.getModel("workspace", p.model);
    const canvas = boardType(doc.type),
      drawing = { patch: saved?.drawing, touched: saved?.drawingTouched ?? !!saved?.drawing };
    const shared = sharedDrafts(continuing && saved?.delegated);
    const workspace = onlineWorkspace(
      docs,
      ownerId,
      {
        baseHtml: html,
        read: () => ({
          html: currentHtml,
          ...(canvas && { scene: doc.scene, drawing: drawing.touched ? drawing.patch : inheritedFile?.drawing }),
        }),
        writeDrawing: (patch) => {
          drawing.touched = true;
          drawing.patch = patch;
        },
        write(value) {
          if (scope) (scope.verifyWrite ?? scope.read)(images.projectHtml(value));
          currentHtml = value;
        },
      },
      { entries: saved?.entries, changes: saved?.changes, images, drafts, readImportFile: shared.readImportFile },
    );
    const documents = saved || drafts.size ? workspace.effective().map(node =>
      node.drawing ? { ...node, scene: [...effectiveCanvas(node).values()] } : node) : docs;
    const references = await prepareReferences(
      documents,
      [
        ...(req.refs || []),
        ...earlierRefs.map(ref => ({ ...ref, historyOnly: true })),
        ...(session?.messages || [])
          .slice(0, req.editIndex ?? session?.messages?.length)
          .flatMap((m) =>
            [...(m.refsUsed || []), ...(m.carriedUploads || [])]
              .filter((r) => r.kind === "upload" || r.kind === "image")
              .map((r) => ({ ...r, historyOnly: true })),
          ),
      ],
      files, scope, model, images, sheetReferences,
    );
    const environment = await taskEnvironment(stage, files, skillSet, identity);
    const { env, inputs, mountSkills, online, childEnvironment } = environment;
    network = await openTaskNetwork(stage, req.externalApi);
    const toolCalls = continuing
      ? priorTurn?.toolCalls.filter(c => c.status !== "running") || saved.toolCalls || []
      : [];
    workspace.snapshots = onlineSnapshots(online, workspace, scope, selections);
    if (!scope) workspace.files = workingFiles(workspace, env.cwd, {
      opened:saved?.opened, submitted:saved?.submitted, conflicts:saved?.conflicts, liveFiles, restoreHtml:images.restoreHtml,
    });
    const snapshot = await workspace.snapshots.prepare(ownerId, references.list, saved?.onlineFiles ?? inherited);
    const currentFile = !scope && doc.type !== "文件夹" ? await workspace.files.get(ownerId) : {...snapshot};
    if (workspace.files) for (const ref of saved?.onlineFiles ?? inherited) {
      if (ref.id !== ownerId && ref.version === undefined &&
          workspace.effective().some(n => n.id === ref.id && n.type !== "文件夹"))
        await workspace.files.get(ref.id);
    }
    const hasFiles = () =>
      workspace.entries.length > 0 || workspace.changes.length > 0;
    const publishDrafts = drafts => {
      if (!drafts.length) return;
      const request = active.get(identity).request;
      if (request.drafts && JSON.stringify(request.drafts) === JSON.stringify(drafts)) return;
      request.drafts = drafts;
      request.draftRevision = (request.draftRevision || 0) + 1;
      progress?.({ drafts });
    };
    const work = workspaceCheckpoints(stage, {
      question: req.question, refs: req.refs || [], earlierRefs, editIndex: req.editIndex,
      externalApi: req.externalApi ? seal(JSON.stringify(req.externalApi)) : undefined,
      baseHtml: doc.html || "", baseScene: canvas ? doc.scene : undefined,
    }, () => ({
      current: currentHtml, delegated: shared.delegated,
      opened:workspace.files?.opened(), submitted:workspace.files?.submitted(), conflicts:workspace.files?.conflicts(),
      onlineFiles: workspace.snapshots.references(), inheritedIds: workspace.inheritedIds,
      tableSelection: scope?.checkpoint?.(), appendedLength: scope?.appendedLength?.(),
      entries: workspace.entries, changes: workspace.changes, drawing: drawing.patch, drawingTouched: drawing.touched,
      skills: [...skillSet.active],
    }), publishDrafts);
    let compactRequest;
    let lastCompactRound = -3;
    const compactTool = defineTool({
      name: "compact_context",
      description: toolDescriptions.compact_context,
      parameters: obj({ focus: opt(str()) }),
      async execute({ focus }, api, context) {
        if (api.env !== env) {
          const child = await api.conversation(api.conversationId, context);
          await child.compact(focus, context);
          return toolReply("Compaction requested for this subtask.");
        }
        if (rounds.size - lastCompactRound < 2)
          return toolReply("Compaction checked recently. Continue the task.", true);
        lastCompactRound = rounds.size;
        compactRequest =
          focus || "Retain requirements, completed actions, target IDs and remaining work";
        return toolReply("Compaction requested before the next inference.");
      },
    });
    const workbookReferenced = references.list.some(ref => ref.type === "表格");
    const named = /^\s*\/skill:([a-z0-9-]+)(?=\s|$)/.exec(
      req.question || "",
    )?.[1];
    if (named && !catalog.skills.has(named)) fault("未安装技能：" + named);
    const isWorkbookAnalysis = (doc.type === "表格" || workbookReferenced || doc.type === "文档" && /<table\b/i.test(currentHtml)) &&
      /统计|汇总|计算|绩效|报价|比价|年表|公式|聚合|核算|合计|占比|排名|集中度|折扣|实付|周报|月报|季报|年报|数据报[表告]|透视|calculate|summari[sz]e|formula|totals?|revenue|commission|performance|group\s+by|pivot|aggregate|subtotal|rollup|breakdown|report|discount|\btop\s*\d+/i.test(req.question || "");
    const usesTaskFiles = /导入|终端|脚本|技能|命令行|附件|import|csv|tsv|excel|xlsx?|attachment|script|skill|python|pandas|polars|duckdb|bash|shell|cli\b|node\b|npm|pip\d*\b/i.test(req.question);
    const scopedImport = !!scope?.cells && (usesTaskFiles || references.hasTableUpload);
    const htmlEditor = !scope && doc.type === "交互 HTML";
    // A newly created HTML file contains the editor's localized starter message.
    const existingPage = htmlEditor && !!currentHtml.trim() &&
      !/<body>\s*<p>(?:请编辑你的 HTML 文档|Edit your HTML document)<\/p>\s*<\/body>/i.test(currentHtml);
    // Quoted UI labels (e.g. “查看文档”) aren't requests for other files.
    const requestText = (req.question || "").replace(/^\s*\/skill:[a-z0-9-]+|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/g, "");
    const outputs = !scope && !named ? pageOutputs(requestText) : {};
    const selectedSkills = named ? [named] : [
      ...(isWorkbookAnalysis ? ["workbook-analysis"] : []),
      ...(outputs.prd ? ["prd-writing"] : []),
    ].filter(name => {
      const skill = catalog.skills.get(name);
      return skill && !skill.manual;
    });
    const focusedHtml = htmlEditor && (!named || named === "html-prototype") &&
      !selectedSkills.includes("prd-writing") &&
      !req.externalApi && !references.hasTableUpload &&
      !references.list.some(ref => !ref.historyOnly && ref.type && ref.id !== ownerId) &&
      !/文件夹|目录|文档|画布|工作簿|表格文件|电子表格|流程图|思维导图|\b(?:folders?|director(?:y|ies)|prd|documents?|canvas|workbooks?|spreadsheets?|excel|xlsx?)\b/i.test(requestText);
    // A prototype built from a brief can use the same generation settings.
    // Keep the full document tools and normal multi-file completion checks.
    const prototypeFromBrief = !scope && doc.type === "文档" && !req.externalApi && !references.hasTableUpload &&
      !isWorkbookAnalysis && (named === "html-prototype" || outputs.html);
    const moarkFlash = (focusedHtml || prototypeFromBrief) && new URL(p.base).hostname === "api.moark.com" &&
      /^deepseek-v4(?:[.]\d+)?-flash(?:-|$)/i.test(p.model);
    const available = new Map();
    const projectedHtml = images.projectHtml(currentHtml, (id, url) => available.set(id, url));
    const promptHtml = scope ? scope.read(projectedHtml) : projectedHtml;
    let preview, editStart;
    if (existingPage && !recovering && (isCapture(currentHtml) || buildsPageAtRuntime(currentHtml))) {
      const live = req.htmlPreview;
      preview = typeof live?.content === "string" && live.content.length > 0 && live.content.length <= 10000 &&
        live.version === contentVersion(currentHtml) ? live : isCapture(currentHtml) && await captureOutline(currentHtml);
      if (preview) {
        currentFile.preview = preview.content;
        const control = focusedHtml && !usesTaskFiles && previewControl(preview.content, req.question);
        if (control) editStart = "const target = document.getElementById('" + control + "');";
        if (preview.truncated) currentFile.sampled = true;
      }
    }
    let issuedCalls = [], toolStart = 0, repeatedFailure;
    const tools = createAgentTools({
      finish: (args, result) => {
        if (issuedCalls.length === 1 && !shared.delegated && args.final_answer?.trim() &&
            result.status === "submitted_for_review" && !result.unsubmitted_ids?.length &&
            !workspace.files?.conflicts().length) return { terminate:true };
      },
      scopedImport,
      workspace,
      image:(id, title) => images.forModel(id, title, model),
      restoreImages: images.restoreHtml,
      scope,
      skillSet,
      mountSkills,
      inputs,
      network,
      compactTool,
      env,
    });
    const harness = () => h;
    const { tools: taskTools, review } = executionTools(shared.bind(tools, { environment, harness, work }), harness, req.question, reviewDelayMs);
    const registry = createRegistry();
    const rounds = new Set();
    const checkToolFailures = repeatedToolFailures();
    let requestTokens = 0;
    let compactions = 0,
      correctionCount = 0;
    const explicitCreation =
      /(?:新建|创建|生成|做一?个|写一?份).{0,35}(?:html|prd|文档|交互原型|画布|文件夹)|\b(?:create|generate|build|make|write)\b.{0,35}\b(?:html|prd|document|workbook|prototype|canvas|folder)\b/i.test(
        requestText,
      ) &&
      !/(?:如何|怎么|能否|是否|不要|不用|不需要).{0,18}(?:新建|创建|生成|写|做)|\b(?:how|do not|don't|avoid|whether)\b.{0,24}\b(?:create|generate|build|make|write)\b/i.test(
        requestText,
      );
    const requestedDocumentUpdate =
      /(?:写(?:入|回|进)|追加|更新|插入|汇总|记录|添加|放)(?:.{0,16})(?:当前|这篇|这份|在线)?文档|文档(?:中|里|末尾).{0,8}(?:追加|添加|插入|更新)|\b(?:write|append|update|add|insert)\b.{0,30}\bdocument\b/i.test(
        requestText,
      );
    function missingWrite(message) {
      return (
        (explicitCreation ||
          ((requestedDocumentUpdate || toolCalls.some(c => c.name === "commit_online_file" && c.status === "failed")) &&
            message?.content?.some(
              (v) =>
                v.type === "text" &&
                /已(?:经)?(?:完成|处理|更新|添加|写入|插入|追加)|已提交|\b(?:completed|updated|added|inserted|appended|submitted)\b/i.test(
                  v.text,
                ),
            ))) &&
        !hasFiles() &&
        !drawing.patch &&
        currentHtml === html &&
        !message?.content?.some(
          (v) =>
            v.type === "text" &&
            /[？?]|请(?:先)?(?:确认|提供|补充)|please (?:confirm|provide|clarify)/i.test(v.text),
        )
      );
    }

    let draftStatusShown = false;
    const sharedExt = defineExtension({
      name: "papersail.workspace",
      tools: taskTools.filter(t => t.name !== "subagent"),
      tasks: [review],
      hooks: [work.resultHook],
    });
    const ext = defineExtension({
      name: "documents",
      tools: taskTools.filter(t => t.name === "subagent"),
      tasks: [EndToolRound],
      hooks: [
        toolProgress(toolCalls, progress),
        hook(CompactionTask, {
          beforeCompact() {
            compactions++;
            progress?.({ label: "正在压缩较早的会话上下文" });
          },
        }),
        hook(GenerationTask, {
          beforeProviderRequest({ model, payload }) {
            if (((focusedHtml && deepseek) || moarkFlash) && model.api === "openai-completions")
              return { payload: { ...payload, temperature: 0.1, ...(moarkFlash && {thinking:{type:"disabled"}}) } };
          },
          beforeRequest({ messages }) {
            const context = !draftStatusShown && rounds.size >= (editStart ? 1 : 4) && !scope &&
              doc.type === "交互 HTML" && currentHtml === html && !hasFiles()
              ? prototypeDraftStatus(messages, editStart) : messages;
            requestTokens = estimateContextTokens(context).tokens;
            progress?.({ label: "正在等待模型响应", contextTokens: requestTokens });
            if (context !== messages) {
              draftStatusShown = true;
              return { messages: context };
            }
          },
          afterResponse(message) {
            if (message.stopReason === "error" || message.stopReason === "aborted") return;
            issuedCalls = message.content.filter(part => part.type === "toolCall");
            toolStart = toolCalls.length;
            const contextTokens = calculateContextTokens(message.usage) || requestTokens + estimateMessageTokens(message);
            progress?.({ label: "已收到模型响应", contextTokens });
          },
          afterTools(assistant) {
            work.committed();
            rounds.add(assistant);
            repeatedFailure = checkToolFailures(issuedCalls, toolCalls.slice(toolStart));
            if (repeatedFailure || compactRequest !== undefined)
              return { tasks: [hookTask(EndToolRound, null)] };
          },
          async onYield(message) {
            if (message.stopReason !== "stop") return;
            const conflicts = workspace.files?.conflicts();
            if (conflicts?.length && correctionCount < loopPolicy.maxCorrections) {
              correctionCount++;
              return { kind:"continue", continue:"Unresolved edits: " + JSON.stringify(conflicts.map(([,data]) => data)) +
                ". Fetch each latest draft with get_online_file, merge the local changes while preserving peer edits and resubmit. Resolve these conflicts yourself." };
            }
            if (workspace.files && correctionCount < loopPolicy.maxCorrections && toolCalls.some(c =>
                ["write", "edit", "bash", "embed_view_screenshots", "commit_online_file"].includes(c.name))) {
              const pending = await workspace.files.pending();
              if (pending.length) {
                correctionCount++;
                return { kind:"continue", continue:"Unsubmitted local edits for ids " + JSON.stringify(pending) +
                  ". Submit each requested edit with commit_online_file. Fix reported errors first. Do not submit experiments or claim unsubmitted changes." };
              }
            }
            if (
              correctionCount < loopPolicy.maxCorrections &&
              (missingWrite(message) || toolCalls.at(-1)?.status === "failed")
            ) {
              correctionCount++;
              progress?.({ label: "正在核对工具结果并修正" });
              return {
                kind: "continue",
                continue: scope ? "Check tool results. Answer questions directly. Submit edits with the tool bound to this selection." : correctToolResult,
              };
            }
          },
        }),
      ],
    });
    registry.install(sharedExt);
    registry.install(ext);
    h = await openChatHarness(
      identity,
      {
        models,
        registry,
        env: async ({ conversationId, cwd }) => cwd === childCwd ? (await childEnvironment(conversationId)).env : env,
        settings: loopPolicy.settings,
      },
    );
    const root = bookmark
      ? await h.conversation(bookmark.conversationId, ctx)
      : await conversationFor(h, session, req.editIndex);
    if (bookmark?.status === "submitted" && !recovering) {
      await root.abort(ctx);
      await root.waitForIdle(ctx);
    }
    const config = {
      model: { provider: "workspace", modelId: p.model },
      compaction: compactionSettings(session.contextWindow),
      ...(deepseek && { thinkingLevel: "off" }),
      extensions: [sharedExt, ext],
      tools: taskTools,
      modelTools: null,
      maxTurns: loopPolicy.maxTurns,
      instructions: agentInstructions({
        canvas,
        references,
        skills: skillSet.instructionsFor(selectedSkills),
        doc,
        focusedHtml,
        scoped: !!scope, scopedImport,
        workbookReferenced,
        hasPictures: !!references.pictures.length,
        externalApi: req.externalApi,
      }),
    };
    let skillContext = "";
    if (selectedSkills.length) {
      skillContext = skillSet.load(selectedSkills, { explicit: !!named }) + "\n";
      await mountSkills();
    }
    await root.configure(config, ctx);
    const currentPictures = [];
    if (scope) {
      for (const id of new Set(scope.imageIds)) {
        if (available.has(id)) currentPictures.push(await images.forModel(id, doc.title, model));
        if (currentPictures.length === 4) break;
      }
    } else {
      for (const url of [...available.values()].slice(0, 4)) {
        const comma = url.indexOf(",");
        if (url.length - comma - 1 < 3_000_000)
          currentPictures.push({ type: "image", mimeType: url.slice(5, url.indexOf(";")), data: url.slice(comma + 1) });
      }
    }
    const content = agentInput({
      canvas,
      currentFile,
      focusedHtml,
      editStart,
      blankHtml:htmlEditor && !existingPage,
      doc: canvas || doc.type === "表格" ? documents.find(node => node.id === ownerId) : doc,
      docs: documents,
      html: promptHtml,
      req,
      references,
      skillContext,
      images: currentPictures,
    });
    const publishLive = liveToolState(active.get(identity), toolCalls, progress, h);
    async function observeSubmission(submission) {
      const abort = () => {
        void root.abort(ctx).catch(() => {});
      };
      signal?.addEventListener("abort", abort, { once: true });
      pause.signal.addEventListener("abort", abort, { once: true });
      if (signal?.aborted || pause.signal.aborted) abort();
      let watch;
      try {
        progress?.({ label: "正在等待模型响应" });
        let previous = "",
          lastPartial = 0;
        const update = async (view) => {
          await publishLive(view.docs["pi.live"]);
          work.committed(view.docs["pi.live"]?.tools || []);
          if (!progress) return;
          const state = view.docs["pi.live"]?.generation;
          if (!state) {
            previous = "";
            return;
          }
          const text =
            state.message?.content
              ?.filter((c) => c.type === "text")
              .map((c) => c.text)
              .join("") || "";
          if (!state.retry && !text) return;
          const label = state.retry ? "模型请求失败，正在重试：" + diagnostic(state.retry.error) : "模型正在输出";
          const partial = text.slice(-480);
          if (
            previous === label + partial ||
            (partial && Date.now() - lastPartial < 500)
          )
            return;
          previous = label + partial;
          if (partial) lastPartial = Date.now();
          progress({ label, partial });
        };
        watch = await root.watch(ctx, { min: 1, max: 1 });
        await update(watch.value);
        watch.start(async (call) => {
          if (call.kind === "value") await update(call.value);
        });
        const result = await submission.wait(ctx);
        if ((pause.signal.aborted || signal?.aborted) && result.reason === "aborted") {
          await root.waitForIdle(ctx);
          throw paused;
        }
        if (repeatedFailure) fault(repeatedFailure, 422);
        return result;
      } finally {
        signal?.removeEventListener("abort", abort);
        pause.signal.removeEventListener("abort", abort);
        await watch?.stop();
        await publishLive();
      }
    }
    async function waitSubmission(submission) {
      let result = await observeSubmission(submission);
      while (compactRequest !== undefined && result.status === "done") {
        const focus = compactRequest;
        compactRequest = undefined;
        progress?.({ label: "正在压缩较早的对话" });
        const taskId = await root.compact(focus, ctx);
        const abort = () => {
          void root.abort(ctx).catch(() => {});
        };
        pause.signal.addEventListener("abort", abort, { once: true });
        signal?.addEventListener("abort", abort, { once: true });
        if (pause.signal.aborted || signal?.aborted) abort();
        let task;
        try {
          task = await h.waitForTask(taskId, ctx);
          if (pause.signal.aborted || signal?.aborted) {
            await root.waitForIdle(ctx);
            throw paused;
          }
        } finally {
          pause.signal.removeEventListener("abort", abort);
          signal?.removeEventListener("abort", abort);
        }
        const outcome = task.state.outcome;
        let note = "No earlier history to compact. ";
        if (outcome.status !== "completed") note = "Compaction incomplete. Work preserved. ";
        else if (outcome.result?.submissionId !== undefined) {
          const placed = await h.submission(outcome.result.submissionId, ctx);
          const receipt = await placed?.wait(ctx);
          note =
            receipt?.status === "done" || receipt?.status === "placed"
              ? "Earlier turns compacted. "
              : "Summary skipped. ";
        }
        const next = await admit(
          {
            type: "input",
            requestId: randomUUID(),
            content: [{ type: "text", text: note + "Continue the original task." }],
          },
        );
        result = await observeSubmission(next);
      }
      return result;
    }
    let associated = recovering ? bookmark : undefined;
    async function admit(draft, { initial = false } = {}) {
      const admission = randomUUID();
      const snapshot = await work.snapshot();
      work.bind(admission, root.id);
      const next = {
        status: "submitted", admission, snapshot, requestId, fileId: ownerId,
        stage: path.basename(stage), conversationId: root.id,
        ...(p.modelId && { modelId: p.modelId }),
        refs: req.refs || [],
        ...(req.editIndex !== undefined && { editIndex: req.editIndex }),
      };
      const id = await root.commit(async (tx) => {
        if (initial && req.queued) await consumeQueued(tx, requestId);
        const id = await root.admit(tx, draft);
        (await tx.doc(WorkspaceRun)).current = { ...next, submissionId: id };
        if (initial && bookmark) await tx.appendEntry(root.id, {
          kind: pauseKind, data: {
            requestId: bookmark.requestId, status: continuing ? "resumed" : "followed",
          },
        });
        return id;
      }, ctx);
      associated = { ...next, submissionId: id };
      keepCheckpoint = admitted = true;
      if (initial && !continuing)
        await workspace.snapshots.record(identity, submittedUserEntry(identity, requestId), false);
      return h.submission(id, ctx);
    }
    savePause = async () => {
      const drafts = workspace.entries.length ? await readDraft(identity, associated) : [];
      await root.commit(async tx => {
        (await tx.doc(WorkspaceRun)).current = null;
        await tx.appendEntry(root.id, {
          kind: pauseKind, data: {
            status: "paused", requestId, attemptId, fileId: ownerId, stage: associated.stage, ...inheritedUploads,
            ...(drafts.length && { drafts }),
            tokenUsage: meter.snapshot() ?? null,
            snapshot: associated.snapshot, admission: associated.admission,
            ...(req.editIndex !== undefined && { editIndex: req.editIndex }), refs: req.refs || [],
          },
        });
      }, ctx);
    };
    let sub;
    if (recovering) {
      work.bind(bookmark.admission, root.id);
      keepCheckpoint = admitted = true;
      sub = await h.submission(bookmark.submissionId, ctx);
      const receipt = await sub.status(ctx);
      if (receipt.status === "unanswered" && receipt.reason === "aborted")
        sub = await admit({ type: "continue", requestId: attemptId });
      else h.resume();
    } else {
      sub = await admit(continuing
        ? { type: "continue", requestId: attemptId === requestId ? randomUUID() : attemptId }
        : { type: "input", content, requestId }, { initial: true });
    }
    progress?.({ label: "请求已提交", canPause: true });
    if (saved?.entries?.length) publishDrafts(draftManifest(saved.entries));
    let settled = await waitSubmission(sub);
    const answerModel = async () =>
      settled.answer
        ? (
            await root.commit(
              (tx) => tx.entry(AssistantEntry, settled.answer),
              ctx,
            )
          )?.model?.[0]
        : undefined;
    const finishingCall = model => model?.stopReason === "toolUse" &&
      model.content.findLast(v => v.type === "toolCall" &&
        v.name === "commit_online_file" && deliveryNote(v.arguments));
    const answerText = (model) =>
      deliveryNote(finishingCall(model)?.arguments) || model?.content
        ?.filter((v) => v.type === "text")
        .map((v) => v.text)
        .join("")
        .trim() || "";
    let modelReply = await answerModel();
    let lastState,
      stalls = 0;
    // Pi ends a length-limited response without executing its calls. Leave the
    // assistant entry intact so Pi can pair missing results on the next request.
    while (settled.status === "done" && modelReply?.stopReason !== "length") {
      const emptyResult =
        !hasFiles() &&
        !drawing.patch &&
        currentHtml === html &&
        !answerText(modelReply);
      if (!emptyResult) break;
      const state = createHash("sha256")
        .update(
          JSON.stringify([
            workspace.deliveryFiles,
            workspace.deliveryChanges,
            currentHtml,
            drawing.patch,
          ]),
        )
        .digest("hex");
      stalls = state === lastState ? stalls + 1 : 0;
      if (stalls >= loopPolicy.maxStalledContinuations)
        fault("自动续写后仍未完成，未收到完整结果。本次处理已停止。", 502);
      lastState = state;
      progress?.({ label: "正在检查尚未完成的操作" });
      const retry = await admit({
        type: "input",
        requestId: randomUUID(),
        content: continuationInput(!!scope),
      });
      settled = await waitSubmission(retry);
      modelReply = await answerModel();
    }
    if (hasFiles() && !workspace.files && toolCalls.at(-1)?.status === "failed")
      fault(
        "最后一次文件操作未成功，未提交这一批改动。请查看执行记录中的工具错误。",
        409,
      );
    if (settled.status !== "done") {
      const detail = diagnostic(settled.detail || modelReply?.errorMessage);
      fault(
        "模型任务未完成（" +
          String(settled.reason || settled.status) +
          "）" +
          (detail ? " · " + detail : "") +
          (references.pictures.length && /image|vision|multimodal/i.test(detail)
            ? "。请检查模型是否支持图片输入。"
            : ""),
        502,
      );
    }
    const truncated = modelReply?.stopReason === "length";
    const text = answerText(modelReply);
    if (!truncated) {
      if (canvas && !hasFiles() && !drawing.patch && !text)
        fault("未生成画布预览（未收到有效的绘图指令），可以重新发送或缩小绘制范围。", 502);
      if (!canvas && !hasFiles() && currentHtml === html && !text)
        fault("模型输出中断，本轮未写入文档，也没有完整答复。请重新发送。", 502);
      if (missingWrite(modelReply))
        fault("Agent 未提交请求的文件改动，请检查当前会话的要求后重试。", 502);
    }
    const finalContext = await root.context(ctx);
    const lastCall = finishingCall(modelReply);
    const receipt = lastCall && finalContext.entries.findLast(e => e.id > settled.answer && e.kind === "pi.tool-result" &&
        e.model?.[0]?.toolCallId === lastCall.id && !e.model[0].isError);
    // The coordinator has had its normal bounded correction opportunities.
    // Never present an unresolved child edit as a successful delivery.
    const answer = workspace.files?.conflicts().length ?
      "仍有子任务的修改未合并。已保留工作副本，审阅中只包含成功提交的版本。" :
      truncated ? text : text ||
      (drawing.patch
        ? "画布修改已生成，可在左侧预览后采用。"
        : "已生成正文修改，可预览后采用。");
    const out = {
      answer,
      ...(truncated && { stopReason: "length" }),
      ...inheritedUploads,
      userEntry: submittedUserEntry(identity, requestId),
      ...workspaceDelivery(workspace, doc, html, currentHtml, drawing.patch),
      ...(workspace.files && {opened:workspace.files.opened(), submitted:workspace.files.submitted()}),
      conversationId: root.id,
      answerEntry: receipt?.id ?? settled.answer,
      ...(receipt && { finishedDelivery: true }),
      tokenUsage: meter.snapshot(),
      contextTokens: estimateContextTokens(finalContext).tokens,
      compactions,
      skillsUsed: [...skillSet.active],
      toolCalls,
    };
    await workspace.snapshots.record(identity, out.answerEntry);
    // A lost HTTP response can be retrieved by request ID without re-executing the model.
    await root.commit(async tx => {
      (await tx.doc(WorkspaceAnswer)).result = JSON.parse(JSON.stringify(out));
      (await tx.doc(WorkspaceRun)).current = { status: "completed", requestId, fileId: ownerId, refs: req.refs || [],
        ...(req.editIndex !== undefined && { editIndex: req.editIndex }) };
    }, ctx);
    keepCheckpoint = false;
    return out;
  } catch (error) {
    if (error !== paused) {
      error.tokenUsage = meter?.snapshot();
      if (admitted) {
        const current = (await h.snapshot(WorkspaceRun, ctx))?.current;
        const sub = current && await h.submission(current.submissionId, ctx);
        const state = await sub?.status(ctx);
        if (state?.status === "done" || state?.status === "unanswered") {
          await h.commit(async tx => { (await tx.doc(WorkspaceRun)).current = null; }, ctx);
          keepCheckpoint = false;
        }
      }
      throw error;
    }
    await savePause();
    keepCheckpoint = didPause = true;
    return { status: "paused", requestId };
  } finally {
    try {
      if (h) await closeChatHarness(identity, h);
    } finally {
      try {
        network?.close();
        if (stage && !keepCheckpoint) await clearRunState(stage);
      } finally {
        active.delete(identity);
        finish({ status: didPause ? "paused" : "ended" });
      }
    }
  }
}
