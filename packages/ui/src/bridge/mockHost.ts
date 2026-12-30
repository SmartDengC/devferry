import {
  ContextLimitError,mergeContexts,sameContext,
  type ChatEvent,type ChatTerminal,type ChatStatusResult,type ErrorCategory,type ChatStartPayload,type ChatRegeneratePayload,type HostMethod,
  type ProviderProfile,type PublicProviderProfile,type RequestEnvelope,
  type ResponseEnvelope,type SelectionContext,type SessionSnapshot,type SettingsSavePayload
} from "@assistant/protocol";
import { newId,type Transport } from "./client";

interface MockOptions {
  delayMs?:number;
  /** Synthetic failure scenario for component tests; not a real provider call. */
  errorCategory?:ErrorCategory;
  clipboard?:(text:string)=>Promise<void>;
  /** Testing/diagnostics only, sanitized before callback. */
  onRequest?:(method:HostMethod,payload:unknown)=>void;
  /** Injects editor snapshots for a simulated selection, file, or shortcut. */
  captureContext?:(source:"selection"|"file"|"shortcut")=>SelectionContext[];
}
class InsecureMockProvider extends Error {}

function requireSecureProfile(profile: PublicProviderProfile) {
  if (profile.hasKey && /^http:/i.test(profile.baseUrl) && !profile.allowInsecureHttpKey) throw new InsecureMockProvider();
}

