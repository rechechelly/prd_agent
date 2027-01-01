import { ui } from "../i18n.js";
import { fileGlyph } from "../icons";
import { $, icon } from "../shared";

const normalize = text => text.normalize("NFKC").toLowerCase();
const batchSize = 60;

function inOrder(name, word) {
  let start = 0;
  for (const ch of word) {
    const pos = name.indexOf(ch, start);
    if (pos === -1) return false;
    start = pos + ch.length;
  }
  return true;
}

function matchingFiles(index, query) {
  const words = normalize(query).split(/\s+/);
  const key = words.join("");
  const exact = [], prefix = [], contains = [], partial = [];
  for (const entry of index.entries.values()) {
    if (entry.type !== "doc") continue;
    const name = normalize(entry.title).replace(/\s+/g, "");
    if (name === key) exact.push(entry);
    else if (name.startsWith(key)) prefix.push(entry);
    else if (name.includes(key)) contains.push(entry);
    else if (words.every(word => inOrder(name, word))) partial.push(entry);
  }
  return exact.concat(prefix, contains, partial);
}

export function installDirectorySearch(openFile) {
  const input = $("fileNameSearch"), clear = $("clearFileSearch");
  const results = $("directoryResults"), count = $("fileMatchCount"), tree = $("tree");
  let index, current, treeScroll = 0;

  function render(reset) {
    const query = input.value.trim();
    clear.hidden = !input.value;
    if (!index) return;
    if (!query && results.hidden) return;
    const scroll = reset ? 0 : results.scrollTop;
    const shown = reset ? 0 : results.childElementCount;
    if (results.hidden) treeScroll = tree.scrollTop;
    results.hidden = !query;
    results.replaceChildren();
    results.onscroll = null;
    if (!query) {
      count.value = "";
      tree.scrollTop = treeScroll;
      return;
    }
    const matches = matchingFiles(index, query);
    count.value = String(matches.length);
    if (!matches.length) {
      results.textContent = ui("未找到匹配的文件");
      return;
    }

    // Broad queries can match thousands of files. Build only the rows needed for scrolling.
    function appendUntil(end) {
      for (const entry of matches.slice(results.childElementCount, end)) {
        const path = index.ancestors(entry.parent).reverse().map(parent => parent.title).join(" / ");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "node" + (entry.item === current ? " active" : "");
        if (entry.item === current) button.setAttribute("aria-current", "page");
        button.title = path ? path + " / " + entry.title : entry.title;
        button.innerHTML = icon(fileGlyph(entry.item.type));
        if (entry.item.pendingCreate || entry.item.pendingDelete)
          button.dataset.change = entry.item.pendingCreate ? "create" : "delete";
        const label = document.createElement("span");
        label.textContent = (entry.item.pendingCreate ? "+ " : entry.item.pendingDelete ? "− " : "") + entry.title;
        if (path) {
          const parent = document.createElement("small");
          parent.textContent = path;
          label.append(parent);
        }
        button.append(label);
        button.onclick = () => openFile(entry.item);
        results.append(button);
      }
    }
    appendUntil(Math.max(batchSize, shown, Math.ceil(results.clientHeight / 33) + 1));
    results.scrollTop = scroll;
    results.onscroll = () => {
      if (results.childElementCount < matches.length &&
          results.scrollHeight - results.scrollTop - results.clientHeight < 300)
        appendUntil(results.childElementCount + batchSize);
    };
  }

  input.oninput = () => render(true);
  function clearSearch() {
    input.value = "";
    render(true);
    input.focus();
  }
  clear.onclick = clearSearch;
  $("directorySearch").onkeydown = results.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) {
      if (event.key === "Escape") event.stopPropagation();
      return;
    }
    if (event.key === "Escape" && input.value) {
      event.preventDefault();
      clearSearch();
    } else if (results.childElementCount && !event.altKey && !event.metaKey && !event.ctrlKey) {
      const row = results.contains(event.target) ? event.target : null;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        (row ? row.nextElementSibling : results.firstElementChild)?.focus();
      } else if (event.key === "ArrowUp" && row) {
        event.preventDefault();
        (row.previousElementSibling || input).focus();
      }
    }
  };
  return (nextIndex, file) => {
    index = nextIndex;
    current = file;
    render(false);
  };
}
