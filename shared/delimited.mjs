export function quoteField(text, delimiter) {
  return text.includes(delimiter) || /["\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function parseDelimited(text, delimiter, onRow, ui = message => message) {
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

export function decodeDelimited(bytes) {
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder("utf-16be").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("gb18030", { fatal: true }).decode(bytes); }
}
function separator(text) {
  const counts = new Map([[",", 0], [";", 0], ["\t", 0]]);
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) break;
    else if (!quoted && counts.has(c)) counts.set(c, counts.get(c) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}
export function csvValue(text) {
  if (text === "TRUE" || text === "FALSE") return text === "TRUE";
  // Account codes and integers beyond spreadsheet precision must keep every digit.
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text) &&
      text.split(/e/i)[0].replace(/[^\d]/g, "").replace(/^0+/, "").length <= 15) {
    const value = Number(text);
    if (Number.isFinite(value)) return value;
  }
  return text;
}

export function readCsvRows(bytes, filename, onRow, ui) {
  const text = decodeDelimited(bytes), hint = /^sep=([,;\t])\r?\n/i.exec(text);
  const delimiter = hint?.[1] || (/\.tsv$/i.test(filename) ? "\t" : separator(text));
  parseDelimited(text.slice(hint?.[0].length || 0), delimiter, onRow, ui);
}
