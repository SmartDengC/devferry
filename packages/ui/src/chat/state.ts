import type { ChatEvent, ChatMessage, SessionSnapshot } from "@assistant/protocol";

export interface Turn {
  requestId:string;
  phase:"streaming"|"done"|"error"|"canceled";
  text:string;
  error?:string;
  reason?:string;
  inputTokens?:number;
  outputTokens?:number;
}
export interface ChatState {
  sessionId:string; title:string; messages:ChatMessage[]; turn?:Turn;
}
export const emptyChat:ChatState={sessionId:"",title:"新会话",messages:[]};

export type ChatAction=
  | {type:"load";session:SessionSnapshot}
  | {type:"rename";sessionId:string;title:string}
  | {type:"start";requestId:string;prompt?:string;userId?:string;regenerate?:boolean}
  | {type:"event";event:ChatEvent};

export function describeError(event:Extract<ChatEvent,{type:"error"}>):string {
  switch(event.category){
    case "auth":return "认证失败，请检查 API Key。";
    case "rate_limit":return "供应商限流，请稍后重试。";
    case "timeout":return "模型请求超时，可以重新生成。";
    case "network":return "网络连接失败，请检查网络和代理。";
    case "protocol":return "模型协议响应异常。";
    case "provider":return "模型供应商返回错误。";
    default:return "Chat Core 执行失败。";
  }
}
export function chatReducer(state:ChatState,action:ChatAction):ChatState {
  if(action.type==="load"){
    return {sessionId:action.session.id,title:action.session.title,messages:action.session.messages.map(({id,role,content})=>({id,role,content}))};
  }
  if(action.type==="rename"){
    return state.sessionId===action.sessionId?{...state,title:action.title}:state;
  }
  if(action.type==="start"){
    if(!state.sessionId||state.turn?.phase==="streaming")return state;
    const messages=[...state.messages];
    let title=state.title;
    if(action.regenerate){
      if(messages.at(-1)?.role==="assistant")messages.pop();
      if(messages.at(-1)?.role!=="user")return state;
    }else{
      if(!action.prompt?.trim()||!action.userId)return state;
      if(!messages.length&&title===emptyChat.title)title=action.prompt.trim().slice(0,40);
      messages.push({id:action.userId,role:"user",content:action.prompt});
    }
    return {...state,messages,title,turn:{requestId:action.requestId,phase:"streaming",text:""}};
  }
  const event=action.event,turn=state.turn;
  if(!turn||turn.phase!=="streaming"||event.sessionId!==state.sessionId||event.requestId!==turn.requestId)return state;
  switch(event.type){
    case "delta":return {...state,turn:{...turn,text:turn.text+event.text}};
    case "usage":return {...state,turn:{...turn,inputTokens:event.inputTokens??turn.inputTokens,outputTokens:event.outputTokens??turn.outputTokens}};
    case "done":return {...state,messages:turn.text?[...state.messages,{id:turn.requestId+":assistant",role:"assistant",content:turn.text}]:state.messages,turn:{...turn,phase:"done",reason:event.reason}};
    case "error":return {...state,turn:{...turn,phase:"error",error:describeError(event)}};
    case "canceled":return {...state,turn:{...turn,phase:"canceled"}};
  }
}
