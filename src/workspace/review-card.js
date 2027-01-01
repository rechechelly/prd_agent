import { ui } from "../i18n.js";
import { $, icon } from "../shared";
import { fileGlyph } from "../icons";

export function renderReviewFiles(files, current, open) {
  const nav = $("sessionReviews");
  nav.hidden = !files.length;
  const activeFile = files.find(file => file === current);
  $("adoptAgentEdit").textContent = activeFile?.pendingDelete ? ui("确认删除") : activeFile?.pendingCreate
    ? ui("采纳新建") : files.length > 1 ? ui("本文件 Keep") : ui("全部 Keep");
  $("discardAgentEdit").textContent = activeFile?.pendingDelete ? ui("保留文件") : activeFile?.pendingCreate
    ? ui("放弃新建") : files.length > 1 ? ui("本文件 Undo") : ui("全部 Undo");
  const list = nav.querySelector("div");
  list.replaceChildren();
  if (!files.length) return;
  nav.querySelector("span").textContent = ui("待审阅文件") + " · " + files.length;
  for (const file of files) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.fileId = file.id;
    button.title = file.title;
    if (file.pendingCreate || file.pendingDelete) {
      button.dataset.change = file.pendingCreate ? "create" : "delete";
      button.title += " · " + ui(file.pendingCreate ? "待新建" : "待删除");
    }
    button.innerHTML = icon(fileGlyph(file.type));
    const name = document.createElement("span");
    name.textContent = (file.pendingCreate ? "+ " : file.pendingDelete ? "− " : "") + file.title;
    button.append(name);
    if (file === current) button.setAttribute("aria-current", "page");
    button.onclick = () => open(file);
    list.append(button);
  }
  const active = list.querySelector("[aria-current]");
  if (active) list.scrollTop = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
}

export function reviewCard({ label, keep, undo, compare, compareLabel = ui("定位") } = {}) {
  const card = $("agentReview");
  card.hidden = !label;
  card.querySelector("span").textContent = label || "";
  for (const [id, action] of [["compareAgentEdit", compare], ["adoptAgentEdit", keep], ["discardAgentEdit", undo]]) {
    const button = $(id);
    button.disabled = !action;
    button.onclick = action || null;
  }
  $("compareAgentEdit").textContent = compareLabel;
  $("compareAgentEdit").hidden = !compare;
}
