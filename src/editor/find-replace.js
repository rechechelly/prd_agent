import { ui } from "../i18n.js";
import "./find-replace.css";

export function searchShortcut(event) {
  if (event.isComposing || event.shiftKey || event.altKey || !(event.ctrlKey || event.metaKey)) return;
  return { f: "find", g: "replace" }[event.key.toLowerCase()];
}

export function occurrences(text, pattern) {
  return Array.from(text.matchAll(pattern), match => ({ from:match.index, to:match.index + match[0].length }));
}

export function fileSearch(anchor, adapter) {
  const host = document.createElement("div");
  host.className = "file-search-anchor";
  const panel = document.createElement("section");
  panel.className = "file-search";
  panel.setAttribute("role", "search");
  panel.setAttribute("aria-label", ui("文件查找与替换"));
  panel.hidden = true;
  panel.innerHTML = `
    <div class="file-search-head">
      <div role="tablist" aria-label="${ui("操作")}">
        <button type="button" role="tab" data-mode="find">${ui("查找")}</button>
        <button type="button" role="tab" data-mode="replace">${ui("替换")}</button>
      </div>
      <button type="button" class="file-search-close" aria-label="${ui("关闭查找与替换")}" title="${ui("关闭（Esc）")}">×</button>
    </div>
    <div class="file-search-body" role="tabpanel">
      <label>${ui("查找")}<span class="file-search-field"><input type="search" aria-label="${ui("查找内容")}" placeholder="${ui("输入查找内容")}" autocomplete="off" spellcheck="false"><output aria-label="${ui("当前匹配与总数")}" aria-live="polite"></output></span></label>
      <label class="file-search-replacement">${ui("替换为")}<input aria-label="${ui("替换为")}" placeholder="${ui("输入替换内容")}" autocomplete="off" spellcheck="false"></label>
      <div class="file-search-actions">
        <button type="button" data-action="all">${ui("全部替换")}</button><button type="button" data-action="one">${ui("替换")}</button>
        <button type="button" data-action="previous">${ui("上一处")}</button><button type="button" data-action="next">${ui("下一处")}</button>
      </div>
      <div class="file-search-feedback" role="status" hidden></div>
    </div>`;
  host.append(panel);
  anchor.after(host);

  const [query, replacement] = panel.querySelectorAll("input");
  const [findTab, replaceTab] = panel.querySelectorAll('[role="tab"]');
  const [all, one, previous, next] = panel.querySelectorAll("[data-action]");
  const count = panel.querySelector("output"), feedback = panel.querySelector('[role="status"]');
  const body = panel.querySelector('[role="tabpanel"]');
  body.id = "search-" + crypto.randomUUID();
  for (const tab of [findTab, replaceTab]) {
    tab.id = body.id + "-" + tab.dataset.mode;
    tab.setAttribute("aria-controls", body.id);
    tab.onclick = () => open(tab.dataset.mode);
  }
  let editing = false, replacing = false, index = 0, hits = [], frame;
  function pattern() {
    return new RegExp(query.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  }
  function scan() {
    hits = query.value ? adapter.matches(pattern(), editing) : [];
    index = Math.min(index, Math.max(0, hits.length - 1));
  }
  function message(text = "") {
    feedback.textContent = text;
    feedback.hidden = !text;
  }
  function show(reveal) {
    count.textContent = (hits.length ? index + 1 : 0) + " / " + hits.length;
    previous.disabled = next.disabled = one.disabled = all.disabled = !hits.length;
    adapter.highlight?.(hits, hits.length ? index : -1);
    if (!reveal) return;
    cancelAnimationFrame(frame);
    panel.style.translate = "";
    if (!hits.length) return;
    const target = adapter.reveal(hits[index], panel.getBoundingClientRect());
    if (!target) return;
    // A match in the first visible row may have no scroll space above it.
    frame = requestAnimationFrame(() => {
      const item = typeof target === "function" ? target() : target;
      const rect = item?.getBoundingClientRect?.() ?? item;
      const card = panel.getBoundingClientRect();
      if (!rect || rect.right <= card.left || rect.left >= card.right ||
          rect.bottom <= card.top || rect.top >= card.bottom) return;
      const dy = rect.bottom + 8 - card.top;
      if (card.bottom + dy <= Math.min(innerHeight, host.parentElement.getBoundingClientRect().bottom)) {
        panel.style.translate = "0 " + dy + "px";
      } else {
        const dx = rect.left - 8 - card.right;
        if (card.left + dx >= host.getBoundingClientRect().left) panel.style.translate = dx + "px 0";
      }
    });
  }
  function refresh() {
    if (panel.hidden || replacing) return;
    scan();
    message();
    show(false);
  }
  function step(direction) {
    scan();
    if (hits.length) index = (index + direction + hits.length) % hits.length;
    message();
    show(true);
  }
  function replace(every) {
    if (!editing || adapter.readOnly) return;
    scan();
    if (!hits.length) return show(false);
    const replacedIndex = index, chosen = every ? hits : [hits[index]];
    replacing = true;
    try {
      adapter.replace(chosen, replacement.value);
      scan();
      if (!every && hits.length) index = (replacedIndex + occurrences(replacement.value, pattern()).length) % hits.length;
      message(every || !hits.length ? ui("已替换 ") + chosen.length + ui(" 处") : "");
      show(true);
    } catch (error) { message(error.message); }
    finally { replacing = false; }
  }
  function close() {
    if (panel.hidden) return;
    cancelAnimationFrame(frame);
    panel.hidden = true;
    hits = [];
    adapter.highlight?.([], -1);
  }
  function dismiss() {
    const current = hits[index];
    close();
    adapter.focus(current);
  }
  function open(mode = "find") {
    const wasClosed = panel.hidden;
    editing = mode === "replace" && !adapter.readOnly;
    if (wasClosed) index = 0;
    panel.hidden = false;
    replaceTab.hidden = !!adapter.readOnly;
    for (const tab of [findTab, replaceTab]) {
      const selected = editing === (tab === replaceTab);
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) body.setAttribute("aria-labelledby", tab.id);
    }
    replacement.closest("label").hidden = one.hidden = all.hidden = !editing;
    query.focus({preventScroll:true});
    query.select();
    scan(); message(); show(true);
  }
  previous.onclick = () => step(-1);
  next.onclick = () => step(1);
  one.onclick = () => replace(false);
  all.onclick = () => replace(true);
  panel.querySelector(".file-search-close").onclick = dismiss;
  query.oninput = () => { index = 0; scan(); message(); show(true); };
  panel.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation(); dismiss();
    } else if (e.key === "Enter" && (e.target === query || e.target === replacement)) {
      e.preventDefault();
      if (e.target === replacement) replace(false);
      else step(e.shiftKey ? -1 : 1);
    } else if (e.target.matches('[role="tab"]') && !adapter.readOnly && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      const tab = editing ? findTab : replaceTab;
      open(tab.dataset.mode);
      tab.focus();
    }
  };
  return { open, close, refresh, get isOpen() { return !panel.hidden; } };
}
