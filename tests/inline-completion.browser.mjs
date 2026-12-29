import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";
import { mockCompletionProvider, savedDocument } from "./completion-provider.mjs";

const documentFile = (title, html) => ({id:randomUUID(), type:"文档", title, html});
const sourceFile = html => ({id:randomUUID(), type:"交互 HTML",title:"示例.html",html});

async function editorFixture(t,...docs) {
  const page = await savedWorkspace(t,await launchBrowser(t));
  const errors = [], agent = [];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",req=>{
    if (req.url().endsWith("/api/agent") && req.method()==="POST") agent.push(req.url());
  });
  t.after(()=>{
    assert.deepEqual(errors,[]);
    assert.deepEqual(agent,[], "FIM must never start an Agent request");
  });
  const provider = await mockCompletionProvider(t,page,docs);
  const prose = page.getByRole("textbox",{name:"文档正文"});
  const code = page.locator("#htmlInput");
  const toggle = page.locator("#completionToggle");
  const preview = page.locator(".completionAddition").first();
  async function accept() {
    await preview.waitFor();
    await page.keyboard.press("Tab");
    await preview.waitFor({state:"detached"});
  }
  async function dismiss() {
    await page.keyboard.press("Escape");
    await preview.waitFor({state:"detached"});
  }
  const saved = (doc=docs[0]) => savedDocument(page,doc.id);
  return {page,prose,code,toggle,preview,accept,dismiss,saved,...provider};
}

async function caret(editor, text, offset) {
  // A highlighted source line can contain several DOM text nodes.
  await editor.evaluate((el, { text, offset }) => {
    el.focus();
    const start = el.textContent.indexOf(text);
    if (start < 0) throw Error("Missing caret anchor: " + text);
    const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let remaining = start + offset;
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      if (remaining < node.length || (remaining === node.length && offset > 0)) {
        getSelection().collapse(node, remaining);
        return;
      }
      remaining -= node.length;
    }
    throw Error("Caret offset exceeds editor text");
  }, { text, offset });
}


test("自动关闭时只响应双 Tab，正文 Markdown 先预览，可取消、换一版、采纳和撤销", async t => {
  const doc = documentFile("还款规则","<p>当前仅支持还款</p><h2>变更说明</h2>");
  const {page,prose,toggle,preview,complete,calls,accept,dismiss,saved} = await editorFixture(t,doc);
  assert.equal(await toggle.getAttribute("aria-pressed"),"false");
  await caret(prose,"当前仅支持还款",5);
  await page.keyboard.insertText("全");
  assert.match(await saved(),/当前仅支持全还款/);
  assert.equal(calls.length,0);
  const first = await complete("额");
  assert.equal(first.input.before,"当前仅支持全");
  assert.match(first.body.suffix,/^还款\n变更说明/);
  assert.equal(first.body.max_tokens,240);
  assert.equal(await preview.textContent(),"额");
  assert.doesNotMatch(await saved(),/全额/);
  const next = await complete("额");
  assert.equal(next.input.avoid,"额");
  assert.ok(next.body.temperature > first.body.temperature);
  assert.equal(await preview.count(),0);
  await complete("额提前");
  await preview.waitFor();
  await dismiss();
  assert.doesNotMatch(await saved(),/全额/);
  const afterCancel = await complete("额提前");
  assert.equal(afterCancel.input.avoid,undefined);
  await preview.waitFor();
  await complete("额");
  await accept();
  assert.match(await saved(),/当前仅支持全额还款/);
  await caret(prose,"全额还款",4);
  await complete("\n\n**变更点**：可分期。");
  await preview.locator("strong").waitFor();
  assert.doesNotMatch(await saved(),/变更点/);
  await accept();
  assert.match(await saved(),/<strong>变更点<\/strong>：可分期。/);
  await page.keyboard.press("ControlOrMeta+z");
  await page.waitForFunction(()=>!document.querySelector("#editor").textContent.includes("变更点"));
  assert.doesNotMatch(await saved(),/变更点/);
});

