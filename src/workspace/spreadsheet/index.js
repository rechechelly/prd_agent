import { ui } from "../../i18n.js";
import { placeGridMenu } from "./grid-menu";
import {
  applyWorkbookOperations,
  cellText,
  createWorkbook,
  deleteFilteredRows,
  workbookValues,
} from "../../../shared/workbook.mjs";
import {
  address,
  limit,
  readAddress,
  ROWS,
  COLS,
  selectionBounds,
  sheetDimension,
  sheetGeometry,
  visibleIndex,
} from "./geometry";
import { readClipboard, writeClipboard, copyToSystem, pasteFromSystem, pasteSelection } from "./clipboard";
import { formatDialog } from "./format-dialog";
import { formatValue, formattedCellInput } from "./cell-format";
import { clipboardAxes, rangeLabel, selectedChanges, selectionStats } from "./ranges";
import { formatCellStatistics } from "../../editor/cell-statistics";
import { deduplicate } from "./deduplicate";
import { fileSearch, searchShortcut } from "../../editor/find-replace";
import { markedSheetText, revealSheetMark, sheetReplacements, sheetSearchMatches } from "./sheet-search";
import { sortedCells } from "./data-actions";
import { filterMenu } from "./filter";
import { adjacentSheetFillEnd, fillCells } from "./fill";
import { fillEndpoint } from "../../../shared/table-fill.mjs";
import { createGrid } from "./grid";
import { installSheetZoom } from "./zoom";
import { sheetCompletion } from "./completion";
import { control, makeToolbar } from "./toolbar";
import { sheetTabs } from "./sheet-tabs";
import { formulaAssist } from "./formula-assist";
import { selectionToolbar } from "./selection-toolbar";
import { hiddenSelection, mergeSelection, mergeTarget, replaceSheet, selectionBorder } from "./selection-edits";
import "./spreadsheet.css";


