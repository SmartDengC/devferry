import {describe,it,expect,afterEach} from "vitest";
import {mkdtemp,rm,readFile,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createServer} from "node:http";
import {MAX_CONTEXT_BYTES,MAX_CONTEXT_ITEMS,type ChatEvent,type ProviderProfile,type ResponseEnvelope,type SelectionContext} from "@assistant/protocol";
import {ProfileStore,HistoryStore,projectKey} from "../src/storage";
import {HostBridge} from "../src/hostBridge";
import {renderChatHtml} from "../src/chatViewHtml";

const dirs:string[]=[];
afterEach(async()=>{for(const d of dirs.splice(0))await rm(d,{recursive:true,force:true});});
const profile:ProviderProfile={id:"p1",name:"test",protocol:"openai-chat",baseUrl:"https://example.test/v1",modelId:"test",maxOutputTokens:20,timeoutMs:1000,proxyMode:"direct"};
async function fixture(){
  const base=await mkdtemp(join(tmpdir(),"df-host-"));dirs.push(base);
  const values=new Map<string,unknown>(),keys=new Map<string,string>();
  const store=new ProfileStore({get:(key)=>values.get(key),update:async(k,v)=>{values.set(k,v);}},{
    get:async k=>keys.get(k),store:async(k,v)=>{keys.set(k,v);},delete:async k=>{keys.delete(k);}
  });
  const history=new HistoryStore(base,projectKey(["file:///project-a"]));
  const events:ChatEvent[]=[];let clipboard="";
  const selection={path:"src/a.ts",text:"const a=1;",language:"typescript"};
  const host=new HostBridge(store,history,()=>selection,async t=>{clipboard=t;},event=>events.push(event));
  let n=0;
  async function req(method:string,payload:unknown={},id=String(++n)):Promise<ResponseEnvelope>{
    return host.handle({version:1,id,method,payload});
  }
  async function ok<T=any>(method:string,payload:unknown={}):Promise<T>{
    const r=await req(method,payload);expect(r.ok).toBe(true);if(!r.ok)throw Error(r.error);return r.result as T;
  }
  return {...{base,values,keys,store,history,events,host,selection,req,ok},clipboard:()=>clipboard};
}
async function waitFor(predicate:()=>boolean){for(let i=0;i<100;i++){if(predicate())return;await new Promise(r=>setTimeout(r,20));}throw Error("event timeout");}
describe("P3 host",()=>{
  it("stores key only in secret storage, updates and deletes, no raw key in response",async()=>{
    const f=await fixture();const saved=await f.ok("settings.save",{profile,apiKey:"fixture-secret"});
    expect(saved.hasKey).toBe(true);expect(JSON.stringify(saved)).not.toContain("fixture-secret");
    expect(JSON.stringify([...f.values])).not.toContain("fixture-secret");expect([...f.keys.values()]).toEqual(["fixture-secret"]);
    const insecure={...profile,baseUrl:"http://127.0.0.1:1"};
    expect(await f.req("settings.save",{profile:insecure,apiKey:"other-secret"})).toMatchObject({ok:false,error:"KEY_REQUIRES_HTTPS"});
    expect(await f.req("settings.save",{profile:insecure})).toMatchObject({ok:false,error:"KEY_REQUIRES_HTTPS"});
    const metadataKey=[...f.values.keys()][0];
    f.values.set(metadataKey,[insecure]); // An existing HTTP profile can still have a key from prior releases.
    expect(await f.req("settings.test",{id:profile.id})).toMatchObject({ok:false,error:"KEY_REQUIRES_HTTPS"});
    const allowed={...insecure,allowInsecureHttpKey:true};
    expect(await f.ok("settings.save",{profile:allowed,apiKey:"http-secret"})).toMatchObject({baseUrl:insecure.baseUrl,allowInsecureHttpKey:true,hasKey:true});
    expect([...f.keys.values()]).toEqual(["http-secret"]);
    expect(await f.ok("settings.list")).toEqual([{...allowed,hasKey:true}]);
    f.values.set(metadataKey,[profile]);
    await f.ok("settings.save",{profile,apiKey:"fixture-secret"});
    await f.ok("settings.save",{profile:{...profile,name:"renamed"}});expect([...f.keys.values()]).toEqual(["fixture-secret"]);
    expect((await f.req("settings.save",{profile:{...profile,baseUrl:"https://other.test"}})).ok).toBe(false);
    await f.ok("settings.save",{profile,apiKey:"new-secret"});expect([...f.keys.values()]).toEqual(["new-secret"]);
    await f.ok("settings.delete",{id:profile.id});expect(f.keys.size).toBe(0);expect(await f.ok("settings.list")).toEqual([]);
  });
  it("rejects unknown methods, extra fields, unknown profiles, duplicates and large envelopes",async()=>{
    const f=await fixture();
    for(const [method,payload] of [["shell.exec",{}],["settings.list",{apiKey:"bad"}],["settings.test",{id:"unknown"}],["chat.load",{sessionId:"../outside"}],["clipboard.copy",{text:"x".repeat(2100000)}]] as const)
      expect((await f.req(method,payload)).ok).toBe(false);
    expect((await f.req("settings.list",{},"unique")).ok).toBe(true);
    expect((await f.req("settings.list",{},"unique")).ok).toBe(false);
    expect(await f.ok("context.getSelection")).toEqual(f.selection);
    await f.ok("clipboard.copy",{text:"explicit"});expect(f.clipboard()).toBe("explicit");
  });
  it("isolates project history, survives a new store instance, refuses corrupt JSON",async()=>{
    const f=await fixture();const s=await f.ok("chat.new");
    expect(await new HistoryStore(f.base,projectKey(["file:///project-a"])).load(s.id)).toEqual(s);
    const other=new HistoryStore(f.base,projectKey(["file:///project-b"]));expect(await other.list()).toEqual([]);
    await expect(other.load(s.id)).rejects.toThrow();
    await writeFile(f.history.file,"broken");
    await expect(f.history.list()).rejects.toThrow();
    expect(await readFile(f.history.file,"utf8")).toBe("broken");
    expect(await f.req("chat.list")).toMatchObject({ok:false,error:"HISTORY_DAMAGED"});
  });
  it("renames any session, preserves order and messages, and reloads the title",async()=>{
    const f=await fixture(),first=await f.ok("chat.new"),second=await f.ok("chat.new");
    const messages=[{id:"m",role:"user" as const,content:"original"}];
    await f.history.commitMessages(first.id,[],messages);
    expect(await f.ok("chat.rename",{sessionId:second.id,title:"  Renamed  "})).toEqual({id:second.id,title:"Renamed"});
    expect(await f.ok("chat.list")).toEqual([{id:first.id,title:first.title},{id:second.id,title:"Renamed"}]);
    const reloaded=new HistoryStore(f.base,projectKey(["file:///project-a"]));
    expect(await reloaded.load(second.id)).toEqual({...second,title:"Renamed"});
    expect((await reloaded.load(first.id)).messages).toEqual(messages);
    for(const payload of [{sessionId:second.id,title:" "},{sessionId:second.id,title:"x".repeat(101)},{sessionId:"unknown",title:"Title"}]){
      expect((await f.req("chat.rename",payload)).ok).toBe(false);
    }
  });
  it("returns no selection when the active editor has none",async()=>{
    const f=await fixture();
    const host=new HostBridge(f.store,f.history,()=>null,async()=>{},()=>{});
    expect(await host.handle({version:1,id:"selection",method:"context.getSelection",payload:{}})).toMatchObject({ok:true,result:null});
    host.dispose();
  });
  it("uses the captured shortcut selection after the editor has lost focus",async()=>{
    const f=await fixture();
    let captured:typeof f.selection|null=f.selection;
    const host=new HostBridge(f.store,f.history,()=>null,async()=>{},()=>{},()=>{
      const selection=captured;captured=null;return selection;
    });
    const take=(id:string)=>host.handle({version:1,id,method:"context.getSelection",payload:{source:"shortcut"}});
    try{
      expect(await take("first")).toMatchObject({ok:true,result:f.selection});
      expect(await take("second")).toMatchObject({ok:true,result:null});
      expect(await f.history.list()).toEqual([]);
    }finally{host.dispose();}
  });
  it("rejects over-budget shortcut batches atomically and clears attached snapshots",async()=>{
    const f=await fixture();
    const session=await f.ok("chat.new");
    const item={path:"中文.ts",text:"中".repeat(24_000)};
    let captures:SelectionContext[]=[];
    const host=new HostBridge(f.store,f.history,()=>null,async()=>{},()=>{},undefined,undefined,()=>captures);
    let n=0;
    function request(method:string,payload:unknown={}){
      return host.handle({version:1,id:`context-${++n}`,method,payload});
    }
    function attach(items:SelectionContext[]){
      captures=items;
      return request("context.attach",{sessionId:session.id,source:"shortcut"});
    }
    try{
      expect(await attach([item])).toMatchObject({ok:true,result:{contexts:[item]}});
      const another={...item,path:"另一个.ts"};
      expect(JSON.stringify([item,another]).length).toBeLessThan(MAX_CONTEXT_BYTES);
      expect(await attach([another])).toMatchObject({ok:false,error:"CONTEXT_LIMIT"});
      const many=Array.from({length:MAX_CONTEXT_ITEMS},(_,i)=>({path:`f${i}.ts`,text:"code"}));
      expect(await attach(many)).toMatchObject({ok:false,error:"CONTEXT_LIMIT"});
      expect(await attach([])).toMatchObject({ok:true,result:{contexts:[item],added:false}});
      expect(await request("context.clear")).toMatchObject({ok:true});
      expect(await attach([])).toMatchObject({ok:true,result:{contexts:[],added:false}});
    }finally{host.dispose();}
  });
  it("uses actual Core SSE for both protocols, only explicit selection, persists complete turns and cancel",async()=>{
    const f=await fixture();const requests:any[]=[];
    let slow=false;
    const server=createServer(async(req,res)=>{
      let raw="";for await(const chunk of req)raw+=chunk;requests.push({path:req.url,body:JSON.parse(raw),headers:req.headers});
      res.writeHead(200,{"content-type":"text/event-stream"});
      if(req.url?.endsWith("messages")){
        res.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":2}}}\n\n');
        res.write('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"Hello"}}\n\n');
        res.end('event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
      }else{
        res.write('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n');
        if(!slow)res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      }
    });
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    try{
      const baseUrl="http://127.0.0.1:"+(server.address() as any).port;
      await f.ok("settings.save",{profile:{...profile,baseUrl}});
      await f.ok("settings.save",{profile:{...profile,baseUrl,id:"p2",protocol:"anthropic-messages"}});
      const s=await f.ok("chat.new");
      await f.ok("chat.rename",{sessionId:s.id,title:"Before first turn"});
      const start={requestId:"r1",sessionId:s.id,profileId:"p1",userMessageId:"u1",prompt:"question"};
      expect((await f.req("chat.start",{...start,selection:f.selection})).ok).toBe(false);
      await f.ok("context.getSelection");
      expect(await f.ok("chat.start",{...start,selection:f.selection})).toEqual({accepted:true});
      await waitFor(()=>f.events.some(e=>e.requestId==="r1"&&e.type==="done"));
      expect(requests[0].body.messages[0].content).toContain(f.selection.text);
      const first=await f.ok("chat.load",{sessionId:s.id});
      expect(first.messages.map((m:any)=>m.role)).toEqual(["user","assistant"]);
      expect(first.title).toBe("Before first turn");
      expect(requests[0].headers.authorization).toBeUndefined();
      await f.ok("chat.regenerate",{sessionId:s.id,profileId:"p2",requestId:"r2"});
      await waitFor(()=>f.events.some(e=>e.requestId==="r2"&&e.type==="done"));
      expect(requests[1].headers["x-api-key"]).toBeUndefined();
      expect((await f.ok("chat.load",{sessionId:s.id})).messages).toHaveLength(2);
      slow=true;
      await f.ok("chat.start",{...start,requestId:"r3",userMessageId:"u2",prompt:"second"});
      await waitFor(()=>f.events.some(e=>e.requestId==="r3"&&e.type==="delta"));
      await f.ok("chat.cancel",{sessionId:s.id,requestId:"r3"});
      await waitFor(()=>f.events.some(e=>e.requestId==="r3"&&e.type==="canceled"));
      const saved=await f.ok("chat.load",{sessionId:s.id});expect(saved.messages).toHaveLength(3);
      expect(saved.messages.at(-1).content).toBe("second");expect(requests[2].body.messages.at(-1).content).toBe("second");
      slow=false;expect((await f.ok("settings.test",{id:"p1"})).message).toBeTruthy();
      expect(requests[3].body.max_tokens).toBeLessThanOrEqual(8);
    }finally{f.host.dispose();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
  });
  it("injects native transport before bundle, restrictive CSP and local resource URIs",()=>{
    const result=renderChatHtml('<html><head><meta http-equiv="Content-Security-Policy" content="old"><script type="module" src="./assets/a.js"></script><link rel="stylesheet" href="./assets/a.css"></head><body></body></html>',"nonce123","vscode-webview:",p=>"vscode-resource:/"+p);
    expect(result.indexOf("acquireVsCodeApi")).toBeLessThan(result.indexOf("vscode-resource:/assets/a.js"));
    expect(result).toContain("connect-src 'none'");expect(result).toContain("nonce-nonce123");expect(result).not.toContain('content="old"');
  });
  it("supports multi-file context attach/detach/clear and filters blocked HTTP profiles",async()=>{
    const f=await fixture();
    const server=createServer(async(_req,res)=>{
      res.writeHead(200,{"content-type":"text/event-stream"});
      res.end('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const port=(server.address() as any).port;
    const file={path:"src/file.ts",text:"export const answer = 42;",language:"typescript"};
    const sel={path:"src/sel.ts",text:"const x = 1;",language:"typescript"};
    const host=new HostBridge(f.store,f.history,()=>sel,async()=>{},e=>f.events.push(e),()=>null,()=>file,()=>[file]);
    try{
      // Save one blocked legacy HTTP profile with key and one valid keyless HTTP profile.
      f.values.set("devferry.profiles.v1",[{...profile,id:"blocked",baseUrl:`http://127.0.0.1:${port}/v1`}]);
      f.keys.set("devferry.provider.v1.blocked","secret");
      expect(await f.store.availableProfiles()).toEqual([]);
      const good={...profile,id:"ok",baseUrl:`http://127.0.0.1:${port}/v1`};
      await f.store.save(good);
      expect((await f.store.availableProfiles()).map(p=>p.id)).toEqual(["ok"]);

      const session=(await host.handle({version:1,id:"c1",method:"chat.new",payload:{}}));
      expect(session.ok).toBe(true);if(!session.ok)throw Error(session.error);
      const sid=(session.result as any).id;

      const attachedFile=await host.handle({version:1,id:"c2",method:"context.attach",payload:{sessionId:sid,source:"file"}});
      expect(attachedFile).toMatchObject({ok:true,result:{added:true,contexts:[file]}});
      const attachedSel=await host.handle({version:1,id:"c3",method:"context.attach",payload:{sessionId:sid,source:"selection"}});
      expect(attachedSel).toMatchObject({ok:true,result:{added:true,contexts:[file,sel]}});
      const detached=await host.handle({version:1,id:"c4",method:"context.detach",payload:{sessionId:sid,context:sel}});
      expect(detached).toMatchObject({ok:true,result:[file]});

      // Rejects mixing selection and contexts or omitting attached contexts.
      const mixed=await host.handle({version:1,id:"c5",method:"chat.start",payload:{sessionId:sid,requestId:"rm",profileId:"ok",userMessageId:"um",prompt:"hi",selection:sel,contexts:[file]}});
      expect(mixed.ok).toBe(false);
      const omitted=await host.handle({version:1,id:"c6",method:"chat.start",payload:{sessionId:sid,requestId:"ro",profileId:"ok",userMessageId:"uo",prompt:"hi"}});
      expect(omitted.ok).toBe(false);

      const started=await host.handle({version:1,id:"c7",method:"chat.start",payload:{sessionId:sid,requestId:"r-ctx",profileId:"ok",userMessageId:"u-ctx",prompt:"explain",contexts:[file]}});
      expect(started.ok).toBe(true);
      await waitFor(()=>f.events.some(e=>e.requestId==="r-ctx"&&e.type==="done"));
      const loaded=await host.handle({version:1,id:"c8",method:"chat.load",payload:{sessionId:sid}});
      expect(loaded.ok&&((loaded.result as any).messages[0].content as string).includes("src/file.ts")).toBe(true);
    }finally{host.dispose();f.host.dispose();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
  });
});
