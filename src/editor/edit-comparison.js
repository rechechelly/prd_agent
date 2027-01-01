import { reviewButtons } from "./review-actions";
import { diffArrays } from "diff";
import DOMPurify from "dompurify";
import { mergeRegions } from "./review-merge";

// Keep the grid rectangular when a user accepts only part of a document proposal.
function tableShape(table) {
  return Array.from(table.rows, row => row.parentElement.localName + ":" +
    Array.from(row.cells, cell => cell.rowSpan + "x" + cell.colSpan).join(",")).join(";");
}

function simpleColumnCount(table) {
  const rows = Array.from(table.rows), width = rows[0]?.cells.length;
  return width && rows.every(row => row.cells.length === width &&
    Array.from(row.cells).every(cell => cell.colSpan === 1 && cell.rowSpan === 1)) ? width : 0;
}

// Apply the same ordered edit list to either the review surface or a clean document.
export function planEdits(base, proposal, current) {
  const parse = (html) =>
    new DOMParser().parseFromString(DOMPurify.sanitize(html), "text/html");
  const before = parse(base),
    after = parse(proposal);
  let count = 0;
  const conflicts = new Set();
  const key = (n) => n.outerHTML ?? n.nodeType + ":" + n.nodeValue;
  const shell = (n) => n.cloneNode(false).outerHTML;
  const copy = (n) => (parent) => parent.append(n.cloneNode(true));
  function mark(parent, node, kind, id) {
    const el =
      node.nodeType === 1
        ? node.cloneNode(true)
        : document.createElement("span");
    if (node.nodeType !== 1) el.textContent = node.textContent;
    el.dataset.inlineDelta = kind;
    el.dataset.inlineChange = id;
    parent.append(el);
  }
  function replacement(oldNodes, newNodes, conflict = false) {
    const id = count++;
    if (conflict) conflicts.add(id);
    return (parent, choice) => {
      const mode = choice(id);
      if (mode === "review") {
        oldNodes.forEach((n) => mark(parent, n, "remove", id));
        newNodes.forEach((n) => mark(parent, n, "add", id));
      } else
        (mode === "keep" ? newNodes : oldNodes).forEach((n) => copy(n)(parent));
    };
  }
  const tokens = (value) =>
    value.match(/\d+(?:[.,]\d+)*|[A-Za-z_][A-Za-z_0-9]*|[\s\S]/gu) || [];
  function textEdit(a, b) {
    const parts = diffArrays(tokens(a.data), tokens(b.data), {
      maxEditLength: 180,
    });
    if (!parts) return replacement([a], [b]);
    // Nearby character substitutions form one phrase. Distinct phrases can be kept separately.
    const ops = [];
    let group = [];
    function flush() {
      if (!group.length) return;
      const changes = group;
      group = [];
      const id = count++;
      ops.push((parent, choice) => {
        const mode = choice(id);
        for (const part of changes) {
          const text = part.value.join("");
          if (!part.added && !part.removed) parent.append(text);
          else if (mode === "review")
            mark(
              parent,
              document.createTextNode(text),
              part.added ? "add" : "remove",
              id,
            );
          else if ((mode === "keep") === !!part.added) parent.append(text);
        }
      });
    }
    parts.forEach((p, i) => {
      if (
        !p.added &&
        !p.removed &&
        (i === 0 || i === parts.length - 1 || p.value.join("").length >= 4)
      ) {
        flush();
        ops.push((parent) => parent.append(p.value.join("")));
      } else group.push(p);
    });
    flush();
    return (parent, choice) => ops.forEach((op) => op(parent, choice));
  }
  function pair(a, b) {
    if (a.nodeType === 3 && b.nodeType === 3) return textEdit(a, b);
    if (
      a.nodeType !== 1 ||
      b.nodeType !== 1 ||
      shell(a) !== shell(b) ||
      !a.childNodes.length ||
      !b.childNodes.length
    )
      return replacement([a], [b]);
    if (a.localName === "table" && tableShape(a) !== tableShape(b)) {
      if (!simpleColumnCount(a) || !simpleColumnCount(b)) return replacement([a], [b]);
      // Show individual row/cell differences but accept the rectangular structure atomically.
      const id = count, children = align(a, b);
      count = id + 1;
      return (parent, choice) => {
        const mode = choice(id);
        if (mode !== "review") return copy(mode === "keep" ? b : a)(parent);
        const table = b.cloneNode(false);
        children.forEach(op => op(table, () => "review"));
        for (const element of table.querySelectorAll("[data-inline-change]")) element.dataset.inlineChange = id;
        parent.append(table);
      };
    }
    const children = align(a, b);
    return (parent, choice) => {
      const el = b.cloneNode(false);
      children.forEach((op) => op(el, choice));
      parent.append(el);
    };
  }
  function align(a, b) {
    const left = [...a.childNodes],
      right = [...b.childNodes];
    const chunks = diffArrays(left.map(key), right.map(key), {
      maxEditLength: 400,
    });
    if (!chunks) return [replacement(left, right)];
    let l = 0,
      r = 0,
      removed = [],
      added = [];
    const ops = [];
    function flush() {
      if (!removed.length && !added.length) return;
      const n = Math.min(removed.length, added.length);
      for (let i = 0; i < n; i++) ops.push(pair(removed[i], added[i]));
      if (removed.length !== added.length)
        ops.push(replacement(removed.slice(n), added.slice(n)));
      removed = [];
      added = [];
    }
    for (const part of chunks) {
      if (part.removed) {
        removed.push(...left.slice(l, l + part.count));
        l += part.count;
      } else if (part.added) {
        added.push(...right.slice(r, r + part.count));
        r += part.count;
      } else {
        flush();
        for (let i = 0; i < part.count; i++) ops.push(copy(right[r + i]));
        l += part.count;
        r += part.count;
      }
    }
    flush();
    return ops;
  }
  function same(left, right, key) {
    return left.length === right.length && left.every((item, i) => key(item) === key(right[i]));
  }
  function mergeText(base, live, agent) {
    const ops = mergeRegions(tokens(base.data), tokens(live.data), tokens(agent.data), t => t).map(region => {
      const text = (region.unchanged ?? region.current).join("");
      if (region.unchanged || region.proposal.join("") === text || region.base.join("") === region.proposal.join(""))
        return parent => parent.append(text);
      const nodes = value => value ? [document.createTextNode(value)] : [];
      return replacement(nodes(text), nodes(region.proposal.join("")), text !== region.base.join(""));
    });
    return (parent, choice) => ops.forEach(op => op(parent, choice));
  }
  function mergeNode(base, live, agent) {
    if (key(base) === key(agent) || key(live) === key(agent)) return copy(live);
    if (key(base) === key(live)) return pair(live, agent);
    if ([base, live, agent].every(n => n.nodeType === 3)) return mergeText(base, live, agent);
    if (base.nodeType !== 1 || base.tagName !== live.tagName || base.tagName !== agent.tagName)
      return replacement([live], [agent], true);
    if (base.localName === "table" && (tableShape(base) !== tableShape(live) || tableShape(base) !== tableShape(agent))) {
      // Whole rows in a simple grid can be reviewed independently. A changed span
      // or column count must keep its corresponding cells together.
      const width = simpleColumnCount(base);
      if (!width || simpleColumnCount(live) !== width || simpleColumnCount(agent) !== width)
        return replacement([live], [agent], true);
    }
    const merged = live.cloneNode(false);
    let attrConflict = false;
    for (const name of new Set([...base.getAttributeNames(), ...agent.getAttributeNames()])) {
      const old = base.getAttribute(name), next = agent.getAttribute(name), value = live.getAttribute(name);
      if (old === next || value === next) continue;
      if (old !== value) attrConflict = true;
      if (next === null) merged.removeAttribute(name);
      else merged.setAttribute(name, next);
    }
    const attrs = shell(merged) === shell(live) ? null : count++;
    if (attrConflict) conflicts.add(attrs);
    const children = mergeNodes(base, live, agent);
    return (parent, choice) => {
      const mode = attrs == null ? null : choice(attrs);
      const el = (mode === "undo" ? live : merged).cloneNode(false);
      children.forEach(op => op(el, choice));
      if (mode === "review") {
        el.dataset.inlineDelta = "add";
        el.dataset.inlineChange = attrs;
      }
      parent.append(el);
    };
  }
  function mergeNodes(base, live, agent) {
    return mergeRegions([...base.childNodes], [...live.childNodes], [...agent.childNodes], key).flatMap(region => {
      if (region.unchanged) return region.unchanged.map(copy);
      const { base, current, proposal } = region;
      if (same(base, proposal, key) || same(current, proposal, key)) return current.map(copy);
      if (same(base, current, key)) {
        const n = Math.min(current.length, proposal.length);
        const ops = current.slice(0, n).map((node, i) => pair(node, proposal[i]));
        if (current.length !== proposal.length) ops.push(replacement(current.slice(n), proposal.slice(n)));
        return ops;
      }
      if (base.length === current.length && base.length === proposal.length)
        return base.map((node, i) => mergeNode(node, current[i], proposal[i]));
      return [replacement(current, proposal, true)];
    });
  }
  const live = current === undefined ? null : parse(current);
  // Reserve our preview attributes for review markup, including when reopening imported HTML.
  for (const doc of [before, after, live].filter(Boolean))
    for (const el of doc.querySelectorAll(
      "[data-inline-change],[data-inline-delta]",
    )) {
      el.removeAttribute("data-inline-change");
      el.removeAttribute("data-inline-delta");
    }
  const ops = live ? mergeNodes(before.body, live.body, after.body) : align(before.body, after.body);
  function build(choice) {
    const doc = before.implementation.createHTMLDocument();
    for (const op of ops) op(doc.body, choice);
    return doc;
  }
  return {
    count, conflicts,
    preview: (choices) => build((id) => choices[id] || "review"),
    content: (choice) => build(choice).body.innerHTML,
  };
}

