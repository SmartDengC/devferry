import {render,screen,fireEvent} from "@testing-library/react";
import {expect,it,vi} from "vitest";
import {MarkdownMessage} from "../src/components/MarkdownMessage";
it("does not render raw HTML, javascript links or remote images; copies only explicit code",()=>{
  const copy=vi.fn(async()=>{});
  const source="<script>bad()</script>\n\n<img src=\"https://evil.test/a\">\n\n[bad](javascript:alert%281%29)\n\n![remote](https://evil.test/img)\n\n```ts\nconst n = 1;\n```";
  const {container}=render(<MarkdownMessage text={source} onCopy={copy}/>);
  expect(container.querySelector("script,img,a[href]")).toBeNull();
  expect(container.querySelector("code")).toHaveTextContent("const n = 1;");
  expect(copy).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"复制代码"}));
  expect(copy).toHaveBeenCalledWith("const n = 1;\n");
});

it("discards unexpected credentials from public host responses and rejects credential-bearing URL",async()=>{
  const {publicProfile,sessionSnapshot}=await import("../src/bridge/publicViews");
  const p={id:"p",name:"mock",protocol:"openai-chat",baseUrl:"https://example.test/v1",modelId:"model",maxOutputTokens:4096,timeoutMs:60000,proxyMode:"direct",hasKey:true,apiKey:"hidden-key"};
  expect(publicProfile(p)).not.toHaveProperty("apiKey");
  expect(()=>publicProfile({...p,baseUrl:"https://user:password@example.test"})).toThrow();
  expect(JSON.stringify(sessionSnapshot({id:"s",title:"hello",apiKey:"hidden-key",messages:[{id:"m",role:"user",content:"text",apiKey:"hidden-key"}]}))).not.toContain("hidden-key");
});
