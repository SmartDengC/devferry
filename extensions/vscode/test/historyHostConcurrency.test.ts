import {afterEach,describe,expect,it} from "vitest";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createServer,type ServerResponse} from "node:http";
import type {ChatEvent,ProviderProfile} from "@assistant/protocol";
import {HistoryStore,ProfileStore,projectKey} from "../src/storage";
import {HostBridge} from "../src/hostBridge";

const dirs:string[]=[];
afterEach(async()=>{for(const dir of dirs.splice(0))await rm(dir,{recursive:true,force:true});});
const waitFor=async(predicate:()=>boolean)=>{for(let i=0;i<150;i++){if(predicate())return;await new Promise(r=>setTimeout(r,20));}throw Error("Missing event");};

describe("two hosts sharing project history",()=>{
  it("rejects concurrent start, preserves the other window's rename and never resurrects deletion",async()=>{
    const root=await mkdtemp(join(tmpdir(),"df-history-host-race-"));dirs.push(root);
    const responses=new Map<string,ServerResponse>();
    const server=createServer(async(req,res)=>{
      let raw="";for await(const chunk of req)raw+=chunk;
      const prompt=JSON.parse(raw).messages.at(-1).content;
      res.writeHead(200,{"content-type":"text/event-stream"});
      res.write('data: {"choices":[{"delta":{"content":"answer"}}]}\n\n');responses.set(prompt,res);
    });
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const profiles=new Map<string,unknown>();
    const store=new ProfileStore({get:key=>profiles.get(key),update:async(k,v)=>{profiles.set(k,v);}}, {get:async()=>undefined,store:async()=>{},delete:async()=>{}});
    const profile:ProviderProfile={id:"p",name:"fixture",protocol:"openai-chat",baseUrl:"http://127.0.0.1:"+(server.address() as any).port,modelId:"test",maxOutputTokens:20,timeoutMs:6000,proxyMode:"direct"};
    await store.save(profile);
    const history=()=>new HistoryStore(root,projectKey(["file:///same-project"]));
    const hostFixture=()=>{
      const events:ChatEvent[]=[];let i=0;
      const bridge=new HostBridge(store,history(),()=>null,async()=>{},e=>events.push(e));
      const request=(method:string,payload:unknown={})=>bridge.handle({version:1,id:`req-${++i}`,method,payload});
      return {bridge,events,request};
    };
    const a=hostFixture(),b=hostFixture(),s=await history().create();
    const start=(requestId:string,userMessageId:string,prompt:string)=>({requestId,userMessageId,prompt,sessionId:s.id,profileId:"p"});
    const complete=(prompt:string)=>responses.get(prompt)!.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    try{
      expect(await a.request("chat.start",start("r1","u1","first"))).toMatchObject({ok:true});
      await waitFor(()=>a.events.some(e=>e.type==="delta"&&e.requestId==="r1"));
      expect(await b.request("chat.start",start("r2","u2","blocked"))).toMatchObject({ok:false,error:"HISTORY_BUSY"});
      expect(responses.has("blocked")).toBe(false);
      expect(await b.request("chat.rename",{sessionId:s.id,title:"Other window title"})).toMatchObject({ok:true});
      complete("first");await waitFor(()=>a.events.some(e=>e.type==="done"&&e.requestId==="r1"));
      const saved=await history().load(s.id);
      expect(saved.title).toBe("Other window title");
      expect(saved.messages.map(m=>m.content)).toEqual(["first","answer"]);
      expect(await b.request("chat.start",start("r3","u3","second"))).toMatchObject({ok:true});
      await waitFor(()=>b.events.some(e=>e.type==="delta"&&e.requestId==="r3"));
      expect(await a.request("chat.delete",{sessionId:s.id})).toMatchObject({ok:true});
      complete("second");await waitFor(()=>b.events.some(e=>e.type==="error"&&e.requestId==="r3"));
      expect(b.events.find(e=>e.type==="error"&&e.requestId==="r3")).toMatchObject({message:"History changed in another window; reload session"});
      expect(await history().list()).toEqual([]);
    }finally{
      a.bridge.dispose();b.bridge.dispose();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    }
  },15000);
});
