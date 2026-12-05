export const toolDescriptions = {
  list_online_files: "列出指定节点的后代，含 id、parent_id、名称、类型和层级。必传 parent_id，根节点传 null，其他节点传其 ID。用 offset 和 limit 分页。",
  read_online_file: "按 id 读取。独立工作簿：省略 sheet 读工作表清单；sheet、range 读格值和公式。读单格用 range 如 C2；kind 标明类型，display 为显示文字；公式另有 formula、formula_status，出错时 value 为 null 并给出 error。工作表或文档表格统计在同次读取中传 query:{metrics,where?,group_by?,calculated?,top?,lookup?}。lookup:{id?,sheet 或 table,range,key,foreign_key} 按唯一键关联同文件或跨文件的数据，关联表列用 lookup. 加其原列号，如 lookup.C，主表列为 A、B 等。指标的 multiply_by 指定逐行相乘的列。range 首行为表头。top 指定指标和名次数，可读取各名占比及累计金额。文档内表格：view:'tables' 列出表号、块锚点与版本，指定 table、range 读单元格，table_offset、block_offset 翻页。正文、HTML、画布用 offset、limit 分页，next_offset 续读；文档和 HTML 返回 content_version。补读本轮文档选区用 selection:true。批读传 list，每项带 id，总预算 40000 字符。历史交付另传 version、file。",
  read_online_image: "按在线文件 id 和正文中的 image_id 查看一张内嵌图片。历史交付同时提供对应 version 和 file。",
  write_online_file: "只新建独立文件。必传 parent_id（根节点传 null）、title（单个文件名）和 type，返回新文件 ID。新文档的 content 可一次写入正文、图片和表格。type:spreadsheet 建立空工作簿，单元格和工作表用表格工具写入。多个文件传 list，每项提供独立创建参数；先创建父级取得 ID 后，可在其下创建子文件。",
  edit_online_file: "按 id 重命名、移动文件，编辑文档正文或独立 HTML 源码。old_text 和 new_text 精确替换唯一原文，多处传 {id,list:[{old_text,new_text},…]}，各项在同一份原文中匹配且互不重叠。追加文档块传 append:true 和 content。整篇替换传 replace_all:true、当前 content_version 作为 base_version 和完整 content。文档编辑须保留已有表格；单格用 edit_online_cell，连续区域用 fill_online_range，表结构和批量操作用 edit_online_table。图元用 draw_online_canvas。",
  edit_online_cell: "按文件 id、base_version 修改同一张表中一个或多个单元格。各格内容不同时一次传 cells:[{cell:'A2',value:'待审'},{cell:'D4',formula:'=B4*C4'}]，不同格可混合类型。单格也可直接传 cell。文档传 table（如 T1），独立工作簿传 sheet，再传 cell（如 C2）。value 直接写 JSON 文本、数值、布尔值或 null；公式单独传 formula（如 =A2+B2），保存并重算。",
  fill_online_range: "连续区域同规律时使用。传文件 id、base_version、table 或 sheet、range（如 C1:C99），只提交一次左上角公式（如 =A1+B1）。formula 从左上角平移，$A$1、$A1、A$1 分别锁定相应行列；可选 only_empty。重复文字或数字传 value，等差或循环传 series，三者选一。",
  edit_online_table: "按文件 id、base_version 和 operations 原子编辑表格。新建汇总工作表直接用 query_to_sheet（sheet、range、query、新表 name）。交叉表用操作顶层的 pivot_column 将一个分组维度横向展开，自动生成小计与总计。独立工作簿传 {op:'set_cells',sheet:'Sheet1',cells:[{address:'C2',formula:'=A2*B2'}]}；值或公式二选一，样式可选。连续区域一次 fill_range：传 sheet、range，formula 从左上角平移且保留 $ 锁定；value 重复同一内容；series 用 {start,step} 等差递增或递减，或 {values:[...]} 周期重复。两类表格共用 Excel 公式语法，如 VLOOKUP、DATE、TEXTAFTER 和 &。独立工作簿支持跨工作表引用。工作表增删改名用 add_sheet/rename_sheet/delete_sheet；插删行列需 sheet、从 1 开始的 at 和可选 count。文档内表格按以下方式操作。表编号和版本取自 read_online_file 的 tables 视图或选区引用。修改已有表时用 table 指向同一版本的 T1、T2 等，格坐标按前一步的结果。format_dates 按列规范为 YYYY-MM，example_year 取自用户示例。calculate_column 跳过表头，calc.refs 传同一行的列字母或数字常量；set_cells 可指定单格文字或公式。支持增删行列、合并拆分、图片和删除整表。create_table 传 headers、rows；中间插入时仅用 anchor 指定已有正文块或表，例如 {op:'create_table',anchor:'B4',side:'after',headers:['项目']}；省略 anchor、side 时追加到文末。结果供预览。",
  draw_online_canvas: "按画布 id 绘制可编辑图元，新画布使用创建工具返回的 ID。用 elements 和 remove 一次提交节点、from/to 绑定箭头及删除。同一图元 ID 表示更新，仅显式 remove 才删除。多个画布可传 list，每项含画布 id 和图元变更。",
  skill_load: "从 available_skills 加载所需的技能正文与包内路径。一个技能传 name，已知需要多个技能时用 names 数组一次加载（最多 8 个）。",
  embed_view_screenshots:
    "为已有 PRD 文档嵌入配套 HTML 的新截图，用 document_id 和 html_id 指定文件对，一次处理所有标记的视图。截图是最后一步时附 final_answer，成功后直接交付。多组文件可传含各文件对的 list。单独编辑 HTML 直接用 edit_online_file。原型使用 data-prd-view，文档图片使用同名 data-prd-shot，可选 showPrdView(name) 切换状态。",
  compact_context: "长对话切换阶段时请求 Pi 原生上下文压缩。可在 focus 指出需保留的目标、文件 ID、决策和待办。自动阈值和溢出压缩独立运行。",
};

// Keep the settings catalog and the runtime use of names consistent.
export const toolGroups = {
  "在线工作区": ["list_online_files", "read_online_file", "read_online_image", "write_online_file", "edit_online_file", "edit_online_table", "edit_online_cell", "fill_online_range", "draw_online_canvas", "embed_view_screenshots"],
  "任务文件系统": ["read", "write", "edit", "bash"],
  "技能与会话": ["skill_load", "compact_context"],
};
