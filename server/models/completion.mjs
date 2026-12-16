import { completionReply, isCompletionComment } from "./completion-output.mjs";
import { fault } from "../storage.mjs";
import { calculationGrid } from "./table-calculation.mjs";
import { targetCount, targetChars } from "../../shared/completion-targets.mjs";
import { hasCompletionMaterial } from "../../shared/completion-fallback.mjs";
import { completionImageLimit, completionImageChars, inlineImage } from "../../shared/completion-images.mjs";
import { completionTableLimit, tableCellLimit, tableTextLimit } from "../../shared/table-cells.mjs";
import { complete } from "./client.mjs";
import { documentCompletionTools, documentToolChanges } from "./document-completion-tools.mjs";
import { modelConfig } from "./providers.mjs";
import { codeCompletionPrompt, cleanCodeChanges } from "./code-completion.mjs";
import { proseCompletionPrompt, proseContext } from "./prose-completion.mjs";
import { documentTableMessages } from "./table-completion-prompts.mjs";
import { workbookSuggestions } from "./cell-completion.mjs";
import { activeTableSnapshot, referenceTableSnapshots } from "./document-table-context.mjs";

function completionTables(input) {
  if (input.codeLanguage !== undefined || !input.documentLayout || !Array.isArray(input.tables)) return;
  if (input.tables.length < 2 || input.tables.length > completionTableLimit) fault("补全表格数量无效");
  const budget = { cells: tableCellLimit, chars: tableTextLimit };
  let previous = 0;
  return input.tables.map(table => {
    const grid = calculationGrid(table, budget);
    const ordinal = Number(/^T([1-9]\d{0,5})$/.exec(table?.id)?.[1]);
    if (!grid || !(ordinal > previous)) fault("补全表格标识无效");
    previous = ordinal;
    return {...grid, id:table.id, leadIn:String(table.leadIn || "").slice(-1500)};
  });
}

function writableTargets(input) {
  if (!Array.isArray(input.targets)) return [];
  const tableIds = Array.isArray(input.tables) && new Set(input.tables.map(t => t?.id));
  const withTable = input.documentLayout && (input.table || input.tables);
  const address = tableIds ? /^T[1-9]\d{0,5}\.[A-Z]{1,3}[1-9]\d{0,5}$/ :
    withTable ? /^[A-Z]{1,3}[1-9]\d{0,5}$/ : /^L[1-9]\d*$/;
  const maxTargets = targetCount + (withTable ? tableCellLimit + 1 : 0);
  let remaining = targetChars + (withTable ? tableTextLimit : 0);
  return input.targets.slice(0, maxTargets).filter(field => {
    if (!field || typeof field.key !== "string" || typeof field.text !== "string" || field.text.length > remaining) return false;
    if (!address.test(field.key) && !(input.documentLayout && /^p(?:[1-9]\d?|After)$/.test(field.key))) return false;
    if (tableIds && field.key.includes(".") && !tableIds.has(field.key.split(".")[0])) return false;
    remaining -= field.text.length;
    return true;
  }).map(({key,text,append}) => ({key,text,append:append === true}));
}

function completionMessages(title, input, grid = calculationGrid(input.table), targets = writableTargets(input), tables = completionTables(input)) {
  if (input.cellContext) return documentTableMessages(title, input);
  const { before, after, editableAfter, codeLanguage, blockPath, cursorAt, atFileEnd, previous } = input;
  const code = typeof codeLanguage === "string";
  const structured = !code && input.documentLayout === true && !!(grid || tables);
  const table = !code && !tables && (structured || input.table?.target && Array.isArray(input.table.fields)) ? input.table : null;
  const nearby = !code && Array.isArray(input.images) ? input.images.slice(0, completionImageLimit).filter(Boolean) : [];
  const images = nearby.filter(img =>
    typeof img?.url === "string" && img.url.length <= completionImageChars && inlineImage.test(img.url) &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(img.url.slice(img.url.indexOf(",") + 1)));

  const suffix = String(editableAfter || "").slice(0, 1000);
  const canCorrect = /\S/.test(suffix);
  const messages = [
    { role:"system", content:code ? codeCompletionPrompt(input) : proseCompletionPrompt(input,{structured,table}) },
    {
      role: "user",
      content: JSON.stringify({
        ...(typeof input.doc === "string" && {id:input.doc}),
        ...(input.referenceTables?.length && {referenceTables:input.referenceTables}),
        title: String(title || "").slice(0, 240), before: String(before || "").slice(-3500),
        after: String(after || "").slice(0, 1000),
        ...(!code && {structure:input.structure, recentEdits:input.recentEdits}),
        ...(typeof input.contextSample === "string" && input.contextSample.trim() && {contextSample:input.contextSample.slice(0, 300)}),
        ...(canCorrect && { editableAfter: suffix }),
        ...(Number.isSafeInteger(input.cursor?.position) && Number.isSafeInteger(input.cursor?.blockOffset) &&
          {cursor:{position:input.cursor.position, blockOffset:input.cursor.blockOffset,
            ...(code && {lineBefore:String(before || "").split("\n").at(-1).slice(-500),
              ...(Number.isSafeInteger(input.cursor.line) && Number.isSafeInteger(input.cursor.column) &&
                {line:input.cursor.line,column:input.cursor.column})}),
            ...(targets.some(t => t.key === input.cursor.target) && {target:input.cursor.target})}}),
        ...(typeof input.boundary === "string" && { boundary: input.boundary.slice(0, 40) }),
        ...(typeof blockPath === "string" && { blockPath: blockPath.slice(0, 240) }),
        ...(typeof cursorAt === "string" && { cursorAt: cursorAt.slice(0, 12), atFileEnd: atFileEnd === true }),
        ...(targets.length && { targets: structured ? targets.map(field =>
          field.append && (grid?.cells[field.key] === field.text || tables?.some(t =>
            field.key.startsWith(t.id + ".") && t.cells[field.key.slice(t.id.length + 1)] === field.text))
            ? field.key : field) : targets }),
        ...(tables && {tables}),
        ...(nearby.length && {images:nearby.map(img => ({location:String(img.location || "").slice(0,80),
          alt:String(img.alt || "").slice(0,160), ...(!images.includes(img) && {unavailable:true})}))}),
        ...(table && { table: { width:table.width,height:table.height,cells:table.cells, ...(/^T[1-9]\d{0,5}$/.test(table.id) && {id:table.id}), ...(structured && table.leadIn && {leadIn:String(table.leadIn).slice(-1500)}), ...(table.target && {target: { row: Number(table.target.row), column: Number(table.target.column), header: String(table.target.header || "").slice(0, 200) },
          fields: (table.fields || []).slice(0, 33).filter(Array.isArray).map(pair => pair.slice(0, 2).map(value => String(value).slice(0, 200))) }) } }),
        ...(code && { codeLanguage: codeLanguage.slice(0, 80) }),
        ...(!code && !structured && {cursorLine:{
          left:String(before || "").split("\n").at(-1).slice(-160),
          right:targets.find(t => t.key === input.cursor?.target)?.text.slice(0,160) ?? "",
        }}),
        ...(previous && { previousSuggestion: JSON.stringify(previous).slice(0, 4000) }),
      }),
    },
  ];
  if (images.length) messages[1].content = [{type:"text", text:messages[1].content},
    ...images.map(img => ({type:"image_url", image_url:{url:img.url}}))];
  return messages;
}

