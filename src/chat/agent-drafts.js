import { ui } from "../i18n.js";
import { fileGlyph } from "../icons";
import { api } from "../service";
import { $, dialog, esc, icon, toast } from "../shared";
import { closeDraftPreview, draftPreviewId, showDraftPreview } from "../workspace/draft-preview";
import "./agent-drafts.css";

let active, loading;

function button(className, label, click) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.textContent = label;
  node.onclick = click;
  return node;
}

async function preview(id) {
  const { session, turn, actions } = active;
  const refreshing = draftPreviewId() === id;
  const request = loading = { id };
  try {
    const file = await api("agent/draft?" + new URLSearchParams({
      doc: turn.fileId || session.sourceId, chatId: session.id, requestId: turn.requestId, id,
    }));
    if (loading === request && (!refreshing || draftPreviewId() === id))
      showDraftPreview(file, actions(id));
  } catch (error) {
    if (loading === request) toast(error.message);
  } finally {
    if (loading === request) loading = undefined;
  }
}

function draftBadge(paused) {
  const badge = document.createElement("span");
  badge.className = "draftBadge";
  badge.dataset.state = paused ? "paused" : "running";
  badge.textContent = paused ? ui("已暂停") : ui("正在生成");
  return badge;
}

function draftButton(file, sidebar, paused) {
  const node = button(sidebar ? "agentDraftRow" : "agentDraftFile", "", () => preview(file.id));
  node.title = node.ariaLabel = [file.title, ui(file.type), ui("草稿预览"),
    paused ? ui("已暂停") : ui("正在生成"), ui("只读")].join(" · ");
  node.setAttribute("aria-haspopup", "dialog");
  node.innerHTML = icon(fileGlyph(file.type));
  const name = document.createElement("span");
  name.className = "draftName";
  name.textContent = file.title;
  node.append(name);
  if (sidebar) node.append(draftBadge(paused));
  else node.insertAdjacentHTML("beforeend", icon("arrowRight"));
  return node;
}

// Keep the directory and chat in sync without registering unfinished files
// with workspace autosave, search, references, sharing or drag-and-drop.
export function renderAgentDrafts(session, turn, { pause, resume, settle }) {
  const list = $("agentDraftList");
  const area = $("conversation");
  area.querySelector(".agentDraftCard")?.remove();
  const previous = active;
  const drafts = turn?.drafts;
  if (!drafts?.length) {
    if (active) {
      loading = active = undefined;
      list.replaceChildren();
      list.hidden = true;
      closeDraftPreview();
    }
    return;
  }
  const paused = turn.control === "paused";
  const discard = () => dialog(ui("放弃草稿"),
    "<p>" + esc(ui("将结束本次任务，放弃本次新建的所有草稿和未交付的修改。已保存的文件不受影响。")) + "</p>",
    () => settle("discard"), ui("放弃草稿"));
  const actions = id => ({
    paused, count: drafts.length, onPause: pause, onContinue: resume,
    onTakeover: () => settle("takeover", id), onDiscard: discard,
  });
  active = { session, turn, actions, drafts, paused };
  const current = loading?.id || draftPreviewId();
  if (current) {
    const prior = previous?.drafts.find(file => file.id === current);
    const next = drafts.find(file => file.id === current);
    if (!next || !prior || session !== previous.session) {
      loading = undefined;
      closeDraftPreview();
    } else if (paused !== previous.paused || turn.requestId !== previous.turn.requestId ||
        drafts.length !== previous.drafts.length || prior.revision !== next.revision || prior.title !== next.title) {
      preview(current);
    }
  }
  const title = document.createElement("div");
  title.className = "agentDraftTitle";
  title.textContent = ui("Agent 草稿") + " · " + drafts.length;
  if (previous?.drafts !== drafts || previous.paused !== paused) {
    list.replaceChildren(title.cloneNode(true), ...drafts.map(file => draftButton(file, true, paused)));
    list.hidden = false;
  }
  const card = document.createElement("section");
  card.className = "agentDraftCard";
  title.append(draftBadge(paused));
  card.append(title, ...drafts.map(file => draftButton(file, false, paused)));
  if (paused) {
    const note = document.createElement("small");
    note.textContent = drafts.length > 1
      ? ui("接手将结束任务并保留全部草稿，已有文件的改动仍需审阅。")
      : ui("接手将结束任务，已有文件的改动仍需审阅。");
    card.append(note);
    const controls = document.createElement("div");
    controls.className = "agentDraftActions";
    controls.append(button("draftDiscard", ui("放弃草稿"), discard),
      button("draftTakeover primary", ui("保留并接手编辑"), actions(drafts[0].id).onTakeover));
    card.append(controls);
  }
  area.append(card);
}
