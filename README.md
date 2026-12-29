<p align="center">
  <img src="public/readme/papersail.svg" width="100%" alt="PaperSail · An AI workspace for product managers">
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="public/readme/workspace.png">Workspace screenshot</a> · <a href="#quick-start">Quick start</a> · <a href="https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prd.html">Sample dashboard PRD</a> · <a href="https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prototype.html">Try its prototype</a>
</p>

# PaperSail

**Write a spec your team can try.** PaperSail is a self-hosted AI workspace for product managers. Keep **documents, spreadsheets, prototype canvases and HTML files** in one project and connect your own models.

“What happens if I click that?” I used to answer that question in product reviews by scrolling through the spec. I built PaperSail so my teammates could try the interaction themselves.

## From a blank document to a working prototype

Start a new document and give Agent a request like this.

> Use prd-writing to build a campaign budget tool. Cap the total at ¥50,000. Let me adjust each channel, preview the remaining balance and block overspending. Deliver an illustrated PRD and an interactive HTML prototype.

![Agent writes a PRD, captures two views of the HTML prototype and opens it to test an over-budget entry and a valid change](public/readme/agent.gif)

The bundled [prd-writing skill](skills/prd-writing/SKILL.md) guides Agent through writing the product requirements document (PRD), building the HTML prototype and embedding screenshots from the running page. Review edits in place with **Keep** or **Undo**, or use **Keep all** in chat.

Try the edge case from the demo. Search has a ¥12,000 budget and only ¥5,000 remains in the pool. Enter ¥18,000 and the prototype blocks the change. Enter ¥15,000 and the balance drops to ¥2,000.

## Fill four columns without a starter formula

I know which metrics I want in a campaign report. I still have to look up the formulas. For this demo, I entered the raw figures for 12 channels and left four columns empty except for their headers.

Select the first empty cell and press **Tab twice**. Review the proposed formulas, then press **Tab** to accept or **Esc** to dismiss. This also works with automatic suggestions off.

![Double Tab previews 48 cells for conversion, acquisition cost, return on ad spend and a budget recommendation. Editing one revenue figure changes Hold to Scale.](public/readme/tab-sheet.gif)

## Recalculate a report inside a document

The same shortcut works in a document table. This subscription report starts with six plans, their prices, order counts and full refunds. Double Tab proposes 23 formulas for gross revenue, refunds, net revenue and totals. Correct one refund count and the whole report recalculates.

![A document table fills in the missing amounts and totals. Changing Pro monthly refunds from 15 to 10 updates total net revenue to 174,140.](public/readme/tab-document-table.gif)

Double Tab also works in document prose and HTML source. Put the cursor where you want to continue and review the suggestion before it lands.

## Keep writing while the meeting runs

Choose **+ → Transcribe** on the line where the decision belongs. Keep editing elsewhere while the transcript grows. Pause to correct the draft, then select **Complete** to insert it. Until then, the draft stays out of shared links, Agent conversations and autocomplete.

![A live transcript appears under Decisions in the meeting notes and becomes document text when the user selects Complete](public/readme/transcription.gif)

*Recorded in PaperSail with sample data and scripted model and speech responses. The app ran the tools, captured the prototype and calculated the formulas.*

## Review and share

- **Bring context into chat.** Reference a document, an image or a cell range. Ask Agent to compare sheets or map a decision on an editable Excalidraw canvas.
- **Pick up where you left off.** [Pi Durable](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md) stores each conversation’s messages, tool calls and task state in SQLite. Inspect a run, pause and resume it, or branch from an earlier message.
- **Send a link.** Share any of the four file types. Visitors can try the HTML prototype or filter a spreadsheet without changing your original. Revoke access whenever you like.

## Quick start

Use Node.js 24, npm and Git. Agent file tools also require Python 3.8 or later. To capture prototype screenshots, install Chrome or Chromium on the server. Set `XUYE_CHROME` to its executable path if needed.

```sh
git clone https://github.com/rechechelly/prd_agent.git
cd prd_agent
npm ci
npm ci --prefix server
npm run build
npm start
```

1. Open [localhost:4317](http://127.0.0.1:4317/). Sign in as `admin` with the generated password in `.private/首次登录密码.txt`. Switch between English and 简体中文 on the sign-in page or in the sidebar.
2. Under **Workspace settings → Chat models**, add an OpenAI Chat Completions compatible provider with streaming tool calls. Use a vision model for images. By default Agent replies in the language of your request.
3. Under **Workspace settings → FIM completion**, enter a Base URL, API key and one model ID per line. Switch models beside Autocomplete for text, code and tables. [DeepSeek FIM](https://api-docs.deepseek.com/api/create-completion/) uses `https://api.deepseek.com/beta`. Other compatible providers must support `prompt` and `suffix` on `POST /completions`.
4. Optional **Speech models** settings take an endpoint, API key and model name. Use a vLLM-compatible `wss://…/v1/realtime` endpoint for streaming with automatic language detection. Explicit Chinese, English or Japanese uses rolling transcription via `/v1/audio/transcriptions`.

PaperSail is designed for a single self-hosted user. Workspace data lives in `.private/` by default. AI features send the relevant content or audio to the providers you configure. See the [deployment guide](部署说明.md) for public hosting and backups.

## Development

Run `npm test` for the tool and logic suites and `npm run test:browser` for browser interactions in Chrome or Chromium.

[Developer guide](GUIDE.md) · [Bundled skills](skills/) · [Agent tools](shared/agent-catalog.mjs) · [Tests](tests/) · [Release checks](examples/v1.0.0-checks.md)

Built with [Pi](https://github.com/earendil-works/pi), [Tiptap](https://github.com/ueberdosis/tiptap), [Excalidraw](https://github.com/excalidraw/excalidraw) and [xlcalc](https://github.com/drakosha/xlcalc). Thank you to their maintainers and contributors.

[Apache License 2.0](LICENSE) · [Third-party software, assets and licenses](THIRD_PARTY_NOTICES.md)
