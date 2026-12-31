import { storedDocumentType } from "../../shared/workspace-files.mjs";
import { defineTextTool } from "./text-tool.mjs";
import { onlineBatchTool } from "../workspace/batch-tool.mjs";
import { subagentTool } from "./subagent.mjs";
import { selectionEditTool } from "./selection-tool.mjs";
import { onlineTableTool } from "./table-tool.mjs";
import { onlineFileTools } from "../workspace/file-tools.mjs";
import { contentVersion } from "../workspace/online-files.mjs";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { drawCanvasTool } from "../workspace/canvas-tools.mjs";
import { renderDelivery } from "../render.mjs";
import { discoverSkills } from "../skills.mjs";
import { taskFileTools, taskPathHint } from "../runtime/file-tools.mjs";
import { taskBash } from "../runtime/task-environment.mjs";

export function deliveryNote(args) {
  const item = !args?.final_answer && Array.isArray(args?.list) ? args.list.at(-1) : args;
  return typeof item?.final_answer === "string" ? item.final_answer.trim() : "";
}

export function agentCatalog() {
  const { skills, warnings } = discoverSkills();
  return {
    tools: [
      ...CodingTools.tools.map(({ name, description, parameters }) => ({ name, description: description + taskPathHint(), parameters })),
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
  finishHtml,
  restoreImages,
  imageTool,
  scope,
  skillSet,
  mountSkills,
  inputs,
  network,
  compactTool,
  env,
  scopedImport = false,
}) {
  const availableTools = [
    ...onlineFileTools(workspace, scope, finishHtml),
    imageTool,
    ...taskFileTools(env.cwd, inputs),
    onlineBatchTool(workspace, {
      name: "embed_view_screenshots",
      strict: true,
      description: toolDescriptions.embed_view_screenshots,
      addressHint: "Pass the target document_id and prototype html_id.",
      parameters: obj({
        document_id: str(), html_id: str(),
        final_answer: opt(str({ minLength: 1, maxLength: 2400, description: "If this finishes the task, supply the delivery message on the last item only. The host sends it after all screenshots succeed. Otherwise omit it." })),
      }),
      resultControl: args => deliveryNote(args) ? { terminate: true } : undefined,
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
  ].filter(Boolean);
  if (!scope) return [...availableTools, onlineTableTool(workspace), subagentTool];
  const scopedTools = availableTools.filter(tool =>
    ["read", "read_online_image", "list_online_files", "skill_load", "compact_context"].includes(tool.name) ||
    /^(read|grep)_online_(doc|html|table|canvas)$/.test(tool.name) ||
    (scopedImport && scope.cells && ["bash", "write", "edit"].includes(tool.name))
  );
  if (scope.cells) scopedTools.push(onlineTableTool(workspace, scope));
  else scopedTools.push(selectionEditTool(workspace, scope));
  return scopedTools;
}
