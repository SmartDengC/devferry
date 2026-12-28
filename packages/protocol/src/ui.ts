import type { ChatMessage, SelectionContext } from "./chat";
import type { ProviderProfile } from "./provider";

/** Public host → UI view; a Key is never returned. */
export interface PublicProviderProfile extends ProviderProfile { hasKey: boolean }
export interface SessionSummary { id: string; title: string }
export interface SessionSnapshot extends SessionSummary { messages: ChatMessage[] }
export interface SettingsSavePayload { profile: ProviderProfile; apiKey?: string }
export interface ChatStartPayload {
  requestId: string; sessionId: string; profileId: string;
  userMessageId: string; prompt: string; selection?: SelectionContext;
}
export interface ChatRegeneratePayload { requestId: string; sessionId: string; profileId: string }
