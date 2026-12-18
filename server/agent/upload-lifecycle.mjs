import { db } from "../storage.mjs";

// Queues and paused requests live outside the workspace JSON. Retain their
// uploads before the first await, even if the client never saves an answer.
db.exec(`CREATE TABLE IF NOT EXISTS chat_attachment_uses(
  chat_id TEXT NOT NULL, attachment_id TEXT NOT NULL, submitted INTEGER NOT NULL,
  PRIMARY KEY(chat_id, attachment_id)
)`);

export function trackUpload(chatId, ref) {
  if (chatId && ref.characters != null)
    db.prepare("INSERT INTO chat_attachment_uses VALUES(?,?,0)").run(chatId, ref.id);
}

export function retainSources(chatId, refs = []) {
  if (!Array.isArray(refs)) return;
  for (const ref of refs) {
    if (ref?.kind !== "upload" || typeof ref.id !== "string") continue;
    db.prepare(`INSERT OR REPLACE INTO chat_attachment_uses
      SELECT ?,id,1 FROM chat_attachments WHERE id=? AND characters IS NOT NULL`).run(chatId, ref.id);
  }
}

function visitUploads(sessions, visit) {
  for (const session of sessions) {
    for (const turns of [session.messages, session.failedAttempts]) {
      if (!Array.isArray(turns)) continue;
      for (const turn of turns) {
        for (const refs of [turn?.refsUsed, turn?.carriedUploads]) {
          if (!Array.isArray(refs)) continue;
          for (const ref of refs) if (ref?.kind === "upload" && typeof ref.id === "string") visit(ref.id);
        }
      }
    }
  }
}

// Run in the workspace deletion transaction. Only new source uploads have
// per-upload IDs. Never sweep unattached drafts or content-addressed files.
export function releaseSources(removed, remaining) {
  if (!removed.length) return;
  const candidates = new Set();
  const remove = db.prepare("DELETE FROM chat_attachment_uses WHERE chat_id=? RETURNING attachment_id");
  for (const { id } of removed) {
    for (const row of remove.all(id)) candidates.add(row.attachment_id);
  }
  visitUploads(removed, id => candidates.add(id));
  discardUnreferenced(candidates, remaining);
}

export function discardUpload(chatId, id, sessions) {
  if (typeof chatId !== "string" || typeof id !== "string") return;
  const row = db.prepare(`DELETE FROM chat_attachment_uses WHERE chat_id=? AND attachment_id=? AND submitted=0`)
    .run(chatId, id);
  if (row.changes) discardUnreferenced(new Set([id]), sessions);
}

function discardUnreferenced(candidates, sessions) {
  if (!candidates.size) return;
  visitUploads(sessions, id => candidates.delete(id));
  const discard = db.prepare(`DELETE FROM chat_attachments WHERE id=? AND characters IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM chat_attachment_uses WHERE attachment_id=chat_attachments.id)`);
  for (const id of candidates) discard.run(id);
}

// A follow-up replaces any paused questions in the client's message list.
// Keep their uploads on that turn, separate from the user's new references.
export function carriedUploads(earlierRefs = []) {
  const uploads = new Map();
  for (const { kind, id, title, characters } of earlierRefs) {
    if (kind === "upload") uploads.set(id, { kind, id, title, ...(characters != null && { characters }) });
  }
  return uploads.size ? { carriedUploads: [...uploads.values()] } : {};
}
