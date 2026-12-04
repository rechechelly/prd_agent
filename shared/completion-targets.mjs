import { cursorEdits } from "./online-file-edit.mjs";

export const targetCount = 24;
export const maxCompletionChanges = 32;
export const targetChars = 4000;

// Each key belongs to the editor snapshot that requested these suggestions.
export function targetEdits(targets, changes, before = "", limit = maxCompletionChanges) {
  if (!Array.isArray(changes) || changes.length > limit) throw RangeError("补全位置过多");
  const seen = new Set();
  const fields = new Map(targets.map(field => [field.key, field]));
  return changes.map(({target, old_text, new_text}) => {
    const field = fields.get(target);
    if (!field || seen.has(target) || typeof old_text !== "string" ||
        typeof new_text !== "string") throw RangeError("补全位置或内容无效");
    seen.add(target);
    const atCaret = !field.append && (target === "L1" || target === "p1");
    const prefix = atCaret ? before.slice(before.lastIndexOf("\n") + 1) : "";
    const [edit] = cursorEdits(field.text, [{old_text, new_text}], prefix);
    if (!edit) return null;
    if (old_text === "" && field.append) edit.from = edit.to = field.text.length;
    if (old_text === "" && field.caretOffset != null) edit.from = edit.to = field.caretOffset;
    return {target, ...edit};
  }).filter(Boolean);
}
