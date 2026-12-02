import { parseFragment } from "parse5";

const block = /^(?:p|h[1-6]|ul|ol|pre|blockquote)$/;
const boundary = /^(?:td|th|body|article|section|div)$/;

// Keep appended blocks beside the enclosing list, but inside their table cell or section.
export function documentBlocks(source, start, end) {
  const root = parseFragment(source, { sourceCodeLocationInfo: true });
  function containing(offset) {
    let parent = root, found;
    while (parent) {
      const node = parent.childNodes?.find(n => {
        const loc = n.sourceCodeLocation;
        return n.tagName && loc && loc.startOffset <= offset && offset < loc.endOffset;
      });
      if (!node) break;
      if (boundary.test(node.tagName)) found = undefined;
      else if (block.test(node.tagName)) found ??= node;
      parent = node;
    }
    return found;
  }
  const first = containing(start), last = containing(end - 1);
  if (!last) return {};
  const finish = last.sourceCodeLocation.endOffset;
  if (!first || first.parentNode !== last.parentNode) return { finish };
  const begin = first.sourceCodeLocation.startOffset;
  const onlyOpening = /^(?:\s|<(?:p|h[1-6]|ul|ol|li|pre|blockquote|strong|em|b|i|u|s|span|code|a)\b[^>]*>)*$/i;
  const onlyClosing = /^(?:\s|<\/(?:p|h[1-6]|ul|ol|li|pre|blockquote|strong|em|b|i|u|s|span|code|a)>)*$/i;
  const whole = onlyOpening.test(source.slice(begin,start)) && onlyClosing.test(source.slice(end,finish)) &&
    !/<(?:img|table|video|audio|hr)\b/i.test(source.slice(begin,finish));
  return { finish, ...(whole && {begin}) };
}
