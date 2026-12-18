import { ui } from "../i18n.js";
import { Editor } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import { Slice } from "@tiptap/pm/model";
import { EditorState, Selection, TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { Marked, Tokenizer } from "marked";
import { $ } from "../shared";
import { QUESTION_PAGE_SIZE } from "./markdown";
import { splitPastedText } from "../../shared/pasted-text.mjs";

function literal(token) {
  return token && { type: "text", raw: token.raw, text: token.raw.replaceAll("&", "&amp;") };
}

// A follow-up typed after Shift+Enter can put the request in another paragraph.
// Serializing the whole paste as Markdown would escape the original source.
function longPlainText(fragment) {
  if (fragment.size <= QUESTION_PAGE_SIZE || !fragment.content.every(p =>
    p.type.name === "paragraph" && p.children.every(n => n.isText && !n.marks.length))) return;
  return fragment.textBetween(0, fragment.size, "\n\n");
}

// Agent prompts often contain HTML source. Keep raw tags and image references as
// text; the document editor has its own Markdown parser and image behavior.
class ComposerTokenizer extends Tokenizer {
  html(source) {
    const token = super.html(source);
    if (!token) return;
    const text = token.raw.replace(/\n+$/, "");
    return { type: "paragraph", raw: token.raw, text, tokens: [literal({raw: text})] };
  }
  tag(source) { return literal(super.tag(source)); }
  link(source) {
    const token = super.link(source);
    return token?.type === "image" ? literal(token) : token;
  }
  reflink(source, links) {
    const token = super.reflink(source, links);
    return token?.type === "image" ? literal(token) : token;
  }
}

export function installComposer(ask, { attachPaste, getRefs }) {
  const form = $("askForm"), input = $("question"), grip = $("composerGrip");
  const storageKey = "xuye.composerHeight";
  let height = Number(localStorage.getItem(storageKey)) || 70;
  function resize(value) {
    const maximum = Math.max(62, Math.min(540, Math.floor(innerHeight * 0.52)));
    height = Math.max(62, Math.min(maximum, value));
    form.style.setProperty("--question-height", height + "px");
    grip.setAttribute("aria-valuenow", height);
    grip.setAttribute("aria-valuemax", maximum);
  }
  resize(height);
  grip.onpointerdown = event => {
    if (event.button !== 0) return;
    const initial = height, top = event.clientY;
    grip.setPointerCapture(event.pointerId);
    grip.onpointermove = move => resize(initial + top - move.clientY);
    grip.onlostpointercapture = () => {
      grip.onpointermove = null;
      localStorage.setItem(storageKey, height);
    };
  };
  grip.onkeydown = event => {
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    resize(height + (event.key === "ArrowUp" ? 16 : -16));
    localStorage.setItem(storageKey, height);
  };
  window.addEventListener("resize", () => resize(height));
  let placeholder = input.dataset.placeholder || ui("提问或描述想修改的内容…");
  const drafts = new WeakMap();
  let compositionEnded = -Infinity;
  // Pass an unmodified Enter to the editor's own list, heading and code keymaps.
  const split = new KeyboardEvent("keydown", { key: "Enter", code: "Enter" });
  const parser = new Marked().setOptions({ tokenizer: new ComposerTokenizer() });
  const editor = new Editor({
    element: input,
    enablePasteRules: false,
    onTransaction({ transaction }) {
      if (!transaction.docChanged) return;
      // Several pastes can share a caret. Restoring one should leave later
      // attachments after it, regardless of the order in which they are restored.
      const restored = transaction.getMeta("restoredPaste");
      let side = -1;
      for (const { paste } of getRefs()) {
        if (!paste) continue;
        if (paste === restored) side = 1;
        else paste.at = transaction.mapping.map(paste.at, side);
      }
    },
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: false, linkOnPaste: false }, paragraph: false, trailingNode: false }),
      // Keep pasted newlines in the text node when the next keystroke reparses
      // the DOM. Otherwise each line becomes a hard break and HTML is escaped.
      Paragraph.extend({ whitespace: "pre" }),
      TaskList, TaskItem.configure({ nested: true }), TableKit, Markdown.configure({ marked: parser }),
    ],
    editorProps: {
      attributes: state => ({
        role: "textbox",
        "aria-label": ui("向写作助手提问"),
        "aria-multiline": "true",
        "aria-placeholder": placeholder,
        "data-placeholder": placeholder,
        "data-empty": String(state.doc.childCount === 1 && state.doc.firstChild.type.name === "paragraph" && !state.doc.firstChild.content.size),
      }),
      handleDOMEvents: {
        compositionend() { compositionEnded = performance.now(); return false; },
        keydown(view, e) {
          if (e.key !== "Enter") return false;
          if (e.isComposing || view.composing || e.keyCode === 229) return true;
          // Some IMEs emit compositionend just before the Enter that confirms a candidate.
          if (!e.shiftKey && performance.now() - compositionEnded < 40) {
            compositionEnded = -Infinity;
            e.preventDefault();
            return true;
          }
          return false;
        },
        paste(view, event) {
          const data = event.clipboardData;
          if (!data) return false;
          event.preventDefault();
          // The surrounding composer receives the same event for clipboard file attachments.
          const text = data.getData("text/markdown") || data.getData("text/plain");
          if (!text) return true;
          const { state } = view;
          const tr = state.tr;
          const paste = attachPaste && splitPastedText(text);
          let pastePosition;
          if (paste) {
            const before = paste.before.replace(/\r\n?/g, "\n");
            pastePosition = state.selection.from + before.length;
            const instruction = before + paste.after.replace(/\r\n?/g, "\n");
            if (instruction) tr.insertText(instruction);
            else if (!state.selection.empty) tr.deleteSelection();
          } else if (text.length > QUESTION_PAGE_SIZE || state.selection.$from.parent.type.spec.code) {
            tr.insertText(text.replace(/\r\n?/g, "\n"));
          } else {
            const parsed = state.schema.nodeFromJSON(editor.markdown.parse(text));
            const inline = parsed.childCount === 1 && parsed.firstChild.type.name === "paragraph";
            tr.replaceSelection(new Slice(inline ? parsed.firstChild.content : parsed.content, 0, 0));
          }
          view.dispatch(tr.setMeta("paste", true).setMeta("uiEvent", "paste").scrollIntoView());
          if (paste) attachPaste(paste, pastePosition);
          return true;
        },
      },
      clipboardTextSerializer(slice) {
        return longPlainText(slice.content) ?? editor.markdown.serialize({ type: "doc", content: slice.content.toJSON() || [] });
      },
      handleKeyDown(view, e) {
        if (e.key !== "Enter" || e === split) return false;
        if (e.shiftKey) return !!view.someProp("handleKeyDown", handler => handler(view, split));
        form.requestSubmit();
        return true;
      },
    },
  });
  function getText() {
    if (editor.isEmpty) return "";
    const { doc } = editor.state, first = doc.firstChild;
    if (doc.childCount === 1 && first.type.name === "paragraph" &&
        first.childCount === 1 && first.firstChild.isText && !first.firstChild.marks.length)
      return first.textContent;
    return longPlainText(doc.content) ?? editor.getMarkdown();
  }
  function stateFor(doc) {
    const { schema, plugins } = editor.state;
    return EditorState.create({ schema, doc, selection: Selection.atEnd(doc), plugins });
  }
  function draftDocument(text) {
    const { schema } = editor.state;
    if (!text) return schema.topNodeType.createAndFill();
    if (text.length > QUESTION_PAGE_SIZE)
      return schema.node("doc", null, schema.node("paragraph", null, schema.text(text)));
    return schema.nodeFromJSON(editor.markdown.parse(text));
  }
  function setText(text) {
    editor.view.updateState(stateFor(draftDocument(text)));
  }
  function getDraft() {
    const view = editor.view, state = view.state;
    const selection = view.dom.ownerDocument.getSelection();
    // The browser can move the caret just before its selectionchange reaches ProseMirror.
    if (state.selection instanceof TextSelection && selection?.anchorNode && selection.focusNode &&
        view.dom.contains(selection.anchorNode) && view.dom.contains(selection.focusNode)) {
      const anchor = view.posAtDOM(selection.anchorNode, selection.anchorOffset);
      const head = view.posAtDOM(selection.focusNode, selection.focusOffset);
      if (anchor !== state.selection.anchor || head !== state.selection.head)
        return state.apply(state.tr.setSelection(TextSelection.between(state.doc.resolve(anchor), state.doc.resolve(head))));
    }
    return state;
  }
  form.onsubmit = event => {
    event.preventDefault();
    const text = getText();
    if (text.trim() || getRefs().length) ask(text);
  };
  return {
    getText,
    setText,
    restorePaste(paste, source) {
      const { at, opening = "", closing = "" } = paste;
      const { state, view } = editor;
      const from = Math.min(at, state.doc.content.size);
      const text = (opening + source + closing).replace(/\r\n?/g, "\n");
      view.dispatch(state.tr.insertText(text, from, from).setMeta("restoredPaste", paste).scrollIntoView());
      view.focus();
    },
    getDraft,
    setDraft(state) { if (state) editor.view.updateState(state); else setText(""); },
    forget(session) {
      drafts.delete(session);
      try { sessionStorage.removeItem("xuye.chatDraft." + session.id); } catch { /* Private browsing. */ }
    },
    remember(session, draft, refs) {
      drafts.set(session, { draft, refs });
      try {
        const key = "xuye.chatDraft." + session.id;
        if (refs.length || !draft.doc.eq(draft.schema.topNodeType.createAndFill()))
          sessionStorage.setItem(key, JSON.stringify({ doc: draft.doc.toJSON(), refs }));
        else sessionStorage.removeItem(key);
      } catch { /* The in-memory draft remains available when tab storage is full. */ }
    },
    remembered(session) {
      if (!session) return;
      if (drafts.has(session)) return drafts.get(session);
      try {
        const saved = JSON.parse(sessionStorage.getItem("xuye.chatDraft." + session.id));
        if (saved && Array.isArray(saved.refs))
          return { draft: stateFor(editor.schema.nodeFromJSON(saved.doc)), refs: saved.refs };
      } catch { /* Ignore unreadable browser data. */ }
    },
    appendDraft(draft, text) {
      const addition = draftDocument(text);
      if (!draft || draft.doc.eq(editor.schema.topNodeType.createAndFill())) return stateFor(addition);
      const tr = draft.tr.insert(draft.doc.content.size, addition.content);
      return draft.apply(tr.setSelection(Selection.atEnd(tr.doc)));
    },
    focus() { editor.commands.focus(); },
    setPlaceholder(value) {
      placeholder = value;
      editor.view.updateState(editor.state);
    },
  };
}
