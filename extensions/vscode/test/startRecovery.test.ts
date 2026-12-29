import {expect,it,vi} from "vitest";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ChatController} from "@assistant/core";
import type {ChatEvent,ProviderProfile} from "@assistant/protocol";
import {HostBridge} from "../src/hostBridge";
import {HistoryStore,ProfileStore,projectKey} from "../src/storage";

it("records rejected starts and accepted post-commit Core failure, and rejects stale regeneration",async()=>{
  const root=await mkdtemp(join(tmpdir(),"df-start-recovery-"));
  const metadata=new Map<string,unknown>();
  const store=new ProfileStore({get:key=>metadata.get(key),update:async(k,v)=>{metadata.set(k,v);}},
    {get:async()=>undefined,store:async()=>{},delete:async()=>{}});
  const history=new HistoryStore(root,projectKey(["file:///fixture"]));
  const events:ChatEvent[]=[];
  const host=new HostBridge(store,history,()=>null,async()=>{},event=>events.push(event));
  const spy=vi.spyOn(ChatController.prototype,"start").mockImplementation(()=>{throw Error("fixture Core failed before dispatch");});
  let n=0;const req=(method:string,payload:unknown={})=>host.handle({version:1,id:`e${++n}`,method,payload});
  try{
    const profile:ProviderProfile={id:"p",name:"fixture",protocol:"openai-chat",baseUrl:"http://127.0.0.1:1/v1",modelId:"fixture",maxOutputTokens:20,timeoutMs:1000,proxyMode:"direct"};
    await store.save(profile);const s=await history.create();
    const start={requestId:"bad",sessionId:s.id,profileId:"unknown",userMessageId:"u",prompt:"fixture"};
    expect(await req("chat.start",start)).toMatchObject({ok:false});
    expect(await req("chat.status",{requestId:"bad",sessionId:s.id})).toMatchObject({ok:true,result:{status:"rejected"}});
    expect((await history.load(s.id)).messages).toEqual([]);
    expect(await req("chat.start",{...start,profileId:"p",requestId:"accepted"})).toMatchObject({ok:true,result:{accepted:true}});
    expect(await req("chat.status",{requestId:"accepted",sessionId:s.id})).toMatchObject({ok:true,result:{status:"accepted",terminal:{type:"error"}}});
    expect(events).toEqual([expect.objectContaining({type:"error",requestId:"accepted"})]);
    const committed=(await history.load(s.id)).messages;expect(committed).toEqual([{id:"u",role:"user",content:"fixture"}]);
    await history.commitMessages(s.id,committed,[...committed,{id:"a",role:"assistant",content:"prior"}]);
    expect(await req("chat.regenerate",{requestId:"stale",sessionId:s.id,profileId:"p",userMessageId:"stale-user"})).toMatchObject({ok:false});
    expect((await history.load(s.id)).messages.at(-1)?.content).toBe("prior");
    expect(await req("chat.regenerate",{requestId:"stale-answer",sessionId:s.id,profileId:"p",userMessageId:"u",assistantMessageId:"older-assistant"})).toMatchObject({ok:false,error:"HISTORY_CONFLICT"});
    expect((await history.load(s.id)).messages.at(-1)?.id).toBe("a");
    expect(await req("chat.status",{requestId:"accepted",sessionId:"other-session"})).toMatchObject({ok:true,result:{status:"unknown"}});
    expect(await req("chat.start",{...start,profileId:"p",requestId:"accepted"})).toMatchObject({ok:false});
    expect(spy).toHaveBeenCalledTimes(1);
  }finally{spy.mockRestore();host.dispose();await rm(root,{recursive:true,force:true});}
});
