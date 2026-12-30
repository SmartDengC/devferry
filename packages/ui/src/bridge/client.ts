import { HOST_METHODS, parseEnvelope, type ChatEvent, type RequestEnvelope } from "@assistant/protocol";

export interface Transport {
  send(message:RequestEnvelope):void;
  subscribe(listener:(message:unknown)=>void):()=>void;
}
/** Only a correlated negative host response (or local preflight) proves rejection. */
export class BridgeRequestError extends Error {
  constructor(readonly kind:"rejected"|"unknown",message:string){super(message);this.name="BridgeRequestError";}
}
type Pending={resolve:(value:unknown)=>void;reject:(reason:Error)=>void;timer:ReturnType<typeof setTimeout>};

export function newId():string {
  const crypto=globalThis.crypto;
  if(typeof crypto.randomUUID==="function")return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,"0")).join("");
}

/** Transport-neutral, v1 message bridge. No provider network access and no persistence. */
export class BridgeClient {
  private pending=new Map<string,Pending>();
  private listeners=new Set<(event:ChatEvent)=>void>();
  private closed=false;
  private readonly detach:()=>void;
  constructor(private readonly transport:Transport,private readonly timeoutMs=65000) {
    this.detach=transport.subscribe(message=>this.receive(message));
  }
  request<T=unknown>(method:string,payload:unknown={}):Promise<T> {
    if(this.closed)return Promise.reject(new BridgeRequestError("rejected","Bridge closed"));
    if(!(HOST_METHODS as readonly string[]).includes(method))return Promise.reject(new BridgeRequestError("rejected","Invalid host method"));
    const id=newId();
    let envelope:RequestEnvelope;
    try {envelope=parseEnvelope({version:1,id,method,payload}) as RequestEnvelope;}
    catch{return Promise.reject(new BridgeRequestError("rejected","Invalid request"));}
    return new Promise<T>((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(new BridgeRequestError("unknown","Host request timed out"));},this.timeoutMs);
      this.pending.set(id,{resolve:value=>resolve(value as T),reject,timer});
      try{this.transport.send(envelope);}
      catch{clearTimeout(timer);this.pending.delete(id);reject(new BridgeRequestError("unknown","Host request failed"));}
    });
  }
  subscribe(listener:(event:ChatEvent)=>void):()=>void {
    if(!this.closed)this.listeners.add(listener);
    return()=>this.listeners.delete(listener);
  }
  dispose():void {
    if(this.closed)return;
    this.closed=true;this.detach();this.listeners.clear();
    for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new BridgeRequestError("unknown","Bridge closed"));}
    this.pending.clear();
  }
  private receive(message:unknown):void {
    if(this.closed)return;
    let value;
    try{value=parseEnvelope(message);}catch{return;}
    if("method" in value) {
      if(value.method==="chat.event")for(const listener of [...this.listeners])listener(value.payload);
      return;
    }
    const pending=this.pending.get(value.id);
    if(!pending)return;
    this.pending.delete(value.id);clearTimeout(pending.timer);
    if(value.ok)pending.resolve(value.result);
    else pending.reject(new BridgeRequestError("rejected",["KEY_REQUIRES_HTTPS","HISTORY_CONFLICT","HISTORY_BUSY","SESSION_LIMIT","HISTORY_DAMAGED","CONTEXT_LIMIT"].includes(value.error)?value.error:"Host request failed"));
  }
}
export type UiBridge=Pick<BridgeClient,"request"|"subscribe">;
