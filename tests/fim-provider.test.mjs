import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(),"paper-fim-provider-"));
process.env.XUYE_DATA = directory;
process.env.XUYE_PASSWORD = "test-fixture";
const { db, seal, set } = await import("../server/storage.mjs");
after(async () => {
  db.close();
  await rm(directory,{recursive:true,force:true});
});

// Seed the pre-FIM schema, including a previous completion selection pointing
// to a chat model. The migration must not send a chat credential to a new URL.
db.exec("CREATE TABLE providers(id TEXT PRIMARY KEY,name TEXT NOT NULL,base TEXT NOT NULL,secret TEXT NOT NULL);" +
  "CREATE TABLE provider_models(id TEXT PRIMARY KEY,provider_id TEXT NOT NULL,model TEXT NOT NULL,UNIQUE(provider_id,model));");
db.prepare("INSERT INTO providers VALUES(?,?,?,?)").run("old","Chat","https://model.invalid/v1",seal("old-fixture"));
db.prepare("INSERT INTO provider_models VALUES(?,?,?)").run("ch","old","shared");
set("agentModel","ch");
set("completionModel","ch");
const { profiles, saveProvider, selectModel, modelConfig, deleteProvider, providerConnection } =
  await import("../server/models/providers.mjs");
const { fillMiddle } = await import("../server/models/fim.mjs");
const { modelRoute } = await import("../server/models/routes.mjs");

test("migration isolates legacy chat keys, two FIM bases and their same-named models", async () => {
  assert.deepEqual(profiles().selections,{agent:"ch",completion:null});
  assert.deepEqual(profiles().fimProviders,[]);
  assert.throws(()=>modelConfig("completion"),/FIM/);
  assert.throws(()=>modelConfig("completion","ch"),{status:409});
  assert.throws(()=>selectModel("ch","completion"),{status:409});
  assert.throws(()=>providerConnection({kind:"fim",id:"old"}),{status:409});
  const input = {kind:"fim",name:"First",base:"https://model.invalid/v1/completions/",apiKey:"first-fixture",
    models:["shared","extra","shared"]};
  const first = saveProvider(input);
  assert.equal(first.providers.length,1);
  assert.equal(first.fimProviders.length,1);
  const provider = first.fimProviders[0];
  assert.equal(provider.base,"https://model.invalid/v1");
  assert.equal(provider.models.length,2);
  assert.equal(modelConfig("completion").secret,"first-fixture");
  assert.equal(modelConfig("agent").secret,"old-fixture");
  assert.equal(first.selections.completion,provider.models[0].id);
  assert.doesNotMatch(JSON.stringify(first),/fixture/);
  assert.throws(()=>selectModel(provider.models[0].id,"agent"),{status:409});
  assert.throws(()=>deleteProvider(provider.id),{status:409});
  assert.throws(()=>saveProvider({...input,id:provider.id,apiKey:"",base:"https://second.invalid/v1"}),/API Key/);
  assert.throws(()=>saveProvider({...input,id:"old"}),{status:409});
  const second = saveProvider({...input,name:"Second",base:"https://second.invalid/beta",apiKey:"second-fixture"});
  assert.equal(second.fimProviders.length,2);
  const other = second.fimProviders.find(p=>p.name==="Second");
  selectModel(other.models[0].id,"completion");
  assert.equal(modelConfig("completion").secret,"second-fixture");
  const switched = selectModel(provider.models[1].id,"completion");
  assert.equal(switched.selections.agent,"ch");
  assert.equal(modelConfig("completion").model,"extra");
  assert.equal(modelConfig("completion").base,provider.base);
  saveProvider({...input,apiKey:"",id:provider.id,name:"Renamed",models:["extra"]});
  assert.equal(modelConfig("completion").secret,"first-fixture");
  assert.equal(modelConfig("completion").modelId,provider.models[1].id);
  await import("../server/models/providers.mjs?restart");
  assert.equal(modelConfig("completion").model,"extra");
  deleteProvider(provider.id,"fim");
  assert.equal(modelConfig("completion").base,other.base);
  deleteProvider(other.id,"fim");
  assert.deepEqual(profiles().selections,{agent:"ch",completion:null});
});

