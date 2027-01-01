import { ui } from "../i18n.js";
import { isPendingReview, relatedFiles, reviewChatIds, sessionName as nameForSession, targetsFile } from "../../shared/chat-sessions.mjs";
import { changed } from "../service";
export const sessionName = s => nameForSession(s, ui("新会话"));
export const chats = [];
const selected = new WeakMap();
export function newSession(file) {
  const session = { id: crypto.randomUUID(), sourceId: file.id, messages: [], updatedAt: 0 };
  chats.push(session);
  changed();
  chooseSession(file, session);
  return session;
}
export function sessions(file) {
  if (!file) return [];
  const owner = file.pendingCreate || file.pendingDelete;
  return chats.filter(s => owner === s.id || (!file.pendingCreate && relatedFiles(s).includes(file.id)))
    .sort((a,b) => Number(b.id === owner) - Number(a.id === owner) || (b.lastAskedAt ?? b.updatedAt) - (a.lastAskedAt ?? a.updatedAt));
}
export function chooseSession(file, session) {
  selected.set(file, session);
  session.closed = false;
}
export function latestSession(file) {
  const latest = sessions(file)[0] || newSession(file);
  chooseSession(file, latest);
}
export function selectedSession(file) {
  if (!file) return;
  const current = selected.get(file);
  if (current && chats.includes(current) && relatedFiles(current).includes(file.id)) return current;
  latestSession(file);
  return selected.get(file);
}

// Older deliveries didn't store a chat ID. Only infer one when the writer is unique.
function legacyWriter(file) {
  const writers = chats.filter(s => s.deferred ? s.fileIds.includes(file.id)
    : s.messages.some(m => m.written?.includes(file.id)));
  return writers.length === 1 ? writers[0] : undefined;
}

export function currentReview(file, session = selectedSession(file)) {
  if (!session) return;
  const direct = session.messages.findLast(m => targetsFile(m, session, file) && isPendingReview(m));
  if (direct) return direct;
  const reviews = file.externalReviews?.filter(isPendingReview);
  if (!reviews?.length) return;
  // A deleted chat must not leave an inaccessible review on the file.
  return reviews.findLast(r => r.chatId === session.id) || reviews.find(r =>
    r.chatId ? !chats.some(s => s.id === r.chatId) : (legacyWriter(file) || session) === session);
}

export function pendingFiles(session, files) {
  const pending = new Set(session.messages.filter(isPendingReview).map(m => m.fileId || session.sourceId));
  const linked = new Set(relatedFiles(session));
  return files.filter(file => {
    if (file.pendingCreate || file.pendingDelete) return (file.pendingCreate || file.pendingDelete) === session.id;
    if (pending.has(file.id)) return true;
    if (!linked.has(file.id)) return false;
    const ids = reviewChatIds(file);
    return ids?.includes(session.id) || (ids?.includes(null) && legacyWriter(file) === session);
  });
}
