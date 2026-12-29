import { ui, english } from "../../i18n.js";
import { cellIndices } from "../../../shared/table-cells.mjs";
import { workbookCompletionContext, workbookCompletionEdits } from "../../../shared/table-completion-context.mjs";
import { coveredCellAnchor } from "../../../shared/workbook-ranges.mjs";
import { applyWorkbookOperations, cellText } from "../../../shared/workbook.mjs";
import { workbookCellDetails } from "../../../shared/workbook-formulas.mjs";
import { formatValue } from "./cell-format";

// Keep the previous suggestion compact even when a fill expands to thousands of cells.
function previousSuggestion(reply) {
  const sample = {};
  let remaining = 3000;
  for (const key of ["fills", "cellEdits"]) {
    for (const item of reply[key] ?? []) {
      remaining -= JSON.stringify(item).length + 1;
      if (remaining < 0) return { ...sample, truncated: true };
      (sample[key] ??= []).push(item);
    }
  }
  return sample;
}

function visibleEdits(edits, { sheet, geo }) {
  if (!geo.visible && !geo.hiddenRows.size && !geo.hiddenCols.size && !sheet.merges?.length) return edits;
  return edits.filter(({ address }) => {
    const { row, column } = cellIndices(address);
    return !geo.hiddenRows.has(row) && !geo.hiddenCols.has(column) && geo.rank(row) != null &&
      !coveredCellAnchor(sheet, address);
  });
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
    const previous = manual && candidate && current(candidate.base) ? candidate.previous : undefined;
    clear();
    const base = snapshot();
    if (!base || (!manual && !autoEnabled?.())) return;
    const token = (pending = new AbortController());
    try {
      const workbookContext = workbookCompletionContext(base.book, base.sheet.id, base.cursor, base.range.split(","), base.value);
      if (!manual && !Object.keys(workbookContext.cells).length) return;
      tell(ui("正在补全…"));
      const reply = await request({ trigger: manual ? "manual" : "auto", workbookContext, previous }, token.signal);
      if (token.signal.aborted || !current(base)) return;
      const suggestion = previousSuggestion(reply);
      if (previous && !previous.truncated && JSON.stringify(previous) === JSON.stringify(suggestion)) {
        tell(ui("暂无可采纳的补全"));
        return;
      }
      const expanded = reply?.sheet === base.sheet.id ?
        await workbookCompletionEdits(workbookContext, base.sheet.cells, reply, token.signal) : [];
      if (token.signal.aborted || !current(base)) return;
      // Filter after expansion so relative formulas keep their original row and column offsets.
      const edits = visibleEdits(expanded, base);
      if (!edits.length) {
        tell(manual ? ui("暂无可采纳的补全") : "");
        return;
      }
      const next = applyWorkbookOperations(base.book, [{ op:"set_cells", sheet:base.sheet.id, cells:edits }]);
      const after = next.sheets.find((s) => s.id === base.sheet.id);
      const changed = new Set();
      for (const { address } of edits) {
        if (JSON.stringify(after.cells[address]) !== JSON.stringify(base.sheet.cells[address])) changed.add(address);
      }
      if (!changed.size) {
        tell(manual ? ui("暂无可采纳的补全") : "");
        return;
      }
      const describe = workbookCellDetails(next);
      let warning = "";
      for (const address of changed) {
        const formula = after.cells[address]?.formula;
        if (!formula || formula === base.sheet.cells[address]?.formula) continue;
        const {error} = describe(after.id,address);
        if (error) {
          warning = `⚠ ${after.name}!${address} ${error} · `;
          break;
        }
      }
      // The virtual grid requests displays for visible cells, even when a fill spans many rows.
      candidate = { base, next, previous:suggestion, cells:{
        has:address => changed.has(address),
        get(address) {
          if (!changed.has(address)) return;
          const cell = after.cells[address], {error,value} = describe(after.id,address);
          const result = error ?? value ?? "";
          return {raw:cellText(cell), style:cell?.style, value:result, display:formatValue(result,cell?.style,!!next.date1904)};
        },
      }};
      redraw();
      tell(warning + (english ? `${changed.size} edits · Tab ✓ · Esc ×` : `${changed.size} 处补全 · Tab 采纳 · Esc 取消`));
    } catch (e) {
      if (!token.signal.aborted && current(base)) tell(ui("补全失败"), e.message);
    } finally {
      if (pending === token) pending = undefined;
    }
  }
  function schedule() {
    clear();
    if (autoEnabled?.() && snapshot()) debounce = setTimeout(() => generate(false), 600);
  }
  function singleTab() {
    if (tab === undefined) return;
    clearTimeout(tab);
    tab = undefined;
    if (!candidate) return move();
    if (!current(candidate.base)) return clear();
    const { next } = candidate;
    clear();
    apply(next);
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
    if (tab !== undefined) generate(true);
    else {
      // A second Tab refreshes the preview without committing the first proposal.
      if (!candidate) clear();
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
