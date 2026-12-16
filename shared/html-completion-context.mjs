// A large HTML file can start a script or stylesheet well before the prompt window.
// Scan tag boundaries locally and send just the active mode, never the omitted source.
export function htmlRawMode(text, offset = text.length) {
  let mode = "html";
  const boundary = /<!--|<\/?(script|style)(?=[\s/>])[^>]*>/gi;
  for (let match; (match = boundary.exec(text)) && boundary.lastIndex <= offset;) {
    if (match[0] === "<!--") {
      if (mode !== "html") continue;
      const end = text.indexOf("-->",boundary.lastIndex);
      if (end < 0 || end + 3 > offset) break;
      boundary.lastIndex = end + 3;
      continue;
    }
    const tag = match[1].toLowerCase();
    if (mode === "html" && match[0][1] !== "/") mode = tag;
    else if (mode === tag && match[0][1] === "/") mode = "html";
  }
  return mode;
}
