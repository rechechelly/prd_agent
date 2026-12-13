import { ui } from "../i18n.js";
import { floatingToolbar, placeToolbar, textMarks } from "./floating-toolbar";
import { AllSelection, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { installColorPicker } from "./color-picker";
import { applySelectionMarks, selectionMarkValues, toggleSelectionMark } from "./selection-marks";

function selectionRect(root) {
  const selection = window.getSelection();
  if (selection?.rangeCount && !selection.isCollapsed && root.contains(selection.anchorNode) && root.contains(selection.focusNode))
    return selection.getRangeAt(0).getBoundingClientRect();
}

export function watchToolbar(refresh) {
  let frame;
  function schedule() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(refresh);
  }
  document.addEventListener("pointerup", schedule);
  document.addEventListener("selectionchange", schedule);
  document.addEventListener("focusin", schedule);
  document.addEventListener("scroll", schedule, true);
  window.addEventListener("resize", schedule);
  return schedule;
}

export function installSourceToolbar(view, bounds, quote) {
  const bar = floatingToolbar(ui("所选源码"));
  const ask = document.createElement("button");
  ask.type = "button";
  ask.textContent = ui("问 Agent");
  ask.onmousedown = event => event.preventDefault();
  ask.onclick = quote;
  bar.append(ask);
  return watchToolbar(() => {
    bar.hidden = true;
    if (!view.state.selection.empty && (view.hasFocus() || bar.contains(document.activeElement)))
      placeToolbar(bar, selectionRect(view.dom), bounds.getBoundingClientRect());
  });
}

export function installMarkControls(bar, editor, button, getRanges) {
  const marks = [...textMarks, ["code", ui("行内代码"), "</>"]];
  const controls = marks.map(([name, label, symbol]) => {
    const control = button(label, symbol, () => toggleSelectionMark(editor, getRanges(), name));
    control.dataset.mark = name;
    bar.append(control);
    return control;
  });
  const names = [...marks.map(([name]) => name), "textColor", "backgroundColor"];
  const refreshColors = installColorPicker(bar, colors => applySelectionMarks(editor, getRanges(), colors));
  let lastState, values;
  return () => {
    if (bar.hidden) { refreshColors(); return; }
    if (lastState !== editor.state) {
      lastState = editor.state;
      values = selectionMarkValues(editor.state, getRanges(), names);
      controls.forEach(control => {
        const states = values[control.dataset.mark];
        control.disabled = states.size === 0;
        control.setAttribute("aria-pressed", states.size > 1 ? "mixed" : states.has(true));
      });
    }
    refreshColors(values);
  };
}

export function installTextToolbar(editor, button, blocks, quoteSelection) {
  const root = editor.view.dom;
  const bar = floatingToolbar(ui("选中文字样式"));
  const refreshMarks = installMarkControls(bar, editor, button, () => {
    if (blocks.range) return [blocks.range];
    const selection = editor.state.selection;
    return (selection instanceof TextSelection || selection instanceof AllSelection) && !selection.empty ? [selection] : [];
  });
  const remove = button(ui("删除所选内容"), ui("删除"), () => blocks.apply(null));
  bar.append(remove, button(ui("针对选区提问"), ui("问 Agent"), () => quoteSelection(blocks.range || editor.state.selection)));
  function refresh() {
    const { selection } = editor.state;
    const bounds = root.closest("#paperScroll").getBoundingClientRect();
    if (
      !root.getClientRects().length ||
      blocks.dragging ||
      (!editor.view.hasFocus() && !bar.contains(document.activeElement))
    ) {
      bar.hidden = true;
      refreshMarks();
      return;
    }
    const range = blocks.range;
    remove.hidden = !range;
    let rect;
    if (range) {
      const targets = [...root.querySelectorAll(":scope > .marqueeSelected")];
      rect = targets
        .map((el) => el.getBoundingClientRect())
        .find((r) => r.bottom > bounds.top && r.top < bounds.bottom);
    } else if (selection instanceof AllSelection) {
      rect = root.getBoundingClientRect();
    } else if (selection instanceof NodeSelection && selection.node.type.name === "image") {
      rect = editor.view.nodeDOM(selection.from)?.getBoundingClientRect();
    } else if (selection instanceof TextSelection && !selection.empty) {
      rect = selectionRect(root);
    }
    placeToolbar(bar, rect, bounds, selection instanceof AllSelection || range);
    refreshMarks();
  }
  editor.on("transaction", watchToolbar(refresh));
}
