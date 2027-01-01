import { AsyncLocalStorage } from "node:async_hooks";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { taskFileTools } from "../runtime/file-tools.mjs";

const imports = new AsyncLocalStorage();

export function isWorkspaceTool(name) {
  return name.includes("_online_") || name === "embed_view_screenshots" || name === "skill_load" || name === "edit_selection";
}

// A single-file commit checks the latest revision and stages the new version
// under one queue, through its durable receipt. The queue never holds a child
// conversation, shell command or model request.
export function sharedDrafts(shared = false) {
  const local = new Map();
  let tail = Promise.resolve();
  return {
    get delegated() { return shared; },
    readImportFile: (...args) => imports.getStore()(...args),
    bind(tools, { environment, harness, work }) {
      return tools.map(tool => {
        if (tool.name === "subagent") return {
          ...tool,
          execute(...args) {
            shared = true;
            return tool.execute(...args);
          },
        };
        if (["read", "write", "edit"].includes(tool.name)) return {
          ...tool,
          async execute(args, api, context) {
            if (api.env === environment.env) return tool.execute(args, api, context);
            const { cwd } = api.env;
            if (!local.has(cwd))
              local.set(cwd, taskFileTools(cwd, environment.inputs));
            return local.get(cwd).find(t => t.name === tool.name).execute(args, api, context);
          },
        };
        if (!isWorkspaceTool(tool.name)) return tool;
        return {
          ...tool,
          async execute(args, api, context) {
            const child = api.env !== environment.env;
            if (child) shared = true;
            const previous = tail;
            const finished = Promise.withResolvers();
            tail = previous.then(async () => {
              await finished.promise;
              const task = await harness().waitForTask(api.taskId, ctx);
              work.committedForTask(api.taskId, task.state.outcome.status === "completed");
            }).catch(error => console.warn("Workspace tool receipt:", error.message));
            try {
              await previous;
              context.abortSignal?.throwIfAborted();
              const runtime = child ? await environment.childEnvironment(api.conversationId) : environment;
              const result = await imports.run(runtime.readImportFile, () => tool.execute(args, api, context));
              // A delivery message ends the parent's request only. A delegate
              // must still return its own summary via its submission receipt.
              if (child && result.control?.terminate) delete result.control;
              return result;
            } finally {
              finished.resolve();
            }
          },
        };
      });
    },
  };
}
