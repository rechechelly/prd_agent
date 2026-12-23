import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { NodeSelection, Plugin, TextSelection } from "@tiptap/pm/state";
import { cellAround } from "@tiptap/pm/tables";
import { ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { listMarkers } from "../document-list-markers";

// Decorations keep generated markers and ordinals out of saved HTML and pasted lists.
function markers(doc) {
  const decorations = [];
  function visit(node, pos, depth) {
    if (node.isTextblock || node.isLeaf) return;
    const ordered = node.type.name === "orderedList";
    const list = ordered || node.type.name === "bulletList";
    const next = list && listMarkers(depth, { ordered, ...node.attrs });
    const childDepth = list || node.type.name === "taskList" ? depth + 1 : depth;
    node.forEach((child, offset) => {
      const from = pos + offset;
      if (next) {
        const { marker, value } = next(child.attrs.indent);
        const attrs = {};
        if (marker) attrs.style = "list-style-type:" + marker;
        if (value != null) attrs.value = String(value);
        if (attrs.style || attrs.value) decorations.push(Decoration.node(from, from + child.nodeSize, attrs));
      }
      visit(child, from + 1, childDepth);
    });
  }
  visit(doc, 0, 0);
  return DecorationSet.create(doc, decorations);
}

const listMarkerPlugin = new Plugin({
  state: {
    init: (_, state) => markers(state.doc),
    apply(tr, existing) {
      if (!tr.docChanged) return existing;
      // Ordinary typing cannot change levels. Map existing decorations instead
      // of walking every list and table on each keystroke.
      const inline = tr.steps.every((step, i) => {
        if (!(step instanceof ReplaceStep) || step.slice.openStart || step.slice.openEnd) return false;
        const from = tr.docs[i].resolve(step.from);
        return from.parent.inlineContent && step.to <= from.end() &&
          (!step.slice.size || step.slice.content.firstChild.isInline);
      });
      return inline ? existing.map(tr.mapping, tr.doc) : markers(tr.doc);
    },
  },
  props: { decorations: state => listMarkerPlugin.getState(state) },
});

// Keep the marker and text together without making the item a child of its
// previous sibling. The inline style also works outside the editor on share pages.
export const DocumentIndent = Extension.create({
  name: "documentIndent",
  addProseMirrorPlugins: () => [listMarkerPlugin],
  addGlobalAttributes() {
    return ["listItem", "image"].map(type => ({
      types: [type],
      attributes: {
        indent: {
          default: 0,
          keepOnSplit: true,
          parseHTML(element) {
            const level = Number(element.dataset.indent);
            return Number.isSafeInteger(level) && level > 0 ? level : 0;
          },
          renderHTML({ indent }) {
            if (!indent) return {};
            const pixels = indent * 40;
            const offset = `min(${pixels}px, 75%)`;
            // Existing nested lists keep their own position. At the 75% cap
            // the item's remaining width is 25%, so its inset is three times that width.
            const layout = type === "image"
              ? `display:block;max-width:calc(100% - ${offset})`
              : `--list-outset:max(-${pixels}px, -300%)`;
            return {
              "data-indent": indent,
              style: `margin-inline-start:${offset};${layout}`,
            };
          },
        },
      },
    }));
  },
});

export function indentDocumentLine(view, event) {
  if (!view.editable || view.composing || event.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey) return false;
  const { state } = view;
  const { selection } = state;
  const { $from } = selection;
  if (cellAround($from) || view.dom.querySelector(".marqueeSelected")) return false;

  let pos;
  if (selection instanceof NodeSelection && selection.node.type.name === "image") {
    pos = selection.from;
  } else if (selection instanceof TextSelection && selection.empty &&
      $from.depth >= 3 && $from.node(-1).type.name === "listItem" && $from.index(-1) === 0) {
    // Away from the line start, completion gets first refusal. A delayed
    // single Tab is replayed with defaultPrevented set.
    if ($from.parentOffset && !event.shiftKey && !event.defaultPrevented) return false;
    pos = $from.before(-1);
  } else return false;

  const node = state.doc.nodeAt(pos);
  const level = node.attrs.indent;
  if (event.shiftKey && !level) {
    // Keep native outdent for existing nested HTML lists.
    return node.type.name === "image" || $from.node(-3).type.name !== "listItem";
  }
  const tr = closeHistory(state.tr)
    .setNodeAttribute(pos, "indent", level + (event.shiftKey ? -1 : 1))
    .setMeta("skipAutoCompletion", true);
  view.dispatch(tr.scrollIntoView());
  return true;
}
