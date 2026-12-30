export type ProviderProtocol = "openai-chat" | "anthropic-messages";
export type ProxyMode = "direct" | "explicit";

/** Public settings contain no API Key. */
export interface ProviderProfile {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  modelId: string;
  maxOutputTokens: number;
  timeoutMs: number;
  proxyMode: ProxyMode;
  proxyUrl?: string;
  /** Explicit opt-in to send an API key over plaintext HTTP (e.g., trusted intranet). */
  allowInsecureHttpKey?: boolean;
}
