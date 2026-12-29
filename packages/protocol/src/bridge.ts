import type { ChatEvent } from "./chat";
export const BRIDGE_VERSION = 1 as const;
export const MAX_BRIDGE_BYTES = 2 * 1024 * 1024;

export const HOST_METHODS = [
  "settings.list","settings.save","settings.delete","settings.test",
  "chat.start","chat.cancel","chat.regenerate","chat.status","chat.new","chat.list","chat.load","chat.rename","chat.delete",
  "context.getSelection","context.attach","context.detach","context.clear","clipboard.copy"
] as const;
export type HostMethod = typeof HOST_METHODS[number];
type Base = { version: 1; id: string };
export type RequestEnvelope = Base & { method: HostMethod; payload?: unknown };
export type EventEnvelope = Base & { method: "chat.event"; payload: ChatEvent };
export type ResponseEnvelope = Base & ({ ok: true; result?: unknown } | { ok: false; error: string });
export type Envelope = RequestEnvelope | EventEnvelope | ResponseEnvelope;

function record(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}
function only(input: Record<string, unknown>, keys: string[]) {
  return Object.keys(input).every(key => keys.includes(key));
}
function chatEvent(input: unknown): input is ChatEvent {
  if (!record(input) || typeof input.requestId !== "string" || !input.requestId || typeof input.sessionId !== "string" || !input.sessionId) return false;
  switch (input.type) {
    case "delta": return typeof input.text === "string" && only(input,["requestId","sessionId","type","text"]);
    case "usage": return [input.inputTokens,input.outputTokens].every(x => x === undefined || (typeof x === "number" && Number.isSafeInteger(x) && x >= 0)) && only(input,["requestId","sessionId","type","inputTokens","outputTokens"]);
    case "done": return typeof input.reason === "string" && Boolean(input.reason) && only(input,["requestId","sessionId","type","reason"]);
    case "error": return typeof input.category === "string" && ["auth","rate_limit","network","timeout","protocol","provider","runtime"].includes(input.category) &&
      typeof input.message === "string" && typeof input.retryable === "boolean" && only(input,["requestId","sessionId","type","category","message","retryable"]);
    case "canceled": return only(input,["requestId","sessionId","type"]);
    default: return false;
  }
}

/** Decode only the public v1 envelope; method payloads get validated by their owning host. */
export function parseEnvelope(input: unknown): Envelope {
  if (!record(input) || input.version !== 1 || typeof input.id !== "string" || !input.id || input.id.length > 128) {
    throw new Error("Invalid bridge envelope");
  }
  let bytes: number;
  try { bytes = new TextEncoder().encode(JSON.stringify(input)).length; }
  catch { throw new Error("Invalid bridge envelope"); }
  if (bytes > MAX_BRIDGE_BYTES) throw new Error("Bridge envelope too large");
  if (typeof input.method === "string" && only(input,["version","id","method","payload"])) {
    if ((HOST_METHODS as readonly string[]).includes(input.method)) return input as RequestEnvelope;
    if (input.method === "chat.event" && chatEvent(input.payload)) return input as EventEnvelope;
  }
  if (input.ok === true && only(input,["version","id","ok","result"])) return input as ResponseEnvelope;
  if (input.ok === false && typeof input.error === "string" && only(input,["version","id","ok","error"])) return input as ResponseEnvelope;
  throw new Error("Invalid bridge envelope");
}
