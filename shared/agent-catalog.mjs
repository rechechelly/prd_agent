export const toolDescriptions = {
  list_online_files: "列出指定节点的后代，含 id、parent_id、名称、类型和层级。必传 parent_id，根节点传 null，其他节点传其 ID。用 offset 和 limit 分页。",
  read_online_file: "按 id 读取。独立工作簿：省略 sheet 读工作表清单；sheet、range 读格值和公式。文档表格及工作表的 merges 列出合并范围，读取覆盖格时会包含左上格。读单格用 range 如 C2；kind 标明类型，display 为显示文字；公式另有 formula、formula_status，出错时 value 为 null 并给出 error。工作表或文档表格统计在同次读取中传 query:{metrics,where?,group_by?,calculated?,top?,lookup?}。lookup:{id?,sheet 或 table,range,key,foreign_key} 按唯一键关联同文件或跨文件的数据，key 和 foreign_key 优先各写 @表头（如 @编号），也支持列字母，关联表列用 lookup. 加其原列号，如 lookup.C，主表列为 A、B 等。指标的 multiply_by 指定逐行相乘的列。range 首行为表头。top 指定指标和名次数，可读取各名占比及累计金额。文档内表格：view:'tables' 列出表号、块锚点与版本，指定 table、range 读单元格，table_offset、block_offset 翻页。定位长文档或 HTML 的相关源码可传 search 字面关键词，多个关键词在同一批 list 中分别传 search，返回行号、offset 和上下文。已知位置用 offset、limit 分页，next_offset 续读；文档和 HTML 返回 content_version。补读本轮文档选区用 selection:true。批读传 list，同文件可共用顶层 id，总预算 40000 字符。历史交付另传 version、file。",
  read_online_image: "按在线文件 id 和正文中的 image_id 查看一张内嵌图片。历史交付同时提供对应 version 和 file。",
  write_online_file: "只新建独立文件。必传 parent_id（根节点传 null）、title（单个文件名）和 type，返回新文件 ID。新文档的 content 可一次写入正文、图片和表格。仅文档的 Markdown 正文传 format:markdown；HTML 文件直接传源码并省略 format。type:spreadsheet 建立空工作簿，单元格和工作表用 edit_online_table 写入。多个文件传 list，每项提供独立创建参数；先创建父级取得 ID 后，可在其下创建子文件。",
  edit_online_file: "按 id 重命名、移动文件，编辑文档正文或独立 HTML 源码。old_text 和 new_text 精确替换唯一原文，多处传 {id,list:[{old_text,new_text},…]}，各项在同一份原文中匹配且互不重叠。局部编辑可传 base_version；成功回执给出新版 content_version 和变更位置样本。追加文档块传 append:true 和 content。整篇替换传 replace_all:true、当前 content_version 作为 base_version 和完整 content。文档编辑须保留已有表格。修改表格用 edit_online_table。图元用 draw_online_canvas。",
  edit_online_table: "用 {id,base_version,operations} 原子提交同一文件的修改，base_version 取读取或引用中的 content_version。编辑已有表时，每项操作用 table 指定文档表号（如 T2），或用 sheet 指定工作表 ID 或名称。不同值用 set_cells，例如 {op:'set_cells',sheet:'明细',cells:[{cell:'C2',formula:'=A2*B2'},{cell:'D2',value:'待审'}]}。同规律连续区域用 fill_range，传 range 和左上格 formula（相对引用平移，$H$1 固定）、重复 value 或 series（{start,step} 等差、{values:[…]} 循环）。只填空格加 only_empty:true。行列变动和填值可按顺序一起提交，格坐标以前一步结果为准。文档表号、正文块锚点取自 read_online_file 的 tables 视图。create_table 传 headers、rows，中间插表加 anchor（如 B4 或 T2）和 side。工作表和文档表格均用 merge_cells 加 range 合并矩形，用 unmerge_cells 加 range 拆分（可传合并区内任一格）。工作表合并时非左上格已有值会报出坐标；确认丢弃其内容可传 discard_covered:true。文档支持增删行列、图片、format_dates 和 calculate_column（calc.refs 传同行列字母或数值常量）。工作簿支持跨 Sheet 公式、样式、add_sheet/rename_sheet/delete_sheet，增删行列传从 1 开始的 at 和可选 count。一次 query_to_sheet（sheet、range、query、name）会自动创建并填好新的汇总 Sheet，name 取尚未使用的表名。交叉汇总加 pivot_column。",
  draw_online_canvas: "按画布 id 绘制可编辑图元，新画布使用创建工具返回的 ID。用 elements 和 remove 一次提交节点、from/to 绑定箭头及删除。同一图元 ID 表示更新，仅显式 remove 才删除。多个画布可传 list，每项含画布 id 和图元变更。",
  skill_load: "从 available_skills 加载所需的技能正文与包内路径。一个技能传 name，已知需要多个技能时用 names 数组一次加载（最多 8 个）。",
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
