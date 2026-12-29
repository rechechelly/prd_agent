import { cleanCodeChanges, htmlMode } from "./code-completion.mjs";
import { isProseEcho, missingFragment } from "./prose-overlap.mjs";

// Approximate a text budget without shipping a model-specific vocabulary. Keep
// the natural bytes next to the hole intact, including indentation and spaces.
export function fimWindow(text, budget, tail = false) {
  let i = tail ? text.length : 0;
  while (tail ? i > 0 : i < text.length) {
    const unit = text.charCodeAt(tail ? i - 1 : i);
    const width = tail ? unit >= 0xdc00 && unit <= 0xdfff : unit >= 0xd800 && unit <= 0xdbff;
    budget -= unit <= 127 ? 0.34 : width ? 2 : 1;
    if (budget < 0) break;
    i += (tail ? -1 : 1) * (width ? 2 : 1);
  }
  return tail ? text.slice(i) : text.slice(0,i);
}

const commonWords = new Set([
  "function","return","const","let","var","if","else","for","while","from","import","export",
  "class","this","true","false","undefined","null","async","await","new","def","self",
  "div","span","type","id","name","href","style","script","input","button","html","body",
  "the","and","are","or","to","of","in","is","an","with","on","as","at","it","by","you",
]);

function keywords(line) {
  const words = new Set();
  for (const [token] of line.matchAll(/[a-zA-Z_$][\w$-]+|\d{2,}|\p{Script=Han}{2,}/gu)) {
    if (/^\p{Script=Han}/u.test(token)) {
      for (let i = 1; i < token.length; i++) words.add(token.slice(i-1,i+1));
    } else if (!commonWords.has(token.toLowerCase())) words.add(token);
  }
  return words;
}

// Rank individual lines from the same document. Never copy an entire distant
// block, embedded asset, unrelated file, or deleted history into the request.
export function relatedLines(lines, before, after, code) {
  const query = before.slice(-180).split("\n").at(-1) + " " + after.slice(0,60).split("\n")[0];
  const keys = keywords(query);
  if (!keys.size) return [];
  const hits = new Map();
  let scanned = 0;
  for (const part of lines) {
    if (++scanned > 5000) break;
    const line = part.trim();
    if (line.length < 3 || line.length > 280 || before.includes(line) || after.includes(line) ||
        /data:[^\s,]+;base64,|https?:\/\/\S+[?&]|(?:api[_-]?key|password|access[_-]?token|authorization)["']?\s*[:=]|^<!--|^\/\/|^\/\*/i.test(line)) continue;
    let score = 0;
    for (const k of keys) {
      if (!line.includes(k)) continue;
      if (/^\d+$/.test(k)) score += k.length >= 4 ? 3 : 1;
      else if (/^\p{Script=Han}/u.test(k)) score++;
      else if (k.length >= 3) score += 2;
    }
    if (code && score && /(?:\b(?:function|let|const|var|class)\s+|\bid=|^\.|--[\w-]+:)/.test(line)) score += 2;
    if (score >= 2) hits.set(line, score);
  }
  return [...hits].sort((a,b)=>b[1]-a[1]).slice(0,4).map(([line])=>line);
}

function tableSamples(tables) {
  const refs = [];
  for (const table of (tables || []).slice(0,3)) {
    const cells = {};
    let cost = 0;
    for (const [address, value] of Object.entries(table.cells)) {
      if (!value || String(value).length > 100) continue;
      if ((cost += address.length + String(value).length + 4) > 360) break;
      cells[address] = value;
    }
    if (Object.keys(cells).length) refs.push({id:table.id,cells});
  }
  return refs.length ? refs : undefined;
}

export function textFimRequest(title, input) {
  const {codeLanguage, structure, before, after, recentEdits, related, previous} = input;
  const code = typeof codeLanguage === "string";
  const manual = input.trigger === "manual";
  const prefix = fimWindow(before,code ? 1650 : 1250,true);
  const suffix = fimWindow(after,code ? 550 : 400);
  const mode = /^html$/i.test(codeLanguage) ? htmlMode(prefix,input.cursor) : undefined;
  const notes = {
    title:title?.slice(0,120), language:codeLanguage, mode,
    heading:structure?.currentHeading, next:structure?.nextHeading,
    item:structure?.itemIndex, sectionEnd:structure?.atSectionEnd || undefined,
    block:input.blockPath?.slice(-90), boundary:input.boundary,
    related:related?.length ? related : undefined,
    tables:!code ? tableSamples(input.referenceTables) : undefined,
    recent:recentEdits?.slice(-4).filter(e=>!e.deleted && e.after && !prefix.includes(e.after))
      .map(e=>e.after.slice(0,100)),
    sample:input.contextSample || undefined,
    avoid:previous?.[0]?.new_text?.slice(0,160),
  };
  if (!notes.recent?.length) delete notes.recent;
  // An empty prompt is rejected by several FIM providers. A brief, closed
  // comment also separates out-of-window hints from the actual continuation.
  const context = JSON.stringify(notes).replaceAll("-->", "-- >").replaceAll("*/", "* /");
  let header = "<!-- " + context + " -->\n";
  if (code && !mode) header = /^(?:python|py|ruby|bash|sh|yaml|r)$/i.test(codeLanguage)
    ? "# " + context + "\n" : "/* " + context + " */\n";
  if (mode && ["script","style"].includes(mode) && !prefix.toLowerCase().includes("<"+mode))
    header += "<" + mode + ">\n";
  return {
    prompt:header + prefix, suffix,
    max_tokens:code ? (manual ? 320 : 100) : (manual ? 240 : 72),
    temperature:previous ? 0.65 : 0.15,
    ...(!manual && {stop:code ? ["\n\n"] : ["\n"]}),
  };
}

export function textFimResult({text,truncated}, input) {
  const code = typeof input.codeLanguage === "string";
  const {before,after} = input;
  const empty = {changes:[]};
  if (!text || !text.trim() || text.includes("\0") || /<\|(?:fim|endoftext)/i.test(text) ||
      /^\s*(?:作为(?:一个)?(?:文档|代码)?补全助手|当前只能看到|我无法|请提供更多上下文)/.test(text)) return empty;
  if (truncated) {
    // Do not present half a line or a partial table as a finished suggestion.
    const end = Math.max(text.lastIndexOf("\n"),code ? -1 : text.lastIndexOf("。")+1);
    if (end <= 0) return empty;
    text = text.slice(0,end);
  }
  if (code) {
    if (/^\s*\x60{3}/.test(text)) return empty;
    // Some providers include the current line's existing indent in the gap.
    // Leave deeper indentations and subsequent lines exactly as supplied.
    const indent = before.slice(before.lastIndexOf("\n")+1);
    if (/^[ \t]+$/.test(indent) && text.startsWith(indent) && /^\S/.test(text.slice(indent.length)))
      text = text.slice(indent.length);
    text = cleanCodeChanges([{target:"L1",old_text:"",new_text:text}],input)[0].new_text;
  } else {
    text = missingFragment(text,before);
    const right = after.split("\n")[0];
    if (right && text.endsWith(right)) text = text.slice(0,-right.length);
    if (isProseEcho(text,input)) return empty;
  }
  if (!text.trim() || text === input.previous?.[0]?.new_text) return empty;
  return {changes:[{target:input.cursor.target,old_text:"",new_text:text}]};
}
