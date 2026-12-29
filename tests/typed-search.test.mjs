import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const directory = await mkdtemp(path.join(tmpdir(), "papersail-grep-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});
const { onlineWorkspace, contentVersion } = await import("../server/workspace/online-files.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
const { cellSelectionScope } = await import("../server/agent/cell-selection.mjs");
const { grepOnline } = await import("../server/workspace/typed-search.mjs");
const { onlineImages } = await import("../server/workspace/online-images.mjs");
const { effectiveCanvas } = await import("../server/workspace/canvas-tools.mjs");

test("typed grep tools check file type, selection, keyword and page limits before searching", async () => {
  const html = "<table><tr><td>选中</td><td>其他</td></tr></table>";
  const ws = onlineWorkspace([{id:"d", type:"文档", title:"文档", html}], "d");
  const scope = cellSelectionScope({ id:"d", tableIndex:0,
    cells:[{address:"A1", row:0, column:0, sample:"选中"}] }, html);
  const tools = Object.fromEntries(onlineFileTools(ws, scope).map(t => [t.name, t]));
  const args = {id:"d", patterns:["选中","其他"], selection:true};
  const result = await tools.grep_online_doc.execute(args);
  assert.equal(result.isError, false, result.output[0].text);
  const selected = JSON.parse(result.output[0].text);
  assert.equal(selected.table, "T1");
  assert.ok(selected.results[0].count > 0);
  assert.equal(selected.results[0].matches[0].table, "T1");
  assert.equal(selected.results[0].matches[0].address, "A1");
  assert.equal(selected.results[0].matches[0].content, "选中");
  assert.equal(selected.results[1].count, 0);
  assert.doesNotMatch(JSON.stringify(selected.results[0]), /其他/);
  for (const name of ["grep_online_html","grep_online_table","grep_online_canvas"])
    assert.ok((await tools[name].execute({id:"d", patterns:["选中"]})).isError);
  for (const invalid of [{ patterns:[] }, { patterns:[" "] }, { patterns:["x".repeat(257)] },
    {patterns:Array(17).fill("x")}, {offset:-1}, {limit:101}, {context:11}, {regex:true}])
    assert.ok((await tools.grep_online_doc.execute({ ...args, ...invalid })).isError, JSON.stringify(invalid));
});

test("HTML grep collects literal matches, UTF-16 positions and full counts across pages", () => {
  const html = "👋A|B\r\na|b\nA|B";
  const ws = onlineWorkspace([{ id:"p", type:"交互 HTML", html }], "p");
  const request = { id:"p", literal:true, ignoreCase:true, patterns:["a|b", ".*", "👋"], limit:1, context:0 };
  const { content_version, results } = grepOnline(ws, "html", request);
  assert.equal(content_version, contentVersion(html));
  assert.deepEqual(results.map(r => r.count), [3,0,1]);
  assert.deepEqual(results[0].matches, [{ line:1, offset:2, snippet_offset:0, content:"A|B", snippet:"👋A|B" }]);
  assert.equal(results[0].next_offset, 7);
  const [next] = grepOnline(ws, "html", { ...request, offset:7 }).results;
  assert.equal(next.count, 3);
  assert.equal(next.matches[0].line, 2);
  assert.equal(next.next_offset, 11);
  const [exact] = grepOnline(ws, "html", { ...request, ignoreCase:false, mode:"count" }).results;
  assert.deepEqual(exact, { pattern:"a|b", count:1, matches:[], next_offset:null });
});

test("document search projects images, respects the selected fragment and supports historical reads", () => {
  const doc = { id:"d", type:"文档", html:'<img src="data:image/png;base64,AAAA"><p>所选内容</p>文档其他部分',
    outputs:[{version:3, prd:"旧版本"}] };
  const ws = onlineWorkspace([doc], doc.id, undefined, {images:onlineImages()});
  const request = { id:"d", patterns:["所选内容","其他部分","base64"], context:1 };
  const full = grepOnline(ws, "doc", request);
  assert.equal(full.content_version, ws.read({id:"d"}).content_version);
  assert.match(full.results[0].matches[0].snippet, /xuye-image:/);
  assert.deepEqual(full.results.map(r => r.count), [1,1,0]);
  const scope = { fileId:"d", read: html => html.slice(html.indexOf("<p>"),html.indexOf("</p>")) };
  const part = grepOnline(ws, "doc", { ...request, selection:true }, scope);
  assert.equal(part.selection, true);
  assert.equal(part.content_version, full.content_version);
  assert.deepEqual(part.results.map(r => r.count), [1,0,0]);
  assert.throws(() => grepOnline(ws, "doc", { ...request, selection:true }), /选区/);
  const historical = grepOnline(ws, "doc", { id:"d", version:3, file:"prd", patterns:["旧版"] });
  assert.equal(historical.results[0].count, 1);
  assert.equal(historical.content_version, contentVersion("旧版本"));
});

test("one document search separates identical prose and cell hits and each can be edited in isolation", async () => {
  const id = "doc";
  const prose = "<p>购买算力券可抵扣</p>";
  const table = "<table><tr><th>商品</th></tr><tr><td><p>算力券</p></td></tr></table>";
  const ws = onlineWorkspace([{id,type:"文档",html:prose+table}], id);
  const {grep_online_doc:grep,edit_online_doc:edit} = Object.fromEntries(onlineFileTools(ws).map(t=>[t.name,t]));
  const search = async args => {
    const r = await grep.execute({id,pattern:"算力券",...args});
    assert.equal(r.isError,false,r.output[0].text);
    return JSON.parse(r.output[0].text);
  };
  const {results:[result],content_version} = await search();
  const [p,c] = result.matches;
  assert.equal(result.count,2);
  assert.deepEqual([p.anchor,p.content,p.snippet], ["B1","算力券",prose]);
  assert.equal(p.table,undefined);
  assert.deepEqual([c.table,c.address,c.content,c.header,c.snippet], ["T1","A2","算力券","商品","<td><p>算力券</p></td>"]);
  assert.equal(c.anchor,undefined);
  assert.equal(c.line,p.line);
  assert.equal(c.offset,(prose+table).lastIndexOf("算力券"));
  const first = (await search({limit:1})).results[0];
  assert.equal(first.next_offset,c.offset);
  assert.deepEqual((await search({offset:first.next_offset})).results[0].matches,[c]);
  const replace = await edit.execute({id,base_version:content_version,old_text:p.snippet,new_text:p.snippet.replace(p.content,"代金券")});
  assert.equal(replace.isError,false,replace.output[0].text);
  assert.equal(ws.target(id).html,prose.replace("算力券","代金券")+table);
  const change = await edit.execute({id,base_version:JSON.parse(replace.output[0].text).content_version,
    operations:[{op:"set_cells",table:c.table,cells:[{cell:c.address,value:"抵用券"}]}]});
  assert.equal(change.isError,false,change.output[0].text);
  assert.equal(ws.target(id).html,prose.replace("算力券","代金券")+
    table.replace(c.snippet,'<td data-cell-type="text"><p>抵用券</p></td>'));
});

test("a paragraph repeated verbatim inside a cell supplies a unique editing snippet on either side of the table", async () => {
  const p = "<p>算力券</p>", table = "<table><tr><td>"+p+"</td></tr></table>";
  for (const html of [p+table,table+p,p+"\n"+table,table+"\n"+p]) {
    const ws = onlineWorkspace([{id:"d",type:"文档",html}],"d");
    const {results:[result],content_version} = grepOnline(ws,"doc",{id:"d",pattern:"算力券"});
    assert.equal(result.count,2);
    const {content,snippet,snippet_offset} = result.matches.find(hit=>hit.anchor);
    assert.equal(html.slice(snippet_offset,snippet_offset+snippet.length),snippet);
    const edit = onlineFileTools(ws).find(t=>t.name==="edit_online_doc");
    const reply = await edit.execute({id:"d",base_version:content_version,old_text:snippet,new_text:snippet.replace(content,"代金券")});
    assert.equal(reply.isError,false,reply.output[0].text);
    assert.ok(ws.target("d").html.includes(table));
    assert.equal(ws.target("d").html.replace(table,"").trim(),"<p>代金券</p>");
  }
});

test("document cell hits resolve merged and nested coordinates and recalculate stale HTML", async () => {
  const html = '<table><tr><td colspan="2">数量</td><td>金额</td></tr>'+
    '<tr><td rowspan="2">报价</td><td>3</td><td data-formula="=B2*125">旧值</td></tr>'+
    '<tr><td><table><tr><td>嵌套</td></tr></table></td><td data-formula="=1/0">0</td></tr></table>'+
    '<table><tr><td colspan="bad">异常布局</td></tr></table>';
  const ws = onlineWorkspace([{id:"d",type:"文档",html}], "d");
  const {results} = await grepOnline(ws, "doc", {id:"d",patterns:["旧值","=B2.*125","1/0","嵌套","异常布局"]});
  const [display,formula,error,nested,bad] = results.map(r=>r.matches[0]);
  for (const hit of [display,formula]) {
    assert.deepEqual([hit.table,hit.address,hit.header,hit.content,hit.value],["T1","C2","金额","=B2*125",375]);
  }
  assert.deepEqual([error.table,error.address,error.content,error.value],["T1","C3","=1/0","#DIV/0!"]);
  assert.deepEqual([nested.table,nested.address,nested.content],["T2","A1","嵌套"]);
  assert.equal(bad.table,"T3");
  assert.equal(bad.address,undefined);
  assert.equal(bad.content,"异常布局");
});

test("cell selection search returns formula values without revealing other cells or inventing T1", () => {
  const html = '<table><tr><td>其他</td></tr></table><table><tr><td>2</td><td data-formula="=A1*3">6</td><td>私密</td></tr></table>';
  const ws = onlineWorkspace([{id:"d",type:"文档",html}], "d");
  const scope = cellSelectionScope({ id:"d",tableIndex:1,cells:[{address:"B1",row:0,column:1,sample:"6"}] }, html);
  const {results} = grepOnline(ws,"doc",{id:"d",selection:true,patterns:["=A1*3","私密","其他"],literal:true},scope);
  const match = results[0].matches[0];
  assert.deepEqual([match.table,match.address,match.content,match.value],["T2","B1","=A1*3",6]);
  assert.deepEqual(results.map(r=>r.count),[1,0,0]);
  assert.doesNotMatch(match.snippet,/其他|私密/);
});

test("workbook grep scans sheet identifiers and sparse cell values and formulas within A1 bounds", () => {
  const workbook = { sheets:[
    { id:"main", name:"本期", cells:{ A2:{value:"目标"}, B2:{value:0}, B3:{value:false},
      C2:{formula:"=B2+3"}, D2:{value:"目标"}, Z99999:{value:"目标"} } },
    { id:"other", name:"上期", cells:{ A1:{value:"目标"} } },
  ] };
  const ws = onlineWorkspace([{ id:"t", type:"表格", workbook }], "t");
  const all = grepOnline(ws, "table", { id:"t", ignoreCase:true, patterns:["目标","MAIN","上期"], limit:2 });
  assert.equal(all.content_version, ws.read({id:"t"}).content_version);
  assert.deepEqual(all.results.map(r => r.count), [4,1,1]);
  assert.deepEqual(all.results[0].matches.map(m => m.address), ["A2","D2"]);
  assert.equal(all.results[0].next_offset, 2);
  const [more] = grepOnline(ws, "table", { id:"t", patterns:["目标"], offset:2 }).results;
  assert.deepEqual(more.matches.map(m => [m.sheet,m.address]), [["main","Z99999"],["other","A1"]]);
  const range = { id:"t", literal:true, ignoreCase:true, sheet:"本期", range:"$B$2:C3", patterns:["目标","0","FALSE","=B2+3","本期"] };
  const { results } = grepOnline(ws, "table", range);
  assert.deepEqual(results.map(r => r.count), [0,1,1,1,0]);
  assert.deepEqual(results.flatMap(r => r.matches.map(m => [m.address,m.field,m.content,m.value])),
    [["B2","value",0,undefined],["B3","value",false,undefined],["C2","formula","=B2+3",3]]);
  assert.ok(!Object.hasOwn(results[1].matches[0], "value"));
  assert.throws(() => grepOnline(ws, "table", { ...range, sheet:undefined }), /sheet/);
  assert.throws(() => grepOnline(ws, "table", { ...range, range:"not-a-cell" }), /A1/);
});

test("grep resolves workbook formulas, errors and literal types exactly like range reads", async () => {
  const cells = {
    A1:{value:3}, B1:{formula:"=A1*125"}, C1:{formula:"=A1/0"}, D1:{formula:"=A1-A1"},
    E1:{formula:"=A1<0"}, F1:{value:"=A1/0"}, G1:{value:"001"}, H1:{formula:"=Missing!A1"},
  };
  const ws = onlineWorkspace([{id:"t",type:"表格",workbook:{sheets:[{id:"s",name:"明细",cells}]}}],"t");
  const {grep_online_table:grep} = Object.fromEntries(onlineFileTools(ws).map(t=>[t.name,t]));
  const input = {id:"t",sheet:"明细",range:"A1:H1"};
  const response = await grep.execute({...input,patterns:["^.+$","375","=A1/0"]});
  assert.equal(response.isError,false,response.output[0].text);
  const {results:[all,computed,both],content_version} = JSON.parse(response.output[0].text);
  const read = ws.read(input);
  assert.equal(content_version,read.content_version);
  assert.equal(computed.count,0); // match the stored source, then provide the computed value
  assert.deepEqual(all.matches.map(({sheet,name,field,offset,...cell}) => cell),read.cells);
  assert.deepEqual(all.matches.map(m=>m.value), [undefined,375,"#DIV/0!",0,false,undefined,undefined,"#REF!"]);
  assert.equal(both.count,2);
  assert.equal(both.matches[0].value,"#DIV/0!");
  assert.equal(Object.hasOwn(both.matches[1],"value"),false);
});

test("batch grep reuses one workbook calculation across sheets and avoids evaluating count-only queries", async () => {
  const workbook = {sheets:[
    {id:"main",name:"Main",cells:{A1:{formula:"=RAND()"},B1:{value:"test"}}},
    {id:"other",name:"Other",cells:{A1:{formula:"=Main!A1"}}},
  ]};
  const ws = onlineWorkspace([{id:"t",type:"表格",workbook}],"t");
  const grep = onlineFileTools(ws).find(t=>t.name==="grep_online_table");
  const text = await grep.execute({id:"t",literal:true,list:[
    {sheet:"main",pattern:"RAND"},{sheet:"other",pattern:"Main!"},{sheet:"main",pattern:"="},
  ]});
  assert.equal(text.isError,false,text.output[0].text);
  const values = JSON.parse(text.output[0].text).map(r=>r.results[0].matches[0].value);
  assert.equal(typeof values[0],"number");
  assert.deepEqual(values,[values[0],values[0],values[0]]);
  // The engine reads date1904 when projecting formula inputs. A getter on
  // this non-serialized property makes accidental evaluations observable.
  Object.defineProperty(workbook, "date1904", {get() { throw Error("unexpected evaluation"); }});
  for (const query of [{pattern:"=",mode:"count"},{pattern:"test"},{pattern:"=",offset:2}]) {
    const result = await grep.execute({id:"t",...query});
    assert.equal(result.isError,false,result.output[0].text);
  }
});

test("large cell hits page by field, preserve matching context and never truncate JSON", () => {
  const cells = {A1:{value:"大".repeat(40000)+"目标"}, A2:{value:"目标目标"},A3:{value:"第二个目标"}};
  const ws = onlineWorkspace([{id:"t",type:"表格",workbook:{sheets:[{id:"s",name:"明细",cells}]}}],"t");
  const request = {id:"t",literal:true,patterns:["目标","第二个"]};
  const data = grepOnline(ws,"table",request);
  assert.ok(Buffer.byteLength(JSON.stringify(data))<50*1024);
  const [first,second] = data.results;
  assert.equal(first.count,3);
  assert.equal(first.matches[0].truncated,true);
  assert.match(first.matches[0].snippet,/目标/);
  assert.equal(second.matches[0].content,"第二个目标");
  const next = grepOnline(ws,"table",{id:"t",pattern:"目标",offset:first.next_offset??3});
  assert.deepEqual([...first.matches,...next.results[0].matches].map(m=>m.address),["A1","A2","A3"]);
});

test("canvas search returns editable owners and the exact version of the effective scene", () => {
  const node = {id:"c", type:"画布", scene:[
    {id:"box", type:"rectangle"}, {id:"label",type:"text",text:"绑定标题",containerId:"box"},
    {id:"hidden", type:"text",text:"不可见",isDeleted:true},
    {id:"gone", type:"text",text:"已删除"},
    {id:"node", type:"text",text:"旧文案",originalText:"旧文案"},
  ], drawing:{elements:[{id:"node",type:"text",text:"新文案"}],remove:["gone"]}};
  const ws = onlineWorkspace([node], "c");
  const { content_version, results } = grepOnline(ws, "canvas",
    {id:"c", ignoreCase:true, patterns:["绑定标题","新文案","不可见","已删除","旧文案","NODE","rectangle"]});
  assert.equal(content_version, contentVersion(JSON.stringify({elements:[...effectiveCanvas(node).values()]})));
  assert.deepEqual(results.map(r => r.count), [1,1,0,0,0,1,1]);
  assert.equal(results[0].matches[0].id, "box");
  assert.equal(results[1].matches[0].id, "node");
});

test("canvas hits return the editable owner, full label, layout and current arrow endpoints", async () => {
  const scene = [
    {id:"a",type:"rectangle",x:4,y:8,width:80,height:20},
    {id:"label",type:"text",text:"购买算力券",containerId:"a"},
    {id:"b",type:"ellipse"},
    {id:"edge",type:"arrow",startBinding:{elementId:"a"},endBinding:{elementId:"b"}},
  ];
  const drawing = {elements:[
    {id:"a",type:"rectangle",text:"支付算力券",x:0},
    {id:"return",type:"arrow",from:"b",to:"a",text:"返回"},
  ]};
  const ws = onlineWorkspace([{id:"c",type:"画布",scene,drawing}],"c");
  const {results} = await grepOnline(ws,"canvas",{id:"c",patterns:["算力券","^a$","arrow","购买"]});
  assert.deepEqual(results.map(r=>r.count),[1,1,2,0]);
  for (const {matches:[m]} of results.slice(0,2)) {
    assert.deepEqual([m.id,m.type,m.x,m.y,m.width,m.height,m.text],["a","rectangle",0,8,80,20,"支付算力券"]);
  }
  assert.deepEqual(results[2].matches.map(m=>[m.id,m.from,m.to]),[["edge","a","b"],["return","b","a"]]);
});

test("large multi-term results stay bounded with resumable positions for each term", () => {
  const patterns = Array.from({length:16}, (_, i) => "[" + i + "]");
  const html = (patterns.join("") + "文".repeat(500)).repeat(60);
  const ws = onlineWorkspace([{ id:"p", type:"交互 HTML", html }], "p");
  const result = grepOnline(ws, "html", { id:"p", literal:true, patterns, limit:32 });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 50 * 1024);
  for (const { pattern, matches, count, next_offset } of result.results) {
    assert.equal(count, 60);
    assert.ok(matches.length > 0 && matches.length < 32);
    assert.equal(html.slice(next_offset, next_offset + pattern.length), pattern);
    assert.equal(next_offset, html.indexOf(pattern, matches.at(-1).offset + pattern.length));
  }
});

test("Pi-style regex, line context and literal batch search share typed read versions", async () => {
  const docs = [
    {id:"a", type:"交互 HTML", html:"header\r\nprevious\r\nRTX 5090\r\nnext\r\nfooter"},
    {id:"b", type:"交互 HTML", html:"RTX 4090\nRTX 3090\nA|B"},
  ];
  const ws = onlineWorkspace(docs, "a");
  const tool = onlineFileTools(ws).find(t => t.name === "grep_online_html");
  const run = async args => {
    const r = await tool.execute(args);
    assert.equal(r.isError, false, r.output[0].text);
    return JSON.parse(r.output[0].text);
  };
  const [a,b] = await run({pattern:"^rtx \\d+$", ignoreCase:true, context:1, list:[{id:"a"},{id:"b"}]});
  assert.equal(a.results[0].matches[0].snippet, "previous\r\nRTX 5090\r\nnext");
  assert.equal(a.results[0].matches[0].line, 3);
  assert.equal(b.results[0].count, 2);
  assert.equal(b.content_version, ws.read({id:"b"}).content_version);
  const batch = await run({id:"b", list:[
    {patterns:["RTX (3|4)090","^RTX"],mode:"count"}, {pattern:"A|B",literal:true}, {pattern:"rtx"},
  ]});
  assert.deepEqual(batch.map(r => r.results.map(term => term.count)), [[2,2],[1],[0]]);
  for (const bad of [{pattern:"["}, {}, {pattern:"a",patterns:["b"]}])
    assert.equal((await tool.execute({id:"a", ...bad})).isError, true);
});

test("regex search can be cancelled and handles zero-width and long matches", async () => {
  const ws = onlineWorkspace([{id:"a",type:"文档",html:"x".repeat(5000)}],"a");
  const res = await grepOnline(ws, "doc", {id:"a",patterns:["^","x+"]});
  assert.equal(res.results[0].count, 1);
  assert.equal(res.results[1].matches[0].length, 5000);
  assert.equal(res.results[1].matches[0].truncated, true);
  const controller = new AbortController();
  const job = grepOnline(ws,"doc",{id:"a",pattern:"x+"},undefined,controller.signal);
  controller.abort();
  await assert.rejects(job, {name:"AbortError"});
});

test("registered grep tools forward cancellation and shared selection and sheet scopes", async () => {
  const ws = onlineWorkspace([
    {id:"t",type:"表格",workbook:{sheets:[
      {id:"x",name:"明细",cells:{A1:{value:"ABC"},A2:{value:"ABC"}}},
      {id:"y",name:"汇总",cells:{A1:{value:"ABC"}}},
    ]}},
    {id:"d",type:"文档",html:"ABC Other"},
  ], "d");
  const tools = Object.fromEntries(onlineFileTools(ws, {fileId:"d",read:()=>"ABC"}).map(t => [t.name,t]));
  const tab = await tools.grep_online_table.execute({
    id:"t",sheet:"明细",literal:true,list:[{pattern:"ABC"},{pattern:"ABC",range:"A2"}],
  });
  assert.deepEqual(JSON.parse(tab.output[0].text).map(r=>r.results[0].count), [2,1]);
  const text = await tools.grep_online_doc.execute({
    id:"d",selection:true, list:[{pattern:"ABC"},{pattern:"Other"}],
  });
  assert.deepEqual(JSON.parse(text.output[0].text).map(r=>r.results[0].count), [1,0]);
  const query = {id:"d",pattern:"A.+"};
  for (const args of [query,{list:[query]}]) {
    const controller = new AbortController();
    const job = tools.grep_online_doc.execute(args, {}, {abortSignal:controller.signal});
    controller.abort(Error("cancelled by caller"));
    const reply = await job;
    assert.equal(reply.isError, true);
    assert.match(reply.output[0].text,/cancelled by caller/);
  }
  ws.snapshots = {receipt:(_args, result)=>({...result, path:"x".repeat(26500)})};
  const full = await tools.grep_online_doc.execute({id:"d", list:[{pattern:"A"},{pattern:"B"}]});
  assert.equal(full.isError,true);
  assert.match(full.output[0].text,/批次/);
});
