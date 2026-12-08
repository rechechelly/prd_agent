---
name: prd-writing
description: 用于产品功能设计、PRD 撰写或评审，以及维护配套交互原型。仅需新建独立 HTML，或修改现有 HTML 的字段、样式、交互时，直接使用在线文件工具。
---

# 需求文档与交互原型

从用户要求、当前文件和已附素材确定交付范围。普通答疑直接回答；局部迭代在指定在线文件内修改。设计新的页面需求时交付可编辑 PRD 和配套的单文件交互 HTML。采用加载结果随附的撰写规范，未附全文时读取[撰写规范](generation-prompt.txt)。

## 在叙页工作台交付

1. 从本轮给出的文件 ID、正文和图片开始。上传图片就在用户消息中。长文档或 HTML 中的位置未知时，用 `read_online_file({id,search})` 找标题、界面文案或代码标识。多个已知关键词合在一次 `{id,list:[{search:"…"}, {search:"…"}]}` 查询。引用独立工作簿中的实际金额、占比或趋势时，用 `read_online_file` 的 `query` 按报告期计算，并引用它返回的指标。
2. 先把业务规则写入目标 PRD。仅要求给现有文档补充说明、竞品对比或字段规则时，提交这部分正文即完成任务。统计看板的指标口径、筛选联动与异常可用紧凑字段表表达，已有截图承担布局说明。空白文档使用 `edit_online_file({id,append:true,content})`；已有正文用 `edit_online_file({id,list})` 局部更新。需要改动已有表格的行列或单元格时，用本轮选区或 tables 视图提供的表编号和版本，通过一次 `edit_online_table` 提交相关操作。不同格的内容用 `set_cells`，同规律的区域用 `fill_range`。追加 Markdown 段落或独立列表用 `format:markdown`；局部源码匹配以读取到的原文为准。按实际页面区块组织说明，同一视图的字段和操作放在一起。需配图的位置留 `<img data-prd-shot="overview" alt="…">`。
3. 本轮需要配套原型时，在当前文档下直接用 `write_online_file({parent_id:文档ID,title:"页面名.html",type:"html",content:完整源码})` 创建配套原型，记下返回的 ID。数据、样式和渲染逻辑复用，筛选、指标、图表、列表共用同一组示例数据。较大的原型先提交可运行的核心页面，再按 ID 定向补充独立区块。将真实界面区块标为 `data-prd-view="overview"`。
   修改已有原型时，从命中片段里的字段或函数找到渲染代码。需要更多上下文时，按返回的字符偏移 `offset` 扩读。将相关修改用 `edit_online_file({id,base_version,list})` 一批提交，`base_version` 取所读版本的 `content_version`。从回执核对变更片段，涉及筛选、弹窗等交互时再验证实际行为。
4. 需要原型截图时，对这两个 ID 调用一次 `embed_view_screenshots({document_id,html_id,final_answer})`。截图是最后一步时，在 final_answer 写给用户的交付说明和待确认项，截图成功后工作台直接交付；还有后续操作时省略该字段。宿主自带 Chromium，在真实浏览器里打开原型并截取各视图。非默认状态可在 `window.showPrdView(name)` 中操作实际控件、等待界面更新并校验预期结果；校验失败时抛出具体错误。按工具回报修正受影响的区块，再截图。向用户说明已完成的产物、实测范围和待确认的事项。

在线文件通过上述工具交付。截图和视图验收直接使用宿主浏览器，省去本地中转文件、浏览器探测和 Playwright 安装。业务需要外部服务或数据时，在文档中注明原型模拟的边界。

## 用户明确要求离线文件时

原型放在交付根目录，需求说明放在 `docs/<页面名>-需求说明.html`，截图放在 `docs/assets/<英文短名>/`。文档内联样式、使用相对链接，原型双击可用。按需查阅[原型规则](references/prototype.md)、[离线文档规则](references/document.md)、[截图与验收](references/screenshots-and-qa.md)，或复用 [HTML 骨架](assets/prd-template.html)。只报告实际完成的验收。
