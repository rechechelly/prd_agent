const nonblank = value => typeof value === "string" && /\S/.test(value);

export function hasCompletionMaterial(input) {
  if (typeof input.hasContent === "boolean") return input.hasContent;
  if ([input.before, input.after, input.editableAfter, input.contextSample].some(nonblank) || input.boundary === "image" || input.images?.length) return true;
  return (Array.isArray(input.targets) && input.targets.some(field => nonblank(field?.text))) || (Array.isArray(input.tables) ? input.tables : [input.table]).some(table =>
    table && (table.height > 0 && table.width > 0 || Object.values(table.cells || {}).some(nonblank))) || false;
}

function excerpt(value) {
  const text = String(value || "").replace(/[\u0000-\u001f<>`*_#\[\]「」\\]/g, " ").replace(/\s+/g, " ").trim();
  return text.length > 32 ? text.slice(0, 31) + "…" : text;
}

function question(input, title) {
  const lines = [...String(input.before || "").split("\n").reverse(), ...String(input.after || "").split("\n"), String(input.contextSample || "")];
  if (lines.includes("［表格］") && lines.every(s => !s.trim() || s.trim() === "［表格］"))
    return "待确认：表格中哪些字段的含义需要在正文补充？";
  const topic = excerpt(lines.map(s => s.trim().replace(/［图片］/g, "")).find(s => s && !/^(待确认|待补充)[：:]/.test(s)) || title);
  if (!lines.some(s => s.replace(/［图片］/g, "").trim()) && (input.images?.length || input.boundary === "image" || lines.some(s => s.includes("［图片］")))) {
    const caption = excerpt(input.images?.find(image => image?.alt)?.alt);
    return caption ? `待确认：配图「${caption}」中的哪项信息需要在正文中说明？` : "待确认：配图中的哪项信息需要在正文中说明？";
  }
  return topic ? `待确认：怎样验证「${topic}」已达到预期？` : "待确认：这一部分需要说明什么，怎样验证结果？";
}

function tableNote(input, targets) {
  const tables = input.tables || [input.table];
  for (const table of tables) {
    const missing = [];
    let column, header;
    for (const field of targets) {
      const match = /^(?:(T\d+)\.)?([A-Z]+)(\d+)$/.exec(field.key);
      if (!match || (match[1] && match[1] !== table?.id) || +match[3] < 2 || (column && match[2] !== column)) continue;
      const address = match[2] + match[3];
      if (table?.cells?.[address] !== "" || field.text !== "") continue;
      column = match[2];
      header = excerpt(table.cells[column + "1"]);
      missing.push(field.key);
      if (missing.length === 3) break;
    }
    if (missing.length) return `待补充：${header ? `「${header}」列的` : "单元格 "}${missing.join("、")} 尚未填写。`;
  }
  const label = excerpt(input.table?.target?.header || tables[0]?.cells?.A1);
  return label ? `待确认：「${label}」的数据来源和填写口径是什么？` : "待确认：这张表的各列按什么口径填写？";
}

function codeSuggestion(input, targets) {
  const before = String(input.before || ""), after = String(input.after || "");
  const endTag = /<([a-z][\w:-]*)(?:\s[^<>]*)?>[^<>]*<\/([\w:-]*)$/i.exec(before);
  const html = /^html$/i.test(input.codeLanguage);
  if (html && endTag &&
      endTag[1].startsWith(endTag[2]) && !/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i.test(endTag[1])) {
    const remaining = endTag[1].slice(endTag[2].length) + ">";
    const residual = /^[\w:-]*>?/.exec(after)[0];
    if (remaining.endsWith(residual) && remaining !== residual)
      return {list:[{old_text:"", new_text:remaining.slice(0, remaining.length - residual.length)}]};
  }
  const token = /[A-Za-z_$][\w$]{2,}$/.exec(before)?.[0];
  const head = /^[\w$]*/.exec(after)[0];
  const names = [...new Set(Array.from((before + after).matchAll(/\b(?:function|class|const|let|var|def)\s+([A-Za-z_$][\w$]*)/g), m => m[1]))];
  const script = !html || before.lastIndexOf("<script") > before.lastIndexOf("</script");
  const tokenContext = token && before.split("\n").at(-1).slice(0, -token.length);
  if (script && token && !names.includes(token + head) && !before.endsWith("." + token) &&
      !/['"`]|\/\/|\/\*/.test(tokenContext)) {
    const matches = names.filter(name => name.startsWith(token) && name.endsWith(head) && name.length > token.length + head.length);
    if (matches.length === 1) return { list: [{old_text:"", new_text:matches[0].slice(token.length, matches[0].length - head.length)}] };
  }
  if (script && /^(?:html|jsx?|tsx?|javascript|typescript)$/i.test(input.codeLanguage)) {
    const fixes = [];
    for (const field of targets) {
      const line = (field.key === "L1" ? before.split("\n").at(-1) : "") + field.text;
      if (!/^\s*(?:return\s+|(?:const|let|var)\s+[\w$]+\s*=\s*)[\w$.\s()+*%-]+;\s*$/.test(line) || !/;\s*$/.test(field.text)) continue;
      let depth = 0;
      for (const ch of line) {
        if (ch === "(") depth++;
        if (ch === ")" && --depth < 0) break;
      }
      if (depth === 1) fixes.push({target:field.key, old_text:";", new_text:");"});
    }
    if (fixes.length) return {changes:fixes};
  }
  const symbol = excerpt(names.at(-1) || input.contextSample?.match(/\b(?:function|class|const|let|var|def)\s+([A-Za-z_$][\w$]*)/)?.[1]);
  return { advice: symbol ? `可为 ${symbol} 补一个最小用例，说明输入和预期结果。` :
    `可为${input.codeLanguage ? "这段 " + excerpt(input.codeLanguage) + " 代码" : "当前代码"}补一个最小用例，验证当前行为和预期是否一致。` };
}

