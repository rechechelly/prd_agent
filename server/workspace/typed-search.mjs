import { Worker } from "node:worker_threads";
import { createWorkbook } from "../../shared/workbook.mjs";
import { cellContent, workbookCellDetails } from "../../shared/workbook-formulas.mjs";
import { describeDocumentHits } from "../agent/document-tables.mjs";
import { effectiveCanvas } from "./canvas-tools.mjs";
import { contentVersion } from "./online-files.mjs";
import { captureHint, isCapture } from "./html-source.mjs";
import { cachedView } from "./html-view.mjs";
import { captureOutline } from "../capture/assets.mjs";
import { runSearch } from "./search-runner.mjs";

// Backtracking in a user-supplied expression must never block the server.
// Literal searches never evaluate the pattern as code and need no worker.
async function isolatedSearch(input, signal) {
  signal?.throwIfAborted();
  const worker = new Worker(new URL("./search-runner.mjs", import.meta.url), {
    workerData: {onlineSearch: input}, execArgv: [],
  });
  const {promise, resolve, reject} = Promise.withResolvers();
  const abort = () => reject(signal.reason);
  const timer = setTimeout(() => reject(Error("正则搜索超时，请缩小搜索范围、简化表达式或使用 literal:true。")), 2500);
  signal?.addEventListener("abort", abort, {once:true});
  worker.once("message", resolve);
  worker.once("error", reject);
  worker.once("exit", () => reject(Error("正则搜索未完成。")));
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    await worker.terminate();
  }
}

// Keep complete JSON below Pi's 50 KiB truncation threshold. Trim each
// keyword independently so that common terms cannot hide later ones.
function bounded(answer, source, offset, describe) {
  const share = (42 * 1024) / answer.results.length;
  for (const result of answer.results) {
    let bytes = Buffer.byteLength(JSON.stringify([result.pattern, result.preview_matches]));
    const matches = result.matches;
    for (let i = 0; i < matches.length; i++) {
      const hit = matches[i];
      if (describe && hit.address) Object.assign(hit, cellContent(describe(hit.sheet, hit.address)));
      // Prefer paging complete cells and elements. If even the first hit
      // cannot fit, keep its location and mark the clipped fields explicitly.
      let size = Buffer.byteLength(JSON.stringify(hit)) + 1;
      if (!i && bytes + size > share) {
        for (const key of ["content", "value", "text", "snippet"]) {
          while (typeof hit[key] === "string" && hit[key].length > 128 && bytes + size > share) {
            hit[key] = hit[key].slice(0, Math.ceil(hit[key].length / 2));
            hit.truncated = true;
            size = Buffer.byteLength(JSON.stringify(hit)) + 1;
          }
        }
      }
      bytes += size;
      if (i && bytes > share) {
        result.next_offset = source ? matches[i].offset : offset + i;
        matches.length = i;
        break;
      }
    }
  }
  if (Buffer.byteLength(JSON.stringify(answer)) > 46 * 1024)
    throw Error("搜索结果过长，请减少关键词数量或缩小 context。");
  return answer;
}

export async function grepOnline(workspace, type, args, scope, signal, workbooks) {
  const { id, pattern, patterns, selection, version, file, offset = 0 } = args;
  if ((pattern === undefined) === (patterns === undefined))
    throw Error("请用 pattern 搜索一项，或用 patterns 数组批量搜索。两者只能提供一个。");
  const terms = patterns ?? [pattern];
  if (terms.some(term => !term.trim())) throw Error("搜索关键词不能为空。");
  const source = type === "doc" || type === "html";
  let info, data, describe;
  if (source) {
    const { content, next_offset, ...metadata } = workspace.read({ id, selection, version, file }, scope);
    data = content;
    info = { ...metadata, content_version: metadata.content_version ?? contentVersion(content) };
  } else {
    const node = workspace.readTarget({ id });
    const snapshot = type === "table" ? node.workbook ?? createWorkbook()
      : { elements: [...effectiveCanvas(node).values()] };
    const cached = workbooks?.get(snapshot);
    const content_version = cached?.content_version ?? contentVersion(JSON.stringify(snapshot));
    if (type === "table") {
      data = snapshot;
      // The existing reader evaluates lazily, on the first formula. Retain
      // it only for this invocation so a later edit cannot reuse old values.
      describe = cached?.describe ?? workbookCellDetails(snapshot);
      workbooks?.set(snapshot, {content_version, describe});
    } else {
      data = { ...snapshot, pending: new Map(node.drawing?.elements.map(e => [e.id, e])) };
    }
    info = { id, title:node.title, type:node.type, content_version };
  }
  const captured = type === "html" && !scope && !selection && isCapture(data);
  const preview = type === "html" && !scope && !selection && version === undefined
    ? (cachedView(workspace, id, info.content_version) ?? (captured && await captureOutline(data)))?.content : undefined;
  const input = { type, data, preview, args:{ ...args, patterns:terms } };
  const finish = results => {
    signal?.throwIfAborted();
    if (captured && results.some(r => r.count === 0 || r.preview_count))
      info.edit_hint = captureHint;
    if (type === "doc")
      describeDocumentHits(data, results.flatMap(r => r.matches), {selection, table:info.table, context:args.context});
    return bounded({ ...info, results }, source, offset, describe);
  };
  if (!args.literal && terms.some(term => /[.*+?^${}()|[\]\\]/.test(term)))
    return isolatedSearch(input, signal).then(finish);
  return finish(runSearch(input));
}
