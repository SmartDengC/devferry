import { Agent, ProxyAgent, fetch, type Dispatcher } from "undici";
import type { ErrorCategory, ProxyMode } from "@assistant/protocol";
import { proxyRoot } from "../provider/endpoint";

export interface HttpRequest {
  headers: Record<string,string>;
  body: string;
}
export interface NetworkOptions {
  proxyMode: ProxyMode;
  proxyUrl?: string;
  timeoutMs: number;
  allowInsecureHttpKey?: boolean;
}

export class TransportFailure extends Error {
  constructor(
    readonly category: ErrorCategory | "canceled",
    message: string,
    readonly retryable: boolean
  ) { super(message); this.name = "TransportFailure"; }
}

function statusFailure(status: number): TransportFailure {
  if (status === 401 || status === 403) return new TransportFailure("auth","Model authentication failed",false);
  if (status === 429) return new TransportFailure("rate_limit","Model provider rate limit",true);
  if (status >= 300 && status < 400) return new TransportFailure("protocol","Model endpoint returned a redirect",false);
  if (status >= 500) return new TransportFailure("provider",`Model provider HTTP ${status}`,true);
  return new TransportFailure("provider",`Model provider HTTP ${status}`,false);
}

/** A private one-request dispatcher: explicit proxy or direct connection, never shell fallback. */
export async function* streamHttp(url: URL, init: HttpRequest, signal: AbortSignal, network: NetworkOptions): AsyncIterable<Uint8Array> {
  if (signal.aborted) throw new TransportFailure("canceled","Request canceled",false);
  if (url.protocol !== "https:" && !network.allowInsecureHttpKey && Object.keys(init.headers).some(name => ["authorization","x-api-key"].includes(name.toLowerCase()))) {
    throw new TransportFailure("auth","API keys require HTTPS",false);
  }
  if (Object.keys(init.headers).some(name => name.toLowerCase() === "proxy-authorization")) {
    throw new TransportFailure("auth","Proxy credentials are unsupported",false);
  }
  const controller = new AbortController();
  let expired = false;
  const abort = () => controller.abort();
  signal.addEventListener("abort",abort,{once:true});
  // A request has a single absolute deadline, including body streaming.
  const timer = setTimeout(()=>{ expired = true; controller.abort(); },network.timeoutMs);
  let dispatcher: Dispatcher | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let cancelBody: (()=>Promise<unknown>) | undefined;

  function canceled(): TransportFailure {
    return signal.aborted
      ? new TransportFailure("canceled","Request canceled",false)
      : new TransportFailure("timeout","Model request timed out",true);
  }

  try {
    if (signal.aborted) controller.abort();
    if (network.proxyMode === "explicit") {
      let uri: string;
      try { uri = proxyRoot(network.proxyUrl); }
      catch { throw new TransportFailure("protocol","Use a credential-free HTTP proxy address",false); }
      dispatcher = new ProxyAgent({uri,requestTls:{rejectUnauthorized:true},proxyTls:{rejectUnauthorized:true}});
    } else {
      dispatcher = new Agent({connect:{rejectUnauthorized:true}});
    }
    const response = await fetch(url,{
      method:"POST",headers:init.headers,body:init.body,redirect:"manual",
      dispatcher,signal:controller.signal
    });
    if (response.body) cancelBody = () => response.body!.cancel();
    if (controller.signal.aborted) throw canceled();
    if (!response.ok) throw statusFailure(response.status);
    if (!response.body || !/^text\/event-stream(?:\s*;|\s*$)/i.test(response.headers.get("content-type")??"")) {
      throw new TransportFailure("protocol","Expected an event-stream response",false);
    }
    reader=response.body.getReader();
    cancelBody=undefined;
    while (true) {
      if (controller.signal.aborted) throw canceled();
      const chunk=await reader.read();
      if (controller.signal.aborted) throw canceled();
      if (chunk.done) break;
      yield chunk.value;
    }
  } catch (error) {
    if (error instanceof TransportFailure) throw error;
    if (controller.signal.aborted || expired) throw canceled();
    throw new TransportFailure("network","Model network connection failed",true);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort",abort);
    if (reader) {
      try { await reader.cancel(); } catch { /* stream may already be closed */ }
      reader.releaseLock();
    } else if (cancelBody) {
      try { await cancelBody(); } catch { /* response may already be closed */ }
    }
    if (dispatcher) {
      try { await dispatcher.destroy(); } catch { /* no raw network details in logs */ }
    }
  }
}
