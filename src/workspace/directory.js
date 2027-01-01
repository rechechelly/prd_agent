import { ui } from "../i18n.js";
import { fileGlyph } from "../icons";
import { contextTransfer } from "../../shared/assistant-context.mjs";
import { $, icon } from "../shared";

let previousClick;
const itemTransfer = "application/x-xuye-directory";
export function prependDirectoryFiles(folders, docs, files) {
  if (!files.length) return;
  const firstPosition = new Map();
  for (const item of [...folders, ...docs]) {
    const parent = item.parent || "";
    if (item.position < (firstPosition.get(parent) ?? 0)) firstPosition.set(parent, item.position);
  }
  // Assign from the end so a batch keeps its own order at the front of each parent.
  for (let i = files.length - 1; i >= 0; i--) {
    const file = files[i], parent = file.parent || "";
    file.position = (firstPosition.get(parent) ?? 0) - 1;
    firstPosition.set(parent, file.position);
  }
  for (const file of files) (file.type === "文件夹" ? folders : docs).push(file);
}

export function directoryIndex(folders, docs) {
  const entries = new Map(),
    groups = new Map();
  function add(type, item) {
    const entry = { type, item, key: item.id, title: item.title,
      parent: item.parent || "", position: item.position ?? Infinity };
    entries.set(entry.key, entry);
    if (!groups.has(entry.parent)) groups.set(entry.parent, []);
    groups.get(entry.parent).push(entry);
  }
  for (const item of folders) add("folder", item);
  for (const item of docs) add("doc", item);
  for (const group of groups.values())
    group.sort((a, b) => a.position - b.position);
  function ancestors(key) {
    const chain = [],
      seen = new Set();
    while (entries.has(key) && !seen.has(key)) {
      const entry = entries.get(key);
      seen.add(key);
      chain.push(entry);
      key = entry.parent;
    }
    return chain;
  }
  return { entries, groups, ancestors };
}
function insert(items, item, target, after) {
  const siblings = items.filter((sibling) => sibling !== item);
  const index = target
    ? siblings.indexOf(target) + Number(after)
    : siblings.length;
  siblings.splice(index, 0, item);
  return siblings;
}

