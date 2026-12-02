import { closeHistory } from "@tiptap/pm/history";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { cursorEdits, editOnlineFileBody } from "../../shared/online-file-edit.mjs";
import { fallbackCompletion } from "../../shared/completion-fallback.mjs";
import { targetEdits } from "../../shared/completion-targets.mjs";
import { api, online } from "../service";
import { selectedModel } from "../workspace/providers";
import { toast } from "../shared";
import { blockPathAt, completionSuffix, documentCompletionRange, forwardTargets } from "./completion-range";
import { completionImages } from "./completion-images";
import { showCompletionIndicator } from "./completion-indicator";

const contextLeaf = node => node.type.name === "image" ? "［图片］" : "\n";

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
    const cell = selection.$headCell;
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
    const sample = node.isText ? node.text.trim() : node.type.name === "image" ? (node.attrs.alt || "［图片］") :
      node.type.spec.tableRole === "table" ? "［表格］" : node.isLeaf && node.isBlock ? "［内容块］" : "";
    if (!sample) return;
    const gap = Math.max(0, pos - cursor, cursor - pos - node.nodeSize);
    if (gap < distance) {
      distance = gap;
      contextSample = pos < cursor ? sample.slice(-300) : sample.slice(0,300);
    }
  });
  return contextSample;
}

async function requestCompletion(context, file, targets, signal) {
  if (!online) return fallbackCompletion(context, {targets, title:file.title});
  try {
    return await api("agent", {mode:"complete", format:"list", doc:file.id, title:file.title, ...context}, signal);
  } catch (error) {
    if (signal.aborted || !(error instanceof TypeError || error instanceof SyntaxError ||
        error.status >= 500 || [408, 429].includes(error.status))) throw error;
    const local = fallbackCompletion(context, {targets, title:file.title});
    return {...local, reason:[local.reason, error.message].filter(Boolean).join("。")};
  }
}

