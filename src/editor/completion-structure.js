// A list item can end at the same point as its enclosing section even when
// the editor's next writable sibling is in a different container.
export function proseStructure($from) {
  const { doc, depth } = $from;
  const index = $from.index(0);
  let itemIndex, atEnd = !depth || $from.parentOffset === $from.parent.content.size;
  for (let d = depth - 1; d > 0; d--) {
    const parent = $from.node(d);
    if ($from.index(d) + 1 < parent.childCount) atEnd = false;
    if (!itemIndex && ["orderedList", "bulletList", "taskList"].includes(parent.type.name))
      itemIndex = $from.index(d) + 1;
  }

  // Bound work on large documents. Never descend into tables or collect
  // attachment URLs. The surrounding headings form a local outline.
  const headings = [];
  let currentHeading, nextHeading, next;
  for (let i = Math.max(0, index - 128); i < Math.min(doc.childCount, index + 129); i++) {
    const block = doc.child(i);
    const following = depth ? i > index : i >= index;
    if (block.type.name === "heading") {
      const title = block.textBetween(0, Math.min(100, block.content.size)).trim();
      if (!title) continue;
      if (!following) currentHeading = title;
      else if (!nextHeading) {
        nextHeading = title;
        next = headings.length;
      }
      headings.push({level:block.attrs.level, title});
    } else if (following && !nextHeading && !(block.type.name === "paragraph" && !block.content.size)) {
      atEnd = false;
    }
  }
  next ??= headings.length;
  const outline = headings.slice(Math.max(0, next - 3), next + 3);
  return {currentHeading, nextHeading, itemIndex, atSectionEnd:atEnd && !!nextHeading,
    ...(outline.length && {outline})};
}
