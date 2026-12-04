import { address, columnName, readAddress } from "./geometry";
import { control } from "./toolbar";

const compare = new Intl.Collator(undefined, { numeric: true }).compare;
const pageSize = 200;

export function filterMenu(menu, sheet, column, filters, value, apply) {
  if (!menu.hidden) {
    menu.hidden = true;
    return;
  }
  const name = columnName(column),
    distinct = new Set(),
    populated = new Set();
  for (const key of Object.keys(sheet.cells)) {
    const pos = readAddress(key);
    if (!pos.row) continue;
    populated.add(pos.row);
    if (pos.column === column) distinct.add(String(value(sheet.id, key) ?? ""));
  }
  for (const row of populated) {
    if (!sheet.cells[address(row, column)]) {
      distinct.add("");
      break;
    }
  }
  const values = [...distinct].sort(compare),
    selected = Object.hasOwn(filters, name) ? String(filters[name]) : null;
  const label = document.createElement("label"),
    list = document.createElement("select");
  label.textContent = "筛选 " + name + " 列";
  list.setAttribute("aria-label", name + " 列筛选值");
  menu.replaceChildren(label);
  function show(query) {
    const match = query.toLocaleLowerCase();
    const keep = selected == null ? -1 : values.indexOf(selected);
    const indexes = [];
    for (let i = 0; i < values.length && indexes.length < pageSize; i++)
      if (values[i].toLocaleLowerCase().includes(match)) indexes.push(i);
    if (keep !== -1 && !indexes.includes(keep)) indexes.unshift(keep);
    list.replaceChildren(
      new Option("全部值", ""),
      ...indexes.map((i) => new Option(values[i] || "（空白）", String(i + 1))),
    );
    list.value = keep === -1 ? "" : String(keep + 1);
  }
  let focus = list;
  if (values.length > pageSize) {
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "查找筛选值";
    search.setAttribute("aria-label", "查找筛选值");
    search.oninput = () => show(search.value);
    label.append(search);
    focus = search;
  }
  label.append(list);
  show("");
  control(
    menu,
    "应用筛选",
    () => {
      const next = { ...filters };
      if (list.value) next[name] = values[Number(list.value) - 1];
      else delete next[name];
      menu.hidden = true;
      apply(next);
    },
    null,
    "应用",
  );
  menu.hidden = false;
  focus.focus();
}
