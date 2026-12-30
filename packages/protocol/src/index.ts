/** Only the P0 versioned bridge handshake. Chat events arrive in P1. */
export type SmokeRequest = { version: 1; id: string; type: "ping" | "hello" };
export type SmokeReply = { version: 1; id: string; type: "pong" | "ready" };
function reply(input: unknown, type: SmokeRequest["type"], response: SmokeReply["type"]): SmokeReply | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (value.version !== 1 || value.type !== type ||
      typeof value.id !== "string" || value.id.length < 1 || value.id.length > 128) return null;
  if (Object.keys(value).some(key => !["version", "id", "type"].includes(key))) return null;
  return { version: 1, id: value.id, type: response };
}
export const makePong = (input: unknown) => reply(input, "ping", "pong");
export const makeReady = (input: unknown) => reply(input, "hello", "ready");

export * from "./provider";
export * from "./chat";
export * from "./context";
export * from "./bridge";

export * from "./ui";
