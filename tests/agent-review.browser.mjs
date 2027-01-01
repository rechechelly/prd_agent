// Run after npm run build. This test uses an isolated local workspace, Chrome
// and a scripted loopback provider. It never uses the desktop Chrome profile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import path from "node:path";
import os from "node:os";
import { chromium } from "../server/node_modules/playwright-core/index.mjs";
import { call, edit, example, commit, provider, toolResults } from "./agent-fixture.mjs";
import { relatedFiles } from "../shared/chat-sessions.mjs";

test("review UI keeps just the final change per file, supports switch, Keep and Undo", {timeout:60000},async t=>{
  const tmp = await mkdtemp(path.join(os.tmpdir(),"ps-ui-"));
  Object.assign(process.env,{XUYE_DATA:tmp,XUYE_USERNAME:"demo",XUYE_PASSWORD:randomUUID()});
  delete process.env.XUYE_REQUIRE_EXISTING_DATA;
  const { replaceWorkspace, workspaceRow, invalidateWorkspace } = await import("../server/workspace/state.mjs");
  const { saveProvider } = await import("../server/models/providers.mjs");
  const a = {...example(),key:randomUUID(),parent:"",position:0};
  const b = {...example(),type:"文档",html:"<p>Previous</p>",key:randomUUID(),title:"Brief",parent:"",position:1};
  const {workbookBytes} = await import("../server/workspace/working-workbook.mjs");
  const xlsx = await workbookBytes({sheets:[{id:"base",name:"Usage",cells:{A1:{value:4},B1:{value:3},C1:{formula:"=A1+B1"}}}]});
  const canvas = {type:"excalidraw",version:2,files:{},elements:[
    {id:"step1",type:"rectangle",x:100,y:100,width:170,height:64,text:"Review"},
    {id:"step2",type:"rectangle",x:100,y:260,width:170,height:64,text:"Keep"},
    {id:"link",type:"arrow",from:"step1",to:"step2",width:1,height:96},
  ]};
  const script = [
    edit(a.id,"Add","A1"), commit(a.id),
    edit(a.id,"A1","A2"), commit(a.id),
    call("get_online_file",{id:b.id}),
    call("edit",{path:"files/"+b.id+".doc.html",edits:[{oldText:"Previous",newText:"Revised"}]}),
    commit(b.id,"Updated both files."),
    edit(a.id,"A2","Final"), commit(a.id,"Done."),
    call("write",{path:"preview.html",content:'<main data-prd-view="list"><button>Live sample</button></main>'}),
    call("write",{path:"new.doc.html",content:'<h2>New report</h2><p>Fresh content</p><img data-prd-shot="list">'}),
    call("embed_view_screenshots",{document_path:"new.doc.html",html_path:"preview.html"}),
    call("commit_online_file",{type:"document",parent_id:null,path:"new.doc.html",title:"New report",final_answer:"Created."}),
    call("write",{path:"process.excalidraw",content:JSON.stringify(canvas)}),
    call("commit_online_file",{type:"canvas",parent_id:null,path:"process.excalidraw",title:"Review flow"}),
    call("bash",{command:`python3 -c 'import base64; open("usage.xlsx","wb").write(base64.b64decode("${xlsx.toString("base64")}"))'`}),
    call("commit_online_file",{type:"spreadsheet",parent_id:null,path:"usage.xlsx",title:"Usage workbook",final_answer:"Both ready."}),
  ];
  const {config,requests} = await provider(t,(_,index)=>script[index]);
  saveProvider({name:"Fixture",base:config.base,apiKey:"test",models:[config.model]});
  replaceWorkspace(1,{chats:[],folders:[],docs:[a,b],completionEnabled:false});
  const temporary = createServer();
  temporary.listen(0,"127.0.0.1");
  await once(temporary,"listening");
  const port = temporary.address().port;
  await new Promise(r=>temporary.close(r));
  const url = "http://127.0.0.1:"+port;
  const app = spawn(process.execPath,["server/index.mjs"],{env:{...process.env,HOST:"127.0.0.1",PORT:String(port),XUYE_ORIGIN:url},stdio:["ignore","pipe","inherit"]});
  let browser;
  t.after(async()=>{
    await browser?.close();
    if (app.exitCode===null && !app.signalCode) {
      app.kill();
      await once(app,"exit");
    }
    await rm(tmp,{recursive:true,force:true});
  });
  await Promise.race([once(app.stdout,"data"),once(app,"exit").then(()=>{throw Error("app exited")})]);
  browser = await chromium.launch({headless:true,...(process.env.CHROME_PATH ?
    {executablePath:process.env.CHROME_PATH} : process.platform==="darwin" ? {channel:"chrome"} : {})});
  const context = await browser.newContext({viewport:{width:1480,height:950},locale:"zh-CN"});
  const login = await context.request.post(url+"/api/login",{headers:{Origin:url},data:{username:"demo",password:process.env.XUYE_PASSWORD}});
  assert.equal(login.status(),200);
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("response",r=>{ if (r.status()>=400) errors.push(r.status()+" "+r.url()); });
  const review = page.locator("#sessionReviews button");
  const open = async ()=>{
    const toggle = page.locator("#assistantToggle[aria-expanded]");
    await toggle.waitFor();
    if (await toggle.getAttribute("aria-expanded")==="false") await toggle.click();
    await page.locator("#question .ProseMirror").waitFor();
  };
  const send = async text=>{
    await page.locator("#question .ProseMirror").fill(text);
    await page.locator("#askForm button.send").click();
  };
  const diff = value=>page.locator('#htmlDiff [data-inline-delta="add"]').filter({hasText:value});
  const keep = page.locator("#adoptAgentEdit"), undo=page.locator("#discardAgentEdit");
  const state = () => { invalidateWorkspace(); return workspaceRow().data; };
  // Folders use the same save status while their editor footer is hidden.
  const saved = () => page.locator("#saved").filter({hasText:/已保存|^Saved$/}).waitFor({state:"attached"});
  try {
    await page.goto(url+"/demo/"+a.key);
    await open();
    await send("Rename my button and revise the brief");
    await diff("A2").waitFor();
    const duration = page.locator("#conversation .replyActions .taskDuration").first();
    await duration.waitFor();
    const firstDuration = await duration.textContent();
    assert.match(firstDuration, /^耗时.*秒$/);
    assert.match(await duration.getAttribute("datetime"), /^PT\d+(?:\.\d+)?S$/);
    assert.equal(await review.count(),2);
    assert.equal(await diff("A1").count(),0);
    await send("Change the button to Final");
    await diff("Final").waitFor();
    assert.equal(await diff("A2").count(),0);
    const colors=await page.locator("#htmlDiff [data-inline-delta]").evaluateAll(items=>items.map(item=>[item.innerText,getComputedStyle(item).backgroundColor]));
    assert.deepEqual(colors,[[a.html,"rgb(252, 227, 225)"],[a.html.replace("Add","Final"),"rgb(220, 245, 230)"]]);
    await page.locator('#sessionReviews [data-file-id="'+b.id+'"]').click();
    await page.locator("#draftPreview").getByText("Revised",{exact:false}).first().waitFor();
    await undo.click();
    await page.locator("#editor").getByText("Previous").waitFor();
    assert.equal(await review.count(),1);
    await review.first().click();
    await page.locator("#sourceMode").click();
    await diff("Final").waitFor();
    await keep.click();
    await page.locator("#sessionReviews").waitFor({state:"hidden"});
    await send("Create a document with the latest report");
    await review.first().waitFor();
    await saved();
    assert.equal(state().docs.length,2);
    assert.equal(state().pendingFiles[0].title,"New report");
    const chatId = state().pendingFiles[0].pendingCreate;
    const assertLinked = file => {
      const session = state().chats.find(s=>s.id===chatId);
      assert.ok(relatedFiles({...session,messages:[]}).includes(file.id),file.title+" lost its durable session link");
    };
    await review.first().click();
    await page.locator("#draftPreview").getByText("Fresh content").waitFor();
    assert.ok(await page.locator("#compareAgentEdit").isHidden());
    assert.ok(await page.locator('#draftPreview [data-inline-delta="add"]').count());
    await page.waitForFunction(()=>Array.from(document.querySelectorAll("#draftPreview img")).some(img=>img.complete && img.naturalWidth>0));
    await keep.click();
    await page.locator("#editor").getByText("Fresh content").waitFor();
    await page.locator("#saved").filter({hasText:/已保存|^Saved$/}).waitFor();
    await page.goto(url+"/demo/"+a.key);
    await open();
    await page.frameLocator("#resultFrame").getByRole("button",{name:"Final"}).waitFor();
    assert.equal(await review.count(),0);
    await send("Create a review flow canvas and a usage workbook");
    const tab = name=>review.filter({hasText:name});
    await tab("Usage workbook").waitFor();
    assert.equal(await review.count(),2);
    await saved();
    assert.deepEqual(state().pendingFiles.map(f=>f.title).sort(),["Review flow","Usage workbook"]);
    assert.equal(await page.locator("#tree [data-change=create]").count(),2);
    await tab("Usage workbook").click();
    await keep.click();
    await tab("Usage workbook").waitFor({state:"detached"});
    await tab("Review flow").click();
    await keep.click();
    await page.locator("#sessionReviews").waitFor({state:"hidden"});
    await page.locator("#saved").filter({hasText:/已保存|^Saved$/}).waitFor();
    invalidateWorkspace();
    const list = workspaceRow().data.docs;
    for (const title of ["New report","Review flow","Usage workbook"]) assertLinked(list.find(f=>f.title===title));
    const workbook = list.find(f=>f.title==="Usage workbook").workbook;
    const scene = list.find(f=>f.title==="Review flow").scene;
    assert.equal(workbook.sheets[0].cells.C1.formula,"=A1+B1");
    assert.ok(scene.some(e=>e.type==="arrow" && e.startBinding?.elementId==="step1" && e.endBinding?.elementId==="step2"));
    assert.ok(scene.some(e=>e.text==="Keep"));
    await page.locator("#boardMount .excalidraw").waitFor();
    await page.keyboard.press("Control+f");
    const find = page.locator("#boardPage .file-search");
    await find.locator('input[type="search"]').fill("Keep");
    await find.locator("output").filter({hasText:"1 / 1"}).waitFor();
    await page.keyboard.press("Escape");
    await find.waitFor({state:"hidden"});
    const names = ["Temporary","Order prototype"];
    for (const title of names) {
      await page.goto(url+"/demo/"+a.key);
      await open();
      script.push(
        call("write",{path:"created.html",content:"<main><button>First draft</button></main>"}),
        call("commit_online_file",{type:"html",parent_id:b.id,path:"created.html",title,final_answer:"For review."}),
      );
      await send("Create a new HTML file under Brief: "+title);
      await tab(title).waitFor();
      await saved();
      const draft = state().pendingFiles[0];
      assert.equal(draft.parent,b.id);
      assert.equal(draft.pendingCreate,chatId);
      assert.ok(!state().docs.some(f=>f.id===draft.id));
      const row = page.locator('[data-tree-key="'+draft.id+'"]');
      assert.equal(await row.getAttribute("data-change"),"create");
      await row.locator("button.node").click();
      await page.frameLocator("#resultFrame").getByText("First draft").waitFor();
      assert.ok(await page.locator("#newChat").isDisabled());
      assert.ok(await page.locator("#share").isDisabled());
      await page.reload();
      await open();
      await tab(title).waitFor();
      await page.frameLocator("#resultFrame").getByText("First draft").waitFor();
      if (title==="Temporary") {
        // Hold the return file's detail request open. The draft no longer
        // exists on the server as soon as the discard is saved.
        const loading = Promise.withResolvers();
        await page.route("**/api/workspace/file?**", route => loading.resolve(route), {times:1});
        await undo.click();
        const detail = await loading.promise;
        await saved();
        assert.equal(page.url(),url+"/demo/"+a.key);
        await page.reload();
        await detail.abort();
        await page.locator("#tree").waitFor();
        await page.frameLocator("#resultFrame").getByRole("button",{name:"Final"}).waitFor();
        await open();
        assert.equal(await duration.textContent(),firstDuration);
        assert.equal(await row.count(),0);
        assert.ok(!state().docs.some(f=>f.id===draft.id));
        assert.ok(!state().pendingFiles?.length);
        continue;
      }
      script.push(edit(draft.id,"First draft","Second draft"),commit(draft.id,"Edited."));
      await send("Change the new button to Second draft");
      await diff("Second draft").waitFor();
      await saved();
      assert.equal(state().pendingFiles.length,1);
      await keep.click(); await saved();
      assert.ok(!state().pendingFiles?.length);
      assert.equal(await row.getAttribute("data-change"),null);
      assert.ok(await page.locator("#newChat").isEnabled());
      assert.ok(await page.locator("#share").isEnabled());
      assert.ok(state().docs.find(f=>f.id===draft.id).html.includes("Second draft"));
      assert.ok(relatedFiles(state().chats.find(s=>s.id===chatId)).includes(draft.id));
      assertLinked(draft);
      await page.reload(); await open();
      await page.frameLocator("#resultFrame").getByText("Second draft").waitFor();
      await page.locator("#conversation").getByText("Edited.",{exact:true}).waitFor();
      for (const accept of [false,true]) {
        script.push(call("commit_online_file",{id:draft.id,delete:true,final_answer:"Deletion proposed."}));
        await send("Delete the current file");
        await page.locator("#sessionReviews [data-change=delete]").waitFor();
        await saved();
        assert.equal(await row.getAttribute("data-change"),"delete");
        assert.ok(state().docs.some(f=>f.id===draft.id && f.pendingDelete===chatId));
        if (!accept) {
          await undo.click(); await saved();
          assert.ok(state().docs.find(f=>f.id===draft.id).html.includes("Second draft"));
          assert.equal(await row.getAttribute("data-change"),null);
        } else {
          await keep.click();
          await page.locator("#modal #submit").click();
          await row.waitFor({state:"detached"}); await saved();
          assert.ok(!state().docs.some(f=>f.id===draft.id));
          assert.ok(state().docs.some(f=>f.id===b.id));
        }
      }
    }
    await page.goto(url+"/demo/"+a.key);
    await open();
    script.push(call("commit_online_file",{type:"folder",title:"New folder",parent_id:null,final_answer:"Review folder."}));
    await send("Create a folder named New folder");
    await tab("New folder").waitFor(); await saved();
    const parent = state().pendingFiles[0];
    assert.equal(parent.type,"文件夹");
    assert.equal(state().folders.length,0);
    const childSource = "<main>\n<h1>Courses</h1>\n<nav>Unchanged navigation</nav>\n<footer>Help</footer>\n</main>";
    script.push(
      call("write",{path:"child.html",content:childSource}),
      call("commit_online_file",{type:"html",path:"child.html",title:"New child",parent_id:parent.id,final_answer:"Review both."})
    );
    await send("Create a child HTML prototype inside New folder");
    await tab("New child").click(); await saved();
    const child = state().pendingFiles.find(f=>f.title==="New child");
    assert.equal(child.parent,parent.id);
    await keep.click();
    assert.equal(await review.count(),2);
    await tab("New folder").click(); await keep.click(); await saved();
    assert.equal(state().folders[0].id,parent.id);
    assertLinked(parent);
    await tab("New child").click(); await keep.click(); await saved();
    assert.ok(!state().pendingFiles?.length);
    assert.equal(state().docs.find(f=>f.id===child.id).parent,parent.id);
    assertLinked(child);
    // A full-file commit beyond the exact diff budget still has two independent edits.
    const rows = Array.from({length:1150},(_,i)=>"<p>Course "+i+"</p>").join("\n");
    const updated = childSource.replace("Courses","Catalog").replace("<footer>",rows+"\n<footer>");
    script.push(
      call("write",{path:"files/"+child.id+".html",content:updated}),
      commit(child.id,"Updated catalog."),
    );
    await send("Rename the heading and add the course list");
    await diff("Course 1149").waitFor();
    const neutral = page.locator("#htmlDiff .sourceLines:not([data-inline-delta])");
    await neutral.filter({hasText:"Unchanged navigation"}).waitFor();
    const decisions = page.locator("#htmlDiff .inline-edit-actions");
    assert.equal(await decisions.count(),2);
    await decisions.first().getByText("Keep").click();
    await saved();
    await page.reload(); await open();
    await page.locator("#sourceMode").click();
    await diff("Course 1149").waitFor();
    assert.equal(await decisions.count(),1);
    await decisions.first().getByText("Undo").click();
    await saved();
    assert.equal(state().docs.find(f=>f.id===child.id).html,childSource.replace("Courses","Catalog"));
    assert.equal(requests.length,script.length);
    assert.deepEqual(errors,[]);

    // The browser session ends on capture. A subsequent disk-full error must
    // leave the HTML visible and retryable without starting another session.
    const captured = "<main>Recovered capture</main>";
    const target = "https://example.org/test";
    await page.route("**/api/web-capture/*", route => {
      const action = route.request().url().split("/").pop();
      const body = {
        start: { id:"sample", url:target, width:720, height:480 },
        frame: { url:target, fingerprint:"sample", image:"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" },
        save: { html:captured, interactive:true },
      }[action] || { ok:true };
      return route.fulfill({ json:body });
    });
    await page.locator("#renderMode").click();
    await page.locator("#captureUrl").fill(target);
    await page.locator("#captureUrl").press("Enter");
    await page.locator("#captureFrame").waitFor();
    await page.route("**/api/workspace", route => route.fulfill({
      status:500, json:{ code:"storage_full", error:"服务器存储空间不足，请保留当前页面，释放空间后重试" },
    }), { times:1 });
    await page.locator("#captureSave").click();
    await page.locator("#retryWorkspaceSave").waitFor();
    await page.frameLocator("#resultFrame").getByText("Recovered capture").waitFor();
    assert.deepEqual(errors.splice(0),["500 "+url+"/api/workspace"]);
    assert.equal(state().docs.find(f=>f.id===child.id).html,childSource.replace("Courses","Catalog"));
    await page.locator("#retryWorkspaceSave").click();
    await saved();
    assert.equal(state().docs.find(f=>f.id===child.id).html,captured);
    await page.reload();
    await page.frameLocator("#resultFrame").getByText("Recovered capture").waitFor();
    assert.deepEqual(errors,[]);
  } catch (e) {
    console.error("UI case failed",requests.length,errors,toolResults(requests.at(-1)?.messages||[]).at(-1)?.slice(0,220),(await page.locator("body").innerText()).slice(-1100));
    throw e;
  }
});