export function editorCompletion({ getFile, isActive, autoEnabled, markdown, status }) {
  const key = new PluginKey("inlineCompletion");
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
  async function generate(manual) {
    debounce = undefined;
    const last = manual ? candidate?.list || previous : undefined;
    clear();
    if (!eligible()) return;
    previous = last;
    const token = controller = new AbortController();
    const file = getFile(), { doc: base, selection } = view.state;
    const $from = completionPoint(selection), from = $from.pos;
    const gap = !$from.parent.isTextblock;
    const fileId = file.id, fileBody = file.html;
    const suffix = gap ? {text:"",positions:[from]} : completionSuffix($from);
    const code = !!$from.parent.type.spec.code;
    const offset = $from.parentOffset, block = $from.parent;
    const starts = offset === 0 || (code && block.textBetween(offset - 1, offset) === "\n");
    const ends = offset === block.content.size || (code && block.textBetween(offset, offset + 1) === "\n");
    const {targets, table, tables, tableSpans, documentLayout} = gap ?
      {targets:[{key:"L1",text:"",start:from}]} : code ? {targets:forwardTargets($from)} : documentCompletionRange($from);
    const context = {
      before: base.textBetween(Math.max(0, from - 3501), from, "\n", contextLeaf).slice(-3500),
      after: suffix.boundary === "image" ? suffix.text :
        base.textBetween(from, Math.min(base.content.size, from + 1001), "\n", contextLeaf).slice(0, 1000),
      table, tables, documentLayout, targets: targets.map(({key,text,append}) => ({key,text,append})),
      boundary: gap ? ($from.nodeBefore?.type.name || $from.nodeAfter?.type.name) : suffix.boundary,
      editableAfter: suffix.text, blockPath: blockPathAt($from),
      cursorAt: gap ? "empty" : starts ? (ends ? "empty" : "start") : ends ? "end" : "middle",
      atFileEnd: Selection.atEnd(base).from === from,
      codeLanguage: code ? (markdown ? $from.parent.attrs.language || "" : "html") : undefined,
      modelId: selectedModel("completion"), previous: last, trigger:manual ? "manual" : "auto",
    };
    if (!context.before.trim() && !context.after.trim() && !table && !tables) {
      context.contextSample = distantMaterial(base, from);
      if (!context.contextSample) {
        reset();
        if (manual) toast("输入内容后可获取补全建议");
        return;
      }
    }
    context.hasContent = true;
    const current = () => !token.signal.aborted && eligible() && file === getFile() && file.id === fileId && file.html === fileBody &&
      view.state.doc === base && selection.eq(view.state.selection);
    const hideIndicator = showCompletionIndicator(view, from, token.signal);
    try {
      status("正在补全…");
      if (online && !code) context.images = await completionImages(view, from, tableSpans, token.signal);
      if (!current()) return;
      const {list, changes, advice, source, reason} = await requestCompletion(context, file, targets, token.signal);
      if (!current()) {
        if (controller === token) clear();
        return;
      }
      if (advice) {
        showCompletionIndicator(view, from, token.signal, advice);
        status(source === "local" ? "本地建议" : "补全建议", reason || advice);
        return;
      }
      const matches = changes ? targetEdits(targets, changes, context.before).map(edit => {
        const {start} = targets.find(t => t.key === edit.target);
        return { start: start + edit.from, end: start + edit.to, content: edit.content };
      }) : cursorEdits(suffix.text, list).map(edit => ({
        start: suffix.positions[edit.from], end: suffix.positions[edit.to], content: edit.content,
        from: edit.from, to: edit.to,
      }));
      if (!matches.length) {
        status(reason ? "补全定位失败" : "暂无补全建议", reason);
        return;
      }
      const decorations = [];
      const edits = matches.sort((a,b) => a.start - b.start).map(({ start, end, from, to, content: value }) => {
        if (start < end) {
          decorations.push(Decoration.inline(start, end, { "data-inline-delta": "remove" }));
          // A paragraph boundary has no text node to strike through.
          for (let i = from; i < to; i++) {
            if (suffix.positions[i + 1] - suffix.positions[i] > 1) decorations.push(Decoration.widget(suffix.positions[i], () => {
              const boundary = document.createElement("span");
              boundary.dataset.inlineDelta = "remove";
              boundary.textContent = "↵";
              return boundary;
            }, { side: 1 }));
          }
        }
        let content = value;
        if (content) {
          const added = document.createElement("span");
          added.dataset.inlineDelta = "add";
          added.className = "completionAddition";
          if (code) added.textContent = content;
          else content = markdown(content, base.resolve(start), added);
          decorations.push(Decoration.widget(end, added, { side: 1, ignoreSelection: true }));
        }
        return { range: { fileId, base, from: start, to: end }, content };
      });
      candidate = { list: changes ?? list, edits, current };
      view.dispatch(view.state.tr.setMeta(key, DecorationSet.create(base, decorations)));
      status((source === "local" ? "本地 · " : "") + (edits.length > 1 ? "Tab 采纳 " + edits.length + " 处" : "Tab 采纳"), reason);
    } catch (e) {
      if (current()) {
        status("补全失败", e.message);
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
    const tr = closeHistory(view.state.tr);
    editOnlineFileBody(getFile().id, tr.doc, result.edits, (from, to, content) => {
      if (typeof content === "string") tr.insertText(content, from, to);
      else tr.replaceRange(from, to, content);
    });
    const end = tr.mapping.map(result.edits.at(-1).range.to);
    tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1));
    reset();
    accepting = true;
    try { view.dispatch(tr.setMeta(key, DecorationSet.empty).scrollIntoView()); }
    finally { accepting = false; }
  }
  function keydown(_, event) {
    // A delayed single Tab is replayed through the remaining editor keymaps.
    if (event.defaultPrevented) return false;
    if (event.key === "Escape") { clear(); return false; }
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
      init: () => DecorationSet.empty,
      apply(tr, current, old) {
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
        if (!accepting && (changed || reschedule)) schedule();
      }, destroy() { reset(); view = undefined; } };
    },
  });
  return { plugin, clear };
}
