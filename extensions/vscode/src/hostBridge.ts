import {randomUUID} from "node:crypto";
import {ChatController,buildMessages,regenerateHistory} from "@assistant/core";
import {ContextLimitError,MAX_CONTEXT_BYTES,parseEnvelope,type ChatEvent,type ChatStatusResult,type ChatTerminal,type SelectionContext,type RequestEnvelope,type ResponseEnvelope,type SessionSnapshot} from "@assistant/protocol";
import {HistoryStore,ProfileStore,HistoryDamagedError,HistoryBusyError,HistoryConflictError,SessionLimitError,InsecureProviderError,validId,MAX_SESSION} from "./storage";
import {ChatContexts} from "./chatContexts";

function fields(input:unknown,allowed:string[]):Record<string,unknown>{
  if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))throw Error("Invalid payload");
  return input as Record<string,unknown>;
}
function string(input:unknown,max=128){if(typeof input!=="string"||!input.trim()||input.length>max)throw Error("Invalid field");return input;}
function id(input:unknown){if(!validId(input))throw Error("Invalid ID");return input;}
function selection(input:unknown):SelectionContext{
  const p=fields(input,["path","text","language"]);
  const path=string(p.path,1024),text=string(p.text,MAX_CONTEXT_BYTES);
  return {path,text,...(p.language!==undefined?{language:string(p.language,128)}:{})};
}
type Run={requestId:string;session:SessionSnapshot;text:string;closed:boolean;release:()=>Promise<void>};
/** Serializes storage mutations, while the Core streams asynchronously.
 * The only way to read a selection is the explicit getSelection method. */
