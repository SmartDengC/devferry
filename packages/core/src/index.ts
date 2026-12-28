import { makePong, makeReady, type SmokeReply } from "@assistant/protocol";
/** P0 only: route a strict versioned smoke request. */
export function handleSmoke(input: unknown): SmokeReply | null {
  return makePong(input) ?? makeReady(input);
}
