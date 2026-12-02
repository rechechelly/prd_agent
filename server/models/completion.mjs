import { completionReply, proposedChanges } from "./completion-output.mjs";
import { explicitRowCalculations, preservedTableTargets } from "./table-formulas.mjs";
import { fault } from "../storage.mjs";
import { calculationGrid, columnTotal, missingAmountInputs, monthlyTotals } from "./table-calculation.mjs";
import { targetCount, targetChars, maxCompletionChanges } from "../../shared/completion-targets.mjs";
import { fallbackCompletion, hasCompletionMaterial } from "../../shared/completion-fallback.mjs";
import { completionImageLimit, completionImageChars, inlineImage } from "../../shared/completion-images.mjs";
import { cellAddress, completionTableLimit, tableCellLimit, tableTextLimit } from "../../shared/table-cells.mjs";
import { complete } from "./client.mjs";
import { modelConfig } from "./providers.mjs";

function completionTables(input) {
  if (input.codeLanguage !== undefined || !input.documentLayout || !Array.isArray(input.tables)) return;
  if (input.tables.length < 2 || input.tables.length > completionTableLimit) fault("补全表格数量无效");
  const budget = { cells: tableCellLimit, chars: tableTextLimit };
  return input.tables.map((table,i) => {
    const grid = calculationGrid(table, budget);
    if (!grid || table.id !== "T" + (i+1)) fault("补全表格标识无效");
    return {...grid, id:table.id, leadIn:String(table.leadIn || "").slice(-1500)};
  });
}

function writableTargets(input) {
  if (input.format !== "list" || !Array.isArray(input.targets)) return [];
  const address = input.tables ? /^T[1-3]\.[A-Z]{1,3}[1-9]\d{0,5}$/ : /^[A-Z]{1,3}[1-9]\d{0,5}$/;
  const withTable = input.documentLayout && (input.table || input.tables);
  const maxTargets = targetCount + (withTable ? tableCellLimit + 1 : 0);
  let remaining = targetChars + (withTable ? tableTextLimit : 0);
  return input.targets.slice(0, maxTargets).filter(field => {
    if (!field || typeof field.key !== "string" || typeof field.text !== "string" || field.text.length > remaining) return false;
    if (!address.test(field.key) && !(input.documentLayout && /^p(?:[1-9]\d?|After)$/.test(field.key))) return false;
    remaining -= field.text.length;
    return true;
  }).map(({key,text,append}) => ({key,text,append:append === true}));
}

