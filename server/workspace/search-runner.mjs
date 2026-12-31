import { parentPort, workerData } from "node:worker_threads";
import { describeCanvas } from "../../shared/canvas-model.mjs";
import { cellText, workbookRange, workbookSheet } from "../../shared/workbook.mjs";
import { coordinate } from "../../shared/workbook-formulas.mjs";
import { searchHit, searchSource } from "./source-search.mjs";

// Match stored data first. The host resolves only the requested page of
// cells, sharing the same workbook calculation across patterns and ranges.
function searchWorkbook(book, { sheet, range }, visit) {
  if (range !== undefined && !sheet) throw Error("搜索指定范围时请同时提供 sheet 和 range。");
  const box = range === undefined ? null : workbookRange(range);
  for (const tab of sheet === undefined ? book.sheets : [workbookSheet(book, sheet)]) {
    const location = { sheet: tab.id, name: tab.name };
    if (!box) {
      visit(tab.id, { ...location, field: "id" });
      visit(tab.name, { ...location, field: "name" });
    }
    // Walk sparse cells, never allocate an entire requested rectangle.
    for (const address in tab.cells) {
      if (!Object.hasOwn(tab.cells, address)) continue;
      if (box) {
        const { row, column } = coordinate(address);
        if (row < box.top || row > box.bottom || column < box.left || column > box.right) continue;
      }
      const cell = tab.cells[address];
      visit(cellText(cell), { ...location, address, field: cell.formula ? "formula" : "value" });
    }
  }
}

function searchCanvas({ elements, pending }, visit) {
  // Existing bound captions belong to their owner. A draft's text overrides
  // both a caption and the originalText of an existing text element.
  for (const element of describeCanvas(elements)) {
    const item = { ...element, ...pending.get(element.id) };
    for (const field of ["id", "type", "text"]) visit(item[field], { ...item, field });
  }
}

export function runSearch({type, data, args, preview}) {
  const { patterns, literal, ignoreCase, context = 0, offset = 0 } = args;
  const limit = args.mode === "count" ? 0 : args.limit ?? 8;
  const queries = patterns.map((text, i) => {
    try {
      const source = literal ? text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : text;
      return new RegExp(source, ignoreCase ? "gimu" : "gmu");
    } catch {
      throw Error("第 " + (i + 1) + " 个正则表达式无效。要搜索原文请传 literal:true。");
    }
  });
  if (typeof data === "string") return patterns.map((pattern, i) => {
    const result = searchSource(data, queries[i], { offset, limit, context });
    // A rendered label may have no source offset. Keep counts and positions
    // strictly source-based. Search the sample in the same isolated worker.
    if (preview) {
      const hit = searchSource(preview, queries[i], { offset:0, limit:Math.min(limit, 2), context:0 });
      if (hit.count) {
        result.preview_count = hit.count;
        if (limit) result.preview_matches = hit.matches.map(m =>
          preview.slice(Math.max(0, m.offset - 100), m.offset + Math.min(m.content.length, 80) + 80));
      }
    }
    return {pattern, ...result};
  });

  // Structured data counts matching fields, not repeated substrings in a
  // field. Each keyword has its own cursor measured in matching fields.
  const results = patterns.map(pattern => ({ pattern, count: 0, matches: [], next_offset: null }));
  function visit(value, location) {
    if (!value) return;
    for (let i = 0; i < queries.length; i++) {
      const re = queries[i], result = results[i];
      re.lastIndex = 0;
      const match = re.exec(value);
      if (!match) continue;
      const index = result.count++;
      if (!limit || index < offset) continue;
      if (result.matches.length === limit) result.next_offset ??= index;
      else {
        // A canvas hit carries the owner's full text. A cell hit will have
        // typed content. Avoid duplicating either as a matched substring.
        const hit = { ...location, offset: match.index };
        if (context || value.length > 600) {
          const { snippet_offset, snippet } = searchHit(value, match, context);
          Object.assign(hit, { snippet_offset, snippet });
        }
        result.matches.push(hit);
      }
    }
  }
  if (type === "table") searchWorkbook(data, args, visit);
  else searchCanvas(data, visit);
  return results;
}

// Only data already authorized and projected by the workspace reaches the worker.
if (workerData?.onlineSearch) parentPort.postMessage(runSearch(workerData.onlineSearch));
