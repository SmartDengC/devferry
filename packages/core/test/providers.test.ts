import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { getCACertificates,setDefaultCACertificates } from "node:tls";
import { createProvider } from "../src/provider";
import { validateProfile } from "../src/provider/endpoint";
import type { ChatEvent, PrivateChatRequest, ProviderProtocol } from "@assistant/protocol";
import { mockServer, collect, loopbackCertificate } from "./helpers/mockServer";

const identity={requestId:"request",sessionId:"session"};
const fixtures={
  "openai-chat":readFileSync(new URL("../../../tests/fixtures/openai/chat.sse",import.meta.url),"utf8"),
  "anthropic-messages":readFileSync(new URL("../../../tests/fixtures/anthropic/chat.sse",import.meta.url),"utf8")
};
const frame=(data:unknown,event?:string)=>(event?`event: ${event}\n`:"")+`data: ${JSON.stringify(data)}\n\n`;
const openai=(delta:unknown,finish_reason:unknown=null)=>frame({choices:[{index:0,delta,finish_reason}]});
const anthropic=(type:string,extra:Record<string,unknown>={})=>frame({type,...extra},type);

function request(baseUrl:string,protocol:ProviderProtocol):PrivateChatRequest {
  return {...identity,profile:validateProfile({id:"local",name:"Local",protocol,baseUrl,modelId:"mock-model"}),
    apiKey:"",system:"Be concise",messages:[{id:"u",role:"user",content:"你好"}]};
}
async function run(protocol:ProviderProtocol,response:string,status=200) {
  let received: {path?:string;headers?:Record<string,unknown>;body?:Record<string,unknown>}={};
  const m=await mockServer(async(req,res)=>{
    let raw="";
    for await(const chunk of req)raw+=chunk;
    received={path:req.url,headers:req.headers,body:JSON.parse(raw)};
    res.writeHead(status,{"content-type":"text/event-stream"});res.end(response);
  });
  try {
    const events=await collect(createProvider(protocol).stream(request(m.url.href,protocol),new AbortController().signal));
    return {events,received};
  } finally { await m.close(); }
}
function deltas(events:ChatEvent[]) {return events.flatMap(event=>event.type==="delta"?[event.text]:[]);}
function terminal(events:ChatEvent[]) {return events.filter(e=>["done","error","canceled"].includes(e.type));}

describe("real loopback model adapters",()=>{
  it("maps OpenAI request and incremental text",async()=>{
    const {events,received}=await run("openai-chat",fixtures["openai-chat"]);
    expect(received.path).toBe("/v1/chat/completions");
    expect(received.headers?.authorization).toBeUndefined();
    expect(received.body).toEqual({model:"mock-model",messages:[{role:"system",content:"Be concise"},{role:"user",content:"你好"}],stream:true,max_tokens:4096});
    expect(deltas(events)).toEqual(["你","好"]);
    expect(events).toContainEqual({...identity,type:"usage",inputTokens:7,outputTokens:2});
    expect(terminal(events)).toEqual([{...identity,type:"done",reason:"stop"}]);
  });
  it("maps Anthropic system, API version, usage and text blocks",async()=>{
    const {events,received}=await run("anthropic-messages",fixtures["anthropic-messages"]);
    expect(received.path).toBe("/v1/messages");
    expect(received.headers?.["x-api-key"]).toBeUndefined();
    expect(received.headers?.["anthropic-version"]).toBe("2023-06-01");
    expect(received.body).toEqual({model:"mock-model",system:"Be concise",messages:[{role:"user",content:"你好"}],stream:true,max_tokens:4096});
    expect(deltas(events)).toEqual(["你","好"]);
    expect(events).toContainEqual({...identity,type:"usage",inputTokens:7,outputTokens:2});
    expect(terminal(events)).toEqual([{...identity,type:"done",reason:"stop"}]);
  });
  it.each(["openai-chat","anthropic-messages"] as const)("maps %s HTTP auth/rate limit without leaking secret",async(protocol)=>{
    for(const [status,category] of [[401,"auth"],[429,"rate_limit"]] as const){
      const {events}=await run(protocol,"private fake-key",status);
      expect(terminal(events)).toEqual([expect.objectContaining({type:"error",category})]);
      expect(JSON.stringify(events)).not.toContain("fake-key");
    }
  });
  it.each([
    ["openai-chat",frame({error:{code:"rate_limit_exceeded",message:"private fake-key"}}),"rate_limit"],
    ["anthropic-messages",anthropic("error",{error:{type:"overloaded_error",message:"private fake-key"}}),"provider"]
  ] as const)("handles %s in-stream errors",async(protocol,response,category)=>{
    const {events}=await run(protocol,response);
    expect(terminal(events)).toEqual([expect.objectContaining({type:"error",category,retryable:true})]);
    expect(JSON.stringify(events)).not.toContain("fake-key");
  });
  it.each([
    ["openai-chat",openai({content:"partial"})],
    ["openai-chat",openai({},"stop")],
    ["openai-chat","data: [DONE]\n\n"],
    ["anthropic-messages",anthropic("content_block_delta",{index:0,delta:{type:"text_delta",text:"partial"}})],
    ["anthropic-messages",anthropic("message_delta",{delta:{stop_reason:"end_turn"}})],
    ["anthropic-messages",anthropic("message_stop")]
  ] as const)("does not report incomplete %s response successful",async(protocol,response)=>{
    const {events}=await run(protocol,response);
    expect(terminal(events)).toEqual([expect.objectContaining({type:"error",category:"protocol"})]);
  });
  it("never displays reasoning or tool calls and marks length truncation",async()=>{
    const open = openai({reasoning_content:"secret reasoning",tool_calls:[{function:{arguments:"hidden"}}]})+frame({unknown:true})+openai({content:"text"},"length")+"data: [DONE]\n\n";
    const anth = anthropic("content_block_start",{index:0,content_block:{type:"thinking"}})+
      anthropic("content_block_delta",{index:0,delta:{type:"thinking_delta",thinking:"secret"}})+
      anthropic("content_block_start",{index:1,content_block:{type:"tool_use"}})+
      anthropic("content_block_delta",{index:1,delta:{type:"input_json_delta",partial_json:"hidden"}})+
      anthropic("future_event")+anthropic("content_block_start",{index:2,content_block:{type:"text",text:""}})+
      anthropic("content_block_delta",{index:2,delta:{type:"text_delta",text:"text"}})+
      anthropic("message_delta",{delta:{stop_reason:"max_tokens"}})+anthropic("message_stop");
    for(const [protocol,response] of [["openai-chat",open],["anthropic-messages",anth]] as const){
      const {events}=await run(protocol,response);
      expect(deltas(events)).toEqual(["text"]);
      expect(terminal(events)).toEqual([{...identity,type:"done",reason:"length"}]);
    }
  });
  it("does not expose raw malformed JSON or silently finish",async()=>{
    const {events}=await run("openai-chat","data: {private fake-key\n\n");
    expect(terminal(events)).toEqual([expect.objectContaining({type:"error",category:"protocol"})]);
    expect(JSON.stringify(events)).not.toContain("fake-key");
  });
});

