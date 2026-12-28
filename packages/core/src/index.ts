import { makePong, makeReady, type SmokeReply } from "@assistant/protocol";
/** P0 only: route a strict versioned smoke request. */
export function handleSmoke(input: unknown): SmokeReply | null {
  return makePong(input) ?? makeReady(input);
}

export * from "./provider";
export * from "./session/chatController";
export * from "./session/history";
