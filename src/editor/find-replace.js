import "./find-replace.css";

export function searchShortcut(event) {
  if (event.isComposing || event.shiftKey || event.altKey || !(event.ctrlKey || event.metaKey)) return;
  return { f: "find", g: "replace" }[event.key.toLowerCase()];
}

export function occurrences(text, pattern) {
  return Array.from(text.matchAll(pattern), match => ({ from:match.index, to:match.index + match[0].length }));
}

export function fileSearch(after, adapter) {
  const panel = document.createElement("div");
  panel.className = "file-search";
  panel.setAttribute("role", "search");
  panel.hidden = true;
  panel.innerHTML = '<input type="search" aria-label="查找内容" placeholder="查找内容"><input aria-label="替换为" placeholder="替换为"><output aria-live="polite"></output>';
  const [query, replacement] = panel.querySelectorAll("input"), status = panel.querySelector("output");
  let mode, index = 0, hits = [];
  after.after(panel);
  function button(title, click) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = title; b.onclick = click;
    panel.append(b);
    return b;
  }
  function scan() {
    const pattern = new RegExp(query.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    hits = query.value ? adapter.matches(pattern, mode === "replace") : [];
    index = Math.min(index, Math.max(0, hits.length - 1));
  }
  function show() {
    status.textContent = hits.length ? (index + 1) + "/" + hits.length : query.value ? "无匹配" : "";
    previous.disabled = next.disabled = one.disabled = all.disabled = !hits.length;
    if (hits.length) adapter.reveal(hits[index]);
  }
  function step(direction) {
    scan();
    if (hits.length) index = (index + direction + hits.length) % hits.length;
    show();
  }
  function replace(every) {
    scan();
    if (!hits.length) return show();
    const chosen = every ? hits : [hits[index]];
    try {
      adapter.replace(chosen, replacement.value);
      scan();
      show();
      if (!hits.length || every) status.textContent = "已替换 " + chosen.length + " 处";
    } catch (error) { status.textContent = error.message; }
  }
  const previous = button("上一处", () => step(-1)), next = button("下一处", () => step(1));
  const one = button("替换此处", () => replace(false)), all = button("全部替换", () => replace(true));
  function close() { panel.hidden = true; hits = []; }
  button("关闭", () => { close(); adapter.focus(); });
  query.oninput = () => { index = 0; scan(); show(); };
  panel.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); close(); adapter.focus(); }
    if (e.key === "Enter" && (e.target === query || e.target === replacement)) {
      e.preventDefault();
      if (e.target === replacement) replace(false);
      else step(e.shiftKey ? -1 : 1);
    }
  };
  return {
    close,
    open(nextMode = "find") {
      mode = nextMode;
      panel.hidden = false;
      replacement.hidden = one.hidden = all.hidden = mode !== "replace";
      index = 0;
      scan(); show();
      query.focus({preventScroll:true}); query.select();
    },
  };
}
