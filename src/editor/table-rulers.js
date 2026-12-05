import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { columnLabel } from "../../shared/table-cells.mjs";

const key = new PluginKey("tableRulers");
const edgeLabels = new WeakMap();

function labels(table) {
  if (edgeLabels.has(table)) return edgeLabels.get(table);
  const map = TableMap.get(table),
    cells = new Map();
  function label(offset, attribute, name) {
    if (!cells.has(offset)) cells.set(offset, {});
    cells.get(offset)[attribute] = name;
  }
  for (let c = 0; c < map.width;) {
    const offset = map.map[c],
      span = table.nodeAt(offset).attrs.colspan;
    label(
      offset,
      "data-doc-column",
      span === 1 ? columnLabel(c + 1) : columnLabel(c + 1) + "–" + columnLabel(c + span),
    );
    c += span;
  }
  for (let r = 0; r < map.height;) {
    const offset = map.map[r * map.width],
      span = table.nodeAt(offset).attrs.rowspan;
    label(offset, "data-doc-row", span === 1 ? String(r + 1) : r + 1 + "–" + (r + span));
    r += span;
  }
  edgeLabels.set(table, cells);
  return cells;
}

function rulers(doc) {
  const decorations = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) return false;
    if (node.type.spec.tableRole !== "table") return;
    for (const [offset, attrs] of labels(node)) {
      const start = pos + 1 + offset;
      decorations.push(Decoration.node(start, start + node.nodeAt(offset).nodeSize, attrs));
    }
  });
  return DecorationSet.create(doc, decorations);
}

export const TableRulers = Extension.create({
  name: "tableRulers",
  addProseMirrorPlugins: () => [
    new Plugin({
      key,
      state: {
        init: (_, state) => rulers(state.doc),
        apply: (tr, existing) => (tr.docChanged ? rulers(tr.doc) : existing),
      },
      props: { decorations: (state) => key.getState(state) },
    }),
  ],
});