export function completionMessages(title, input, grid = calculationGrid(input.table), targets = writableTargets(input), tables = completionTables(input)) {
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
    {
      role: "system",
      content: [
        "你提供按 Tab 即写入编辑器的补全。根据当前快照，在光标处或后续可编辑位置续写缺失内容、直接纠正具体错误。只返回一个 JSON 对象。insert 和 new_text 的内容会原样进入文件，只填写最终正文、单元格值或代码。禁止附带对作者的诊断、追问或修改步骤，也不要把这些话写进正文、表后说明或代码注释。",
        input.trigger === "manual" ? "用户双按 Tab 主动索要建议。结合上下文推断下一步，在可编辑范围中找出最有价值的续写和修正。" : "用户正在输入。优先给出能直接采纳、贴合当前意图的续写或局部修正。",
        "先读 before 和 after，再逐一检查可编辑目标。即使当前行或单元格完整，后面仍可能需要修改。优先补全未写完的内容、落实注释或已有规律，然后核对前后是否一致。保留正确内容、原有格式和光标前的文字。正文通常续写一句到一个短段落，代码补齐一个局部逻辑，表格可批量处理有相同依据的格子。跳过无法核实的位置，返回其余有依据的改动。若整个范围都没有可直接写入的内容，返回 " + (structured || targets.length > 1 ? '{"changes":[]}' : '{"list":[]}') + "。",
        code
          ? "代码应保留缩进与语言风格。根据已出现的定义、函数签名、用途和注释，续写实现，核对标签与括号闭合、语法错误、拼写、参数名和调用是否一致。检查后续行。只调整有证据的错误，保持已有 API 和行为。"
          : "根据段落、标题、列表和已有业务口径自然续写，或修正错别字、遗漏、歧义与术语不一致。一句涉及多个角色时，用上下文能确定的角色名消除指代歧义，保留原职责。按已有层级写 Markdown：续写同级列表项用换行和原列表标记，新开独立段落或列表用空行，子列表才缩进。图片可供参考，保留图片及结构。新事实、业务规则和金额需要有依据。",
        structured || table ? "结合表前说明、表头、同行和同列的样例，按顺序检查光标后的所有可编辑格，包括已填值和空格。表头或表前说明给出统一公式时，检查每个可写目标的已有结果，返回所有能核实的填空和纠错。既可推导缺值，也可纠正错字、将单位和数值格式与同口径样例统一，或用 calc 按明确的取数规则重算错误结果。区分单价和已含数量的费用；缺乏依据时保留已有金额。计算空金额格缺少具体输入时，用 {\"target\":\"C3\",\"missing\":[\"B3\"]} 指明缺项所在格，编辑器会在 C3 预览「数据缺失」并说明原因。零是有效数据。" : "",
        structured || targets.length > 1 ? [
          '返回 {"changes":[{"target":"目标键","insert":"新增内容"}]}。使用 targets 里的键，一次给出最多 ' + maxCompletionChanges + ' 项最有价值的建议，每处最多一项。insert 在光标处插入，标有 append 的目标在末尾追加。纠错使用 {"target":"目标键","replace":{"old_text":"可编辑文字中的唯一原文","new_text":"修正后的文字"}}。只返回实际发生变化的位置。',
          structured ? 'p1 等是正文，pAfter 是表后的正文。单元格以坐标标记；targets 中单独列出的坐标表示整格可编辑并在格末追加，其原文见 cells。多表用 T1.D2、T2.D2 区分。表格计算使用 {"target":"D2","calc":{"op":"product","refs":["B2","C2"]}}，可选 unit；单表使用普通坐标，多表使用带表标识的坐标。支持 sum、difference、product、quotient、average、value，可引用单元格、矩形范围或数字常量。表后汇总可以使用 {"target":"pAfter","insert":"合计 {{value}} 元。","calc":{"op":"sum","refs":["D2:D4"]}} 汇总本组修改后的数值。' :
            'L1 的 text 是光标后的可编辑部分，后续 L2 等是各自的可编辑文本。阅读 before 中的前缀，续写时只返回缺少的字符。'
        ].join("\n") : [
          '光标在 before 与 after 之间。返回 {"insert":"缺少的内容"}。例如段首“统保存记录”可在光标处插入“系”。',
          canCorrect ? '需纠正已有文字时返回 {"list":[{"old_text":"原文","new_text":"修正内容"}]}。old_text 必须在 editableAfter 中唯一匹配，各项互不重叠。' : "保留前后文，在当前光标处插入。",
          table && grid ? '空单元格的数值可返回 {"calc":{"op":"sum","refs":["A2:B2"]}}，只使用快照中有依据的数值。' : "",
        ].filter(Boolean).join("\n"),
        previous ? "已提供上一次建议。结合上下文寻找另一种有依据的补全。" : "",
      ].filter(Boolean).join("\n"),
    },
    {
      role: "user",
      content: JSON.stringify({
        ...(typeof input.doc === "string" && {id:input.doc}),
        title: String(title || "").slice(0, 240), before: String(before || "").slice(-3500),
        after: String(after || "").slice(0, 1000),
        ...(typeof input.contextSample === "string" && input.contextSample.trim() && {contextSample:input.contextSample.slice(0, 300)}),
        ...(canCorrect && { editableAfter: suffix }),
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
        ...(table && { table: { ...grid, ...(structured && table.leadIn && {leadIn:String(table.leadIn).slice(-1500)}), ...(table.target && {target: { row: Number(table.target.row), column: Number(table.target.column), header: String(table.target.header || "").slice(0, 200) },
          fields: (table.fields || []).slice(0, 33).filter(Array.isArray).map(pair => pair.slice(0, 2).map(value => String(value).slice(0, 200))) }) } }),
        ...(code && { codeLanguage: codeLanguage.slice(0, 80) }),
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
  const tables = completionTables(input);
  const grid = tables ? {cells:Object.fromEntries(tables.flatMap(t =>
    Object.entries(t.cells).map(([key,value]) => [t.id + "." + key,value])))} :
    typeof input.codeLanguage === "string" ? undefined : calculationGrid(input.table);
  const targets = writableTargets(input);
  // Keep a proven total as a fallback. The model still checks subsequent cells and prose.
  let fallback, uncertainTotal;
  if ((!input.documentLayout || input.table?.standalone) && !input.images?.length && grid && input.cursorAt === "empty" && input.format === "list") {
    const total = columnTotal(input.table, grid);
    if (total === null) {
      const {row, column} = input.table.target;
      uncertainTotal = cellAddress(row, column);
      const why = missingAmountInputs(grid, uncertainTotal, [cellAddress(2, column) + ":" + cellAddress(row-1, column)]);
      if (why) fallback = {list:[{old_text:"", new_text:"数据缺失"}], reason:why};
    }
    if (typeof total === "string") fallback = { list: [{old_text:"", new_text:total}] };
    else if (targets.length > 1) {
      const changes = monthlyTotals(input.table, grid, targets, maxCompletionChanges);
      if (changes?.length) fallback = { changes };
    }
  }
  const preserved = grid ? preservedTableTargets(input, targets, grid) : new Set();
  const explicit = grid ? explicitRowCalculations(input, targets, grid, preserved) : [];
  if (explicit.length) fallback = proposedChanges(explicit, targets, grid, input);
  const empty = input.format === "list" ? {list:[]} : input.editableAfter === undefined ? {text:""} : {edit:null};
  if (!hasCompletionMaterial(input)) return empty;
  function local(reason) {
    if (input.format !== "list") return empty;
    const suggestion = fallbackCompletion(input, {targets, proven:fallback});
    return reason ? {...suggestion, reason:[suggestion.reason, reason].filter(Boolean).join("。")} : suggestion;
  }
  try {
    config ??= modelConfig("completion", input.modelId);
    const modelInput = input.images?.length && !(await acceptsImages(config)) ? {...input, images:undefined} : input;
    const messages = completionMessages(title, modelInput, grid, targets, tables);
    const budget = targets.length > 16 ? 4096 : targets.length > 1 ? 2048 : 1024;
    const output = await complete(config, messages, budget, signal, {json:true});
    const result = completionReply(output, input, targets, grid, {uncertainTotal, explicit, preserved});
    return result ?? local();
  } catch (error) {
    signal?.throwIfAborted();
    if (error.status < 500 && error.status !== 409) throw error;
    return local(error instanceof SyntaxError ? "模型未返回有效 JSON" : error.message);
  }
}
