import { isDeepStrictEqual } from "node:util";
import { validateDrawing } from "../../shared/canvas-model.mjs";
import { effectiveCanvas } from "./canvas-tools.mjs";

export function canvasSource(node) {
  return JSON.stringify({
    type: "excalidraw", version: 2, source: "PaperSail",
    elements: [...effectiveCanvas(node).values()], appState: {}, files: node.files ?? {},
  }, null, 2);
}

// Keep the native objects in the file. Only convert changed elements to the
// existing review representation. Bound captions belong to their owner.
function labels(elements) {
  const result = new Map();
  for (const e of elements) {
    if (e.type === "text" && e.containerId) result.set(e.containerId, e);
  }
  return result;
}
const fields = ["x", "y", "width", "height", "fontSize", "points"];
const ignored = new Set(["version","versionNonce","updated","index","seed","boundElements"]);
const editable = new Set([...fields, "text", "originalText", "fill", "backgroundColor", "stroke", "strokeColor",
  "from", "to", "startBinding", "endBinding"]);
function props(item, captions, previous) {
  const label = captions.get(item.id);
  const text = item.text ?? (label?.text !== previous?.text ? label?.text : label?.originalText ?? label?.text);
  return {
    ...Object.fromEntries(fields.map(k => [k, item[k]])),
    text: item.type === "text" && item.originalText !== undefined && item.text === previous?.text
      ? item.originalText : text,
    fontSize: item.fontSize ?? label?.fontSize,
    fill: item.fill ?? item.backgroundColor, stroke: item.stroke ?? item.strokeColor,
    from: item.from ?? item.startBinding?.elementId, to: item.to ?? item.endBinding?.elementId,
  };
}
export function readWorkingCanvas(text, node) {
  const source = JSON.parse(text);
  if (!source || (source.type !== undefined && source.type !== "excalidraw") ||
      (source.version !== undefined && source.version !== 2) || !Array.isArray(source.elements))
    throw Error('Expected an Excalidraw JSON object with an "elements" array.');
  if (!isDeepStrictEqual(source.files ?? {}, node?.files ?? {}))
    throw Error("Preserve existing Excalidraw image files. The review only supports element changes.");
  const scene = (node?.scene ?? []).filter(e => !e.isDeleted);
  const original = new Map(scene.map(e => [e.id, e]));
  const next = new Map(), seen = new Set();
  for (const [index, e] of source.elements.entries()) {
    if (!e || typeof e.id !== "string" || !e.id || seen.has(e.id) || typeof e.type !== "string")
      throw Error("elements[" + index + "] needs a unique id and a type.");
    seen.add(e.id);
    if (!e.isDeleted) next.set(e.id, e);
  }
  const before = labels(scene), after = labels(next.values());
  const checkedOut = effectiveCanvas(node ?? {});
  const checkedLabels = labels(checkedOut.values());
  const elements = [], remove = [];
  for (const e of scene) if (!e.containerId && !next.has(e.id)) remove.push(e.id);
  for (const e of next.values()) {
    const old = original.get(e.id);
    if (old) {
      const unknown = Object.keys({...old,...e}).find(k => !ignored.has(k) && !editable.has(k) && !isDeepStrictEqual(old[k],e[k]));
      if (unknown) throw Error("Unsupported canvas change at " + e.id + "." + unknown + ". Keep this field unchanged.");
    }
    if (e.containerId && e.type === "text") {
      if (!next.has(e.containerId)) throw Error("Unbound caption " + e.id + ": missing container " + e.containerId);
      if (after.get(e.containerId) !== e) throw Error("Use one caption per container: " + e.containerId);
      if (!e.text && !e.originalText) throw Error("Missing caption text at " + e.id);
      continue;
    }
    if (old && isDeepStrictEqual(e, old) && isDeepStrictEqual(before.get(e.id), after.get(e.id))) continue;
    const prev = old && props(old, before, before.get(e.id) ?? old);
    // Excalidraw stores both originalText and wrapped text. Determine which
    // one the worker edited relative to the checkout, then diff against base.
    const values = props(e, after, checkedLabels.get(e.id) ?? checkedOut.get(e.id));
    if (before.has(e.id) && !after.has(e.id) && e.text === undefined) values.text = "";
    const change = {id:e.id, type:e.type};
    for (const [k,v] of Object.entries(values)) {
      if (v === undefined || isDeepStrictEqual(v, prev?.[k])) continue;
      if (k === "fill" && v === "transparent" && !old) continue;
      change[k] = v;
    }
    if (change.from !== undefined || change.to !== undefined) {
      change.from = values.from;
      change.to = values.to;
    }
    if (old && Object.keys(change).length === 2) continue;
    if (change.width <= 0 || change.height <= 0 ||
        (!old && !(change.from && change.to) && (change.width === undefined || change.height === undefined)))
      throw Error("Element " + e.id + " needs positive width and height, including arrows.");
    elements.push(change);
  }
  const drawing = elements.length || remove.length ? validateDrawing({elements, remove}, scene) : undefined;
  return { drawing, report: { edited: elements.length, removed: remove.length } };
}
