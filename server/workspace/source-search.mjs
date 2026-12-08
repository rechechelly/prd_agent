// All offsets refer to the source visible to the model, in JavaScript UTF-16 units.
export function searchSource(source, search, offset, limit, budget) {
  if (typeof search !== "string" || !search.trim() || search.length > 256)
    throw Error("search 需要 1 至 256 个字符的非空关键词。");
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1)
    throw Error("offset 需为非负整数，limit 需为正整数。");
  if (budget < search.length + 8) throw Error("关键词超出本项读取预算，请减少 list 的项数。");
  const size = Math.min(budget, search.length + 480);
  const context = Math.floor((size - search.length) / 2);
  const maximum = Math.min(limit, 32, Math.floor(budget / size));
  const pattern = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  pattern.lastIndex = offset;
  const breaks = source.matchAll(/\r\n|[\r\n]/g);
  let line = 1, nextBreak = breaks.next().value;
  const matches = [];
  for (const match of source.matchAll(pattern)) {
    const at = match.index;
    if (at < offset) continue; // A Unicode search can back up to the start of a surrogate pair.
    if (matches.length === maximum) return { matches, next_offset: at };
    while (nextBreak && nextBreak.index + nextBreak[0].length <= at) {
      line++;
      nextBreak = breaks.next().value;
    }
    const start = Math.max(0, at - context);
    matches.push({ line, offset: at, text: match[0], snippet_offset: start,
      snippet: source.slice(start, at + match[0].length + context) });
  }
  return { matches, next_offset: null };
}

export function changedSourceRanges(before, after, edits, showLocations) {
  let shift = 0, count = 0;
  const changes = [];
  for (const { from, to, content, index } of edits) {
    if (before.slice(from, to) === content) continue;
    count++;
    if (showLocations && changes.length < 24) {
      let prefix = 0;
      while (prefix < content.length && from + prefix < to &&
        before.charCodeAt(from + prefix) === content.charCodeAt(prefix)) prefix++;
      let suffix = 0;
      while (suffix < content.length - prefix && suffix < to - from - prefix &&
        before.charCodeAt(to - 1 - suffix) === content.charCodeAt(content.length - 1 - suffix)) suffix++;
      const offset = from + shift + prefix, start = Math.max(0, offset - 40);
      changes.push({ item: index + 1, offset, removed_length: to - from - prefix - suffix,
        inserted_length: content.length - prefix - suffix, snippet_offset: start, snippet: after.slice(start, offset + 110) });
    }
    shift += content.length - (to - from);
  }
  return { count, changes, ...(count > changes.length && { omitted_changes: count - changes.length }) };
}
