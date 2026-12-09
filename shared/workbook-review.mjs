import { applyWorkbookOperations } from "./workbook.mjs";

// Each batch retains the atomic boundaries and cell budget of its original tool call.
export function replayWorkbookEdit(book, edit) {
  for (const operations of edit.batches) book = applyWorkbookOperations(book, operations);
  return book;
}

export function workbookDeliveryChange(change) {
  if (!change.workbookEdit || !change.workbook) return change;
  const { workbook, base, ...proposal } = change;
  if (!base) return proposal;
  const { workbook: original, ...metadata } = base;
  return { ...proposal, base: metadata };
}
