import { sceneVersion } from "../../shared/canvas-model.mjs";
import { isPendingReview, reviewStarted } from "../../shared/chat-sessions.mjs";
import { replayWorkbookEdit } from "../../shared/workbook-review.mjs";
import { contentVersion } from "../workspace/online-files.mjs";

// An unresolved submission belongs to its chat, even when the next message
// starts from another file. Never layer a review over a changed saved base.
export function loadSessionReviews(drafts, docs, session, editIndex) {
  const messages = session.messages || [];
  const prefix = messages.slice(0, editIndex ?? messages.length);
  const reviews = new Map();
  for (const msg of prefix) {
    if (isPendingReview(msg)) reviews.set(msg.fileId || session.sourceId, msg);
  }
  const allowed = editIndex == null ? null : new Set(prefix.flatMap(msg => msg.written || []));
  for (const node of docs) {
    const item = reviews.get(node.id) || ((!allowed || allowed.has(node.id)) &&
      node.externalReviews?.findLast(r => r.chatId === session.id && isPendingReview(r)));
    if (!item || reviewStarted(item)) continue;
    if (typeof item.proposed === "string" && (node.html || "") === item.base) {
      drafts.set(node.id, {html:item.proposed});
    } else if (item.canvasPatch && sceneVersion(node.scene) === item.canvasBase) {
      drafts.set(node.id, {drawing:item.canvasPatch});
    } else if (item.workbook && JSON.stringify(node.workbook) === JSON.stringify(item.workbookBase)) {
      drafts.set(node.id, {workbook:item.workbook});
    } else if (item.workbookEdit && node.workbook &&
        contentVersion(JSON.stringify(node.workbook)) === item.workbookEdit.baseVersion) {
      const workbook = replayWorkbookEdit(node.workbook, item.workbookEdit);
      if (contentVersion(JSON.stringify(workbook)) === item.workbookEdit.version)
        drafts.set(node.id, {workbook, workbookEdit:item.workbookEdit});
    }
  }
}
