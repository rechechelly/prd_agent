import { ui } from "../i18n.js";
import {
  CaptureUpdateAction, FONT_FAMILY, convertToExcalidrawElements, getCommonBounds,
  newElementWith, restoreElements, sceneCoordsToViewportCoords,
} from "@excalidraw/excalidraw";
import { occurrences } from "../editor/find-replace";

const families = new Map(Object.entries(FONT_FAMILY).map(([name, id]) => [id, name]));
const metrics = document.createElement("canvas").getContext("2d");

// Search the unwrapped string, but paint in the lines laid out by Excalidraw.
function lineLayout(element, source) {
  const family = families.get(element.fontFamily) || "Helvetica";
  const fallback = element.fontFamily === FONT_FAMILY.Excalifont ? '"Xiaolai", ' : "";
  metrics.font = element.fontSize + 'px "' + family + '", ' + fallback + '"Segoe UI Emoji"';
  const height = element.fontSize * element.lineHeight;
  let cursor = 0;
  return element.text.split("\n").map((line, row) => {
    const from = source.indexOf(line, cursor);
    if (from < 0) return null;
    cursor = from + line.length;
    if (source[cursor] === "\n") cursor++;
    const space = element.width - metrics.measureText(line).width;
    const x = element.textAlign === "center" ? space / 2 : element.textAlign === "right" ? space : 0;
    return { line, from, to: from + line.length, x, y: row * height, height };
  }).filter(Boolean);
}

function matchRectangles(lines, from, to) {
  const rectangles = [];
  for (const part of lines) {
    const start = Math.max(part.from, from), end = Math.min(part.to, to);
    if (end <= start) continue;
    const before = metrics.measureText(part.line.slice(0, start - part.from)).width;
    const after = metrics.measureText(part.line.slice(0, end - part.from)).width;
    rectangles.push({ offsetX: part.x + before, offsetY: part.y, width: after - before, height: part.height });
  }
  return rectangles;
}

function reveal(api, {id, matchedLines}, panel) {
  const element = api.getSceneElements().find(e => e.id === id);
  if (!element || !matchedLines.length) return;
  const state = api.getAppState();
  const zoom = Math.max(state.zoom.value, Math.min(1, 14 / element.fontSize));
  const elements = new Map(api.getSceneElements().map(e => [e.id, e]));
  const [x1, y1, x2, y2] = getCommonBounds([element], elements);
  const line = matchedLines[0];
  const dx = line.offsetX + line.width / 2 - element.width / 2;
  const dy = line.offsetY + line.height / 2 - element.height / 2;
  const cos = Math.cos(element.angle), sin = Math.sin(element.angle);
  const sceneX = (x1 + x2) / 2 + dx * cos - dy * sin;
  const sceneY = (y1 + y2) / 2 + dx * sin + dy * cos;
  const bottom = state.offsetTop + state.height - 36;
  const right = state.offsetLeft + state.width - 16;
  const top = state.offsetTop + Math.min(70, state.height / 3), left = state.offsetLeft + 16;
  const w = (Math.abs(cos * line.width) + Math.abs(sin * line.height)) * zoom / 2;
  const h = (Math.abs(sin * line.width) + Math.abs(cos * line.height)) * zoom / 2;
  const targetRect = () => {
    const {x, y} = sceneCoordsToViewportCoords({ sceneX, sceneY }, api.getAppState());
    return new DOMRect(x - w, y - h, 2 * w, 2 * h);
  };
  const rect = targetRect();
  const covered = panel && rect.right > panel.left && rect.left < panel.right &&
    rect.bottom > panel.top && rect.top < panel.bottom;
  if (zoom === state.zoom.value && !covered && rect.left >= left && rect.right <= right &&
      rect.top >= top && rect.bottom <= bottom) return targetRect;
  const usableTop = panel ? Math.min(bottom, Math.max(top, panel.bottom + 8)) : top;
  api.updateScene({ appState: {
    zoom: { value: zoom },
    scrollX: state.width / (2 * zoom) - sceneX,
    scrollY: ((usableTop + bottom) / 2 - state.offsetTop) / zoom - sceneY,
  }, captureUpdate: CaptureUpdateAction.NEVER });
  return targetRect;
}

function replaceText(api, hits, replacement) {
  const elements = api.getSceneElementsIncludingDeleted();
  const byId = new Map(elements.map(e => [e.id, e]));
  const edited = new Map();
  for (const hit of hits) {
    const ranges = edited.get(hit.id) || [];
    ranges.push(hit);
    edited.set(hit.id, ranges);
  }
  for (const [id, ranges] of edited) {
    const el = byId.get(id), parent = byId.get(el.containerId);
    let text = el.originalText ?? el.text;
    for (const {from, to} of ranges.reverse()) text = text.slice(0, from) + replacement + text.slice(to);
    if (text === (el.originalText ?? el.text)) continue;
    if (!text) {
      byId.set(id, newElementWith(el, { isDeleted: true }));
      if (parent) byId.set(parent.id, newElementWith(parent, {
        boundElements: (parent.boundElements || []).filter(binding => binding.id !== id),
      }));
      continue;
    }
    let layout;
    if (parent) {
      const [shape, label] = convertToExcalidrawElements([{
        ...parent, boundElements: [], label: { ...el, text, originalText: text },
      }], { regenerateIds: false });
      layout = label;
      byId.set(parent.id, newElementWith(parent, { width: shape.width, height: shape.height }));
    } else {
      [layout] = restoreElements([{ ...el, text, originalText: text }], null,
        { repairBindings: true, refreshDimensions: true });
    }
    const { x, y, width, height } = layout;
    byId.set(id, newElementWith(el, { x, y, width, height, text: layout.text, originalText: text }));
  }
  api.updateScene({ elements: [...byId.values()], captureUpdate: CaptureUpdateAction.IMMEDIATELY });
}

export function boardSearchAdapter(getApi, focus) {
  return {
    get readOnly() { return !!getApi()?.getAppState().viewModeEnabled; },
    matches(pattern, editing) {
      const elements = getApi()?.getSceneElements() || [];
      const locked = editing ? new Set(elements.filter(e => e.locked).map(e => e.id)) : new Set();
      const hits = [];
      for (const el of elements.filter(e => e.type === "text").sort((a,b) => a.y - b.y || a.x - b.x)) {
        if (locked.has(el.id) || locked.has(el.containerId)) continue;
        const source = el.originalText ?? el.text;
        const ranges = occurrences(source, pattern);
        if (!ranges.length) continue;
        const lines = lineLayout(el, source);
        for (const {from,to} of ranges) {
          hits.push({ id: el.id, from, to, matchedLines: matchRectangles(lines, from, to) });
        }
      }
      return hits;
    },
    highlight(hits, index) {
      const api = getApi();
      if (!api || !hits.length && !api.getAppState().searchMatches.length) return;
      const searchMatches = hits.map(({id, matchedLines}, i) => ({ id, matchedLines, focus: i === index }));
      api.updateScene({ appState: { searchMatches }, captureUpdate: CaptureUpdateAction.NEVER });
    },
    reveal(hit, panel) { if (getApi()) return reveal(getApi(), hit, panel); },
    replace(hits, replacement) {
      if (this.readOnly || !getApi()) throw Error(ui("当前画布仅供预览"));
      replaceText(getApi(), hits, replacement);
    },
    focus,
  };
}