export function mountSpreadsheet(container, initial = createWorkbook(), options = {}) {
  const { readOnly = false, onChange, onSelection, onAskAgent } = options;
  const root = document.createElement("div");
  root.className = "sheet-editor";
  root.innerHTML = `
    <div class="ss-toolbar" role="toolbar" aria-label="${ui("工作表工具")}"></div>
    <div class="ss-formula"><input class="ss-address" aria-label="${ui("名称框")}" spellcheck="false"><label><i>ƒx</i><input aria-label="${ui("公式编辑栏")}" spellcheck="false" autocomplete="off"></label></div>
    <div class="ss-grid"></div>
    <div class="ss-foot">
      <div class="ss-sheet-nav"><div class="ss-tabs" role="tablist" aria-label="${ui("工作表")}"></div><div class="ss-sheet-actions"></div></div>
      <div class="ss-status"><output class="ss-stats" aria-label="${ui("选区统计")}"></output><div class="ss-zoom" role="group" aria-label="${ui("表格缩放")}"></div></div>
    </div>
    <div class="ss-pop" hidden></div><div class="ss-notice" role="status" hidden></div>`;
  container.replaceChildren(root);
  const $ = (sel) => root.querySelector(sel),
    bar = $(".ss-toolbar"),
    gridEl = $(".ss-grid"),
    posBox = $(".ss-address"),
    formula = $(".ss-formula label input"),
    tabs = $(".ss-tabs"),
    menu = $(".ss-pop"),
    note = $(".ss-notice");
  const uid = "sheet-" + crypto.randomUUID(),
    undo = [],
    redo = [],
    localFilters = new Map(),
    selections = new Map();
  let reviewDelta = options.reviewDelta,
    book = initial || createWorkbook(),
    sheet = book.sheets[0],
    a = { row: 0, column: 0 },
    b = a,
    secondary = [],
    value,
    geo,
    selectedMerge,
    timer,
    stopped = false,
    axis,
    lastCopy,
    statsTimer;
  let cancelFilter, filterColumn, formulaOrigin;
  let searchHits = new Map(), searchHit, formulaHighlight;
  const filterSettings = () => localFilters.get(sheet.id) || sheet;
  const filters = () => filterSettings().filters || {};
  formula.readOnly = readOnly;
  posBox.setAttribute("aria-description", ui("输入 A1:B4，多个区域用逗号分隔"));
  function warn(error) {
    note.textContent = error.message || String(error);
    note.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => {
      note.hidden = true;
    }, 3500);
  }
  function attempt(fn) {
    try {
      return fn();
    } catch (e) {
      warn(e);
    }
  }
  function areas() {
    const main = { ...selectionBounds(a, b), axis },
      key = rangeLabel(main);
    return [...secondary.filter((area) => rangeLabel(area) !== key), main];
  }
  function selection() {
    const ranges = areas().map((area) =>
      rangeLabel({
        ...area,
        ...(area.axis === "row" && { left: 0, right: COLS - 1 }),
        ...(area.axis === "column" && { top: 0, bottom: ROWS - 1 }),
      }),
    );
    return { sheetId: sheet.id, sheetName: sheet.name, range: ranges.at(-1), ranges };
  }
  function calculate(reuse = false) {
    if (!reuse) {
      const view = localFilters.size ? { ...book, sheets: book.sheets.map(s =>
        localFilters.has(s.id) ? { ...s, ...localFilters.get(s.id) } : s) } : book;
      value = workbookValues(view);
    }
    geo = sheetGeometry(sheet, value, filterSettings(), display, root);
    const row = geo.rank(a.row) == null ? geo.physical(0) : a.row;
    const end = geo.rank(b.row) == null ? row : b.row;
    secondary = secondary.filter((area) => geo.rank(area.top) != null && geo.rank(area.bottom) != null);
    a = {
      row: visibleIndex(row, 1, geo.hiddenRows, ROWS),
      column: visibleIndex(a.column, 1, geo.hiddenCols, COLS),
    };
    b = {
      row: visibleIndex(end, 1, geo.hiddenRows, ROWS),
      column: visibleIndex(b.column, 1, geo.hiddenCols, COLS),
    };
  }
  const display = (key) => formatValue(value(sheet.id, key), sheet.cells[key]?.style, !!book.date1904);
  const completion =
    !readOnly && options.completion?.request
      ? sheetCompletion({
          ...options.completion,
          redraw: () => redraw(),
          apply,
          move: () => adjust(0, 1),
          snapshot: () => {
            if (stopped || document.activeElement !== gridEl) return;
            // Completion runs forward through the selection, independent of drag direction.
            const { top, left } = secondary.reduce((first, area) =>
              area.top < first.top || (area.top === first.top && area.left < first.left) ? area : first,
              selectionBounds(a, b));
            return { book, sheet, value, geo, cursor: address(top, left), range: selection().ranges.join(",") };
          },
        })
      : undefined;
  function redraw(scrollTo, announce = false) {
    if (stopped) return;
    const key = address(a.row, a.column),
      current = sheet.cells[key];
    const proposals = completion?.cells, ranges = areas();
    selectedMerge = readOnly ? undefined : mergeTarget(ranges, geo.merges);
    grid.update(
      { sheet, reviewDelta, a, b, areas: ranges, geo, value, display, searchHits, searchHit, proposals, filters: filters(), uid },
      scrollTo,
    );
    if (document.activeElement !== posBox)
      posBox.value = formulaOrigin ? address(formulaOrigin.cell.row, formulaOrigin.cell.column) : selection().ranges.join(", ");
    posBox.title = posBox.value + ui(" · Ctrl / ⌘ 可追加选区");
    posBox.style.setProperty("--ss-ref-width", Math.min(33, Math.max(12, posBox.value.length + 3)) + "ch");
    if (!formulaOrigin && document.activeElement !== formula) formula.value = proposals?.get(key)?.raw ?? cellText(current);
    formulaHighlight?.remove();
    formulaHighlight = undefined;
    if (searchHit?.inFormulaBar && searchHit.key === key) {
      formulaHighlight = markedSheetText(cellText(current), searchHits.get(key), searchHit);
      formulaHighlight.ariaHidden = "true";
      formula.after(formulaHighlight);
      revealSheetMark(formulaHighlight);
    }
    formula.classList.toggle("ss-proposed-formula", !!proposals?.has(key));
    toolbar(current?.style || {}, !!geo.filterHeaderRow, selectedMerge);
    floating.refresh(current?.style || {}, selectedMerge);
    if (announce) {
      onSelection?.(selection());
      clearTimeout(statsTimer);
      statsTimer = setTimeout(() => {
        $(".ss-stats").textContent = formatCellStatistics(selectionStats(sheet, geo, areas(), value));
      }, 60);
    }
  }
  function select(start, end = start, scrollTo, keep = [], selectedAxis) {
    axis = selectedAxis;
    floating.hide();
    if (!axis && start.row === end.row && start.column === end.column) {
      const merged = geo.merges.find(
        (m) => m.top <= start.row && m.bottom >= start.row && m.left <= start.column && m.right >= start.column,
      );
      if (merged) {
        start = { row: merged.top, column: merged.left };
        end = { row: merged.bottom, column: merged.right };
      }
    }
    secondary = keep;
    a = start;
    b = end;
    completion?.schedule();
    redraw(scrollTo, true);
  }
  function apply(next, { remember = true, reuseValues = false } = {}) {
    if (readOnly || book === next) return;
    completion?.clear();
    if (remember) {
      undo.push(book);
      if (undo.length > 40) undo.shift();
      redo.length = 0;
    }
    const index = book.sheets.indexOf(sheet);
    book = next;
    const retained = book.sheets.find((item) => item.id === sheet.id);
    if (!retained) {
      selections.delete(sheet.id);
      a = b = { row: 0, column: 0 };
      secondary = [];
      axis = undefined;
    }
    sheet = retained || book.sheets[Math.min(index, book.sheets.length - 1)];
    calculate(reuseValues);
    renderTabs();
    redraw(null, true);
    search.refresh();
    onChange?.(book);
  }
  function change(op) {
    if (readOnly) return;
    return attempt(() => apply(applyWorkbookOperations(book, [{ sheet: sheet.id, ...op }])));
  }
  function set(cells) {
    if (cells.length) change({ op: "set_cells", cells });
  }
  function commit(p, raw) {
    const key = address(p.row, p.column);
    if (cellText(sheet.cells[key]) === raw) return;
    set([{ address: key, ...formattedCellInput(raw, sheet.cells[key]?.style, book.date1904) }]);
    completion?.schedule();
  }
  function adjust(dr, dc, extend = false) {
    let pos = extend ? b : a;
    if (!extend && (dr > 0 || dc > 0)) {
      const merge = geo.merges.find((m) => m.top === a.row && m.left === a.column);
      if (merge) pos = { row: dr > 0 ? merge.bottom : a.row, column: dc > 0 ? merge.right : a.column };
    }
    const index = geo.rank(pos.row) ?? 0;
    const row = geo.visible
      ? geo.physical(limit(index + dr, 0, geo.visible.length - 1))
      : limit(pos.row + dr, 0, ROWS - 1);
    const end = {
      row: visibleIndex(row, dr || 1, geo.hiddenRows, ROWS),
      column: visibleIndex(limit(pos.column + dc, 0, COLS - 1), dc || 1, geo.hiddenCols, COLS),
    };
    select(extend ? a : end, end, end, extend ? secondary : []);
  }
  function undoChange(back) {
    if (readOnly) return;
    const source = back ? undo : redo;
    if (!source.length) return;
    (back ? redo : undo).push(book);
    apply(source.pop(), {remember: false});
  }
  function openFormat() {
    const key = address(a.row, a.column);
    floating.hide();
    formatDialog(root, sheet.cells[key]?.style, value(sheet.id, key), !!book.date1904, applyStyle);
  }
  function applyStyle(style) {
    attempt(() => set(selectedChanges(geo, areas(), () => ({ style }))));
    gridEl.focus({ preventScroll: true });
  }
  function fill(direction, dest) {
    if (readOnly) return;
    if (areas().length > 1) return warn(ui("填充时请选择一个连续区域"));
    const { area, cells } = fillCells(sheet, selectionBounds(a, b), geo, direction, dest);
    set(cells);
    if (dest) select({ row: area.top, column: area.left }, { row: area.bottom, column: area.right });
    gridEl.focus({ preventScroll: true });
  }
  function structure(op, side = "before", count) {
    if (areas().length > 1) return warn(ui("插入或删除行列时请选择一个连续区域"));
    const area = selectionBounds(a, b),
      rows = op.endsWith("rows");
    const start = rows ? area.top : area.left,
      end = rows ? area.bottom : area.right;
    const deleting = op.startsWith("delete");
    const visible = deleting && rows && geo.visible
      ? geo.visible.filter(row => row >= start && row <= end) : null;
    const selected = visible?.length ?? end - start + 1;
    if (deleting && (!selected || !window.confirm(ui("删除选中的 ") + selected + (rows ? ui(" 行") : ui(" 列")) + "？"))) return;
    floating.hide();
    if (visible && selected < end - start + 1) attempt(() => apply(deleteFilteredRows(book, sheet, visible)));
    else change({ op, at: side === "after" ? end + 2 : start + 1, count: count ?? selected });
    gridEl.focus({ preventScroll: true });
  }
  function edit(text) {
    if (readOnly) return;
    completion?.clear();
    const start = text ?? cellText(sheet.cells[address(a.row, a.column)]);
    floating.hide();
    grid.edit(a, start, true);
    formula.value = start;
  }
  const search = fileSearch(root.querySelector(".ss-formula"), {
    readOnly,
    matches: (pattern, editing) => sheetSearchMatches(sheet, geo, display, pattern, editing),
    highlight(hits, index) {
      searchHits = new Map();
      for (const hit of hits) {
        if (!searchHits.has(hit.key)) searchHits.set(hit.key, []);
        searchHits.get(hit.key).push(hit);
      }
      searchHit = hits[index];
      redraw();
    },
    reveal({ pos, key }, panelRect) {
      select(pos, pos);
      grid.reveal(pos, panelRect);
      return () => (formulaHighlight?.querySelector(".ss-search-current") ||
        gridEl.querySelector(`[data-cell="${key}"] .ss-search-current`) ||
        gridEl.querySelector(`[data-cell="${key}"]`))?.getBoundingClientRect();
    },
    replace: (hits, text) => apply(applyWorkbookOperations(book, [{
      op: "set_cells", sheet:sheet.id, cells:sheetReplacements(sheet, hits, text),
    }])),
    focus: () => gridEl.focus({preventScroll:true}),
  });
  function find(mode) {
    if (document.activeElement === formula) formula.blur();
    grid.finish(true);
    completion?.clear();
    cancelFilter?.();
    floating.hide();
    search.open(readOnly ? "find" : mode);
  }
  root.addEventListener("keydown", e => {
    const mode = searchShortcut(e);
    if (!mode || e.defaultPrevented || root.querySelector("dialog[open]")) return;
    e.preventDefault();
    e.stopPropagation();
    find(mode);
  }, true);
  function merge() {
    if (!selectedMerge) return;
    attempt(() => apply(mergeSelection(book, sheet, selectedMerge)));
    floating.hide();
    gridEl.focus({ preventScroll: true });
  }
  function setFilters(header, rules, range = filterSettings().filterRange) {
    const settings = { filterHeaderRow: header || undefined,
      filterRange: header ? range : undefined, filters: rules };
    if (readOnly) {
      localFilters.set(sheet.id, settings);
      calculate();
      redraw(null, true);
      search.refresh();
    } else apply(replaceSheet(book, sheet, settings));
  }
  function toggleFilter() {
    cancelFilter?.();
    if (geo.filterHeaderRow) return setFilters(0, {});
    const ranges = areas();
    if (ranges.length !== 1) return warn(ui("筛选时请选择一个连续区域"));
    const [area] = ranges;
    let range;
    if (!area.axis && (area.top !== area.bottom || area.left !== area.right)) {
      const bottom = area.top === area.bottom ? Math.max(area.top, geo.lastRow) : area.bottom;
      range = rangeLabel({ ...area, bottom });
    }
    setFilters(area.top + 1, {}, range);
  }
  function showFilter(column) {
    cancelFilter?.();
    floating.hide();
    const baseline = filters();
    filterColumn = column;
    cancelFilter = filterMenu(menu, sheet, column, baseline, geo, value, display, {
      position: positionMenus,
      finish(next) {
        cancelFilter = undefined;
        menu.onkeydown = null;
        if (next && JSON.stringify(next) !== JSON.stringify(baseline))
          setFilters(geo.filterHeaderRow, next);
        gridEl.focus({ preventScroll: true });
      },
      sort: !readOnly && (direction => attempt(() => {
        const cells = sortedCells(sheet, geo, column, direction, value);
        apply(replaceSheet(book, sheet, { cells }));
      })),
    });
    positionMenus();
  }
  function positionMenu(panel, anchor) {
    placeGridMenu(panel, anchor, gridEl, grid.scrollByScreenY);
  }
  function positionMenus() {
    floating.position();
    if (cancelFilter) {
      const anchor = gridEl.querySelector('[data-filter-column="' + filterColumn + '"]');
      if (anchor) positionMenu(menu, anchor);
      else cancelFilter();
    }
    if (assist) assist.position();
  }
  // Keep focus in the formula editor across the pointerdown/click sequence on a tab.
  tabs.addEventListener("pointerdown", event => {
    if (event.target.closest('[role="tab"]') && (formulaOrigin || assist?.activeInput)) event.preventDefault();
  });
  function switchSheet(id) {
    if (sheet.id === id) return;
    if (!formulaOrigin && assist?.activeInput) {
      formulaOrigin = {sheetId: sheet.id, sheetName: sheet.name, cell: a};
      root.classList.add("ss-picking-sheet");
      assist.moveToBar(() => grid.finish(false));
    }
    cancelFilter?.();
    search.close();
    completion?.clear();
    floating.hide();
    selections.set(sheet.id, { a, b, secondary, axis });
    sheet = book.sheets.find((s) => s.id === id);
    ({ a, b, secondary, axis } = selections.get(id) || {
      secondary: [],
      a: { row: 0, column: 0 },
      b: { row: 0, column: 0 },
    });
    menu.hidden = true;
    calculate(true);
    redraw(a, true);
    (formulaOrigin ? formula : gridEl).focus({ preventScroll: true });
  }
  const renderSheetTabs = sheetTabs(
    tabs,
    {
      switch: switchSheet,
      rename: (sheet, name) => change({ op: "rename_sheet", sheet, name }),
      remove: (sheet) => change({ op: "delete_sheet", sheet }),
      reorder(from, to) {
        const reordered = book.sheets.slice();
        const target = reordered.findIndex((s) => s.id === to);
        const [moved] = reordered.splice(
          reordered.findIndex((s) => s.id === from),
          1,
        );
        reordered.splice(target, 0, moved);
        apply({ ...book, sheets: reordered });
      },
    },
    readOnly,
  );
  const renderTabs = () => renderSheetTabs(book, sheet.id);
  function addSheet() {
    let n = 1;
    while (book.sheets.some((s) => s.name.toLowerCase() === "sheet" + n)) n++;
    const previous = book;
    change({ op: "add_sheet", name: "Sheet" + n });
    if (book !== previous) {
      switchSheet(book.sheets.at(-1).id);
      renderTabs();
    }
  }
  function navigate() {
    attempt(() => {
      const pairs = posBox.value.split(/[,，]/).map((part) => {
        const edges = part.trim().split(":");
        if (edges.length > 2) throw Error(ui("请输入 A1 或 A1:B4，多个区域用逗号分隔"));
        const start = readAddress(edges[0]),
          end = readAddress(edges[1] ?? edges[0]);
        if (
          [start, end].some(
            (p) => geo.rank(p.row) == null || geo.hiddenRows.has(p.row) || geo.hiddenCols.has(p.column),
          )
        )
          throw Error(ui("该单元格已隐藏"));
        return { start, end };
      });
      const { start, end } = pairs.pop();
      const previous = new Map(
        pairs.map((p) => {
          const area = selectionBounds(p.start, p.end);
          return [rangeLabel(area), area];
        }),
      );
      gridEl.focus({ preventScroll: true });
      select(start, end, start, [...previous.values()]);
    });
  }
  function selectAxis(which, start, end, keep = []) {
    if (which === "row")
      select({ row: start, column: 0 }, { row: end, column: geo.lastCol }, undefined, keep, which);
    else select({ row: 0, column: start }, { row: geo.lastRow, column: end }, undefined, keep, which);
  }
  function blockBoundary(pos, dr, dc) {
    const current = dr ? geo.rank(pos.row) : pos.column,
      step = dr || dc;
    const limitIndex = dr ? (geo.visible?.length ?? ROWS) - 1 : COLS - 1;
    const cells = new Set();
    for (const [key, cell] of Object.entries(sheet.cells)) {
      if (cell.value == null && !cell.formula) continue;
      const { row, column } = readAddress(key);
      if (dr && column === pos.column && geo.rank(row) != null) cells.add(geo.rank(row));
      if (dc && row === pos.row) cells.add(column);
    }
    let index = current;
    if (cells.has(current) && cells.has(index + step)) {
      while (cells.has(index + step)) index += step;
    } else {
      index = step < 0 ? 0 : limitIndex;
      for (const n of cells) if ((n - current) * step > 0 && (index - n) * step >= 0) index = n;
    }
    return dr ? { row: geo.physical(index), column: pos.column } : { row: pos.row, column: index };
  }
  const toggle = key => applyStyle({ [key]: !sheet.cells[address(a.row, a.column)]?.style?.[key] });
  const floating = selectionToolbar(root, {
    toggle, style: applyStyle,
    ask:
      !readOnly &&
      onAskAgent &&
      (() => {
        floating.hide();
        onAskAgent(selection());
      }),
    format: openFormat,
    structure,
    merge,
    visibility(unhide) {
      const hidden = hiddenSelection(sheet, axis, selectionBounds(a, b));
      attempt(() => apply(replaceSheet(book, sheet, hidden.update(unhide))));
      floating.hide();
      gridEl.focus({ preventScroll: true });
    },
    revealAllRows() {
      attempt(() => apply(replaceSheet(book, sheet, { hiddenRows: undefined })));
      floating.hide();
      gridEl.focus({ preventScroll: true });
    },
    copy() {
      attempt(() => {
        copy(new DataTransfer());
        copyToSystem(lastCopy).catch(warn);
      });
    },
    async paste(mode) {
      const target = sheet,
        ranges = areas();
      try {
        const paste = await pasteFromSystem(lastCopy, mode);
        if (sheet === target && paste) pasteSelection(paste, sheet, geo, ranges, set, select);
      } catch (error) {
        warn(error);
      }
    },
    clear: clearCells,
  });
  function showTools() {
    if (readOnly) return;
    const area = selectionBounds(a, b),
      single = areas().length === 1;
    floating.show(
      single ? axis : undefined,
      area,
      axis && hiddenSelection(sheet, axis, area).canRestore,
      Boolean(sheet.hiddenRows?.length),
    );
    floating.refresh(sheet.cells[address(a.row, a.column)]?.style || {}, selectedMerge);
  }
  const assist = !readOnly && formulaAssist(root, formula, refs => grid.highlight(
    refs.map(ref => ref.sheet ? ref : {...ref, sheet: formulaOrigin?.sheetName ?? sheet.name})
  ), positionMenu);
  const grid = createGrid(
    gridEl,
    {
      select,
      edit,
      commit,
      cancelEdit: () => redraw(),
      move: adjust,
      completionKey: (event) => completion?.keydown(event),
      decidePart: options.decidePart,
      selectAll: () => select({ row: 0, column: 0 }, { row: geo.lastRow, column: geo.lastCol }),
      axis: selectAxis,
      resize(axis, index, pixels) {
        const dimensions = sheetDimension(axis, index, pixels, sheet);
        attempt(() => apply(replaceSheet(book, sheet, dimensions), {reuseValues: true}));
      },
      hideTools: floating.hide,
      showTools,
      positionTools: positionMenus,
      filter: showFilter,
      beginReference: p => {
        if (formulaOrigin) formula.focus({preventScroll: true});
        const qualifier = formulaOrigin && formulaOrigin.sheetId !== sheet.id ? sheet.name : undefined;
        return assist && assist.begin(p, qualifier);
      },
      pickingSheet: () => !!formulaOrigin,
      moveReference: (p) => assist.move(p),
      endReference: () => assist.end(),
      fillTo: (dest) => attempt(() => fill(null, dest)),
      previewFill(dest) {
        const source = selectionBounds(a, b);
        const end = fillEndpoint(source, dest);
        const { cells } = fillCells(sheet, source, geo, null, dest);
        const next = applyWorkbookOperations(book, [{op:"set_cells", sheet:sheet.id, cells}]);
        const key = address(end.row, end.column);
        const style = next.sheets.find(s => s.id === sheet.id).cells[key]?.style;
        return { ...end, value: formatValue(workbookValues(next)(sheet.id, key), style, !!book.date1904) };
      },
      autoFill() {
        const dest = adjacentSheetFillEnd(sheet, selectionBounds(a, b), geo);
        if (dest) attempt(() => fill(null, dest));
      },
    },
    readOnly,
  );
  const disposeZoom = installSheetZoom(gridEl, $(".ss-zoom"), grid);
  const toolbar = makeToolbar(
    bar,
    {
      merge,
      format: openFormat,
      deduplicate() {
        if (areas().length !== 1) return warn(ui("请选择一个连续区域进行去重"));
        cancelFilter?.();
        const target = sheet,
          baseline = book;
        deduplicate(root, sheet, geo, selectionBounds(a, b), value, (cells) =>
          attempt(() => {
            if (sheet !== target || book !== baseline) throw Error(ui("工作表已更新，请重新预览重复项"));
            apply(replaceSheet(book, sheet, { cells }));
          }),
        );
      },
      adjustStyle(field, delta) {
        const font = field === "fontSize";
        attempt(() => set(selectedChanges(geo, areas(), (_row, _column, key) => {
          const current = sheet.cells[key]?.style?.[field] ?? (font ? 11 : 0);
          const next = limit(current + delta, font ? 1 : 0, font ? 409 : 250);
          return next === current ? null : { style: { [field]: next } };
        })));
      },
      border(mode) {
        const ranges = areas();
        attempt(() =>
          set(
            selectedChanges(geo, ranges, (row, column, key) => {
              const current = sheet.cells[key]?.style?.border ?? 0;
              const border = selectionBorder(mode, ranges, row, column, current);
              return border === current ? null : { style: { border } };
            }),
          ),
        );
      },
      freeze(mode) {
        const freeze =
          mode === "none"
            ? undefined
            : {
                rows: mode === "row" ? 1 : mode === "cell" ? a.row : 0,
                columns: mode === "column" ? 1 : mode === "cell" ? a.column : 0,
              };
        attempt(() => apply(replaceSheet(book, sheet, { freeze })));
      },
      toggle,
      style: applyStyle,
      filter: toggleFilter,
    },
    readOnly,
  );
  posBox.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      navigate();
    }
    if (e.key === "Escape") {
      gridEl.focus();
      redraw();
    }
  };
  function finishFormula(save) {
    if (formulaOrigin) {
      const origin = formulaOrigin, draft = formula.value;
      // Blur while the draft is protected. Only the origin can receive this write.
      formula.blur();
      formulaOrigin = undefined;
      root.classList.remove("ss-picking-sheet");
      if (book.sheets.some(item => item.id === origin.sheetId)) {
        switchSheet(origin.sheetId);
        renderTabs();
        if (save) commit(origin.cell, draft);
      }
    } else if (document.activeElement === formula) {
      if (!save) formula.value = cellText(sheet.cells[address(a.row, a.column)]);
    } else grid.finish(save);
    gridEl.focus({ preventScroll: true });
    redraw();
  }
  if (!readOnly) {
    const buttons = document.createElement("div");
    buttons.className = "ss-formula-actions";
    formula.closest("label").before(buttons);
    buttons.onpointerdown = (e) => e.preventDefault();
    control(buttons, ui("取消编辑"), () => finishFormula(false), null, "×");
    control(buttons, ui("确认编辑"), () => finishFormula(true), null, "✓");
  }
  formula.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      finishFormula(false);
    }
    if (e.key === "Enter" || (formulaOrigin && e.key === "Tab")) {
      e.preventDefault();
      const returnToOrigin = !!formulaOrigin;
      finishFormula(true);
      if (!returnToOrigin) adjust(1, 0);
    }
  };
  formula.onblur = () => {
    if (!readOnly && !formulaOrigin) commit(a, formula.value);
  };
  formula.onfocus = () => {
    floating.hide();
    completion?.clear();
    if (!formulaOrigin) formula.value = cellText(sheet.cells[address(a.row, a.column)]);
  };
  // Chromium can route clipboard events to a hidden document selection despite grid focus.
  // The grid tracks its own cell range independently of the browser selection.
  gridEl.addEventListener("focus", () => gridEl.ownerDocument.getSelection()?.removeAllRanges());
  gridEl.addEventListener("blur", () => completion?.clear());
  root.onpointerdown = (e) => {
    if (!gridEl.contains(e.target)) grid.resetClick();
    if (!floating.contains(e.target) && !gridEl.contains(e.target)) floating.hide();
    if (
      !menu.hidden &&
      !menu.contains(e.target) &&
      !bar.contains(e.target) &&
      !e.target.closest("[data-filter-column]")
    ) {
      cancelFilter?.();
      menu.hidden = true;
    }
  };
  gridEl.addEventListener("keydown", (e) => {
    if (e.target !== gridEl || e.isComposing) return;
    if (completion?.keydown(e)) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape" && secondary.length) {
      e.preventDefault();
      select(a, b);
      return;
    }
    const mod = e.ctrlKey || e.metaKey,
      key = e.key.toLowerCase();
    const dirs = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
    if (dirs[e.key]) {
      e.preventDefault();
      if (mod) {
        const end = blockBoundary(e.shiftKey ? b : a, ...dirs[e.key]);
        select(e.shiftKey ? a : end, end, end, e.shiftKey ? secondary : []);
      } else adjust(...dirs[e.key], e.shiftKey);
      return;
    }
    if (e.key === "Tab" || e.key === "Enter") {
      e.preventDefault();
      const step = e.shiftKey ? -1 : 1;
      adjust(e.key === "Enter" ? step : 0, e.key === "Tab" ? step : 0);
      return;
    }
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const p = {
        row: mod ? (key === "home" ? 0 : geo.lastRow) : a.row,
        column: key === "home" ? 0 : geo.lastCol,
      };
      select(e.shiftKey ? a : p, p, p, e.shiftKey ? secondary : []);
      return;
    }
    if (mod && key === "a") {
      e.preventDefault();
      select({ row: 0, column: 0 }, { row: geo.lastRow, column: geo.lastCol });
      return;
    }
    if (e.key === " " && (mod || e.shiftKey)) {
      e.preventDefault();
      if (mod) selectAxis("column", a.column, b.column);
      else selectAxis("row", a.row, b.row);
      return;
    }
    if (mod && e.shiftKey && key === "l") {
      e.preventDefault();
      toggleFilter();
      return;
    }
    if (readOnly) return;
    if (mod && ["b", "i", "u"].includes(key)) {
      e.preventDefault();
      const prop = { b: "bold", i: "italic", u: "underline" }[key];
      applyStyle({ [prop]: !sheet.cells[address(a.row, a.column)]?.style?.[prop] });
    } else if (mod && (key === "z" || key === "y")) {
      e.preventDefault();
      undoChange(key === "z" && !e.shiftKey);
    } else if (mod && (key === "d" || key === "r")) {
      e.preventDefault();
      attempt(() => fill(key === "d" ? "down" : "right"));
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      clearCells();
    } else if (e.key === "F2") {
      e.preventDefault();
      edit();
    } else if (!mod && !e.altKey && (e.key === "Process" || e.keyCode === 229)) {
      edit("");
    } else if (!mod && !e.altKey && e.key.length === 1) {
      e.preventDefault();
      edit(e.key);
    }
  });
  function copy(data) {
    const { rows, columns } = clipboardAxes(geo, areas());
    writeClipboard(data, sheet, rows, columns, display, value);
    lastCopy = new DataTransfer();
    for (const type of data.types) lastCopy.setData(type, data.getData(type));
  }
  function clearCells() {
    attempt(() =>
      set(selectedChanges(geo, areas(), (_row, _column, key) => (sheet.cells[key] ? { value: null } : null))),
    );
  }
  for (const kind of ["copy", "cut", "paste"])
    gridEl.addEventListener(kind, (e) => {
      if (e.target !== gridEl || !e.clipboardData || (readOnly && kind !== "copy")) return;
      attempt(() => {
        if (kind === "paste") {
          const paste = readClipboard(e.clipboardData);
          if (!paste) return;
          e.preventDefault();
          pasteSelection(paste, sheet, geo, areas(), set, select);
        } else {
          e.preventDefault();
          copy(e.clipboardData);
          if (kind === "cut") clearCells();
        }
      });
    });
  if (!readOnly) control($(".ss-sheet-actions"), ui("新增工作表"), addSheet, "plus");
  calculate();
  renderTabs();
  redraw(null, true);
  return {
    openSearch: find,
    getWorkbook: () => book,
    getSelection: selection,
    clearCompletion: () => completion?.clear(),
    update(next, delta) {
      if (book === next && reviewDelta === delta) return;
      if (formulaOrigin && !next.sheets.some(item => item.id === formulaOrigin.sheetId)) finishFormula(false);
      reviewDelta = delta;
      cancelFilter?.();
      completion?.clear();
      book = next;
      sheet = book.sheets.find((s) => s.id === sheet.id) || book.sheets[0];
      undo.length = redo.length = 0;
      calculate();
      renderTabs();
      redraw(null, true);
      search.refresh();
    },
    dispose() {
      stopped = true;
      search.close();
      for (const panel of root.querySelectorAll(":popover-open")) panel.hidePopover();
      cancelFilter?.();
      completion?.clear();
      disposeZoom();
      grid.dispose();
      clearTimeout(statsTimer);
      clearTimeout(timer);
      root.remove();
    },
  };
}
