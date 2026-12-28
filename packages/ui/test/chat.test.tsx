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
