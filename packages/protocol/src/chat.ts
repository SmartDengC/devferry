import type { ProviderProfile } from "./provider";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}

export interface SelectionContext {
  path: string;
  text: string;
  language?: string;
}

export interface ChatRequest {
  requestId: string;
  sessionId: string;
  profile: ProviderProfile;
  messages: ChatMessage[];
  system?: string;
}

/** Host → Core only. Never put this type in UI responses, history or logs. */
export interface PrivateChatRequest extends ChatRequest {
  /** Empty for a keyless provider. Otherwise sent using the configured endpoint scheme. */
  apiKey: string;
}

export type ErrorCategory = "auth" | "rate_limit" | "network" | "timeout" | "protocol" | "provider" | "runtime";
type Identity = { requestId: string; sessionId: string };
export type ChatEvent = Identity & (
  | { type: "delta"; text: string }
  | { type: "usage"; inputTokens?: number; outputTokens?: number }
  | { type: "done"; reason: string }
  | { type: "error"; category: ErrorCategory; message: string; retryable: boolean }
  | { type: "canceled" }
);
