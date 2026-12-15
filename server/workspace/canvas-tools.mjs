import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { onlineBatchTool } from "./batch-tool.mjs";
import { arr, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { validateDrawing } from "../../shared/canvas-model.mjs";
import { boardType } from "../../shared/workspace-files.mjs";
export function effectiveCanvas({ scene = [], drawing }) {
  const removed = new Set(drawing?.remove);
  const elements = new Map(scene.filter(e => !e.isDeleted && !removed.has(e.id)).map(e => [e.id, e]));
  for (const item of drawing?.elements ?? [])
    elements.set(item.id, { ...elements.get(item.id), ...item });
  return elements;
}

export function drawCanvasTool(workspace) {
  return onlineBatchTool(workspace, {
    name: "draw_online_canvas",
    description: toolDescriptions.draw_online_canvas,
    addressHint: "Pass the canvas id and elements:[{id,type,text}]. Put labels on each node or arrow in text.",
    parameters: obj({
      id: str({ pattern: "\\S", description: "Target canvas file ID" }),
      elements: opt(
        arr(
          obj({
            id: str({
              description: "Unique element ID using letters, digits, underscores and hyphens only",
            }),
            type: oneOf([
              "rectangle",
              "diamond",
              "ellipse",
              "text",
              "line",
              "arrow",
            ]),
            x: opt(num()),
            y: opt(num()),
            width: opt(num()),
            height: opt(num()),
            text: opt(str()),
            fontSize: opt(num()),
            fill: opt(str()),
            stroke: opt(str()),
            from: opt(str({ description: "Arrow source node ID" })),
            to: opt(str({ description: "Arrow destination node ID" })),
            points: opt(
              arr(arr(num()), {
                description: "Points relative to x/y, e.g. [[0,0],[100,0]]",
              }),
            ),
          }),
        ),
      ),
      remove: opt(arr(str({ description: "Existing element IDs to remove" }))),
    }),
    execute(draft, args) {
      const doc = draft.target(args.id);
      if (!boardType(doc.type))
        throw Error(
          "目标不是画布。用 list_online_files 找到目标画布，或用 write_online_file 创建 canvas，再传入其 id。",
        );
      const scene = doc.scene || [];
      const pending = new Map(doc.drawing?.elements.map((e) => [e.id, e]));
      const removed = new Set(doc.drawing?.remove);
      const batch = validateDrawing(args, [...effectiveCanvas(doc).values()]);
      for (const item of batch.elements) {
        removed.delete(item.id);
        pending.set(item.id, { ...pending.get(item.id), ...item });
      }
      for (const id of batch.remove) {
        pending.delete(id);
        if (scene.some((e) => e.id === id && !e.isDeleted)) removed.add(id);
      }
      const all = {
        elements: [...pending.values()],
        remove: [...removed],
      };
      const patch =
        all.elements.length || all.remove.length
          ? validateDrawing(all, scene)
          : undefined;
      draft.saveDrawing(doc, patch);
      const summary = patch
        ? `本轮已记录 ${patch.elements.length} 个新增或更新图元，删除 ${patch.remove.length} 个。完成后用户可预览和采用。`
        : "本轮修改已撤回。";
      return `${doc.title}（${doc.id}）：${summary}`;
    },
  });
}
