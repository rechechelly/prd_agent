import DOMPurify from "dompurify";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { english, ui } from "../i18n.js";
import { fileGlyph, icon } from "../icons";
import { configurePreviewFrame, documentPage } from "../review/document-page";
import { mountSpreadsheet } from "./spreadsheet/index";
import "./draft-preview.css";

let current;
export const draftPreviewId = () => current?.dialog.open ? current.id : undefined;

export function closeDraftPreview(id) {
  if (current && (!id || current.id === id)) current.dialog.close();
}

function createPreview(file) {
  const dialog = document.createElement("dialog");
  dialog.className = "draftPreview";
  dialog.setAttribute("closedby", "any");
  dialog.ariaLabel = [ui("草稿预览"), ui(file.type), file.title].join(" · ");
  dialog.innerHTML = `
    <div class="draftPreviewBar">
      ${icon(fileGlyph(file.type))}<strong></strong><span role="status"></span>
      <button type="button" aria-label="${ui("关闭")}">${icon("close")}</button>
    </div>
    <div class="draftPreviewContent"></div>
    <div class="draftPreviewActions"></div>`;
  const state = {
    id: file.id, dialog,
    body: dialog.querySelector(".draftPreviewContent"),
    actions: dialog.querySelector(".draftPreviewActions"),
  };
  dialog.querySelector("button").onclick = () => dialog.close();
  dialog.onclose = () => {
    state.sheet?.dispose();
    dialog.remove();
    if (current === state) current = undefined;
  };
  document.body.append(dialog);
  dialog.showModal();
  return state;
}

// The editor may already own an Excalidraw instance with unsaved pan, zoom and edits.
async function previewCanvas(body, file) {
  body.textContent = ui("加载中…");
  const { proposedScene, sceneImage } = await import("./board");
  const scene = file.drawing ? proposedScene([], file.drawing) : file.scene;
  if (!scene?.length) {
    body.textContent = ui("空白画布");
    return;
  }
  const image = new Image();
  image.alt = file.title;
  image.src = await sceneImage(scene, file.files, "#fbfafc", 4096);
  await image.decode();
  const zoom = document.createElement("button");
  zoom.type = "button";
  zoom.className = "draftCanvas";
  zoom.ariaLabel = ui("原始尺寸");
  zoom.onclick = () => {
    zoom.ariaLabel = zoom.classList.toggle("actual") ? ui("适应窗口") : ui("原始尺寸");
  };
  zoom.append(image);
  body.replaceChildren(zoom);
}

function previewFrame(body, file, part) {
  const frame = document.createElement("iframe");
  frame.title = file.title;
  configurePreviewFrame(frame, part);
  const html = file.html || "";
  frame.srcdoc = documentPage(part === "html" ? html : DOMPurify.sanitize(html), part);
  body.replaceChildren(frame);
}

export function showDraftPreview(file, { paused, count, onPause, onTakeover, onContinue, onDiscard }) {
  if (draftPreviewId() !== file.id) {
    closeDraftPreview();
    current = createPreview(file);
  }
  const { dialog, actions, body } = current;
  const title = dialog.querySelector("strong");
  title.textContent = title.title = file.title;
  dialog.querySelector('[role="status"]').textContent = (paused ? ui("已暂停") : ui("正在生成")) + " · " + ui("只读");
  actions.replaceChildren();
  function action(className, label, callback) {
    if (!callback) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    if (callback === onPause) button.innerHTML = icon("pause");
    button.append(label);
    button.onclick = () => {
      if (callback !== onPause) dialog.close();
      callback();
    };
    actions.append(button);
  }
  const note = document.createElement("span");
  note.textContent = !paused ? ui("暂停后可接手编辑。") : count > 1
    ? (english ? `Actions apply to all ${count} drafts` : `以下操作将应用于全部 ${count} 个草稿`)
    : ui("接手将结束任务，已有文件的改动仍需审阅。");
  actions.append(note);
  if (paused) {
    action("draftDiscard", ui("放弃草稿"), onDiscard);
    action("draftContinue outline", ui("继续"), onContinue);
    action("draftTakeover primary", ui("保留并接手编辑"), onTakeover);
  } else action("draftPause outline", ui("暂停"), onPause);

  // On a refresh, keep the selected sheet, iframe interactions and scroll position
  // when only the task state changed.
  const type = storedDocumentType(file.type);
  if (type === "表格") {
    if (current.sheet) current.sheet.update(file.workbook);
    else current.sheet = mountSpreadsheet(body, file.workbook, { readOnly: true });
  } else if (type === "画布") {
    const mount = document.createElement("div");
    mount.className = "draftCanvasViewport";
    body.replaceChildren(mount);
    previewCanvas(mount, file).catch(() => { mount.textContent = ui("草稿预览失败"); });
  } else if (current.html !== file.html || !body.firstChild) {
    current.html = file.html;
    previewFrame(body, file, type === "交互 HTML" ? "html" : "document");
  }
}
