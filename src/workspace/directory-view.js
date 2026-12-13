import { ui } from "../i18n.js";
import { api, flush, online } from "../service";
import { toast } from "../shared";

const endpoint = "workspace/directory";
const localKey = "xuye.directoryExpansion";
const asMap = values => new Map(Object.entries(values || {}));
function localView() {
  try { return asMap(JSON.parse(localStorage.getItem(localKey))); }
  catch { return new Map(); }
}

async function saveOnline(id, expanded) {
  const write = () => api(endpoint, { id, expanded }, { keepalive: true });
  try { await write(); }
  catch (error) {
    if (error.status !== 404) throw error;
    // A newly created node may still be waiting for the document autosave.
    await flush();
    await write();
  }
}

export function directoryView(initial, redraw) {
  let saved = online ? asMap(initial) : localView();
  const revealed = new Set(), pending = new Map();
  let generation = 0;
  const expanded = id => pending.get(id) ?? saved.get(id) ?? revealed.has(id);

  // Serialize changes to the same node. Independent branches can save concurrently.
  async function persist(id) {
    while (pending.has(id)) {
      const value = pending.get(id);
      try {
        await saveOnline(id, value);
        saved.set(id, value);
      } catch (error) {
        if (pending.get(id) === value) {
          pending.delete(id);
          toast(ui("目录状态保存失败：") + error.message);
          redraw();
          return;
        }
      }
      if (pending.get(id) === value) pending.delete(id);
    }
  }
  async function refresh() {
    if (pending.size) return;
    const request = ++generation;
    try {
      const next = online ? asMap(await api(endpoint)) : localView();
      if (request !== generation || pending.size) return;
      if (saved.size === next.size && [...next].every(([id, value]) => saved.get(id) === value)) return;
      saved = next;
      redraw();
    } catch (error) { toast(ui("目录状态同步失败：") + error.message); }
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
  return {
    expanded,
    reveal(id) { revealed.add(id); },
    set(id, value) {
      if (expanded(id) === value) return;
      generation++;
      if (online) {
        const writing = pending.has(id);
        pending.set(id, value);
        if (!writing) void persist(id);
      } else {
        const next = localView();
        next.set(id, value);
        saved = next;
        try { localStorage.setItem(localKey, JSON.stringify(Object.fromEntries(next))); }
        catch { toast(ui("当前浏览器无法保存目录状态")); }
      }
    },
  };
}
