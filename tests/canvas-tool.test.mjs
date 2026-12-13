import assert from "node:assert/strict";
import test from "node:test";
import { drawCanvasTool } from "../server/workspace/canvas-tools.mjs";

test("画布工具提示箭头尺寸约束，拒绝无效批次后可省略绑定箭头的宽高重试", async () => {
  const canvas = { id: "flow", title: "订单审批", type: "原型画布", scene: [] };
  const tool = drawCanvasTool({
    target: () => canvas,
    saveDrawing(doc, drawing) { doc.drawing = drawing; },
  });
  assert.match(tool.description, /Arrows are elements.*width.*height.*greater than 0/);
  const nodes = [
    { id: "new", type: "rectangle", text: "提交", x: 0, y: 0, width: 120, height: 60 },
    { id: "review", type: "diamond", text: "审批", x: 220, y: 0, width: 120, height: 60 },
  ];
  const arrow = { id: "submit", type: "arrow", from: "new", to: "review" };
  const draw = (changes) => tool.execute({ id: canvas.id, elements: [...nodes, { ...arrow, ...changes }] });
  for (const field of ["width", "height"]) {
    const result = await draw({ [field]: 0 });
    assert.equal(result.isError, true);
    assert.ok(result.output[0].text.includes(field));
    assert.equal(canvas.drawing, undefined);
  }
  const result = await draw({});
  assert.equal(result.isError, false, result.output[0].text);
  assert.deepEqual(canvas.drawing.elements, [...nodes, arrow]);
});
