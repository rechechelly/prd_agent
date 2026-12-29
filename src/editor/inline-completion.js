import { ui } from "../i18n.js";
import { closeHistory } from "@tiptap/pm/history";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import { CellSelection, cellAround, selectedRect } from "@tiptap/pm/tables";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { editOnlineFileBody } from "../../shared/online-file-edit.mjs";
import { fallbackCompletion } from "../../shared/completion-fallback.mjs";
import { targetEdits } from "../../shared/completion-targets.mjs";
import { online } from "../service";
import { selectedModel } from "../workspace/providers";
import { toast } from "../shared";
import { documentCompletionRange, forwardTargets, resolveCellTargets } from "./completion-range";
import { requestFim } from "../workspace/fim";
import { createCompletionHistory } from "./completion-history";
import { textContext } from "./fim-context";
import { showCompletionIndicator } from "./completion-indicator";
import { previewCellEdits, previewFormulaWarning } from "./completion-tables";

// Tab's browser default can't be replayed after waiting for the second key.
function normalTab(view, event) {
  if (view.someProp("handleKeyDown", handler => handler(view, event))) return;
  const controls = [...document.querySelectorAll('a[href],button,input,select,textarea,summary,[contenteditable=true],[tabindex]')]
    .filter(el => !el.matches(":disabled") && el.tabIndex >= 0 && !el.closest("[inert]") &&
      el.getClientRects().length && getComputedStyle(el).visibility !== "hidden" && !view.dom.contains(el));
  (controls.find(el => view.dom.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) || controls[0])?.focus();
}

// An image node has no text caret. Suggest a sibling after it without touching the document.
function completionPoint(selection) {
  let point = selection.$from;
  if (selection instanceof CellSelection) {
    const rect = selectedRect({selection});
    const cell = point.doc.resolve(rect.tableStart + rect.map.map[rect.top * rect.map.width + rect.left]);
    const text = Selection.findFrom(cell, 1, true);
    point = text && text.from < cell.pos + cell.nodeAfter.nodeSize ? text.$from : cell.doc.resolve(cell.pos + 1);
  } else if (selection instanceof NodeSelection) {
    point = selection.$to;
  } else if (!selection.empty) return;
  const paragraph = point.doc.type.schema.nodes.paragraph;
  if (point.parent.isTextblock || (paragraph && point.parent.canReplaceWith(point.index(), point.index(), paragraph)))
    return point;
}

// A long empty stretch can put the document's subject outside the ordinary prompt window.
function distantMaterial(doc, cursor) {
  let distance = Infinity, contextSample = "";
  doc.descendants((node, pos) => {
    const sample = node.isText ? node.text.trim() : node.type.name === "image" ? (node.attrs.alt || "[Image]") :
      node.type.spec.tableRole === "table" ? "[Table]" : node.isLeaf && node.isBlock ? "[Block]" : "";
    if (!sample) return;
    const gap = Math.max(0, pos - cursor, cursor - pos - node.nodeSize);
    if (gap < distance) {
      distance = gap;
      contextSample = pos < cursor ? sample.slice(-300) : sample.slice(0,300);
    }
  });
  return contextSample;
}

// Consume a typed prefix of a plain, visible completion without a round trip.
// A replacement, formatting change, paste at another position or selection
// change must invalidate the previous snapshot.
function typedThrough(old, state, candidate) {
  const text = candidate?.continuation;
  if (!text || !old.selection.empty || !state.selection.empty ||
      candidate.tr.before !== old.doc || candidate.at !== old.selection.from) return;
  const length = state.selection.from - old.selection.from;
  if (length < 1 || length >= text.length || !old.selection.$from.parent.isTextblock) return;
  if (state.doc.content.size - old.doc.content.size !== length ||
      !old.tr.insertText(text.slice(0,length)).doc.eq(state.doc)) return;
  return {changes:[{target:"L1",old_text:"",new_text:text.slice(length)}]};
}