export function wireEdits(root, decide, focusIndex, conflicts) {
  const groups = new Map();
  for (const el of root.querySelectorAll("[data-inline-change]"))
    groups.set(Number(el.dataset.inlineChange), el);
  for (const [id, el] of groups) {
    const conflict = conflicts?.has(id);
    const buttons = reviewButtons(keep => decide(id, keep), conflict);
    // Keep controls outside links and inside valid table/list containers.
    if (el.matches("tr,thead,tbody,tfoot,ul,ol,table")) {
      (
        el.querySelector("td:last-child,th:last-child,li:last-child") || el
      ).append(buttons);
    } else if (el.matches("td,th,li")) el.append(buttons);
    else {
      const line = el.closest("p,h1,h2,h3,h4,h5,h6,td,th,li,figcaption,pre");
      if (
        line &&
        line !== root &&
        line !== el &&
        [...line.querySelectorAll("[data-inline-change]")].every(
          (n) => Number(n.dataset.inlineChange) === id,
        )
      ) {
        buttons.classList.add("end-of-edit");
        line.append(buttons);
      } else (el.closest("a") || el).after(buttons);
    }
  }
  if (focusIndex != null)
    ([...groups].find(([id]) => id >= focusIndex) ||
      [...groups].at(-1))?.[1].scrollIntoView({ block: "center" });
}
