import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { ChatEvent, PrivateChatRequest, ProviderProtocol } from "@assistant/protocol";
import { ChatController } from "../src/session/chatController";
import { buildMessages, finalizeHistory, regenerateHistory } from "../src/session/history";
import { validateProfile } from "../src/provider/endpoint";
import { mockServer } from "./helpers/mockServer";

const fixtures={
  "openai-chat":readFileSync(new URL("../../../tests/fixtures/openai/chat.sse",import.meta.url),"utf8"),
  "anthropic-messages":readFileSync(new URL("../../../tests/fixtures/anthropic/chat.sse",import.meta.url),"utf8")
};
const request=(id:string,sessionId="session",protocol:ProviderProtocol="openai-chat",baseUrl="http://127.0.0.1:1"):PrivateChatRequest=>({
  requestId:id,sessionId,apiKey:"fake-key",profile:validateProfile({id:"local",name:"Local",protocol,baseUrl,modelId:"mock"}),
  messages:buildMessages([],"你好")
});
const def=()=>{let resolve!:()=>void; const promise=new Promise<void>(r=>{resolve=r});return {promise,resolve};};
const identities=(r:PrivateChatRequest)=>({requestId:r.requestId,sessionId:r.sessionId});

describe("committed chat history",()=>{
  it.each(["openai-chat","anthropic-messages"] as const)("sends a completed second turn over %s",async protocol=>{
    const bodies:Array<Record<string,unknown>>=[];
    const m=await mockServer(async(req,res)=>{
      let input="";for await(const chunk of req)input+=chunk; bodies.push(JSON.parse(input));
      res.writeHead(200,{"content-type":"text/event-stream"});res.end(fixtures[protocol]);
    });
    try {
      const controller=new ChatController();
      const first=request("r1","session",protocol,m.url.href);
      const ev:ChatEvent[]=[];await controller.start(first,e=>ev.push(e));
      const history=finalizeHistory(first.messages,ev);
      expect(history.map(({role,content})=>({role,content}))).toEqual([{role:"user",content:"你好"},{role:"assistant",content:"你好"}]);
      const second={...first,requestId:"r2",messages:buildMessages(history,"继续")};
      const next:ChatEvent[]=[];await controller.start(second,e=>next.push(e));
      expect(bodies[1]?.messages).toEqual([{role:"user",content:"你好"},{role:"assistant",content:"你好"},{role:"user",content:"继续"}]);
      expect(next.at(-1)).toMatchObject({type:"done"});
    } finally {await m.close();}
  });
  it("does not commit canceled/error partial text; regeneration retains only one last user",()=>{
    const r=request("r1");const common=identities(r);
    const partial:ChatEvent={...common,type:"delta",text:"partial"};
    for(const event of [{...common,type:"canceled"},{...common,type:"error",category:"network",message:"network",retryable:true}] as ChatEvent[]) {
      const next=finalizeHistory(r.messages,[partial,event]);
      expect(next).toEqual(r.messages);
      expect(regenerateHistory(next)).toEqual(r.messages);
      expect(buildMessages(next,"继续").map(m=>m.content)).toEqual(["你好","继续"]);
    }
    const complete=finalizeHistory(r.messages,[partial,{...common,type:"done",reason:"stop"}]);
    expect(complete.at(-1)?.content).toBe("partial");
    expect(regenerateHistory(complete)).toEqual(r.messages);
    expect(r.messages).toHaveLength(1);
  });
  it("explicit selection is added visibly in user content and is never implicit",()=>{
    const history=buildMessages([],"question");
    expect(history[0]?.content).toBe("question");
    const selected=buildMessages([],"explain",{path:"src/a.ts",text:"const a = 1;",language:"typescript"});
    expect(selected[0]?.role).toBe("user");
    expect(selected[0]?.content).toContain("src/a.ts");
    expect(selected[0]?.content).toContain("const a = 1;");
    expect(selected[0]?.content).toContain("explain");
  });
});

describe("session controller",()=>{
  it("rejects duplicates, cancels immediately, ignores late events, allows next request",async()=>{
    const firstDelta=def(),gate=def();
    const controller=new ChatController(()=>({
      async *stream(r) {
        if(r.requestId==="old"){
          yield {...identities(r),type:"delta",text:"first"};firstDelta.resolve();
          await gate.promise;
          // This adapter intentionally ignores cancellation, proving the controller guard.
          yield {...identities(r),type:"delta",text:"late"};
        } else yield {...identities(r),type:"delta",text:"new"};
        yield {...identities(r),type:"done",reason:"stop"};
      }
    }));
    const oldEvents:ChatEvent[]=[],newEvents:ChatEvent[]=[];
    const original=controller.start(request("old"),e=>oldEvents.push(e));
    await firstDelta.promise;
    try {
      await expect(controller.start(request("duplicate"),()=>{})).rejects.toThrow();
      await expect(controller.start(request("old","different"),()=>{})).rejects.toThrow();
      controller.cancel("old");controller.cancel("old");
      expect(oldEvents.map(e=>e.type)).toEqual(["delta","canceled"]);
      await controller.start(request("new"),e=>newEvents.push(e));
      expect(newEvents.map(e=>e.type)).toEqual(["delta","done"]);
    } finally {gate.resolve();await original;}
    expect(oldEvents.map(e=>e.type)).toEqual(["delta","canceled"]);
    expect(newEvents).not.toContainEqual(expect.objectContaining({text:"late"}));
  });
  it("emits a single safe terminal error for missing terminal or wrong identity",async()=>{
    for(const mode of ["eof","identity","exception"]){
      const controller=new ChatController(()=>({
        async *stream(r){
          if(mode==="identity")yield {...identities(r),sessionId:"wrong",type:"delta",text:"never"};
          if(mode==="exception")throw new Error("private fake-key");
        }
      }));
      const events:ChatEvent[]=[];await controller.start(request("r"),e=>events.push(e));
      expect(events).toEqual([expect.objectContaining({type:"error",requestId:"r",sessionId:"session"})]);
      expect(JSON.stringify(events)).not.toContain("fake-key");
      expect(JSON.stringify(events)).not.toContain("never");
    }
  });
});

it("cancel closes the actual provider stream and emits exactly one terminal event",async()=>{
  const disconnected=def(),firstDelta=def();
  const m=await mockServer((_req,res)=>{
    res.on("close",()=>disconnected.resolve());
    res.writeHead(200,{"content-type":"text/event-stream"});
    res.write("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"partial\"},\"finish_reason\":null}]}\n\n");
  });
  try {
    const controller=new ChatController();const events:ChatEvent[]=[];
    const task=controller.start(request("live","session","openai-chat",m.url.href),event=>{
      events.push(event);if(event.type==="delta")firstDelta.resolve();
    });
    await firstDelta.promise;
    controller.cancel("live");
    await task;await disconnected.promise;
    expect(events.map(e=>e.type)).toEqual(["delta","canceled"]);
  } finally {await m.close();}
});
