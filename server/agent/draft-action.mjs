import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { sceneVersion } from "../../shared/canvas-model.mjs";
import { boardType, sameFileSlot } from "../../shared/workspace-files.mjs";
import { sessionOnline } from "../runtime/session-online.mjs";
import { fault } from "../storage.mjs";
import { forkDrafts } from "../workspace/fork-snapshots.mjs";
import { onlineWorkspace } from "../workspace/online-files.mjs";
import { onlineSnapshots } from "../workspace/online-snapshots.mjs";
import { draftActionKind, pauseKind, pausedRequest, submittedUserEntry } from "./history.mjs";
import { withExistingSession, WorkspaceAnswer, WorkspaceRun } from "./queue.mjs";
import { carriedUploads } from "./upload-lifecycle.mjs";

// The same delivery contract applies to a model finish and a manual handoff.
// New files enter review on normal completion. An explicit paused handoff
// already has the user's acceptance, so it can open directly for editing.
export function workspaceDelivery(workspace, doc, initial, current, drawing) {
  const proposed = current !== initial && current !== (doc.html || "") ? current : null;
  return {
    ...(workspace.entries.length + workspace.changes.length > 0 && {
      workspaceFiles: workspace.files
        ? workspace.deliveryFiles.map(file => ({...file, reviewNew:true}))
        : workspace.deliveryFiles,
      workspaceChanges: workspace.deliveryChanges,
    }),
    ...(drawing && { canvasPatch: drawing, canvasBase: sceneVersion(doc.scene) }),
    proposed,
    ...(proposed !== null && { base: doc.html || "" }),
  };
}

export async function settleDraft(identity, bookmark, stage, draftAction, saved, doc, docs) {
  if (!saved.entries?.length) fault("本次请求没有可接手的草稿", 409);
  const { requestId, conversationId, admission } = bookmark;
  const take = draftAction === "takeover";
  const out = {
    ...carriedUploads(saved.earlierRefs),
    draftAction, conversationId, opened:saved.opened, ...(take && {submitted:saved.submitted}), userEntry: submittedUserEntry(identity, requestId),
    answer: take ? "已保留当前草稿，可直接编辑。" : "已放弃本次草稿。",
    tokenUsage: bookmark.tokenUsage, skillsUsed: saved.skills,
  };
  const online = await sessionOnline(stage, identity);
  let snapshots;
  if (take) {
    const { drafts, selections } = await forkDrafts(identity, docs);
    for (const id of drafts.keys()) if (!saved.inheritedIds?.includes(id)) drafts.delete(id);
    const base = { ...doc, html: saved.baseHtml, scene: saved.baseScene };
    const inherited = drafts.get(doc.id);
    const initial = inherited?.html ?? saved.baseHtml;
    const workspace = onlineWorkspace(docs, doc.id, {
      baseHtml: initial,
      read: () => ({ html: saved.current, ...(boardType(doc.type) && {
        scene: base.scene, drawing: saved.drawingTouched ? saved.drawing : inherited?.drawing,
      }) }),
    }, { entries: saved.entries, changes: saved.changes, drafts });
    const nodes = workspace.effective();
    for (const file of workspace.entries) {
      if (docs.some(f => f.id === file.id) || nodes.some(f => f.id !== file.id && sameFileSlot(f, file)))
        fault("目标位置有同名文件：" + file.title, 409);
      if (file.parent && !nodes.some(f => f.id === file.parent))
        fault("目标父文件已变更：" + file.title, 409);
    }
    Object.assign(out, workspaceDelivery(workspace, base, initial, saved.current, saved.drawing));
    snapshots = onlineSnapshots(online, workspace, undefined, selections);
    await snapshots.prepare(doc.id, [], saved.onlineFiles);
  } else await online.clear();

  // Close the pause and persist a replayable result in one Pi transaction.
  // The host receipt is a valid branch point and informs later turns of the
  // handoff without manufacturing a provider response or another submission.
  const result = await withExistingSession(identity, store => store.commit(async tx => {
    const run = await tx.doc(WorkspaceRun);
    if (run.current || pausedRequest(identity)?.admission !== admission)
      fault("暂停状态已变化，请刷新会话后继续", 409);
    const content = take
      ? "The user stopped this task and took over the created files. They may have edited them. Use current saved versions for subsequent requests."
      : "The user stopped this task and discarded its changes. Ignore the draft IDs and earlier draft versions.";
    const entry = await tx.appendEntry(conversationId, {
      kind: draftActionKind, data: { draftAction }, model: [{ role: "user", content, timestamp: Date.now() }],
    });
    out.answerEntry = entry.id;
    await snapshots?.record(identity, entry.id);
    await tx.appendEntry(conversationId, {
      kind: pauseKind, data: { requestId, status: "settled", draftAction, answerEntry: entry.id },
    });
    const response = JSON.parse(JSON.stringify(out));
    (await tx.doc(WorkspaceAnswer)).result = response;
    run.current = { status: "completed", requestId, draftAction, draftAdmission: admission, fileId: doc.id, refs: saved.refs,
      ...(saved.editIndex !== undefined && { editIndex: saved.editIndex }) };
    return response;
  }, ctx));
  if (!result) fault("会话不存在，请刷新工作区", 409);
  return result;
}
