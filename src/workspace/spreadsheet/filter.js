import { keywordMatch, rowFilter } from "../../../shared/workbook-filters.mjs";
import { columnName } from "./geometry";
import { control } from "./toolbar";

export function filterMenu(menu, sheet, column, filters, geo, value, display, actions) {
  const name = columnName(column),
    stored = filters[name];
  const rule = typeof stored === "object" ? { ...stored } : stored == null ? {} : { values: [String(stored)] };
  let selected = new Set(rule.values),
    exclude = rule.values == null || !!rule.exclude;
  const other = { ...filters };
  delete other[name];
  const accepts = rowFilter(sheet, other, value, display),
    counts = new Map(),
    colors = new Set();
  const priorValues = new Set();
  for (const r of geo.dataRows) {
    if (r < geo.filterHeaderRow || geo.hiddenRows.has(r) || !accepts(r)) continue;
    const key = name + (r + 1),
      text = display(key);
    if (stored != null && typeof stored !== "object" && String(value(sheet.id, key)) === String(stored))
      priorValues.add(text);
    counts.set(text, (counts.get(text) || 0) + 1);
    colors.add(sheet.cells[key]?.style?.background || "");
  }
  if (stored != null && typeof stored !== "object") selected = priorValues;
  const ordered = [...counts.keys()].sort(
    (a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b, "zh-CN"),
  );
  const search = document.createElement("input"),
    mode = document.createElement("select");
  const color = document.createElement("select"),
    list = document.createElement("div");
  const tools = document.createElement("div"),
    footer = document.createElement("div"),
    summary = document.createElement("output");
  const bulk = document.createElement("div");
  let limit = 150,
    visible = [],
    frame;
  const events = new AbortController();
  menu.classList.add("ss-filter-panel");
  menu.setAttribute("aria-label", name + " 列筛选");
  if (actions.sort) {
    for (const [key, label] of [
      ["asc", "升序"],
      ["desc", "降序"],
    ])
      control(tools, label, () => {
        close();
        actions.sort(key);
      });
  }
  mode.setAttribute("aria-label", "文本匹配方式");
  for (const [id, label] of [
    ["contains", "包含"],
    ["equals", "等于"],
    ["starts", "开头是"],
    ["ends", "结尾是"],
  ])
    mode.add(new Option(label, id));
  mode.value = rule.mode || "contains";
  color.setAttribute("aria-label", "按填充颜色筛选");
  color.add(new Option("全部颜色", "*"));
  if (rule.color != null) colors.add(rule.color);
  for (const c of colors) color.add(new Option(c || "无填充", c));
  color.value = rule.color ?? "*";
  tools.append(mode, color);
  search.type = "search";
  search.setAttribute("aria-label", name + " 列关键词");
  search.placeholder = "搜索，多个关键词用 + 分隔";
  search.value = rule.query || "";
  list.className = "ss-filter-values";
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", "筛选值");
  const checked = (t) => selected.has(t) !== exclude;
  function filtersForDraft() {
    const draft = {};
    if (search.value.trim()) {
      draft.query = search.value.trim();
      draft.mode = mode.value;
    }
    if (!exclude || selected.size) {
      draft.values = [...selected];
      draft.exclude = exclude;
    }
    if (color.value !== "*") draft.color = color.value;
    return Object.keys(draft).length ? { ...other, [name]: draft } : other;
  }
  function setChecked(t, on) {
    if (on !== exclude) selected.add(t);
    else selected.delete(t);
  }
  function update() {
    const match = keywordMatch(search.value, mode.value);
    visible = ordered.filter(match);
    list.replaceChildren();
    for (const t of visible.slice(0, limit)) {
      const item = document.createElement("label"),
        check = document.createElement("input");
      check.type = "checkbox";
      check.checked = checked(t);
      check.setAttribute("aria-label", t || "（空白）");
      check.onchange = () => {
        setChecked(t, check.checked);
        preview();
      };
      item.append(check, document.createTextNode((t || "（空白）") + " (" + counts.get(t) + ")"));
      list.append(item);
    }
    if (visible.length > limit)
      control(list, "显示更多", () => {
        limit += 150;
        update();
      });
    summary.textContent = visible.length + " 个匹配值";
    preview();
  }
  function preview() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => actions.preview(filtersForDraft()));
  }
  function close(save = false) {
    events.abort();
    cancelAnimationFrame(frame);
    menu.hidden = true;
    menu.classList.remove("ss-filter-panel");
    actions.finish(save ? filtersForDraft() : null);
  }
  control(bulk, "全选", () => {
    for (const t of visible) setChecked(t, true);
    update();
  });
  control(bulk, "反选", () => {
    for (const t of visible) setChecked(t, !checked(t));
    update();
  });
  control(bulk, "清除此列筛选", () => {
    selected.clear();
    exclude = true;
    search.value = "";
    mode.value = "contains";
    color.value = "*";
    update();
  });
  bulk.append(summary);
  control(footer, "取消", () => close());
  control(footer, "确定", () => close(true));
  menu.replaceChildren(tools, search, bulk, list, footer);
  const onKey = (e) => {
    if (e.key === "Escape" || (e.key === "Enter" && e.target === search && !e.isComposing)) {
      e.preventDefault();
      close(e.key === "Enter");
    }
  };
  search.oninput =
    mode.onchange =
    color.onchange =
      () => {
        limit = 150;
        update();
      };
  menu.onkeydown = onKey;
  menu.hidden = false;
  update();
  search.focus({ preventScroll: true });
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!menu.contains(event.target)) close();
    },
    { capture: true, signal: events.signal },
  );
  return () => close();
}
