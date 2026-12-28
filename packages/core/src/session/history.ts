import { randomUUID } from "node:crypto";
import type { ChatEvent, ChatMessage, SelectionContext } from "@assistant/protocol";

function copy(history:ChatMessage[]):ChatMessage[] {
  return history.map(({id,role,content})=>({id,role,content}));
}

/** Host supplies committed history and an explicitly confirmed selection, never workspace files. */
export function buildMessages(history:ChatMessage[],prompt:string,context?:SelectionContext):ChatMessage[] {
  if(typeof prompt!=="string"||!prompt.trim())throw new Error("Chat prompt is empty");
  let content=prompt;
  if(context!==undefined) {
    if(typeof context.path!=="string"||typeof context.text!=="string"||!context.text)throw new Error("Invalid selected context");
    const description=JSON.stringify({path:context.path,...(context.language?{language:context.language}:{})});
    content=`Selected code ${description}:\n${context.text}\n\nUser question:\n${prompt}`;
  }
  return [...copy(history),{id:randomUUID(),role:"user",content}];
}

/** Resend the same user message; do not duplicate it after a completed or canceled answer. */
export function regenerateHistory(history:ChatMessage[]):ChatMessage[] {
  const result=copy(history);
  if(result.at(-1)?.role==="assistant")result.pop();
  return result;
}

/** The host persists sent user messages and only a successfully completed assistant turn. */
export function finalizeHistory(messages:ChatMessage[],events:ChatEvent[]):ChatMessage[] {
  const result=copy(messages);
  let text="";
  const first=events[0];
  for(const event of events) {
    if(event.requestId!==first.requestId||event.sessionId!==first.sessionId)throw new Error("Mixed chat event identities");
    if(event.type==="delta")text+=event.text;
    else if(event.type==="done") {
      if(text) result.push({id:randomUUID(),role:"assistant",content:text});
      return result;
    } else if(event.type==="error"||event.type==="canceled")return result;
  }
  return result;
}
