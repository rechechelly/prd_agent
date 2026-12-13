<p align="center">
  <img src="public/readme/papersail.svg" width="100%" alt="PaperSail 纸舟 · 给产品经理的 AI 工作台">
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="#本地启动">本地启动</a> · <a href="https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prd.html">读一份示例 PRD</a> · <a href="https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prototype.html">试试配套原型</a>
</p>

# PaperSail · 纸舟

**写清需求，点开原型，再用数据检验结果。** 纸舟支持**文档、表格、原型画布和 HTML** 四种文件，可以放在同一个项目里。工作区支持自托管，模型由你选择。

![纸舟工作台全貌，左侧是示例项目目录，中间是带界面样稿和规则表的试用到期提醒 PRD，右侧是 Agent 的修改建议](public/readme/workspace.zh-CN.png)

| 文件类型 | 在「试用到期提醒」项目中怎么用 |
| --- | --- |
| **文档** | 实时转录评审会议，把讨论结论写成 PRD 里的验收标准。 |
| **表格** | 用公式计算各渠道从试用到付费的转化率，数据更新后自动重算。 |
| **原型画布** | 画出提醒流程，标明「消息排队后客户才付款」的处理分支。 |
| **HTML** | 做一个能点击的升级页面，改完源码直接预览，试走一遍升级流程。 |

我是产品经理。「试用快到期了，提醒团队续费」听上去只有一句话。直到评审时有人问，提醒已经排进队列，客户刚好付了钱，这条消息还发吗？我想先把这种边界情况写进 PRD，做一个能点的原型，跟团队走一遍流程，再决定哪些页面值得花一个下午在 Figma 里细画。

功能上线后，同事又问各渠道的转化率。每到这个时候，我都得重新查一遍 Excel 公式。

## 连按两下 Tab

选中转化率一列的第一个空单元格，连按两下 **Tab**。纸舟会建议整列公式，也会考虑试用团队数为零的情况。先看预览，再按 **Tab** 接受，或按 **Esc** 放弃。

![双 Tab 预览转化率公式，确认后填入 F3 到 F13](public/readme/tab-sheet.zh-CN.gif)

补全跟着光标走。即使关闭自动触发，也能用双 Tab 主动请求建议。

<details>
<summary><strong>在文档里</strong> · 补上遗漏的验收条件</summary>

如果团队在发送前已经付费，就取消这次提醒。可以在现有规则后补上这条验收条件，也可以把光标放进文档表格里补全单元格。

![在 PRD 中补上发送前的付费检查](public/readme/tab-prose.zh-CN.gif)

</details>

<details>
<summary><strong>在 HTML 源码里</strong> · 用一句注释补出交互</summary>

在注释中说明点击按钮后的动作，在 Raw Text 里预览代码改动，接受后切回渲染模式试一试。

![补全查看套餐的按钮，再切回渲染模式点击](public/readme/tab-code.zh-CN.gif)

</details>

## 边开会，边在文档里实时转录

在准备记下结论的那一行，点 **＋ → 语音转录**。说话时，识别出的文字会实时出现在草稿里，你可以继续编辑文档其他部分。暂停后可以校对，点击「完成」才会把文字插入正文。在此之前，分享页面、Agent 对话和自动补全都看不到这段草稿。

![实时转录团队讨论，暂停校对，再把评审结论插入会议记录](public/readme/transcription.zh-CN.gif)

## 让 Agent 根据会议记录更新 PRD

提醒发给谁？消息排队后客户才付款，还要发吗？Agent 读取会议记录，针对需求文档（PRD）中的两条规则提出修改建议。你可以在正文旁逐处选择 **Keep** 或 **Undo**，也可以在对话里点 **全部 Keep** 一次采纳。

![Agent 读取会议记录、修改 PRD 中的两条规则，用户查看增删并采纳](public/readme/agent.zh-CN.gif)

纸舟使用 [Pi Durable](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md) 作为 Agent 框架。每个会话都有独立的 SQLite 数据库，保存消息、工具调用记录和任务状态。你可以查看 Agent 用过哪些工具，暂停和继续任务，或从某条历史消息新建分支。

*动图录自实际编辑器，使用演示数据、预设的语音识别结果和模型回复。*

## 分享一个能直接体验的原型

在同一轮对话里引用上一版需求、截图或表格选区，让 Agent 在 Excalidraw 画布上画出可编辑的流程，再生成能点击的 HTML 原型。四类文件都能通过链接分享。访客无需登录，可以试用原型或临时筛选表格，原文件保持不变。随时关闭链接即可收回访问权限。

上线后，跨工作表对比各渠道的转化率和收入。把报表、访谈、备忘和评审结论放在需求旁边，慢慢积累成自己的产品知识库。

新建一份文档，试试这条指令。

> 写一份 SaaS 试用到期提醒的 PRD。到期前 3 天只提醒团队管理员，发送前再检查付款状态。补上「通知排队后才付款」的验收场景，再做一个 HTML 原型，展示已付款的客户点开旧提醒会看到什么。

## 本地启动

准备 Node.js 24、npm 和 Git。Agent 文件工具还需要 Python 3.8 或更高版本。

```sh
git clone https://github.com/rechechelly/prd_agent.git
cd prd_agent
npm ci
npm ci --prefix server
npm run build
npm start
```

1. 打开 [本地工作台](http://127.0.0.1:4317/)，用 `admin` 和 `.private/首次登录密码.txt` 中的随机密码登录。在登录页或侧栏底部可以切换简体中文和英文。
2. 在 **工作区设置 → 对话模型** 添加兼容 OpenAI Chat Completions 的服务，选择支持流式工具调用的模型。补全需要支持强制工具调用，读图需要图片输入能力。Agent 默认按你的提问语言回复。
3. 可选的 **语音模型** 配置包括接口地址、API Key 和模型名。自动识别语言时，可使用兼容 vLLM 的 `wss://…/v1/realtime` 进行实时转录。指定中文、英语或日语时，使用 `/v1/audio/transcriptions` 滚动识别。

纸舟面向单人自托管。工作区默认保存在 `.private/`。使用 AI 功能时，相关内容或音频会发送到你配置的服务。公网部署和备份方法见[部署指南](部署说明.md)。

## 参与开发

`npm test` 运行工具和逻辑测试，`npm run test:browser` 在 Chrome 或 Chromium 中运行交互测试。

[开发指南](GUIDE.md) · [内置技能](skills/) · [Agent 工具](shared/agent-catalog.mjs) · [测试用例](tests/) · [版本验收记录](examples/v1.0.0-checks.md)

感谢 [Pi](https://github.com/earendil-works/pi)、[Tiptap](https://github.com/ueberdosis/tiptap)、[Excalidraw](https://github.com/excalidraw/excalidraw) 和 [xlcalc](https://github.com/drakosha/xlcalc) 的维护者与贡献者。

[Apache License 2.0](LICENSE) · [第三方项目、素材及许可](THIRD_PARTY_NOTICES.md)
