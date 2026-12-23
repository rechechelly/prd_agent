import { relatedFiles, reviewChatIds } from "./chat-sessions.mjs";

const fields = { html: "正文", workbook: "工作簿", scene: "画布", title: "名称", parent: "上级目录",
  position: "目录顺序", messages: "会话记录", externalReviews: "待审修改" };

function equal(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left).filter(k => left[k] !== undefined);
  return keys.length === Object.keys(right).filter(k => right[k] !== undefined).length &&
    keys.every(k => equal(left[k], right[k]));
}

function choose(local, remote, { prefer, onConflict }, description) {
  onConflict?.(description);
  if (prefer === "local") return local;
  if (prefer === "remote") return remote;
  throw Object.assign(Error(description + "在两个版本中有不同修改"), { code: "workspace_conflict" });
}

function summaryOf(record, group) {
  if (!record || record.deferred) return record;
  const { id, key, title, type, parent, position, origin, updatedAt, lastAskedAt, recordVersion } = record;
  return group === "chats"
    ? { id, fileIds: relatedFiles(record), updatedAt, lastAskedAt, recordVersion, deferred: true }
    : { id, key, title, type, parent, position, origin, reviewChatIds: reviewChatIds(record), recordVersion, deferred: true };
}

function clean(record) {
  if (!record || record.deferred || !Object.hasOwn(record, "recordVersion")) return record;
  const { recordVersion, ...body } = record;
  return body;
}

function mergeRecord(group, base, local, remote, options) {
  const item = local || remote || base;
  const name = "「" + (item.title || item.name || (group === "chats" ? "会话" : item.id)) + "」";
  const seen = record => base?.deferred ? summaryOf(record, group) : clean(record);
  if (!local || !remote || !base) {
    if (base?.deferred && local && !local.deferred && !remote)
      return clean(choose(local, remote, options, name));
    if (equal(seen(base), seen(local))) return clean(remote);
    if (equal(seen(base), seen(remote)) || equal(clean(local), clean(remote))) return clean(local);
    return clean(choose(local, remote, options, name));
  }
  // A newly loaded remote detail can be merged with edits to visible directory fields.
  const b = seen(base), l = seen(local), r = seen(remote);
  const result = { ...clean(remote) };
  if (base.deferred && !local.deferred) {
    if (equal(clean(local), clean(remote))) return clean(local);
    const body = base.recordVersion && base.recordVersion === remote.recordVersion
      ? local : choose(local, remote, options, name + "的内容");
    if (!body.deferred) {
      const visible = summaryOf(remote, group);
      const { deferred, recordVersion, fileIds, ...metadata } = visible;
      Object.assign(result, clean(body), metadata);
      delete result.deferred;
      delete result.recordVersion;
      delete result.fileIds;
      delete result.reviewChatIds;
    }
  }
  for (const key of new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)])) {
    if (key === "deferred" || key === "recordVersion" || key === "reviewChatIds" || equal(b[key], l[key])) continue;
    let value = l[key];
    if (!equal(r[key], b[key]) && !equal(r[key], value)) {
      if (group === "chats" && ["updatedAt", "lastAskedAt"].includes(key) && Number.isFinite(value) && Number.isFinite(r[key]))
        value = Math.max(value, r[key]);
      else if (key === "workspaceChangeRuns" && Array.isArray(value) && Array.isArray(r[key]))
        value = [...new Set([...r[key], ...value])];
      else value = choose(value, r[key], options, name + "的" + (fields[key] || "内容"));
    }
    if (value === undefined) delete result[key];
    else result[key] = value;
  }
  return result;
}

function mergeGroup(group, base, local, remote, options) {
  const byId = items => new Map((items || []).map(item => [item.id, item]));
  const b = byId(base[group]), l = byId(local[group]), r = byId(remote[group]);
  const result = [];
  for (const id of new Set([...r.keys(), ...l.keys()])) {
    const merged = mergeRecord(group, b.get(id), l.get(id), r.get(id), options);
    if (merged) result.push(merged);
  }
  return result;
}

function reconcileParents(result, chosen, options) {
  const all = new Map([...result.docs, ...result.folders].map(item => [item.id, item]));
  const checked = new Set();
  const side = new Map();
  if (chosen) for (const group of ["docs", "folders"])
    for (const item of chosen[group] || []) side.set(item.id, { group, item });
  for (const start of all.keys()) {
    let id = start;
    const path = new Set();
    while (id && !checked.has(id)) {
      if (path.has(id) || !all.has(id)) {
        choose(null, null, options, "「" + (all.get(start)?.title || start) + "」的目录关系");
        const missing = !all.has(id);
        if (missing && side.has(id)) {
          const entry = side.get(id), item = clean(entry.item);
          all.set(id, item);
          result[entry.group].push(item);
        } else {
          // Adjust the orphan's edge or the cycle itself, keeping independent descendants.
          const chain = [...path];
          const keys = missing ? chain.slice(-1) : chain.slice(chain.indexOf(id));
          const key = keys.find(k => side.has(k) && side.get(k).item.parent !== all.get(k).parent)
            ?? keys.find(k => !side.has(k));
          if (!key) throw Object.assign(Error("所选版本的目录关系无效"), { code: "workspace_conflict" });
          if (!side.has(key)) all.delete(key);
          else all.set(key, { ...all.get(key), parent: side.get(key).item.parent });
        }
        id = all.has(start) ? start : undefined;
        path.clear();
        continue;
      }
      path.add(id);
      id = all.get(id).parent;
    }
    for (const key of path) checked.add(key);
  }
  for (const group of ["docs", "folders"])
    result[group] = result[group].filter(item => all.has(item.id)).map(item => all.get(item.id));
}

export function mergeWorkspace(base, local, remote, options = {}) {
  const { prefer } = options;
  base ||= {};
  remote ||= {};
  const old = base.completionEnabled, mine = local.completionEnabled, theirs = remote.completionEnabled;
  const result = { completionEnabled: mine === old ? theirs : theirs === old || mine === theirs
    ? mine : choose(mine, theirs, options, "自动补全设置") };
  for (const group of ["docs", "folders", "chats"])
    result[group] = mergeGroup(group, base, local, remote, options);
  reconcileParents(result, prefer === "local" ? local : prefer === "remote" ? remote : null, options);
  for (const group of ["docs", "folders", "chats"]) {
    const available = new Set((remote[group] || []).map(r => r.id));
    const missing = result[group].find(r => r.deferred && !available.has(r.id));
    if (missing) throw Object.assign(Error("「" + (missing.title || missing.name || "会话") +
      "」已在线上删除，本页缺少可恢复的完整内容。请先复制本页修改，再选择使用线上版本。"), { code: "workspace_conflict" });
  }
  return result;
}
