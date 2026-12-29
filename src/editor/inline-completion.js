import { ui } from "../i18n.js";
import { closeHistory } from "@tiptap/pm/history";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import { CellSelection, cellAround, selectedRect } from "@tiptap/pm/tables";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { editOnlineFileBody } from "../../shared/online-file-edit.mjs";
import { htmlRawMode } from "../../shared/html-completion-context.mjs";
import { fallbackCompletion } from "../../shared/completion-fallback.mjs";
import { targetEdits } from "../../shared/completion-targets.mjs";
import { api, online } from "../service";
import { selectedModel } from "../workspace/providers";
import { toast } from "../shared";
import { blockPathAt, completionSuffix, documentCompletionRange, forwardTargets, resolveCellTargets } from "./completion-range";
import { completionImages } from "./completion-images";
import { createCompletionHistory } from "./completion-history";
import { proseStructure } from "./completion-structure";
import { showCompletionIndicator } from "./completion-indicator";
import { previewCellEdits, previewFormulaWarning, previewTables } from "./completion-tables";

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

async function requestCompletion(context, file, signal) {
  if (!online) return fallbackCompletion(context);
  return api("agent", {mode:"complete", doc:file.id, title:file.title, ...context}, {signal});
}

export function editorCompletion({ getFile, isActive, autoEnabled, markdown, status }) {
  const key = new PluginKey("inlineCompletion");
  const history = markdown && createCompletionHistory();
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
    }
  }
  async function generate(manual) {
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
    const gap = !$from.parent.isTextblock;
    const fileId = file.id, fileBody = file.html;
    const suffix = gap ? {text:""} : completionSuffix($from);
    const code = !!$from.parent.type.spec.code && !cellAround($from);
    const offset = $from.parentOffset, block = $from.parent;
    const codeLanguage = code ? (markdown ? block.attrs.language || "" : "html") : undefined;
    const starts = offset === 0 || (code && block.textBetween(offset - 1, offset) === "\n");
    const ends = offset === block.content.size || (code && block.textBetween(offset, offset + 1) === "\n");
    const {targets, table, tables, tableSpans, documentLayout, cellContext, referenceTables} = code ?
      {targets:forwardTargets($from)} : documentCompletionRange($from);
    if (cellContext && selection instanceof CellSelection) {
      const rect = selectedRect(view.state);
      cellContext.selection = {top:rect.top+1,bottom:rect.bottom,left:rect.left+1,right:rect.right};
    }
    const cursor = {position:from, blockOffset:offset, target:targets.find(t => t.start + (t.caretOffset || 0) === from)?.key};
    const prose = !code && !cellContext;
    const structure = prose ? proseStructure($from) : undefined;
    const leaf = side => node => {
      if (structure && (node.type.name === "image" || node.type.name === "video")) {
        const media = structure[side] ??= [];
        if (media.length < 12) media.push(node.type.name);
      }
      return "\n";
    };
    const recentEdits = prose && historyFile === fileId ? history?.recent() : undefined;
    if (code) {
      const text = block.textContent;
      if (offset > 3500 && /^html$/i.test(codeLanguage)) cursor.rawMode = htmlRawMode(text,offset);
      let line = 1, start = 0;
      for (let newline = text.indexOf("\n"); newline >= 0 && newline < offset; newline = text.indexOf("\n", start)) {
        start = newline + 1;
        line++;
      }
      Object.assign(cursor, {line, column:offset - start + 1});
    }
    const context = {
      cursor,
      structureTables: cellContext ? tableSpans?.filter(t => t.complete).map(t => t.id) : undefined,
      structure, recentEdits:recentEdits?.length ? recentEdits : undefined,
      before: cellContext ? "" : base.textBetween(Math.max(0, from - 3501), from, "\n", leaf("mediaBefore")).slice(-3500),
      after: cellContext ? "" : suffix.boundary === "image" ? suffix.text :
        base.textBetween(from, Math.min(base.content.size, from + 1001), "\n", leaf("mediaAfter")).slice(0, 1000),
      table, tables, cellContext, referenceTables, documentLayout, targets: targets.map(({key,text,append}) => ({key,text,append})),
      boundary: gap ? ($from.nodeBefore?.type.name || $from.nodeAfter?.type.name) : suffix.boundary,
      editableAfter: suffix.text, blockPath: blockPathAt($from),
      cursorAt: gap ? "empty" : starts ? (ends ? "empty" : "start") : ends ? "end" : "middle",
      atFileEnd: Selection.atEnd(base).from === from,
      codeLanguage,
      modelId: selectedModel("completion"), previous: last, trigger:manual ? "manual" : "auto",
    };
    if (!context.before.trim() && !context.after.trim() && !table && !tables && !referenceTables?.length) {
      context.contextSample = distantMaterial(base, from);
      if (!context.contextSample && (!manual || !online)) {
        reset();
        if (manual) toast(ui("输入内容后可获取补全建议"));
        return;
      }
    }
    context.hasContent = true;
    const current = () => !token.signal.aborted && eligible() && file === getFile() && file.id === fileId && file.html === fileBody &&
      view.state.doc === base && selection.eq(view.state.selection);
    const hideIndicator = showCompletionIndicator(view, from, token.signal);
    try {
      status(ui("正在补全…"));
      if (online && !code && !cellContext) context.images = await completionImages(view, from, tableSpans, token.signal);
      if (!current()) return;
      const {changes, cellEdits = [], tables:operations, source, reason} = await requestCompletion(context, file, token.signal);
      if (!current()) {
        if (controller === token) clear();
        return;
      }
      const editTargets = cellContext ? resolveCellTargets(base, tableSpans[0], cellContext, [...changes,...cellEdits], from) : targets;
      const byKey = new Map(editTargets.map(t => [t.key, t]));
      const applicable = cellContext ? changes.filter(edit => byKey.has(edit.target)) : changes;
      const matches = targetEdits(editTargets, applicable, context.before, cellContext ? editTargets.length : undefined).map(edit => {
        const {start} = byKey.get(edit.target);
        return { start: start + edit.from, end: start + edit.to, content: edit.content, target:edit.target };
      }).filter(edit => !(prose && edit.start === from && edit.end === from && history?.restoresDeletion(from, edit.content)));
      const typedEdits = cellEdits.filter(edit => byKey.has(edit.target));
      const signature = prose && matches.length && !operations?.length && !typedEdits.length &&
        matches.every(edit => /^(L\d+|p\d+|pAfter)$/.test(edit.target))
        ? JSON.stringify(matches.map(({start,end,content}) => [start,end,content.trim()])) : undefined;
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
      if (operations?.length)
        previewTables({fileId, base, cursor:from, spans:tableSpans, operations, edits, decorations, formulas});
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
      const warning = previewFormulaWarning(tr.doc,tableSpans?.[0],formulas);
      candidate = { suggestion: cellContext ? {operations,changes,cellEdits} : changes, tr, current, signature };
      view.dispatch(view.state.tr.setMeta(key, DecorationSet.create(base, decorations)));
      status(warning + (source === "local" ? ui("本地 · ") : "") + (edits.length > 1 ? ui("Tab 采纳 ") + edits.length + ui(" 处") : ui("Tab 采纳")), reason);
    } catch (e) {
      if (current()) {
        status(ui("补全失败"), e.message);
        if (manual) toast(e.message);
      }
    } finally {
      hideIndicator();
    }
  }
  function schedule() {
    if (autoEnabled() && eligible()) debounce = setTimeout(() => generate(false), 350);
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
        history?.clear();
        dismissed = undefined;
        return DecorationSet.empty;
      },
      apply(tr, current, old) {
        if (tr.docChanged) {
          skipAutoFor = tr.getMeta("skipAutoCompletion") ? tr.doc : undefined;
          dismissed = undefined;
          if (history && online) {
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
        reset();
        if (!accepting && doc !== skipAutoFor && (changed || reschedule)) schedule();
      }, destroy() { reset(); view = undefined; } };
    },
  });
  return { plugin, clear, get hasSuggestion() { return !!candidate; } };
}
