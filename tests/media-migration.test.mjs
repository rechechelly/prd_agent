import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { migrateMedia } from "../server/migrate-media.mjs";
import { resourceName } from "../server/attachments/image-files.mjs";
import { replaceInlineImages } from "../server/attachments/inline-images.mjs";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
const data = "data:image/png;base64," + png.toString("base64");
const origin = "https://example.test/prd";
const name = resourceName(png,"fixture");
const url = origin + "/api/resources/" + name;
const old = '<p>说明</p><img src="' + data + '" alt="图片">';
const linked = old.replace(data,url);

test("only static image values in markup, CSS and script are replaced, without reformatting",()=>{
  const large = "data:image/png;base64," + Buffer.concat([png,Buffer.alloc(200000)]).toString("base64");
  const svg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>');
  const input = [
    '<!doctype html><style>.bg{background:url('+data+')} .drop{background:url("'+svg+'")}</style>',
    '<img  SRC =\''+large+'\' alt="thumbnail"><img srcset="'+data+' 1x, '+data+' 2x">',
    '<script>const icons={logo:"'+data+'"}; function make(s){return "data:image/svg+xml;charset=utf-8,"+s}</script>',
    '<div style="background-image:url(\''+data+'\')"><video poster="'+data+'"></video></div>',
    '<template><img src="'+data+'"></template>',
    '<!--<img src="'+large+'">--><pre>'+data+'</pre><div title="'+data+'">x</div><img src="data:,">',
  ];
  let count=0;
  const result = replaceInlineImages(input.join("\n"),bytes=>{ count++; assert.ok(bytes.length); return url; });
  assert.equal(count,9);
  assert.equal(result,input.map((s,i)=>i===5?s:s.replaceAll(data,url).replaceAll(large,url).replaceAll(svg,url)).join("\n"));
  assert.equal(replaceInlineImages(result,()=>assert.fail()),result);
});

async function fixture(t,split) {
  const root=await mkdtemp(path.join(os.tmpdir(),"ps-migrate-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=path.join(root,"workspace.sqlite");
  const db=new DatabaseSync(file);
  db.exec(`CREATE TABLE config(k TEXT PRIMARY KEY,v TEXT);
    INSERT INTO config VALUES('image_resource_key','fixture');
    CREATE TABLE state(id INTEGER PRIMARY KEY,revision INTEGER,body TEXT);
    CREATE TABLE chat_images(id TEXT PRIMARY KEY,title TEXT,mime TEXT,bytes BLOB NOT NULL);
    CREATE TABLE chat_attachments(id TEXT PRIMARY KEY,title TEXT,bytes BLOB);
    CREATE TABLE shares(token TEXT PRIMARY KEY,html TEXT,prd TEXT,revision INTEGER);
    CREATE TABLE pending_deliveries(run TEXT PRIMARY KEY,content TEXT);`);
  const docs=[
    {id:"d",type:split?"文档":"需求文档",html:old,externalReviews:[{base:old,proposed:old+"!"}]},
    {id:"h",type:split?"交互 HTML":"HTML",html:"<html>"+old+"</html>",outputs:[{version:1,prd:old,html:old}]},
    {id:"s",type:"表格",workbook:{sheets:[{text:old}]}},
  ];
  const body = {chats:[{id:"chat",messages:[{q:old}]}],folders:[],docs};
  if(split) {
    db.exec("CREATE TABLE workspace_records(collection TEXT,id TEXT,body TEXT,PRIMARY KEY(collection,id))");
    for (const [group,items] of Object.entries(body)) {
      for (const item of items) db.prepare("INSERT INTO workspace_records VALUES(?,?,?)").run(group,item.id,JSON.stringify(item));
      body[group]=items.map(item=>item.id);
    }
    body.storage="records-v1";
  }
  db.prepare("INSERT INTO state VALUES(1,7,?)").run(JSON.stringify(body));
  db.prepare("INSERT INTO chat_images VALUES('img','shot.png','image/png',?)").run(png);
  db.prepare("INSERT INTO chat_attachments VALUES('pdf','brief.pdf',?)").run(Buffer.from(old));
  db.prepare("INSERT INTO shares VALUES('test',?,?,3)").run(old,old);
  db.prepare("INSERT INTO pending_deliveries VALUES('run',?)").run(JSON.stringify({files:[docs[0]],changes:[{html:old,base:{html:old}}]}));
  db.close();
  await mkdir(path.join(root,"resources"));
  await writeFile(path.join(root,"resources",name),png);
  return {root,file};
}

for (const split of [false,true]) test("media migration preserves " + (split?"split":"legacy") + " data and is idempotent",async t=>{
  const {root,file}=await fixture(t,split);
  const before=await readFile(file);
  const check=await migrateMedia(root,origin);
  assert.equal(check.documents,1);
  assert.equal(check.html,1);
  assert.equal(check.references,13);
  assert.equal(check.attachments,1);
  assert.equal(check.unique,1);
  assert.deepEqual(before,await readFile(file));
  assert.deepEqual(await readdir(path.join(root,"resources")),[name]);
  const result=await migrateMedia(root,origin,true);
  const backup=new DatabaseSync(result.backup,{readOnly:true});
  assert.equal(backup.prepare('SELECT revision FROM state').get().revision,7);
  backup.close();
  assert.equal(result.references,check.references);
  assert.deepEqual(await readFile(path.join(root,"resources","images",name)),png);
  await migrateMedia(root,origin,true).then(r=>{assert.equal(r.references,0);assert.equal(r.attachments,0);});
  const db=new DatabaseSync(file);
  const row=db.prepare("SELECT * FROM state").get();
  assert.equal(row.revision,8);
  const state=JSON.parse(row.body);
  const read=(key,i)=>split?JSON.parse(db.prepare("SELECT body FROM workspace_records WHERE collection=? AND id=?").get(key,state[key][i]).body):state[key][i];
  assert.equal(read("docs",0).html,linked);
  assert.equal(read("docs",0).externalReviews[0].proposed,linked+"!");
  assert.equal(read("docs",1).outputs[0].html,linked);
  assert.equal(read("docs",2).workbook.sheets[0].text,old);
  assert.equal(read("chats",0).messages[0].q,old);
  assert.equal(db.prepare("SELECT prd FROM shares").get().prd,linked);
  assert.equal(JSON.parse(db.prepare("SELECT content FROM pending_deliveries").get().content).changes[0].base.html,linked);
  assert.equal(db.prepare("SELECT resource_name FROM chat_images").get().resource_name,name);
  assert.equal(db.prepare("SELECT length(bytes) n FROM chat_images").get().n,0);
  assert.equal(Buffer.from(db.prepare("SELECT bytes FROM chat_attachments").get().bytes).toString(),old);
  db.close();
});

test("a damaged resource aborts the migration without changing any references",async t=>{
  const {root,file}=await fixture(t,false);
  await writeFile(path.join(root,"resources",name),"bad");
  await assert.rejects(migrateMedia(root,origin,true),/does not match/);
  const db=new DatabaseSync(file);
  const {body,revision}=db.prepare("SELECT body,revision FROM state").get();
  assert.equal(JSON.parse(body).docs[0].html,old);
  assert.equal(revision,7);
  assert.equal(db.prepare("SELECT length(bytes) n FROM chat_images").get().n,png.length);
  db.close();
});
