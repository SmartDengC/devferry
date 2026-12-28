import { asRecord, decode, finishReason, incomplete, makeAdapter, streamError, tokenCount, type Payload } from "./adapter";
import type { SseEvent } from "../network/sse";

async function* parseOpenAI(events:AsyncIterable<SseEvent>):AsyncIterable<Payload> {
  let reason:string|undefined;
  for await(const event of events) {
    if(event.data.trim()==="[DONE]") {
      if(!reason) throw incomplete();
      yield {type:"done",reason:finishReason(reason)};
      return;
    }
    if(!event.data.trim()) continue;
    const obj=decode(event.data);
    if(obj.error!==undefined||event.event==="error") throw streamError(obj.error??obj);
    // We request a single answer, never mix other choice indices.
    const choices=Array.isArray(obj.choices)?obj.choices:[];
    const primary=choices.map(asRecord).find(choice=>choice?.index===0)??(choices.length===1&&asRecord(choices[0])?.index===undefined?asRecord(choices[0]):undefined);
    const delta=asRecord(primary?.delta);
    if(!reason && typeof delta?.content==="string" && delta.content) yield {type:"delta",text:delta.content};
    if(typeof primary?.finish_reason==="string" && primary.finish_reason) reason=primary.finish_reason;
    const usage=asRecord(obj.usage);
    const inputTokens=tokenCount(usage?.prompt_tokens),outputTokens=tokenCount(usage?.completion_tokens);
    if(inputTokens!==undefined||outputTokens!==undefined) yield {type:"usage",...(inputTokens!==undefined?{inputTokens}:{}),...(outputTokens!==undefined?{outputTokens}:{})};
  }
  throw incomplete();
}

export const openaiAdapter = makeAdapter("openai-chat", request=>({
  headers:{"content-type":"application/json",accept:"text/event-stream",...(request.apiKey?{authorization:`Bearer ${request.apiKey}`}:{})},
  body: JSON.stringify({
    model:request.profile.modelId, messages:[
      ...(request.system!==undefined?[{role:"system",content:request.system}]:[]),
      ...request.messages.map(({role,content})=>({role,content}))
    ],stream:true,max_tokens:request.profile.maxOutputTokens
  })
}),parseOpenAI);