it("does not display deltas from an Anthropic block after it has stopped",async()=>{
  const response=anthropic("content_block_start",{index:1,content_block:{type:"thinking"}})+
    anthropic("content_block_stop",{index:1})+
    anthropic("content_block_delta",{index:1,delta:{type:"text_delta",text:"late private text"}})+
    anthropic("content_block_start",{index:2,content_block:{type:"text",text:""}})+
    anthropic("content_block_delta",{index:2,delta:{type:"text_delta",text:"public"}})+
    anthropic("content_block_stop",{index:2})+
    anthropic("content_block_delta",{index:2,delta:{type:"text_delta",text:"late public text"}})+
    anthropic("message_delta",{delta:{stop_reason:"end_turn"}})+anthropic("message_stop");
  const {events}=await run("anthropic-messages",response);
  expect(deltas(events)).toEqual(["public"]);
});
it("invalid credentials are rejected locally, without HTTP or leaking them",async()=>{
  let calls=0;const m=await mockServer((_req,res)=>{calls++;res.end();});
  try {
    for(const protocol of ["openai-chat","anthropic-messages"] as const) {
      const r={...request(m.url.href,protocol),apiKey:"fake-key\r\nInjected: x"};
      const events=await collect(createProvider(protocol).stream(r,new AbortController().signal));
      expect(events).toEqual([expect.objectContaining({type:"error",category:"auth"})]);
      expect(JSON.stringify(events)).not.toContain("fake-key");
    }
    expect(calls).toBe(0);
  } finally {await m.close();}
});

it("checks HTTPS certificates and sends both provider auth headers only to a trusted endpoint",async()=>{
  const certificate=loopbackCertificate(), original=getCACertificates("default");
  const requests:Record<string,unknown>[]=[];
  const server=await mockServer((req,res)=>{
    const protocol=req.url?.endsWith("/messages")?"anthropic-messages":"openai-chat";
    requests.push(req.headers);
    res.writeHead(200,{"content-type":"text/event-stream"});res.end(fixtures[protocol]);
  },certificate);
  const stream=(protocol:ProviderProtocol)=>collect(createProvider(protocol).stream(
    {...request(server.url.href,protocol),apiKey:"fake-key"},new AbortController().signal));
  try {
    expect(terminal(await stream("openai-chat"))).toEqual([expect.objectContaining({type:"error",category:"network"})]);
    expect(requests).toHaveLength(0);
    setDefaultCACertificates([...original,certificate.cert]);
    expect(terminal(await stream("openai-chat"))).toEqual([expect.objectContaining({type:"done"})]);
    expect(terminal(await stream("anthropic-messages"))).toEqual([expect.objectContaining({type:"done"})]);
    expect(requests[0].authorization).toBe("Bearer fake-key");
    expect(requests[1]["x-api-key"]).toBe("fake-key");
  } finally {setDefaultCACertificates(original);await server.close();}
});
