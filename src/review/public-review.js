import { createPrdDiscussion } from "./prd-discussion.mjs";
import { installImageViewer } from "../workspace/image-viewer";
import { bindSharedDocument } from "./shared-document";
import { mountSpreadsheet } from "../workspace/spreadsheet/index";
import "./prd-discussion.css";
import "./public-review.css";

const $ = id => document.getElementById(id);
const view = $("view"), source = $("source"), panel = $("publicDiscussion");
const endpoint = "./api/public/" + document.querySelector("meta[name=public-token]").content;
const openImage = installImageViewer();
let item, part = "prd", version = 0, unbind, sheetGrid;
const discussion = createPrdDiscussion(panel, {
  guest: true,
  async post(comment) {
    const response = await fetch(endpoint + "/comments", {
      method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(comment),
    });
    if (!response.ok) throw Error((await response.json()).error);
    await refresh();
  },
});

function releaseDocument() {
  sheetGrid?.dispose();
  sheetGrid = undefined;
  unbind?.();
  unbind = undefined;
  discussion.unbind();
  $("imageViewer").close();
  view.onload = null;
}

function documentPage(content, part) {
  const parsed = new DOMParser().parseFromString(content, "text/html");
  const policy = parsed.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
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
  if (part !== "html") view.srcdoc = documentPage(content, part);
  else if (view.getAttribute("srcdoc") !== content) view.srcdoc = content;
}

function show(nextPart) {
  releaseDocument();
  part = item.kind || nextPart;
  const single = Boolean(item.kind);
  $("parts").hidden = single;
  $("htmlModes").hidden = part !== "html";
  panel.hidden = !single && part !== "prd";
  document.querySelector(".review").classList.toggle("singleFile", panel.hidden);
  const documentView = part === "prd" || part === "document";
  const sheetView = part === "spreadsheet";
  view.hidden = sheetView;
  $("publicSheet").hidden = !sheetView;
  if (sheetView) {
    source.hidden = true;
    sheetGrid = mountSpreadsheet($("publicSheet"), item.workbook, { readOnly: true });
    return;
  }
  view.setAttribute("sandbox", documentView ? "allow-same-origin" : "allow-scripts allow-forms");
  if (documentView) {
    view.onload = () => {
      const doc = view.contentDocument;
      if (doc?.URL !== "about:srcdoc" || !doc.body) return;
      unbind?.();
      unbind = bindSharedDocument(view, item.title, openImage, message => { $("err").textContent = message; });
      discussion.bind(doc, single ? null : () => show("html"));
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
      $("err").textContent = "分享链接不可用";
      view.removeAttribute("srcdoc");
      item = null;
      displayContent(false);
      $("htmlModes").hidden = true;
      discussion.disable();
      discussion.draw([]);
      if (response.status === 404) {
        stream.close();
        document.title = $("title").textContent = "分享链接不可用";
        document.querySelector(".review").hidden = true;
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
    discussion.draw(item.comments);
    if (changed) {
      if (sheetGrid && item.kind === "spreadsheet") sheetGrid.update(item.workbook);
      else show(part);
    }
  } catch {
    if (request === version) $("err").textContent = "暂时无法更新评审内容";
  }
}

for (const key of ["html","prd"]) $(key).onclick = () => { if (item) show(key); };
$("renderMode").onclick = () => displayContent(false);
$("sourceMode").onclick = () => displayContent(true);
const stream = new EventSource(endpoint + "/events");
stream.onopen = stream.onmessage = stream.onerror = refresh;
refresh();
