# 叙页 · PRD Agent

**一个可以自己部署的产品工作台。** 把需求文档、业务表格、流程图和交互原型放在一起。选中一段话或几行数据，让 Agent 直接修改相关文件，再逐处决定哪些改动留下。

[试用交互原型](https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prototype.html) · [读配套 PRD](https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prd.html) · [本地启动](#本地启动) · [部署指南](部署说明.md) · [开发指南](GUIDE.md)

[![在叙页中打开 Token 销量看板，可按日期和模型筛选用量趋势](public/readme/prototype.webp)](https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prototype.html)

## 从一个指标变更开始

产品评审时，有人问“重试算几次销量？” 在叙页里，可以把需求、明细表和原型一起引用给 Agent。

> 同一个请求 ID 只统计一次，排除失败请求。帮我核对本周销量，更新 PRD 的指标口径，再给看板加一个只看已结算请求的筛选项。

改动会出现在原文件里。红色标出删除，绿色标出新增。你可以在每处修改旁点 **Keep / Undo**，也可以在对话里一次处理余下的修改。

![需求文档审阅示例，正文展示指标口径的前后差异，右侧可批量采纳或撤销](public/readme/document.webp)

| 在哪里工作 | 可以怎么用 |
| --- | --- |
| 需求文档 | 边开会边转录。点「完成」才写入正文，草稿不会传给写作助手。 |
| 电子表格 | 导入 Excel，让工具跨工作表汇总、填公式并核对合计。校验失败时整批回滚。 |
| HTML 原型 | 切换源码和渲染预览，分享可交互的页面，随时关闭访问。 |
| 原型画布 | 把业务规则画成流程图，在 Excalidraw 里继续拖动节点、调整连线。 |

小改动也可以直接在正文、单元格或 HTML 源码里连按两次 **Tab**，再按 **Tab** 采纳，按 **Esc** 取消。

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
2. 在「工作区设置 → 对话模型」添加兼容 OpenAI Chat Completions 的服务，选择支持流式工具调用的模型。语音转录可单独配置。
3. 导入一份表格，选中几行数据，点击「问 Agent」。可以先试试“按月份汇总金额，生成新工作表，并核对合计”。

叙页面向单人自托管。工作区默认保存在 `.private/`。调用 AI 时，相关内容会发送给你配置的模型服务。公网部署、备份、原型截图和 Linux 任务环境见[部署指南](部署说明.md)。

## 参与开发

- [开发指南](GUIDE.md) · [内置技能](skills/) · [工具定义](shared/agent-catalog.mjs)
- `npm test` 运行工具和逻辑测试。`npm run test:browser` 构建前端并在 Chrome 或 Chromium 中运行交互测试。
- [v3.4.0 验收记录](examples/v3.4.0-验收记录.md) 包括 36 万行年度汇总、跨工作簿对账和画布连线测试。

## 开源致谢

叙页基于 [Pi Durable](https://github.com/earendil-works/pi)、[Tiptap](https://github.com/ueberdosis/tiptap)、[Excalidraw](https://github.com/excalidraw/excalidraw) 和 [xlcalc](https://github.com/drakosha/xlcalc) 构建。感谢这些项目的维护者和贡献者。

[Apache License 2.0](LICENSE) · [第三方项目、素材与许可](THIRD_PARTY_NOTICES.md)
