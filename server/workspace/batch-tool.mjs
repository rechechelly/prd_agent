import { arr, compile } from "@earendil-works/pi-schema";
import { defineTextTool } from "../agent/text-tool.mjs";

const defaultHint = "Pass an online file id. Find it with list_online_files({parent_id:null}).";

// Pi coerces inputs before execution. Check addressing on the original call so e.g.
// a boolean parent cannot become null (the root), and stale selectors get a useful error.
export function defineOnlineTool({ workspace, parameters, validation = parameters, addressHint = defaultHint, strict = false, refineErrors, normalize, batch = false, batchContext, execute, ...definition }) {
  // The model can use a compact operation schema. Always validate the complete
  // item here, including calls restored from an earlier conversation.
  let itemValidator;
  function checkItem(item, location) {
    itemValidator ??= compile(validation);
    if (itemValidator.check(item)) return;
    const raw = itemValidator.errors(item);
    const errors = refineErrors?.(item, raw) ?? raw;
    const error = errors.find(e => e.keyword === "additionalProperties")
      ?? errors.find(e => e.keyword === "required" || /\/(?:id|title|parent_id|document_id|html_id)$/.test(e.path))
      ?? (strict ? errors[0] : undefined);
    if (error) {
      const field = location + error.path.replaceAll("/", ".").replace(/^\./, "");
      const reason = error.keyword === "additionalProperties" ? "不支持字段 " :
        error.keyword === "required" ? "缺少必填字段 " : "字段值无效 ";
      throw Error(reason + field + "。" + addressHint);
    }
  }
  function prepare(args) {
    if (batch && args && Object.hasOwn(args, "list")) {
      const { list, ...first } = args;
      const other = Object.keys(first);
      if (other.length && !batchContext)
        throw Error("批量调用的顶层只接受 list，请移除 " + other.join("、") + "。" + addressHint);
      if (!Array.isArray(list) || !list.length)
        throw Error("list 需要至少一组参数。" + addressHint);
      let items = list;
      if (other.length) {
        if (other.every(key => batchContext.fields.includes(key)))
          items = list.map(item => batchContext.merge(first, item));
        else {
          checkItem(first, "");
          items = [first, ...list];
        }
      }
      if (normalize) items = items.map(normalize);
      items.forEach((item, i) => checkItem(item, `list[${i}].`));
      return { list: items };
    }
    if (normalize) args = normalize(args);
    checkItem(args, "");
    return args;
  }
  const { required, ...single } = parameters;
  // Repeating the full schema in list.items doubles every batch tool's cost.
  // prepare() already checks each item after merging shared fields.
  const batchItem = {type:"object", properties:{}, additionalProperties:true};
  return defineTextTool({
    ...definition,
    parameters: batch ? {
      ...single,
      description: `Single request requires ${required.join(", ")}. For batches ${batchContext ? "share " + batchContext.fields.join(", ") + " at the top level and put queries in list" : "pass only list with the same arguments per item"}.`,
      properties: { ...single.properties, list: arr(batchItem, { minItems: 1 }) },
    } : parameters,
    prepareArguments: prepare,
    async execute(args, ...rest) {
      const input = prepare(args);
      const result = await execute(input, ...rest);
      // Expose only committed results. In particular a failed list must never
      // leave its first items in the shell view of the workspace.
      if (!workspace?.snapshots) return result;
      const receipt = !batch || !input.list ? await workspace.snapshots.receipt(input, result) : result;
      if (batch && input.list) {
        for (const [index, item] of input.list.entries())
          receipt[index] = await workspace.snapshots.receipt(item, result[index]);
      }
      // Read-only receipts add paths and versions after the batch size check.
      // Avoid returning truncated JSON. Never turn a committed write into a failure.
      const limit = definition.outputLimits?.maxBytes;
      if (definition.replay === "safe" && Number.isFinite(limit) &&
          Buffer.byteLength(JSON.stringify(receipt)) > limit)
        throw Error("返回数据过长，请减少批次项数或读取范围");
      return receipt;
    },
  });
}

export function onlineBatchTool(workspace, { parameters, execute, readOnly = false, maxResultBytes = 50 * 1024, ...definition }) {
  return defineOnlineTool({
    ...definition, workspace, parameters, batch: true,
    outputLimits: { maxBytes: maxResultBytes },
    ...(readOnly && { replay: "safe" }),
    async execute({ list, ...single }, _api, context) {
      if (list === undefined) return execute(workspace, single, context);
      async function run(target) {
        const results = [];
        const state = definition.batchContext?.createState?.();
        let bytes = 2; // JSON array brackets
        for (const [index, item] of list.entries()) {
          context?.abortSignal?.throwIfAborted();
          try {
            const result = await execute(target, item, context, state);
            if (Number.isFinite(maxResultBytes)) {
              bytes += Buffer.byteLength(JSON.stringify(result)) + (index ? 1 : 0);
              if (bytes > maxResultBytes) throw Error("返回数据过长，请减少批次项数或读取范围");
            }
            results.push(result);
          } catch (error) {
            throw Error(`第 ${index + 1} 项失败：${error.message}`);
          }
        }
        context?.abortSignal?.throwIfAborted();
        return results;
      }
      return readOnly ? run(workspace) : workspace.transaction(run);
    },
  });
}
