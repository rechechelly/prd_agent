import { FUNCTION_NAMES, callAt, functionSignature, nameAt, refAt, scanReferences } from "xlcalc";
import { functionDescription } from "xlcalc/function-text";
import { rangeLabel } from "./ranges";
import { selectionBounds } from "./geometry";

const common = ["SUM", "AVERAGE", "COUNT", "IF", "TEXT", "VALUE", "SUMIF", "VLOOKUP"];
const help = {
  TEXT: '按指定格式把数值转换为文本，例如 TEXT(A1, "yyyy-mm")。',
  VALUE: "将表示数字的文本转换为数值。",
  SUM: "将数字、单元格或区域相加。",
  AVERAGE: "计算数值的算术平均值。",
  COUNT: "统计数值的个数。",
  IF: "根据条件返回对应的值。",
  SUMIF: "对满足条件的单元格求和。",
  VLOOKUP: "在区域首列查找，并返回指定列的值。",
};
const palette = ["#346bdf", "#d27a21", "#168466", "#a149b0"];

export function formulaAssist(root, bar, onReferences) {
  const panel = document.createElement("div");
  panel.className = "ss-functions";
  panel.hidden = true;
  root.append(panel);
  let editor,
    token,
    matches = [],
    active = 0,
    prefix,
    pair,
    picking;
  const description = (name) => help[name] || functionDescription(name);
  const relevant = (el) => el === bar || el?.classList?.contains("ss-editor");
  function refresh() {
    if (!editor || !editor.value.startsWith("=")) {
      panel.hidden = true;
      onReferences([]);
      return;
    }
    const text = editor.value,
      caret = editor.selectionStart;
    const refs = scanReferences(text).filter((r) => r.kind === "cells");
    onReferences(refs.map((r, i) => ({ ...r, color: palette[i % palette.length] })));
    token = nameAt(text, caret);
    const typed = token?.typed.toUpperCase();
    matches = typed ? FUNCTION_NAMES.filter((n) => n.startsWith(typed)) : text === "=" ? common : [];
    if (typed !== prefix) active = 0;
    prefix = typed;
    active = Math.min(active, Math.max(0, matches.length - 1));
    panel.replaceChildren();
    if (matches.length) {
      const list = document.createElement("div");
      list.className = "ss-function-list";
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", "可用公式");
      const first = Math.max(0, active - 7);
      for (let i = first; i < Math.min(matches.length, first + 12); i++) {
        const option = document.createElement("button");
        option.type = "button";
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", String(i === active));
        option.textContent = matches[i];
        option.onclick = () => choose(matches[i]);
        list.append(option);
      }
      panel.append(list);
    }
    const call = callAt(text, caret);
    const name = matches[active] || call?.fn;
    const signature = name && functionSignature(name);
    if (signature) {
      const tip = document.createElement("div"),
        line = document.createElement("div");
      line.className = "ss-signature";
      line.append(name + "(");
      const args = signature.args;
      const index = call?.fn === name ? call.index : -1;
      const current =
        index >= args.length && signature.repeat
          ? args.length - signature.repeat + ((index - args.length) % signature.repeat)
          : index;
      args.forEach((arg, i) => {
        if (i) line.append(", ");
        const part = document.createElement(i === current ? "strong" : "span");
        part.textContent = arg.optional ? "[" + arg.name + "]" : arg.name;
        line.append(part);
      });
      line.append(signature.repeat ? ", …)" : ")");
      tip.append(line, description(name) || "");
      panel.append(tip);
    }
    panel.hidden = !panel.childNodes.length;
    if (panel.hidden) return;
    const base = root.getBoundingClientRect(),
      box = editor.getBoundingClientRect();
    const left = Math.max(4, Math.min(box.left - base.left, root.clientWidth - panel.offsetWidth - 4));
    const above = box.top - base.top - panel.offsetHeight - 4;
    panel.style.left = left + "px";
    panel.style.top =
      Math.max(
        0,
        above >= 0 ? above : Math.min(root.clientHeight - panel.offsetHeight, box.bottom - base.top + 3),
      ) + "px";
  }
  function replace(from, to, replacement, caret) {
    editor.setRangeText(replacement, from, to, "end");
    editor.setSelectionRange(caret, caret);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function choose(name) {
    const from = token?.from ?? editor.selectionStart,
      to = token?.to ?? from;
    const opened = editor.value[to] === "(";
    const caret = from + name.length + 1;
    replace(from, to + Number(opened), name + (opened ? "(" : "()"), caret);
    pair = !opened;
  }
  panel.onpointerdown = (e) => e.preventDefault();
  function keydown(e) {
    if (e.target !== editor || !editor?.value.startsWith("=") || e.isComposing) return;
    if (e.key === ")" && pair && editor.value[editor.selectionStart] === ")") {
      editor.setSelectionRange(editor.selectionStart + 1, editor.selectionStart + 1);
      pair = false;
    } else if (!panel.hidden && matches.length && ["ArrowDown", "ArrowUp"].includes(e.key)) {
      active = Math.max(0, Math.min(matches.length - 1, active + (e.key === "ArrowDown" ? 1 : -1)));
    } else if (!panel.hidden && matches.length && (e.key === "Tab" || e.key === "Enter")) {
      choose(matches[active]);
    } else return;
    e.preventDefault();
    e.stopPropagation();
    refresh();
  }
  root.addEventListener("keydown", keydown, true);
  root.addEventListener("focusin", (e) => {
    if (relevant(e.target)) {
      editor = e.target;
      refresh();
    }
  });
  root.addEventListener("focusout", (e) => {
    if (e.target === editor) {
      editor = picking = null;
      pair = false;
      refresh();
    }
  });
  for (const type of ["input", "keyup", "click", "select"])
    root.addEventListener(type, (e) => {
      if (e.target === editor) {
        if (editor !== bar) bar.value = editor.value;
        refresh();
      }
    });
  return {
    begin(point) {
      if (!editor?.value.startsWith("=")) return false;
      const text = editor.value,
        from = editor.selectionStart,
        to = editor.selectionEnd;
      const ref = scanReferences(text).find(
        (r) => r.kind === "cells" && r.at <= from && r.end >= to && (from > r.at || to > from),
      );
      if (!ref && refAt(text, from).action !== "insert") return false;
      picking = { start: point, before: text.slice(0, ref?.at ?? from), after: text.slice(ref?.end ?? to) };
      this.move(point);
      return true;
    },
    move(point) {
      if (!picking || !editor) return;
      const range = rangeLabel(selectionBounds(picking.start, point));
      const caret = picking.before.length + range.length;
      editor.value = picking.before + range + picking.after;
      editor.setSelectionRange(caret, caret);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    },
    end() {
      picking = null;
    },
  };
}
