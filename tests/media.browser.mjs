import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {mkdtemp, readdir, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:net";
import path from "node:path";
import os from "node:os";
import {chromium} from "../server/node_modules/playwright-core/index.mjs";

const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=","base64");

test("public media survives private shares and non-media uploads stay private", {timeout:45000}, async t=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),"ps-media-"));
  const portProbe=createServer();
  portProbe.listen(0,"127.0.0.1");
  await once(portProbe,"listening");
  const port=portProbe.address().port;
  await new Promise(done=>portProbe.close(done));
  const origin="http://127.0.0.1:"+port, password=randomUUID();
  const service=spawn(process.execPath,["server/index.mjs"],{env:{...process.env, XUYE_DATA:temp,
    XUYE_REQUIRE_EXISTING_DATA:"0",PORT:String(port),HOST:"127.0.0.1",XUYE_ORIGIN:origin,XUYE_USERNAME:"test",XUYE_PASSWORD:password},
    stdio:["ignore","pipe","inherit"]});
  let browser;
  t.after(async()=>{
    await browser?.close();
    if(service.exitCode===null && !service.signalCode) {
      service.kill();
      await once(service,"exit");
    }
    await rm(temp,{recursive:true,force:true});
  });
  await Promise.race([once(service.stdout,"data"),once(service,"exit").then(()=>{throw Error("app exited")})]);
  browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH ?
    {executablePath:process.env.CHROME_PATH}: process.platform==="darwin"?{channel:"chrome"}:{})});
  const editor=await browser.newContext({locale:"zh-CN"});
  const guest=await browser.newContext();
  const post=async (route,data,mime)=>{
    const response=await editor.request.post(origin+"/api/"+route,{data,headers:{Origin:origin,...(mime && {"Content-Type":mime})}});
    assert.equal(response.status(),200,route+" "+(await response.text()).slice(0,120));
    return response.json();
  };
  await post("login",{username:"test",password});
  const img=await post("images",png,"image/png");
  assert.ok(img.url.startsWith(origin+"/api/resources/"));
  const attachment=await post("attachments?name=preview.png",png,"image/png");
  assert.equal(attachment.image_url,img.url);
  const data="data:image/png;base64," + png.toString("base64");
  assert.equal((await post("images",{src:data})).url,img.url);
  const legacy="a".repeat(64);
  await writeFile(path.join(temp,"resources",legacy),png);
  for (const url of [img.url,origin+"/api/resources/"+legacy]) {
    const response=await guest.request.get(url);
    assert.equal(response.status(),200);
    assert.deepEqual(await response.body(),png);
    assert.equal(response.headers()["content-type"],"image/png");
    assert.equal((await guest.request.head(url)).status(),200);
  }
  const other=await post("attachments?name=sheet.csv",Buffer.from("A,B\n1,2"),"text/csv");
  assert.deepEqual(Object.keys(other).sort(),["id","kind","title"]);
  assert.equal((await guest.request.get(origin+"/api/attachments/"+other.id+"/text")).status(),401);
  assert.equal((await guest.request.get(origin+"/api/resources/"+other.id)).status(),404);
  assert.equal((await guest.request.post(origin+"/api/images",{data:png,headers:{"Content-Type":"image/png"}})).status(),401);
  assert.equal((await editor.request.post(origin+"/api/images",{data:Buffer.from("%PDF"),headers:{"Content-Type":"image/png"}})).status(),415);
  const movie=Buffer.from("000000106674797069736f6d00000001","hex");
  const video=await post("videos",movie,"video/mp4");
  assert.equal(video.url,origin+"/api/resources/"+video.id);
  const section=await guest.request.get(video.url,{headers:{Range:"bytes=4-7"}});
  assert.equal(section.status(),206);
  assert.equal((await section.body()).toString(),"ftyp");
  const doc={id:randomUUID(),key:randomUUID(),type:"文档",title:"Article",position:0,parent:"",html:"<p>Intro</p>"};
  const page={...doc,id:randomUUID(),key:randomUUID(),type:"交互 HTML",title:"Prototype",position:1,
    html:'<main><img src="'+data+'"><button>OK</button></main>'};
  const saved=await post("workspace",{revision:0,data:{docs:[doc,page],folders:[],chats:[],completionEnabled:false}});
  assert.deepEqual(saved.linked,[{id:page.id,html:page.html.replace(data,img.url)}]);
  const ui=await editor.newPage();
  ui.setDefaultTimeout(8000);
  await ui.goto(origin+"/test/"+(saved.keys[doc.id] || doc.id));
  await ui.locator("#editor .ProseMirror").click();
  const stored=ui.waitForResponse(r=>r.url().endsWith("/api/workspace") && r.request().method()==="POST" && r.ok());
  await ui.locator("#file").setInputFiles({name:"preview.png",mimeType:"image/png",buffer:png});
  await ui.waitForFunction(url=>[...document.querySelectorAll("#editor img")].some(i=>i.src===url&&i.naturalWidth>0),img.url);
  await stored;
  assert.equal((await readdir(path.join(temp,"resources","images"))).length,1);
  await ui.goto(origin+"/test/"+(saved.keys[page.id] || page.id));
  await ui.locator("#sourceMode").click();
  const input=ui.locator("#htmlInput");
  await input.click();
  await ui.keyboard.press("ControlOrMeta+a");
  const resaved=ui.waitForResponse(r=>r.url().endsWith("/api/workspace") && r.request().method()==="POST" && r.ok());
  await ui.keyboard.insertText('<main><img alt="Pasted" src="'+data+'"><p>Caption</p></main>');
  const response=await resaved;
  assert.equal((await response.json()).linked?.[0].id,page.id);
  await ui.waitForFunction(url=>document.querySelector("#htmlInput").textContent.includes(url),img.url);
  assert.doesNotMatch(await input.textContent(),/data:image/);
  assert.match(await input.textContent(),/Caption/);
  for(const item of [doc,page]) {
    const detail=await (await editor.request.get(origin+"/api/workspace/file?id="+item.id)).json();
    assert.ok(detail.file.html.includes(img.url));
    assert.doesNotMatch(detail.file.html,/base64/);
    const share=await post("share",{doc:item.id,enabled:true});
    const endpoint=origin+"/api/public/"+share.token;
    const view=await guest.newPage();
    await view.goto(share.url);
    const frame=view.frameLocator("iframe").first();
    await frame.locator("img").first().waitFor({state:"attached",timeout:8000});
    const rendered=await frame.locator("img").first().evaluate(async img=>{await img.decode();return img.src;});
    assert.equal(rendered,img.url);
    await view.close();
    assert.ok((await (await guest.request.get(endpoint)).json()).content.includes(img.url));
    await post("share",{doc:item.id,enabled:false});
    assert.equal((await guest.request.get(endpoint)).status(),404);
    assert.deepEqual(await (await guest.request.get(img.url)).body(),png);
    assert.deepEqual(await (await guest.request.get(video.url)).body(),movie);
  }
});
