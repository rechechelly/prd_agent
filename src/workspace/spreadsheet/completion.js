import { workbookCompletionContext, workbookCompletionEdits } from "../../../shared/table-completion-context.mjs";
import { applyWorkbookOperations, cellText, workbookValues } from "../../../shared/workbook.mjs";
import { formatValue } from "./cell-format";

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
      const workbookContext = workbookCompletionContext(base.book, base.sheet.id, base.cursor);
      if (!Object.keys(workbookContext.cells).length) {
        if (manual) tell("暂无可采纳的补全");
        return;
      }
      tell("正在补全…");
      const reply = await request({ trigger: manual ? "manual" : "auto", workbookContext }, token.signal);
      if (token.signal.aborted || !current(base)) return;
      const edits = reply?.sheet === base.sheet.id ?
        await workbookCompletionEdits(workbookContext, base.sheet.cells, reply, token.signal) : undefined;
      if (token.signal.aborted || !current(base)) return;
      if (!edits?.length) {
        tell(manual ? "暂无可采纳的补全" : "");
        return;
      }
      const next = applyWorkbookOperations(base.book, [
        { op: "set_cells", sheet: base.sheet.id, cells: edits },
      ]);
      const after = next.sheets.find((s) => s.id === base.sheet.id),
        values = workbookValues(next);
      const cells = new Map();
      for (const { address } of edits) {
        const cell = after.cells[address],
          old = base.sheet.cells[address];
        const raw = cellText(cell);
        if (JSON.stringify(cell) !== JSON.stringify(old))
          cells.set(address, {
            raw,
            style: cell?.style,
            display: formatValue(values(after.id, address), cell?.style, !!next.date1904),
          });
      }
      if (!cells.size) {
        tell(manual ? "暂无可采纳的补全" : "");
        return;
      }
      candidate = { base, next, cells };
      redraw();
      tell(`${cells.size} 处补全 · Tab 采纳 · Esc 取消`);
    } catch (e) {
      if (!token.signal.aborted && current(base)) tell("补全失败", e.message);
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
