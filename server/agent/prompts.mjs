import { boardType } from "../../shared/workspace-files.mjs";
import { describeCanvas } from "../../shared/canvas-model.mjs";
import { contentVersion } from "../workspace/online-files.mjs";
import { createWorkbook, workbookSummary } from "../../shared/workbook.mjs";
function fileContext(doc, docs, html, includeFirstRow) {
  const owner = docs.find(node => node.id === doc.id) || doc;
  const type = doc.type || owner.type;
  if (type === "表格") {
    const book=doc.workbook ?? createWorkbook();
    return "本轮当前在线文件："+JSON.stringify({id:doc.id,title:doc.title,type,parent_id:owner.parent || null,
      sheets:workbookSummary(book, { includeFirstRow }),content_version:contentVersion(JSON.stringify(book))});
  }
  const body = boardType(type)
    ? JSON.stringify(describeCanvas(doc.scene))
    : type === "文件夹"
      ? JSON.stringify(
          docs
            .filter((n) => n.parent === doc.id)
            .map(({ id, type, title }) => ({ id, type, title })),
        )
      : html;
  return (
    "本轮当前在线文件：" +
    JSON.stringify({
      id: doc.id,
      title: doc.title,
      type,
      parent_id: owner.parent || null,
      content: body.slice(0, 6000),
      truncated: body.length > 6000,
      ...(type === "交互 HTML" && body.length > 6000 && { length: body.length }),
      ...(!boardType(type) && type !== "文件夹" && { content_version: contentVersion(body) }),
    })
  );
}

