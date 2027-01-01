import { buildsPageAtRuntime, describeView, withCaptureMedia } from "../../shared/html-preview.mjs";
import { resourceURL } from "../resource-link";
import { contentDigest } from "../content-digest";

const capturedPage = /<html\b[^>]*\bdata-papersail-capture\b/i;

// A sandboxed frame can still navigate itself. The outer document's policy
// prevents navigation off the saved page, including location assignments.
export function capturePreview(content, editor = false) {
  const captured = capturedPage.test(content);
  if (!captured && (!editor || !buildsPageAtRuntime(content))) return content;
  // Only the editor asks for a sample. No page scripts, form values, document
  // identifiers or credentials are sent through the request channel.
  if (editor) content += '<script>addEventListener("message",async e=>{' +
    'if(e.source!==' + (captured ? 'parent.parent' : 'parent') + '||e.data!=="papersail:preview"||!e.ports[0])return;' +
    'try{e.ports[0].postMessage(await (' + describeView + ')())}catch{}' +
    '})</script>';
  if (!captured) return content;
  content = withCaptureMedia(content, resourceURL(""));
  const source = content.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return '<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src \'none\'">' +
    '<style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style>' +
    '<iframe data-capture sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" srcdoc="' + source + '"></iframe>' +
    '<script>addEventListener("message",e=>{if(e.source===frames[0]&&["f","g"].includes(e.data?.fileSearch))parent.postMessage({fileSearch:e.data.fileSearch},"*")})</script>';
}

// One short-lived return channel per question. If the preview has changed,
// is loading or is unavailable, the server can still work from source.
export async function sampleCapture(frame, html) {
  if (!frame || frame.hidden || !html || frame.previewSource !== html) return;
  try {
    const captured = capturedPage.test(html);
    if (!captured && !buildsPageAtRuntime(html)) return;
    const target = captured ? frame.contentWindow?.[0] : frame.contentWindow;
    if (!target) return;
    const {port1, port2} = new MessageChannel();
    const view = await new Promise(resolve => {
      const timer = setTimeout(resolve, 200);
      port1.onmessage = e => { clearTimeout(timer); resolve(e.data); };
      target.postMessage("papersail:preview", "*", [port2]);
    }).finally(() => port1.close());
    if (!frame.isConnected || frame.previewSource !== html || typeof view?.content !== "string" ||
        !view.content || view.content.length > 10000) return;
    return { version:await contentDigest(html), content:view.content, truncated:!!view.truncated };
  } catch {
    // A sandbox may not yet be ready to receive messages.
  }
}
