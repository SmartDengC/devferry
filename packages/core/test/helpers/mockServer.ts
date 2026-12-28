import { createServer, type RequestListener } from "node:http";
import { once } from "node:events";

export async function mockServer(handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server,"listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Mock server failed");
  return {
    server, url: new URL(`http://127.0.0.1:${address.port}`),
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); })
  };
}
export async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const values:T[]=[];
  for await (const value of source) values.push(value);
  return values;
}
