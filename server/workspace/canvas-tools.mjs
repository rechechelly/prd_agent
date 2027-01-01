// Present the same draft to another worker, a fork, and the scene summary.
// In a native Excalidraw scene a caption is a separate bound text element.
export function effectiveCanvas({ scene = [], drawing }) {
  const removed = new Set(drawing?.remove);
  const elements = new Map(), labels = new Map();
  for (const e of scene) {
    if (e.isDeleted || removed.has(e.id) || removed.has(e.containerId)) continue;
    if (e.type === "arrow" && (removed.has(e.startBinding?.elementId) || removed.has(e.endBinding?.elementId)) &&
        !drawing?.elements.some(change => change.id === e.id)) continue;
    if (e.type === "text" && e.containerId) labels.set(e.containerId, e);
    elements.set(e.id, e);
  }
  for (const item of drawing?.elements ?? []) {
    const node = {...elements.get(item.id), ...item};
    const label = labels.get(item.id);
    if (node.type === "text" && item.text !== undefined) node.originalText = item.text;
    if (label) {
      if (item.text === "") elements.delete(label.id);
      else elements.set(label.id, {
        ...label,
        ...(item.text !== undefined && {text:item.text, originalText:item.text}),
        ...(item.fontSize !== undefined && {fontSize:item.fontSize}),
      });
      delete node.text;
      delete node.fontSize;
    }
    if (item.fill !== undefined) {
      node.backgroundColor = item.fill;
      delete node.fill;
    }
    if (item.stroke !== undefined) {
      node.strokeColor = item.stroke;
      delete node.stroke;
    }
    for (const [key, binding] of [["from","startBinding"],["to","endBinding"]]) {
      if (item[key] === undefined) continue;
      node[binding] = {...node[binding],elementId:item[key]};
      delete node[key];
    }
    elements.set(item.id, node);
  }
  for (const [owner,label] of labels) if (!elements.has(owner)) elements.delete(label.id);
  return elements;
}
