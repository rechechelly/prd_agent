import { ui } from "../../i18n.js";
export function quoteField(text, delimiter) {
  return text.includes(delimiter) || /["\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function parseDelimited(text, delimiter, onRow) {
  let row = [], field = "", quoted = false, ended = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    ended = false;
    if (ch === '"' && quoted && text[i + 1] === '"') { field += '"'; i++; }
    else if (ch === '"' && (quoted || !field.length)) quoted = !quoted;
    else if (!quoted && ch === delimiter) { row.push(field); field = ""; }
    else if (!quoted && (ch === "\r" || ch === "\n")) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      onRow(row);
      row = []; field = ""; ended = true;
    } else field += ch;
  }
  if (quoted) throw Error(ui("引号未闭合，请检查分隔文本的格式"));
  if (!ended) { row.push(field); onRow(row); }
}
