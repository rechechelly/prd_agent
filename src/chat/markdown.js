import { DOMSerializer } from "@tiptap/pm/model";
import DOMPurify from "dompurify";
import { ui } from "../i18n.js";
import { toast } from "../shared";

export const QUESTION_PAGE_SIZE = 8192;

// Slice before parsing or laying out a large paste. Move the shared boundary
// between pages back one code unit if it falls inside a surrogate pair.
export function renderQuestion(editor, body, text) {
  if (text.length <= QUESTION_PAGE_SIZE) return renderChatMarkdown(editor, body, text);
  renderTextPages(body, text);
}

export function renderTextPages(body, text, expanded = false) {
  const boundary = i => /[\uDC00-\uDFFF]/.test(text[i]) ? i - 1 : i;
  const preview = text.slice(0, boundary(180)).replace(/\s+/g, " ") + "\n…\n" +
    text.slice(boundary(text.length - 120)).replace(/\s+/g, " ");
  const content = document.createElement("div"), controls = document.createElement("div");
  content.className = "questionExcerpt";
  controls.className = "questionControls";
  function button(label, action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = action;
    controls.append(b);
    return b;
  }
  let page = 0;
  const total = Math.max(1, Math.ceil(text.length / QUESTION_PAGE_SIZE));
  const toggle = button(ui("展开提问"), () => show(page ? 0 : 1));
  toggle.hidden = expanded;
  const prev = button(ui("上一页"), () => show(page - 1));
  const counter = document.createElement("span");
  controls.append(counter);
  const next = button(ui("下一页"), () => show(page + 1));
  button(ui("复制全文"), async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast(ui("已复制全文"));
    } catch {
      toast(ui("复制失败，请检查剪贴板权限"));
    }
  });
  function show(number) {
    page = number;
    content.textContent = page ? text.slice(boundary((page - 1) * QUESTION_PAGE_SIZE), boundary(page * QUESTION_PAGE_SIZE)) : preview;
    content.scrollTop = 0;
    toggle.textContent = page ? ui("收起提问") : ui("展开提问");
    toggle.setAttribute("aria-expanded", String(!!page));
    prev.hidden = next.hidden = counter.hidden = !page || total === 1;
    prev.disabled = page === 1;
    next.disabled = page === total;
    counter.textContent = page ? page + " / " + total : "";
  }
  show(expanded ? 1 : 0);
  body.append(content, controls);
}

function markdownHTML(editor, text) {
  const node = editor.schema.nodeFromJSON(editor.markdown.parse(text));
  const container = document.createElement("div");
  container.append(
    DOMSerializer.fromSchema(editor.schema).serializeFragment(node.content),
  );
  return container.innerHTML;
}
export function renderChatMarkdown(editor, reply, value) {
  try {
    reply.innerHTML = DOMPurify.sanitize(markdownHTML(editor, value), {
      ALLOWED_TAGS: [
        "p",
        "br",
        "strong",
        "em",
        "s",
        "blockquote",
        "ul",
        "ol",
        "li",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "pre",
        "code",
        "table",
        "thead",
        "tbody",
        "tr",
        "th",
        "td",
        "hr",
        "a",
      ],
      ALLOWED_ATTR: ["href", "start"],
    });
    for (const a of reply.querySelectorAll("a")) {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
  } catch {
    reply.textContent = value;
  }
}
