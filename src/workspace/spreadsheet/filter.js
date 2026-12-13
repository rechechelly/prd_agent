import { ui } from "../../i18n.js";
import { optionPicker } from "./option-picker";
import { keywordMatch, rowFilter } from "../../../shared/workbook-filters.mjs";
import { columnName } from "./geometry";
import { control } from "./toolbar";

export function filterMenu(menu, sheet, column, filters, geo, value, display, actions) {
  const name = columnName(column),
    stored = filters[name];
  const rule = stored && typeof stored === "object" ? stored : {};
  const savedRowFilter = stored != null && (typeof stored !== "object" || rule.hiddenRows)
    ? rowFilter(sheet, { [name]: stored }, value, display) : null;
  const selected = new Set(savedRowFilter ? [] : rule.values);
  let exclude = !savedRowFilter && (rule.values == null || !!rule.exclude), changed = false;
  const other = { ...filters };
  delete other[name];
  const accepts = rowFilter(sheet, other, value, display),
    counts = new Map(),
    colors = new Set();
  for (const r of geo.dataRows) {
    if (r < geo.filterHeaderRow || r > geo.filterLastRow || geo.hiddenRows.has(r) || !accepts(r)) continue;
    const key = name + (r + 1),
      text = display(key);
    if (savedRowFilter?.(r)) selected.add(text);
    counts.set(text, (counts.get(text) || 0) + 1);
    colors.add(sheet.cells[key]?.style?.background || "");
  }
  const ordered = [...counts.keys()].sort(
    (a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b, "zh-CN"),
  );
  const search = document.createElement("input"), list = document.createElement("div");
  const tools = document.createElement("div"),
    footer = document.createElement("div"),
    summary = document.createElement("output");
  const bulk = document.createElement("div");
  const all = document.createElement("input"), allRow = document.createElement("label"),
    items = document.createElement("div");
  let limit = 150,
    visible = [];
  const events = new AbortController();
  menu.classList.add("ss-filter-panel");
  menu.setAttribute("aria-label", name + ui(" 列筛选"));
  if (actions.sort) {
    for (const [key, label] of [
      ["asc", ui("升序")],
      ["desc", ui("降序")],
    ])
      control(tools, label, () => {
        close();
        actions.sort(key);
      });
  }
  const mode = optionPicker(tools, ui("文本匹配方式"), [
    ["contains", ui("包含")], ["equals", ui("等于")], ["starts", ui("开头是")], ["ends", ui("结尾是")],
  ], searchChanged, { initial: rule.mode });
  if (rule.color != null) colors.add(rule.color);
  const color = optionPicker(tools, ui("按填充颜色筛选"),
    [["*", ui("全部颜色")], ...Array.from(colors, c => [c, c || ui("无填充")])],
    searchChanged, { initial: rule.color });
  search.type = "search";
  search.setAttribute("aria-label", name + ui(" 列关键词"));
  search.placeholder = ui("搜索，多个关键词用 + 分隔");
  search.value = rule.query || "";
  list.className = "ss-filter-values";
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", ui("筛选值"));
  all.type = "checkbox";
  allRow.append(all, ui("全选"));
  list.append(allRow, items);
  const checked = (t) => selected.has(t) !== exclude;
  const allMatchingChecked = () => visible.length > 0 && visible.every(checked);
  function filtersForDraft() {
    if (!changed) return filters;
    const draft = {};
    if (search.value.trim()) {
      draft.query = search.value.trim();
      draft.mode = mode.value;
    }
    if (!allMatchingChecked() && (!exclude || selected.size)) {
      draft.values = [...selected];
      draft.exclude = exclude;
    }
    if (color.value !== "*") draft.color = color.value;
    return Object.keys(draft).length ? { ...other, [name]: draft } : other;
  }
  function setChecked(t, on) {
    changed = true;
    if (on !== exclude) selected.add(t);
    else selected.delete(t);
  }
  function syncAll() {
    all.disabled = visible.length === 0;
    all.checked = allMatchingChecked();
    all.indeterminate = !all.checked && visible.some(checked);
  }
  function update() {
    const match = keywordMatch(search.value, mode.value);
    visible = ordered.filter(match);
    syncAll();
    items.replaceChildren();
    for (const t of visible.slice(0, limit)) {
      const item = document.createElement("label"),
        check = document.createElement("input");
      check.type = "checkbox";
      check.checked = checked(t);
      check.setAttribute("aria-label", t || ui("（空白）"));
      check.onchange = () => {
        setChecked(t, check.checked);
        syncAll();
      };
      item.append(check, document.createTextNode((t || ui("（空白）")) + " (" + counts.get(t) + ")"));
      items.append(item);
    }
    if (visible.length > limit)
      control(items, ui("显示更多"), () => {
        limit += 150;
        update();
      });
    summary.textContent = visible.length + ui(" 个匹配值");
    actions.position();
  }
  function close(save = false) {
    events.abort();
    menu.hidden = true;
    menu.classList.remove("ss-filter-panel");
    actions.finish(save ? filtersForDraft() : null);
  }
  all.onchange = () => {
    for (const t of visible) setChecked(t, all.checked);
    update();
  };
  control(bulk, ui("反选"), () => {
    for (const t of visible) setChecked(t, !checked(t));
    update();
  });
  control(bulk, ui("清除此列筛选"), () => {
    changed = true;
    selected.clear();
    exclude = true;
    search.value = "";
    mode.value = "contains";
    color.value = "*";
    update();
  });
  bulk.append(summary);
  control(footer, ui("取消"), () => close());
  control(footer, ui("确定"), () => close(true));
  menu.replaceChildren(tools, search, bulk, list, footer);
  const onKey = (e) => {
    if (e.key === "Escape" || (e.key === "Enter" && e.target === search && !e.isComposing)) {
      e.preventDefault();
      close(e.key === "Enter");
    }
  };
  function searchChanged() {
    changed = true;
    limit = 150;
    update();
  }
  search.oninput = searchChanged;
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
