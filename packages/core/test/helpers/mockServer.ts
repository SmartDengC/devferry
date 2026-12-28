import { createServer, type RequestListener } from "node:http";
import { createServer as createTlsServer, type ServerOptions } from "node:https";
import { readFileSync } from "node:fs";
import { once } from "node:events";

export function loopbackCertificate() {
  const root = new URL("../../../../tests/fixtures/tls/", import.meta.url);
  return {
    pfx: readFileSync(new URL("loopback.pfx", root)),
    cert: readFileSync(new URL("loopback-cert.pem", root), "utf8"),
  };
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