export function renderDirectory(options) {
  const { index, view, selectDoc, quoteFile, createChild, remove, moved, renamed, selected } = options;
  const tree = $("tree");
  const label = $("sidebar").querySelector(".treelabel");
  const scroll = tree.scrollTop;
  tree.replaceChildren();
  let dragged;
  const clearDrop = () => {
    delete tree.dataset.drop;
    delete label.dataset.drop;
    tree
      .querySelectorAll("[data-drop]")
      .forEach((el) => delete el.dataset.drop);
  };
  function destination(source, target, place) {
    if (!source || source === target || source.item.pendingCreate || source.item.pendingDelete) return null;
    const parent = !target
      ? ""
      : place === "inside"
        ? target.key
        : target.parent;
    if (index.ancestors(parent).some((e) => e.key === source.key || e.item.pendingCreate || e.item.pendingDelete)) return null;
    return { parent, sibling: place === "inside" ? null : target };
  }
  function move(source, target, place) {
    const next = destination(source, target, place);
    if (!next) return;
    const peers = index.groups.get(next.parent) || [];
    insert(peers, source, next.sibling, place === "after").forEach((entry, i) =>
      Object.assign(entry.item, { parent: next.parent, position: i }),
    );
    if (next.parent) view.set(next.parent, true);
    moved(source.key);
  }
  function acceptDrop(el, target) {
    const position = (event) => {
      if (!target) return "inside";
      const bounds = el.getBoundingClientRect();
      const ratio = (event.clientY - bounds.top) / bounds.height;
      if (ratio >= 0.27 && ratio <= 0.73) return "inside";
      return ratio < 0.5 ? "before" : "after";
    };
    el.ondragover = (event) => {
      if (el === tree && event.target !== tree) return;
      const place = position(event);
      clearDrop();
      if (!destination(dragged, target, place)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      el.dataset.drop = place;
    };
    el.ondragleave = (event) => {
      if (!el.contains(event.relatedTarget)) delete el.dataset.drop;
    };
    el.ondrop = (event) => {
      if (!dragged || (el === tree && event.target !== tree)) return;
      event.preventDefault();
      clearDrop();
      if (event.dataTransfer.getData(itemTransfer) !== dragged?.key) return;
      move(dragged, target, position(event));
    };
  }
  function row(entry, depth, typeIcon, action, expanded) {
    const item = document.createElement("div");
    item.className = "tree-row";
    item.dataset.treeKey = entry.key;
    item.dataset.siblingGroup = entry.parent;
    const button = document.createElement("button");
    button.className = "node" + (selected(entry) ? " active" : "");
    button.style.paddingLeft = 8 + depth * 14 + "px";
    button.title = entry.title;
    button.innerHTML =
      (expanded === undefined
        ? ""
        : '<span class="chev">' + (expanded ? "▾" : "▸") + "</span>") +
      icon(typeIcon);
    const label = document.createElement("span");
    label.textContent = entry.title;
    button.append(label);
    const proposed = entry.item.pendingCreate || entry.item.pendingDelete;
    if (proposed) {
      item.dataset.change = entry.item.pendingCreate ? "create" : "delete";
      const badge = document.createElement("small");
      badge.className = "directoryChange";
      badge.textContent = ui(entry.item.pendingCreate ? "待新建" : "待删除");
      button.title += " · " + badge.textContent;
      button.append(badge);
    }
    const rename = () => {
      if (proposed) return;
      previousClick = null;
      if (item.querySelector("input")) return;
      const input = document.createElement("input");
      input.className = "node-name";
      input.setAttribute("aria-label", ui("重命名 ") + entry.title);
      input.value = entry.title;
      input.style.marginLeft = Math.min(8 + depth * 14, 50) + "px";
      item.append(input);
      item.classList.add("renaming");
      input.focus();
      input.select();
      const finish = (commit, focus) => {
        if (!input.isConnected) return;
        const name = input.value.trim();
        input.onblur = null;
        input.remove();
        item.classList.remove("renaming");
        if (commit && name && name !== entry.title) {
          entry.item.title = name;
          entry.title = label.textContent = button.title = name;
          del.title = del.ariaLabel = ui("删除 ") + name;
          plus.title = plus.ariaLabel = ui("在「") + name + ui("」下新建");
          if (quote) quote.title = quote.ariaLabel = ui("引用到当前对话：") + name;
          renamed(entry);
        }
        if (focus) button.focus({ preventScroll: true });
      };
      input.onblur = () => finish(true, false);
      input.onkeydown = (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        finish(e.key === "Enter", true);
      };
    };
    button.onclick = (e) => {
      if (e.target.closest(".chev")) {
        previousClick = null;
        return toggle(entry.key);
      }
      const now = performance.now();
      // Navigation redraws the tree, so the second click may land on a new DOM node.
      if (
        e.detail &&
        selected(entry) && previousClick?.key === entry.key &&
        now - previousClick.at < 380
      ) {
        previousClick = null;
        return rename();
      }
      previousClick = e.detail ? { key: entry.key, at: now } : null;
      action();
    };
    button.ondblclick = (e) => {
      e.preventDefault();
      rename();
    };
    if (expanded !== undefined)
      button.setAttribute("aria-expanded", String(expanded));
    button.dataset.node = entry.item.id;
    const ref = entry.type === "doc" ? { id: entry.item.id } : null;
    button.draggable = !proposed;
    button.ondragstart = (event) => {
      previousClick = null;
      dragged = entry;
      event.dataTransfer.setData(itemTransfer, entry.key);
      if (ref) event.dataTransfer.setData(contextTransfer, JSON.stringify(ref));
      event.dataTransfer.effectAllowed = ref ? "copyMove" : "move";
    };
    button.ondragend = () => {
      dragged = undefined;
      clearDrop();
    };
    const siblings = index.groups.get(entry.parent);
    button.onkeydown = (event) => {
      if (event.key === "F2") {
        event.preventDefault();
        rename();
        return;
      }
      if (
        expanded !== undefined &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight")
      ) {
        event.preventDefault();
        if ((event.key === "ArrowRight") !== expanded) toggle(entry.key);
        return;
      }
      if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key))
        return;
      event.preventDefault();
      const after = event.key === "ArrowDown";
      const next = siblings[siblings.indexOf(entry) + (after ? 1 : -1)];
      if (next) move(entry, next, after ? "after" : "before");
    };
    const del = document.createElement("button");
    del.className = "node-delete";
    del.type = "button";
    del.title = del.ariaLabel = ui("删除 ") + entry.title;
    del.innerHTML = icon("trash");
    del.onclick = () => remove(entry);
    const plus = document.createElement("button");
    plus.type = "button";
    plus.className = "node-add";
    plus.title = plus.ariaLabel = ui("在「") + entry.title + ui("」下新建");
    plus.innerHTML = icon("plus");
    plus.onclick = () => createChild(entry.key);
    item.append(button);
    if (!proposed) item.append(plus, del);
    let quote;
    if (ref && !proposed) {
      quote = document.createElement("button");
      quote.type = "button";
      quote.className = "node-quote";
      quote.title = quote.ariaLabel = ui("引用到当前对话：") + entry.title;
      quote.innerHTML = icon("quote");
      quote.onclick = () => quoteFile(ref);
      item.append(quote);
    }
    tree.append(item);
    acceptDrop(item, entry);
  }
  function toggle(key) {
    view.set(key, !view.expanded(key));
    renderDirectory(options);
    [...tree.querySelectorAll(".tree-row")]
      .find((row) => row.dataset.treeKey === key)
      ?.querySelector(".node")
      ?.focus({ preventScroll: true });
  }
  function branch(parent, depth) {
    for (const entry of index.groups.get(parent) || []) {
      const { type, key, item } = entry;
      const container = type === "folder";
      const hasChildren = index.groups.has(key);
      const glyph = container ? "folder" : fileGlyph(item.type);
      const activate = () => {
        if (container) view.set(key, true);
        selectDoc(item);
      };
      row(
        entry,
        depth,
        glyph,
        activate,
        hasChildren || container ? view.expanded(key) : undefined,
      );
      if (hasChildren && view.expanded(key)) branch(key, depth + 1);
    }
  }
  branch("", 0);
  acceptDrop(label, null);
  acceptDrop(tree, null);
  clearDrop();
  tree.scrollTop = scroll;
}
