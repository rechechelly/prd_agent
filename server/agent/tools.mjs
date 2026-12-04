import { defineTextTool } from "./text-tool.mjs";
import { onlineBatchTool } from "../workspace/batch-tool.mjs";
import { selectionEditTool } from "./selection-tool.mjs";
import { onlineCellTools, onlineTableTool } from "./table-tool.mjs";
import { onlineFileTools } from "../workspace/file-tools.mjs";
import { contentVersion } from "../workspace/online-files.mjs";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { drawCanvasTool } from "../workspace/canvas-tools.mjs";
import { renderDelivery } from "../render.mjs";
import { discoverSkills } from "../skills.mjs";
import { taskFileTools } from "../runtime/file-tools.mjs";
import { taskBash } from "../runtime/task-environment.mjs";

export function screenshotNote(args) {
  const item = Array.isArray(args?.list) ? args.list.at(-1) : args;
  return typeof item?.final_answer === "string" ? item.final_answer.trim() : "";
}

export function agentCatalog() {
  const { skills, warnings } = discoverSkills();
  return {
    tools: [
      ...CodingTools.tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
      ...Object.entries(toolDescriptions).map(([name, description]) => ({ name, description })),
    ],
    skills: [...skills.values()].map(({ name, description, file }) => ({
      name,
      description,
      file,
    })),
    warnings,
  };
}

export function createAgentTools({
  workspace,
  restoreImages,
  imageTool,
  scope,
  sheetReferences,
  skillSet,
  mountSkills,
  inputs,
  network,
  compactTool,
  env,
}) {
  const availableTools = [
    ...onlineFileTools(workspace, scope),
    imageTool,
    ...taskFileTools(env.cwd, inputs),
    onlineBatchTool(workspace, {
      name: "embed_view_screenshots",
      description: toolDescriptions.embed_view_screenshots,
      addressHint: "传入 document_id 和 html_id，分别指定目标文档和 HTML 原型的文件 ID。",
      parameters: obj({
        document_id: str(), html_id: str(),
        final_answer: opt(str({ minLength: 1, maxLength: 2400, description: "此调用完成用户最后一项要求时填写交付说明。全部截图成功后直接回复用户；还有其他步骤时省略。批量调用只需在最后一项填写。" })),
      }),
      resultControl: args => screenshotNote(args) ? { terminate: true } : undefined,
      async execute(draft, { document_id, html_id }) {
        const document = draft.target(document_id),
          page = draft.target(html_id);
        if (storedDocumentType(document.type) !== "文档" || storedDocumentType(page.type) !== "交互 HTML")
          throw Error("请指定文档和 HTML 文件的 ID");
        if (!document.html?.trim() || !page.html?.trim())
          throw Error("嵌入截图需要文档正文和 HTML 原型源码，请先写入内容");
        const result = await renderDelivery({
          prd: document.html,
          html: restoreImages(page.html),
        });
        const status = await draft.saveDocumentHtml(document.id, contentVersion(document.html), result.prd);
        return { document_id, html_id, captured_views: result.views, status };
      },
    }),
    defineTextTool({
      name: "skill_load",
      description: toolDescriptions.skill_load,
      parameters: obj({
        name: opt(str({ minLength: 1, maxLength: 64 })),
        names: opt(arr(str({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: 8 })),
      }),
      async execute({ name, names }) {
        if ((name === undefined) === (names === undefined)) throw Error("用 name 指定一个技能，或用 names 指定多个技能。");
        const instructions = skillSet.load(names ?? name);
        await mountSkills();
        return instructions;
      },
    }),
    taskBash(network.vars),
    drawCanvasTool(workspace),
    compactTool,
  ];
  const tableTools = [onlineTableTool(workspace, scope, sheetReferences), ...onlineCellTools(workspace, scope, sheetReferences)];
  if (!scope) return [...availableTools, ...tableTools];
  const scopedTools = availableTools.filter(tool =>
    ["read", "read_online_file", "read_online_image", "list_online_files", "skill_load", "compact_context"].includes(tool.name)
  );
  scopedTools.push(...(scope.cells ? tableTools : [selectionEditTool(workspace, scope)]));
  return scopedTools;
}
