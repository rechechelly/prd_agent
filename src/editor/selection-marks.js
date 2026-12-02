import { closeHistory } from "@tiptap/pm/history";
import { Selection, TextSelection } from "@tiptap/pm/state";
import { CellSelection, cellAround } from "@tiptap/pm/tables";

export function cellMarkRanges(state) {
  const selection = state.selection;
  if (selection instanceof CellSelection) {
    if (selection.$anchorCell.pos === selection.$headCell.pos && !selection.$headCell.nodeAfter.textContent) {
      const caret = Selection.findFrom(selection.$headCell, 1, true);
      if (caret && caret.from < selection.to) return [{from:caret.from, to:caret.to}];
    }
    return selection.ranges.map(({ $from, $to }) => ({from:$from.pos, to:$to.pos}));
  }
  if (!(selection instanceof TextSelection) || !selection.empty) return [];
  const cell = cellAround(selection.$from);
  if (!cell) return [];
  if (!cell.nodeAfter.textContent) return [{from:selection.from, to:selection.to}];
  return [{from:cell.pos + 1, to:cell.pos + 1 + cell.nodeAfter.content.size}];
}

// A rectangular selection has disjoint ranges. Formatting only visits text
// inside those ranges, so inline images and cells between selected rows are untouched.
function visitText(state, ranges, visit) {
  for (const {from, to} of ranges) {
    if (from === to) {
      const point = state.doc.resolve(from);
      visit(state.storedMarks || point.marks(), from, to, point.parent);
      continue;
    }
    state.doc.nodesBetween(from, to, (node, pos, parent) => {
      if (node.isText) visit(node.marks, Math.max(from, pos), Math.min(to, pos + node.nodeSize), parent);
    });
  }
}

export function selectionMarkValues(state, ranges, names) {
  const values = Object.fromEntries(names.map(name => [name, new Set()]));
  visitText(state, ranges, (marks, from, to, parent) => {
    for (const name of names) {
      const type = state.schema.marks[name];
      if (!parent.type.allowsMarkType(type)) continue;
      const mark = type.isInSet(marks);
      values[name].add(mark ? mark.attrs.color ?? true : false);
    }
  });
  return values;
}

export function applySelectionMarks(editor, ranges, styles) {
  const state = editor.state, tr = closeHistory(state.tr);
  const marks = Object.entries(styles).map(([name, value]) => {
    const type = state.schema.marks[name];
    return [type, value ? type.create(value === true ? undefined : {color:value}) : null];
  });
  visitText(state, ranges, (_active, from, to, parent) => {
    for (const [type, mark] of marks) {
      if (!parent.type.allowsMarkType(type)) continue;
      if (from === to) {
        if (!tr.selection.empty || tr.selection.from !== from) tr.setSelection(TextSelection.create(tr.doc, from));
        if (mark) tr.addStoredMark(mark);
        else tr.removeStoredMark(type);
      } else if (mark) tr.addMark(from, to, mark);
      else tr.removeMark(from, to, type);
    }
  });
  if (tr.docChanged || tr.storedMarksSet) editor.view.dispatch(tr);
  editor.view.focus();
}

export function toggleSelectionMark(editor, ranges, name) {
  const values = selectionMarkValues(editor.state, ranges, [name])[name];
  if (values.size) applySelectionMarks(editor, ranges, { [name]: values.has(false) });
}
