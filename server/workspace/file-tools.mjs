import { bool, int, nullable, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { onlineFileTypes } from "../../shared/workspace-files.mjs";
import { toolDescriptions } from "../../shared/agent-catalog.mjs";
import { searchTaskFiles } from "../runtime/file-tools.mjs";
import { defineOnlineTool } from "./online-tool.mjs";
import { defineTextTool } from "../agent/text-tool.mjs";

const id = str({ pattern:"\\S" });
const parent = nullable(id);
const path = str({minLength:1, maxLength:1024});
const description = name => ({ name, description:toolDescriptions[name] });

export function onlineFileTools(workspace, {scope, finish, image}) {
  const list = defineOnlineTool({
    ...description("list_online_files"), replay:"safe",
    parameters:obj({parent_id:opt(parent), offset:opt(int({minimum:0})), limit:opt(int({minimum:1}))}),
    execute:args => workspace.list({parent_id:null, ...args}),
  });
  const get = defineOnlineTool({
    ...description("get_online_file"),
    parameters:obj({id, image_url:opt(id)}),
    resultOutput:value => value.type === "text" ? [value] : [{type:"text",text:JSON.stringify(value)}],
    async execute({id, image_url}, api) {
      if (image_url) {
        if (scope?.fileId === id && !scope.imageUrls?.includes(image_url))
          throw Error("This image is outside the selection.");
        if (!workspace.readTarget({id}).imageUrls?.has(image_url)) throw Error("Unknown image in this file.");
        await workspace.flushImages?.();
        return image(image_url);
      }
      if (scope) return {id, ...await workspace.snapshots.expose({id}), read_only:true};
      return workspace.files.get(id, api.env.cwd);
    },
  });
  if (scope) return [list, get];
  const commit = defineOnlineTool({
    ...description("commit_online_file"),
    parameters:obj({
      id:opt(id), path:opt(path), type:opt(oneOf(Object.keys(onlineFileTypes))),
      title:opt(id), parent_id:opt(parent), delete:opt(bool()), final_answer:opt(str({maxLength:2400})),
    }),
    addressHint:"Submit one file. Existing: {id}. New: {path,type,title,parent_id}.",
    resultControl:finish,
    async execute(args, api, context) {
      let result;
      try {
        result = await workspace.files.commit(args, api.env.cwd, context.abortSignal);
        if (result.status === "unchanged" && !workspace.files.submitted().includes(result.id))
          throw Error("The file is unchanged. No review was submitted. Check that your edit ran. " +
            (result.path ? "Edit " + result.path + " from the initial working directory without cd. " : "") +
            "If no change is needed, say so.");
      } catch (error) {
        if (error.conflict) throw Error(JSON.stringify({...error.conflict, action:error.message}));
        const file = args.id ?? args.path ?? args.title;
        throw Error("Not submitted (" + file + "). " + error.message.slice(0,1500) +
          " Your local changes are preserved. Fix this file and retry commit_online_file.");
      }
      if (args.final_answer?.trim() && result.status === "submitted_for_review") {
        // Do not turn an already successful commit into an error, or allow
        // final_answer to skip another requested edit.
        const remaining = await workspace.files.pending(result.id);
        if (remaining.length) result.unsubmitted_ids = remaining;
      }
      return result;
    },
  });
  const screenshots = defineOnlineTool({
    ...description("embed_view_screenshots"),
    parameters:obj({document_path:path, html_path:path}),
    addressHint:"Use the local document_path and html_path.",
    execute:(args, api, context) => workspace.files.embed(args, api.env.cwd, context.abortSignal),
  });
  return [list, get, commit, screenshots];
}

export function searchTools() {
  return ["grep", "find"].map(name => defineTextTool({
    ...description(name), replay:"safe",
    parameters:obj({
      pattern:str({minLength:1,maxLength:2048}), path:opt(path),
      ...(name === "grep" && {literal:opt(bool()), ignoreCase:opt(bool())}),
      limit:opt(int({minimum:1,maximum:80})),
    }),
    execute:(args, api, context) => searchTaskFiles(api.env.cwd, name, args, context.abortSignal),
  }));
}
