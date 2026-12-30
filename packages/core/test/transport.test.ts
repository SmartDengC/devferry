import { it, expect } from "vitest";
import { createServer } from "node:http";
import { connect, type Socket } from "node:net";
import { once } from "node:events";
import { getCACertificates,setDefaultCACertificates } from "node:tls";
import { streamHttp } from "../src/network/transport";
import { mockServer, collect,loopbackCertificate } from "./helpers/mockServer";

const network={proxyMode:"direct" as const,timeoutMs:2000};
const request={headers:{"content-type":"application/json"},body:"{}"};
const keyed={...request,headers:{...request.headers,Authorization:"Bearer fake-key"}};
const read=(url:URL,signal=new AbortController().signal,options:Parameters<typeof streamHttp>[3]=network) =>
  collect(streamHttp(url,request,signal,options));

it.each([[401,"auth"],[429,"rate_limit"],[500,"provider"]])("maps HTTP %s without disclosing body", async (status,category) => {
  const m=await mockServer((_req,res)=>{res.writeHead(Number(status));res.end("private fake-key");});
  try { await expect(read(m.url)).rejects.toMatchObject({category,message:expect.not.stringContaining("fake-key")}); }
  finally { await m.close(); }
});

it("blocks authenticated HTTP before touching the server or explicit proxy", async () => {
  let called=0;
  const server=await mockServer((_req,res)=>{called++;res.end();});
  server.server.on("connect",(_req,socket)=>{called++;socket.destroy();});
  try {
    for(const headers of [keyed.headers,{"X-API-KEY":"fake-key"}]){
      for(const options of [network,{...network,proxyMode:"explicit" as const,proxyUrl:server.url.origin}]){
        await expect(collect(streamHttp(server.url,{...request,headers},new AbortController().signal,options)))
          .rejects.toMatchObject({category:"auth",message:"API keys require HTTPS"});
      }
    }
    expect(called).toBe(0);
  } finally {await server.close();}
});

it("allows authenticated HTTP when allowInsecureHttpKey is explicitly enabled", async () => {
  let received: unknown;
  const server=await mockServer((req,res)=>{
    received=req.headers.authorization;
    res.writeHead(200,{"content-type":"text/event-stream"});
    res.end("data: ok\n\n");
  });
  try {
    const out=await collect(streamHttp(server.url,keyed,new AbortController().signal,{...network,allowInsecureHttpKey:true}));
    expect(received).toBe("Bearer fake-key");
    expect(Buffer.concat(out).toString("utf8")).toContain("data: ok");
  } finally {await server.close();}
});

it("does not follow an authenticated HTTPS redirect to HTTP", async () => {
  let called=0,received:unknown;
  const tls=loopbackCertificate(),original=getCACertificates("default");
  const target=await mockServer((_req,res)=>{called++;res.end();});
  const source=await mockServer((req,res)=>{received=req.headers.authorization;res.writeHead(307,{location:target.url.href});res.end();},tls);
  try {
    setDefaultCACertificates([...original,tls.cert]);
    await expect(collect(streamHttp(source.url,keyed,new AbortController().signal,network))).rejects.toMatchObject({category:"protocol"});
    expect(received).toBe("Bearer fake-key");expect(called).toBe(0);
  } finally {setDefaultCACertificates(original);await source.close();await target.close();}
});

it("direct mode ignores shell proxy settings", async () => {
  const old=process.env.HTTP_PROXY;
  process.env.HTTP_PROXY="http://127.0.0.1:1";
  const m=await mockServer((_req,res)=>{res.writeHead(200,{"content-type":"text/event-stream"});res.end("data: ok\n\n");});
  try { expect(Buffer.concat(await read(m.url)).toString()).toBe("data: ok\n\n"); }
  finally { if(old===undefined)delete process.env.HTTP_PROXY;else process.env.HTTP_PROXY=old;await m.close();}
});

it("uses configured HTTP CONNECT for verified HTTPS authentication", async () => {
  let connects=0;const sockets=new Set<Socket>();
  const tls=loopbackCertificate(),original=getCACertificates("default");
  const target=await mockServer((req,res)=>{
    expect(req.headers.authorization).toBe("Bearer fake-key");
    res.writeHead(200,{"content-type":"text/event-stream"});res.end("data: proxy\n\n");
  },tls);
  const proxy=createServer();
  proxy.on("connect",(req,client,head)=>{
    connects++;
    if(req.url!==target.url.host){client.destroy();return;}
    const upstream=connect(Number(target.url.port),"127.0.0.1",()=>{
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if(head.length)upstream.write(head);
      client.pipe(upstream);upstream.pipe(client);
    });
    sockets.add(client);sockets.add(upstream);
    client.on("error",()=>upstream.destroy());upstream.on("error",()=>client.destroy());
  });
  proxy.listen(0,"127.0.0.1");await once(proxy,"listening");
  const address=proxy.address();if(!address||typeof address==="string")throw Error("proxy");
  try {
    const options={proxyMode:"explicit" as const,proxyUrl:`http://127.0.0.1:${address.port}`,timeoutMs:2000};
    await expect(collect(streamHttp(target.url,keyed,new AbortController().signal,options)))
      .rejects.toMatchObject({category:"network"});
    setDefaultCACertificates([...original,tls.cert]);
    expect(Buffer.concat(await collect(streamHttp(target.url,keyed,new AbortController().signal,options))).toString()).toBe("data: proxy\n\n");
    expect(connects).toBe(2);
  } finally { setDefaultCACertificates(original);for(const socket of sockets)socket.destroy(); await new Promise<void>(r=>proxy.close(()=>r()));await target.close(); }
});

it("separates timeout and explicit cancellation and closes response", async () => {
  let closed:Promise<unknown>|undefined;
  const m=await mockServer((_req,res)=>{
    closed=once(res,"close");res.writeHead(200,{"content-type":"text/event-stream"});res.write("data: hello\n\n");
  });
  try {
    await expect(read(m.url,undefined,{...network,timeoutMs:100})).rejects.toMatchObject({category:"timeout"});
    await closed;
    const controller=new AbortController();
    const iterator=streamHttp(m.url,request,controller.signal,network)[Symbol.asyncIterator]();
    const first=await iterator.next();expect(first.done).toBe(false);
    controller.abort();
    await expect(iterator.next()).rejects.toMatchObject({category:"canceled"});
    await closed;
  } finally {await m.close();}
});

it("rejects proxy credentials and path components before opening a connection", async () => {
  let calls=0;
  const proxy=await mockServer((_req,res)=>{calls++;res.end();});
  proxy.server.on("connect",(_req,socket)=>{calls++;socket.destroy();});
  const provider=new URL("https://provider.example/v1/chat/completions");
  try {
    for(const proxyUrl of [
      proxy.url.origin+"/path",proxy.url.origin+"/segment/..",proxy.url.origin+"?",proxy.url.origin+"#",
      "http://proxy-user:fake-secret@"+proxy.url.host
    ]){
      await expect(read(provider,undefined,{...network,proxyMode:"explicit",proxyUrl}))
        .rejects.toMatchObject({category:"protocol",message:"Use a credential-free HTTP proxy address"});
    }
    const requestWithProxyKey={...keyed,headers:{...keyed.headers,"Proxy-Authorization":"Basic fake-secret"}};
    await expect(collect(streamHttp(provider,requestWithProxyKey,new AbortController().signal,{
      ...network,proxyMode:"explicit",proxyUrl:proxy.url.origin
    }))).rejects.toMatchObject({category:"auth",message:"Proxy credentials are unsupported"});
    expect(calls).toBe(0);
  } finally {await proxy.close();}
});
