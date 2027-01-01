import { acceptedWorkbookEdits } from "./workbook-review.js";

// The last acknowledged records are also the base for merging another tab's save.
const groups = ["docs", "folders", "chats"];
let records = { docs: new Map(), folders: new Map(), chats: new Map() };
let completionEnabled = true;

function serialize(item) {
  const fields = {};
  for (const key of Object.keys(item).sort()) {
    if (key !== "recordVersion" || item.deferred) fields[key] = item[key];
  }
  return JSON.stringify(fields);
}
function capture(data) {
  return Object.fromEntries(groups.map(group =>
    [group, new Map(data[group].map(item => [item.id, serialize(item)]))]));
}
export function rememberWorkspace(data) {
  records = capture(data);
  completionEnabled = data.completionEnabled !== false;
}
export function rememberFile(file) {
  const group = records.folders.has(file.id) || file.type === "文件夹" ? "folders" : "docs";
  records[group].set(file.id, serialize(file));
}
export function rememberChat(chat) {
  records.chats.set(chat.id, serialize(chat));
}
function unpack(stored, enabled) {
  const data = { completionEnabled: enabled };
  for (const group of groups) data[group] = [...stored[group].values()].map(text => JSON.parse(text));
  return data;
}
export const savedWorkspace = () => unpack(records, completionEnabled);

export function updateWorkspaceRecords(local, latest) {
  for (const group of groups) {
    const items = local[group];
    const existing = new Map(items.map(item => [item.id, item]));
    const updated = latest[group].map(record => {
      const item = existing.get(record.id);
      if (!item) return record;
      for (const key of Object.keys(item)) if (!(key in record)) delete item[key];
      for (const [key, value] of Object.entries(record)) {
        if (item[key] === value) continue;
        if (value && typeof value === "object" && JSON.stringify(item[key]) === JSON.stringify(value)) continue;
        item[key] = value;
      }
      return item;
    });
    items.splice(0, items.length, ...updated);
  }
}

export function packWorkspace(data) {
  const sent = capture(data);
  const enabled = data.completionEnabled !== false;
  let modified = enabled !== completionEnabled;
  const packed = { completionEnabled: enabled };
  for (const group of groups) {
    if (records[group].size !== sent[group].size) modified = true;
    packed[group] = data[group].map(item => {
      if (records[group].get(item.id) !== sent[group].get(item.id)) {
        modified = true;
        const prior = records[group].get(item.id);
        if (group === "docs" && item.workbook) {
          const saved = prior && JSON.parse(prior);
          if (saved?.workbook || !prior) {
            const accepted = acceptedWorkbookEdits.get(item.workbook);
            const base = saved && JSON.stringify(saved.workbook);
            const source = accepted && (!prior || JSON.stringify(accepted.base) === base) ? accepted.edit.version :
              prior && JSON.stringify(item.workbook) === base ? "saved" : undefined;
            if (source) {
              const { workbook, ...metadata } = item;
              return { ...metadata, workbookSource: source, ...(source !== "saved" && accepted?.parts && {workbookReviewParts:accepted.parts}) };
            }
          }
        }
        return item;
      }
      if (item.deferred) return item;
      if (group === "chats") return { id: item.id, deferred: true };
      const { id, title, parent, position } = item;
      return { id, title, parent, position, deferred: true };
    });
  }
  return { packed, modified, snapshot: () => unpack(sent, enabled), saved(keys, linked = []) {
    for (const {id, html} of linked) {
      if (!sent.docs.has(id)) continue;
      const saved = JSON.parse(sent.docs.get(id));
      const current = data.docs.find(item => item.id === id);
      // A newer keystroke belongs to the next save. Only advance its merge base.
      if (current && current.html === saved.html) current.html = html;
      sent.docs.set(id, serialize({...saved, html}));
    }
    for (const group of ["docs", "folders"]) for (const [id, key] of Object.entries(keys || {})) {
      if (!sent[group].has(id)) continue;
      const item = JSON.parse(sent[group].get(id));
      if (item.key !== key) sent[group].set(id, serialize({ ...item, key }));
    }
    records = sent;
    completionEnabled = enabled;
  } };
}
