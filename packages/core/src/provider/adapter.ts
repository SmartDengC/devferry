import type { ChatEvent, PrivateChatRequest, ProviderProtocol } from "@assistant/protocol";
import { normalizeEndpoint, validateProfile } from "./endpoint";
import { parseSse, type SseEvent } from "../network/sse";
import { streamHttp, TransportFailure, type HttpRequest } from "../network/transport";

export interface ProviderAdapter {
  stream(request: PrivateChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent>;
}
type StripIdentity<T> = T extends ChatEvent ? Omit<T,"requestId"|"sessionId"> : never;
export type Payload = StripIdentity<ChatEvent>;
type Builder = (request: PrivateChatRequest) => HttpRequest;
type Parser = (events: AsyncIterable<SseEvent>) => AsyncIterable<Payload>;

export function asRecord(value:unknown):Record<string,unknown>|undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string,unknown> : undefined;
}
export function decode(data:string):Record<string,unknown> {
  try {
    const obj=asRecord(JSON.parse(data));
    if (obj) return obj;
  } catch { /* never include model response data in an exception */ }
  throw new TransportFailure("protocol","Invalid model stream event",false);
}
export function streamError(error:unknown):TransportFailure {
  const obj=asRecord(error);
  const fields=[obj?.code,obj?.type].filter(x=>typeof x==="string").join(" ").toLowerCase();
  if (/auth|api.key|permission|unauthorized/.test(fields)) return new TransportFailure("auth","Model authentication failed",false);
  if (/rate.limit|too.many.requests/.test(fields)) return new TransportFailure("rate_limit","Model provider rate limit",true);
  if (/overload|server|internal|api_error/.test(fields)) return new TransportFailure("provider","Model provider stream failed",true);
  return new TransportFailure("provider","Model provider stream failed",false);
}
export function tokenCount(value:unknown):number|undefined {
  return typeof value==="number" && Number.isSafeInteger(value) && value>=0 ? value : undefined;
}
/** Normalize equivalent provider finish reasons without exposing arbitrary response strings. */
export function finishReason(value:string):string {
  switch(value) {
    case "stop": case "end_turn": case "stop_sequence": return "stop";
    case "length": case "max_tokens": return "length";
    case "tool_calls": case "tool_use": case "function_call": return "tool_calls";
    case "content_filter": case "refusal": return "content_filter";
    default: return "other";
  }
}
export function incomplete():TransportFailure {
  return new TransportFailure("protocol","Model stream ended without a complete terminal event",false);
}

function checkedRequest(input:PrivateChatRequest,protocol:ProviderProtocol):PrivateChatRequest {
  let profile;
  try { profile=validateProfile(input.profile); }
  catch { throw new TransportFailure("protocol","Invalid provider profile",false); }
  if (profile.protocol!==protocol) throw new TransportFailure("protocol","Mismatched provider protocol",false);
  if (typeof input.apiKey!=="string" || (input.apiKey!==""&&!input.apiKey.trim()) || /[\u0000-\u001f\u007f]/.test(input.apiKey) || input.apiKey.length>8192) {
    throw new TransportFailure("auth","API Key is invalid",false);
  }
  if (!Array.isArray(input.messages) || !input.messages.length ||
      input.messages.some(m=>!m||typeof m.id!=="string"||!m.id||!["user","assistant"].includes(m.role)||typeof m.content!=="string") ||
      input.messages.at(-1)?.role!=="user" || (input.system!==undefined && typeof input.system!=="string")) {
    throw new TransportFailure("protocol","Invalid chat messages",false);
  }
  return {...input,profile};
}
function errorPayload(error:unknown, signal:AbortSignal):Payload {
  if(signal.aborted || (error instanceof TransportFailure && error.category==="canceled")) return {type:"canceled"};
  if(error instanceof TransportFailure) return {type:"error",category:error.category as Exclude<typeof error.category,"canceled">,message:error.message,retryable:error.retryable};
  return {type:"error",category:"protocol",message:"Invalid or incomplete model stream",retryable:false};
}

export function makeAdapter(protocol:ProviderProtocol,build:Builder,parse:Parser):ProviderAdapter {
  return {
    async *stream(input,signal) {
      const identity={requestId:input.requestId,sessionId:input.sessionId};
      try {
        if(signal.aborted) {yield {...identity,type:"canceled"};return;}
        const request=checkedRequest(input,protocol);
        const events=parse(parseSse(streamHttp(normalizeEndpoint(request.profile),build(request),signal,request.profile)));
        for await(const payload of events) {
          if(signal.aborted) { yield {...identity,type:"canceled"};return; }
          yield {...identity,...payload};
          if(payload.type==="done"||payload.type==="error"||payload.type==="canceled") return;
        }
        throw incomplete();
      } catch(error) { yield {...identity,...errorPayload(error,signal)}; }
    }
  };
}
