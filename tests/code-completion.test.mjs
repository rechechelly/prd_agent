import test from "node:test";
import assert from "node:assert/strict";
import { cleanCodeChanges, htmlMode } from "../shared/code-completion.mjs";
import { textFimRequest, textFimResult } from "../shared/fim-text.mjs";
import { htmlRawMode } from "../shared/html-completion-context.mjs";
import { targetEdits } from "../shared/completion-targets.mjs";

const insertion = new_text => ({target:"L1",old_text:"",new_text});

test("HTML source and document code blocks both accept only text at the caret", () => {
  for (const codeLanguage of ["html","javascript","python",""]) {
    const input = {doc:"private-file", codeLanguage, before:"if (",after:")",cursor:{target:"L1"}};
    const request = textFimRequest("Test", input);
    assert.ok(request.prompt.endsWith("if ("));
    assert.equal(request.suffix,")");
    assert.doesNotMatch(JSON.stringify(request),/private-file|edit_online_|"messages"|"tools"/);
    assert.deepEqual(textFimResult({text:"done"},input), {changes:[insertion("done")]});
    assert.deepEqual(textFimResult({text:"unfinished",truncated:true},input), {changes:[]});
  }
});

function fill(before, text, after, codeLanguage = "html") {
  const changes = cleanCodeChanges([insertion(text)], {before,after,codeLanguage});
  const edits = targetEdits([{key:"L1",text:after}], changes, before);
  return before + (edits[0]?.content || "") + after;
}

test("source context distinguishes manual multi-line work and HTML sublanguages", () => {
  const input = {codeLanguage:"html",before:"<button",after:">"};
  const auto = textFimRequest("page",input);
  const manual = textFimRequest("page",{...input,trigger:"manual",previous:[insertion(' id="x"')]});
  assert.ok(auto.max_tokens < manual.max_tokens);
  assert.ok(manual.temperature > auto.temperature);
  assert.match(manual.prompt,/avoid/);
  assert.equal(htmlMode('<input autocomplete="ema'),"attribute");
  assert.equal(htmlMode("<style>.button{"), "style");
  assert.equal(htmlMode("<style></style><script>const user = "), "script");
  assert.equal(htmlMode("<script></script></he"), "tag");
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
  assert.match(textFimRequest("test",js).prompt, /<script>/);
  assert.deepEqual(cleanCodeChanges([insertion(" && (x>")],js),[insertion(" && (x>")]);
  assert.doesNotMatch(textFimRequest("test",{...js,cursor:{rawMode:"invalid"}}).prompt,/invalid/);
});

test("HTML language detection respects the caret, comments and embedded tag strings", () => {
  const src = '<!-- <script> --><STYLE data-v="1">.a{}</STYLE><script>const s="<style>";</script><main>';
  assert.equal(htmlRawMode(src,src.indexOf("<STYLE")), "html");
  assert.equal(htmlRawMode(src,src.indexOf(".a")), "style");
  assert.equal(htmlRawMode(src,src.indexOf("</script>")), "script");
  assert.equal(htmlRawMode(src), "html");
});

test("FIM removes a single repeated first-line indent without changing deeper or internal indentation",()=>{
  const run = (before,text)=>textFimResult({text},{before,after:"\n}",codeLanguage:"js",cursor:{target:"L1"}}).changes[0].new_text;
  assert.equal(run("function add(a,b){\n  ","  return a + b;"),"return a + b;");
  assert.equal(run("function f(){\n  ","  if (x) {\n    x++;\n  }"),"if (x) {\n    x++;\n  }");
  assert.equal(run("function f(){\n  ","    x++;"),"    x++;");
  assert.equal(run("function f(){\n  return"," x;")," x;");
});
