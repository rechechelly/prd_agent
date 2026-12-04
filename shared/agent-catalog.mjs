export const toolDescriptions = {
  list_online_files: "列出指定节点的后代，含 id、parent_id、名称、类型和层级。必传 parent_id，根节点传 null，其他节点传其 ID。用 offset 和 limit 分页。",
  read_online_file: "独立表格传 {id} 读工作表清单；传 {id,sheet,range}（如 Sheet1、B2:D8）读格值和公式。读取正文传 {id}（文档、HTML、画布相同），可用 offset、limit 按字符分页，按 next_offset 续读。划词或文档内表格选区内容截断时，传所属文件 id 和 selection:true 补读。要读文档内表格或定位新表插入处，传 {id,view:'tables'}（T 编号、表头、行列数、样例、B 正文块锚点和 content_version）；指定 table、range 可读小范围。清单用 table_offset、block_offset 翻页。多个文件或区段用 list，每项必传 id，总计最多 40000 字符。文档及 HTML 每页均返回完整正文的 content_version，供整篇替换使用。仅历史交付引用同时传 id、version、file；file 不是文件类型。",
  read_online_image: "按在线文件 id 和正文中的 image_id 查看一张内嵌图片。历史交付同时提供对应 version 和 file。",
  write_online_file: "新建独立文件。type:spreadsheet 创建工作簿，随后用 edit_online_table 写入工作表。必传 parent_id（根节点传 null）、title（单个文件名）和 type，正文可传 content。任何在线文件都可作为父级。多个文件可传 list，每项提供独立创建参数，整批成功后按顺序返回 ID。需要新建父级时，先创建父级取得 ID。",
  edit_online_file: "按 id 重命名或移动在线文件。文档正文和 HTML 源码用 old_text 和 new_text 精确替换唯一原文，或用 append:true 和 content 追加。独立工作簿的单元格和行列使用 edit_online_table。多处局部修改传 {id,list:[{old_text,new_text},…]}，每项在同一份原文中唯一匹配、互不重叠，整批一次提交。整篇替换以当前文件快照或读取结果的 content_version 作为 base_version，连同 id、replace_all:true 和完整 content 提交。图元用 draw_online_canvas 编辑。",
  edit_online_table: "按文件 id、base_version 和 operations 原子编辑表格。独立工作簿传 {op:'set_cells',sheet:'Sheet1',cells:[{address:'C2',formula:'=A2*B2'}]}；值或公式二选一，样式可选。同一规则横跨多格用 fill_range，传 sheet、range 和顶左格的 formula，按格自动平移相对引用。公式使用 A1 或 A1:B20 这样的有界引用，支持跨表、四则运算、SUM、AVERAGE、MIN、MAX、COUNT、IF、ROUND 等。工作表增删改名用 add_sheet/rename_sheet/delete_sheet；插删行列需 sheet、从 1 开始的 at 和可选 count。文档内表格按以下方式操作。表编号和版本取自 read_online_file 的 tables 视图或选区引用。修改已有表时用 table 指向同一版本的 T1、T2 等，格坐标按前一步的结果。format_dates 按列规范为 YYYY-MM，example_year 取自用户示例。calculate_column 跳过表头，calc.refs 传同一行的列字母或数字常量；set_cells 可指定单格文字或公式。支持增删行列、合并拆分、图片和删除整表。create_table 传 headers、rows；中间插入时仅用 anchor 指定已有正文块或表，例如 {op:'create_table',anchor:'B4',side:'after',headers:['项目']}；省略 anchor、side 时追加到文末。结果供预览。",
  draw_online_canvas: "按画布 id 绘制可编辑图元，新画布使用创建工具返回的 ID。用 elements 和 remove 一次提交节点、from/to 绑定箭头及删除。同一图元 ID 表示更新，仅显式 remove 才删除。多个画布可传 list，每项含画布 id 和图元变更。",
  skill_load: "按 available_skills 中的名称加载匹配任务的技能。返回 SKILL.md 正文和包内资料的基准路径。",
  embed_view_screenshots:
    "为已有 PRD 文档嵌入配套 HTML 的新截图，用 document_id 和 html_id 指定文件对，一次处理所有标记的视图。截图是最后一步时附 final_answer，成功后直接交付。多组文件可传含各文件对的 list。单独编辑 HTML 直接用 edit_online_file。原型使用 data-prd-view，文档图片使用同名 data-prd-shot，可选 showPrdView(name) 切换状态。",
  compact_context: "长对话切换阶段时请求 Pi 原生上下文压缩。可在 focus 指出需保留的目标、文件 ID、决策和待办。自动阈值和溢出压缩独立运行。",
};

// Keep the settings catalog and the runtime use of names consistent.
export const toolGroups = {
  "在线工作区": ["list_online_files", "read_online_file", "read_online_image", "write_online_file", "edit_online_file", "edit_online_table", "draw_online_canvas", "embed_view_screenshots"],
  "任务文件系统": ["read", "write", "edit", "bash"],
  "技能与会话": ["skill_load", "compact_context"],
};
