import test from "node:test";
import assert from "node:assert/strict";
import { cleanCodeChanges, codeCompletionPrompt } from "../server/models/code-completion.mjs";
import { documentCompletionTools, documentToolChanges } from "../server/models/document-completion-tools.mjs";
import { htmlRawMode } from "../shared/html-completion-context.mjs";
import { targetEdits } from "../shared/completion-targets.mjs";

const insertion = new_text => ({target:"L1",old_text:"",new_text});

test("HTML source previews use edit_online_html and document code blocks retain their own tool", () => {
  for (const [codeLanguage, blockPath, name] of [
    ["html", "source", "edit_online_html"],
    ["HTML", undefined, "edit_online_html"],
    ["html", "codeBlock", "edit_online_file"],
    ["html", "blockquote / codeBlock", "edit_online_file"],
    ["javascript", "codeBlock", "edit_online_file"],
  ]) {
    const input = {doc:"page", codeLanguage, blockPath, targets:[{key:"L1",text:""}]};
    const tools = documentCompletionTools(input);
    assert.deepEqual(tools.map(tool => tool.function.name), [name]);
    assert.deepEqual(Object.keys(tools[0].function.parameters.properties), ["id","list"]);
    for (const trigger of ["auto","manual"])
      assert.ok(codeCompletionPrompt({...input,trigger}).includes("Call " + name + " exactly once"));
    const list = [insertion("done")];
    const preview = (tool, args) => documentToolChanges([{type:"function",
      function:{name:tool, arguments:JSON.stringify({id:input.doc,...args})}}],input);
    assert.deepEqual(preview(name,{list}), {changes:list});
    const wrong = name === "edit_online_html" ? "edit_online_file" : "edit_online_html";
    assert.throws(() => preview(wrong,{list}), /无效的补全工具/);
    assert.throws(() => preview(name,{import_file:"page.html"}), /补全参数/);
    assert.throws(() => preview(name,{list:[insertion("done"), {...insertion(""),target:"L2"}]}), /目标超出/);
  }
});

function fill(before, text, after, codeLanguage = "html") {
  const changes = cleanCodeChanges([insertion(text)], {before,after,codeLanguage});
  const edits = targetEdits([{key:"L1",text:after}], changes, before);
  return before + (edits[0]?.content || "") + after;
}

test("source instructions distinguish manual multi-line work from typing", () => {
  const auto = codeCompletionPrompt({trigger:"auto", codeLanguage:"html"});
  const manual = codeCompletionPrompt({trigger:"manual", codeLanguage:"html", previous:[]});
  assert.match(auto, /smallest useful fragment/);
  assert.match(manual, /later lines/);
  assert.match(manual, /previousSuggestion/);
  for (const prompt of [auto,manual]) {
    assert.match(prompt, /before \+ new_text \+ after/);
    assert.match(prompt, /old_text:""/);
    assert.match(prompt, /HTML structure/);
  }
  const prompt = before => codeCompletionPrompt({codeLanguage:"html",before});
  assert.match(prompt('<input autocomplete="ema'), /attribute value/);
  assert.match(prompt("<style>.button{"), /CSS declaration/);
  assert.match(prompt("<style></style><script>const user = "), /JavaScript expression/);
  assert.match(prompt("<script></script></he"), /current tag/);
  assert.doesNotMatch(codeCompletionPrompt({codeLanguage:"python"}), /HTML structure/);
});

test("HTML fills a gap between an unfinished tag and existing closing syntax", () => {
  assert.equal(fill("  <title", "  <title>操作台</title>", "</title>"), "  <title>操作台</title>");
  assert.equal(fill("<but", "<button>", ">保存</button>"), "<button>保存</button>");
  assert.equal(fill('<button type="su', '<button type="submit">', '">保存</button>'), '<button type="submit">保存</button>');
  assert.equal(fill('<button type="', '"submit"', '">保存</button>'), '<button type="submit">保存</button>');
  assert.equal(fill("<input id='email", "Address'", "' required>"), "<input id='emailAddress' required>");
  assert.equal(fill("<h2>名称</h2><h2>", "价格</h2>", "</h2>"), "<h2>名称</h2><h2>价格</h2>");
  assert.equal(fill("<h2>", "</h2>", "</h2>"), "<h2></h2>");
  assert.equal(fill("  </hea", "</head>", ""), "  </head>");
});

