import {
  applyWorkbookOperations,
  cellFromText,
  cellText,
  createWorkbook,
  workbookValues,
} from "../../../shared/workbook.mjs";
import { address, limit, readAddress, ROWS, COLS, selectionBounds, sheetGeometry } from "./geometry";
import { readClipboard, writeClipboard } from "./clipboard";
import { formatValue } from "./cell-format";
import { checkSize, clipboardAxes, rangeLabel, selectedChanges } from "./ranges";
import { filterMenu } from "./filter";
import { fillCells } from "./fill";
import { createGrid } from "./grid";
import { sheetCompletion } from "./completion";
import { control, makeToolbar } from "./toolbar";
import "./spreadsheet.css";

export function mountSpreadsheet(container, initial = createWorkbook(), options = {}) {
  const { readOnly = false, onChange, onSelection, onAskAgent } = options;
  const root = document.createElement("div");
  root.className = "sheet-editor";
  root.innerHTML =
    '<div class="ss-toolbar" role="toolbar" aria-label="工作表工具"></div><div class="ss-formula"><input class="ss-address" aria-label="名称框" spellcheck="false"><label><i>ƒx</i><input aria-label="公式编辑栏" spellcheck="false" autocomplete="off"></label></div><div class="ss-grid"></div><div class="ss-foot"><div class="ss-tabs" role="tablist" aria-label="工作表"></div><div class="ss-sheet-actions"></div></div><div class="ss-pop" hidden></div><div class="ss-notice" role="status" hidden></div>';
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
  let book = initial || createWorkbook(),
    sheet = book.sheets[0],
    a = { row: 0, column: 0 },
    b = a,
    secondary = [],
    value,
    geo,
    timer,
    stopped = false;
  const filters = () => localFilters.get(sheet.id) || sheet.filters || {};
  formula.readOnly = readOnly;
  posBox.setAttribute("aria-description", "输入 A1:B4，多个区域用逗号分隔");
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
    const main = selectionBounds(a, b),
      key = rangeLabel(main);
    return [...secondary.filter((area) => rangeLabel(area) !== key), main];
  }
  function selection() {
    const ranges = areas().map(rangeLabel);
    return { sheetId: sheet.id, sheetName: sheet.name, range: ranges.at(-1), ranges };
  }
  function calculate() {
    value = workbookValues(book);
    geo = sheetGeometry(sheet, value, filters());
    const row = geo.rank(a.row) == null ? geo.physical(0) : a.row;
    const end = geo.rank(b.row) == null ? row : b.row;
    secondary = secondary.filter((area) => geo.rank(area.top) != null && geo.rank(area.bottom) != null);
    a = { ...a, row };
    b = { ...b, row: end };
  }
  const display = (key) => formatValue(value(sheet.id, key), sheet.cells[key]?.style, !!book.date1904);
  const completion =
    !readOnly && options.completion?.request
      ? sheetCompletion({
          ...options.completion,
          redraw: () => redraw(),
          apply,
          move: () => adjust(0, 1),
          snapshot: () =>
            !stopped &&
            document.activeElement === gridEl && {
              book,
              sheet,
              cursor: address(a.row, a.column),
              range: selection().ranges.join(","),
            },
        })
      : undefined;
  function redraw(scrollTo, announce = false) {
    if (stopped) return;
    const key = address(a.row, a.column),
      current = sheet.cells[key];
    const proposals = completion?.cells;
    grid.update(
      { sheet, a, b, areas: areas(), geo, value, display, proposals, filters: filters(), uid },
      scrollTo,
    );
    if (document.activeElement !== posBox) posBox.value = selection().ranges.join(", ");
    posBox.title = posBox.value + " · Ctrl / ⌘ 可追加选区";
    posBox.style.setProperty("--ss-ref-width", Math.min(33, Math.max(12, posBox.value.length + 3)) + "ch");
    if (document.activeElement !== formula) formula.value = proposals?.get(key)?.raw ?? cellText(current);
    formula.classList.toggle("ss-proposed-formula", !!proposals?.has(key));
    toolbar(current?.style || {}, undo.length > 0, redo.length > 0, Object.keys(filters()).length > 0);
    if (announce) onSelection?.(selection());
  }
  function select(start, end = start, scrollTo, keep = []) {
    if (start.row === end.row && start.column === end.column) {
      const merged = geo.merges.find(
        (m) =>
          m.top <= start.row && m.bottom >= start.row && m.left <= start.column && m.right >= start.column,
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
  function apply(next, remember = true) {
    if (readOnly || book === next) return;
    completion?.clear();
    if (remember) {
      undo.push(book);
      if (undo.length > 40) undo.shift();
      redo.length = 0;
    }
    book = next;
    sheet = book.sheets.find((item) => item.id === sheet.id) || book.sheets[0];
    calculate();
    renderTabs();
    redraw(null, true);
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
    set([{ address: key, ...cellFromText(raw) }]);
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
    const end = { row, column: limit(pos.column + dc, 0, COLS - 1) };
    select(extend ? a : end, end, end, extend ? secondary : []);
  }
  function undoChange(back) {
    if (readOnly) return;
    const source = back ? undo : redo;
    if (!source.length) return;
    (back ? redo : undo).push(book);
    apply(source.pop(), false);
  }
  function applyStyle(style) {
    attempt(() => set(selectedChanges(geo, areas(), () => ({ style }))));
    gridEl.focus({ preventScroll: true });
  }
  function fill(direction, dest) {
    if (readOnly) return;
    if (areas().length > 1) return warn("填充时请选择一个连续区域");
    const { area, cells } = fillCells(sheet, selectionBounds(a, b), geo, direction, dest);
    set(cells);
    if (dest) select({ row: area.top, column: area.left }, { row: area.bottom, column: area.right });
    gridEl.focus({ preventScroll: true });
  }
  function structure(op) {
    if (areas().length > 1) return warn("插入或删除行列时请选择一个连续区域");
    const area = selectionBounds(a, b),
      rows = op.endsWith("rows");
    const start = rows ? area.top : area.left,
      end = rows ? area.bottom : area.right;
    const deleting = op.startsWith("delete");
    if (deleting && !window.confirm("删除选中的 " + (end - start + 1) + (rows ? " 行" : " 列") + "？"))
      return;
    change({ op, at: start + 1, count: end - start + 1 });
    gridEl.focus({ preventScroll: true });
  }
  function edit(text) {
    if (readOnly) return;
    completion?.clear();
    const start = text ?? cellText(sheet.cells[address(a.row, a.column)]);
    grid.edit(a, start, true);
  }
  function showFilter() {
    filterMenu(menu, sheet, a.column, filters(), value, (next) => {
      if (readOnly) {
        localFilters.set(sheet.id, next);
        calculate();
        redraw(null, true);
      } else
        apply({ ...book, sheets: book.sheets.map((s) => (s.id === sheet.id ? { ...s, filters: next } : s)) });
      gridEl.focus({ preventScroll: true });
    });
  }
  function switchSheet(id) {
    if (sheet.id === id) return;
    completion?.clear();
    selections.set(sheet.id, { a, b, secondary });
    sheet = book.sheets.find((s) => s.id === id);
    ({ a, b, secondary } = selections.get(id) || {
      secondary: [],
      a: { row: 0, column: 0 },
      b: { row: 0, column: 0 },
    });
    menu.hidden = true;
    calculate();
    renderTabs();
    redraw(a, true);
    gridEl.focus({ preventScroll: true });
  }
  function renderTabs() {
    tabs.replaceChildren(
      ...book.sheets.map((item) => {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.textContent = item.name;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", String(item.id === sheet.id));
        tab.onclick = () => switchSheet(item.id);
        return tab;
      }),
    );
  }
  function sheetActions() {
    if (readOnly) return;
    const host = $(".ss-sheet-actions");
    control(
      host,
      "新增工作表",
      () => {
        let n = 1;
        while (book.sheets.some((s) => s.name.toLowerCase() === "sheet" + n)) n++;
        change({ op: "add_sheet", name: "Sheet" + n });
        switchSheet(book.sheets.at(-1).id);
      },
      "plus",
    );
    const act = document.createElement("select");
    act.setAttribute("aria-label", "管理工作表");
    act.title = "管理工作表";
    act.add(new Option("工作表", ""));
    act.add(new Option("重命名", "rename"));
    act.add(new Option("删除工作表", "delete"));
    act.onchange = () => {
      const id = act.value;
      act.value = "";
      if (id === "rename") {
        const name = window.prompt("工作表名称", sheet.name)?.trim();
        if (name && name !== sheet.name) change({ op: "rename_sheet", name });
      }
      if (id === "delete" && window.confirm("删除工作表「" + sheet.name + "」？"))
        change({ op: "delete_sheet" });
    };
    host.append(act);
  }
  function navigate() {
    attempt(() => {
      const pairs = posBox.value.split(/[,，]/).map((part) => {
        const edges = part.trim().split(":");
        if (edges.length > 2) throw Error("请输入 A1 或 A1:B4，多个区域用逗号分隔");
        const start = readAddress(edges[0]),
          end = readAddress(edges[1] ?? edges[0]);
        if (geo.rank(start.row) == null || geo.rank(end.row) == null) throw Error("该单元格已被筛选隐藏");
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
      select({ row: start, column: 0 }, { row: end, column: geo.lastCol }, undefined, keep);
    else select({ row: 0, column: start }, { row: geo.lastRow, column: end }, undefined, keep);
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
  const grid = createGrid(
    gridEl,
    {
      select,
      edit,
      commit,
      move: adjust,
      completionKey: (event) => completion?.keydown(event),
      selectAll: () => select({ row: 0, column: 0 }, { row: geo.lastRow, column: geo.lastCol }),
      axis: selectAxis,
      fillTo: (dest) => attempt(() => fill(null, dest)),
    },
    readOnly,
  );
  const toolbar = makeToolbar(
    bar,
    {
      undo: () => undoChange(true),
      redo: () => undoChange(false),
      toggle: (key) => applyStyle({ [key]: !sheet.cells[address(a.row, a.column)]?.style?.[key] }),
      style: applyStyle,
      structure,
      fill: (dir) => attempt(() => fill(dir)),
      filter: showFilter,
    },
    readOnly,
    !readOnly && onAskAgent ? () => onAskAgent(selection()) : undefined,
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
  formula.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      formula.value = cellText(sheet.cells[address(a.row, a.column)]);
      gridEl.focus();
    }
    if (e.key === "Enter") {
      e.preventDefault();
      gridEl.focus();
      adjust(1, 0);
    }
  };
  formula.onblur = () => {
    if (!readOnly) commit(a, formula.value);
  };
  formula.onfocus = () => {
    completion?.clear();
    formula.value = cellText(sheet.cells[address(a.row, a.column)]);
  };
  gridEl.addEventListener("blur", () => completion?.clear());
  root.onpointerdown = (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !bar.contains(e.target)) menu.hidden = true;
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
      showFilter();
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
      attempt(() =>
        set(selectedChanges(geo, areas(), (r, c, key) => (sheet.cells[key] ? { value: null } : null))),
      );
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
  for (const kind of ["copy", "cut", "paste"])
    gridEl.addEventListener(kind, (e) => {
      if (e.target !== gridEl || !e.clipboardData || (readOnly && kind !== "copy")) return;
      attempt(() => {
        const area = selectionBounds(a, b);
        if (kind !== "paste") {
          e.preventDefault();
          const { rows, columns } = clipboardAxes(geo, areas());
          writeClipboard(e.clipboardData, sheet, rows, columns, display);
          if (kind === "cut") set(selectedChanges(geo, areas(), () => ({ value: null })));
          return;
        }
        const paste = readClipboard(e.clipboardData);
        if (!paste) return;
        e.preventDefault();
        const { matrix } = paste,
          height = matrix.length,
          width = matrix.reduce((max, r) => Math.max(max, r.length), 0);
        checkSize(height, width);
        if (!height || !width) return;
        const selected = areas();
        if (selected.length > 1) {
          if (height !== 1 || width !== 1) throw Error("粘贴多行或多列时请选择一个连续区域");
          const changes = selectedChanges(geo, selected, (r, c) => ({
            value: null,
            ...paste.at(matrix[0][0] || {}, 0, 0, r, c),
          }));
          set(
            changes.flatMap((cell) =>
              paste.styled && sheet.cells[cell.address]?.style
                ? [{ address: cell.address, style: null }, cell]
                : [cell],
            ),
          );
          return;
        }
        const startRank = geo.rank(area.top) ?? 0,
          lastRank = startRank + height - 1;
        if ((geo.visible && lastRank >= geo.visible.length) || lastRank >= ROWS || area.left + width > COLS)
          throw Error("粘贴内容超出工作表可见范围");
        const cells = [];
        matrix.forEach((line, r) => {
          const row = geo.physical(startRank + r);
          for (let c = 0; c < width; c++) {
            const col = area.left + c,
              key = address(row, col),
              raw = paste.at(line[c] || {}, r, c, row, col);
            if (paste.styled && sheet.cells[key]?.style) cells.push({ address: key, style: null });
            cells.push({ address: key, value: null, ...raw });
          }
        });
        set(cells);
        select(
          { row: area.top, column: area.left },
          { row: geo.physical(lastRank), column: area.left + width - 1 },
        );
      });
    });
  sheetActions();
  calculate();
  renderTabs();
  redraw(null, true);
  return {
    getWorkbook: () => book,
    getSelection: selection,
    clearCompletion: () => completion?.clear(),
    update(next) {
      if (book === next) return;
      completion?.clear();
      book = next;
      sheet = book.sheets.find((s) => s.id === sheet.id) || book.sheets[0];
      undo.length = redo.length = 0;
      calculate();
      renderTabs();
      redraw(null, true);
    },
    dispose() {
      stopped = true;
      completion?.clear();
      grid.dispose();
      clearTimeout(timer);
      root.remove();
    },
  };
}
