import { asRecord, decode, finishReason, incomplete, makeAdapter, streamError, tokenCount, type Payload } from "./adapter";
import type { SseEvent } from "../network/sse";

async function* parseAnthropic(events:AsyncIterable<SseEvent>):AsyncIterable<Payload> {
  let reason:string|undefined;
  let inputTokens:number|undefined;
  let outputTokens:number|undefined;
  const blocks=new Map<number,string>();
  for await(const event of events) {
    if(!event.data.trim()) continue;
    const obj=decode(event.data);
    const type=typeof obj.type==="string"?obj.type:event.event;
    if(type==="error"||event.event==="error") throw streamError(obj.error??obj);
    if(type==="message_stop") {
      if(!reason)throw incomplete();
      yield {type:"done",reason:finishReason(reason)};
      return;
    }
    const index=typeof obj.index==="number"&&Number.isSafeInteger(obj.index)&&obj.index>=0?obj.index:undefined;
    if(type==="content_block_start"&&index!==undefined&&!blocks.has(index)) {
      const block=asRecord(obj.content_block);
      if(typeof block?.type==="string") blocks.set(index,block.type);
      if(!reason&&block?.type==="text"&&typeof block.text==="string"&&block.text) yield {type:"delta",text:block.text};
    }
    if(type==="content_block_delta"&&index!==undefined&&!reason) {
      const delta=asRecord(obj.delta), blockType=blocks.get(index);
      if((blockType===undefined||blockType==="text")&&delta?.type==="text_delta"&&typeof delta.text==="string"&&delta.text) yield {type:"delta",text:delta.text};
    }
    // Keep closed indices so a late or malformed delta cannot become an untyped text block.
    if(type==="content_block_stop"&&index!==undefined) blocks.set(index,"closed");
    if(type==="message_delta") {
      const delta=asRecord(obj.delta);
      if(typeof delta?.stop_reason==="string"&&delta.stop_reason) reason=delta.stop_reason;
    }
    const usage=type==="message_start"?asRecord(asRecord(obj.message)?.usage):type==="message_delta"?asRecord(obj.usage):undefined;
    if(usage) {
      const input=tokenCount(usage.input_tokens),output=tokenCount(usage.output_tokens);
      if(input!==undefined||output!==undefined) {
        inputTokens=input??inputTokens; outputTokens=output??outputTokens;
        yield {type:"usage",...(inputTokens!==undefined?{inputTokens}:{}),...(outputTokens!==undefined?{outputTokens}:{})};
      }
    }
  }
  throw incomplete();
}

export const anthropicAdapter = makeAdapter("anthropic-messages",request=>({
  headers:{"content-type":"application/json",accept:"text/event-stream","anthropic-version":"2023-06-01",...(request.apiKey?{"x-api-key":request.apiKey}:{})},
  body:JSON.stringify({
    model:request.profile.modelId,...(request.system!==undefined?{system:request.system}:{}),
    messages:request.messages.map(({role,content})=>({role,content})),
    stream:true,max_tokens:request.profile.maxOutputTokens
  })
}),parseAnthropic);
