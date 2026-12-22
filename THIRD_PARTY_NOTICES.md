# 第三方项目与素材

PaperSail 的源码按 [Apache-2.0](LICENSE) 发布。下表列出直接使用的主要项目及其上游许可。前端和服务端的具体版本分别见 [package-lock.json](package-lock.json) 与 [server/package-lock.json](server/package-lock.json)。

## 编辑器与画布

| 项目 | 用途 | 上游许可 |
| --- | --- | --- |
| [Tiptap](https://github.com/ueberdosis/tiptap) · [ProseMirror](https://github.com/ProseMirror/prosemirror) | 文档编辑、选区、表格、列表和图片 | MIT |
| [Excalidraw](https://github.com/excalidraw/excalidraw) · [React / React DOM](https://github.com/facebook/react) | 可编辑画布与图元 | MIT |
| [Awesome Icons](https://github.com/excalidraw/excalidraw-libraries/blob/main/libraries/ferminrp/awesome-icons.excalidrawlib) · [ferminrp](https://github.com/ferminrp) | 来自 [Excalidraw Libraries](https://libraries.excalidraw.com/) 的内置图标库 | [MIT 原文](src/workspace/assets/awesome-icons.LICENSE) |
| [Marked](https://github.com/markedjs/marked) · [parse5](https://github.com/inikulin/parse5) | Markdown 和 HTML 解析 | MIT |
| [es-module-lexer](https://github.com/guybedford/es-module-lexer) | 识别并重写捕获页面的 JavaScript 模块引用 | MIT |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 清理外部 HTML | MPL-2.0 或 Apache-2.0 |
| [jsdiff](https://github.com/kpdecker/jsdiff) | 文本差异与补丁 | BSD-3-Clause |

## 表格、附件与运行环境

| 项目 | 用途 | 上游许可 |
| --- | --- | --- |
| [xlcalc](https://github.com/drakosha/xlcalc) | 公式求值。安装时应用[筛选行可见性补丁](patches/xlcalc-0.92.0-filtered-rows.patch)，让 SUBTOTAL 跟随筛选结果 | MIT |
| [ExcelJS](https://github.com/exceljs/exceljs) · [BigNumber.js](https://github.com/MikeMcl/bignumber.js) | Excel 文件处理与十进制计算 | MIT |
| [SheetJS CE](https://git.sheetjs.com/SheetJS/sheetjs) · [SSF](https://github.com/SheetJS/ssf) | 电子表格解析与数值格式 | Apache-2.0 |
| [JSZip](https://github.com/Stuk/jszip) | 压缩文件读写 | MIT 或 GPL-3.0-or-later |
| [saxes](https://github.com/lddubeau/saxes) · [YAML](https://github.com/eemeli/yaml) | XML 与技能元数据解析 | ISC |
| [Pi](https://github.com/earendil-works/pi) | Chord、Pi AI、Pi Durable 和 Pi Schema 提供模型接入、任务执行、会话与工具参数校验 | MIT |
| [PDF.js](https://github.com/mozilla/pdf.js) · [Playwright](https://github.com/microsoft/playwright) | PDF 解析、原型截图与浏览器测试 | Apache-2.0 |
| [word-extractor](https://github.com/morungos/node-word-extractor) · [ws](https://github.com/websockets/ws) · [esbuild](https://github.com/evanw/esbuild) | Word 解析、实时音频传输和前端构建 | MIT |

[构建脚本](build.mjs) 从打包涉及的依赖目录收集许可文件，随离线页面、在线工作台和分享页脚本分发。图标素材的署名与许可随使用该素材的构建产物分发。
