import { english, locale, ui } from "../../i18n.js";
import { functionDescription } from "xlcalc/function-text";
import { FUNCTION_NAMES, callAt, functionSignature, nameAt, refAt, scanReferences } from "xlcalc";
import { formulaDescriptions } from "./formula-reference/descriptions.zh-CN.mjs";
import { formulaExample } from "./formula-reference/examples.mjs";
import { formulaParameterName } from "./formula-reference/parameters.zh-CN.mjs";
import { rangeLabel } from "./ranges";
import { selectionBounds } from "./geometry";

const common = ["SUM", "AVERAGE", "COUNT", "IF", "TEXT", "VALUE", "SUMIF", "VLOOKUP"];
const palette = ["#346bdf", "#d27a21", "#168466", "#a149b0"];

export function formulaAssist(root, bar, onReferences, positionMenu) {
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
      list.setAttribute("aria-label", ui("可用公式"));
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
        const label = english ? arg.name : formulaParameterName(name, arg.name);
        part.textContent = arg.optional ? "[" + label + "]" : label;
        line.append(part);
      });
      line.append(signature.repeat ? ", …)" : ")");
      const example = document.createElement("div");
      example.className = "ss-formula-example";
      const code = document.createElement("code");
      code.textContent = formulaExample(name, locale);
      example.append(ui("示例"), code);
      tip.append(line, english ? functionDescription(name) : formulaDescriptions[name], example);
      panel.append(tip);
    }
    panel.hidden = !panel.childNodes.length;
    position();
  }
  function position() {
    if (editor && !panel.hidden) positionMenu(panel, editor);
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
    position,
    get activeInput() {
      return editor?.value.startsWith("=") ? editor : null;
    },
    moveToBar(finishInline) {
      if (!editor || editor === bar) return;
      const {value, selectionStart, selectionEnd} = editor;
      const pairedParenthesis = pair;
      finishInline();
      bar.value = value;
      bar.focus({preventScroll: true});
      bar.setSelectionRange(selectionStart, selectionEnd);
      pair = pairedParenthesis;
      refresh();
    },
    begin(point, sheetName) {
      if (!editor?.value.startsWith("=")) return false;
      const text = editor.value,
        from = editor.selectionStart,
        to = editor.selectionEnd;
      const ref = scanReferences(text).find(
        (r) => r.kind === "cells" && r.at <= from && r.end >= to && (from > r.at || to > from),
      );
      if (!ref && refAt(text, from).action !== "insert") return false;
      const qualifier = sheetName ? "'" + sheetName.replaceAll("'", "''") + "'!" : "";
      picking = { start: point, qualifier, before: text.slice(0, ref?.at ?? from), after: text.slice(ref?.end ?? to) };
      this.move(point);
      return true;
    },
    move(point) {
      if (!picking || !editor) return;
      const range = picking.qualifier + rangeLabel(selectionBounds(picking.start, point));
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
