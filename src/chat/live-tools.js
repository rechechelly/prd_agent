import { ui } from "../i18n.js";
import { api } from "../service";
import { $, toast } from "../shared";

const statuses = {
  running: ui("运行中"), waiting: ui("等待中"), sleeping: ui("休眠中"), stopping: ui("正在停止"),
};
let active, frame, clock, reveal;

function updateTime() {
  const now = Date.now();
  for (const row of active.rows.values()) {
    const seconds = Math.max(0, Math.floor((now - row.startedAt) / 1000));
    const text = seconds + ui(" 秒");
    if (row.time.textContent !== text) row.time.textContent = text;
  }
}

function createRow(state, task) {
  const el = document.createElement("li");
  el.dataset.taskId = task.taskId;
  el.innerHTML = "<div><strong></strong><span></span><time></time><button type=button></button></div><pre></pre>";
  const [name, status, time, stop] = el.firstChild.children;
  const row = { el, name, status, time, stop, output: el.lastChild, startedAt: task.startedAt };
  if (task.parentTaskId != null) el.dataset.parent = task.parentTaskId;
  const delegated = task.childIndex != null;
  const agent = delegated ? ui("子 Agent") + " " + (task.childIndex + 1) : "";
  const tool = task.name + " #" + task.taskId;
  if (task.name === "subagent") {
    name.textContent = delegated ? agent : ui("子任务组") + " #" + task.taskId;
    stop.textContent = delegated ? ui("停止") : ui("停止整组");
  } else {
    if (delegated) el.dataset.delegated = "";
    name.textContent = (task.parentTaskId != null ? "↳ " : "") + tool;
    stop.textContent = delegated ? ui("停止工具") : ui("停止");
  }
  name.title = name.textContent;
  if (delegated && task.name !== "subagent") name.title += " · " + agent;
  if (task.parentTaskId != null) name.title += " · " + ui("父任务") + " #" + task.parentTaskId;
  stop.title = stop.ariaLabel = (task.name === "subagent" || delegated ? stop.textContent : ui("停止此任务")) +
    " · " + name.title;
  stop.onclick = async () => {
    if (active !== state || state.pausing || !state.tools.some(t => t.taskId === task.taskId && t.canStop)) return;
    row.stopping = stop.disabled = true;
    status.textContent = statuses.stopping;
    try {
      await api("agent/stop-tool", {
        doc: state.fileId, chatId: state.session.id, attemptId: state.attemptId, taskId: task.taskId,
      });
    } catch (error) {
      if (active !== state || !el.isConnected) return;
      row.stopping = false;
      toast(error.message);
      schedule();
    }
  };
  return row;
}

// Coalesce output bursts and preserve focus, scroll and the separate activity log.
function schedule() {
  if (frame || reveal) return;
  frame = requestAnimationFrame(() => {
    frame = undefined;
    const panel = $("agentLiveTools"), list = panel.lastElementChild;
    const { rows, tools, pausing } = active;
    const label = ui("进行中的任务 · ") + tools.length;
    if (panel.firstElementChild.textContent !== label) panel.firstElementChild.textContent = label;
    const present = new Set(tools.map(t => t.taskId));
    for (const [id, row] of rows) if (!present.has(id)) {
      row.el.remove();
      rows.delete(id);
    }
    for (const [index, task] of tools.entries()) {
      const row = rows.get(task.taskId) || createRow(active, task);
      rows.set(task.taskId, row);
      if (list.children[index] !== row.el) list.insertBefore(row.el, list.children[index] || null);
      const status = row.stopping ? statuses.stopping : statuses[task.status] || statuses.running;
      if (row.status.textContent !== status) row.status.textContent = status;
      row.stop.hidden = !task.canStop;
      row.stop.disabled = !!(pausing || row.stopping || task.status === "stopping");
      const tail = (task.output || "").slice(-320).trim();
      if (row.output.title !== tail) {
        row.output.title = tail;
        row.output.textContent = tail.slice(tail.lastIndexOf("\n") + 1);
      }
    }
    updateTime();
    panel.hidden = false;
  });
}

export function renderLiveTools(session, turn, pausing = false) {
  if (active && (active.session !== session || active.attemptId !== turn?.attemptId || !turn?.liveTools?.length)) {
    cancelAnimationFrame(frame);
    clearInterval(clock);
    clearTimeout(reveal);
    active = frame = reveal = undefined;
    const panel = $("agentLiveTools");
    panel.hidden = true;
    panel.lastElementChild.replaceChildren();
  }
  if (!turn?.liveTools?.length) return;
  if (!active) {
    active = { session, fileId: turn.fileId, attemptId: turn.attemptId, rows: new Map() };
    // Leave instant calls in the history without shifting the composer dock.
    reveal = setTimeout(() => { reveal = undefined; schedule(); }, 250);
    clock = setInterval(updateTime, 1000);
  }
  const disabled = pausing || !!turn.pausing;
  if (active.tools === turn.liveTools && active.pausing === disabled) return;
  active.pausing = disabled;
  active.tools = turn.liveTools;
  schedule();
}
