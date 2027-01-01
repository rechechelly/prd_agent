import assert from "node:assert/strict";
import http from "node:http";
import {randomUUID} from "node:crypto";

export const call = (name,args) => ({name,args});
const title = "Course list";
export const example = () => ({id:randomUUID(),title,type:"交互 HTML",html:"<main>Courses <button>Add</button></main>"});
export const sessionFor = file => ({id:randomUUID(),sourceId:file.id,messages:[]});
export const local = id => "files/"+id+".html";
export const edit = (id,oldText,newText) => call("edit",{path:local(id),edits:[{oldText,newText}]});
export const commit = (id,final_answer) => call("commit_online_file",{id,final_answer});
export const plain = content => typeof content === "string" ? content : content.map(c=>c.text || "").join("");
export const toolResults = messages => messages.filter(m=>m.role==="tool").map(m=>plain(m.content));

export async function provider(t, step) {
  const requests = [], failures = [];
  const server = http.createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString());
    const index = requests.push(request)-1;
    let result;
    try {
      if (index >= 30) throw Error("Unexpected retry loop");
      result = await step(request,index);
      assert.ok(result,"No model response for step " + index);
    } catch (error) { failures.push(error); result = "Test stopped."; }
    const tools = typeof result !== "string";
    const content = tools ? {tool_calls:[{index:0,type:"function",id:"call_"+index,function:{name:result.name,arguments:JSON.stringify(result.args)}}]} : {content:result};
    res.writeHead(200,{"content-type":"text/event-stream"});
    for (const [delta,finish_reason] of [[{role:"assistant",...content},null],[{},tools?"tool_calls":"stop"]]) {
      res.write("data: " + JSON.stringify({id:"msg_"+index,model:"test-model",object:"chat.completion.chunk",
        created:Math.floor(Date.now()/1000),choices:[{index:0,delta,finish_reason}]}) + "\n\n");
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve,reject)=>server.once("error",reject).listen(0,"127.0.0.1",resolve));
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(r=>server.close(r));
    if (failures.length) throw failures[0];
  });
  return {requests, config:{base:"http://127.0.0.1:"+server.address().port+"/v1",name:"fixture",model:"test-model",secret:"local"}};
}