function mockProxyUrl(mode:PublicProviderProfile["proxyMode"],value:unknown):string|undefined {
  if(mode==="direct"){
    if(value!==undefined&&value!=="")throw new Error("Clear the proxy URL in direct mode");
    return;
  }
  const raw=text(value);
  const url=new URL(raw);
  if(url.protocol!=="http:"||url.username||url.password||url.pathname!=="/"||!/^http:\/\/[^/?#\\]+\/?$/i.test(raw)){
    throw new Error("Invalid proxy");
  }
  return url.origin;
}

function checkRetainedKeyRoute(previous:PublicProviderProfile|undefined,saved:PublicProviderProfile){
  const routeFields=["baseUrl","protocol","proxyMode","proxyUrl"] as const;
  if(previous?.hasKey&&routeFields.some(field=>saved[field]!==previous[field])){
    throw new Error("Re-enter the API key when changing provider routing");
  }
}

type Active={requestId:string;sessionId:string;timer?:ReturnType<typeof setTimeout>;index:number;parts:string[];text:string};
const MOCK_SELECTION:SelectionContext={path:"demo/Example.ts",text:"const example = 42;\n",language:"typescript"};
const profilesDefault:PublicProviderProfile[]=[
  {id:"mock-openai",name:"OpenAI Demo",protocol:"openai-chat",baseUrl:"https://example.test/v1",modelId:"mock-gpt",maxOutputTokens:4096,timeoutMs:60000,proxyMode:"direct",hasKey:true},
  {id:"mock-anthropic",name:"Anthropic Demo",protocol:"anthropic-messages",baseUrl:"https://example.test/v1",modelId:"mock-claude",maxOutputTokens:4096,timeoutMs:60000,proxyMode:"direct",hasKey:true}
];
const cloneSession=(s:SessionSnapshot):SessionSnapshot=>({...s,messages:s.messages.map(m=>({...m}))});
function object(value:unknown):Record<string,unknown> {
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Invalid mock payload");
  return value as Record<string,unknown>;
}
function text(value:unknown):string {
  if(typeof value!=="string"||!value.trim())throw new Error("Invalid mock field");
  return value;
}
/** Only simulated data. Never imports Node/Core, calls a model, or retains a Key. */
export function createMockHost(options:MockOptions={}) {
  const profiles=profilesDefault.map(p=>({...p}));
  const sessions=new Map<string,SessionSnapshot>();
  const active=new Map<string,Active>();
  const outcomes=new Map<string,{sessionId:string;result:ChatStatusResult}>();
  const listeners=new Set<(value:unknown)=>void>();
  const delay=options.delayMs??110;
  let closed=false;
  let contextOwner="";let contexts:SelectionContext[]=[];
  const emit=(value:unknown)=>{if(!closed)for(const listener of [...listeners])listener(value);};
  const event=(value:ChatEvent)=>{
    const outcome=outcomes.get(value.requestId);
    if(outcome?.result.status==="accepted"&&["done","error","canceled"].includes(value.type))outcome.result={status:"accepted",terminal:value as ChatTerminal};
    emit({version:1,id:newId(),method:"chat.event",payload:value});
  };
  function newSession() {
    const session:SessionSnapshot={id:newId(),title:"新会话",messages:[]};
    sessions.set(session.id,session);
    return session;
  }
  newSession();
  const current=(id:unknown)=>{const session=sessions.get(text(id));if(!session)throw new Error("Unknown session");return session;};
  function profile(id:unknown){
    const result=profiles.find(p=>p.id===id);
    if(!result)throw new Error("Unknown profile");
    requireSecureProfile(result);
    return result;
  }
  function summaries(){return [...sessions.values()].reverse().map(({id,title})=>({id,title}));}
  function safeProfile(payload:unknown):PublicProviderProfile {
    const raw=object(payload) as unknown as SettingsSavePayload;
    const p=object(raw.profile);
    const id=text(p.id),name=text(p.name),baseUrl=text(p.baseUrl),modelId=text(p.modelId);
    if(p.protocol!=="openai-chat"&&p.protocol!=="anthropic-messages")throw new Error("Invalid protocol");
    let url:URL;try{url=new URL(baseUrl);}catch{throw new Error("Invalid URL");}
    if(url.username||url.password||/[?#]/.test(baseUrl)||!["https:","http:"].includes(url.protocol))throw new Error("Invalid URL");
    if(p.proxyMode!=="direct"&&p.proxyMode!=="explicit")throw new Error("Invalid proxy");
    const proxyUrl=mockProxyUrl(p.proxyMode,p.proxyUrl);
    const maxOutputTokens=Number(p.maxOutputTokens),timeoutMs=Number(p.timeoutMs);
    if(!Number.isSafeInteger(maxOutputTokens)||maxOutputTokens<1||maxOutputTokens>1000000||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>3600000)throw new Error("Invalid limits");
    const allowInsecureHttpKey=p.allowInsecureHttpKey===true;
    if(p.allowInsecureHttpKey!==undefined&&typeof p.allowInsecureHttpKey!=="boolean")throw new Error("Invalid HTTP key flag");
    const previous=profiles.find(x=>x.id===id);
    const suppliedKey=typeof raw.apiKey==="string"&&Boolean(raw.apiKey.trim());
    const hasKey=suppliedKey||Boolean(previous?.hasKey);
    const saved:PublicProviderProfile={id,name,baseUrl,modelId,protocol:p.protocol,maxOutputTokens,timeoutMs,proxyMode:p.proxyMode,...(proxyUrl?{proxyUrl}:{}),...(allowInsecureHttpKey?{allowInsecureHttpKey:true}:{}),hasKey};
    requireSecureProfile(saved);
    if(!suppliedKey)checkRetainedKeyRoute(previous,saved);
    return saved;
  }
  function schedule(run:Active) {
    run.timer=setTimeout(()=>{
      if(closed||active.get(run.sessionId)!==run)return;
      const identity={requestId:run.requestId,sessionId:run.sessionId};
      if(options.errorCategory&&run.index>=1){
        active.delete(run.sessionId);event({...identity,type:"error",category:options.errorCategory,message:"Mock error",retryable:options.errorCategory!=="auth"});return;
      }
      if(run.index<run.parts.length){
        const piece=run.parts[run.index++];run.text+=piece;event({...identity,type:"delta",text:piece});schedule(run);
      }else{
        const session=current(run.sessionId);
        session.messages.push({id:run.requestId+":assistant",role:"assistant",content:run.text});
        active.delete(run.sessionId);
        event({...identity,type:"usage",inputTokens:24,outputTokens:64});
        event({...identity,type:"done",reason:"stop"});
      }
    },delay);
  }
  function begin(payload:unknown,regenerate:boolean) {
    const p=object(payload) as unknown as ChatStartPayload|ChatRegeneratePayload;
    const s=current(p.sessionId);profile(p.profileId);
    if(active.has(s.id))throw new Error("Cannot start");
    const requestId=text(p.requestId);
    if([...active.values()].some(x=>x.requestId===requestId))throw new Error("Duplicate request");
    if(outcomes.get(requestId)?.result.status==="accepted")throw new Error("Duplicate request");
    if(regenerate) {
      removePreviousAnswer(s,p as ChatRegeneratePayload);
    }else{
      appendPrompt(s,p as ChatStartPayload);
    }
    contextOwner="";contexts=[];
    const run:Active={requestId,sessionId:s.id,index:0,text:"",parts:[
      "**流式响应演示**\n\n","正在通过共享 Chat 界面接收模拟数据。\n\n",
      "这是本地 Mock Host，不会调用真实模型。\n\n",
      "示例代码：\n\n```typescript\n","const answer = 42;\n","```\n\n",
      "你可以切换模型、停止生成，或者开启新的会话。"
    ]};
    outcomes.set(requestId,{sessionId:s.id,result:{status:"accepted"}});
    active.set(s.id,run);schedule(run);return {accepted:true};
  }
  function removePreviousAnswer(session:SessionSnapshot,payload:ChatRegeneratePayload) {
    const last=session.messages.at(-1),user=last?.role==="assistant"?session.messages.at(-2):last;
    if(user?.role!=="user"||(payload.userMessageId!==undefined&&payload.userMessageId!==user.id))throw new Error("No matching message to regenerate");
    const expected=payload.assistantMessageId;
    if(expected!==undefined&&expected!==(last?.role==="assistant"?last.id:null))throw new Error("Assistant changed");
    if(last?.role==="assistant")session.messages.pop();
  }
  function appendPrompt(session:SessionSnapshot,start:ChatStartPayload) {
    const prompt=text(start.prompt);
    const messageId=text(start.userMessageId);
    if(session.messages.some(message=>message.id===messageId))throw new Error("Duplicate message");
    if(start.contexts!==undefined&&start.selection!==undefined)throw new Error("Cannot combine selection and contexts");
    const hasContexts=contextOwner===session.id&&contexts.length>0;
    let content=prompt;
    if(start.contexts!==undefined){
      if(!hasContexts||JSON.stringify(start.contexts)!==JSON.stringify(contexts))throw new Error("Invalid contexts");
      content="Explicitly attached code snapshots:\n"+contexts.map(c=>JSON.stringify(c)).join("\n")+"\n\nUser question:\n"+prompt;
    }else if(hasContexts){
      throw new Error("Contexts were not supplied");
    }else if(start.selection){
      const selection=object(start.selection);
      const path=text(selection.path);
      const context=typeof selection.language==="string"?{path,language:selection.language}:{path};
      content=`Selected code ${JSON.stringify(context)}:\n${text(selection.text)}\n\nUser question:\n${prompt}`;
    }
    if(!session.messages.length&&session.title==="新会话")session.title=prompt.trim().slice(0,40);
    session.messages.push({id:messageId,role:"user",content});
  }
  async function handle(message:RequestEnvelope) {
    const payload=message.payload??{};
    try{
      // Never allow a credential-bearing request to reach diagnostics.
      if(message.method==="settings.save"){
        const p=object(payload);
        options.onRequest?.(message.method,{profile:safeProfile(payload),hasKey:typeof p.apiKey==="string"&&Boolean(p.apiKey)});
      }else options.onRequest?.(message.method,payload);
      let result:unknown;
      switch(message.method){
        case "settings.list":result=profiles.map(p=>({...p}));break;
        case "settings.save":{
          const saved=safeProfile(payload);const index=profiles.findIndex(x=>x.id===saved.id);
          if(index<0)profiles.push(saved);else profiles[index]=saved;
          result={...saved};break;
        }
        case "settings.delete":{const id=text(object(payload).id);const index=profiles.findIndex(p=>p.id===id);if(index>=0)profiles.splice(index,1);result={ok:true};break;}
        case "settings.test":{profile(object(payload).id);result={message:"Mock 连接测试通过（未调用模型）"};break;}
        case "chat.list":result=summaries();break;
        case "chat.new":result=cloneSession(newSession());break;
        case "chat.load":result=cloneSession(current(object(payload).sessionId));break;
        case "chat.rename":{
          const p=object(payload),s=current(p.sessionId),title=text(p.title).trim();
          if(title.length>100)throw new Error("Title too long");
          s.title=title;result={id:s.id,title:s.title};break;
        }
        case "chat.delete":{
          const s=current(object(payload).sessionId);
          if(active.has(s.id))throw new Error("Active session");
          sessions.delete(s.id);
          result={ok:true};
          break;
        }
        case "chat.start":result=begin(payload,false);break;
        case "chat.regenerate":result=begin(payload,true);break;
        case "chat.status":{
          const p=object(payload),outcome=outcomes.get(text(p.requestId));
          result=outcome?.sessionId===text(p.sessionId)?outcome.result:{status:"unknown"};break;
        }
        case "chat.cancel":{
          const p=object(payload),run=active.get(text(p.sessionId));
          if(run&&run.requestId===p.requestId){clearTimeout(run.timer);active.delete(run.sessionId);event({type:"canceled",requestId:run.requestId,sessionId:run.sessionId});}
          result={ok:true};break;
        }
        case "context.getSelection":result={...MOCK_SELECTION};break;
        case "context.attach":{
          const p=object(payload),sid=current(p.sessionId).id;
          if(active.has(sid))throw new Error("Active session");
          const source=p.source;
          if(source!=="selection"&&source!=="file"&&source!=="shortcut")throw new Error("Unknown context source");
          const captured=options.captureContext?.(source)??[
            source==="file"?{path:"demo/Current.java",text:"class Current {}",language:"JAVA"}:MOCK_SELECTION
          ];
          contexts=mergeContexts(contextOwner===sid?contexts:[],captured);
          contextOwner=sid;
          result={contexts:contexts.map(item=>({...item})),added:captured.length>0};break;
        }
        case "context.detach":{
          const p=object(payload),sid=current(p.sessionId).id;
          if(sid!==contextOwner||active.has(sid))throw new Error("Invalid context owner");
          const target=p.context as SelectionContext|undefined;
          if(!target||!contexts.some(item=>sameContext(item,target)))throw new Error("Unknown context item");
          contexts=contexts.filter(item=>!sameContext(item,target));result=contexts.map(item=>({...item}));break;
        }
        case "context.clear":contextOwner="";contexts=[];result={ok:true};break;
        case "clipboard.copy":{
          const value=text(object(payload).text);
          if(options.clipboard)await options.clipboard(value);
          else if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(value);
          else throw new Error("Clipboard unavailable");
          result={ok:true};break;
        }
      }
      const reply:ResponseEnvelope={version:1,id:message.id,ok:true,result};emit(reply);
    }catch(error){
      if(message.method==="chat.start"||message.method==="chat.regenerate"){
        const p=object(payload);
        if(typeof p.requestId==="string"&&typeof p.sessionId==="string"&&!outcomes.has(p.requestId))outcomes.set(p.requestId,{sessionId:p.sessionId,result:{status:"rejected"}});
      }
      let code="Mock host rejected request";
      if(error instanceof InsecureMockProvider)code="KEY_REQUIRES_HTTPS";
      else if(error instanceof ContextLimitError)code="CONTEXT_LIMIT";
      const reply:ResponseEnvelope={version:1,id:message.id,ok:false,error:code};emit(reply);
    }
  }
  const transport:Transport={
    send(message){queueMicrotask(()=>{if(!closed)void handle(message);});},
    subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener);}
  };
  return {
    transport,
    snapshot:()=>({profiles:profiles.map(p=>({...p})),sessions:[...sessions.values()].map(cloneSession)}),
    dispose(){
      closed=true;
      listeners.clear();
      for(const run of active.values()){
        clearTimeout(run.timer);
      }
      active.clear();outcomes.clear();sessions.clear();profiles.length=0;
    }
  };
}
