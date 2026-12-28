import type { ProviderProtocol } from "@assistant/protocol";
import { openaiAdapter } from "./openai";
import { anthropicAdapter } from "./anthropic";
import type { ProviderAdapter } from "./adapter";
export type { ProviderAdapter } from "./adapter";
export { validateProfile, normalizeEndpoint } from "./endpoint";

export function createProvider(protocol: ProviderProtocol):ProviderAdapter {
  switch(protocol) {
    case "openai-chat":return openaiAdapter;
    case "anthropic-messages":return anthropicAdapter;
    default:throw new Error("Unsupported provider protocol");
  }
}
