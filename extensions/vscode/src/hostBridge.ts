import {randomUUID} from "node:crypto";
import {ChatController,buildMessages,regenerateHistory} from "@assistant/core";
import {parseEnvelope,type ChatEvent,type SelectionContext,type RequestEnvelope,type ResponseEnvelope,type SessionSnapshot} from "@assistant/protocol";
import {HistoryStore,ProfileStore,HistoryDamagedError,InsecureProviderError,validId,MAX_SESSION} from "./storage";

function fields(input:unknown,allowed:string[]):Record<string,unknown>{
  if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))throw Error("Invalid payload");
  return input as Record<string,unknown>;
}
function string(input:unknown,max=128){if(typeof input!=="string"||!input.trim()||input.length>max)throw Error("Invalid field");return input;}
function id(input:unknown){if(!validId(input))throw Error("Invalid ID");return input;}
function selection(input:unknown):SelectionContext{
  const p=fields(input,["path","text","language"]);
  const path=string(p.path,1024),text=string(p.text,128*1024);
  return {path,text,...(p.language!==undefined?{language:string(p.language,128)}:{})};
}
type Run={requestId:string;session:SessionSnapshot;text:string;closed:boolean};
/** Serializes storage mutations, while the Core streams asynchronously.
 * The only way to read a selection is the explicit getSelection method. */
