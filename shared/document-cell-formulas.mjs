import { workbookCellDetails } from "./workbook-formulas.mjs";

export function documentCellInput(text, type, formula) {
  if (formula) return { formula };
  const trimmed = text.trim();
  if (type === "text") return { value: text };
  if (!trimmed) return {};
  if (type === "boolean" && /^(true|false)$/i.test(trimmed)) return { value: /^true$/i.test(trimmed) };
  if (type === "number" || /^(?:[+-]?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?(?:e[+-]?\d+)?)$/i.test(trimmed)) {
    const value = Number(trimmed.replaceAll(",", ""));
    if (Number.isFinite(value)) return { value };
  }
  return { value: text };
}

export function documentTableValues(cells) {
  const describe = workbookCellDetails({ sheets: [{ id: "table", name: "table", cells }] });
  return address => describe("table", address);
}
