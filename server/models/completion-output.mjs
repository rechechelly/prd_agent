import { maxCompletionChanges, targetEdits } from "../../shared/completion-targets.mjs";
import { calculateCell, calculateReferences, columnTotal, missingAmountInputs, parseAmount } from "./table-calculation.mjs";
import { checkedProseTotal, explicitRowCalculations, preservedTableTargets } from "./table-formulas.mjs";
import { cellAddress } from "../../shared/table-cells.mjs";
import { completionDateEdits } from "./table-dates.mjs";
import { proseAnchor } from "./document-completion-tools.mjs";

// Some models put a first-person account of their context limits inside an edit.
// Require both the self-description and a reference to generating a completion.
function isCompletionComment(value) {
  if (typeof value !== "string") return false;
  const text = value.trimStart();
  return /^(?:(?:我(?:目前|当前|现在)?|(?:目前|当前|现在)我?)(?:只能(?:看到|读取)|无法(?:看到|判断)|没有足够的?(?:上下文|信息))|作为(?:一个)?(?:文档|代码)?补全助手)/u.test(text) &&
    /(?:无法|不能|难以|才能|再)[^。！？\n]{0,28}(?:补全|续写)/u.test(text);
}

function summaryText({old_text, new_text}, value) {
  const numeric = /^[+-]?\d+(?:\.\d+)?/.exec(value)[0];
  if (new_text.includes("{{value}}")) return new_text.replaceAll("{{value}}", numeric);
  const numbers = /[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g;
  const parts = new_text.split(numbers);
  if (parts.length === 2 && (!old_text || old_text.replace(numbers, "{{value}}") === parts.join("{{value}}"))) {
    const literal = parseAmount(new_text.match(numbers)[0]), verified = parseAmount(value);
    if (literal?.value.eq(verified.value)) return new_text;
    // A lone number in prose may be a year or an identifier; retain the sentence only for an identifiable amount.
    const unit = parts[1].trimStart().split(/[\s。，、；：;,.()（）]/, 1)[0];
    if (parseAmount(new_text)?.unit === "" || (unit && unit === (verified.unit || "元")))
      return parts.join(numeric);
  }
  // Without a placeholder, keep a verified scalar for an insertion and preserve ambiguous existing prose.
  return old_text || value;
}

// Decode model proposals against the same snapshot that the editor uses to preview them.
function proposedChanges(proposals, targets, grid, input) {
  const fields = new Map(targets.map(field => [field.key, field]));
  const reasons = [];
  let incompleteCalculation = false;
  const summaries = proposals.filter(edit => edit.calc && (edit.target === "pAfter" ||
    input.referenceTables?.length && proseAnchor(edit.target,input)));
  const summaryTargets = new Set(summaries.map(edit => edit.target));
  const changes = proposals.map(change => {
    const target = change?.target;
    const calculation = change.calc;
    if (change?.missing && grid && grid.cells[target]) return null;
    if (change?.missing || (calculation && !summaryTargets.has(target))) {
      const field = fields.get(target);
      try {
        if (!field || !grid || grid.cells[target] !== field.text || (field.text && !input.documentLayout))
          throw RangeError("无效的表格计算位置");
        const why = missingAmountInputs(grid, target, change.missing ?? calculation.refs, true);
        if (why) {
          if (field.text) return null;
          reasons.push(why);
          return {target, old_text:"", new_text:"数据缺失"};
        }
        if (change.missing) throw RangeError("引用中没有可确认的缺失数据");
        return {target, old_text:field.text, new_text:calculateCell(calculation, grid, target, !!field.text)};
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        incompleteCalculation = true;
        reasons.push(target + " 已跳过：" + error.message);
        return null;
      }
    }
    if (grid && Object.hasOwn(grid.cells,target) && change.new_text === "数据缺失")
      throw RangeError("标记数据缺失需要引用缺少的输入格");
    const {old_text, new_text} = change;
    if (typeof old_text !== "string" || typeof new_text !== "string" ||
        (/[\p{L}\p{N}]/u.test(old_text) && new_text.trim() && !/[\p{L}\p{N}]/u.test(new_text)))
      throw RangeError("补全未能保留原有文字或代码");
    // A numbered prefix at a paragraph's leading caret would turn its existing text into a list.
    const insideParagraph = (target === "L1" || target === "p1") && !old_text && input.cursorAt === "start" &&
      typeof input.codeLanguage !== "string" && input.blockPath === "paragraph" && /^\S/.test(fields.get(target)?.text || "");
    return {target, old_text, new_text:insideParagraph && !/[\r\n]/.test(new_text)
      ? new_text.replace(/^\d{1,9}[.)][ \t]+(?=\S)/, "") : new_text};
  }).filter(Boolean);
  const resolved = targetEdits(targets, changes, input.before, input.cellContext ? targets.length : undefined);
  if (!resolved.length && !summaries.length) return;
  if (summaries.length && incompleteCalculation) {
    const independent = changes.filter(change => !summaryTargets.has(change.target));
    return resolved.some(edit => !summaryTargets.has(edit.target)) ? {changes:independent, reason:reasons.join("；")} : undefined;
  }
  if (summaries.length) {
    if (!grid || !input.documentLayout && !input.referenceTables?.length)
      throw RangeError("汇总说明缺少数值插入位置");
    const cells = {...grid.cells};
    for (const edit of resolved) {
      if (!Object.hasOwn(cells, edit.target)) continue;
      const original = cells[edit.target], field = fields.get(edit.target);
      if (!original.endsWith(field.text)) throw RangeError("单元格原文与可编辑位置不一致");
      const offset = original.length - field.text.length;
      cells[edit.target] = original.slice(0, offset + edit.from) + edit.content + original.slice(offset + edit.to);
      if (input.table?.id && input.referenceTables?.length) cells[input.table.id + "." + edit.target] = cells[edit.target];
    }
    for (const summary of summaries) {
      const summaryChange = changes.find(change => change.target === summary.target);
      try {
        const value = calculateReferences(summary.calc, {cells});
        summaryChange.new_text = summaryText(summaryChange, value);
      } catch (error) {
        if (!reasons.length || !(error instanceof RangeError)) throw error;
        changes.splice(changes.indexOf(summaryChange), 1);
      }
    }
  }
  return reasons.length ? {changes, reason:reasons.join("；")} : {changes};
}