test("preserve nesting, repeated siblings, JavaScript, CSS and non-HTML code", () => {
  assert.equal(fill("<div><div>", "</div>", "</div>"), "<div><div></div></div>");
  assert.equal(fill("<div>", "<div>新</div>", "</div>"), "<div><div>新</div></div>");
  assert.equal(fill("<li>A</li>", "<li>A</li>", "</ul>"), "<li>A</li><li>A</li></ul>");
  assert.equal(fill("<style>.cost {color: var(--acc", "ent", ");}</style>"), "<style>.cost {color: var(--accent);}</style>");
  assert.equal(fill("<script>if (a) { if (b) {", "go();}", "}</script>"), "<script>if (a) { if (b) {go();}}</script>");
  assert.equal(fill('<script>const s = "a<b', "<b+1", '";</script>'), '<script>const s = "a<b<b+1";</script>');
  assert.equal(fill("a<b", "<b+1", "", "python"), "a<b<b+1");
});

test("repair only the insertion at the caret and preserve validation of other edits", () => {
  const before = "<p>", after = "</p>";
  const second = {target:"L2",old_text:"red",new_text:"blue"};
  const changes = cleanCodeChanges([insertion("完成</p>"),second], {before,after,codeLanguage:"html"});
  assert.deepEqual(changes, [insertion("完成"),second]);
  const targets = [{key:"L1",text:after},{key:"L2",text:"red red",append:true}];
  assert.throws(() => targetEdits(targets,changes,before), /匹配 2 处/);
  const replace = {target:"L1",old_text:"</p>",new_text:"完成</p>"};
  assert.deepEqual(cleanCodeChanges([replace],{before,after,codeLanguage:"html"}), [replace]);
});

test("a full-line edit must not repeat the next style or script closing tag", () => {
  const rule = {target:"L1",old_text:"; }",new_text:"umn; }\n</style>"};
  const css = {codeLanguage:"html",before:"<style> .a { flex-direction: col",after:"; }\n</style>"};
  assert.deepEqual(cleanCodeChanges([rule],css),[{...rule,new_text:"umn; }"}]);
  assert.equal(fill("<script>go(", ");\n</script>", "\n</script>"), "<script>go();\n</script>");
  assert.equal(fill("<script>go(", ");\n</script>", ""), "<script>go();\n</script>");
  assert.equal(fill("<script>f(g(", "1)", ")</script>"), "<script>f(g(1))</script>");
});

test("truncated HTML never drops required nested closings, attribute text or JS operators", () => {
  const clipped = {codeLanguage:"html",before:"<div>",after:"</div>",cursor:{blockOffset:4000}};
  const nested = [insertion("内容</div>")];
  assert.deepEqual(cleanCodeChanges(nested,clipped),nested);
  assert.equal(fill('<span title="x','>','>">'),'<span title="x>>">');
  const js = {...clipped,before:"if (a<b",after:">1))",cursor:{blockOffset:4000,rawMode:"script"}};
  assert.match(codeCompletionPrompt(js),/JavaScript expression/);
  assert.deepEqual(cleanCodeChanges([insertion(" && (x>")],js),[insertion(" && (x>")]);
  assert.doesNotMatch(codeCompletionPrompt({...js,cursor:{rawMode:"invalid"}}),/invalid/);
});

test("HTML language detection respects the caret, comments and embedded tag strings", () => {
  const src = '<!-- <script> --><STYLE data-v="1">.a{}</STYLE><script>const s="<style>";</script><main>';
  assert.equal(htmlRawMode(src,src.indexOf("<STYLE")), "html");
  assert.equal(htmlRawMode(src,src.indexOf(".a")), "style");
  assert.equal(htmlRawMode(src,src.indexOf("</script>")), "script");
  assert.equal(htmlRawMode(src), "html");
});
