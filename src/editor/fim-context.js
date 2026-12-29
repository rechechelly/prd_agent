import { htmlRawMode } from "../../shared/html-completion-context.mjs";
import { relatedLines } from "../../shared/fim-text.mjs";
import { blockPathAt, completionSuffix } from "./completion-range";
import { proseStructure } from "./completion-structure";

// A distant definition or repeated field can be useful even when it falls
// outside the prompt. Rank short lines locally before sending any of them.
function* nearbyLines($from, code) {
  if (code) {
    const source = $from.parent.textContent;
    const start = Math.max(0, $from.parentOffset - 80000);
    yield* source.slice(start, start + 160000).split("\n", 5000);
    return;
  }
  const i = $from.index(0);
  for (let n = Math.max(0, i - 1000); n < Math.min($from.doc.childCount, i + 1000); n++) {
    const block = $from.doc.child(n);
    if (block.isTextblock && !block.type.spec.code && block.content.size <= 280)
      yield block.textContent;
  }
}

// Do not flatten the contents of nearby tables into prose. A bounded sample
// is already included separately. Media contributes only its label.
function proseBetween(doc, from, to) {
  let text = "", separated = true;
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isText) {
      text += node.text.slice(Math.max(0,from-pos),to-pos);
    } else if (node.type.name === "hardBreak") {
      text += "\n";
    } else if (node.isTextblock || node.isLeaf || node.type.spec.tableRole === "table") {
      if (!separated) text += "\n";
      separated = false;
      if (node.isTextblock) return;
      const label = String(node.attrs.alt || "").trim().slice(0,100);
      text += node.type.spec.tableRole === "table" ? "[Table]" :
        node.type.name === "image" || node.type.name === "video" ?
          "[" + node.type.name + (label && !/^(?:data:|https?:)/i.test(label) ? ": " + label : "") + "]" : "[Block]";
      return false;
    }
  });
  return text;
}

export function textContext($from, codeLanguage, cursor, online) {
  const {pos, doc, parent, parentOffset:offset} = $from;
  const code = typeof codeLanguage === "string";
  let before, after, structure, boundary, editableAfter;
  if (code) {
    // Code blocks are independent source buffers, even inside rich documents.
    const source = parent.textContent;
    before = source.slice(Math.max(0,offset-5000),offset);
    after = source.slice(offset,offset+1700);
    if (/^html$/i.test(codeLanguage)) cursor.rawMode = htmlRawMode(source,offset);
  } else {
    structure = proseStructure($from);
    const suffix = parent.isTextblock ? completionSuffix($from) : {};
    boundary = parent.isTextblock ? suffix.boundary : $from.nodeBefore?.type.name || $from.nodeAfter?.type.name;
    editableAfter = suffix.text || "";
    before = proseBetween(doc, Math.max(0,pos-3800),pos);
    after = proseBetween(doc, pos,Math.min(doc.content.size,pos+1250));
  }
  const related = online ? relatedLines(nearbyLines($from,code), before, after, code) : [];
  return {before,after,codeLanguage,structure,boundary,editableAfter,related,blockPath:blockPathAt($from)};
}
