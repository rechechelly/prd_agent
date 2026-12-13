# 叙页 · PRD Agent

**给产品经理的开源 AI 工作台。** 从一句需求写到一份可以评审的 PRD，画出流程，做出能点的 HTML 原型，再用 Excel 数据验证业务规则。支持自托管，自选模型。

[看示例 PRD](https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prd.html) · [试用配套原型](https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prototype.html) · [本地启动](#本地启动) · [部署指南](部署说明.md) · [开发指南](GUIDE.md)

## 为什么做叙页

我是产品经理。很多需求最初只有一句话，比如「专业版试用快到期了，提醒用户订阅」。

写进 PRD 才发现，**提醒谁？通知已经排队，用户刚好付了费，还发吗？点开旧通知，会不会又跳到付款页？** 这些问题想清楚了，研发才知道怎么做，测试也知道怎么验收。

我希望不用先打开 Figma 画完每个页面，就能拿着一份图文 PRD 和一个能点的原型，跟同事把流程走一遍。这就是我做叙页的起点。

日常我也用它记备忘、整理访谈、做报表。把用户反馈、评审结论和原型放在需求旁边，下一次迭代时，翻开这份产品知识库就能找回当初做决定的依据。

![试用到期提醒 PRD。Agent 将通知对象从所有成员改为管理员，并补上发送前的付费检查，用户可逐处采纳或撤销](public/readme/trial-review.webp)

*截图来自叙页工作台。「云帆协作」是虚构的 SaaS 产品，数据、对话和转录文字均为演示内容。*

## 用一份 PRD 把规则讲清楚

在 Agent 对话里引用旧版 PRD，贴上用户反馈和页面截图，直接说这次要改什么。

> 试用到期前 3 天，只提醒团队管理员。发送前如果已经付费，就取消通知。请更新 PRD，补上验收场景，再画出点击历史通知后的两条路径。

Agent 可以同时引用**文档、表格、原型画布和 HTML**，也可以只看你圈出的一段文字、一张图片或几行数据。修改会在原文件中以红色标出删除、绿色标出新增。逐处点 **Keep / Undo**，或在对话的审阅卡片里批量处理。

<details>
<summary>看流程图 · 为什么要查两次订阅状态？</summary>

第一次决定发不发通知，第二次决定打开订阅详情还是购买页。图形和连线都能在 Excalidraw 画布里继续编辑。

![到期提醒流程。发送前检查付费状态，点击历史通知时再次检查](public/readme/trial-canvas.webp)

</details>

## 记得业务规则，忘了 Excel 公式？按两下 Tab

我经常要做转化报表。分子和分母很清楚，写到 `IF`、`SUMIFS`，还是会停下来查参数。叙页把自动补全做进了单元格。

让 Agent 按「付费团队数 ÷ 试用团队数，试用数为零时显示 0」写好第一行公式。选中下一格 **F3**，连按两次 **Tab**，就能预览后续 11 行的建议。按 **Tab** 采纳，按 **Esc** 取消。

![双 Tab 补全渠道转化率，公式栏显示当前行公式，F3 到 F13 的建议带紫色下划线](public/readme/trial-formulas.webp)

好友邀请带来 1,200 个试用团队，其中 336 个付费。F3 显示 **28.0%**，单元格里保存的是 `=IF(D3=0,0,E3/D3)`。往下每一行的引用都会跟着变，源数据更新后可以重算。

| 光标位置 | 双 Tab 可以做什么 |
| --- | --- |
| 文档正文 | 续写验收条件、纠正语病、整理 Markdown，根据附近的截图生成字段表 |
| 文档内的表格、独立工作簿 | 补表头、填数值、纠正数据，按行列规律批量填公式 |
| HTML 源码 | 根据注释续写交互逻辑，修正光标后面的参数或函数调用 |

打开自动补全，输入停顿时也会出现建议。关闭自动触发后，仍可双按 **Tab**。画布上的节点和连线通过 Agent 编辑。

## 边开评审会，边把反馈记在原文旁

在文档段落左侧点 **＋ → 语音转录**，说话时就能看到文字。转录期间可以继续改正文、用双 Tab 补全，或让 Agent 核对其他章节。

![文档中正在实时转录评审意见，临时草稿位于需求背景和提醒规则之间](public/readme/trial-realtime.webp)

**暂停**后可编辑草稿，切换文件会自动暂停，回来可以接着录。只有点 **完成** 才写入正文。此前草稿不会出现在分享页，也不会进入补全或 Agent 的上下文。

在「工作区设置 → 语音模型」填写接口地址、API Key 和模型名。自动识别语言时，支持通过 WebSocket 连接 vLLM 的 **`/v1/realtime`** 接口。指定中文、英语或日语时，使用 `/v1/audio/transcriptions` 滚动识别。[查看语音配置](GUIDE.md#文档语音转录)

## 从报表到可分享的交互原型

上线后，增长团队想看各渠道的转化率。把 PRD 和工作簿一起交给 Agent，让它跨工作表核对合计，按文档里的口径生成 HTML 看板。

这里有个容易漏掉的验收点。直接平均 12 个渠道的转化率会得到 20.0%。按团队数计算，1,800 个付费团队 ÷ 8,500 个试用团队，整体转化率应为 **21.2%**。

![HTML 试用转化看板，可按获客来源筛选并查看指标口径，右侧 Agent 引用了 PRD 和工作簿](public/readme/trial-prototype.webp)

四种文件都可以单独分享。在右上角点 **分享 → 开启链接分享**，同事无需登录就能阅读 PRD、查看流程图、操作原型，或在表格里切换工作表、临时筛选。筛选不会改变原表。关闭分享即可撤销访问。

想试试实际交互？先读 [Token 销量看板 PRD](https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prd.html)，再打开[配套原型](https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prototype.html)切换模型，核对图表联动。

## 本地启动

准备 Node.js 24、npm 和 Git。Agent 的文件工具还需要 Python 3.8 或更高版本。

```sh
git clone https://github.com/rechechelly/prd_agent.git
cd prd_agent
npm ci
npm ci --prefix server
npm run build
npm start
```

1. 打开 [本地工作台](http://127.0.0.1:4317/)，使用 `admin` 和 `.private/首次登录密码.txt` 中的随机密码登录。
2. 在「工作区设置 → 对话模型」添加兼容 OpenAI Chat Completions 的服务，选择支持流式工具调用的模型。补全需要支持强制工具调用，读图需要支持图片输入。
3. 新建文档，试着告诉 Agent「给内容社区设计一套评论举报流程，写一份 PRD，列出审核状态和异常场景，再生成可交互的 HTML 原型」。

叙页面向单人自托管。工作区默认保存在 `.private/`。调用 AI 时，相关内容会发送给你配置的模型服务。公网部署、备份、原型截图和 Linux 任务环境见[部署指南](部署说明.md)。

## 参与开发

- [开发指南](GUIDE.md) · [内置技能](skills/) · [工具定义](shared/agent-catalog.mjs)
- `npm test` 运行工具和逻辑测试。`npm run test:browser` 构建前端并在 Chrome 或 Chromium 中运行交互测试。
- [v3.4.0 验收记录](examples/v3.4.0-验收记录.md) 包括 36 万行年度汇总、跨工作簿对账和画布连线测试。

## 开源致谢

叙页基于 [Pi Durable](https://github.com/earendil-works/pi)、[Tiptap](https://github.com/ueberdosis/tiptap)、[Excalidraw](https://github.com/excalidraw/excalidraw) 和 [xlcalc](https://github.com/drakosha/xlcalc) 构建。感谢这些项目的维护者和贡献者。

[Apache License 2.0](LICENSE) · [第三方项目、素材与许可](THIRD_PARTY_NOTICES.md)