test("段中输入法只在上屏后请求，继续输入已建议的前缀不重复请求", async t => {
  const doc = documentFile("摘要","<p>用户选择还款。</p>");
  const {page,prose,preview,toggle,calls,complete,accept,saved} = await editorFixture(t,doc);
  await toggle.click();
  await caret(prose,"还款",0);
  const ime = await page.context().newCDPSession(page);
  try {
    const {body} = await complete("期自动",async()=>{
      await ime.send("Input.imeSetComposition",{text:"an",selectionStart:2,selectionEnd:2});
      await page.waitForTimeout(500);
      assert.equal(calls.length,0);
      await ime.send("Input.insertText",{text:"按"});
    });
    assert.ok(body.prompt.endsWith("用户选择按"));
    assert.equal(body.suffix,"还款。");
    assert.equal(body.max_tokens,72);
    await preview.filter({hasText:"期自动"}).waitFor();
    await page.keyboard.insertText("期");
    await preview.filter({hasText:"自动"}).waitFor();
    await page.waitForTimeout(420);
    assert.equal(calls.length,1);
    assert.doesNotMatch(await saved(),/自动/);
    await accept();
    assert.match(await saved(),/用户选择按期自动还款。/);
  } finally { await ime.detach(); }
});

test("过期、取消和切文件的响应不再生效，删除内容不发给模型也不在原位恢复",async t=>{
  const doc = documentFile("登记","<p>登记要求</p>"), other = documentFile("其他","<p>新文件</p>");
  const {page,prose,preview,next,complete,saved} = await editorFixture(t,doc,other);
  for (const action of ["ArrowLeft","Escape","navigate"]) {
    await caret(prose,"登记要求",4);
    const gate = Promise.withResolvers(), received = Promise.withResolvers();
    next(async()=>{received.resolve();await gate.promise;return "过期建议";});
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await received.promise;
    await page.locator(".completionPending").waitFor();
    if (action === "navigate") await page.goto("/qa/"+other.id);
    else await page.keyboard.press(action);
    gate.resolve();
    await page.locator(".completionPending").waitFor({state:"detached"});
    assert.equal(await preview.count(),0);
    assert.equal(await saved(),doc.html);
  }
  await caret(prose,"新文件",3);
  await page.keyboard.insertText("删");
  await page.keyboard.press("Backspace");
  const {body} = await complete("删");
  assert.doesNotMatch(body.prompt+body.suffix,/删|登记要求/);
  assert.equal(await preview.count(),0);
  assert.equal(await saved(other),other.html);
});

test("列表末尾不复述下一节，合适的分项和 Markdown 表格在确认后插入", async t => {
  const doc = documentFile("设备登记","<h2>1. 目标</h2><ol><li><p>选择设备</p></li><li><p>确认状态</p></li></ol><h2>2. 登记表</h2><p>登记信息</p>");
  const {page,prose,preview,complete,accept,saved} = await editorFixture(t,doc);
  await caret(prose,"确认状态",4);
  const {input} = await complete("## 2. 登记表");
  assert.equal(input.heading,"1. 目标");
  assert.equal(input.next,"2. 登记表");
  assert.equal(input.sectionEnd,true);
  assert.equal(input.item,2);
  assert.equal(await preview.count(),0);
  await complete("\n3. 提交登记");
  await accept();
  assert.deepEqual(await prose.locator("li").allTextContents(),["选择设备","确认状态","提交登记"]);
  await caret(prose,"登记信息",4);
  await complete("\n\n| 设备 | 状态 |\n| --- | --- |\n| 甲 | 可用 |");
  await preview.locator("table").waitFor();
  assert.doesNotMatch(await saved(),/<table/);
  await accept();
  assert.match(await saved(),/<table/);
  await page.reload();
  assert.deepEqual(await prose.locator("td").allTextContents(),["甲","可用"]);
});

test("文档代码块只带当前块内源码，自动和双 Tab 都保留右侧语法", async t=>{
  const doc = documentFile("计算",'<pre><code class="language-javascript">const outside = </code></pre>' +
    "<p>其他段落不能进入代码</p><pre><code class=\"language-javascript\">function sum(a,b){\n  return \n}</code></pre><p>下一段文字</p>");
  const {page,prose,toggle,complete,accept,saved} = await editorFixture(t,doc);
  await caret(prose,"const outside = ",16);
  await page.keyboard.insertText("456;");
  await toggle.click();
  await caret(prose,"  return ",9);
  const {body,input} = await complete(" + b;",()=>page.keyboard.insertText("a"));
  assert.equal(input.language,"javascript");
  assert.ok(body.prompt.endsWith("  return a"));
  assert.equal(body.suffix,"\n}");
  assert.equal(body.max_tokens,100);
  assert.doesNotMatch(JSON.stringify(body),/其他段落|下一段文字|outside|456/);
  const fresh = await complete(" + Number(b);");
  assert.equal(fresh.body.max_tokens,320);
  assert.equal(fresh.input.avoid," + b;");
  assert.doesNotMatch(await saved(),/Number/);
  await accept();
  assert.match(await saved(),/return a \+ Number\(b\);\n}/);
});

