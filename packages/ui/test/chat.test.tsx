import {render,screen,fireEvent,waitFor,within} from "@testing-library/react";
import {it,expect} from "vitest";
import {ChatPanel} from "../src/chat/ChatPanel";
import {BridgeClient} from "../src/bridge/client";
import {createMockHost} from "../src/bridge/mockHost";

async function setup(delayMs=20){
  const seen:Array<{method:string;payload:unknown}>=[];
  const host=createMockHost({delayMs,onRequest:(method,payload)=>seen.push({method,payload}),clipboard:async()=>{}});
  const bridge=new BridgeClient(host.transport,2000);
  const result=render(<ChatPanel bridge={bridge} mock/>);
  await screen.findByRole("combobox",{name:"模型"});
  return {host,bridge,seen,close:()=>{result.unmount();bridge.dispose();host.dispose();}};
}
it("previews a shortcut selection without replacing the draft or sending a message",async()=>{
  const app=await setup();
  try{
    const input=screen.getByRole("textbox",{name:"消息"});
    fireEvent.change(input,{target:{value:"解释这段代码"}});
    fireEvent.click(screen.getByRole("button",{name:"供应商设置"}));
    fireEvent(window,new Event("devferry:editor-selection"));
    expect(await screen.findByText("demo/Example.ts")).toBeInTheDocument();
    expect(screen.getByRole("textbox",{name:"消息"})).toHaveValue("解释这段代码");
    expect(screen.getByRole("textbox",{name:"消息"})).toHaveFocus();
    expect(app.seen).toContainEqual({method:"context.getSelection",payload:{source:"shortcut"}});
    expect(app.seen.some(x=>x.method==="chat.start")).toBe(false);
  }finally{app.close();}
});
it("streams, completes, regenerates without duplicate user message, opens and deletes history",async()=>{
  const app=await setup();
  try{
    fireEvent.change(screen.getByRole("textbox",{name:"消息"}),{target:{value:"第一轮问题"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText("正在生成");
    await screen.findByText("生成完成");
    expect(screen.getAllByText("第一轮问题",{exact:true}).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button",{name:"重新生成"}));
    await screen.findByText("生成完成");
    const messages=screen.getByRole("log",{name:"对话消息"});
    expect(within(messages).getAllByText("第一轮问题",{exact:true})).toHaveLength(1);
    fireEvent.click(screen.getByRole("button",{name:"新建会话"}));
    await waitFor(()=>expect(screen.getByRole("log",{name:"对话消息"})).not.toHaveTextContent("第一轮问题"));
    fireEvent.click(screen.getByRole("button",{name:"第一轮问题"}));
    await waitFor(()=>expect(screen.getByRole("log",{name:"对话消息"})).toHaveTextContent("第一轮问题"));
    fireEvent.click(screen.getByRole("button",{name:"删除当前会话"}));
    fireEvent.click(screen.getByRole("button",{name:"确认删除"}));
    await waitFor(()=>expect(screen.queryByRole("button",{name:"第一轮问题"})).not.toBeInTheDocument());
    expect(app.seen.some(x=>x.method==="chat.regenerate")).toBe(true);
    expect(app.seen.some(x=>x.method==="chat.delete")).toBe(true);
  }finally{app.close();}
});
it("follows streaming replies only while the reader is near the bottom",async()=>{
  const app=await setup(100);
  try{
    const log=screen.getByRole("log",{name:"对话消息"});
    let height=1000;
    Object.defineProperties(log,{clientHeight:{value:400},scrollHeight:{get:()=>height}});
    fireEvent.change(screen.getByRole("textbox",{name:"消息"}),{target:{value:"滚动测试"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    expect(log.scrollTop).toBe(600);

    log.scrollTop=180;
    fireEvent.scroll(log);
    height=1200;
    await within(log).findByText("流式响应演示");
    expect(log.scrollTop).toBe(180);

    log.scrollTop=800;
    fireEvent.scroll(log);
    height=1400;
    await within(log).findByText("正在通过共享 Chat 界面接收模拟数据。");
    expect(log.scrollTop).toBe(1000);

    log.scrollTop=200;
    fireEvent.scroll(log);
    await screen.findByText("生成完成");
    expect(log.scrollTop).toBe(200);
  }finally{app.close();}
});
it("previews/removes selection before sending and stops a live answer",async()=>{
  const app=await setup(100);
  try{
    fireEvent.click(screen.getByRole("button",{name:"添加选中代码"}));
    expect(await screen.findByText("demo/Example.ts")).toBeInTheDocument();
    expect(screen.getByText(/const example/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"移除选中代码"}));
    expect(screen.queryByText("demo/Example.ts")).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox",{name:"消息"}),{target:{value:"stop me"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText("正在生成");
    fireEvent.click(screen.getByRole("button",{name:"停止生成"}));
    await screen.findByText("已停止");
    const start=app.seen.find(x=>x.method==="chat.start");
    expect(start?.payload).not.toHaveProperty("selection");
    expect(app.seen.some(x=>x.method==="chat.cancel")).toBe(true);
  }finally{app.close();}
});
it("sends on Enter without submitting during IME composition or Shift+Enter",async()=>{
  const app=await setup();
  try{
    const input=screen.getByRole("textbox",{name:"消息"});
    fireEvent.change(input,{target:{value:"你好\n这是第二行"}});
    expect(fireEvent.keyDown(input,{key:"Enter",shiftKey:true})).toBe(true);
    expect(fireEvent.keyDown(input,{key:"Enter",isComposing:true})).toBe(true);
    expect(fireEvent.keyDown(input,{key:"Enter",keyCode:229})).toBe(true);
    expect(app.seen.filter(x=>x.method==="chat.start")).toHaveLength(0);
    expect(fireEvent.keyDown(input,{key:"Enter"})).toBe(false);
    await screen.findByText("生成完成");
    const starts=app.seen.filter(x=>x.method==="chat.start");
    expect(starts).toHaveLength(1);
    expect(starts[0]?.payload).toMatchObject({prompt:"你好\n这是第二行"});
  }finally{app.close();}
});
it("sends only explicitly selected context and model ID",async()=>{
  const app=await setup();
  try{
    fireEvent.change(screen.getByRole("combobox",{name:"模型"}),{target:{value:"mock-anthropic"}});
    fireEvent.click(screen.getByRole("button",{name:"添加选中代码"}));
    await screen.findByText("demo/Example.ts");
    fireEvent.change(screen.getByRole("textbox",{name:"消息"}),{target:{value:"解释代码"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText("生成完成");
    expect(app.seen.find(x=>x.method==="chat.start")?.payload).toMatchObject({
      profileId:"mock-anthropic",prompt:"解释代码",selection:{path:"demo/Example.ts",text:expect.stringContaining("const example")}
    });
  }finally{app.close();}
});

it.each([["auth","认证失败，请检查 API Key。"],["rate_limit","供应商限流，请稍后重试。"],["timeout","模型请求超时，可以重新生成。"]] as const)("shows safe %s errors in rendered chat",async(category,label)=>{
  const host=createMockHost({delayMs:5,errorCategory:category,clipboard:async()=>{}});
  const bridge=new BridgeClient(host.transport,2000);
  const result=render(<ChatPanel bridge={bridge} mock/>);
  try{
    await screen.findByRole("combobox",{name:"模型"});
    fireEvent.change(screen.getByRole("textbox",{name:"消息"}),{target:{value:"error test"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    expect(await screen.findByText(label)).toBeInTheDocument();
    expect(screen.getByRole("button",{name:"重新生成"})).toBeEnabled();
    expect(JSON.stringify(host.snapshot())).not.toContain("流式响应演示");
  }finally{result.unmount();bridge.dispose();host.dispose();}
});

it("renames a session inline and cancels on Escape",async()=>{
  const app=await setup();
  try{
    fireEvent.click(screen.getByRole("button",{name:"重命名会话 新会话"}));
    const input=screen.getByRole("textbox",{name:"编辑会话名称"});
    fireEvent.change(input,{target:{value:"被取消的标题"}});
    fireEvent.keyDown(input,{key:"Escape"});
    expect(screen.queryByRole("textbox",{name:"编辑会话名称"})).not.toBeInTheDocument();
    expect(app.seen.filter(x=>x.method==="chat.rename")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button",{name:"重命名会话 新会话"}));
    const nextInput=screen.getByRole("textbox",{name:"编辑会话名称"});
    fireEvent.change(nextInput,{target:{value:"溢出检查讨论"}});
    fireEvent.keyDown(nextInput,{key:"Enter"});
    await waitFor(()=>expect(screen.getByRole("heading",{name:"溢出检查讨论"})).toBeInTheDocument());
    expect(screen.getByRole("button",{name:"溢出检查讨论"})).toBeInTheDocument();
    expect(app.seen.some(x=>x.method==="chat.rename"&&JSON.stringify(x.payload).includes("溢出检查讨论"))).toBe(true);
    fireEvent.change(screen.getByRole("textbox",{name:"消息"}),{target:{value:"first question"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText("生成完成");
    expect(screen.getByRole("heading",{name:"溢出检查讨论"})).toBeInTheDocument();
  }finally{app.close();}
});

it("toggles dark theme manually and responds to host theme events",async()=>{
  const app=await setup();
  try{
    expect(document.documentElement.dataset.theme).toBe("light");
    fireEvent.click(screen.getByRole("button",{name:"切换暗色主题"}));
    expect(document.documentElement.dataset.theme).toBe("dark");
    fireEvent.click(screen.getByRole("button",{name:"切换亮色主题"}));
    expect(document.documentElement.dataset.theme).toBe("light");
    window.dispatchEvent(new CustomEvent("devferry:theme",{detail:"dark"}));
    await waitFor(()=>expect(document.documentElement.dataset.theme).toBe("dark"));
  }finally{
    delete document.documentElement.dataset.theme;
    app.close();
  }
});

it("follows VS Code host theme class and hides the manual theme toggle",async()=>{
  document.documentElement.dataset.host="vscode";
  document.body.classList.add("vscode-dark");
  const app=await setup();
  try{
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.queryByRole("button",{name:/切换(亮|暗)色主题/})).not.toBeInTheDocument();
  }finally{
    delete document.documentElement.dataset.host;
    delete document.documentElement.dataset.theme;
    document.body.classList.remove("vscode-dark");
    app.close();
  }
});

it("quotes selected reply text into prompt via context menu and Cmd/Ctrl+L",async()=>{
  const app=await setup();
  try{
    const input=screen.getByRole("textbox",{name:"消息"});
    fireEvent.change(input,{target:{value:"第一轮"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText("生成完成");
    const replyEl=screen.getByText(/流式响应演示/);
    const selectReply=(text:string)=>{
      const range=document.createRange();
      range.selectNodeContents(replyEl);
      const sel=window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      // jsdom Range.toString() works on text nodes; verify selection is non-empty
      expect(sel.toString()).toContain(text);
    };

    const browse=screen.getByRole("button",{name:"浏览对话"});
    const log=screen.getByRole("log",{name:"对话消息"});
    browse.focus();
    fireEvent.click(browse);
    expect(log).toHaveFocus();
    selectReply("流式响应演示");
    expect(fireEvent.keyDown(log,{key:"F10",shiftKey:true})).toBe(false);
    const actions=screen.getByRole("group",{name:"选中内容操作"});
    const quote=screen.getByRole("button",{name:/引用到提问/});
    expect(quote).toHaveFocus();
    fireEvent.keyDown(quote,{key:"Escape"});
    expect(actions).not.toBeInTheDocument();
    expect(log).toHaveFocus();
    selectReply("流式响应演示");
    fireEvent.contextMenu(replyEl);
    fireEvent.click(screen.getByRole("button",{name:/引用到提问/}));
    expect(input).toHaveValue("> 流式响应演示\n\n");

    selectReply("流式响应演示");
    fireEvent.keyDown(window,{key:"l",ctrlKey:true});
    expect(input).toHaveValue("> 流式响应演示\n\n> 流式响应演示\n\n");
  }finally{app.close();}
});

// Intercept only synthetic local bridge traffic; no provider requests.
async function failureSetup({reject,dropAck=false,dropEvents=false,loseStart=false,rejectAtHost=false}:{reject?:"chat.start"|"chat.regenerate";dropAck?:boolean;dropEvents?:boolean;loseStart?:boolean;rejectAtHost?:boolean}){
  const host=createMockHost({delayMs:5});
  const seen:string[]=[];let receive:(m:unknown)=>void=()=>{};let failed=false;
  const dropped=new Set<string>();
  const bridge=new BridgeClient({
    send(message){
      seen.push(message.method);
      if(!failed&&message.method===reject){failed=true;queueMicrotask(()=>receive({version:1,id:message.id,ok:false,error:"fixture rejection"}));return;}
      if(dropAck&&(message.method==="chat.start"||message.method==="chat.regenerate"))dropped.add(message.id);
      if(message.method==="chat.start"&&loseStart)return;
      if(message.method==="chat.start"&&rejectAtHost){host.transport.send({...message,payload:{...(message.payload as object),profileId:"missing-fixture"}});return;}
      host.transport.send(message);
    },
    subscribe(listener){receive=listener;return host.transport.subscribe(value=>{
      const m=value as {id:string;method?:string};
      if(dropped.has(m.id)||(dropEvents&&m.method==="chat.event"))return;
      listener(value);
    });}
  },75);
  const result=render(<ChatPanel bridge={bridge} mock/>);
  await waitFor(()=>expect(screen.getByRole("button",{name:"添加选中代码"})).toBeEnabled());
  return {host,seen,close:()=>{result.unmount();bridge.dispose();host.dispose();}};
}
it("definitive rejection keeps the exact draft and selected context without a phantom turn",async()=>{
  const app=await failureSetup({reject:"chat.start"});
  try{
    fireEvent.click(screen.getByRole("button",{name:"添加选中代码"}));
    await screen.findByText("demo/Example.ts");
    const input=screen.getByRole("textbox",{name:"消息"});
    fireEvent.change(input,{target:{value:"  first question  \n"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText(/Host 拒绝了此次请求/);
    expect(input).toBeEnabled();
    expect(input).not.toHaveAttribute("readonly");
    expect(input).toHaveValue("  first question  \n");
    expect(screen.getByText("demo/Example.ts")).toBeInTheDocument();
    expect(screen.getByRole("log")).not.toHaveTextContent("first question");
    expect(screen.queryByRole("button",{name:"重新生成"})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText("生成完成");
    expect(app.host.snapshot().sessions[0].messages.map(m=>m.role)).toEqual(["user","assistant"]);
    expect(app.host.snapshot().sessions[0].messages[0].content).toContain("const example");
  }finally{app.close();}
});
it("rejected regenerate leaves the previously committed assistant reply visible",async()=>{
  const app=await failureSetup({reject:"chat.regenerate"});
  try{
    fireEvent.change(screen.getByRole("textbox",{name:"消息"}),{target:{value:"original"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText("生成完成");
    const answer=screen.getByRole("log").textContent;
    fireEvent.click(screen.getByRole("button",{name:"重新生成"}));
    await waitFor(()=>expect(screen.getByRole("button",{name:"重新生成"})).toBeEnabled());
    expect(screen.getByRole("log").textContent).toBe(answer);
    expect(app.host.snapshot().sessions[0].messages).toHaveLength(2);
  }finally{app.close();}
});
it("a matching terminal received before the lost ack proves acceptance",async()=>{
  const app=await failureSetup({dropAck:true});
  try{
    const input=screen.getByRole("textbox",{name:"消息"});
    fireEvent.change(input,{target:{value:"event accepted"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText("生成完成");
    expect(input).toHaveValue("");
    expect(app.host.snapshot().sessions[0].messages).toHaveLength(2);
    expect(app.seen.filter(m=>m==="chat.start")).toHaveLength(1);
  }finally{app.close();}
});
it("lost ack and events block duplicate sends, but status reconciliation restores durable history",async()=>{
  const app=await failureSetup({dropAck:true,dropEvents:true});
  try{
    const input=screen.getByRole("textbox",{name:"消息"});
    fireEvent.change(input,{target:{value:"unknown start"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    const status=screen.getByRole("status");
    expect(status.tagName).toBe("OUTPUT");
    await within(status).findByText("发送状态未确认");
    expect(input).toHaveValue("unknown start");
    expect(screen.queryByRole("button",{name:"发送"})).not.toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"重新生成"})).not.toBeInTheDocument();
    await waitFor(()=>expect(app.host.snapshot().sessions[0].messages).toHaveLength(2));
    fireEvent.click(screen.getByRole("button",{name:"检查发送状态"}));
    await within(status).findByText("生成完成");
    await within(screen.getByRole("log")).findByText("流式响应演示");
    expect(input).toHaveValue("");
    expect(app.seen.filter(m=>m==="chat.start")).toHaveLength(1);
    expect(app.host.snapshot().sessions[0].messages).toHaveLength(2);
  }finally{app.close();}
});

it("a missing request is not proof of rejection: checking never resends or enables regeneration",async()=>{
  const app=await failureSetup({loseStart:true});
  try{
    fireEvent.change(screen.getByRole("textbox",{name:"消息"}),{target:{value:"unsure"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText(/发送状态未确认/);
    fireEvent.click(screen.getByRole("button",{name:"检查发送状态"}));
    expect(await screen.findByText(/尚无法确认此次请求是否送达/)).toBeInTheDocument();
    expect(screen.getByRole("textbox",{name:"消息"})).toHaveValue("unsure");
    expect(screen.queryByRole("button",{name:"发送"})).not.toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"重新生成"})).not.toBeInTheDocument();
    expect(app.seen.filter(m=>m==="chat.start")).toHaveLength(1);
    expect(app.host.snapshot().sessions[0].messages).toHaveLength(0);
  }finally{app.close();}
});
it("a rejected status after lost negative ack unlocks the original draft safely",async()=>{
  const app=await failureSetup({dropAck:true,rejectAtHost:true});
  try{
    fireEvent.click(screen.getByRole("button",{name:"添加选中代码"}));
    await screen.findByText("demo/Example.ts");
    fireEvent.change(screen.getByRole("textbox",{name:"消息"}),{target:{value:"rejected draft"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText(/发送状态未确认/);
    fireEvent.click(screen.getByRole("button",{name:"检查发送状态"}));
    await screen.findByText(/Host 拒绝了此次请求/);
    expect(screen.getByRole("textbox",{name:"消息"})).toHaveValue("rejected draft");
    expect(screen.getByText("demo/Example.ts")).toBeInTheDocument();
    expect(screen.getByRole("button",{name:"发送"})).toBeEnabled();
    expect(app.seen.filter(m=>m==="chat.start")).toHaveLength(1);
    expect(app.host.snapshot().sessions[0].messages).toHaveLength(0);
  }finally{app.close();}
});

it("IDEA attaches current file and selection, removes one before sending",async()=>{
  document.documentElement.dataset.host="jetbrains";
  const app=await setup();
  try{
    fireEvent.click(screen.getByRole("button",{name:"添加当前文件"}));
    await screen.findByText("demo/Current.java");
    fireEvent.click(screen.getByRole("button",{name:"添加选中代码"}));
    await screen.findByText("demo/Example.ts");
    expect(screen.getByText("demo/Current.java")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"移除 demo/Current.java"}));
    await waitFor(()=>expect(screen.queryByText("demo/Current.java")).not.toBeInTheDocument());
    fireEvent.change(screen.getByRole("textbox",{name:"消息"}),{target:{value:"解释代码"}});
    fireEvent.click(screen.getByRole("button",{name:"发送"}));
    await screen.findByText("生成完成");
    expect(app.seen.find(x=>x.method==="chat.start")?.payload).toMatchObject({
      contexts:[{path:"demo/Example.ts",text:expect.stringContaining("const example")}]
    });
  }finally{app.close();delete document.documentElement.dataset.host;}
});
