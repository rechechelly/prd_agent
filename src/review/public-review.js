import { resourceURL } from "../resource-link";
import { createVideoPlayer } from "../video-player";
import { VIDEO_ID_PATTERN } from "../../shared/document-video.mjs";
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

function documentPage(content, part) {
  const parsed = new DOMParser().parseFromString(content, "text/html");
  if (part === "html") {
    // Fragment links in srcdoc otherwise navigate to the workspace's <base> URL.
    if (parsed.querySelector("base[href]")) return content;
    const links = parsed.querySelectorAll('a[href^="#"]');
    if (!links.length) return content;
    for (const link of links) link.setAttribute("href", "about:srcdoc" + link.getAttribute("href"));
    return (parsed.doctype ? "<!doctype html>" : "") + parsed.documentElement.outerHTML;
  }
  for (const video of parsed.querySelectorAll("video")) {
    const id = video.dataset.videoId;
    if (!VIDEO_ID_PATTERN.test(id)) {
      video.remove();
      continue;
    }
    const clean = parsed.createElement("video");
    clean.dataset.videoId = id;
    video.replaceWith(clean);
  }
  const policy = parsed.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  const media = resourceURL("");
  policy.content = `default-src 'none'; style-src 'unsafe-inline'; img-src data: ${media}; media-src ${media}; base-uri 'none'; form-action 'none'`;
  parsed.head.prepend(policy);
  if (part === "document" || (part === "prd" && !parsed.head.querySelector("style"))) {
    const style = parsed.createElement("style");
    style.textContent = "body{max-width:780px;margin:32px auto;padding:0 24px;color:#343545;font:16px/1.75 system-ui,sans-serif}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #d6d5dd;padding:6px 10px}";
    parsed.head.append(style);
  }
  return "<!doctype html>" + parsed.documentElement.outerHTML;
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
  const documentView = part === "prd" || part === "document";
  const sheetView = part === "spreadsheet";
  view.hidden = sheetView;
  $("publicSheet").hidden = !sheetView;
  if (sheetView) {
    source.hidden = true;
    sheetGrid = mountSpreadsheet($("publicSheet"), item.workbook, { readOnly: true });
    return;
  }
  view.setAttribute("sandbox", documentView ? "allow-same-origin allow-downloads" : "allow-scripts allow-forms");
  if (documentView) {
    view.onload = () => {
      const doc = view.contentDocument;
      if (doc?.URL !== "about:srcdoc" || !doc.body) return;
      unbind?.();
      for (const node of doc.querySelectorAll("video[data-video-id]")) {
        const video = doc.createElement("video");
        video.dataset.videoId = node.dataset.videoId;
        node.replaceWith(createVideoPlayer(video, resourceURL(video.dataset.videoId)));
      }
      unbind = bindSharedDocument(view, item.title, openImage, message => { $("err").textContent = message; },
        single ? null : () => show("html"));
    };
  }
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
