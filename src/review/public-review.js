import { configurePreviewFrame, documentPage } from "./document-page";
import { initLanguage, ui } from "../i18n.js";
import { installImageViewer } from "../workspace/image-viewer";
import { bindSharedDocument } from "./shared-document";
import { mountSpreadsheet } from "../workspace/spreadsheet/index";
import "./public-review.css";

initLanguage();
const $ = id => document.getElementById(id);
const view = $("view"), source = $("source");
const endpoint = "./api/public/" + document.querySelector("meta[name=public-token]").content;
const openImage = installImageViewer();
let item, part = "prd", version = 0, unbind, sheetGrid;

function releaseDocument() {
  sheetGrid?.dispose();
  sheetGrid = undefined;
  unbind?.();
  unbind = undefined;
  $("imageViewer").close();
  view.onload = null;
  view.removeAttribute("srcdoc");
}

function displayContent(raw) {
  const content = item?.content ?? item?.[part] ?? "";
  source.textContent = raw ? content : "";
  source.hidden = !raw;
  view.inert = raw;
  $("renderMode").setAttribute("aria-pressed", String(!raw));
  $("sourceMode").setAttribute("aria-pressed", String(raw));
  if (raw || !item) return;
  if (!view.hasAttribute("srcdoc")) view.srcdoc = documentPage(content, part);
}

function show(nextPart) {
  releaseDocument();
  part = item.kind || nextPart;
  const single = Boolean(item.kind);
  $("parts").hidden = single;
  $("htmlModes").hidden = part !== "html";
  const sheetView = part === "spreadsheet";
  view.hidden = sheetView;
  $("publicSheet").hidden = !sheetView;
  if (sheetView) {
    source.hidden = true;
    sheetGrid = mountSpreadsheet($("publicSheet"), item.workbook, { readOnly: true });
    return;
  }
  configurePreviewFrame(view, part, () => {
    unbind?.();
    unbind = bindSharedDocument(view, item.title, openImage, message => { $("err").textContent = message; },
      single ? null : () => show("html"));
  });
  displayContent(part === "html" && !source.hidden);
  for (const key of ["html","prd"]) $(key).classList.toggle("active", key === part);
}

async function refresh() {
  const request = ++version;
  try {
    const response = await fetch(endpoint);
    if (request !== version) return;
    if (!response.ok) {
      releaseDocument();
      $("err").textContent = ui("分享链接不可用");
      item = null;
      displayContent(false);
      $("htmlModes").hidden = true;
      if (response.status === 404) {
        stream.close();
        document.title = $("title").textContent = ui("分享链接不可用");
        document.querySelector("main").hidden = true;
        $("parts").hidden = true;
      }
      return;
    }
    const next = await response.json();
    if (request !== version) return;
    const changed = item?.revision !== next.revision;
    item = next;
    document.title = $("title").textContent = item.title;
    $("err").textContent = "";
    if (changed) {
      if (sheetGrid && item.kind === "spreadsheet") sheetGrid.update(item.workbook);
      else show(part);
    }
  } catch {
    if (request === version) $("err").textContent = ui("暂时无法更新评审内容");
  }
}

for (const key of ["html","prd"]) $(key).onclick = () => { if (item) show(key); };
$("renderMode").onclick = () => displayContent(false);
$("sourceMode").onclick = () => displayContent(true);
const stream = new EventSource(endpoint + "/events");
stream.onopen = stream.onmessage = stream.onerror = refresh;
refresh();