// An identical sentence prefix elsewhere in this document can supply its missing words.
function repeatedPhrase(input) {
  const lines = String(input.before || "").split("\n");
  const prefix = lines.pop().trimStart();
  if (prefix.length < 5 || prefix.length > 160 || !/[\p{L}]$/u.test(prefix)) return;
  const suffix = String(input.editableAfter || "");
  const continuations = new Set();
  for (const line of [...lines, ...String(input.after || "").split("\n").slice(1)]) {
    const sample = line.trimStart();
    if (!sample.startsWith(prefix)) continue;
    const ending = /^[^。！？!?\n]{1,80}(?:[。！？!?]|$)/u.exec(sample.slice(prefix.length))?.[0];
    if (ending && ending.endsWith(suffix) && !/[\d@]/u.test(ending)) continuations.add(ending.slice(0, ending.length - suffix.length));
  }
  if (continuations.size === 1) return [...continuations][0];
}

// Only construct edits with a known safe location. Advice stays outside source text.
export function fallbackCompletion(input, {targets = input.targets || [], proven, title} = {}) {
  if (!hasCompletionMaterial(input)) return { list: [] };
  if (proven?.list?.length || proven?.changes?.length) return { ...proven, source:"local" };
  if (typeof input.codeLanguage === "string") return { ...codeSuggestion(input, targets), source:"local" };
  const table = !!(input.table || input.tables?.length);
  if (!table) {
    const ending = repeatedPhrase(input);
    if (ending) return {list:[{old_text:"", new_text:ending}], source:"local"};
  }
  const note = table ? tableNote(input, targets) : question(input, title);
  const advice = { advice: note, source:"local" };
  if ((input.before || "").includes(note) || (input.after || "").includes(note) || targets.some(field => field.text?.includes(note))) return advice;
  const tail = table ? targets.find(field => field.key === "pAfter") : targets.findLast(field => field.append && /^L\d+$/.test(field.key));
  if (tail) return {changes:[{target:tail.key, old_text:"", new_text:(tail.text ? "\n\n" : "") + note}], source:"local"};
  if (table) return advice;
  if (!input.editableAfter && (input.cursorAt === "empty" || input.cursorAt === "end" || input.atFileEnd)) {
    return {list:[{old_text:"", new_text:(input.cursorAt === "empty" ? "" : "\n\n") + note}], source:"local"};
  }
  return advice;
}
