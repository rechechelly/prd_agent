import { cursorEdits } from "../../shared/online-file-edit.mjs";
import { fault } from "../storage.mjs";
import { calculationGrid, calculateCell, calculateReferences, columnTotal, monthlyTotals } from "./table-calculation.mjs";
import { targetEdits, targetCount, targetChars } from "../../shared/completion-targets.mjs";
import { completionImageLimit, completionImageChars, inlineImage } from "../../shared/completion-images.mjs";
import { completionTableLimit } from "../../shared/table-cells.mjs";
import { complete } from "./client.mjs";

function completionTables(input) {
  if (input.codeLanguage !== undefined || !input.documentLayout || !Array.isArray(input.tables)) return;
  if (input.tables.length < 2 || input.tables.length > completionTableLimit) fault("补全表格数量无效");
  return input.tables.map((table,i) => {
    const grid = calculationGrid(table, input.tables.length);
    if (!grid || table.id !== "T" + (i+1)) fault("补全表格标识无效");
    return {...grid, id:table.id, leadIn:String(table.leadIn || "").slice(-1500)};
  });
}

function writableTargets(input) {
  if (input.format !== "list" || !Array.isArray(input.targets)) return [];
  const address = input.tables ? /^T[1-3]\.[A-Z]{1,3}[1-9]\d{0,5}$/ : /^[A-Z]{1,3}[1-9]\d{0,5}$/;
  let remaining = targetChars;
  return input.targets.slice(0, targetCount).filter(field => {
    if (!field || typeof field.key !== "string" || typeof field.text !== "string" || field.text.length > remaining) return false;
    if (!address.test(field.key) && !(input.documentLayout && /^p(?:[1-8]|After)$/.test(field.key))) return false;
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
      content: structured ? [
        "根据光标附近的文档、已有数据和用户写下的说明，提出一组有依据的原位修改。保留已有内容和排版。只返回 JSON，没有建议时返回空 changes。",
        '格式为 {"changes":[{"target":"目标键","insert":"新增内容"}]}。只使用 targets 列出的 key，每处最多一项。p1 是光标所在文本片段（若存在），pAfter 是表后的正文位置，大写坐标是现有单元格。append 为真时 insert 追加在该段或格的末尾。正文支持 Markdown 块。纠错用 replace:{old_text,new_text}，原文必须逐字匹配。',
        tables ? 'tables 是按文档顺序排列的当前快照，leadIn 是每张表前面的说明。每张表的 cells 使用表内坐标；返回的目标和引用带上对应表的 id，例如 {"target":"T2.D2","calc":{"op":"product","refs":["T2.B2","T2.C2"]}}。pAfter 在最后一张表之后。按每张表适用的规则选取全部运算项，包括规则中的系数。若表后文字包含数值汇总，使用 {"target":"pAfter","insert":"合计 {{value}} 元。","calc":{"op":"sum","refs":["T1.D2","T2.D2"]}}。按实际范围列出引用，程序会用本组修改后的数值填入 {{value}}，单位写在正文中。' : '表后汇总可以用 {"target":"pAfter","insert":"合计 {{value}} 元。","calc":{"op":"sum","refs":["D2:D3"]}}，引用本组修改后的单元格。',
        '每个单元格修改均基于当前快照。每项在 insert、replace、calc 中选一项，与 target 同级。calc 包含 op、refs 和可选的 unit。支持 sum、difference、product、quotient、average、value，refs 引用快照内的单元格、范围或数字常量。多处修改同时应用。',
        previous ? "请提供与上次不同的建议。" : "",
      ].filter(Boolean).join("\n") : [
        targets.length > 1 ? "你是编辑器的多位置补全引擎。一次检查所有 targets，并在一组建议中返回全部有明确依据的修改。只返回 JSON。" : '你是编辑器中的光标补全。光标位于 before 和 after 之间。只返回纯 JSON。续写时返回 {"insert":"要插入的内容"}，只写缺少的部分，由编辑器直接插入光标处。无需建议时返回 {"insert":""}。',
        targets.length > 1 ? '识别光标处以及后续 targets 中重复且明确的待补内容。相同规则可一次补全多处。只补有依据的位置，不强行写满。' : '先把光标两侧拼起来阅读。能用几个字符补齐词语、语句或标签时，只补缺的字符，补完即停。例如段首的“统保存记录”只需 {"insert":"系"}。',
        targets.length > 1 ? "" : canCorrect
          ? '只有需要修改已有文字时才返回 {"list":[{"old_text":"原文","new_text":"修正内容"}]}。每项 old_text 须在 editableAfter 内逐字唯一匹配，彼此不重叠。重复文字要带上能区分目标的相邻原文，在 new_text 中保留这些上下文。'
          : "此处仅可插入。保留光标两侧已有的文字和换行。",
        code
          ? 'cursorAt 表示当前代码行内的位置。保留源码缩进和换行。例如 before 以 <title 结尾、下一行已有 <style>，可返回 {"insert":">页面标题</title>"}。'
          : "cursorAt 表示当前段落内的位置。使用 Markdown，保留原段落的排版。补缺字时只填缺字，段首不自行加序号。新业务规则需要前后文支持，无法推断时返回空建议。另起段落或列表时保留开头的换行。boundary 表示可编辑后文结束处的节点类型。图片是独立节点，可参考随请求附上的图片；保留原图。按上下文需要可用 Markdown 插入结构化内容。",
        table ? "光标在表格中。table.target 指明单元格及列标题，fields 是当前行的［表头，值］。依照目标列填当前单元格，优先用同一行的数据推导结果。年度合计按合同有效期与目标年度的交集计算，月费已含数量时不再乘数量。完整计费月按月费计算；零星天数且缺少折算口径时不编造金额。只返回该单元格缺少的结果及必要单位。金额列只填金额，不附算式或解释。" : "",
        table && grid ? [
          "table.cells 以 A1 坐标给出表内可用单元格，第一行为 1，第一列为 A；height、width 是完整尺寸。按行标题、列标题、已有示例和表格定义选择取数方向。目标是总结或合计行时纵向取同列明细；合计列横向取同口径各列；按名称查找可引用表内其他行列交点。数量、单价、月费、年费和一次性支出须按目标列区分。",
          '空单元格的数值建议用 {"calc":{"op":"sum","refs":["F2:F8","F10"],"unit":"元"}}。应用将实际取值计算。refs 可用单元格、矩形范围和表中可以推导的数字常量；支持 sum、difference、product、quotient、average、value。差与商按顺序取两个操作数。举例：单价乘数量用 product；按名称取值用 value；全年月费可用 product 引用月费格与 12。不要自行心算长串金额。',
          "总结要覆盖所有相应明细，跳过标题、自身、重复小计；只汇总小计时确保覆盖分组且不再添加对应明细。空白不等于零。缺失地址可能是合并或超出上下文预算，不能用可见部分冒充全表合计。条件或折算口径不足时返回空建议。文本续写仍可用 insert。",
        ].join("\n") : "",
        canCorrect && input.format !== "list" ? "最多返回一项修正。" : "",
        code ? "返回前把建议放回 before 和 after 之间检查语法，保留补全所需的结束符。如果后文没有结束标签的 >，在建议中补齐。" : "",
        !targets.length && input.trigger === "manual" ? (code ? "用户主动请求代码补全，请优先补齐光标处的语法。"
          : "用户主动请求建议。段落已完整时可续写一句，只使用上下文已有的业务事实。") : "",
        targets.length > 1 ? '输出 {"changes":[{"target":"L1","insert":"要补的字符"},{"target":"L2","insert":"要补的字符"}]}。逐行识别同样缺失的单位、标点、文本或代码。保留示例的空格与格式。第一行 L1 的前缀已在 before 末尾；insert 插入光标处。后续行 insert 追加在行末，例如已有 foo() 只缺分号时传 {"target":"L2","insert":";"}。只有确实需要纠错时用 {"target":"L2","replace":{"old_text":"写错的片段","new_text":"完整修正片段"}}，旧片段必须在该行唯一。不可用后缀替换掉整行已有内容。表格用实际坐标，每格可给 insert 或 calc。所有有依据的位置一次返回，每处最多一项，没有建议返回空 changes。' : "",
        previous ? "用户要求换一版，请给出与上次不同的建议。" : "",
      ].filter(Boolean).join("\n"),
    },
    {
      role: "user",
      content: JSON.stringify({
        title: String(title || "").slice(0, 240), before: String(before || "").slice(-3500),
        after: String(after || "").slice(0, 1000), ...(canCorrect && { editableAfter: suffix }),
        ...(typeof input.boundary === "string" && { boundary: input.boundary.slice(0, 40) }),
        ...(typeof blockPath === "string" && { blockPath: blockPath.slice(0, 240) }),
        ...(typeof cursorAt === "string" && { cursorAt: cursorAt.slice(0, 12), atFileEnd: atFileEnd === true }),
        ...(targets.length && { targets }),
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

export async function suggestCompletion(config, title, input, signal) {
  const tables = completionTables(input);
  const grid = tables ? {cells:Object.fromEntries(tables.flatMap(t =>
    Object.entries(t.cells).map(([key,value]) => [t.id + "." + key,value])))} :
    typeof input.codeLanguage === "string" ? undefined : calculationGrid(input.table);
  const targets = writableTargets(input);
  if ((!input.documentLayout || input.table?.standalone) && !input.images?.length && grid && input.cursorAt === "empty" && input.format === "list") {
    const changes = targets.length > 1 && monthlyTotals(input.table, grid, targets);
    if (changes) return { changes };
    const total = columnTotal(input.table, grid);
    if (total === null) return { list: [] };
    if (total !== undefined) return { list: [{ old_text: "", new_text: total }] };
  }
  const modelInput = input.images?.length && !(await acceptsImages(config)) ? {...input, images:undefined} : input;
  const output = await complete(config, completionMessages(title, modelInput, grid, targets, tables), targets.length > 1 ? 2048 : 1024, signal, { json: true });
  const suffix = String(input.editableAfter || "").slice(0, 1000);
  let edits;
  try {
    const response = JSON.parse(output);
    const keys = Object.keys(response ?? {});
    if (tables && (keys.length !== 1 || keys[0] !== "changes")) throw RangeError("多表建议须通过 changes 指定完整的目标标识");
    if (keys.length === 1 && keys[0] === "changes" && targets.length && Array.isArray(response.changes)) {
      if (response.changes.length > targetCount) throw RangeError("补全位置过多");
      const changes = response.changes.map(change => {
        if (typeof change?.insert === "string") return {target:change.target, old_text:"", new_text:change.insert};
        const calculation = change?.calc ?? change?.insert?.calc;
        if (!calculation) {
          const {old_text, new_text} = change?.replace || change || {};
          if (typeof old_text !== "string" || typeof new_text !== "string" ||
              (/[\p{L}\p{N}]/u.test(old_text) && new_text.trim() && !/[\p{L}\p{N}]/u.test(new_text)))
            throw RangeError("补全未能保留原有文字或代码");
          return {target:change.target, old_text, new_text};
        }
        const field = targets.find(t => t.key === change.target);
        if (!field || !grid || grid.cells[field.key] !== field.text || (field.text && !input.documentLayout))
          throw RangeError("无效的表格计算位置");
        return {target:field.key, old_text:field.text, new_text:calculateCell(calculation,grid,field.key,!!field.text)};
      });
      const resolved = targetEdits(targets, changes);
      const summary = input.documentLayout && grid && response.changes.find(c => c.target === "pAfter" && c.calc);
      if (summary) {
        if (typeof summary.insert !== "string" || !summary.insert.includes("{{value}}"))
          throw RangeError("汇总说明缺少数值插入位置");
        const cells = {...grid.cells};
        for (const edit of resolved) {
          if (!Object.hasOwn(cells,edit.target)) continue;
          const original = cells[edit.target];
          const field = targets.find(t => t.key === edit.target);
          if (!original.endsWith(field.text)) throw RangeError("单元格原文与可编辑位置不一致");
          const offset = original.length - field.text.length;
          cells[edit.target] = original.slice(0,offset+edit.from) + edit.content + original.slice(offset+edit.to);
        }
        const value = calculateReferences(summary.calc,{cells});
        const numeric = /^[+-]?\d+(?:\.\d+)?/.exec(value)[0];
        changes.find(c => c.target === "pAfter").new_text = summary.insert.replaceAll("{{value}}",numeric);
      }
      return { changes };
    }
    if (keys.length === 1 && keys[0] === "calc" && grid && input.cursorAt === "empty") {
      edits = [{ from: 0, to: 0, content: calculateCell(response.calc, grid, input.table.target) }];
    } else if (keys.length === 1 && keys[0] === "insert" && typeof response.insert === "string") {
      let content = response.insert;
      // A one-line prefix joins the existing paragraph. A Markdown list here
      // would split the user's sentence into separate blocks on acceptance.
      if (input.cursorAt === "start" && typeof input.codeLanguage !== "string" &&
          input.blockPath === "paragraph" && /^\S/.test(suffix) && !/[\r\n]/.test(content)) {
        content = content.replace(/^\d{1,9}[.)][ \t]+(?=\S)/, "");
      }
      edits = content ? [{ from: 0, to: 0, content }] : [];
    } else {
      if (keys.length !== 1 || keys[0] !== "list") throw Error("请返回 insert 字符串或 list 修改数组");
      edits = cursorEdits(suffix, response.list, String(input.before || "").slice(-3500));
    }
  } catch (error) {
    if (!(error instanceof RangeError))
      fault(error instanceof SyntaxError ? "补全模型未返回有效 JSON" : "补全建议无效：" + error.message, 502);
    if (input.format === "list") return { list: [], reason: error.message };
    edits = [];
  }
  if (input.format === "list") return { list: edits.map(({ from, to, content }) => ({
    old_text: suffix.slice(from, to), new_text: content,
  })) };
  // Cached editors predate list support and display a single suggestion.
  const first = edits[0];
  if (input.editableAfter === undefined) return { text: first?.content ?? "" };
  return { edit: first ? {
    keep: suffix.slice(0, first.from), remove: suffix.slice(first.from, first.to), insert: first.content,
  } : null };
}