const config = {base:"https://fim.invalid/beta",model:"flash",secret:"test-credential"};
const request = {prompt:"function add(a,b) { return ",suffix:"; }",temperature:0.2,max_tokens:40,stop:["\n"]};
test("FIM proxy forwards only allowed fields and preserves whitespace, suffix, stop and finish state", async t=>{
  let calls=0;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    calls++;
    assert.equal(url,config.base+"/completions");
    assert.equal(options.method,"POST");
    assert.equal(options.redirect,"error");
    assert.equal(options.headers.authorization,"Bearer "+config.secret);
    assert.deepEqual(JSON.parse(options.body),{...request,model:"flash",stream:false});
    return Response.json({choices:[{text:" a+b ",finish_reason:"length"}]});
  });
  const result = await fillMiddle(config,{...request,model:"override",secret:"foreign",base:"https://other.invalid/",
    doc:"doc",apiKey:"outbound",tools:["test"],messages:["test"],stream:true});
  assert.deepEqual(result,{text:" a+b ",truncated:true});
  for (const bad of [{prompt:""},{prompt:"x".repeat(49000)},{suffix:[]},{max_tokens:0},
    {max_tokens:4097},{stop:"\n"},{stop:[""]},{temperature:5}])
    await assert.rejects(fillMiddle(config,{...request,...bad}),{status:400});
  assert.equal(calls,1);
});

test("FIM connection test uses the native endpoint and never falls back to chat",async t=>{
  const calls=[];
  let response = {choices:[{text:"a+b"}]};
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    calls.push([url,JSON.parse(options.body)]);
    return Response.json(response);
  });
  const check = ()=>modelRoute("/api/providers/test","POST",async()=>({...config,kind:"fim",apiKey:config.secret}));
  assert.match((await check()).message,/flash/);
  for (const choice of [{message:{content:"fallback"}},{text:""},{text:"filtered",finish_reason:"content_filter"}]) {
    response={choices:[choice]};
    await assert.rejects(check(),{status:502});
  }
  assert.equal(calls.length,4);
  for (const [url,body] of calls) {
    assert.equal(url,config.base+"/completions");
    assert.ok(body.prompt && body.suffix);
    assert.equal(body.messages,undefined);
    assert.equal(body.tools,undefined);
  }
});

test("provider errors are redacted and cancellation reaches the upstream signal",async t=>{
  const abort = new AbortController();
  let status = 401;
  t.mock.method(globalThis,"fetch",async(url,{signal})=>{
    if (!abort.signal.aborted) return Response.json({error:config.secret},{status});
    signal.throwIfAborted();
  });
  await assert.rejects(fillMiddle(config,request),e=>e.status===502 && /401/.test(e.message) && !e.message.includes(config.secret));
  status = 429;
  await assert.rejects(fillMiddle(config,request),/429/);
  status = 500;
  await assert.rejects(fillMiddle(config,request),/暂时不可用/);
  abort.abort();
  await assert.rejects(fillMiddle(config,request,abort.signal),{name:"AbortError"});
});

test("DeepSeek lists models on the primary path while compatible endpoints keep their own prefix",async t=>{
  const urls = [];
  t.mock.method(globalThis,"fetch",async url=>{
    urls.push(url);
    return Response.json({data:[{id:"flash"}]});
  });
  for (const base of ["https://api.deepseek.com/beta/completions","https://other.invalid/beta"]) {
    const result = await modelRoute("/api/providers/discover","POST",async()=>({kind:"fim",base,apiKey:"fixture"}));
    assert.deepEqual(result.models,["flash"]);
  }
  assert.deepEqual(urls,["https://api.deepseek.com/models","https://other.invalid/beta/models"]);
});
