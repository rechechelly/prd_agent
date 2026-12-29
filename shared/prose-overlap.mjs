const placeholder = /(?<!\\)\[(?:Image|Video|Block|Table)(?:: [^\]\n]{0,100})?\](?!\(|\[|:)/gi;

// Text extracted from the editor has no Markdown list markers or emphasis.
function compact(text) {
  return text.normalize("NFKC")
    .replace(placeholder, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*(?:[-*+•]|\d{1,4}[.)、])[ \t]+/gm, "")
    .replace(/[\s*,:;()。、“”"]|\.(?!\d)/g, "");
}

// Require long, ordered runs of existing prose. A typo can spoil one chunk,
// but shared field suffixes alone should never count as a repeated section.
function repeatsSection(text, source) {
  const width = 8;
  const threshold = text.length * 0.8;
  if (source.length < threshold) return false;
  // Similar rules can describe different limits, prices or dates.
  const number = /-?\d+(?:\.\d+)?%?/g;
  const figures = new Set(source.match(number));
  if (text.match(number)?.some(value => !figures.has(value))) return false;
  let offset = 0, copied = 0;
  for (let i = 0; i < text.length; i += width) {
    const chunk = text.slice(i, i + width);
    const pos = source.indexOf(chunk, offset);
    if (pos < 0) continue;
    offset = pos + chunk.length;
    copied += chunk.length;
  }
  return copied >= threshold;
}

// Some providers return the literal left context followed by the missing
// fragment even for an insertion. Strip only an unambiguous exact prefix.
export function missingFragment(text, before) {
  if (!before || !text) return text;
  const prefix = before.slice(-3500).trimStart();
  const line = prefix.split("\n").at(-1).trimStart();
  const trimmed = text.trimStart();
  if (prefix.length >= 12 && prefix.includes("\n") && trimmed.startsWith(prefix))
    return trimmed.slice(prefix.length);
  if (line.length >= 4 && trimmed.startsWith(line) && /^(?:[：:，,。]|$)/u.test(trimmed.slice(line.length)))
    return trimmed.slice(line.length);
  return text;
}

// Only compare the added part of a replacement. A spelling correction can
// legitimately retain a long passage on either side of the corrected word.
export function isProseEcho(text, input, original = "", atCursor = true) {
  if (text.search(placeholder) >= 0 && original.search(placeholder) < 0) return true;
  if (!original && !text.trim()) return true;
  if (/^[ \t]*(?:\|[ \t]*)?:?-{2,}:?[ \t]*\|[ \t]*:?-{2,}/m.test(text)) return false;
  if (original) {
    let left = 0, right = 0;
    const limit = Math.min(text.length, original.length);
    while (left < limit && text[left] === original[left]) left++;
    while (right < limit - left && text.at(-1-right) === original.at(-1-right)) right++;
    text = text.slice(left, text.length - right);
  }
  const addition = compact(text);
  if (!addition) return false;
  const {nextHeading, atSectionEnd} = input.structure ?? {};
  if (atCursor && atSectionEnd && typeof nextHeading === "string" && addition === compact(nextHeading)) return true;
  if (!atCursor && !text.trim().includes("\n")) return false;
  if (addition.length < 4) return false;
  if (atCursor && !original && addition === compact(String(input.before || "").split("\n").at(-1))) return true;
  const before = compact(String(input.before || "").slice(-3500));
  const after = compact(String(input.after || "").slice(0, 1000));
  if (addition.length < 20) return addition === before || addition === after;
  if (before.endsWith(addition) || after.startsWith(addition)) return true;
  if (addition.length < 40) return false;
  if (before.includes(addition) || after.includes(addition)) return true;
  return text.trim().includes("\n") && (repeatsSection(addition, after) || repeatsSection(addition, before));
}
