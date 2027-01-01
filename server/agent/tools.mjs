import { defineTextTool } from "./text-tool.mjs";
import { subagentTool } from "./subagent.mjs";
import { selectionEditTool } from "./selection-tool.mjs";
import { selectionTableTool } from "./table-tool.mjs";
import { onlineFileTools, searchTools } from "../workspace/file-tools.mjs";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { discoverSkills } from "../skills.mjs";
import { taskFileTools, taskPathHint } from "../runtime/file-tools.mjs";
import { taskBash } from "../runtime/task-environment.mjs";

export function deliveryNote(args) {
  return typeof args?.final_answer === "string" ? args.final_answer.trim() : "";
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

// A mixed round containing a write must keep the original call order.
const parallel = new Set(["bash", "subagent", "read", "find", "grep", "list_online_files"]);

export function createAgentTools(options) {
  return availableAgentTools(options).map(tool =>
    parallel.has(tool.name) ? tool : { ...tool, executionMode: "sequential" });
}

function availableAgentTools({
  workspace,
  finish,
  image,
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
    ...onlineFileTools(workspace, {scope, finish, image}),
    ...taskFileTools(env.cwd, inputs),
    ...searchTools(),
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
    compactTool,
  ].filter(Boolean);
  if (!scope) return [...availableTools, subagentTool];
  const scopedTools = availableTools.filter(tool =>
    ["read", "get_online_file", "list_online_files", "skill_load", "compact_context"].includes(tool.name) ||
    (scopedImport && scope.cells && ["bash", "write", "edit"].includes(tool.name))
  );
  const selection = scope.cells ? selectionTableTool(workspace, scope) : selectionEditTool(workspace, scope);
  scopedTools.push(selection);
  return scopedTools;
}
