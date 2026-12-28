import { it, expect } from "vitest";
import { createServer } from "node:http";
import { connect, type Socket } from "node:net";
import { once } from "node:events";
import { streamHttp } from "../src/network/transport";
import { mockServer, collect } from "./helpers/mockServer";

const network={proxyMode:"direct" as const,timeoutMs:2000};
const request={headers:{"content-type":"application/json","authorization":"Bearer fake-key"},body:"{}"};
const read=(url:URL,signal=new AbortController().signal,options:Parameters<typeof streamHttp>[3]=network) =>
  collect(streamHttp(url,request,signal,options));

it.each([[401,"auth"],[429,"rate_limit"],[500,"provider"]])("maps HTTP %s without disclosing body", async (status,category) => {
  const m=await mockServer((_req,res)=>{res.writeHead(Number(status));res.end("private fake-key");});
  try { await expect(read(m.url)).rejects.toMatchObject({category,message:expect.not.stringContaining("fake-key")}); }
  finally { await m.close(); }
});

it("does not follow redirects or forward auth to a second host", async () => {
  let called=0;
  const target=await mockServer((_req,res)=>{called++;res.end();});
  const source=await mockServer((_req,res)=>{res.writeHead(302,{location:target.url.href});res.end();});
  try { await expect(read(source.url)).rejects.toMatchObject({category:"protocol"});expect(called).toBe(0); }
  finally {await source.close();await target.close();}
});

it("direct mode ignores shell proxy settings", async () => {
  const old=process.env.HTTP_PROXY;
  process.env.HTTP_PROXY="http://127.0.0.1:1";
  const m=await mockServer((_req,res)=>{res.writeHead(200,{"content-type":"text/event-stream"});res.end("data: ok\n\n");});
  try { expect(Buffer.concat(await read(m.url)).toString()).toBe("data: ok\n\n"); }
  finally { if(old===undefined)delete process.env.HTTP_PROXY;else process.env.HTTP_PROXY=old;await m.close();}
});

it("uses configured HTTP CONNECT proxy and no environment fallback", async () => {
  let connects=0;const sockets=new Set<Socket>();
  const target=await mockServer((req,res)=>{
    expect(req.headers.authorization).toBe("Bearer fake-key");
    res.writeHead(200,{"content-type":"text/event-stream"});res.end("data: proxy\n\n");
  });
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
    expect(Buffer.concat(await read(target.url,undefined,{proxyMode:"explicit",proxyUrl:`http://127.0.0.1:${address.port}`,timeoutMs:2000})).toString()).toBe("data: proxy\n\n");
    expect(connects).toBe(1);
  } finally { for(const socket of sockets)socket.destroy(); await new Promise<void>(r=>proxy.close(()=>r()));await target.close(); }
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
