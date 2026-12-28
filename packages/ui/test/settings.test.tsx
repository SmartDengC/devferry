import {render,screen,fireEvent,waitFor} from "@testing-library/react";
import {it,expect} from "vitest";
import {ChatPanel} from "../src/chat/ChatPanel";
import {BridgeClient} from "../src/bridge/client";
import {createMockHost} from "../src/bridge/mockHost";
it("saves a remote HTTP Anthropic profile, clears Key, exposes only hasKey and permits test",async()=>{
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
    await screen.findByText("密钥已配置");
    expect(screen.getByLabelText("API Key")).toHaveValue("");
    expect(JSON.stringify(host.snapshot())).not.toContain("fake-key-for-ui-test");
    expect(JSON.stringify(seen)).not.toContain("fake-key-for-ui-test");
    expect(localStorage.length).toBe(0);
    fireEvent.click(screen.getByRole("button",{name:"测试连接"}));
    await screen.findByText("Mock 连接测试通过（未调用模型）");
    fireEvent.click(screen.getByRole("button",{name:"返回聊天"}));
    await waitFor(()=>expect(screen.getByRole("combobox",{name:"模型"})).toHaveDisplayValue("我的网关 · custom-model"));
  }finally{result.unmount();bridge.dispose();host.dispose();}
});
