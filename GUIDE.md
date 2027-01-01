# PaperSail 使用与开发指南

[本地启动](README.zh-CN.md#本地启动) · [连接模型](#连接模型) · [编辑文件](#在工作台中工作) · [工具示例](#工具如何选择) · [HTTP 接口](#http-接口) · [生产部署](部署说明.md)

`npm run build` 生成离线单文件 `PaperSail.html` 和在线资源目录 `.web/`。在线页面按内容哈希缓存脚本和样式，支持 gzip。每次修改前端后重新运行 `npm run build`，修改服务端后重启 Node。完整的模型、存储与分享能力通过登录版使用。Linux 的 Bash 和原型截图分别需要 bubblewrap 和 Chromium，安装与托管方式见[部署说明](部署说明.md)。

## 连接模型

1. 打开**工作区设置 → 对话模型**，列表会显示已保存的供应商、接口地址和模型数量。点击一条记录可重新编辑；点击「新增供应商」打开空白表单，填写名称、Base URL 和 API Key。Base URL 应包含供应商要求的版本前缀，例如 `https://api.example.com/v1`。远程地址使用 HTTPS，本机兼容服务也支持 loopback HTTP。
2. 点击「获取模型列表」从该地址的 `GET /models` 发现模型，或每行手动填写一个模型 ID。可测试首个模型后保存。保存后会回到供应商列表。
3. 打开**工作区设置 → FIM 补全 → 新增 FIM 接口**。填写名称、Base URL 和 API Key，每行填写一个支持 FIM 的模型 ID。可以获取模型列表，也可以直接输入 ID。点击「测试首个模型」会实际请求一次 FIM 补全。
4. 在 Agent 输入框下方选择对话模型。在文档、表格或 HTML 源码的自动补全开关旁选择 FIM 模型。列表按 Base URL 分组，可按名称、模型 ID 或地址搜索。切换模型时保留原地址和密钥。两处选择独立保存，下一次请求使用新选择。
5. 修改供应商时，密钥留空可沿用同一地址的凭据。更换地址时需要重新输入密钥。删除模型后，默认选择会移到同类配置中仍可用的模型。

新工作区的供应商列表为空。供应商密钥用 AES-256-GCM 加密后写入工作区数据库，解密密钥在数据目录的 `master.key`。浏览器获取的是配置元数据与模型 ID。升级后原有配置继续用于对话。首次使用新版补全需要单独添加 FIM 接口。

Agent 使用 `POST /chat/completions`，需要流式响应和工具调用能力。带图片的提问需要模型支持图像输入。补全使用 `POST /completions`，接口需要接受 `prompt` 和 `suffix`，并以 `choices[0].text` 返回缺口文本。[DeepSeek FIM](https://api-docs.deepseek.com/zh-cn/api/create-completion/) 的 Base URL 为 `https://api.deepseek.com/beta`，可分别填写 `deepseek-flash` 和 `deepseek-v4-pro`。服务会自动拼接 `/completions`。其他兼容服务可以单独添加。

## 文档语音转录

在文档段落左侧的「+」或段落工具中选择「语音转录」。每篇文档最多有一个未完成草稿，默认开始收音，支持自动、中文、英语和日语。波形显示麦克风输入，噪音阈值可调整。暂停后可修改草稿，Tab 用于缩进；再次开始会接着已有文字转录。完成会把文字按段落插入原位置，丢弃则不改变正文。

先在 **工作区设置 → 语音模型** 添加供应商、完整接口地址、API Key 和模型名，并选择当前使用的模型。可配置多个供应商及多个模型，选择会保存并在下次开始转录时生效，转录模块只提供语言和录音控制。支持 vLLM 的 `/v1/realtime` 和 `/v1/audio/transcriptions`。配置独立于对话模型，项目没有预置供应商或密钥。自动语言通过 realtime 持续输入音频。当模型对同一段语音返回多轮带标记的识别结果时，工作台会尝试用同一供应商的 audio/transcriptions 校正整段。指定语言使用同地址下的 audio/transcriptions 滚动识别，以适配尚不接收 language 参数的 realtime 服务版本。配置 audio/transcriptions 地址时，所有语言均使用滚动识别。接口协议见 [vLLM Qwen3-ASR 文档](https://recipes.vllm.ai/Qwen/Qwen3-ASR-1.7B)。

转录草稿在当前浏览器会话中保留，未完成前不进入文档、自动保存、分享、补全或 Agent 上下文。Agent 修改预览和 Keep 不会中断录音；切换文件会暂停，返回原文档可继续。刷新或关闭页面前请完成或复制草稿，页面会提示尚有未完成内容。

麦克风需要 HTTPS 或 localhost。音频在浏览器转成 16kHz 单声道 PCM16，超过能量阈值后每 100 ms 通过同源 WebSocket 发送，不等待说话停顿。语音停顿或连续 12 秒结束一个识别片段；服务端逐步返回文字，不保存音频。上游模型的分块和推理耗时仍会影响出字速度。接口失败或麦克风断开时自动暂停，保留已经显示的文字。暂停会立即停止当前识别；完成会停止收音，等待最后一段识别后写入正文，服务端收尾上限为 30 秒，失败后可编辑草稿并再次完成。反向代理须转发 WebSocket 的 Upgrade/Connection 请求头。

## 在工作台中工作

点击工作台左上角的 ☰ 可以展开或收起文件目录。首次打开时，目录只展开通往当前文件的分支。点击父节点旁的箭头可展开或收起子项，登录同一工作区后可跨设备恢复，离线版则保存在当前浏览器。目录中的 ＋ 可以新建文件夹、文档、表格、原型画布和 HTML。手动编辑会自动保存到当前在线文件，连续输入时默认在停顿 600 毫秒后保存。Agent 对已有文件提出的修改可以先预览，点击 Keep 后写入同一文件。

- **文档**支持图文、表格、行级工具栏和选中文字的浮动工具栏。点工具栏的 A 可分别设置字体颜色和背景颜色。「恢复默认」同时清除选区的两种颜色，保留加粗等其他格式。从正文列两侧空白处拖动可以框选多个内容块。有 H1–H4 标题时，文档区左上角的箭头可随时展开或收起章节目录。打开自动补全后，输入停顿会在光标处触发 Markdown 补写建议，生成时光标旁会显示「补全中…」。补写内容以行内预览显示。在正文、列表文字中间或末尾、表格单元格里，双按 Tab 可生成建议或换一版，单按 Tab 采纳，Esc 取消。关闭自动补全后仍可手动触发。光标在正文时，附近的表格只作参考。需要填表时，请将光标移入目标单元格。光标定位和所有预览都绑定当前文件的同一份快照。在有序或无序列表的行首，按 Tab 让当前项缩进一级，Shift+Tab 退一级。第一项也能连续缩进，前后项和原有编号保持不变。按 Enter 新建的列表项沿用当前缩进。单击正文图片后也能用这两个快捷键调整缩进。双击正文图片或单击表格、对话附件中的图片即可预览。可在底部工具栏逐级缩放、切换原始尺寸、向左旋转 90° 或下载原图。图片超出预览区域时，按住鼠标左键拖动即可查看其他位置。
- **文档中的表格**支持沿左侧拖选连续行、沿顶部拖选连续列，也可先点起点，再按住 Shift 点击终点。点击表格删除图标右侧的全选按钮，再点悬浮工具栏的下载按钮，即可导出整表 CSV。选区工具栏可调整水平和垂直对齐、应用文字样式、合并或拆分单元格、下载所选范围为 CSV，或引用该选区向 Agent 提问。Agent 可以在选区所在的表格中增删行列、拆开合并格，或将一列的内容拆进两列。表格结构改动作为一组预览，点击 Keep 后保存。
- **独立表格文件**可以空白新建或导入 XLSX、CSV、TSV。一个文件可包含多张工作表。拖动列标的右边界可调整列宽，拖动行号的下边界可调整行高。双击同一边界可按单元格显示的内容自动调整尺寸。选中范围后可以设置样式、筛选、向下或向右填充，或引用选区向 Agent 提问。按住 Ctrl（Mac 用 ⌘）拖选多块区域，也可在名称框输入 `A2:A10,C2:C10`，点击「询问 Agent」即可一起引用。Agent 会收到所选区域的坐标、值和公式。比如选中 `A1:D13` 后说「新增税后收入列」，Agent 会根据表头和数据自行选择放置新列的位置和需要填公式的行。你也可以指定目标范围，或明确要求「只修改选区」。工作表与文档内表格支持双向复制粘贴。点击顶部「下载」可选择 Excel 或 CSV。Excel 保留整个工作簿。CSV 导出各工作表的计算结果，单表直接下载，多表打包为 ZIP，每张工作表一个 CSV。访客可通过分享链接切换工作表和复制数据。
- **单元格补全**在独立表格和文档内表格都能用。选中 C5 后双按 Tab，一次请求会携带当前表的已用范围、两侧表头、光标行和附近的非空样例。当前行从 C5 向右可写，第 6 行起各列可写。有选区时只在选区内预览。大表会优先保留表头、光标行和附近样例，未读取的已有值受保护。连续多行可用同一条规则填充，两类表格都保存公式并显示计算结果。双击公式格可改公式、清空或换成普通文本。单按 Tab 采纳整批预览，Esc 取消。预览期间双按 Tab 可换一版。数值换成公式时，即使计算结果相同也会展示建议。关闭自动补全仍可双按 Tab。空表也支持双按 Tab，文档内的表格会携带表前的简短说明，单元格内的文字补全会参考光标两侧的内容。独立工作表会携带文件名、工作表名及当前选区。框选方向不影响补全，采纳时跳过隐藏行列、被筛掉的行和合并区域的从格。附近已有跨表公式，或汇总表能通过表头明确匹配一张明细表时，补全会附带相关工作表名、表头和引用范围。不会为此发送其他工作表的明细行。
- **HTML** 是单文件原型。Raw Text 支持双击选中当前源码行，提供语法高亮、划词悬浮工具栏和行内代码补全，与文档共用补全开关、模型和快捷键。Agent 提议的源码修改可在渲染模式下预览。可以逐处保留或放弃修改。
- **原型画布**支持编辑图形和连线。打开画布的「素材库」即可使用内置的 24 个图标，自己导入的素材按工作区保存在当前浏览器。Agent 通过文件 ID 定位画布，修改内容可在工作台预览。
- **Agent 对话**默认携带当前文件上下文。“给这个页面加字段”“继续写这一节”等请求优先在当前文件上提出修改。需要独立交付时，可以明确要求创建新的 PRD、HTML 或画布。对话可以粘贴图片，或点击回形针一次上传多个图片、PDF、Word、Excel、CSV、TSV、文本或源码附件。在文件目录点击文件旁的引用按钮或将文件拖入对话，可将其作为当前会话的引用。外部 API 的请求地址和要求可直接写在消息中。工具执行详情可展开查看。正在处理时仍可发送消息，待发送队列显示在输入框上方。默认按发送顺序执行。点击任一条的「立即发送」会中断当前执行，保留工具记录并优先处理该条消息。其余消息保持原有顺序。若产生待采纳修改，处理后队列继续。
- **粘贴长文本**时，在线 Agent 输入框会将单次超过 8,192 个 UTF-16 代码单元的内容自动上传为附件。完整 HTML 页面或独立代码块前后的简短要求会尽量留在输入框。边界不明确时整段保存在附件里，请在正文补充要做什么。点击附件可分页预览原文，发送前也可以选择「还原为正文」或移除。上传失败可点击「重试上传」。
- **重新读取原文**时，Agent 根据附件的 `file` 路径按需读取。自动转换的附件只在初始提示中提供名称、长度和路径。上下文压缩后仍能读取，追问或从该消息之后创建分支时会重新挂载原件。删除某个会话不会影响其他会话仍在引用的附件。
- **批量导入**时可以直接告诉 Agent「把附件里的 API 调用记录按请求 ID 去重，按模型汇总调用量和费用，明细写入工作簿，汇总表追加到周报末尾」。Agent 可以用脚本处理原件，再把结果导入工作表或文档表格。核对预览后点击 Keep 采纳。
- **划词提问**支持文档正文和 HTML 的 Raw Text。选中文字后点击选区旁的「问 Agent」，或将选区拖入助手，输入框会显示选区摘要。服务端核对源文件版本和字符区间，修改建议只应用到这段选区。
- **会话**关联发起文件和每轮新建、编辑的文件。从产物打开助手会看到最近使用的关联会话。双击标签可重命名。在历史按钮下方可以选择会话或从所有关联文件中删除它。点击提问或回复旁的分支按钮，可继承截至该条消息的上下文、文件关联和对应的在线文件快照。每个分支拥有独立队列和后续执行记录。输入或粘贴 Markdown 后，标题、列表和代码块直接在输入框中排版，可以继续编辑。按 Shift+Enter 换行，按 Enter 发送。拖动输入框上边缘可调整高度。
- **上下文窗口**按会话保存。将鼠标移到模型名称右侧的圆环，或用键盘聚焦它，可以查看已用标记数和总量。点击圆环可调整大小，下次发送消息时生效。切换模型沿用当前会话的设置，新分支继承创建时的窗口大小。
- **文件地址**采用 `/{账号}/{文件 UUID}`。账号首页默认打开目录中的首份文档，目录切换、刷新、前进和后退都使用文件地址。启动时仅传目录与会话索引，正文、画布和对应会话在打开文件时读取。
- **文档视频**可从行首「+」选择，也可粘贴或拖入。单个视频最多 128 MiB，支持 MP4、WebM 和 MOV。点击视频可播放，支持跳转、音量调节、0.5–2 倍速、复制链接和下载。播放能力取决于浏览器支持的编码。
- **分享**使用相同的文件地址。所有者登录后编辑，访客在开启分享时可只读查看。关闭分享会撤销文档、工作簿、HTML 和画布的访客访问。图片和视频直链独立有效，拿到直链的人在关闭文件分享后仍可访问和下载资源。请谨慎分发包含敏感内容的链接。
- **技能**在「工作区设置 → Agent 工具与技能」管理。内置的 `html-prototype` 负责 HTML 原型，`prd-writing` 负责需求文档和配图，`workbook-analysis` 负责多工作表分析和公式报表，`excalidraw` 负责新建和修改思维导图、流程图及业务框架图。用户可导入其他技能包。

### 从现有网页制作 HTML 原型

1. 打开在线 HTML 文件，切到「渲染模式」。在顶部输入网址，按回车进入「捕获模式」。如果想保留原文件，请先新建一个空白 HTML 文件。
2. 服务器会打开独立的 Chromium 浏览器。可以在画面中登录并前往目标页。等首屏数据、图片加载好，点一次「捕获并保存」。页面已加载的弹窗、下拉列表等通常不用提前点开。
3. 保存会替换当前文件的 HTML 并退出捕获。可以直接编辑源码，也可以让 Agent 在此基础上改版。点击关闭按钮会放弃本次捕获，保留原文件。

保存时会将当前页加载过的脚本、样式、图片、字体和部分同源只读 JSON 数据一起打包，在隔离环境中试开。之后在工作台或分享页打开 HTML，可以操作页面已有的本地弹窗、下拉选项、日期控件、前端筛选和页内标签。重新打开时原站脚本会重新初始化，临时输入和当前选择可能重置。

捕获页不会连接原站执行新的查询、写入或跨页跳转。需要另外加载的代码、跨域框架、实时数据和依赖登录会话的功能可能不可用。检测到登录表单、凭据风险、关键脚本缺失或试开失败时，会提示已保存为静态快照。此前保存的静态文件需要重新捕获才能使用新功能。

只打开有权访问的页面。输入内容经过 PaperSail 服务器，请在可信的 HTTPS 环境中使用。关闭、保存、退出登录或 10 分钟没有操作后，远程浏览器会关闭。服务器会加密保存该工作区的 Cookie 和 localStorage。再次捕获时可复用仍有效的登录状态，过期后按原站要求重新登录。要取消复用，请在捕获窗口内退出原站账号。浏览器登录状态不会复制到 HTML 文件。页面源代码和初始数据可能包含界面未展示的个人信息和业务数据，分享前请检查源码。脚本、样式、图片和字体使用独立直链，关闭文件分享后直链仍然有效。

### 暂停任务和接手新文件

任务运行时，展开「进行中的任务」可以查看各项任务的状态、耗时和最近输出。可单独停止的任务旁会显示「停止」。「暂停」固定在对话输出区底部，用于暂停整个请求。展开工具记录、滚动对话时也能点击。暂停后，原位置会显示「继续」。切换会话时，按钮只控制当前会话的任务。

Agent 提交文档、表格、原型画布或 HTML 后，任务运行期间可在「Agent 草稿」里只读预览。每次成功提交都会更新预览。草稿暂时不能分享、引用或用来新开会话。

暂停后，选「保留并接手编辑」可结束任务并保存本次全部新文件。接手无需等待模型回复。文件转为正式文件后，可以新开会话、手动编辑和使用该类型支持的补全功能。原会话会根据最新保存的内容继续修改。选「放弃草稿」并确认会结束任务，放弃本次新建文件和未交付的修改。

任务正常结束后，打开「待审阅文件」即可在同一会话中切换产物，每个文件只审阅最后一次成功提交的版本。

- 绿色「待新建」标出 Agent 建议新增的文件。选择「采纳新建」后，文件才正式保存到指定位置，并保留与创建会话的关联。选择「放弃新建」会移除这份草稿，不会留下空文件。新建了多层目录时，请先采纳上级目录。
- 红色「待删除」表示 Agent 提议删除已保存的文件。原文件在确认前保持有效。选择「保留文件」可撤销提议，选择「确认删除」后还需要在对话框中确认一次。
- 已有文件继续按内容差异审阅。绿色表示新增，红色表示移除。

## 代码结构和二次开发

前端从 `src/main.js` 启动。文档编辑与补全在 `src/editor/`，对话在 `src/chat/`，文件目录、画布和供应商界面在 `src/workspace/`，只读分享页在 `src/review/`。工作区示例、旧数据迁移、交付文件归档分别放在 `src/workspace/example.js`、`shared/migrate-directory.mjs` 和 `src/workspace/deliveries.js`。前后端共用的范围编辑、文件类型、引用和画布模型在 `shared/`。

服务端从 `server/index.mjs` 启动。Agent 循环、队列和历史在 `server/agent/`，分享与撤销在 `server/sharing/`，模型请求在 `server/models/`，文件生成和修改在 `server/workspace/`，附件解析在 `server/attachments/`，任务环境和网络代理在 `server/runtime/`。

| 需要修改的行为 | 入口 |
| --- | --- |
| Agent 系统指令、文件上下文、用户消息、错误纠正和空结果补救提示 | [server/agent/prompts.mjs](server/agent/prompts.mjs) 中的 `agentInstructions`、`agentInput`、`continuationInput` |
| FIM 补全 | [前端请求](src/workspace/fim.js) 在光标处截取上下文。[正文和代码](shared/fim-text.mjs) 接收插入文本，[文档表格和工作表](shared/fim-cells.mjs) 接收同一格式的单元格映射。[服务端代理](server/models/fim.mjs) 从独立配置取得密钥，转发请求并返回补全文本。 |
| 在线文件修改 | [working-files.mjs](server/workspace/working-files.mjs) 管理本地副本和单文件提交。[session-reviews.mjs](server/agent/session-reviews.mjs) 恢复当前会话尚未采纳的版本。选区和 Tab 采纳仍由 [shared/online-file-edit.mjs](shared/online-file-edit.mjs) 限定修改范围。 |
| 工具循环及重试、压缩策略 | [server/agent/policy.mjs](server/agent/policy.mjs) 的 `loopPolicy`，以及 [server/agent/run.mjs](server/agent/run.mjs) 的 `runAgent` |
| 模型协议、上下文窗口、输出 token 和供应商适配 | [Agent](server/agent/model.mjs)、[FIM](server/models/fim.mjs)、[模型发现及对话连接测试](server/models/client.mjs) |
| 工具清单、参数与执行 | [shared/agent-catalog.mjs](shared/agent-catalog.mjs) 的描述和 [server/agent/tools.mjs](server/agent/tools.mjs) 的注册。在线文件的工具参数见 `server/workspace/file-tools.mjs`，目录解析和读写逻辑见 `server/workspace/online-files.mjs`，表格及媒体操作见 `server/agent/table-tool.mjs`，画布操作见 `server/workspace/canvas-tools.mjs` |
| 技能发现、导入、按需加载 | [server/skills.mjs](server/skills.mjs)、[HTML 原型](skills/html-prototype/SKILL.md)、[PRD 写作](skills/prd-writing/SKILL.md)、[表格分析](skills/workbook-analysis/SKILL.md)、[画布绘图](skills/excalidraw/SKILL.md) |
| 图片、附件和临时任务目录 | `server/agent/context.mjs`、`server/attachments/attachment-parser.mjs`、`server/runtime/task-environment.mjs` |
| 在线文件快照与表格导入 | [online-snapshots.mjs](server/workspace/online-snapshots.mjs) 生成文件内容，[session-online.mjs](server/runtime/session-online.mjs) 管理会话缓存和任务目录，[table-import.mjs](server/workspace/table-import.mjs) 处理导入范围与目标单元格 |
| 会话续接、持久化记录和流式展示 | `server/agent/queue.mjs`、`src/chat/chat-queue.js`、`server/agent/conversation.mjs`、`server/agent/history.mjs`、`server/agent/stream.mjs`、`src/chat/chat-trace.js` |
| 语音草稿、录音和识别 | `src/editor/transcription/` 管理临时装饰层、面板、音频采集和实时连接；`server/asr/` 管理加密配置及语音流代理；`src/workspace/speech-providers.js` 提供配置界面。 |
| 供应商存储、选择与管理界面 | `server/models/providers.mjs`、`server/models/routes.mjs`、`src/workspace/providers.js` |
| HTTP 入口、登录和工作区版本 | `server/index.mjs`、`server/storage.mjs`、`src/service.js` |
| 会话与目标文件的对应关系 | [server/agent/routes.mjs](server/agent/routes.mjs) 解析请求所属文件，[server/agent/history.mjs](server/agent/history.mjs) 按文件与会话定位历史；目标文件的待审修改独立归档 |
| 分享开关与旧链接 | [src/review/file-sharing.js](src/review/file-sharing.js)、[server/sharing/files.mjs](server/sharing/files.mjs) |
| 划词定位和写入范围 | [src/editor/selection-reference.js](src/editor/selection-reference.js) 生成原文范围，[server/agent/selection.mjs](server/agent/selection.mjs) 校验并限定写入 |
| 编辑器、HTML、画布和工作区布局 | `src/editor/document-editor.js`、`src/workspace/html-source.js`、`src/workspace/board.js`、`src/shell.html`、`src/style.css` |

[working-workbook.mjs](server/workspace/working-workbook.mjs) 与前端复用 [Excel 导入导出](shared/excel.mjs)。[工作簿计算](server/workspace/workbook-calculation.mjs) 检查新写入的公式。文档表格使用 [cell-content.mjs](server/agent/cell-content.mjs) 计算公式，两者均使用 [xlcalc](https://github.com/drakosha/xlcalc)。

### 关键参数

| 行为 | 默认值和含义 | 调整位置 |
| --- | --- | --- |
| Agent 工具循环 | 支持[并行调用](#并行工具进度与停止)，含在线写入等顺序操作时整轮串行。普通轮数不限。连续 3 轮使用相同工具及参数且整轮均返回相同错误时停止，并显示失败原因。Pi 开启重试及自动上下文压缩，流超时为 120 秒 | `server/agent/policy.mjs` |
| 错误纠正和输出截断 | `maxCorrections: 2`。遇到 `length` 时，Pi Durable 结束本轮，保留已输出的文字，跳过该次响应里的所有工具调用。PaperSail 不自动重试。在原会话发送“继续”或补充要求后，Pi 会在模型上下文中为缺失的工具结果补上错误说明 | `server/agent/policy.mjs`、`server/agent/run.mjs` |
| Agent 模型预算 | 会话上下文默认 200,000 token，最低 32,000。接近窗口上限时，Pi 会压缩可归纳的旧消息。`XUYE_MAX_OUTPUT_TOKENS` 是单次输出预算，默认 32,768，可设置为 1–127,999，实际请求还受剩余上下文约束 | `shared/chat-sessions.mjs`、`server/agent/model.mjs`、`server/agent/policy.mjs` |
| 正文和源码 FIM | 输入停顿后，代码等待 180 ms，正文与文档表格等待 280 ms。双按 Tab 的识别间隔为 280 ms。正文前后窗口按 1,250 和 400 个估算单位截取，代码为 1,650 和 550。ASCII 字符计 0.34，其他字符按 UTF-16 长度估算，实际 token 数由模型决定。少量元数据和相关片段另计。正文自动和手动输出上限分别为 72 和 240 token，代码为 100 和 320 token。 | `src/editor/fim-context.js`、`shared/fim-text.mjs` |
| 表格 FIM | 独立工作表在选区或内容稳定 600 ms 后自动触发。文档表格和工作表最多采样 512 个非空单元格，值或公式与坐标合计按约 7,600 个字符限量。另附光标、选区和必要的只读引用。自动和手动输出上限分别为 420 和 1,800 token。展开后单次文档表格预览至多 1,800 格，工作簿至多 20 万格。 | `shared/table-completion-context.mjs`、`shared/fim-cells.mjs` |
| 划词问答 | 请求在 `refs` 中携带 `{kind:"range",id,start,end,text,digest}`。`[start,end)` 对应原始 HTML 源码的 UTF-16 偏移，`digest` 是原文 SHA-256。源文件已改变时需重新选择 | `src/editor/selection-reference.js`、`server/agent/selection.mjs` |
| 对话输入框 | 可拖动上边缘，也可聚焦边缘后按上下键，每次调整 16 px。默认高度 70 px，下限 62 px，上限取 540 px 和窗口高度 52% 中的较小值。偏好保存在浏览器的 `xuye.composerHeight` | `src/chat/composer.js` |

### 工具如何选择

发起任务时，系统已将当前文件放进会话工作目录。用返回的相对路径操作即可。其他文件先按 ID 获取，获取后会关联到当前会话。每个文件保留自己的版本和审阅结果。

| 操作 | 工具 | 使用示例 |
| --- | --- | --- |
| 浏览目录 | `list_online_files` | `{"parent_id":null}` 从根目录开始，支持 `offset`、`limit` |
| 获取文件 | `get_online_file` | `{"id":"B"}` 返回可编辑的 `path`。传入文件中的 `image_url` 可查看指定图片。将原网址直接用于文档或 HTML 的 `img src` |
| 搜索和定位 | `find`、`grep`、`read` | 用 `{"pattern":"新增课程","literal":true,"path":"files/B.html"}` 搜索文本，在匹配行附近读取源码 |
| 修改工作文件 | `edit`、`write`、`bash` | 文本局部替换用 `edits`，批量处理可以用 Python 或 Node |
| 需求文档配图 | `embed_view_screenshots` | 传入 `document_path` 和 `html_path`，补好本地文档里的截图后再提交 |
| 提交一个文件 | `commit_online_file` | 已有文件传 `{"id":"B"}`。也可带 `title`、`parent_id` 重命名、移动 |
| 辅助工作 | `skill_load`、`subagent`、`compact_context` | 按需加载技能、委派任务、请求压缩上下文 |

划词或选择文档表格单元格时，只提供选区工具 `edit_selection` 和必要的辅助工具。表格选区可用 `import_file` 导入 CSV 和 Excel 数据，写入范围必须在所选单元格内。自动补全独立运行。

### 文件与提交

- 文档使用 `.doc.html`，保存编辑器支持的 HTML 正文片段。字段说明用无序列表。表格公式写在单元格的 `data-formula` 属性中。图片和视频可使用工作目录内的相对路径，提交时导入。
- 产品原型使用 `.html`。保留捕获页面的回放脚本和资源引用。提交检查标记结构和修改过的内联 JavaScript 语法，交互行为需要单独验证。
- 表格是可用 openpyxl 等库处理的 `.xlsx` 工作簿。保存时保留公式和工作表。提交时校验工作簿并返回新写入公式的结果样例或具体出错单元格。
- 原型画布使用 `.excalidraw` JSON。保留图元 ID 和资源。提交支持矩形、椭圆、菱形、文本、连线、箭头以及原有的绑定关系。显式宽高须为正数。

修改现有页面时，在工作目录中直接编辑已获取的文件。

```json
{"path":"files/B.html","edits":[{"oldText":"<button>添加</button>","newText":"<button>新增课程</button>"}]}
```

向 `commit_online_file` 提交文件 ID。服务端会对照工作副本的基线版本，无需模型传版本号。

```json
{"id":"B","final_answer":"已将按钮改为「新增课程」。"}
```

新建时先将内容写入本地文件，再指定类型、标题和父目录。根目录的 `parent_id` 为 `null`。文件类型为 `document`、`html`、`spreadsheet` 或 `canvas`。文件夹使用 `folder` 并省略路径。后续修改使用返回的 ID 和工作路径。

```json
{"path":"report.xlsx","type":"spreadsheet","title":"费用汇总","parent_id":null}
```

如果用户明确要求删除，先获取要删除的文件，再通过 `commit_online_file` 提交 `{"id":"B","delete":true}`。只允许提议删除已保存、没有子项且没有待审修改的单个文件。删除工作目录中的副本不会删除在线文件。

每次只提交一个文件。校验失败会保留工作副本和上一次成功提交，Agent 修复后可以重提。最后一个文件才可以带 `final_answer`。同一会话继续修改待审稿时，页面保留原始基线，只显示最后一版差异。开始逐项审阅后，先处理完已做出的选择。

### 会话快照和工作文件

两个 Agent 从同一版本修改同一文件时，先提交的版本进入会话草稿。后提交者收到 `version_conflict`，其中 `path` 是最新稿，`base_path` 是修改前的内容，`local_path` 是自己的修改。Agent 对照后两份文件，把自己的改动合入最新稿，再按 ID 提交。若子任务未完成合并，主 Agent 可从返回的文件回执中接手。不会让用户手工处理子任务间的版本冲突。

- Bash、`read`、`write` 和 `edit` 都以当前 Agent 的工作目录为基准。`$TMPDIR`、`$HOME`、`$PWD` 和 `~` 都指向这里。Linux 上四个工具还共享该 Agent 的私有 `/tmp`。例如，Bash 在 `/tmp/shot_modal.png` 保存截图后，可直接用 `read({"path":"/tmp/shot_modal.png"})` 查看。相对路径 `shot_modal.png` 指向工作目录中的另一份文件。主任务与各子任务的 `/tmp` 相互隔离。要通过在线工具导入文件，请将文件保存到工作目录并传相对路径。
- 同一会话的工作文件和 Linux 私有 `/tmp` 会保留到删除会话。暂停后点「继续」、发送新要求或在任务结束后追问，都能沿用之前的脚本和输出。每轮会重新挂载可用的附件、技能资源和只读快照。工作文件不会自动同步到在线文件，提交前请核对当前版本。
- 从提问或回复创建分支时，分支继承截至该条消息的对话、工具记录和对应节点的在线文件快照。分支拥有独立的快照目录和任务工作目录，沿用工作区共享依赖。原会话的临时脚本、输出文件、暂停状态和排队消息不会复制到分支。
- 删除会话会清理该会话的任务目录、快照缓存和排队消息，保留在线文件、共享技能和依赖。运行中的任务需要先暂停。仅关闭会话标签会保留这些数据。
- Bash 中的 `pip install` 和 `npm install` 默认将依赖装入工作区共享目录。同一工作区的后续任务也能使用这些包和命令。将独立命令装到 `~/.local/bin`，Linux 字体放到 `~/.local/share/fonts`。Playwright 下载的浏览器按版本复用。升级依赖会影响其他会话，建议固定重要依赖的版本。

### FIM 补全与采纳

自动补全和双 Tab 使用相同的 FIM 服务。自动开关只控制停顿触发。双 Tab 可随时请求，预览期间再双按可换一版。浏览器保留文件 ID、编辑器位置和快照，向工作区的 `POST api/fim` 发送模型记录 ID 及 FIM 参数。服务从已保存的配置取得供应商地址、凭据和模型 ID。它只转发补全参数，补全流程不会启动 Agent、提交文件修改工具或回退到聊天接口。

| 光标位置 | 发给模型的主要上下文 | 预览方式 |
| --- | --- | --- |
| 正文、标题、列表 | 标题、章节、列表位置、光标两侧文本、最多四个相关片段及近期编辑摘要。附近表格只采样，媒体只带类型或文字标签。 | 按 Markdown 解析插入片段，保留光标后的内容。 |
| 文档代码块、HTML 源码 | 当前源码缓冲区的局部前后缀、语言、相关定义。HTML 还区分标签、属性、脚本和样式。 | 按源码原样插入，过滤重复缩进和确定重复的闭合标签。 |
| 文档表格、独立工作表 | 当前表的稀疏数据、光标、可写范围、合并信息或表前说明。工作表可携带只读的跨表表头和引用范围。 | 由前端校验地址、展开相对公式、计算预览。在当前表或选区外的内容不写入。 |

例如，表格 FIM 提示末尾是 `Result: {`，后缀是 `}` 和换行。模型在缺口返回 `"C3:C5":"=A3*B3"` 后，前端可预览 `=A3*B3`、`=A4*B4`、`=A5*B5` 三条公式。不同值可按地址逐一给出。公式预览显示首个新错误的位置及错误码，例如 `T2!C4 #DIV/0!`。单元格内容中间的补写须保留两侧文字。此入口只补单元格内容，插入或删除整行可通过编辑器或 Agent 完成。

只有按 Tab 采纳才会修改编辑器并走原有保存流程。Esc、切换文件或改变选区会取消当前建议。继续键入与当前纯文本建议相同的开头时，前端可以直接显示剩余部分。接口失败、表格结果截断或格式异常时不会自动写入内容。

### Pi Durable 如何管理会话

工作台为每个会话分配独立的 Pi SQLite 存储。同一会话在不同文件中使用同一份执行记录。分支通过 Pi 的祖先可见条目查询读取选定节点及以前的记录，在独立会话库中提交这段记录，并映射上下文压缩边界。消息通过 `Conversation.submit` 提交，服务等待 `Submission.wait` 返回结果。工具的输入和返回值来自已提交的 Pi 记录。工作台另外负责把用户点击 Keep 的修改应用到相应在线文件。暂停使用 `Conversation.abort`，继续使用 `type: "continue"`。

输入框上方可调整顺序的待发送消息保存在应用定义的 Pi 会话文档中。排队的消息正式提交时，出队和创建 submission 使用同一笔 Pi 事务。服务还用 Pi 事务把工具结果与相应的文件修改快照关联。若进程在工具完成后退出，重新连接原请求会取回已提交的修改与执行记录。交付归档使用单独的工作区事务，同一个已完成答复可以安全重取。

进程在工具执行中退出时，Pi 根据工具声明的 `replay` 策略恢复。纯查询工具如 `list_online_files`、`grep` 和 `find` 可以重新执行。涉及工作副本、提交或写入的操作不会盲目重放。

### 并行工具、进度与停止

同一轮模型回复中，若只调用 `bash`、`subagent`、`read`、`list_online_files`、`grep` 和 `find`，Pi 可并行执行这些调用。混入在线写入、修改任务文件等其他工具时，整轮按原顺序执行。需要先生成再读取的文件应分轮处理。

- 主 Agent 通过 **`subagent`** 一次委派 1 至 4 项任务。每项在独立的 Pi 子会话中使用同一模型，按 `task` 和可选的 `context` 自主执行多轮，不继承主对话记录。子 Agent 可以执行 Bash、使用技能和在线工具，不能再委派。Pi 收到完成信号后唤醒等待中的工具，按委派顺序返回结果。
- 主任务和各子任务使用独立目录，可通过同一个文件 ID 修改同一份会话草稿。每个子 Agent 先用 `get_online_file` 取得当前版本，再修改自己的副本。
- 工作区将版本检查、写入、快照和工具回执串行化。主 Agent 会收到子任务最终的提交和未解决冲突记录。暂停保留已成功提交的草稿。
- 工作台通过 Pi 的 `ToolTask` 钩子和 `LiveDoc` 跟踪**实时进度**，进度事件中的 `liveTools` 提供任务编号、状态、起始时间、近期输出摘要和可停止标记。嵌套任务可带 `parentTaskId`。界面显示运行时长和最近输出，执行记录保留最终工具结果。
- 主 Agent 和子 Agent 的每次工具调用都由 Pi 创建一个归属于该调用的检查任务。工具执行期间，检查任务通过 `sleepUntil` 等待。工具挂起后再唤醒时复用同一个检查任务，工具结束便取消检查。首次检查前结束的调用不会额外请求模型。
- PaperSail 的 `reviewDelayMs` 默认是 30,000 毫秒。首次等待 30 秒，检查后再等 60 秒，随后每次间隔 120 秒。每轮由同一模型在独立的单轮会话中判断进度，无工具权限。它可以看到经过脱敏和截断的目标、工具摘要以及当前和上次进度。委派任务还会提供各子 Agent 的轮次和最近工具成败记录。主对话不会插入检查消息。
- **自动停止**要求模型返回明确的 `STOP` 和本次检查中的目标编号。执行前还会复核工具输出或子任务进度。无效编号、过期判断、单纯耗时长或没有进展证据时继续执行。写入、编辑和嵌入工具执行期间受到保护。
- **手动停止**分三个范围。「停止工具」结束该次调用，子 Agent 可以继续处理结果。「子 Agent」旁的「停止」只结束该子会话，保留已写入的草稿。「停止整组」结束本次委派。底部「暂停」针对整个请求。

Pi 把执行阶段和恢复数据保存在 `checkpoint`。等待子会话时，`notify` 会在其结束时发送 `SubmissionSettled` 信号。委派工具醒来后检查回执，仍有未完成的子任务就继续等待，全部结束后按原顺序交付。这样单个子任务失败或停止时，其他子任务仍能完成。调度由 [Pi Durable 1.11.0](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/README.md) 驱动。

实现见 [工具进度和检查](server/agent/tool-supervision.mjs) 与 [子任务](server/agent/subagent.mjs)。

### 添加技能

每个技能以 `SKILL.md` 为入口，YAML frontmatter 至少包含与目录名一致的 `name` 和说明用途的 `description`。发现阶段只提供元数据。匹配后，`skill_load` 通过 `name` 加载单项技能，也可通过 `names` 一次加载最多 8 项。返回入口正文和基准路径，总长最多 32,000 字符。Agent 可按入口说明用 `read` 打开 `references/` 中的资料，用 `bash` 执行 `scripts/` 中的脚本。显式指定 `/skill:名称` 会随当前请求加载入口。也可直接在「工作区设置 → Agent 工具与技能」导入整个文件夹。额外技能搜索路径通过 `XUYE_SKILL_DIRS` 配置。

要在对话中编写可复用技能，可以直接让 Agent 用 Pi 的 `write` 创建 `.agents/skills/review-prd/SKILL.md`，再写入同目录的 `references/checklist.md` 和 `scripts/check.py`。这个目录对应本工作区数据目录的 `skills/`，服务重启后仍可使用。每次向 Agent 发送新消息时，服务都会重新发现技能，把最新的名称和描述放入本次模型请求。创建、修改或删除技能后，继续在同一会话发送消息即可。已发出的请求使用发起时的技能目录。

## HTTP 接口

以下均相对工作台的部署前缀。写请求使用 JSON，附件上传使用文件字节。所有者接口使用登录后获得的 HttpOnly Cookie。

| 方法与路径 | 输入与返回 |
| --- | --- |
| POST `api/login`、`api/logout` | 登录字段为 `username`、`password`、可选 `remember` |
| GET / POST `api/workspace` | 获取目录索引与版本，保存时发送 `{revision,data}`。其他窗口已更新时返回 409 |
| GET `api/workspace/file?id=…` | 获取单个文件和它关联的会话。目录摘要不会覆盖未加载文件的正文 |
| GET / POST `api/workspace/directory` | 读取目录展开偏好，或用 `{id, expanded}` 更新一个节点 |
| POST `api/agent/fork` | 提交 `{revision,doc,chatId,index,role}`，role 取 user 或 assistant。返回独立分支及新版号 |
| GET `api/models` | 返回对话目录 `providers`、补全目录 `fimProviders` 和 `selections.agent/completion`。兼容字段 `profiles`、`active` 只对应对话。 |
| POST `api/providers/save` | `{id?,kind?,name,base,apiKey?,models:[模型ID]}`。用途 `kind` 为 `chat`（默认）或 `fim`。返回更新后的目录和 `savedProviderId`。 |
| POST `api/providers/discover`、`api/providers/test` | `{id?,kind?,base,apiKey?}`，测试另带 `model`。FIM 连接测试使用前后缀。 |
| POST `api/providers/delete`、`api/models/switch` | 删除使用 `{id,kind?}`。切换使用 `{id,scope}`，模型记录须与 `agent` 或 `completion` 用途匹配。 |
| GET `api/asr/providers` | 独立语音供应商清单及 `selection:{providerId,model}`，不返回密钥 |
| POST `api/asr/providers/save`、`api/asr/providers/delete` | 保存 `{id?,name,endpoint,apiKey?,models:[模型名]}`，删除传 `id`；更换地址必须重新提供密钥 |
| POST `api/asr/select` | `{providerId,model}`，保存工作区当前语音模型 |
| WS `api/asr/realtime` | 同源登录鉴权。先发 `{type:"start",providerId,model,language}`，收到 `ready` 后持续发送 16kHz 单声道 PCM16 二进制帧；`end` 结束一段，`finish` 完成全部识别。返回 `text`、分段 `done`、最终 `done{final:true}` 或 `error`；断开连接会终止上游识别 |
| POST `api/fim` | `{modelId?,prompt,suffix?,max_tokens?,temperature?,stop?}`，返回 `{text,truncated}`。需登录，可中止。 |
| POST `api/agent` | `{mode:"chat",doc,chatId?,question,modelId?}`。聊天可通过 Accept `application/x-ndjson` 接收 progress、result、error。 |
| POST `api/agent/queue` | 按 `doc`、`chatId` 获取队列（`list`）、追加消息（`add`）或将指定 `requestId` 移至队首（`prioritize`）。队列保存在 Pi Durable 会话文档中，出队与提交用户输入共用一次事务。 |
| POST `api/agent/stop-tool` | 按 `doc`、`chatId`、`attemptId` 和 `taskId` 停止指定的运行中任务 |
| POST `api/agent/pause`、GET `api/agent/history` | 以 `doc` 和 `chatId` 定位会话，暂停携带对应 `attemptId`，历史支持通过 `tool` 查询工具明细 |
| GET `api/agent/draft` | 以 `doc`、`chatId`、`requestId` 和草稿 `id` 读取最新成功写入的单份草稿。文件列表见进度事件或暂停记录的 `drafts` |
| POST `api/agent` 处理暂停草稿 | 在聊天请求中将 `requestId` 和 `resumeFrom` 都设为暂停请求的 ID，带上最新暂停记录的 `draftAdmission`。用 `draftAction` 指定 `takeover` 或 `discard` |
| GET `api/agent-catalog`、POST `api/skills/import`、POST `api/skills/delete`、GET `api/skills/export` | 工具与技能目录、技能包导入导出 |
| POST `api/attachments?name=…&chatId=…` | 上传图片、PDF、Word、Excel、CSV、TSV、UTF-8 文本或源码。图片返回可公开访问的 `image_url`，其他附件仅供登录后使用。自动粘贴转换时附带 `pasted=1`。每个文件最多 50 MB，每次提问所附图片合计最多 50 MB |
| GET `api/attachments/{id}/text` | 登录后以纯文本预览源码或分隔文本 |
| POST `api/attachments/discard` | 提交 `{chatId,id}`，移除本会话尚未发送的文本附件 |
| POST `api/videos`、POST `api/images` | 登录后上传视频或图片原始字节，返回静态地址 `url`。图片也兼容旧客户端提交的 `{src}` |
| GET 或 HEAD `api/resources/{id}` | 凭直链访问图片或视频，支持单段 Range 请求。加 `?download=1` 下载原文件 |
| POST `api/share`、GET `s/{token}` | 发送 `{doc,lookup:true}` 查询状态，`{doc,enabled:true/false}` 开关链接。可指定 `file` 和 `version`。公开评审数据位于 `api/public/{token}` |

## 构建与验收

按照[本地启动](README.zh-CN.md#本地启动)安装依赖并构建。运行 `npm start` 后，在浏览器里确认工作台能加载、文件能保存，刷新后内容仍然可见。真实模型的抽样结果见[版本验收记录](examples/v1.0.0-checks.md)。

日常开发使用 `chelen`，验收后将同一提交快进到 `main`，并在 `main` 上打版本标签。
