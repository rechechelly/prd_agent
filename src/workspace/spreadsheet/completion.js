import { ui, english } from "../../i18n.js";
import { workbookCompletionContext, workbookCompletionEdits } from "../../../shared/table-completion-context.mjs";
import { applyWorkbookOperations, cellText, workbookValues } from "../../../shared/workbook.mjs";
import { formatValue } from "./cell-format";

function completionWorkbook(base, edits) {
  const set = cells => applyWorkbookOperations(base.book,[{op:"set_cells",sheet:base.sheet.id,cells}]);
  const proposed = set(edits), value = workbookValues(proposed);
  const accepted = edits.flatMap(edit => {
    const original = base.sheet.cells[edit.address];
    if (!edit.formula || typeof original?.value !== "number" || original.value !== value(base.sheet.id,edit.address)) return [edit];
    return edit.style ? [{address:edit.address,style:edit.style}] : [];
  });
  const next = !accepted.length ? base.book :
    accepted.length === edits.length && accepted.every((edit,i) => edit === edits[i]) ? proposed : set(accepted);
  return {next, value:next === proposed ? value : workbookValues(next)};
}

export function sheetCompletion({ request, autoEnabled, status, snapshot, redraw, apply, move }) {
  let debounce,
    tab,
    pending,
    candidate,
    message = "";

  function tell(text, detail) {
    if (message !== text || detail) status?.(text, detail);
    message = text;
  }
  function clear() {
    clearTimeout(debounce);
    clearTimeout(tab);
    debounce = tab = undefined;
    pending?.abort();
    pending = undefined;
    if (candidate) {
      candidate = undefined;
      redraw();
    }
    tell("");
  }
  function current(base) {
    const now = snapshot();
    return (
      now &&
      now.book === base.book &&
      now.sheet === base.sheet &&
      now.cursor === base.cursor &&
      now.range === base.range
    );
  }
  async function generate(manual) {
    clear();
    const base = snapshot();
    if (!base || (!manual && !autoEnabled?.())) return;
    const token = (pending = new AbortController());
    try {
      const workbookContext = workbookCompletionContext(base.book, base.sheet.id, base.cursor, base.range.split(","), base.value);
      if (!Object.keys(workbookContext.cells).length) {
        if (manual) tell(ui("暂无可采纳的补全"));
        return;
      }
      tell(ui("正在补全…"));
      const reply = await request({ trigger: manual ? "manual" : "auto", workbookContext }, token.signal);
      if (token.signal.aborted || !current(base)) return;
      const edits = reply?.sheet === base.sheet.id ?
        await workbookCompletionEdits(workbookContext, base.sheet.cells, reply, token.signal) : undefined;
      if (token.signal.aborted || !current(base)) return;
      if (!edits?.length) {
        tell(manual ? ui("暂无可采纳的补全") : "");
        return;
      }
      const {next,value} = completionWorkbook(base,edits);
      const after = next.sheets.find((s) => s.id === base.sheet.id);
      const changed = new Set();
      for (const { address } of edits) {
        if (JSON.stringify(after.cells[address]) !== JSON.stringify(base.sheet.cells[address])) changed.add(address);
      }
      if (!changed.size) {
        tell(manual ? ui("暂无可采纳的补全") : "");
        return;
      }
      // The virtual grid requests displays for visible cells, even when a fill spans many rows.
      candidate = { base, next, cells:{
        has:address => changed.has(address),
        get(address) {
          if (!changed.has(address)) return;
          const cell = after.cells[address];
          return {raw:cellText(cell), style:cell?.style, display:formatValue(value(after.id,address),cell?.style,!!next.date1904)};
        },
      }};
      redraw();
      tell((english ? `${changed.size} edits · Tab ✓ · Esc ×` : `${changed.size} 处补全 · Tab 采纳 · Esc 取消`));
    } catch (e) {
      if (!token.signal.aborted && current(base)) tell(ui("补全失败"), e.message);
    } finally {
      if (pending === token) pending = undefined;
    }
  }
  function schedule() {
    clear();
    if (autoEnabled?.() && snapshot()) debounce = setTimeout(() => generate(false), 800);
  }
  function singleTab() {
    if (tab === undefined) return;
    clearTimeout(tab);
    tab = undefined;
    move();
  }
  function keydown(event) {
    if (event.key === "Escape" && (pending || candidate || debounce || tab || message)) {
      clear();
      return true;
    }
    if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      singleTab();
      return false;
    }
    if (event.repeat) return true;
    if (candidate && current(candidate.base)) {
      const { next } = candidate;
      clear();
      apply(next);
    } else if (tab !== undefined) generate(true);
    else {
      clear();
      tab = setTimeout(singleTab, 280);
    }
    return true;
  }
  return {
    clear,
    schedule,
    keydown,
    get cells() {
      return candidate?.cells;
    },
  };
}
