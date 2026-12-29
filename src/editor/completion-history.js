import { ReplaceStep } from "@tiptap/pm/transform";

const maxEdits = 6, maxChars = 120;

function proseBlock($from) {
  if (!["paragraph", "heading"].includes($from.parent.type.name)) return false;
  for (let depth = 1; depth < $from.depth; depth++)
    if ($from.node(depth).type.spec.tableRole) return false;
  return true;
}

// Keep the field label for short list items and only a local excerpt for long paragraphs.
function excerpt(block, start) {
  return block.textBetween(start, Math.min(block.content.size, start + maxChars), "", "\n");
}

export function createCompletionHistory({includeCode = false} = {}) {
  const edits = [];
  let last, deletion;
  function clear() {
    edits.length = 0;
    last = deletion = undefined;
  }
  function record(tr) {
    if (!tr.docChanged) return;
    if (tr.getMeta("preventUpdate")) return clear();
    if (tr.getMeta("skipAutoCompletion") || tr.getMeta("addToHistory") === false) {
      last = deletion = undefined;
      return;
    }
    for (const [i, step] of tr.steps.entries()) {
      if (step.from === 0 && step.to === tr.docs[i].content.size) {
        clear();
        continue;
      }
      if (!(step instanceof ReplaceStep)) continue;
      const {from, to} = step, point = tr.docs[i].resolve(from);
      if (to > point.end() || step.slice.openStart || step.slice.openEnd ||
          step.slice.content.content.some(node => !node.isText)) {
        if (to > from) clear();
        continue;
      }
      const code = !!point.parent.type.spec.code;
      if (!proseBlock(point) && !(includeCode && code && point.depth === 1)) continue;
      const next = (tr.docs[i + 1] || tr.doc).resolve(from).parent;
      // Typing, repeated backspace and IME replacements touch the previous edit range.
      const composition = tr.getMeta("composition");
      const merge = last && last.block === point.start() &&
        from <= last.to && to >= last.from &&
        point.parentOffset >= last.start && point.parentOffset < last.start + maxChars &&
        (tr.time - last.time < 5000 || (composition && composition === last.composition)) &&
        excerpt(point.parent, last.start) === last.after;
      const start = merge ? last.start : Math.max(point.parent.content.size, next.content.size) <= maxChars
        ? 0 : Math.max(0, point.parentOffset - 40);
      const before = merge ? last.before : excerpt(point.parent, start);
      const after = excerpt(next, start);
      if (merge) edits.pop();
      last = { code, block:point.start(), start, from:merge ? Math.min(last.from, from) : from,
        to:from + step.slice.size, time:tr.time, composition, before, after };
      // Derive the deletion from the actual step, even if both excerpts
      // are truncated. Drop older excerpts that may contain removed text.
      if (!step.slice.size && to > from) {
        const deleted = point.parent.textBetween(point.parentOffset, Math.min(to, from+maxChars) - point.start());
        const prior = merge && deletion;
        const text = prior && prior.pos === to ? deleted + prior.text :
          prior && prior.pos === from ? prior.text + deleted : deleted;
        deletion = {pos:from, text:text.slice(0,maxChars)};
        edits.length = 0;
        last.deleted = true;
      } else deletion = undefined;
      if (before !== after) edits.push(last);
      else last = undefined;
      if (edits.length > maxEdits) edits.shift();
    }
  }
  return {
    record, clear,
    recent: (code = false, point) => edits.filter(edit => {
      if (edit.code !== code) return false;
      // A document can contain several independent source buffers. Verify
      // both the block and its current text before reusing a distant edit.
      return !code || (point && point.start() === edit.block && edit.start < point.parent.content.size &&
        excerpt(point.parent,edit.start) === edit.after);
    }).map(({before, after, deleted}) => deleted ? {deleted:true, after} : {before, after}),
    restoresDeletion: (pos, text) => deletion?.pos === pos && deletion.text.trim() === text.trim().slice(0,maxChars),
  };
}
