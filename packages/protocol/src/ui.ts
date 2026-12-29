import type { ChatEvent, ChatMessage, SelectionContext } from "./chat";
import type { ProviderProfile } from "./provider";

/** Public host → UI view; a Key is never returned. */
export interface PublicProviderProfile extends ProviderProfile { hasKey: boolean }
export interface SessionSummary { id: string; title: string }
export interface SessionSnapshot extends SessionSummary { messages: ChatMessage[] }
export interface SettingsSavePayload { profile: ProviderProfile; apiKey?: string }
export interface ChatStartPayload {
  requestId: string; sessionId: string; profileId: string;
  userMessageId: string; prompt: string; selection?: SelectionContext; contexts?: SelectionContext[];
}
export interface ChatRegeneratePayload { requestId: string; sessionId: string; profileId: string; userMessageId?: string; assistantMessageId?: string|null }
export type ChatTerminal = Extract<ChatEvent,{type:"done"|"error"|"canceled"}>;
/** Outcome of a specific host start attempt; absence of evidence is not a rejection. */
export type ChatStatusResult = {status:"unknown"|"rejected"} | {status:"accepted";terminal?:ChatTerminal};
