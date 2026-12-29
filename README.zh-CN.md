<p align="center">
  <img src="public/readme/papersail.svg" width="100%" alt="PaperSail 纸舟 · 给产品经理的 AI 工作台">
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="public/readme/workspace.zh-CN.png">工作台全貌</a> · <a href="#本地启动">本地启动</a> · <a href="https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prd.html">看板示例 PRD</a> · <a href="https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prototype.html">试试配套原型</a>
</p>

# PaperSail · 纸舟

纸舟是一个可以自托管的 AI 工作台，专为产品经理设计。把**文档、表格、原型画布和 HTML** 放在同一个项目里，接入你常用的模型。

「那我点一下这里，会发生什么？」以前开需求评审会，我得翻到 PRD 对应的章节解释半天。做纸舟的初衷很简单，把原型放在需求旁边，让同事当场点一下。

## 从空白文档到图文 PRD 和交互原型

新建一份文档，把下面这段话发给 Agent。

> 用 prd-writing 做一个渠道预算分配后台。总预算 5 万元，可以调整各渠道预算，实时预览剩余额度，超出预算时禁止提交。交付图文 PRD 和可交互的 HTML 原型。

![Agent 编写 PRD，生成 HTML 原型并嵌入两张实际页面截图。采纳后打开原型，分别测试超预算和正常调整。](public/readme/agent.zh-CN.gif)

Agent 按照内置的 [prd-writing 技能](skills/prd-writing/SKILL.md)编写需求文档，生成 HTML 原型，再打开原型，把页面和弹窗的截图插回对应章节。你可以在修改处逐条选择 **Keep** 或 **Undo**，也可以在对话里点「全部 Keep」。

动图里，搜索投放原有 12,000 元预算，预算池还剩 5,000 元。试着填入 18,000 元，原型会拦住这次提交。改成 15,000 元，提交后余额就变成了 2,000 元。

## 只写表头，连按两下 Tab 补齐四列公式

做投放复盘时，我知道要看哪些指标，偏偏总记不住公式。这里先填入 12 个渠道的原始数据，后面四列只写表头，连第一行示例公式都没填。

选中第一个空单元格，连按两下 **Tab**，预览转化率、获客成本、投产比和投放建议。再按 **Tab** 采纳，或按 **Esc** 放弃。关掉自动补全后也可以主动触发。

![一次预览 48 个单元格的公式。把应用市场收入从 11,500 改为 20,100，投放建议从「观察」变为「放量」。](public/readme/tab-sheet.zh-CN.gif)

## 文档里的月报也能自动重算

在文档表格里也能用双 Tab。六个订阅套餐，填好单价、订单数和退款单数，就可以预览订单额、退款额、净收入和合计行的 23 个公式。发现退款单数记错了，直接在文档里改，合计跟着更新。

![在订阅收入月报中补齐明细和总计。把专业月付的退款单数从 15 改成 10，净收入合计更新为 174,140。](public/readme/tab-document-table.zh-CN.gif)

双 Tab 也支持文档正文和 HTML 源码。把光标放到要续写的位置，先看建议，再决定是否采纳。

## 边开会，边写文档

在准备记录结论的那一行，点 **＋ → 语音转录**。转录草稿实时更新，你可以继续编辑文档的其他部分。暂停后可以校对，点「完成」才会写入正文。在此之前，分享页面、Agent 对话和自动补全都看不到这段草稿。

![在会议记录的「评审结论」下插入实时转录草稿，点击「完成」后写入正文。](public/readme/transcription.zh-CN.gif)

*动图录自纸舟，使用示例数据和预设的模型回复、语音识别结果。工具调用、原型截图和公式计算均由应用实际执行。*

## 和团队一起评审

- **引用资料。** 在同一轮对话里引用文档、图片或单元格选区，让 Agent 跨工作表核对数据，或在 Excalidraw 原型画布上画出可编辑的流程图。
- **接着上次的任务做。** 纸舟使用 [Pi Durable](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md) 作为 Agent 框架，用 SQLite 保存会话消息、工具调用和任务状态。可以查看执行记录、暂停和继续任务，也可以从历史消息新建分支。
- **发个链接给同事。** 四类文件都能分享。访客无需登录就能体验原型、临时筛选表格，原文件保持不变。随时关闭链接即可收回访问权限。

## 本地启动

准备 Node.js 24、npm 和 Git。Agent 文件工具还需要 Python 3.8 或更高版本。要让 Agent 自动截取原型页面，还需在服务器安装 Chrome 或 Chromium，必要时用 `XUYE_CHROME` 指定可执行文件路径。

```sh
git clone https://github.com/rechechelly/prd_agent.git
cd prd_agent
npm ci
npm ci --prefix server
npm run build
npm start
```

1. 打开 [本地工作台](http://127.0.0.1:4317/)，用 `admin` 和 `.private/首次登录密码.txt` 中的随机密码登录。在登录页或侧栏底部可以切换简体中文和英文。
2. 在 **工作区设置 → 对话模型** 添加兼容 OpenAI Chat Completions 的服务，选择支持流式工具调用的模型。读图需要图片输入能力。Agent 默认按你的提问语言回复。
3. 在 **工作区设置 → FIM 补全** 单独填写 Base URL、API Key 和模型 ID，每行一个。正文、代码和表格共用此配置。可在自动补全开关旁切换模型。[DeepSeek FIM](https://api-docs.deepseek.com/zh-cn/api/create-completion/) 使用 `https://api.deepseek.com/beta`，其他兼容服务需支持 `POST /completions` 的 `prompt` 与 `suffix`。
4. 可选的 **语音模型** 配置包括接口地址、API Key 和模型名。自动识别语言时，可使用兼容 vLLM 的 `wss://…/v1/realtime` 进行实时转录。指定中文、英语或日语时，使用 `/v1/audio/transcriptions` 滚动识别。

纸舟面向单人自托管。工作区默认保存在 `.private/`。使用 AI 功能时，相关内容或音频会发送到你配置的服务。公网部署和备份方法见[部署指南](部署说明.md)。

## 参与开发

`npm test` 运行工具和逻辑测试，`npm run test:browser` 在 Chrome 或 Chromium 中运行交互测试。

[开发指南](GUIDE.md) · [内置技能](skills/) · [Agent 工具](shared/agent-catalog.mjs) · [测试用例](tests/) · [版本验收记录](examples/v1.0.0-checks.md)

感谢 [Pi](https://github.com/earendil-works/pi)、[Tiptap](https://github.com/ueberdosis/tiptap)、[Excalidraw](https://github.com/excalidraw/excalidraw) 和 [xlcalc](https://github.com/drakosha/xlcalc) 的维护者与贡献者。

[Apache License 2.0](LICENSE) · [第三方项目、素材及许可](THIRD_PARTY_NOTICES.md)
