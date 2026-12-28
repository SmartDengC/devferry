import { createServer, type RequestListener } from "node:http";
import { createServer as createTlsServer, type ServerOptions } from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function loopbackCertificate() {
  const dir=mkdtempSync(join(tmpdir(),"devferry-tls-"));
  try {
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
      "-subj","/CN=DevFerry test","-addext","subjectAltName=IP:127.0.0.1","-keyout","key.pem","-out","cert.pem"],{cwd:dir,stdio:"pipe"});
    return {key:readFileSync(join(dir,"key.pem"),"utf8"),cert:readFileSync(join(dir,"cert.pem"),"utf8")};
  } finally {rmSync(dir,{recursive:true,force:true});}
}

export async function mockServer(handler: RequestListener,tls?:ServerOptions) {
  const server = tls?createTlsServer(tls,handler):createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server,"listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Mock server failed");
  return {
    server, url: new URL(`${tls?"https":"http"}://127.0.0.1:${address.port}`),
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); })
  };
}
export async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const values:T[]=[];
  for await (const value of source) values.push(value);
  return values;
}
