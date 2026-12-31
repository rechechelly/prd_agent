import { Script } from "node:vm";
import { parse } from "parse5";

const classicType = /^(?:application|text)\/(?:x-)?(?:java|ecma)script$/i;

// V8 includes the failing line and a caret in compilation errors. Return only
// the nearby source, never the stack or a potentially huge minified line.
function diagnostic(error, code, firstLine) {
  const [location, source, caret] = error.stack.split("\n", 3);
  const line = Number(/:(\d+)$/.exec(location)?.[1]) || firstLine;
  const column = caret?.indexOf("^") ?? -1;
  const snippet = column < 0 ? (source || code).slice(-180) : source.slice(Math.max(0, column - 80), column + 100);
  return { line, message: error.message.slice(0, 160), snippet };
}

// Advisory only. Bound parsing and compilation work on the synchronous write
// path, and keep the first actionable error. Never execute any page code.
export function htmlSyntaxReceipt(html, summarize = false) {
  let checked = 0, omitted;
  const markup = {};
  const receipt = (javascript, reason) => ({
    validation: { javascript, scripts_checked: checked, ...(reason && { reason }) },
    ...(summarize && Object.keys(markup).length && { markup }),
  });
  const incomplete = reason => receipt(checked ? "partial" : "skipped", reason);
  if (html.length > 1_000_000) return incomplete("size_limit");
  if (!summarize && !/<script\b/i.test(html)) return incomplete("no_inline_script");
  try {
    const stack = [parse(html, { sourceCodeLocationInfo: true })];
    while (stack.length) {
      const node = stack.pop();
      if (summarize) {
        if (node.tagName === "title" && !markup.title)
          markup.title = node.childNodes[0]?.value?.trim().slice(0, 96);
        if (["table", "button", "input", "select", "form", "dialog"].includes(node.tagName))
          markup[node.tagName] = (markup[node.tagName] || 0) + 1;
      }
      if (node.tagName === "script") {
        const type = node.attrs.find(a => a.name === "type")?.value.trim().toLowerCase();
        if (type && type !== "module" && !classicType.test(type)) continue; // Data block.
        if (type === "module" || node.attrs.some(a => a.name === "src")) {
          omitted = "external_or_module";
          continue;
        }
        const { startTag, endTag } = node.sourceCodeLocation;
        if (!endTag) {
          omitted = "unclosed_script";
          continue;
        }
        const code = html.slice(startTag.endOffset, endTag.startOffset);
        if (!code.trim()) continue;
        if (checked >= 64) return incomplete("script_limit");
        try {
          new Script(code, { lineOffset: startTag.endLine - 1 });
          checked++;
        } catch (error) {
          if (!(error instanceof SyntaxError)) return incomplete("check_unavailable");
          checked++;
          return { ...receipt("failed"), syntax_warning: diagnostic(error, code, startTag.endLine) };
        }
      } else if (node.childNodes) {
        for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
      }
    }
  } catch {
    // A failed diagnostic must not turn a successful edit into a retry.
    return incomplete("check_unavailable");
  }
  return omitted || !checked ? incomplete(omitted || "no_inline_script") : receipt("passed");
}