export function completionReply(proposals, input, targets, grid, {tableEdit = false, completeTables = true} = {}) {
  const limit = input.cellContext ? Infinity : maxCompletionChanges;
  if (!Array.isArray(proposals) || proposals.length > limit) throw RangeError("补全位置过多");
  if (!proposals.length) return {changes:[]};
  const preserved = grid ? preservedTableTargets(input, targets, grid) : new Set();
  // Verify only the values the model actually proposed in its single tool call.
  const proposedTargets = new Set(proposals.map(change => change.target));
  const editable = targets.filter(field => proposedTargets.has(field.key));
  const formulas = grid ? explicitRowCalculations(input, editable, grid, preserved) : [];
  const verified = new Map(formulas.map(change => [change.target, change]));
  if (input.table?.standalone && input.cursorAt === "empty" && grid) {
    const total = columnTotal(input.table, grid);
    if (total !== undefined) {
      const {row, column} = input.table.target;
      const target = cellAddress(row,column);
      if (typeof total === "string") verified.set(target, {target, old_text:"", new_text:total});
      else if (proposals.some(p => p.target === target && !missingAmountInputs(grid, target, p.missing ?? p.calc?.refs))) preserved.add(target);
    }
  }
  const edits = proposals.filter(p => !p.format && !preserved.has(p.target) && !isCompletionComment(p.new_text))
    .map(p => verified.get(p.target) ?? p);
  const summary = edits.findIndex(p => p.target === "pAfter");
  const tail = targets.find(t => t.key === "pAfter");
  if (tail && (summary >= 0 || tableEdit && completeTables && edits.length < limit)) {
    const checked = checkedProseTotal(edits[summary],tail.text,input,edits,completeTables);
    if (summary >= 0) edits.splice(summary,1,...(checked ? [checked] : []));
    else if (checked) edits.push(checked);
  }
  const result = proposedChanges(edits, targets, grid, input) ?? {changes:[]};
  const plans = proposals.filter(p => p.format === "YYYY-MM");
  if (plans.length) {
    const excluded = new Set([...preserved, ...result.changes.map(p => p.target)]);
    const dates = completionDateEdits(plans, input, targets, grid, excluded, limit - result.changes.length);
    result.changes.push(...dates);
  }
  return result;
}
