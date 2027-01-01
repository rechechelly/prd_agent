import { locale, ui } from "../i18n.js";
import React from "react";
import { reviewButtons, placeReviewButtons } from "../editor/review-actions";
import { fileSearch } from "../editor/find-replace";
import { boardSearchAdapter } from "./board-search";
import { EditableBoard } from "./board-library";
import { createRoot } from "react-dom/client";
import {
  Excalidraw,
  convertToExcalidrawElements,
  exportToCanvas,
  getSceneVersion, getCommonBounds, sceneCoordsToViewportCoords,
} from "@excalidraw/excalidraw";
const purple = "#6554ae",
  ink = "#36354c";
const rect = (
  x,
  y,
  width,
  height,
  backgroundColor,
  strokeColor = "transparent",
) => ({
  type: "rectangle",
  x,
  y,
  width,
  height,
  backgroundColor,
  strokeColor,
  fillStyle: "solid",
  roughness: 0,
  strokeWidth: 1,
});
const label = (x, y, text, fontSize = 17, strokeColor = ink) => ({
  type: "text",
  x,
  y,
  text,
  fontFamily: 2,
  fontSize,
  strokeColor,
  roughness: 0,
});
const sketch = [
  rect(0, 0, 730, 286, "#f0eef8"),
  rect(27, 24, 504, 237, "#ffffff", "#c2bdd6"),
  rect(27, 24, 504, 32, "#e5e0f3", "#c2bdd6"),
  label(40, 31, "●   ●   ●", 13, "#a59abc"),
  label(48, 71, ui("客户反馈池"), 23),
  rect(49, 111, 137, 27, "#f6f5fa", "#d5d2e1"),
  label(57, 117, ui("搜索反馈标题"), 13, "#8a8798"),
  rect(201, 111, 95, 27, "#f6f5fa", "#d5d2e1"),
  label(209, 117, ui("状态   ▾"), 13),
  rect(49, 151, 459, 24, "#f0eef6"),
  label(58, 155, ui("反馈标题"), 13),
  label(372, 155, ui("状态"), 13),
  label(58, 186, ui("希望支持批量归档"), 15),
  label(58, 218, ui("补充快捷键说明"), 15),
  rect(369, 182, 72, 23, "#e9e3f8"),
  label(379, 186, ui("待评估"), 13, purple),
  rect(369, 214, 72, 23, "#e1eee8"),
  label(379, 218, ui("已采纳"), 13, "#466651"),
  rect(552, 89, 150, 104, "#fff2ce", "#d5c18c"),
  label(566, 104, ui("交互备注"), 17, "#786139"),
  label(566, 138, ui("按状态筛选\n点击行查看详情"), 14, "#756950"),
];
export const demoScene = () => convertToExcalidrawElements(sketch);
let root, api, owner, searchPanel, clearReview;
export function boardSearch(rail) {
  searchPanel = fileSearch(rail, boardSearchAdapter(() => api, () => {
    document.querySelector("#boardMount .excalidraw")?.focus();
  }));
  return searchPanel;
}
export function unmountBoard() {
  searchPanel?.close();
  clearReview?.();
  clearReview = undefined;
  owner = null;
  root?.unmount();
  root = api = null;
}
export function mountBoard(doc, mount, onSceneChange, preview, focusIds, review) {
  unmountBoard();
  owner = doc;
  api = null;
  root = createRoot(mount);
  const elements = preview ?? doc.scene ?? [];
  let lastSearchVersion, active, position;
  if (review) {
    const tools = reviewButtons(keep => active && review.decide(active,keep));
    tools.classList.add("floating-review");
    tools.hidden = true;
    mount.after(tools);
    let selected;
    position = (items, state) => {
      const bounds = mount.getBoundingClientRect();
      const candidates = items.filter(e => !e.isDeleted && review.ids.has(e.id));
      const project = (sceneX,sceneY) => sceneCoordsToViewportCoords({sceneX,sceneY},state);
      function rect(e) {
        const [x,y,right,bottom] = getCommonBounds([e]);
        const a = project(x,y), b = project(right,bottom);
        return {left:a.x,top:a.y,right:b.x,bottom:b.y};
      }
      const item = candidates.find(e => e.id === selected) || candidates.find(e => {
        const r = rect(e);
        return r.left < bounds.right && r.right > bounds.left && r.top < bounds.bottom && r.bottom > bounds.top;
      });
      active = item?.id;
      placeReviewButtons(tools,item && rect(item),bounds);
    };
    const pick = e => {
      const state = api?.getAppState();
      if (!state) return;
      const items = api.getSceneElements();
      const hit = [...items].reverse().find(el => {
        if (!review.ids.has(el.id)) return false;
        const [x,y,r,b] = getCommonBounds([el]);
        const a = sceneCoordsToViewportCoords({sceneX:x,sceneY:y},state);
        const z = sceneCoordsToViewportCoords({sceneX:r,sceneY:b},state);
        return e.clientX >= a.x-3 && e.clientX <= z.x+3 && e.clientY >= a.y-3 && e.clientY <= z.y+3;
      });
      selected = hit?.id;
      position(items,state);
    };
    mount.addEventListener("pointerdown",pick,true);
    clearReview = () => { tools.remove(); mount.removeEventListener("pointerdown",pick,true); };
  }
  let focusElements = focusIds?.size
    ? elements.filter((e) => focusIds.has(e.id) || focusIds.has(e.containerId))
    : !doc.view && !preview ? elements.filter(e => !e.isDeleted) : null;
  root.render(
    React.createElement(preview ? Excalidraw : EditableBoard, {
      langCode: locale,
      theme: "light",
      detectScroll: true,
      viewModeEnabled: Boolean(preview),
      excalidrawAPI: (value) => {
        api = value;
      },
      initialData: {
        elements,
        files: doc.files || {},
        appState: {
          currentItemFontFamily: 2,
          currentItemRoughness: 0,
          viewBackgroundColor: "#fbfafc",
          ...(preview ? {} : doc.view),
        },
        scrollToContent: !focusElements?.length && (!!preview || !doc.view),
      },
      onChange: (items, state, files) => {
        position?.(items,state);
        if (searchPanel?.isOpen) {
          const version = getSceneVersion(items);
          if (version !== lastSearchVersion) {
            lastSearchVersion = version;
            queueMicrotask(() => { if (owner === doc) searchPanel.refresh(); });
          }
        }
        if (
          focusElements?.length &&
          api &&
          state.width &&
          state.height &&
          items.length
        ) {
          const target = focusElements,
            board = api;
          focusElements = null;
          requestAnimationFrame(() => {
            if (api === board)
              board.scrollToContent(target, {
                fitToContent: true,
                viewportZoomFactor: 0.83,
              });
          });
        }
        if (preview || owner !== doc) return;
        if (
          doc.scene !== items ||
          doc.files !== files ||
          doc.view?.scrollX !== state.scrollX ||
          doc.view?.scrollY !== state.scrollY ||
          doc.view?.zoom?.value !== state.zoom.value
        )
          onSceneChange?.();
        doc.scene = items;
        doc.files = files;
        doc.view = {
          scrollX: state.scrollX,
          scrollY: state.scrollY,
          zoom: state.zoom,
        };
      },
      UIOptions: {
        canvasActions: {
          loadScene: false,
          saveToActiveFile: false,
          export: false,
        },
      },
      autoFocus: true,
    }),
  );
}
export async function sceneImage(elements, files = {}, bg = "#ffffff", maxWidthOrHeight) {
  if (!elements?.length) throw new Error(ui("请先在画布上添加图层"));
  const canvas = await exportToCanvas({
    elements,
    files,
    maxWidthOrHeight,
    appState: {
      exportBackground: true,
      viewBackgroundColor: bg,
      exportScale: 1,
    },
    exportPadding: 10,
  });
  return canvas.toDataURL("image/png");
}

