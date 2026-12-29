// Pi's context counts lines. Cap the window on each side too, because
// captured pages often have hundreds of kilobytes on one minified line.
export function searchHit(source, match, context) {
  const offset = match.index, end = offset + match[0].length;
  if (match[0].length > 512) {
    const content = match[0].slice(0, 512);
    return {offset, content, snippet_offset:offset, snippet:content, truncated:true, length:match[0].length};
  }
  const before = source.slice(Math.max(0, offset - 240), offset).split(/(\r\n|\r|\n)/);
  const after = source.slice(end, end + 240).split(/(\r\n|\r|\n)/);
  const left = before.slice(-2 * context - 1).join("").length;
  const right = after.slice(0, 2 * context + 1).join("").length;
  const start = offset - left;
  return { offset, content: match[0], snippet_offset: start, snippet: source.slice(start, end + right) };
}

// A global matchAll iterator advances even for zero-width regular expressions.
// Positions in results and pagination use the same UTF-16 offsets as reads.
export function searchSource(source, pattern, { offset, limit, context }) {
  const breaks = source.matchAll(/\r\n|[\r\n]/g);
  let line = 1, nextBreak = breaks.next().value;
  const matches = [];
  let count = 0, next_offset = null;
  for (const match of source.matchAll(pattern)) {
    count++;
    const at = match.index;
    if (!limit || at < offset) continue;
    if (matches.length === limit) {
      next_offset ??= at;
      continue;
    }
    while (nextBreak && nextBreak.index + nextBreak[0].length <= at) {
      line++;
      nextBreak = breaks.next().value;
    }
    matches.push({ line, ...searchHit(source, match, context) });
  }
  return { count, matches, next_offset };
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
