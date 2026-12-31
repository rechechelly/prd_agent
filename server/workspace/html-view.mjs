import { describeView } from "../../shared/html-preview.mjs";
import { captureOutline } from "../capture/assets.mjs";
import { inspectCapture } from "../render.mjs";
import { captureHint, htmlSummary, isCapture } from "./html-source.mjs";

// One full-page sample per file for the lifetime of the task. A selector
// result, a historical version or a selection must not replace the page.
export function rememberView(workspace, id, version, view) {
  workspace.htmlPreviews ??= new Map();
  workspace.htmlPreviews.set(id, { version, content:view.content, truncated:!!view.truncated });
}

export function cachedView(workspace, id, version) {
  const view = workspace.htmlPreviews?.get(id);
  if (view && view.version === version) return view;
}

export async function readHtmlView(workspace, {view, selector, offset, limit, ...ref}, signal) {
  const paged = offset !== undefined || limit !== undefined;
  if (view === "summary" && paged)
    return workspace.read({...ref, offset, limit:Math.min(limit ?? 6200, 6200)});
  const {content, length, next_offset, ...metadata} = workspace.read(ref);
  const captured = isCapture(content);
  const current = !selector && !ref.selection && ref.version === undefined;
  let sample = current && cachedView(workspace, ref.id, metadata.content_version);
  if (!sample && captured && !selector) sample = await captureOutline(content);
  if (view === "summary" && !sample)
    return {...metadata, view, ...htmlSummary(content)};
  sample ||= await captureView(content, signal, selector);
  if (current) rememberView(workspace, ref.id, metadata.content_version, sample);
  if (view === "summary")
    return {...metadata, view, captured, source_length:length, preview:sample.content, sampled:sample.truncated,
      ...(captured && {edit_hint:captureHint})};
  const start = offset ?? 0;
  const text = sample.content.slice(start, limit === undefined ? undefined : start + limit);
  return {...metadata, view, source_length:length, truncated:sample.truncated, content:text,
    ...(paged && {view_length:sample.content.length, next_offset:start + text.length < sample.content.length ? start + text.length : null}),
    ...(captured && {edit_hint:captureHint})};
}

export async function captureView(html, signal, selector) {
  let view;
  try {
    view = await inspectCapture(html, describeView, signal, {selector, wait:true});
  } catch {
    signal?.throwIfAborted();
  }
  if (view?.missing) throw Error("No rendered element matches this CSS selector.");
  if (typeof view?.content === "string" && view.content && view.content.length < 12000) return view;
  throw Error("Offline view unavailable. Use the saved HTML source. Do not fetch the original site.");
}