export class HostBridge {
  private readonly core=new ChatController();
  private queue:Promise<unknown>=Promise.resolve();
  private seen=new Set<string>();
  private usedRequests=new Set<string>();
  private outcomes=new Map<string,{sessionId:string;result:ChatStatusResult}>();
  private active=new Map<string,Run>();
  private preview?:SelectionContext;
  private readonly contexts=new ChatContexts();
  private disposed=false;
  private connectionTest?:string;
  constructor(private readonly profiles:ProfileStore,private readonly history:HistoryStore,
    private readonly getSelection:()=>SelectionContext|null,private readonly copy:(text:string)=>PromiseLike<void>,
    private readonly emit:(event:ChatEvent)=>void,private readonly takeShortcutSelection:()=>SelectionContext|null=()=>null,
    private readonly getCurrentFile:()=>SelectionContext|null|PromiseLike<SelectionContext|null>=()=>null,
    private readonly takeShortcutSelections?:()=>SelectionContext[]){}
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
      else if(error instanceof HistoryBusyError)code="HISTORY_BUSY";
      else if(error instanceof HistoryConflictError)code="HISTORY_CONFLICT";
      else if(error instanceof SessionLimitError)code="SESSION_LIMIT";
      else if(error instanceof ContextLimitError)code="CONTEXT_LIMIT";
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
      case "chat.start":return this.beginTracked(fields(payload,["sessionId","requestId","profileId","userMessageId","prompt","selection","contexts"]),false);
      case "chat.regenerate":return this.beginTracked(fields(payload,["sessionId","requestId","profileId","userMessageId","assistantMessageId"]),true);
      case "chat.status":{
        const p=fields(payload,["requestId","sessionId"]),outcome=this.outcomes.get(id(p.requestId));
        return outcome?.sessionId===id(p.sessionId)?outcome.result:{status:"unknown"};
      }
      case "chat.cancel":{
        const p=fields(payload,["sessionId","requestId"]),run=this.active.get(id(p.sessionId));
        if(!run||run.requestId!==id(p.requestId))throw Error("Unknown request");
        this.core.cancel(run.requestId);return {ok:true};
      }
      case "context.getSelection":return this.previewSelection(payload);
      case "context.attach":return this.attachContexts(payload);
      case "context.detach":{
        const p=fields(payload,["sessionId","context"]),sessionId=id(p.sessionId);
        if(this.active.has(sessionId))throw new HistoryBusyError();
        return this.contexts.detach(sessionId,selection(p.context));
      }
      case "context.clear":{
        fields(payload,[]);this.contexts.clear();this.preview=undefined;return {ok:true};
      }
      case "clipboard.copy":{
        const p=fields(payload,["text"]);await this.copy(string(p.text,512*1024));return {ok:true};
      }
      default:throw Error("Unknown method");
    }
  }
  private async captureContexts(source:string):Promise<SelectionContext[]>{
    switch(source){
      case "selection":{
        const item=this.getSelection();
        return item?[selection(item)]:[];
      }
      case "file":{
        const item=await this.getCurrentFile();
        return item?[selection(item)]:[];
      }
      case "shortcut":{
        if(this.takeShortcutSelections)return this.takeShortcutSelections().map(selection);
        const item=this.takeShortcutSelection();
        return item?[selection(item)]:[];
      }
      default:throw new Error("Unknown context source");
    }
  }
  private async attachContexts(payload:unknown){
    const p=fields(payload,["sessionId","source"]),sessionId=id(p.sessionId);
    if(this.active.has(sessionId))throw new HistoryBusyError();
    await this.history.load(sessionId);
    if(this.disposed)throw new Error("Host closed");
    const captured=await this.captureContexts(string(p.source,32));
    if(this.disposed)throw new Error("Host closed");
    return {contexts:this.contexts.attach(sessionId,captured),added:captured.length>0};
  }
  private previewSelection(payload:unknown):SelectionContext|null{
    const p=fields(payload,["source"]);
    if(Object.hasOwn(p,"source")){
      if(p.source!=="shortcut")throw new Error("Invalid selection source");
      const captured=this.takeShortcutSelection();
      if(!captured)return null;
      this.preview=selection(captured);
      return this.preview;
    }
    const value=this.getSelection();
    this.preview=value?selection(value):undefined;
    return this.preview??null;
  }
  private async beginTracked(p:Record<string,unknown>,regenerate:boolean){
    const requestId=id(p.requestId),sessionId=id(p.sessionId),previous=this.outcomes.get(requestId);
    if(previous&&(previous.sessionId!==sessionId||previous.result.status==="accepted"))throw new Error("Duplicate request");
    if(!previous&&this.outcomes.size>=100000)throw new Error("Too many requests; reopen chat");
    // A retry of a rejected preflight can still be accepted, but an accepted
    // ID is never replayed and its status cannot be overwritten by a rejection.
    this.outcomes.set(requestId,{sessionId,result:{status:"rejected"}});
    return this.begin(p,regenerate);
  }
  private async begin(p:Record<string,unknown>,regenerate:boolean){
    const sessionId=id(p.sessionId),requestId=id(p.requestId),profileId=id(p.profileId);
    if(this.active.has(sessionId))throw new HistoryBusyError();
    const release=await this.history.reserveGeneration(sessionId);
    try{
    let session=await this.history.load(sessionId);
    const expected=session.messages;let autoTitle:string|undefined;
    const configured=await this.profiles.get(profileId);
    if(regenerate){
      const prior=session.messages.at(-1);
      session.messages=regenerateHistory(session.messages);
      const user=session.messages.at(-1);
      if(user?.role!=="user")throw new Error("No user message");
      if(p.userMessageId!==undefined&&id(p.userMessageId)!==user.id)throw new HistoryConflictError();
      if(p.assistantMessageId!==undefined&&(p.assistantMessageId===null?null:id(p.assistantMessageId))!==(prior?.role==="assistant"?prior.id:null))throw new HistoryConflictError();
    }else{
      const prompt=string(p.prompt,128*1024),userMessageId=id(p.userMessageId);
      if(session.messages.some(m=>m.id===userMessageId))throw new Error("Duplicate message");
      let context:SelectionContext|undefined;
      if(p.selection!==undefined&&p.contexts!==undefined)throw new Error("Cannot combine selection and contexts");
      if(p.selection!==undefined){
        context=selection(p.selection);
        if(!this.preview||JSON.stringify(context)!==JSON.stringify(this.preview))throw new Error("Selection was not previewed");
      }
      let messageContent=prompt;
      if(p.contexts!==undefined){
        if(!Array.isArray(p.contexts))throw new Error("Invalid contexts");
        messageContent=this.contexts.content(sessionId,p.contexts.map(selection),prompt);
      }else if(this.contexts.has(sessionId)){
        throw new Error("Contexts were not supplied");
      }
      if(!session.messages.length&&session.title==="新会话")autoTitle=prompt.trim().slice(0,40);
      session.messages=buildMessages(session.messages,messageContent,context);
      session.messages.at(-1)!.id=userMessageId;
    }
    this.remember(this.usedRequests,requestId);
    if(this.disposed)throw Error("Host closed");
    session=await this.history.commitMessages(sessionId,expected,session.messages,autoTitle);
    this.outcomes.set(requestId,{sessionId,result:{status:"accepted"}});
    this.preview=undefined;
    this.contexts.clear();
    const run:Run={requestId,session,text:"",closed:false,release};this.active.set(sessionId,run);
    const failed=()=>this.receive(run,{type:"error",requestId,sessionId,category:"runtime",message:"Chat execution failed",retryable:false});
    // The user turn is already durable. A runtime error is now a terminal
    // event for the accepted attempt, not a negative start response.
    if(this.disposed)failed();
    else try{void this.core.start({...configured,requestId,sessionId,messages:session.messages},event=>this.receive(run,event)).catch(failed);}
    catch{failed();}
    return {accepted:true};
    }catch(error){await release();throw error;}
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
      let terminal:ChatTerminal=event;
      try{
        if(event.type==="done"&&run.text){
          await this.history.commitMessages(run.session.id,run.session.messages,[...run.session.messages,{id:randomUUID(),role:"assistant",content:run.text}]);
        }
      }catch(error){
        let message="Could not save history";
        if(error instanceof HistoryConflictError)message="History changed in another window; reload session";
        else if(error instanceof HistoryBusyError)message="History is busy; reload session";
        else if(error instanceof SessionLimitError)message="Session limit reached";
        terminal={type:"error",requestId:run.requestId,sessionId:run.session.id,category:"runtime",message,retryable:false};
      }finally{
        await run.release();
        if(this.active.get(run.session.id)===run)this.active.delete(run.session.id);
        // Store the exact durable terminal before notifying the view; a lost
        // notification or start ack can be reconciled without resending.
        this.outcomes.set(run.requestId,{sessionId:run.session.id,result:{status:"accepted",terminal}});
        if(!this.disposed)this.emit(terminal);
      }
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
  dispose(){
    this.disposed=true;
    this.preview=undefined;
    this.contexts.clear();
    if(this.connectionTest)this.core.cancel(this.connectionTest);
    for(const run of this.active.values())this.core.cancel(run.requestId);
  }
}