export class HostBridge {
  private readonly core=new ChatController();
  private queue:Promise<unknown>=Promise.resolve();
  private seen=new Set<string>();
  private usedRequests=new Set<string>();
  private active=new Map<string,Run>();
  private preview?:SelectionContext;
  private disposed=false;
  private connectionTest?:string;
  constructor(private readonly profiles:ProfileStore,private readonly history:HistoryStore,
    private readonly getSelection:()=>SelectionContext|null,private readonly copy:(text:string)=>PromiseLike<void>,
    private readonly emit:(event:ChatEvent)=>void){}
  private serial<T>(fn:()=>Promise<T>):Promise<T>{
    const next=this.queue.then(fn);this.queue=next.catch(()=>undefined);return next;
  }
  private remember(set:Set<string>,value:string){
    if(set.has(value))throw Error("Duplicate ID");
    // Bound memory without silently allowing a replay during this host lifecycle.
    if(set.size>=100000)throw Error("Too many requests; reopen chat");
    set.add(value);
  }
  async handle(input:unknown):Promise<ResponseEnvelope>{
    let replyId="invalid";
    if(input&&typeof input==="object"&&typeof (input as any).id==="string"&&(input as any).id.length<=128)replyId=(input as any).id;
    try{
      if(this.disposed)throw Error("Host closed");
      const envelope=parseEnvelope(input);
      if(!("method" in envelope)||envelope.method==="chat.event")throw Error("Invalid request");
      const request=envelope as RequestEnvelope;this.remember(this.seen,request.id);
      // Connection test does not hold the storage queue while waiting for network.
      let result:unknown;
      if(request.method==="settings.test"){
        const p=fields(request.payload??{},["id"]);const configured=await this.serial(()=>this.profiles.get(id(p.id)));
        result=await this.testConnection(configured);
      }else result=await this.serial(()=>this.dispatch(request));
      return {version:1,id:request.id,ok:true,result};
    }catch(error){
      let code="Host rejected request";
      if(error instanceof HistoryDamagedError)code="HISTORY_DAMAGED";
      else if(error instanceof InsecureProviderError)code="KEY_REQUIRES_HTTPS";
      return {version:1,id:replyId,ok:false,error:code};
    }
  }
  private async dispatch(request:RequestEnvelope):Promise<unknown>{
    if(this.disposed)throw Error("Host closed");
    const payload=request.payload??{};
    switch(request.method){
      case "settings.list":fields(payload,[]);return this.profiles.list();
      case "settings.save":{const p=fields(payload,["profile","apiKey"]);return this.profiles.save(p.profile,p.apiKey);}
      case "settings.delete":{const p=fields(payload,["id"]);await this.profiles.delete(id(p.id));return {ok:true};}
      case "chat.list":fields(payload,[]);return this.history.list();
      case "chat.new":fields(payload,[]);return this.history.create();
      case "chat.load":{const p=fields(payload,["sessionId"]);return this.history.load(id(p.sessionId));}
      case "chat.rename":{
        const p=fields(payload,["sessionId","title"]),sessionId=id(p.sessionId);
        const summary=await this.history.rename(sessionId,string(p.title,100));
        const run=this.active.get(sessionId);if(run)run.session.title=summary.title;
        return summary;
      }
      case "chat.delete":{const p=fields(payload,["sessionId"]);const s=id(p.sessionId);if(this.active.has(s))throw Error("Active session");await this.history.delete(s);return {ok:true};}
      case "chat.start":return this.begin(fields(payload,["sessionId","requestId","profileId","userMessageId","prompt","selection"]),false);
      case "chat.regenerate":return this.begin(fields(payload,["sessionId","requestId","profileId"]),true);
      case "chat.cancel":{
        const p=fields(payload,["sessionId","requestId"]),run=this.active.get(id(p.sessionId));
        if(!run||run.requestId!==id(p.requestId))throw Error("Unknown request");
        this.core.cancel(run.requestId);return {ok:true};
      }
      case "context.getSelection":{
        fields(payload,[]);const value=this.getSelection();this.preview=value?selection(value):undefined;return this.preview??null;
      }
      case "clipboard.copy":{
        const p=fields(payload,["text"]);await this.copy(string(p.text,512*1024));return {ok:true};
      }
      default:throw Error("Unknown method");
    }
  }
  private async begin(p:Record<string,unknown>,regenerate:boolean){
    const sessionId=id(p.sessionId),requestId=id(p.requestId),profileId=id(p.profileId);
    if(this.active.has(sessionId))throw Error("Already generating");
    const session=await this.history.load(sessionId);
    const configured=await this.profiles.get(profileId);
    if(regenerate){
      session.messages=regenerateHistory(session.messages);
      if(session.messages.at(-1)?.role!=="user")throw Error("No user message");
    }else{
      const prompt=string(p.prompt,128*1024),userMessageId=id(p.userMessageId);
      if(session.messages.some(m=>m.id===userMessageId))throw Error("Duplicate message");
      let context:SelectionContext|undefined;
      if(p.selection!==undefined){
        context=selection(p.selection);
        if(!this.preview||JSON.stringify(context)!==JSON.stringify(this.preview))throw Error("Selection was not previewed");
      }
      if(!session.messages.length&&session.title==="新会话")session.title=prompt.trim().slice(0,40);
      session.messages=buildMessages(session.messages,prompt,context);
      session.messages.at(-1)!.id=userMessageId;
    }
    this.remember(this.usedRequests,requestId);
    if(this.disposed)throw Error("Host closed");
    await this.history.save(session);this.preview=undefined;
    if(this.disposed)throw Error("Host closed");
    const run:Run={requestId,session,text:"",closed:false};this.active.set(sessionId,run);
    // Acknowledge immediately; terminal events are emitted only after durable history updates.
    void this.core.start({...configured,requestId,sessionId,messages:session.messages},event=>this.receive(run,event))
      .catch(()=>this.receive(run,{type:"error",requestId,sessionId,category:"runtime",message:"Chat execution failed",retryable:false}));
    return {accepted:true};
  }
  private receive(run:Run,event:ChatEvent){
    if(run.closed)return;
    if(event.type==="delta"){
      run.text+=event.text;
      if(Buffer.byteLength(JSON.stringify({...run.session,messages:[...run.session.messages,{id:"output",role:"assistant",content:run.text}]}))>MAX_SESSION){
        this.receive(run,{type:"error",requestId:run.requestId,sessionId:run.session.id,category:"runtime",message:"Session limit reached",retryable:false});
        this.core.cancel(run.requestId);return;
      }
      if(!this.disposed)this.emit(event);return;
    }
    if(event.type==="usage"){if(!this.disposed)this.emit(event);return;}
    run.closed=true;
    void this.serial(async()=>{
      try{
        if(event.type==="done"&&run.text){
          await this.history.save({...run.session,messages:[...run.session.messages,{id:randomUUID(),role:"assistant",content:run.text}]});
        }
        if(!this.disposed)this.emit(event);
      }catch{
        if(!this.disposed)this.emit({type:"error",requestId:run.requestId,sessionId:run.session.id,category:"runtime",message:"Could not save history",retryable:false});
      }finally{if(this.active.get(run.session.id)===run)this.active.delete(run.session.id);}
    });
  }
  private async testConnection(configured:Awaited<ReturnType<ProfileStore["get"]>>){
    if(this.disposed||this.connectionTest)throw Error("Connection test unavailable");
    const requestId=randomUUID(),sessionId=randomUUID();
    this.connectionTest=requestId;
    const profile={...configured.profile,maxOutputTokens:Math.min(8,configured.profile.maxOutputTokens),timeoutMs:Math.min(15000,configured.profile.timeoutMs)};
    let success=false;
    try{await this.core.start({...configured,profile,requestId,sessionId,messages:[{id:randomUUID(),role:"user",content:"Reply OK."}]},e=>{if(e.type==="done")success=true;});}
    finally{this.connectionTest=undefined;}
    if(!success)throw Error("Connection failed");
    return {message:"连接测试通过"};
  }
  dispose(){this.disposed=true;this.preview=undefined;if(this.connectionTest)this.core.cancel(this.connectionTest);for(const run of this.active.values())this.core.cancel(run.requestId);}
}
