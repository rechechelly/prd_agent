import { $ } from "../shared";

export function reviewCard({ label, keep, undo, compare, compareLabel = "定位" } = {}) {
  const card = $("agentReview");
  card.hidden = !label;
  card.querySelector("span").textContent = label || "";
  for (const [id, action] of [["compareAgentEdit", compare], ["adoptAgentEdit", keep], ["discardAgentEdit", undo]]) {
    const button = $(id);
    button.disabled = !action;
    button.onclick = action || null;
  }
  $("compareAgentEdit").textContent = compareLabel;
}