export function editorCompletion({ getFile, isActive, autoEnabled, markdown, status }) {
  const key = new PluginKey("inlineCompletion");
  const history = createCompletionHistory({includeCode:true});
  let skipAutoFor, historyFile, dismissed;
  let view, debounce, tab, controller, candidate, previous, composing = false, accepting = false;
  function reset() {
    clearTimeout(debounce);
    clearTimeout(tab);
    debounce = tab = undefined;
    controller?.abort();
    if (controller) status("");
    controller = candidate = previous = undefined;
  }
  function clear() {
    reset();
    if (view && key.getState(view.state) !== DecorationSet.empty)
      view.dispatch(view.state.tr.setMeta(key, DecorationSet.empty));
  }
  function eligible() {
    return isActive() && view?.hasFocus() && view.editable && !view.composing && !composing &&
      !!completionPoint(view.state.selection);
  }
  function dismiss(replacing) {
    if (candidate?.signature) {
      dismissed = {signature:candidate.signature, replacing, pos:view.state.selection.from};
    } else if (!replacing) dismissed = undefined;
  }
  async function generate(manual, reuse) {
    debounce = undefined;
    if (manual) dismiss(true);
    const rejected = dismissed?.pos === view.state.selection.from ? dismissed : undefined;
    const last = manual ? candidate?.suggestion || previous : undefined;
    clear();
    if (!eligible()) return;
    previous = last;
    const token = controller = new AbortController();
    const file = getFile(), { doc: base, selection } = view.state;
    const $from = completionPoint(selection), from = $from.pos;
    const fileId = file.id, fileBody = file.html;
    const code = !!$from.parent.type.spec.code && !cellAround($from);
    const codeLanguage = code ? (markdown ? $from.parent.attrs.language || "" : "html") : undefined;
    const {targets, table, tableSpan, cellContext, referenceTables} = code ?
      {targets:online ? [{key:"L1",text:"",start:from}] : forwardTargets($from)} : documentCompletionRange($from);
    if (cellContext && selection instanceof CellSelection) {
      const rect = selectedRect(view.state);
      cellContext.selection = {top:rect.top+1,bottom:rect.bottom,left:rect.left+1,right:rect.right};
    }
    const cursor = {blockOffset:$from.parentOffset, target:cellContext?.cursor ?? "L1"};
    const prose = !code && !cellContext;
    const context = {
      cursor, table, cellContext, referenceTables, targets,
      ...(!cellContext && !reuse && textContext($from,codeLanguage,cursor,online)),
      recentEdits: !cellContext && historyFile === fileId ? history.recent(code,$from) : undefined,
      previous: last, trigger:manual ? "manual" : "auto",
    };
    if (!reuse && !cellContext && !context.before.trim() && !context.after.trim() && !referenceTables?.length) {
      if (prose) context.contextSample = distantMaterial(base, from);
      if (!context.contextSample && (!manual || !online)) {
        reset();
        if (manual) toast(ui("输入内容后可获取补全建议"));
        return;
      }
    }
    context.hasContent = true;
    const current = () => !token.signal.aborted && eligible() && file === getFile() && file.id === fileId && file.html === fileBody &&
      view.state.doc === base && selection.eq(view.state.selection);
    const hideIndicator = !reuse && showCompletionIndicator(view, from, token.signal);
    try {
      if (!reuse) status(ui("正在补全…"));
      const {changes, cellEdits = [], source, reason} = reuse ?? (online ?
        await requestFim(file, context, token.signal) : fallbackCompletion(context));
      if (!current()) {
        if (controller === token) clear();
        return;
      }
      const editTargets = cellContext ? resolveCellTargets(base, tableSpan, cellContext, [...changes,...cellEdits], from) : targets;
      const byKey = new Map(editTargets.map(t => [t.key, t]));
      const applicable = cellContext ? changes.filter(edit => byKey.has(edit.target)) : changes;
      const matches = targetEdits(editTargets, applicable, context.before, cellContext ? editTargets.length : undefined).map(edit => {
        const {start} = byKey.get(edit.target);
        return { start: start + edit.from, end: start + edit.to, content: edit.content, target:edit.target };
      }).filter(edit => !(!cellContext && edit.start === from && edit.end === from && history.restoresDeletion(from, edit.content)));
      const typedEdits = cellEdits.filter(edit => byKey.has(edit.target));
      const signature = JSON.stringify([matches.map(({start,end,content}) =>
        [start,end,code ? content : content.trim()]), typedEdits]);
      // Esc cancels the preview. A later explicit request can recover it.
      // Double Tab on a visible suggestion requests a different suggestion.
      if (signature && signature === rejected?.signature && (!manual || rejected.replacing)) {
        status(manual ? ui("暂无可采纳的补全") : "");
        return;
      }
      const decorations = [];
      const edits = matches.sort((a,b) => a.start - b.start).flatMap(({ start, end, content: value }) => {
        if (start < end)
          decorations.push(Decoration.inline(start, end, { "data-inline-delta": "remove" }));
        if (!value) return [{range:{fileId, base, from:start, to:end}, content:value}];
        const parts = code ? [{content:value, dom:value}] : markdown(value, base.resolve(start), start === end);
        return parts.map(({at, content, dom, block}) => {
          const added = document.createElement("span");
          added.dataset.inlineDelta = "add";
          added.className = block ? "completionAddition completionBlocks" : "completionAddition";
          added.append(dom);
          decorations.push(Decoration.widget(at ?? end, added, { side:1, ignoreSelection:true }));
          return {range:{fileId, base, from:at ?? start, to:at ?? end}, content};
        });
      });
      const formulas = typedEdits.length ? previewCellEdits(fileId,base,typedEdits,byKey,edits,decorations) : [];
      if (!edits.length) {
        status(manual ? ui("暂无可采纳的补全") : "");
        return;
      }
      // Resolve once before showing the preview, so Tab cannot accept an overlapping batch.
      const tr = closeHistory(view.state.tr);
      editOnlineFileBody(fileId, base, edits, (start, end, content) => {
        if (typeof content === "string") tr.insertText(content, start, end);
        else tr.replaceRange(start, end, content);
      });
      const end = tr.mapping.map(edits.reduce((end, edit) => Math.max(end, edit.range.to), from));
      tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1));
      const warning = previewFormulaWarning(tr.doc,tableSpan,formulas);
      const continuation = online && !cellContext && edits.length === 1 && edits[0].range.from === from &&
        edits[0].range.to === from && typeof edits[0].content === "string" && edits[0].content === changes[0]?.new_text &&
        !edits[0].content.includes("\n") ? edits[0].content : undefined;
      candidate = { suggestion: cellContext ? {cellEdits} : changes, tr, current, signature,
        at:from, fileId, continuation };
      view.dispatch(view.state.tr.setMeta(key, DecorationSet.create(base, decorations)));
      status(warning + (source === "local" ? ui("本地 · ") : "") + (edits.length > 1 ? ui("Tab 采纳 ") + edits.length + ui(" 处") : ui("Tab 采纳")), reason);
    } catch (e) {
      if (current()) {
        status(ui("补全失败"), e.message);
        if (manual) toast(e.message);
      }
    } finally {
      if (hideIndicator) hideIndicator();
    }
  }
  function schedule(reuse) {
    if (!autoEnabled() || !eligible() || (online && !selectedModel("completion"))) return;
    const delay = view.state.selection.$from.parent.type.spec.code ? 180 : 280;
    debounce = setTimeout(() => generate(false, reuse), reuse ? 0 : delay);
  }
  function accept(result) {
    if (result !== candidate) return;
    if (!result.current()) return clear();
    reset();
    accepting = true;
    try { view.dispatch(result.tr.setMeta(key, DecorationSet.empty).scrollIntoView()); }
    finally { accepting = false; }
  }
  function keydown(_, event) {
    // A delayed single Tab is replayed through the remaining editor keymaps.
    if (event.defaultPrevented) return false;
    if (event.key === "Escape") { dismiss(false); clear(); return false; }
    if (event.key !== "Tab" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing || !eligible()) {
      clearTimeout(tab);
      tab = undefined;
      return false;
    }
    event.preventDefault();
    if (event.repeat) return true;
    if (tab !== undefined) void generate(true);
    else {
      clearTimeout(debounce);
      debounce = undefined;
      const result = candidate;
      tab = setTimeout(() => {
        tab = undefined;
        if (!eligible()) return;
        if (result) accept(result);
        else normalTab(view, event);
      }, 280);
    }
    return true;
  }
  const plugin = new Plugin({
    key,
    state: {
      init() {
        history.clear();
        dismissed = undefined;
        return DecorationSet.empty;
      },
      apply(tr, current, old) {
        if (tr.docChanged) {
          skipAutoFor = tr.getMeta("skipAutoCompletion") ? tr.doc : undefined;
          dismissed = undefined;
          if (online) {
            const id = getFile()?.id;
            if (historyFile !== id || tr.getMeta("preventUpdate")) history.clear();
            historyFile = id;
            if (id && !accepting && view?.hasFocus() && isActive()) history.record(tr);
          }
        }
        return tr.getMeta(key) ?? (tr.docChanged || !tr.selection.eq(old.selection) ? DecorationSet.empty : current);
      },
    },
    props: {
      decorations: state => key.getState(state),
      handleKeyDown: keydown,
      handleDOMEvents: {
        blur: () => { clear(); return false; },
        pointerdown: () => { clear(); return false; },
        compositionstart: () => { composing = true; clear(); return false; },
        compositionend: () => {
          composing = false;
          reset();
          // ProseMirror finalizes the native composition after this event handler.
          debounce = setTimeout(schedule, 0);
          return false;
        },
      },
    },
    view(editorView) {
      view = editorView;
      return { update(_, old) {
        const { doc, selection } = view.state;
        const changed = doc !== old.doc;
        if (!changed && selection.eq(old.selection)) return;
        const reschedule = debounce !== undefined;
        const reuse = changed && !composing && !view.composing && candidate?.fileId === getFile()?.id
          ? typedThrough(old, view.state, candidate) : undefined;
        reset();
        if (!accepting && doc !== skipAutoFor && (changed || reschedule)) schedule(reuse);
      }, destroy() { reset(); view = undefined; } };
    },
  });
  return { plugin, clear, get hasSuggestion() { return !!candidate; } };
}
