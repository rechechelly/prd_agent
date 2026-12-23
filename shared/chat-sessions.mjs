export const DEFAULT_CONTEXT_WINDOW = 200_000;
export const MIN_CONTEXT_WINDOW = 32_000;
export const isContextWindow = value => Number.isSafeInteger(value) && value >= MIN_CONTEXT_WINDOW;

// A user turn establishes its file context. Only mutations in its answer link outputs.
export function relatedFiles(session) {
  if (session.deferred) return session.fileIds;
  const ids = new Set([session.sourceId, ...(session.recoveredFiles || [])]);
  for (const turn of session.messages || []) {
    if (turn.fileId) ids.add(turn.fileId);
    for (const id of turn.written || []) ids.add(id);
  }
  return [...ids];
}
// Bound the work before normalizing whitespace, even for pasted source files.
export function questionLabel(text) {
  const prefix = text.length > 100 ? text.slice(0, 99).replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
  return prefix.replace(/\s+/g, " ").trim();
}
export const sessionName = (s, fallback = "新会话") =>
  questionLabel(s.name || s.messages?.[0]?.q || s.pausedQuestion || s.failedAttempts?.[0]?.q || fallback) || fallback;
export const targetsFile = (message, session, file) => (message.fileId || session.sourceId) === file.id;

export function isPendingReview(item) {
  return !item.resolved && (typeof item.proposed === "string" || !!(item.canvasPatch || item.workbook || item.workbookEdit));
}

// Directory entries only need the owners, never a second copy of review bodies.
export function reviewChatIds(file) {
  if (file.deferred) return file.reviewChatIds;
  const owners = file.externalReviews?.filter(isPendingReview).map(item => item.chatId || null);
  if (owners?.length) return [...new Set(owners)];
}