// Use the provider's published input modalities when this connection has a catalog match.
// Custom gateways can expose vision-capable models under their own IDs.
async function acceptsImages(config) {
  const {getBuiltinProviders, getBuiltinModels} = await import("@earendil-works/pi-ai/providers/all");
  const host = new URL(config.base).host;
  for (const provider of getBuiltinProviders()) {
    const entry = getBuiltinModels(provider).find(m => m.id === config.model &&
      m.baseUrl && URL.canParse(m.baseUrl) && new URL(m.baseUrl).host === host);
    if (entry) return entry.input.includes("image");
  }
  return true;
}

export async function suggestCompletion(title, input, signal, config) {
  if (input.workbookContext !== undefined) return workbookSuggestions(title,input,config,signal);
  const {modelId} = input;
  const active = activeTableSnapshot(input);
  if (active) input = active.snapshot;
  const tables = completionTables(input);
  const single = active ? input.table : !tables && typeof input.codeLanguage !== "string" ? calculationGrid(input.table) : undefined;
  const referenceTables = referenceTableSnapshots(input,tables || (single ? [input.table] : []));
  let grid = tables ? {cells:Object.fromEntries(tables.flatMap(t =>
    Object.entries(t.cells).map(([key,value]) => [t.id + "." + key,value])))} : single;
  if (referenceTables.length) {
    const qualified = [...referenceTables, ...(single ? [{...single,id:input.table.id}] : [])];
    grid = {cells:{...grid?.cells,...Object.fromEntries(qualified.flatMap(t =>
      Object.entries(t.cells).map(([key,value]) => [t.id + "." + key,value])))}};
  }
  const targets = active ? input.targets : writableTargets(input);
  if (!active && !referenceTables.length && !hasCompletionMaterial(input))
    return {changes:[]};
  config ??= modelConfig("completion", modelId);
  const table = single ? {...input.table, ...single} : undefined;
  const snapshot = {...input, table, tables, targets, referenceTables,
    ...(!input.cellContext && typeof input.codeLanguage !== "string" && proseContext(input))};
  if (Array.isArray(input.images) && input.images.length && !(await acceptsImages(config)))
    snapshot.images = input.images.slice(0, completionImageLimit).map(img => ({location:img?.location, alt:img?.alt}));
  const messages = completionMessages(title, snapshot, grid, targets, tables);
  const tools = documentCompletionTools(snapshot);
  const calls = await complete(config, messages, 8192, signal, {tools});
  try {
    const proposal = documentToolChanges(calls, snapshot, active?.resolveCell);
    const changes = typeof snapshot.codeLanguage === "string" ? cleanCodeChanges(proposal.changes,snapshot) : proposal.changes;
    const result = completionReply(changes, snapshot, targets, grid);
    if (proposal.tables?.length) result.tables = proposal.tables;
    const cellEdits = proposal.cellEdits?.filter(edit => !isCompletionComment(edit.value));
    if (cellEdits?.length) result.cellEdits = cellEdits;
    if (active) for (const edit of [...result.changes,...(result.cellEdits ?? [])]) edit.target = active.aliases.get(edit.target);
    return result;
  } catch (error) {
    if (error instanceof SyntaxError) fault("补全工具参数不是完整的 JSON", 502);
    if (!(error instanceof Error) || error.status) throw error;
    fault("补全工具参数与当前快照不符：" + error.message, 502);
  }
}
