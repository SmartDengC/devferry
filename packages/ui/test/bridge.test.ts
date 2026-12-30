import { expect,it } from "vitest";
import { BridgeClient, type Transport } from "../src/bridge/client";
import { createMockHost } from "../src/bridge/mockHost";
import { MAX_CONTEXT_BYTES,MAX_CONTEXT_ITEMS,type RequestEnvelope,type SelectionContext,type SessionSnapshot } from "@assistant/protocol";
function harness(){
  let receive:(value:unknown)=>void=()=>{};
  const sent:RequestEnvelope[]=[];
  const transport:Transport={send:message=>{sent.push(message);},subscribe:listener=>{receive=listener;return()=>{receive=()=>{};};}};
  return {transport,sent,receive:(value:unknown)=>receive(value)};
}
it("correlates responses, only emits valid chat events and ignores unknown responses",async()=>{
  const h=harness();const bridge=new BridgeClient(h.transport,1000);
  const events:unknown[]=[];const unsubscribe=bridge.subscribe(event=>events.push(event));
  const p=bridge.request<string>("settings.list",{});
  const q=bridge.request<number>("chat.list",{});
  h.receive({version:2,id:h.sent[0].id,ok:true,result:"wrong"});
  h.receive({version:1,id:h.sent[1].id,ok:true,result:3});
  h.receive({version:1,id:h.sent[0].id,ok:true,result:"ok"});
  expect(await p).toBe("ok");expect(await q).toBe(3);
  h.receive({version:1,id:"e",method:"chat.event",payload:{type:"delta",requestId:"r",sessionId:"s",text:"你"}});
  h.receive({version:1,id:"e",method:"chat.event",payload:{type:"delta",requestId:"r",sessionId:"s",text:"bad",apiKey:"secret"}});
  expect(events).toHaveLength(1);unsubscribe();bridge.dispose();
});
it("rejects malformed commands, errors and disposed pending calls without exposing host error",async()=>{
  const h=harness();const bridge=new BridgeClient(h.transport,1000);
  await expect(bridge.request("shell.exec",{})).rejects.toThrow();
  const p=bridge.request("settings.test",{});h.receive({version:1,id:h.sent[0].id,ok:false,error:"private fake-key"});
  await expect(p).rejects.toThrow("Host request failed");
  const q=bridge.request("settings.list",{});bridge.dispose();
  await expect(q).rejects.toThrow("Bridge closed");
});

it("distinguishes a definitive host rejection from an unknown transport timeout",async()=>{
  const h=harness();const bridge=new BridgeClient(h.transport,15);
  const rejected=bridge.request("chat.start",{});h.receive({version:1,id:h.sent[0].id,ok:false,error:"private fixture"});
  await expect(rejected).rejects.toMatchObject({kind:"rejected",message:"Host request failed"});
  await expect(bridge.request("chat.start",{})).rejects.toMatchObject({kind:"unknown"});
  bridge.dispose();
});

it("mock host shares attachment limits and preserves context across rejected sends",async()=>{
  let captured:SelectionContext[]=[];
  const host=createMockHost({captureContext:()=>captured});
  const bridge=new BridgeClient(host.transport,1000);
  try{
    const {id:sessionId}=await bridge.request<SessionSnapshot>("chat.new");
    const first={path:"中文.ts",text:"中".repeat(24_000)};
    const second={...first,path:"更多.ts"};
    function attach(items:SelectionContext[]){
      captured=items;
      return bridge.request("context.attach",{sessionId,source:"shortcut"});
    }
    await expect(attach([first,first])).resolves.toEqual({contexts:[first],added:true});
    expect(JSON.stringify([first,second]).length).toBeLessThan(MAX_CONTEXT_BYTES);
    await expect(attach([second])).rejects.toThrow("CONTEXT_LIMIT");
    await expect(attach(Array.from({length:MAX_CONTEXT_ITEMS},(_,i)=>({path:`f${i}`,text:"code"}))))
      .rejects.toThrow("CONTEXT_LIMIT");
    const start={sessionId,requestId:"r",userMessageId:"m",prompt:"解释",profileId:"mock-openai"};
    await expect(bridge.request("chat.start",start)).rejects.toMatchObject({kind:"rejected"});
    await expect(bridge.request("chat.start",{...start,contexts:[second]})).rejects.toMatchObject({kind:"rejected"});
    await expect(attach([])).resolves.toEqual({contexts:[first],added:false});
    await expect(bridge.request("chat.load",{sessionId})).resolves.toMatchObject({messages:[]});
    await bridge.request("context.clear");
    await expect(attach([])).resolves.toEqual({contexts:[],added:false});
    await expect(bridge.request("chat.start",start)).resolves.toEqual({accepted:true});
  }finally{bridge.dispose();host.dispose();}
});
