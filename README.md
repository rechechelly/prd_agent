<p align="center">
  <img src="public/readme/papersail.svg" width="100%" alt="PaperSail · An AI workspace for product managers">
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="#quick-start">Quick start</a> · <a href="https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prd.html">Read a sample PRD</a> · <a href="https://hongjuzi.site/prd/deliveries/token-sales-dashboard/v1/prototype.html">Try its prototype</a>
</p>

# PaperSail

**Write the requirements, click through the prototype, and check the numbers in one self-hosted workspace.** Bring your own models. Keep your product notes, diagrams, spreadsheets and HTML files together.

I built PaperSail as a product manager. A request like “remind teams before their trial expires” sounds simple until someone asks what happens if the team pays while the reminder is in the queue. I want to write down that edge case and show the team a working flow before spending an afternoon in Figma.

Then the feature ships, someone asks which channels converted, and I have to remember that spreadsheet formula again.

## Press Tab twice

Select the first empty conversion cell and press **Tab twice**. PaperSail suggests formulas for the column, including a check for zero trials. Inspect the changes, then press **Tab** to accept or **Esc** to dismiss.

![Double Tab previews 11 conversion formulas and fills F3 through F13 after acceptance](public/readme/tab-sheet.gif)

The suggestion follows your cursor. Double Tab works even with automatic suggestions turned off.

<details>
<summary><strong>In a document</strong> · Write the missing acceptance criterion</summary>

If the team upgrades before delivery, cancel the reminder. Add the rule beside the existing requirements, or complete individual cells inside a document table.

![Completing the trial reminder acceptance criteria in the PRD](public/readme/tab-prose.gif)

</details>

<details>
<summary><strong>In HTML source</strong> · Turn a comment into a working interaction</summary>

Describe the next action in a code comment. Preview the suggested change in Raw Text, then switch to the rendered page and try it.

![Completing the plan button in HTML and clicking it in the rendered prototype](public/readme/tab-code.gif)

</details>

*These demos use the running editor with sample data and scripted model replies.*

## From a meeting to a product review

1. **Capture the decision.** Choose **+ → Transcribe** in a document and keep writing while you speak. Pause to edit the transcript. Only **Complete** adds it to the document. Drafts stay out of sharing, Agent and completion context.
2. **Write a product requirements document (PRD).** Reference an earlier spec, screenshots or a range of cells in one Agent conversation. Review changes beside the content with **Keep** or **Undo**, or decide on the whole file in chat.
3. **Walk through the flow.** Ask Agent to draw editable branches on an Excalidraw canvas and build an interactive HTML prototype. Share any of the four file types by link. Visitors can try the prototype or filter a spreadsheet without changing the original. Revoke the link anytime.
4. **Check the outcome.** Join sheets, calculate revenue and compare conversion by channel. Keep the workbook beside your interview notes, decisions and weekly reports so the next iteration starts with the evidence.

Try this in a new document:

> Write a PRD for a SaaS trial reminder. Notify team admins three days before expiry. Recheck payment status at delivery. Include a test for a customer who pays after the message is queued. Build an HTML prototype showing what that customer sees when opening an old reminder.

## Quick start

Use Node.js 24, npm and Git. Agent file tools also require Python 3.8 or later.

```sh
git clone https://github.com/rechechelly/prd_agent.git
cd prd_agent
npm ci
npm ci --prefix server
npm run build
npm start
```

1. Open [localhost:4317](http://127.0.0.1:4317/). Sign in as `admin` with the generated password in `.private/首次登录密码.txt`. Switch between English and 简体中文 on the sign-in page or in the sidebar.
2. Under **Workspace settings → Chat models**, add an OpenAI Chat Completions compatible provider with streaming tool calls. Completion requires forced tool choice. Use a vision model for images. By default Agent replies in the language of your request.
3. Optional **Speech models** settings take an endpoint, API key and model name. Use a vLLM-compatible `wss://…/v1/realtime` endpoint for streaming with automatic language detection. Explicit Chinese, English or Japanese uses rolling transcription via `/v1/audio/transcriptions`.

PaperSail is designed for a single self-hosted user. Workspace data lives in `.private/` by default. AI features send the relevant content or audio to the providers you configure. See the [deployment guide](部署说明.md) for public hosting and backups.

## Development

Run `npm test` for the tool and logic suites and `npm run test:browser` for browser interactions in Chrome or Chromium.

[Developer guide](GUIDE.md) · [Bundled skills](skills/) · [Agent tools](shared/agent-catalog.mjs) · [Tests](tests/) · [Release checks](examples/v1.0.0-checks.md)

Built with [Pi](https://github.com/earendil-works/pi), [Tiptap](https://github.com/ueberdosis/tiptap), [Excalidraw](https://github.com/excalidraw/excalidraw) and [xlcalc](https://github.com/drakosha/xlcalc). Thank you to their maintainers and contributors.

[Apache License 2.0](LICENSE) · [Third-party software, assets and licenses](THIRD_PARTY_NOTICES.md)
