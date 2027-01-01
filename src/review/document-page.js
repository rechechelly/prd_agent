import { capturePreview } from "./capture-preview";
import { listMarkers } from "../document-list-markers";
import { resourceURL } from "../resource-link";
import { createVideoPlayer } from "../video-player";
import { VIDEO_ID_PATTERN } from "../../shared/document-video.mjs";

function applyListMarkers(body) {
  for (const list of body.querySelectorAll("ol, ul:not([data-type=taskList])")) {
    let depth = 0;
    for (let parent = list.parentElement.closest("ul, ol"); parent; parent = parent.parentElement.closest("ul, ol"))
      depth++;
    const next = listMarkers(depth, { ordered: list.tagName === "OL", start: list.start, type: list.type });
    for (const item of list.children) {
      if (item.tagName !== "LI") continue;
      const { marker, value } = next(Number(item.dataset.indent));
      if (marker) item.style.listStyleType = marker;
      if (value != null) item.value = value;
    }
  }
}

export function documentPage(content, part) {
  if (part === "html") {
    const preview = capturePreview(content);
    if (preview !== content) return preview;
  }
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
  policy.content = `default-src 'none'; style-src 'unsafe-inline'; img-src data: ${media} ${new URL("./api/web-captures/", document.baseURI).href}; media-src ${media}; base-uri 'none'; form-action 'none'`;
  parsed.head.prepend(policy);
  if (part === "document" || (part === "prd" && !parsed.head.querySelector("style"))) {
    applyListMarkers(parsed.body);
    const style = parsed.createElement("style");
    style.textContent = "body{max-width:780px;margin:32px auto;padding:0 24px;color:#343545;font:16px/1.75 system-ui,sans-serif}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #d6d5dd;padding:6px 10px}";
    style.textContent += "li[data-indent]>:is(ol,ul){margin-inline-start:var(--list-outset)}";
    style.textContent += ":is(ol,ul):not([data-type=taskList])>li::marker{color:#000}ul[data-type=taskList]{list-style:none}";
    parsed.head.append(style);
  }
  return "<!doctype html>" + parsed.documentElement.outerHTML;
}

// Document previews can be styled and enhanced by the host. Runnable HTML
// must never inherit that access to the host's origin.
export function configurePreviewFrame(view, part, onDocument) {
  const documentView = part === "prd" || part === "document";
  view.setAttribute("sandbox", documentView ? "allow-same-origin allow-downloads" : "allow-scripts allow-forms");
  view.onload = !documentView ? null : () => {
    const doc = view.contentDocument;
    if (doc?.URL !== "about:srcdoc" || !doc.body) return;
    for (const node of doc.querySelectorAll("video[data-video-id]")) {
      const video = doc.createElement("video");
      video.dataset.videoId = node.dataset.videoId;
      node.replaceWith(createVideoPlayer(video, resourceURL(video.dataset.videoId)));
    }
    onDocument?.(doc);
  };
}
