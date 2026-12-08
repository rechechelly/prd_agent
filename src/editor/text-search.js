import { Plugin, TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { fileSearch, occurrences } from "./find-replace";
import "./text-search.css";

export const searchHighlights = new Plugin({
  state: {
    init: () => DecorationSet.empty,
    apply: (tr, current) => tr.getMeta(searchHighlights) ?? (tr.docChanged ? DecorationSet.empty : current),
  },
  props: { decorations: state => searchHighlights.getState(state) },
});

export function editorSearch(rail, view) {
  return fileSearch(rail, {
    matches(pattern, editing) {
      const hits = [];
      view.state.doc.descendants((node, pos) => {
        if (editing && node.attrs.formula) return false;
        if (!node.isTextblock) return;
        let run = "", start;
        function flush() {
          for (const {from,to} of occurrences(run, pattern)) hits.push({from:start + from, to:start + to});
          run = "";
        }
        node.forEach((part, offset) => {
          if (!part.isText) return flush();
          if (!run) start = pos + 1 + offset;
          run += part.text;
        });
        flush();
        return false;
      });
      return hits;
    },
    highlight(hits, index) {
      if (!hits.length && searchHighlights.getState(view.state) === DecorationSet.empty) return;
      const marks = hits.map(({ from, to }, i) => Decoration.inline(from, to, {
        class: i === index ? "file-search-hit file-search-current" : "file-search-hit",
      }));
      view.dispatch(view.state.tr.setMeta(searchHighlights, DecorationSet.create(view.state.doc, marks)));
    },
    reveal() {
      const active = view.dom.querySelector(".file-search-current");
      active?.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      return active;
    },
    replace(hits, text) {
      const tr = closeHistory(view.state.tr);
      for (let i = hits.length - 1; i >= 0; i--) tr.insertText(text, hits[i].from, hits[i].to);
      view.dispatch(tr);
    },
    focus(hit) {
      if (hit) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, hit.from, hit.to)));
      view.focus();
    },
  });
}