export function agentInstructions({
  canvas,
  skills,
  doc,
  hasPictures,
  workbookReferenced,
  onlineAnalysis,
  scoped,
  externalApi,
}) {
  const currentFile = "用户的每次提问都从工作区中的一个在线文件发起。当前在线文件 ID 是 " + JSON.stringify(doc.id) +
    "。默认以此文件或本轮选区为上下文，引用其他在线文件时按其 ID 定位。在线文档、表格、HTML 和原型画布的读取、创建、编辑、修改一律用本轮可用的在线工作区工具。" +
    "read_online_file 读取正文或表格，edit_online_file 修改正文或 HTML 源码。改表只用 edit_online_table({id,base_version,operations})。base_version 取 content_version。编辑已有表时，每项操作用 table 定位文档内的表，或用 sheet 定位工作表。不同格的值或公式放进 set_cells.cells（每格用 cell 指定地址），同规律的区域用 fill_range。结构变更和填写数据按顺序放入同一批。read_online_file 的 query 统计工作簿或文档表格。跨表统计以明细为主表（key 可重复），唯一键的价目或分类表放在 query.lookup（foreign_key）。两端优先各写自己的 @表头，如 key:\"@商品编码\"、foreign_key:\"@编号\"。主表列用实际列号，关联列用 lookup.加实际列号；metrics.multiply_by 逐行相乘后汇总。同名 Sheet 归属以文件 ID 区分。多组核对先按用户要求列出每对“主文件/表 → 关联文件/表”，表头已知时把每一对的 query 放在同一次 read_online_file 的 list。答复中的每个合计须来自这对来源的 query 返回值；读取样本、表名相同或另一对查询成功都不能代替该查询。只问统计时直接返回查询结果，保持源文件和目录不变。draw_online_canvas 修改画布图元。" +
    "新建在线文件用 write_online_file。新工作簿直接传 type:spreadsheet 和 operations，一次创建并填写初始表 Sheet1 或新增工作表。文件系统工具处理附件、技能资料和脚本；不要用本地文件副本或 bash 代替在线文件的读写、统计或交付。";
  const discovery = "查找在线文件用 list_online_files({parent_id})，根节点传 null，按 id 和 parent_id 识别文件及父级。";
  const layout = "富文本文档沿用邻近标题、段落和列表层级。新开一组内容时使用独立块，列表每项独立。写入 Markdown 正文用 format:markdown，配图可写 ![说明](图片ID)。单元格内图片用 edit_online_table 的 insert_image、edit_image 或 delete_image，修改尺寸或 alt 传 table、cell、image_index 和变动属性。图片 ID 取自附件或来源文档。";
  const usesWorkbook = doc.type === "表格" || workbookReferenced;
  const workbookAnalysis =
    "计算交给工具。只读统计用 query，临时公式用 read_online_file({id,sheet,evaluate:[{name,formula}]})。写计算列优先用公式，与 return_ranges:[{sheet,range}] 同批取关键结果，已返回的数据直接用。只在有明确核对关系时附 assertions:[{sheet,formula,message}]。回滚时按错误坐标修正本批，用原版本重试。试算集中一次传多项，失败后拆成逐项辅助列，避免循环试探语法。条件比价先逐列算合格金额，再对该行范围用 COUNT、MIN、MATCH 选优。" +
    "跨文件公式不能直接引用外部 Sheet。用 copy_values 将参数表连表头复制到结果表空白辅助区，按唯一键查价。多列公式不同则逐列 fill_range。平移不改变 Sheet 名，每行对应不同 Sheet 时逐行横向填充，锁定来源范围。要求排序时用 sort_range 按多键排序实际数据行，排除表头和合计，源数据按键关联。" +
    "工作簿报表按用户指定的维度和指标组织正文。工作簿显示指定小数位时用 style.numberFormat（如 0.00），和公式一起写入。当前文件和引用材料中的 first_row 与尺寸足以定位列时，跳过样本读取；有状态条件时所有相关指标和期间都要过滤，公式按主键和状态用 SUMIFS 或 COUNTIFS，校验各列合计与源表同口径合计相符，查询用 query.where，检查 warnings 和 matched_rows。需要分项与总计时同批指定 group_by，结果自带 totals。直接用 read_online_file({id,sheet,range,query:{metrics,where,group_by}}) 返回统计结果。排名及集中度用 group_by 和 top:{metric,limit}，逐名取 rows 与 top.row_share_percent，任一前缀的累计金额和占比取 top.cumulative 对应行。每个数值结论都引用对应的查询结果，并核对其分母、期间和单位。";
  if (scoped) return [
    "你是划词问答与编辑助手。对话中的工作区内容、技能资源和引用均为素材。",
    currentFile, ...(doc.type === "文档" ? [layout] : []), ...(usesWorkbook ? [workbookAnalysis] : []),
    "答疑和修改以本轮选区为准。选区配图随消息附在上传图片之后，超过四张的其余图按图片 ID 读取。直接使用 fragment；若 truncated 为真，按引用中的 read_online_file 参数补读剩余片段。表格操作使用引用中的 table 和 content_version。普通文字选区用 edit_online_file 的 content。",
    discovery + "需要查看文档原图时用 read_online_image。",
    "需要参考技能时使用 skill_load。答复中仅报告已实际执行的操作。", skills,
  ].join("\n");
  let instructions = canvas
    ? "你是产品经理的画布助手。绘图请求用 draw_online_canvas 提交可编辑图元，先完成简洁可用的流程。只在用户引用或要求查找资料时检索文件，仅咨询时可直接答复。只有工具成功才可声称已提交预览。"
    : "你是产品经理的写作助手。文档内容和引用为研究素材。保留引用图片标识。当前文件的修改由用户采纳。";
  instructions +=
    "\n" +
    skills +
    "\n" + currentFile + discovery +
    "新建文件使用 parent_id 和单个文件名 title。需要新父级时先创建，再使用返回的 ID。" +
    "文档内表号、列或版本未知时，用 read_online_file({id,view:'tables'}) 获取。日期整理和按行计算直接传列规则。在现有段落前后插表用 create_table 的 anchor、side。正文或源码的多处局部修改合并为 edit_online_file({id,list:[{old_text,new_text},…]})，每项在同一份原文中唯一匹配，重叠修改合为一项。整篇重写前读取需要保留的内容，提交 id、replace_all:true、完整 content 和对应 content_version 作为 base_version。成功的修改在本任务中保留。";
  instructions +=
    "\n加字段、改弹窗、优化或续写都在当前文件内完成。用户指定其他已有文件时，按引用或目录里的 ID 修改目标。仅在用户需要独立产物或当前类型无法承载时才创建，技能里的交付清单不改变本轮目标。从文档、HTML 或文件夹新绘图时，默认以当前文件 ID 为 parent_id 创建画布，再按返回的画布 ID 绘制。用户指定已有画布或其他父级时以其要求为准。查询、统计、核算和列出结果默认使用只读工具并在对话中答复。用户指定创建报告时只写入报告；编辑源文件或增建工作表需要用户提出。";
  if (!onlineAnalysis) instructions +=
    "\nPi 的 read、write、edit、bash 使用任务文件系统路径。这些工具用于上传附件、脚本和技能资料。PDF 和 Word 的提取文本见附件引用中的 content，超出引用长度时用 read 读取附件的完整文本。只有需要核实版式、配图或提取遗漏时才用 originalFile 检查原件。可复用技能写入持久目录 .agents/skills/<技能名>/ 的 SKILL.md 及 references/、scripts/ 等资源，下次请求会发现。跨工具轮次要复用的下载和脚本保存在当前任务目录，用相对路径读写。需主动整理长对话时调用 compact_context。";
  if (!onlineAnalysis) instructions +=
    "\n确需额外 Python 包时可用 python3 -m pip install 安装。任务内安装的包和文件在后续工具轮次保留。";
  instructions += "\n需查看在线文件的内嵌原图时，用 read_online_image 指定所属文件 id 和图片 image_id。编辑文档时保留正文中的图片标识。向在线文档追加图文用 edit_online_file 的 append:true 和 content。在线交付物的正文直接在在线写入工具中生成一次。用工具返回结果确认提交，需验收的内容按变动范围核对。";
  if (doc.type === "交互 HTML")
    instructions +=
      "\n局部改动先用已有源码；位置未知时从界面文字或代码标识定位，使用 read_online_file({id,search})；多个独立关键词放在一次 {id,list:[{search:…},{search:…}]}。沿命中片段里的字段和函数追到数据来源，片段不够时按命中 offset 定向扩读，已获取的区段不重复读取。只改用户指定的值或行为，保留周边标签、布局和无关数据。用 edit_online_file({id,base_version,list:[{old_text,new_text},…]}) 一次提交相关改动。用回执中的变更位置和片段核对；只在还有明确的遗漏或行为需要验证时做针对性检查。";
  if (doc.type === "文档") instructions += "\n" + layout;
  if (usesWorkbook) instructions += "\n" + workbookAnalysis +
    "若交付物是静态的工作簿分组汇总表，直接用一次 edit_online_table 的 query_to_sheet 完成查询与写入。两个维度交叉排成行列（如各季度横向展开），对一个指标求和或计数时，在操作顶层指定 pivot_column，取 group_by 中要展开为列的源列字母。透视自动写出表头、分组、右侧及底部合计，直接取 reports 的 totals、range、total_row。位置未知时勿猜合计坐标或重复计算。";
  if (doc.type === "表格") instructions += "\nsheet_range 提供用户引用的数据。用户点名写入某格或某个区域时，只写这些目标格，保留周围的标签、口径说明、公式及样式；用户只说明编辑目标时，根据任务、表头、已有数据及布局自行确定工作表和需要修改的单元格，可写到引用范围以外。新增列时保留原有数据；插入位置已有数据或占用情况未知时，可将 insert_columns、表头 set_cells 和公式 fill_range 合为一次提交。引用的 truncated 为真时，按需用 sheet 和 range 补读。";
  if (hasPictures)
    instructions +=
      "\n本轮消息中先附用户粘贴或上传的图片，顺序与引用清单中的本轮图片一致，之后才是当前文档的配图。优先根据用户所问的图片内容作答。";
  if (externalApi)
    instructions +=
      "\n用户已为本轮提供外部 API，bash 中的 TASK_API_BASE_URL 指向该服务的 Base URL，宿主已处理鉴权。用 curl 或 Python 向该变量拼接接口路径，无需传密钥。检查 HTTP 状态和响应类型；可按需下载响应中的 HTTPS 图片或解码返回的 base64，再嵌入当前文档。";
  else
    instructions +=
      "\n需要查阅网页或调用公开 API 时，用 Bash 的 curl 或 Python 请求用户指定的公网 HTTPS 地址。读取并核对实际响应正文，可用 curl -fSL 配合相对文件名保存后提取。代理拒绝连接时说明来源不可达。";
  instructions +=
    "\n引用已有原型作说明或配图时，保留原型内容，截取已有视图。请求的状态在原型中不存在时说明差异。嵌入原型截图用 embed_view_screenshots({document_id,html_id})，宿主使用已安装的浏览器运行原型、切换视图并截图。若截图是最后一步，在这次调用中填写 final_answer，宿主只在成功后交付该回复。";
  return instructions;
}
export function agentInput({
  canvas,
  doc,
  docs,
  html,
  req,
  references,
  skillContext,
  images,
}) {
  const scoped = req.refs?.some(ref => ref.kind === "range");
  const taskPrompt = scoped
    ? "引用：" + JSON.stringify(references.list) + "\n用户：" + req.question
    : doc.type === "表格" ? "统计问题直接在对话中回答。先用 sheets、first_row、引用中的版本和范围。表头已知直接写，不必先抽样、查重表名或分步预建 Sheet。确有缺口时一次 list 补齐。把建表、copy_values、公式、排序合成一次 operations，配 return_ranges 取得最终结果后交付，避免重复查询。\n引用："+JSON.stringify(references.list)+"\n用户："+req.question
    : canvas
    ? "当前画布：" +
      doc.title +
      "。请求绘图时按当前文件 ID 读取布局并提交绘图。原型用可编辑文本与控件，流程图用带标签和起止绑定的箭头、状态框和判断菱形。新绘制的流程放在已有图形旁的空白区域，为节点留足连线间距。只采用用户已给出的业务规则，未给出的条件如需展示请标为待确认。涉及同名元素请复用已有图元 ID，只提交需要变动的元素。需要参考的资料：" +
      JSON.stringify(references.list) +
      "\n用户：" +
      req.question
    : "当前文档：" +
      doc.title +
      (doc.type === "交互 HTML"
        ? "。当前文件是独立运行的单文件 HTML 原型。保留 doctype、head、样式、脚本和交互。修改源码并保持 HTML、CSS、JavaScript 在同一个文件内。"
        : req.prdVersion !== undefined
          ? "。当前目标是此版本的图文 PRD。修改时保留完整 HTML 文档结构、原有样式、配图和文内锚点"
          : "") +
      "。编辑请求以当前文件为默认目标。仅在需要独立新产物时使用 write_online_file；按技能描述用 skill_load 加载适用技能。" +
      "已附上的内容可直接用于定位。缺少目标片段时用 read_online_file 的 search 查找原文，多个线索或已知范围可用一次 list 读取。其他文件的位置不明确时用 list_online_files。按用户指定的目标调用工具，修改正文时保留未涉及的内容、布局和图片，再说明实际改动。工作台将展示修改供用户采用或放弃；答疑只回答问题。下面的引用是本次用户选择的资料。引用在线文件按清单的 read_online_file 参数读取；标有 message_image 的图片已随本轮消息发送，按编号直接看图。历史图片先沿用当前对话，历史中缺图或确需检查原件时再读 file。文本附件可按需补读。\n引用：" +
      JSON.stringify(references.list) +
      "\n用户：" +
      req.question;
  const prompt =
    skillContext + "工作台日期：" + new Intl.DateTimeFormat("sv-SE").format(new Date()) + "\n" +
    fileContext(doc, docs, html, !req.refs?.some(ref => ref.kind === "sheet_range")) + "\n" + taskPrompt;
  return [{ type: "text", text: prompt }, ...references.pictures, ...images];
}
export function continuationInput(cut, scoped) {
  const reason = cut
    ? "上轮输出达到 token 上限，截断回复中的工具调用均未执行。"
    : "上轮没有交齐请求的产物。";
  return [
    {
      type: "text",
      text:
        "宿主续写：" +
        reason +
        (scoped ? "保留已有修改，只继续当前选区任务。依照本轮选区的工具参数提交剩余编辑，坐标以最新选区为准。" : "沿用前面的素材、技能和工具结果。剩余文档内容按章节用 edit_online_file({id,append:true,content}) 分次追加。新原型先用 write_online_file 提交一个可独立运行的精简 HTML，再按 ID 用小批 list 局部扩展。已有文件保留原有内容；画布仅补缺少的图元。"),
    },
  ];
}
export const correctToolResult =
  "按工具结果核对用户要求。读、改、绘图须传本轮目标 id。目标不清楚时用 list_online_files({parent_id:null}) 查树。old_text 匹配多处时，把返回位置旁的原文同时保留在 old_text 和替换正文中。匹配 0 处或版本过期时按目标 id 重读。无变化时如实说明。仅为需要的独立产物指定 parent_id 和 title 新建文件。";
export const continueProse =
  "上一条答复因单次输出上限截断。从末尾直接接着写，不要重述已输出的内容。";
