import {render,screen,fireEvent,waitFor} from "@testing-library/react";
import {it,expect} from "vitest";
import {ChatPanel} from "../src/chat/ChatPanel";
import {BridgeClient} from "../src/bridge/client";
import {createMockHost} from "../src/bridge/mockHost";
it("rejects a key on HTTP, permits a keyless connection, and shows only key status on HTTPS",async()=>{
  const seen:Array<{method:string;payload:unknown}>=[];
  const host=createMockHost({onRequest:(method,payload)=>seen.push({method,payload}),clipboard:async()=>{}});
  const bridge=new BridgeClient(host.transport,2000);
  const result=render(<ChatPanel bridge={bridge} mock/>);
  try {
    await screen.findByRole("combobox",{name:"模型"});
    fireEvent.click(screen.getByRole("button",{name:"供应商设置"}));
    fireEvent.click(screen.getByRole("button",{name:"新增供应商"}));
    fireEvent.change(screen.getByLabelText("供应商名称"),{target:{value:"我的网关"}});
    fireEvent.change(screen.getByLabelText("协议"),{target:{value:"anthropic-messages"}});
    fireEvent.change(screen.getByLabelText("Base URL"),{target:{value:"http://gateway.example:15000/api/v1/"}});
    fireEvent.change(screen.getByLabelText("Model ID"),{target:{value:"custom-model"}});
    fireEvent.change(screen.getByLabelText("API Key"),{target:{value:"fake-key-for-ui-test"}});
    fireEvent.click(screen.getByRole("button",{name:"保存供应商"}));
    await screen.findByText("配置了 API Key 的供应商必须使用 HTTPS。");
    expect(screen.getByLabelText("API Key")).toHaveValue("");
    expect(host.snapshot().profiles.some(p=>p.name==="我的网关")).toBe(false);
    fireEvent.click(screen.getByRole("button",{name:"保存供应商"}));
    await screen.findByText("供应商已保存");
    expect(screen.getByText("密钥未配置")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"测试连接"}));
    await screen.findByText("Mock 连接测试通过（未调用模型）");
    fireEvent.click(screen.getByRole("button",{name:"返回聊天"}));
    await waitFor(()=>expect(screen.getByRole("combobox",{name:"模型"})).toHaveDisplayValue("我的网关 · custom-model"));
    fireEvent.change(screen.getByRole("textbox",{name:"消息"}),{target:{value:"keyless chat"}});
    expect(screen.getByRole("button",{name:"发送"})).toBeEnabled();
    fireEvent.click(screen.getByRole("button",{name:"供应商设置"}));
    fireEvent.change(screen.getByLabelText("Base URL"),{target:{value:"https://gateway.example/api/v1/"}});
    fireEvent.change(screen.getByLabelText("API Key"),{target:{value:"fake-key-for-ui-test"}});
    fireEvent.click(screen.getByRole("button",{name:"保存供应商"}));
    await screen.findByText("密钥已配置");
    expect(screen.getByLabelText("API Key")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Base URL"),{target:{value:"http://gateway.example/api/v1/"}});
    fireEvent.click(screen.getByRole("button",{name:"保存供应商"}));
    await screen.findByText("配置了 API Key 的供应商必须使用 HTTPS。");
    expect(host.snapshot().profiles.find(p=>p.name==="我的网关")).toMatchObject({
      baseUrl:"https://gateway.example/api/v1/",hasKey:true
    });
    expect(JSON.stringify(host.snapshot())).not.toContain("fake-key-for-ui-test");
    expect(JSON.stringify(seen)).not.toContain("fake-key-for-ui-test");
    expect(localStorage.length).toBe(0);
  }finally{result.unmount();bridge.dispose();host.dispose();}
});