export function boardReviewScene(scene, patch, original) {
  const before = scene.filter(e => !e.isDeleted);
  const after = proposedScene(scene, patch);
  const peers = new Map((original ? after : before).map(e => [e.id, e]));
  const focus = new Set(), outlines = [];
  function mark(element, deleted) {
    const strokeColor = deleted ? "#a33332" : "#197641";
    const backgroundColor = deleted ? "#fce3e1" : "#dcf5e6";
    focus.add(element.id);
    if (element.type === "image") {
      const {x, y, width, height, angle} = element;
      outlines.push({type: "rectangle", x, y, width, height, angle,
        strokeColor, strokeWidth: 3, roughness: 0, backgroundColor: "transparent"});
    }
    return {...element, strokeColor, backgroundColor};
  }
  let elements = (original ? before : after).map(e => peers.get(e.id) === e ? e : mark(e, original));
  if (!original) {
    const ids = new Set(after.map(e => e.id));
    elements = before.filter(e => !ids.has(e.id)).map(e => mark(e, true)).concat(elements);
  }
  return {elements: elements.concat(convertToExcalidrawElements(outlines)), focus};
}

// Convert only touched elements. Untouched layers retain native styling, images and IDs.
export function proposedScene(scene = [], patch) {
  const live = scene.filter((e) => !e.isDeleted);
  const original = new Map(live.map((e) => [e.id, e]));
  const remove = new Set(patch.remove);
  const changes = new Map(patch.elements.map((e) => [e.id, e]));
  const reroute = new Set();
  const moved = new Set(patch.elements.filter((item) => {
    const old = original.get(item.id);
    return old && ["x", "y", "width", "height"].some(
      (key) => item[key] !== undefined && item[key] !== old[key],
    );
  }).map((item) => item.id));
  for (const e of live) {
    if (e.type !== "arrow") continue;
    const ends = [e.startBinding?.elementId, e.endBinding?.elementId];
    const change = changes.get(e.id);
    if (ends.some((id) => remove.has(id)) && !change)
      remove.add(e.id);
    else if (
      ends.some((id) => moved.has(id) || remove.has(id)) ||
      moved.has(e.id) || change?.points ||
      (change?.from !== undefined && (change.from !== ends[0] || change.to !== ends[1]))
    ) {
      reroute.add(e.id);
      if (!change) changes.set(e.id, { id: e.id, type: e.type });
    }
  }
  const stubs = new Map(),
    skeletons = [],
    labels = new Map();
  for (const e of live) if (e.containerId) labels.set(e.containerId, e);
  for (const item of changes.values()) {
    if (remove.has(item.id)) continue;
    const old = original.get(item.id),
      oldLabel = labels.get(item.id);
    const shape = {
      ...old,
      boundElements: [],
      id: item.id,
      type: item.type,
      x: item.x ?? old?.x ?? 0,
      y: item.y ?? old?.y ?? 0,
      width: item.width ?? old?.width ?? 160,
      height: item.height ?? old?.height ?? 70,
      roughness: old?.roughness ?? 0,
      fillStyle: old?.fillStyle ?? "solid",
      strokeColor: item.stroke ?? old?.strokeColor ?? "#43465b",
      backgroundColor: item.fill ?? old?.backgroundColor ?? "transparent",
    };
    const label = oldLabel ?? old;
    const text = item.text ?? label?.originalText ?? label?.text;
    const fontSize = item.fontSize ?? label?.fontSize ?? 18;
    const fontFamily = label?.fontFamily ?? 2;
    if (item.type === "text")
      Object.assign(shape, { text, originalText: text, fontFamily, fontSize });
    else if (text) shape.label = { ...oldLabel, text, originalText: text, fontSize, fontFamily };
    if (item.type === "line" || item.type === "arrow") {
      shape.points = item.points ??
        old?.points ?? [
          [0, 0],
          [shape.width, 0],
        ];
      if (item.type === "arrow" && (!old || reroute.has(item.id))) {
        shape.startBinding = null;
        shape.endBinding = null;
        const ends = [
          item.from ?? old?.startBinding?.elementId,
          item.to ?? old?.endBinding?.elementId,
        ];
        const nodes = ends.map((id) => {
          if (!id || remove.has(id)) return;
          const oldNode = original.get(id),
            change = changes.get(id);
          const node = {
            ...oldNode,
            boundElements: [],
            id,
            type: change?.type ?? oldNode?.type,
            x: change?.x ?? oldNode?.x ?? 0,
            y: change?.y ?? oldNode?.y ?? 0,
            width: change?.width ?? oldNode?.width ?? 160,
            height: change?.height ?? oldNode?.height ?? 70,
          };
          if (!change) stubs.set(id, node);
          return node;
        });
        if (nodes[0]) shape.start = { id: nodes[0].id };
        if (nodes[1]) shape.end = { id: nodes[1].id };
        if (nodes.every(Boolean) && !item.points) {
          const [a, b] = nodes;
          const dx = b.x + b.width / 2 - a.x - a.width / 2,
            dy = b.y + b.height / 2 - a.y - a.height / 2;
          const edge = (n) =>
            Math.min(
              dx ? n.width / 2 / Math.abs(dx) : Infinity,
              dy ? n.height / 2 / Math.abs(dy) : Infinity,
              0.49,
            );
          const start = edge(a),
            end = edge(b);
          shape.x = a.x + a.width / 2 + dx * start;
          shape.y = a.y + a.height / 2 + dy * start;
          shape.points = [
            [0, 0],
            [dx * (1 - start - end), dy * (1 - start - end)],
          ];
        }
      }
    }
    skeletons.push(shape);
  }
  const built = convertToExcalidrawElements([...stubs.values(), ...skeletons], {
    regenerateIds: false,
  });
  const updated = new Map(built.map((e) => [e.id, e]));
  const result = [];
  for (const e of live) {
    const replacement = updated.get(e.id);
    updated.delete(e.id);
    if (remove.has(e.id) || remove.has(e.containerId)) continue;
    const ownerChange = changes.get(e.containerId);
    if (ownerChange) {
      if (replacement) {
        const needsLayout = moved.has(e.containerId) || reroute.has(e.containerId) ||
          ownerChange.text !== undefined || ownerChange.fontSize !== undefined;
        result.push(needsLayout ? { ...e, ...replacement, index: e.index, version: e.version + 1 } : e);
      }
      continue;
    }
    const bindings = (e.boundElements || []).filter(
      (b) =>
        !reroute.has(b.id) &&
        !remove.has(b.id) &&
        (!changes.has(e.id) || b.type !== "text"),
    );
    const newBindings = (replacement?.boundElements || []).filter((b) => !remove.has(b.id));
    if (
      changes.has(e.id) ||
      replacement ||
      bindings.length !== (e.boundElements || []).length
    ) {
      const change = changes.get(e.id);
      const next = { ...e };
      if (change) {
        if (e.type === "arrow" && !reroute.has(e.id)) {
          // A caption or color edit must preserve the native arrow's bends and bindings.
          Object.assign(next, { strokeColor: replacement.strokeColor, backgroundColor: replacement.backgroundColor });
        } else {
          Object.assign(next, replacement, { index: e.index });
          if (e.type === "text") {
            next.x = change.x ?? e.x;
            next.y = change.y ?? e.y;
            if (change.text === undefined && change.fontSize === undefined)
              Object.assign(next, { text: e.text, width: change.width ?? e.width, height: change.height ?? e.height });
          }
        }
      }
      next.boundElements = [
        ...new Map(
          [...bindings, ...newBindings].map((b) => [b.id, b]),
        ).values(),
      ];
      next.version = e.version + 1;
      result.push(next);
    } else result.push(e);
  }
  result.push(...updated.values());
  return result;
}
