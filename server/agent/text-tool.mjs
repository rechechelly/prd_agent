import { defineTool } from "@earendil-works/pi-durable";

export const toolReply = (text, isError = false) => ({
  output: [{ type: "text", text }],
  isError,
});

// Keep text and JSON results in Pi's text output format, including recoverable errors.
export function defineTextTool({ execute, resultControl, resultOutput, ...definition }) {
  return defineTool({
    ...definition,
    async execute(...args) {
      try {
        const value = await execute(...args);
        const result = resultOutput ? { output: resultOutput(value) } :
          toolReply(typeof value === "string" ? value : JSON.stringify(value));
        const control = resultControl?.(args[0], value);
        return control ? { ...result, control } : result;
      } catch (error) {
        return toolReply(error.message, true);
      }
    },
  });
}
