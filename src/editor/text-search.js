import { TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { fileSearch, occurrences } from "./find-replace";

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
    reveal({from,to}) {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)).scrollIntoView());
    },
    replace(hits, text) {
      const tr = closeHistory(view.state.tr);
      for (let i = hits.length - 1; i >= 0; i--) tr.insertText(text, hits[i].from, hits[i].to);
      view.dispatch(tr);
    },
    focus: () => view.focus(),
  });
}
