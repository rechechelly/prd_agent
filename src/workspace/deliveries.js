import { isPendingReview } from "../../shared/chat-sessions.mjs";
import { ui } from "../i18n.js";
import { boardType, generatedFiles, receivedDeliveryRuns, sameFileSlot, storedDocumentType } from "../../shared/workspace-files.mjs";
import { sceneVersion } from "../../shared/canvas-model.mjs";
import { emptyHtml } from "./html-source";
import { lastVersion } from "../../shared/migrate-directory.mjs";
import { prependDirectoryFiles } from "./directory";
import { workbookPreview, workbookVersion } from "./workbook-review";
import { createWorkbook } from "../../shared/workbook.mjs";

const conflicts = (live, base, proposed) => proposed !== undefined && live !== base && live !== proposed;

async function applyWorkspaceFiles(docs, folders, output, documentBody) {
  const directory = () => new Map([...docs, ...folders].map(f => [f.id, f]));
  const initial = directory(), versions = new Map(), generated = new Map();
  const [board] = await Promise.all([
    output.files.some(f => f.drawing && boardType(f.type) && !(f.reviewNew && output.chatId)) && import("./board"),
    ...output.files.filter(f => f.workbookEdit && !initial.has(f.id)).map(async file => {
      const book = await workbookPreview(createWorkbook(), file.workbookEdit);
      if (!book) throw Error(ui("无法恢复新工作簿的初始版本"));
      generated.set(file.id, book);
    }),
    ...output.changes.filter(c => c.workbookEdit).map(async change => {
      const book = initial.get(change.id)?.workbook;
      if (book) versions.set(change.id, { book, version: await workbookVersion(book) });
    }),
  ]);
  // Recheck targets and receipts after async hashing before applying the delivery atomically.
  const all = directory();
  const added = output.files.filter(f => !all.has(f.id))
    .map(({ drawing, workbookEdit, reviewNew, ...f }) => {
      if (reviewNew && output.chatId) {
        f.pendingCreate = output.chatId;
        const review = {chatId:output.chatId, runId:output.runId};
        if (boardType(f.type)) {
          f.scene = [];
          Object.assign(review, {canvasPatch:drawing || {elements:[],remove:[]}, canvasBase:sceneVersion([])});
        } else if (f.type === "表格") {
          const workbook = workbookEdit ? generated.get(f.id) : f.workbook;
          if (!workbook) throw Error(ui("无法恢复新工作簿的初始版本"));
          f.workbook = createWorkbook();
          Object.assign(review, {workbook, workbookBase:f.workbook});
        } else if (f.type !== "文件夹") {
          const rich = f.type === "文档";
          const proposed = rich ? documentBody(f.html || "") : f.html;
          f.html = rich ? "<p></p>" : "";
          Object.assign(review, {proposed, base:f.html});
        }
        if (isPendingReview(review)) f.externalReviews = [review];
        return f;
      }
      if (boardType(f.type))
        f.scene = drawing ? board.proposedScene([], drawing) : [];
      else if (f.type === "交互 HTML") f.html ??= emptyHtml(f.title);
      else if (f.type === "文档") f.html = documentBody(f.html || "<p></p>");
      else if (f.type === "表格" && workbookEdit) {
        f.workbook = generated.get(f.id);
        if (!f.workbook) throw Error(ui("无法恢复新工作簿的初始版本"));
        f.workspaceChangeRuns = [output.runId];
      }
      return f;
    });
  const changes = output.changes.filter(
    (c) => !receivedDeliveryRuns(all.get(c.id)).includes(output.runId),
  );
  const projected = new Map(all);
  const reviews = new Map();
  for (const f of added) projected.set(f.id, f);
  for (const c of changes) {
    const f = all.get(c.id);
    if (c.delete && (!output.chatId || f?.pendingCreate || f?.pendingDelete || f?.type === "文件夹" ||
        [...projected.values()].some(item => item.parent === c.id)))
      throw Error(ui("无法删除已有子项或待审阅的文件"));
    const live = f?.html || "";
    const bodyChanged = c.html !== undefined && c.html !== c.base.html && c.html !== live;
    const currentBook = c.workbook && JSON.stringify(f?.workbook);
    const source = versions.get(c.id);
    const bookChanged = c.workbookEdit ? source?.version !== c.workbookEdit.version :
      c.workbook && JSON.stringify(c.workbook) !== currentBook;
    if (
      !f ||
      conflicts(f.title, c.base.title, c.title) ||
      conflicts(f.parent || "", c.base.parent, c.parent) ||
      (bodyChanged && storedDocumentType(f.type) !== "文档" && c.base.html !== undefined && live !== c.base.html) ||
      (c.workbookEdit && (!source || source.book !== f.workbook ||
        (bookChanged && source.version !== c.workbookEdit.baseVersion))) ||
      (bookChanged && !c.workbookEdit && currentBook !== JSON.stringify(c.base.workbook)) ||
      (c.base.scene !== undefined && sceneVersion(f.scene) !== c.base.scene)
    )
      throw Error(ui("目标文件在任务期间已变更，请刷新并核对：") + c.base.title);
    if (bodyChanged || c.drawing || bookChanged) {
      reviews.set(c.id, {
        ...(output.chatId && { chatId: output.chatId, runId: output.runId }),
        ...(bodyChanged && { proposed: c.html, base: c.base.html ?? live }),
        ...(c.drawing && { canvasPatch: c.drawing, canvasBase: c.base.scene }),
        ...(bookChanged && (c.workbookEdit ? { workbookEdit: c.workbookEdit } :
          { workbook: c.workbook, workbookBase: c.base.workbook })),
      });
    }
    projected.set(c.id, {
      ...f,
      ...(c.title !== undefined && { title: c.title }),
      ...(c.parent !== undefined && { parent: c.parent }),
    });
  }
  for (const id of [...added.map((f) => f.id), ...changes.map((c) => c.id)]) {
    const f = projected.get(id);
    const before = all.get(id);
    const pathChanged = !before || before.title !== f.title || (before.parent || "") !== (f.parent || "");
    if (pathChanged && [...projected.values()].some(p => p.id !== id && sameFileSlot(p, f)))
      throw Error(ui("目标位置有同名文件：") + f.title);
    const seen = new Set([id]);
    let parent = f.parent;
    while (parent) {
      if (!projected.has(parent) || seen.has(parent))
        throw Error(ui("目标父文件已变更：") + f.title);
      seen.add(parent);
      parent = projected.get(parent).parent;
    }
  }
  for (const c of changes) {
    const f = all.get(c.id);
    if (c.delete) f.pendingDelete = output.chatId;
    if (c.title !== undefined) f.title = c.title;
    if (c.parent !== undefined) f.parent = c.parent;
    if (reviews.has(c.id)) (f.externalReviews ||= []).push(reviews.get(c.id));
    if (output.runId) {
      f.workspaceChangeRuns = [...receivedDeliveryRuns(f), output.runId];
      delete f.workspaceChangeRun;
    }
  }
  prependDirectoryFiles(folders, docs, added);
  for (const f of added) all.set(f.id, f);
  return [
    ...output.files.map((f) => f.id),
    ...output.changes.map((c) => c.id),
  ]
    .map((id) => all.get(id))
    .filter(Boolean);
}
export function applyDelivery(docs, folders, d, output, title, documentBody) {
  if (Array.isArray(output.files)) return applyWorkspaceFiles(docs, folders, output, documentBody);
  const existing =
    output.runId && docs.filter((f) => f.origin?.runId === output.runId);
  if (
    existing?.length &&
    ["prd", "html"].every(
      (k) => !output[k] || existing.some((f) => f.origin.file === k),
    )
  )
    return existing;
  const version = lastVersion(d) + 1,
    suffix = version > 1 ? " · v" + version : "";
  const children = generatedFiles(d, {
    ...output,
    version,
    fileNames: {
      prd: title + ui(" · 图文 PRD") + suffix,
      html: title + ui(" · 交互 HTML") + suffix,
    },
  });
  if (output.prd)
    children.find((c) => c.type === "文档").html = documentBody(output.prd);
  if (output.runId)
    for (const child of children) child.origin.runId = output.runId;
  prependDirectoryFiles(folders, docs, children);
  d.lastOutputVersion = version;
  return children;
}
