import { expect,it } from "vitest";
import { chatReducer, emptyChat, describeError } from "../src/chat/state";
import type { ChatEvent } from "@assistant/protocol";
const first={requestId:"r1",sessionId:"s1"};
const delta=(text:string,id=first):ChatEvent=>({...id,type:"delta",text});
it("ignores old session/request events and applies exactly one terminal",()=>{
  let state=chatReducer(emptyChat,{type:"load",session:{id:"s1",title:"New",messages:[]}});
  state=chatReducer(state,{type:"start",requestId:"r1",prompt:"hello",userId:"u1"});
  state=chatReducer(state,{type:"event",event:delta("你")});
  state=chatReducer(state,{type:"event",event:delta("late",{requestId:"old",sessionId:"s1"})});
  state=chatReducer(state,{type:"event",event:delta("other",{requestId:"r1",sessionId:"other"})});
  state=chatReducer(state,{type:"event",event:{...first,type:"canceled"}});
  state=chatReducer(state,{type:"event",event:delta("late")});
  expect(state.turn?.text).toBe("你");expect(state.turn?.phase).toBe("canceled");expect(state.messages).toHaveLength(1);
  state=chatReducer(state,{type:"start",requestId:"r2",regenerate:true});
  state=chatReducer(state,{type:"event",event:delta("new",{...first,requestId:"r2"})});
  state=chatReducer(state,{type:"event",event:{...first,requestId:"r2",type:"done",reason:"stop"}});
  expect(state.messages.map(m=>m.content)).toEqual(["hello","new"]);
  expect(state.turn?.phase).toBe("done");
});
it("provides safe understandable auth, rate limit, timeout labels",()=>{
  for(const [category,text] of [["auth","认证"],["rate_limit","限流"],["timeout","超时"]] as const)
    expect(describeError({...first,type:"error",category,message:"fake-key",retryable:true})).toContain(text);
  expect(describeError({...first,type:"error",category:"auth",message:"fake-key",retryable:false})).not.toContain("fake-key");
});