test("HTML 源码按光标处的标签、属性和脚本补全，长脚本不丢失右移运算符", async t=>{
  const html = '<!doctype html>\n<title\n<input type="" required>\n<script>/* hidden-prefix ' +
    "x".repeat(6500) + " */\nfunction ok(a,b,x){return (a<b>1))}</script>";
  const file = sourceFile(html);
  const {page,code,preview,complete,accept,saved} = await editorFixture(t,file);
  await page.locator("#sourceMode").click();
  await code.waitFor();
  let expected = html;
  for (const [anchor,text,mode,from,to] of [
    ["<title",">示例</title>","tag","<title","<title>示例</title>"],
    ['type="','tel"',"attribute",'type=""','type="tel"'],
    ["a<b"," && (x>","script","a<b>1","a<b && (x>>1"],
  ]) {
    await caret(code,anchor,anchor.length);
    const {body,input} = await complete(text);
    assert.equal(input.mode,mode);
    assert.ok(body.prompt.endsWith(anchor));
    assert.equal(input.language,"html");
    if (mode==="script") {
      assert.doesNotMatch(body.prompt,/hidden-prefix/);
      assert.match(body.prompt,/<script>/);
      assert.ok(body.prompt.length<5100);
    }
    await preview.waitFor();
    assert.equal(await saved(),expected);
    await accept();
    expected = expected.replace(from,to);
    assert.equal(await saved(),expected);
  }
  await caret(code,"<!doctype",0);
  assert.equal((await complete("<!-- test -->\n")).input.before,"");
  await accept();
  expected = "<!-- test -->\n"+expected;
  await caret(code,"</script>",9);
  assert.equal((await complete("\n<footer></footer>")).body.suffix,"");
  await accept();
  assert.equal(await saved(),expected+"\n<footer></footer>");
});

test("文档表格及工作表使用相同的 FIM 返回值，保留光标前的单元格并整批采纳",async t=>{
  const rows = [["单价","数量","总价"],["10","2",""],["20","3",""]];
  const doc = documentFile("明细","<table>"+rows.map(row=>"<tr>"+row.map(v=>"<td>"+v+"</td>").join("")+"</tr>").join("")+"</table>");
  const cells = {A1:{value:"单价"},B1:{value:"数量"},C1:{value:"总价"},A2:{value:10},B2:{value:2},A3:{value:20},B3:{value:3}};
  const sheet = {id:randomUUID(),type:"表格",title:"费用",workbook:{sheets:[{id:"s1",name:"明细",cells}]}};
  const {page,prose,complete,accept,saved} = await editorFixture(t,doc,sheet);
  const fill = {A2:999,"C2:C3":"=A2*B2"};
  await prose.locator("td").nth(5).click();
  const first = await complete(fill);
  assert.equal(first.input.cellContext.cursor,"C2");
  assert.deepEqual(await prose.locator(".completionAddition").allTextContents(),["20","60"]);
  assert.doesNotMatch(await saved(),/data-formula/);
  await accept();
  assert.equal(await prose.locator("td").nth(3).textContent(),"10");
  assert.match(await saved(),/data-formula="=A3\*B3"/);
  await page.goto("/qa/"+sheet.id);
  const at = key => page.locator('.ss-grid [data-cell="'+key+'"]');
  await at("C2").click();
  const second = await complete(fill);
  assert.equal(second.input.cellContext.cursor,"C2");
  assert.equal(second.body.suffix,first.body.suffix);
  assert.equal(second.result.text,first.result.text);
  await at("C3").locator("ins").waitFor();
  assert.equal(await at("C2").locator("ins").textContent(),"20");
  assert.equal(await at("C3").locator("ins").textContent(),"60");
  await page.keyboard.press("Tab");
  await at("C2").locator("ins").waitFor({state:"detached"});
  await page.waitForFunction(()=>document.querySelector("#saved").textContent==="已保存");
  const result = await page.request.get("/api/workspace/file",{params:{id:sheet.id}});
  assert.deepEqual((await result.json()).file.workbook.sheets[0].cells,
    {...cells,C2:{formula:"=A2*B2"},C3:{formula:"=A3*B3"}});
});

test("英文文档补写保留必要空格，空结果和占位符不显示为建议",async t=>{
  const doc = documentFile("Example","<p>Start end.</p>");
  const {prose,complete,preview,accept,saved} = await editorFixture(t,doc);
  await caret(prose,"Start",5);
  for(const response of ["","[Image]","[image: account]","[Table]","<|fim_end|>","我无法访问上下文"]) {
    await complete(response);
    assert.equal(await preview.count(),0);
  }
  await complete(" and");
  await accept();
  assert.match(await saved(),/Start and end\./);
});
