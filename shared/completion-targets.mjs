import { cursorEdits } from "./online-file-edit.mjs";

export const targetCount = 8;
export const targetChars = 4000;

// Each key belongs to the editor snapshot that requested these suggestions.
export function targetEdits(targets, changes) {
  if (!Array.isArray(changes) || changes.length > targetCount) throw RangeError("补全位置过多");
  const seen = new Set();
  return changes.map(({target, old_text, new_text}) => {
    const field = targets.find(t => t.key === target);
    if (!field || seen.has(target) || typeof old_text !== "string" ||
        typeof new_text !== "string" || new_text.length > targetChars) throw RangeError("补全位置或内容无效");
    seen.add(target);
    const [edit] = cursorEdits(field.text, [{old_text, new_text}]);
    if (!edit) return null;
    if (old_text === "" && field.append) edit.from = edit.to = field.text.length;
    return {target, ...edit};
  }).filter(Boolean);
}
