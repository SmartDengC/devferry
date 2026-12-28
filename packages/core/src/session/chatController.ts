import type { ChatEvent, PrivateChatRequest, ProviderProtocol } from "@assistant/protocol";
import { createProvider, type ProviderAdapter } from "../provider";

type Sink=(event:ChatEvent)=>void;
type Slot={
  identity:{requestId:string;sessionId:string};
  controller:AbortController;
  terminal:boolean;
  sink:Sink;
};

/** Owns request lifecycles, not persistent conversation data or long-lived credentials. */
export class ChatController {
  private readonly byRequest=new Map<string,Slot>();
  private readonly bySession=new Map<string,Slot>();

  constructor(private readonly factory:(protocol:ProviderProtocol)=>ProviderAdapter=createProvider) {}

  private remove(slot:Slot):void {
    if(this.byRequest.get(slot.identity.requestId)===slot)this.byRequest.delete(slot.identity.requestId);
    if(this.bySession.get(slot.identity.sessionId)===slot)this.bySession.delete(slot.identity.sessionId);
  }

  private settle(slot:Slot,event:ChatEvent):void {
    if(slot.terminal)return;
    slot.terminal=true;
    this.remove(slot);
    slot.sink(event);
  }

  async start(request:PrivateChatRequest,onEvent:Sink):Promise<void> {
    if(typeof request.requestId!=="string"||!request.requestId||typeof request.sessionId!=="string"||!request.sessionId)throw new Error("Invalid request identity");
    if(this.bySession.has(request.sessionId))throw new Error("Session already generating");
    if(this.byRequest.has(request.requestId))throw new Error("Request ID already active");
    const identity={requestId:request.requestId,sessionId:request.sessionId};
    const slot:Slot={identity,controller:new AbortController(),terminal:false,sink:onEvent};
    this.bySession.set(identity.sessionId,slot);this.byRequest.set(identity.requestId,slot);

    const protocolError=()=>this.settle(slot,{...identity,type:"error",category:"protocol",message:"Invalid or missing model terminal event",retryable:false});
    try {
      const adapter=this.factory(request.profile.protocol);
      for await(const event of adapter.stream(request,slot.controller.signal)) {
        if(slot.terminal||slot.controller.signal.aborted)break;
        if(event.requestId!==identity.requestId||event.sessionId!==identity.sessionId) {
          protocolError();break;
        }
        if(event.type==="error"||event.type==="done"||event.type==="canceled") {
          this.settle(slot,event);break;
        }
        slot.sink(event);
      }
      if(!slot.terminal)protocolError();
    } catch {
      if(!slot.terminal)this.settle(slot,{...identity,type:"error",category:"runtime",message:"Chat execution failed",retryable:false});
    } finally {
      this.remove(slot);
      // If a misbehaving adapter has not completed, signal termination.
      slot.controller.abort();
    }
  }

  cancel(requestId:string):void {
    const slot=this.byRequest.get(requestId);
    if(!slot||slot.terminal)return;
    slot.controller.abort();
    this.settle(slot,{...slot.identity,type:"canceled"});
  }
}
