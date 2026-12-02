import { cursorEdits } from "../../shared/online-file-edit.mjs";
import { maxCompletionChanges, targetChars, targetEdits } from "../../shared/completion-targets.mjs";
import { calculateCell, calculateReferences, missingAmountInputs } from "./table-calculation.mjs";

function checkSize(edits) {
  if (!Array.isArray(edits) || edits.length > maxCompletionChanges ||
      edits.reduce((size, edit) => size + (typeof edit?.new_text === "string" ? edit.new_text.length : 0), 0) > targetChars)
    throw RangeError("本次补全超出编辑范围");
}

// Decode model proposals against the same snapshot that the editor uses to preview them.
export function proposedChanges(proposals, targets, grid, input) {
  if (proposals.length > maxCompletionChanges) throw RangeError("补全位置过多");
  const fields = new Map(targets.map(field => [field.key, field]));
  const reasons = [];
  let incompleteCalculation = false;
  const changes = proposals.map(change => {
    const target = change?.target;
    const calculation = change?.calc ?? change?.insert?.calc;
    if (change?.missing && grid && grid.cells[target]) return null;
    if (change?.missing || (calculation && target !== "pAfter")) {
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
    if (grid && Object.hasOwn(grid.cells,target) &&
        [change?.insert, change?.replace?.new_text, change?.new_text].includes("数据缺失"))
      throw RangeError("标记数据缺失需要引用缺少的输入格");
    if (typeof change?.insert === "string") return {target, old_text:"", new_text:change.insert};
    const {old_text, new_text} = change?.replace || change || {};
    if (typeof old_text !== "string" || typeof new_text !== "string" ||
        (/[\p{L}\p{N}]/u.test(old_text) && new_text.trim() && !/[\p{L}\p{N}]/u.test(new_text)))
      throw RangeError("补全未能保留原有文字或代码");
    return {target, old_text, new_text};
  }).filter(Boolean);
  checkSize(changes);
  const resolved = targetEdits(targets, changes, input.before);
  if (!resolved.length) return;
  const summary = proposals.find(change => change.target === "pAfter" && change.calc);
  if (summary && incompleteCalculation) {
    const independent = changes.filter(change => change.target !== "pAfter");
    return resolved.some(edit => edit.target !== "pAfter") ? {changes:independent, reason:reasons.join("；")} : undefined;
  }
  if (summary) {
    if (!input.documentLayout || !grid || typeof summary.insert !== "string" || !summary.insert.includes("{{value}}"))
      throw RangeError("汇总说明缺少数值插入位置");
    const cells = {...grid.cells};
    for (const edit of resolved) {
      if (!Object.hasOwn(cells, edit.target)) continue;
      const original = cells[edit.target], field = fields.get(edit.target);
      if (!original.endsWith(field.text)) throw RangeError("单元格原文与可编辑位置不一致");
      const offset = original.length - field.text.length;
      cells[edit.target] = original.slice(0, offset + edit.from) + edit.content + original.slice(offset + edit.to);
    }
    const summaryChange = changes.find(change => change.target === "pAfter");
    try {
      const value = calculateReferences(summary.calc, {cells});
      const numeric = /^[+-]?\d+(?:\.\d+)?/.exec(value)[0];
      summaryChange.new_text = summary.insert.replaceAll("{{value}}", numeric);
    } catch (error) {
      if (!reasons.length || !(error instanceof RangeError)) throw error;
      changes.splice(changes.indexOf(summaryChange), 1);
    }
  }
  return reasons.length ? {changes, reason:reasons.join("；")} : {changes};
}

export function completionReply(output, input, targets, grid, {uncertainTotal, explicit, preserved}) {
  const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(output);
  const response = JSON.parse(fenced?.[1] ?? output);
  const keys = Object.keys(response ?? {});
  if (keys.length !== 1) throw RangeError("补全建议须使用一种返回格式");
  if (keys[0] === "advice" && typeof response.advice === "string") {
    const advice = response.advice.trim().slice(0, 300);
    return advice ? {advice} : undefined;
  }
  if (keys[0] === "changes" && Array.isArray(response.changes) && targets.length) {
    if (!response.changes.length) return;
    if (response.changes.length > maxCompletionChanges) throw RangeError("补全位置过多");
    const verified = new Set(explicit.map(change => change.target));
    const combined = [...explicit, ...response.changes.filter(change => !verified.has(change?.target) && !preserved.has(change?.target))].slice(0, maxCompletionChanges);
    const proposals = uncertainTotal ? combined.filter(change =>
      change?.target !== uncertainTotal || missingAmountInputs(grid, uncertainTotal, change.missing ?? change.calc?.refs)) : combined;
    return proposedChanges(proposals, targets, grid, input);
  }
  if (explicit.length || preserved.has(targets.find(field => !field.append)?.key)) return;
  if (input.tables) throw RangeError("多表建议须通过 changes 指定完整的目标标识");
  if (uncertainTotal) return;
  const suffix = String(input.editableAfter || "").slice(0, 1000);
  let list;
  if (keys[0] === "calc" && grid && input.cursorAt === "empty") {
    list = [{old_text:"", new_text:calculateCell(response.calc, grid, input.table.target)}];
  } else if (keys[0] === "insert" && typeof response.insert === "string") {
    let content = response.insert;
    if (!content.trim()) return;
    // A list prefix would split an existing paragraph when inserted at its start.
    if (input.cursorAt === "start" && typeof input.codeLanguage !== "string" && input.blockPath === "paragraph" &&
        /^\S/.test(suffix) && !/[\r\n]/.test(content)) content = content.replace(/^\d{1,9}[.)][ \t]+(?=\S)/, "");
    list = [{old_text:"", new_text:content}];
  } else if (keys[0] === "list") {
    list = response.list;
  } else throw RangeError("补全模型返回了未识别的建议格式");
  checkSize(list);
  const edits = cursorEdits(suffix, list, String(input.before || "").slice(-3500));
  if (!edits.length) return;
  if (input.format === "list") return {list:edits.map(({from, to, content}) => ({
    old_text:suffix.slice(from, to), new_text:content,
  }))};
  const first = edits[0];
  if (input.editableAfter === undefined) return {text:first.content};
  return {edit:{keep:suffix.slice(0, first.from), remove:suffix.slice(first.from, first.to), insert:first.content}};
}
