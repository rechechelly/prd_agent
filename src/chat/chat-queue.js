import { ui } from "../i18n.js";
import { api, flush } from "../service";

const states = new WeakMap();
export function queueState(session) {
  if (!states.has(session)) states.set(session, {
    items: [], chain: Promise.resolve(), loading: 0, initialized: false, stopped: false,
  });
  return states.get(session);
}

// Serialize clicks and admissions from this composer, including a quick series
// of Enter presses while the first HTTP request is still in flight.
export function syncQueue(file, session, action, input = {}) {
  const state = queueState(session);
  state.loading++;
  const operation = state.chain.then(async () => {
    if (action === "add" || (action === "list" && !state.running)) await flush();
    const { items, running, workspaceRevision } = await api("agent/queue", { doc: file.id, chatId: session.id, action, ...input });
    state.items = items;
    if (state.running && !running) state.refreshHistory = true;
    state.running = running;
    state.workspaceRevision = workspaceRevision;
    if (session.lastAgentFailure === "这篇文档的助手正在运行") delete session.lastAgentFailure;
  }).finally(() => state.loading--);
  state.chain = operation.catch(() => {});
  return operation;
}

export function renderQueue(session, pending, hold, prioritize, recall) {
  const state = queueState(session);
  const panel = document.getElementById("messageQueue");
  const items = state.items.filter(item => item.requestId !== pending?.requestId);
  const remote = !pending && state.running;
  panel.hidden = !items.length && !remote;
  panel.replaceChildren();
  if (panel.hidden) return;
  const title = document.createElement("strong");
  title.textContent = items.length ? ui("待发送 · ") + items.length : ui("助手正在处理提问");
  panel.append(title);
  if (hold || remote) {
    const hint = document.createElement("small");
    hint.textContent = hold || (items.length ? ui("上一条提问正在处理，队列会等待它结束。") : ui("当前会话已有一条提问在服务器上运行。"));
    panel.append(hint);
  }
  if (!items.length) return;
  const list = document.createElement("ol");
  for (const item of items) {
    const row = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = text.title = item.question;
    const controls = document.createElement("div");
    controls.append(text);
    for (const [label, action] of [[ui("立即发送"), prioritize], [ui("撤回"), recall]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.ariaLabel = label + "：" + item.question;
      button.disabled = !!state.changing || (action === prioritize && !!hold);
      button.onclick = () => action(item);
      controls.append(button);
    }
    row.append(controls);
    list.append(row);
  }
  panel.append(list);
}
