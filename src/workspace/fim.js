import { cellFimRequest, cellFimResult } from "../../shared/fim-cells.mjs";
import { textFimRequest, textFimResult } from "../../shared/fim-text.mjs";
import { ui } from "../i18n.js";
import { api } from "../service";
import { selectedModel } from "./providers";

// Keep file IDs, editor positions, snapshots and the mapping back to cells local.
export async function requestFim(file, input, signal) {
  const modelId = selectedModel("completion");
  if (!modelId) throw Error(ui("请先在工作区设置的「FIM 补全」中添加模型"));
  const cells = input.cellContext || input.workbookContext;
  const build = cells ? cellFimRequest : textFimRequest;
  const payload = build(file.title || "", input);
  const reply = await api("fim", { modelId, ...payload }, { signal });
  signal.throwIfAborted();
  return cells ? cellFimResult(reply, input, signal) : textFimResult(reply, input);
}
