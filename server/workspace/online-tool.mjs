import { compile } from "@earendil-works/pi-schema";
import { defineTextTool } from "../agent/text-tool.mjs";

const defaultHint = "Pass an online file id. Find it with list_online_files({parent_id:null}).";

// Validate the original arguments before Pi can coerce a false parent to null.
// Every workspace call is a single request, including the selection editor.
export function defineOnlineTool({workspace, parameters, validation=parameters, addressHint=defaultHint,
  refineErrors, normalize, execute, ...definition}) {
  const validator = compile(validation);
  function prepare(args) {
    const item = normalize ? normalize(args) : args;
    if (validator.check(item)) return item;
    const raw = validator.errors(item);
    const errors = refineErrors?.(item, raw) ?? raw;
    const error = errors.find(e => e.keyword === "additionalProperties") ??
      errors.find(e => e.keyword === "required") ?? errors[0];
    const field = error.path.replaceAll("/", ".").replace(/^\./,"");
    const reason = error.keyword === "additionalProperties" ? "不支持字段 " :
      error.keyword === "required" ? "缺少必填字段 " : "字段值无效 ";
    throw Error(reason + field + "。" + addressHint);
  }
  return defineTextTool({
    ...definition, parameters, prepareArguments:prepare,
    async execute(args,...rest) {
      const input = prepare(args);
      const result = await execute(input,...rest);
      return workspace?.snapshots ? workspace.snapshots.receipt(input,result) : result;
    },
  });
}
