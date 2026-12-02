import { db, fault } from "../storage.mjs";

db.exec("CREATE TABLE IF NOT EXISTS directory_expansion(id TEXT PRIMARY KEY, expanded INTEGER NOT NULL CHECK(expanded IN (0,1)))");
const read = db.prepare("SELECT id,expanded FROM directory_expansion");
const write = db.prepare("INSERT OR REPLACE INTO directory_expansion(id,expanded) VALUES(?,?)");
const remove = db.prepare("DELETE FROM directory_expansion WHERE id=?");

export function directoryExpansion() {
  return Object.fromEntries(read.all().map(({id, expanded}) => [id, Boolean(expanded)]));
}

export function setDirectoryExpansion(input, files) {
  if (typeof input?.id !== "string" || typeof input.expanded !== "boolean") fault("请提供目录节点 id 和展开状态");
  if (!files.some(file => file.id === input.id)) fault("目录节点不存在", 404);
  write.run(input.id, Number(input.expanded));
}

export function pruneDirectoryExpansion(previous, current) {
  const kept = new Set(current.map(file => file.id));
  for (const {id} of previous) if (!kept.has(id)) remove.run(id);
}
