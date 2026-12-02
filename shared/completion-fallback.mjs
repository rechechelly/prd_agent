const nonblank = value => typeof value === "string" && /\S/.test(value);

export function hasCompletionMaterial(input) {
  if (typeof input.hasContent === "boolean") return input.hasContent;
  if ([input.before, input.after, input.editableAfter, input.contextSample].some(nonblank) || input.boundary === "image" || input.images?.length) return true;
  return (Array.isArray(input.targets) && input.targets.some(field => nonblank(field?.text))) || (Array.isArray(input.tables) ? input.tables : [input.table]).some(table =>
    table && (table.height > 0 && table.width > 0 || Object.values(table.cells || {}).some(nonblank))) || false;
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

export function fallbackCompletion(input, {targets = input.targets || [], proven} = {}) {
  if (!hasCompletionMaterial(input)) return { list: [] };
  if (proven?.list?.length || proven?.changes?.length) return { ...proven, source:"local" };
  if (typeof input.codeLanguage === "string") {
    const suggestion = codeSuggestion(input, targets);
    if (suggestion) return { ...suggestion, source:"local" };
  } else if (!input.table && !input.tables?.length) {
    const ending = repeatedPhrase(input);
    if (ending) return {list:[{old_text:"", new_text:ending}], source:"local"};
  }
  return {list:[]};
}
