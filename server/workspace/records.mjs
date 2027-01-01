import { db, fault, transaction } from "../storage.mjs";

// The manifest keeps order and top-level settings. Individual rows keep a
// small edit from rewriting the bodies of every other file and conversation.
const groups = ["docs", "folders", "chats", "pendingFiles"];
db.exec(`CREATE TABLE IF NOT EXISTS workspace_records (
  collection TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(collection, id)
)`);
const read = db.prepare("SELECT body FROM workspace_records WHERE collection=? AND id=?");
const write = db.prepare(`INSERT INTO workspace_records VALUES(?,?,?)
  ON CONFLICT(collection,id) DO UPDATE SET body=excluded.body WHERE body!=excluded.body`);
const remove = db.prepare("DELETE FROM workspace_records WHERE collection=? AND id=?");
const revisionOf = db.prepare("SELECT revision FROM state WHERE id=1");
let cached, split;

export function invalidateWorkspace() { cached = undefined; }

export function workspaceRow() {
  if (cached) return cached;
  // Read the manifest and all rows from the same SQLite snapshot.
  return cached = db.isTransaction ? readWorkspace() : transaction(readWorkspace, { readOnly: true });
}
function readWorkspace() {
  const row = db.prepare("SELECT revision,body FROM state WHERE id=1").get();
  const data = row ? JSON.parse(row.body) : null;
  split = data?.storage === "records-v1";
  if (split) {
    delete data.storage;
    for (const group of groups) {
      if (!data[group]) continue;
      data[group] = data[group].map(id => {
        const item = read.get(group, id);
        if (!item) throw Error("Missing workspace record");
        const record = JSON.parse(item.body);
        if (record.id !== id) throw Error("Invalid workspace record");
        return record;
      });
    }
  }
  return { revision: row?.revision || 0, data };
}

// Upgrade old single-row workspaces on the first successful save. Until
// COMMIT succeeds the previous manifest, records and in-memory view stay live.
export function replaceWorkspace(revision, data, onSave) {
  const previous = workspaceRow();
  transaction(() => {
    if ((revisionOf.get()?.revision ?? 0) !== previous.revision) {
      invalidateWorkspace();
      fault("工作区已更新，请刷新", 409, "workspace_revision");
    }
    const manifest = { ...data, storage: "records-v1" };
    for (const group of groups) {
      const old = new Map(split ? previous.data[group]?.map(item => [item.id, item]) : []);
      if (data[group]) {
        manifest[group] = data[group].map(item => {
          if (old.get(item.id) !== item) write.run(group, item.id, JSON.stringify(item));
          old.delete(item.id);
          return item.id;
        });
      }
      for (const id of old.keys()) remove.run(group, id);
    }
    db.prepare("INSERT OR REPLACE INTO state VALUES(1,?,?)").run(revision, JSON.stringify(manifest));
    onSave?.();
  });
  split = true;
  cached = { revision, data };
}
