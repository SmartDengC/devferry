import type { ChatEvent, ChatMessage, SessionSnapshot } from "@assistant/protocol";

export interface Turn {
  requestId:string;
  phase:"streaming"|"done"|"error"|"canceled";
  text:string;
  acceptance:"pending"|"unknown"|"accepted";
  intent?:{prompt?:string;userId?:string;regenerate?:boolean};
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
  | {type:"accepted"|"unknown"|"rejected";requestId:string}
  | {type:"sync";requestId:string;session:SessionSnapshot}
  | {type:"event";event:ChatEvent};

export function describeError(event:Extract<ChatEvent,{type:"error"}>):string {
  switch(event.category){
    case "auth":return "认证失败，请检查 API Key。";
    case "rate_limit":return "供应商限流，请稍后重试。";
    case "timeout":return "模型请求超时，可以重新生成。";
    case "network":return "网络连接失败，请检查网络和代理。";
    case "protocol":return "模型协议响应异常。";
    case "provider":return "模型供应商返回错误。";
    default:
      if(event.message==="History changed in another window; reload session")return "其他窗口已更改会话，未覆盖本地历史。请重新加载会话。";
      if(event.message==="History is busy; reload session")return "本地历史正被其他窗口使用，请重新加载会话核对。";
      if(event.message==="Session limit reached")return "会话已达到大小限制，原有历史未截断。请开启新会话继续。";
      return "Chat Core 执行失败。";
  }
}
function accept(state:ChatState):ChatState {
  const turn=state.turn;
  if(!turn||turn.acceptance==="accepted"||!turn.intent)return state;
  const {regenerate,prompt,userId}=turn.intent;
  const messages=[...state.messages];
  let title=state.title;
  if(regenerate){if(messages.at(-1)?.role==="assistant")messages.pop();}
  else if(prompt&&userId){
    if(!messages.length&&title===emptyChat.title)title=prompt.trim().slice(0,40);
    messages.push({id:userId,role:"user",content:prompt});
  }
  return {...state,messages,title,turn:{...turn,acceptance:"accepted",intent:undefined}};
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
    if(action.regenerate){
      const last=state.messages.at(-1),user=last?.role==="assistant"?state.messages.at(-2):last;
      if(user?.role!=="user")return state;
    }else if(!action.prompt?.trim()||!action.userId)return state;
    // Keep the previous answer and draft intact until correlated host acceptance.
    return {...state,turn:{requestId:action.requestId,phase:"streaming",text:"",acceptance:"pending",intent:{prompt:action.prompt,userId:action.userId,regenerate:action.regenerate}}};
  }
  if(action.type==="sync"){
    return state.turn?.requestId===action.requestId&&state.turn.phase!=="streaming"&&state.sessionId===action.session.id
      ?{...state,title:action.session.title,messages:action.session.messages}:state;
  }
  if(action.type==="accepted"||action.type==="unknown"||action.type==="rejected"){
    const turn=state.turn;
    if(!turn||turn.requestId!==action.requestId||turn.phase!=="streaming"||turn.acceptance==="accepted")return state;
    if(action.type==="accepted")return accept(state);
    if(action.type==="rejected")return {...state,turn:undefined};
    return {...state,turn:{...turn,acceptance:"unknown"}};
  }
  if(action.type!=="event")return state;
  const event=action.event,previous=state.turn;
  if(!previous||previous.phase!=="streaming"||event.sessionId!==state.sessionId||event.requestId!==previous.requestId)return state;
  // The host emits events only after durable commit, even if an ack was delayed/lost.
  state=accept(state);
  const turn=state.turn!;
  switch(event.type){
    case "delta":return {...state,turn:{...turn,text:turn.text+event.text}};
    case "usage":return {...state,turn:{...turn,inputTokens:event.inputTokens??turn.inputTokens,outputTokens:event.outputTokens??turn.outputTokens}};
    case "done":return {...state,messages:turn.text?[...state.messages,{id:turn.requestId+":assistant",role:"assistant",content:turn.text}]:state.messages,turn:{...turn,phase:"done",reason:event.reason}};
    case "error":return {...state,turn:{...turn,phase:"error",error:describeError(event)}};
    case "canceled":return {...state,turn:{...turn,phase:"canceled"}};
  }
}
