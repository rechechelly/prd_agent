// A sandboxed frame can still navigate itself. The outer document's policy
// prevents navigation off the saved page, including location assignments.
export function capturePreview(content) {
  if (!/<html\b[^>]*\bdata-papersail-capture\b/i.test(content)) return content;
  const source = content.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return '<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src \'none\'">' +
    '<style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style>' +
    '<iframe data-capture sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" srcdoc="' + source + '"></iframe>' +
    '<script>addEventListener("message",e=>{if(e.source===frames[0]&&["f","g"].includes(e.data?.fileSearch))parent.postMessage({fileSearch:e.data.fileSearch},"*")})</script>';
}
