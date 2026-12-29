import {describe,it,expect} from "vitest";
import {PassThrough} from "node:stream";
import {createServer} from "node:http";
import {serveIpc} from "../src/ipc/server";
const hello={version:1,id:"hello",type:"hello"};
const frame=(id:string,method:string,payload:unknown)=>({version:1,id,method,payload});
const tick=()=>new Promise(r=>setTimeout(r,10));
async function until(fn:()=>boolean){for(let i=0;i<100;i++){if(fn())return;await tick();}throw Error("IPC timeout");}
function fixture(){
  const input=new PassThrough(),output=new PassThrough(),messages:any[]=[];
  output.on("data",c=>{messages.push(...String(c).trim().split("\n").map(JSON.parse));});
  const close=serveIpc(input,output);
  const send=(msg:unknown)=>input.write(JSON.stringify(msg)+"\n");
  return {input,output,messages,send,close};
}
describe("private stdio v1",()=>{
  it("accepts fragmented hello and multiple JSON lines, ignores wrong version, invalid or oversized frames",async()=>{
    const f=fixture();f.input.write('{"version":2,"id":"bad","type":"hello"}\n');
    f.input.write('{"version":1,"id":"hel');f.input.write('lo","type":"hello"}\r\nmalformed\n');
    f.input.write("x".repeat(2*1024*1024+1));f.input.write("\n");
    f.send(frame("bad-method","shell.exec",{}));
    await until(()=>f.messages.length===2);
    expect(f.messages[0]).toEqual({version:1,id:"hello",type:"ready"});
    expect(f.messages[1]).toMatchObject({id:"bad-method",ok:false});
    f.input.end();await tick();f.close();
  });
  it("requires hello, rejects invalid/duplicate requests, streams actual Core events and cancels",async()=>{
    const f=fixture();const requests:any[]=[];let slow=false;
    const server=createServer(async(req,res)=>{
      let body="";for await(const c of req)body+=c;requests.push({body:JSON.parse(body),key:req.headers.authorization});
      res.writeHead(200,{"content-type":"text/event-stream"});
      res.write('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n');
      if(!slow)res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const profile={id:"p",name:"fixture",protocol:"openai-chat",baseUrl:"http://127.0.0.1:"+(server.address() as any).port,modelId:"fixture",maxOutputTokens:16,timeoutMs:4000,proxyMode:"direct"};
    const p={requestId:"r",sessionId:"s",profile,messages:[{id:"u",role:"user",content:"你好"}],apiKey:""};
    try{
      f.send(frame("pre","chat.start",p));f.send(hello);
      f.send(frame("invalid","chat.start",{...p,extra:"x"}));
      f.send(frame("keyed","chat.start",{...p,requestId:"keyed",sessionId:"keyed",apiKey:"synthetic-key"}));
      const keyedTerminal=()=>f.messages.find(m=>m.payload?.requestId==="keyed"&&
        ["done","error","canceled"].includes(m.payload.type))?.payload;
      await until(()=>Boolean(keyedTerminal()));
      expect(keyedTerminal()).toMatchObject({type:"error",category:"auth"});
      expect(requests).toHaveLength(0);
      f.send(frame("start","chat.start",p));f.send(frame("duplicate","chat.start",p));
      await until(()=>f.messages.some(m=>m.payload?.type==="done"));
      expect(f.messages.find(m=>m.id==="pre").ok).toBe(false);
      expect(f.messages.find(m=>m.id==="invalid").ok).toBe(false);
      expect(f.messages.find(m=>m.id==="duplicate").ok).toBe(false);
      expect(f.messages.find(m=>m.id==="start").ok).toBe(true);
      expect(f.messages.find(m=>m.payload?.type==="delta").payload.text).toBe("你好");
      expect(requests[0].key).toBeUndefined();
      slow=true;f.send(frame("start2","chat.start",{...p,requestId:"r2"}));
      await until(()=>f.messages.some(m=>m.payload?.requestId==="r2"&&m.payload.type==="delta"));
      f.send(frame("cancel","chat.cancel",{requestId:"r2",sessionId:"s"}));
      await until(()=>f.messages.some(m=>m.payload?.requestId==="r2"&&m.payload.type==="canceled"));
      expect(f.messages.filter(m=>m.payload?.requestId==="r2"&&["done","error","canceled"].includes(m.payload.type))).toHaveLength(1);
      expect(JSON.stringify(f.messages)).not.toContain("synthetic-key");
      f.input.end();await tick();
    }finally{f.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
  });
});
