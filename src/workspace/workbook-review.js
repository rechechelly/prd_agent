import { ui } from "../i18n.js";
import { contentDigest } from "../content-digest.js";
import { replayWorkbookEdit } from "../../shared/workbook-review.mjs";

const versions = new WeakMap();
export function workbookVersion(book) {
  if (!versions.has(book)) versions.set(book, contentDigest(JSON.stringify(book)));
  return versions.get(book);
}

const previews = new WeakMap();
export const acceptedWorkbookEdits = new WeakMap();
export function workbookPreview(book, edit) {
  let memo = previews.get(edit);
  if (memo?.base === book) return memo.preview;
  const preview = (async () => {
    if (await workbookVersion(book) !== edit.baseVersion) return null;
    const next = replayWorkbookEdit(book, edit);
    if (await workbookVersion(next) !== edit.version) throw Error(ui("工作簿建议与预览版本不一致"));
    acceptedWorkbookEdits.set(next, { base: book, edit });
    return next;
  })();
  previews.set(edit, { base: book, preview });
  return preview;
}
