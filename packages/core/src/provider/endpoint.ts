import type { ProviderProfile, ProviderProtocol } from "@assistant/protocol";

const FIELDS = ["id","name","protocol","baseUrl","modelId","maxOutputTokens","timeoutMs","proxyMode","proxyUrl","allowInsecureHttpKey"];

function nonempty(value: unknown, label: string, max = 512): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Invalid ${label}`);
  return value.trim();
}
function positive(value: unknown, fallback: number, label: string, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0 || value > max) throw new Error(`Invalid ${label}`);
  return value;
}
function urlRoot(value: string): URL {
  if (/[?#]/.test(value)) throw new Error("API root must not contain a query or fragment");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Invalid API root"); }
  if (url.username || url.password || !url.hostname) throw new Error("Invalid API root credentials");
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("API root must use HTTPS or HTTP");
  }
  const path = url.pathname.replace(/\/+$/, "");
  if (/%2f|%5c/i.test(path) || /\/(?:chat\/completions|messages)$/i.test(path)) throw new Error("Use a base URL, not an API endpoint");
  url.pathname = path || "/";
  return url;
}

export function proxyRoot(value: unknown): string {
  const raw = nonempty(value,"proxy URL",2048);
  if (!/^http:\/\/[^/?#\\]+\/?$/i.test(raw)) throw new Error("Invalid proxy URL");
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Invalid proxy URL"); }
  if (url.protocol !== "http:" || !url.hostname || url.username || url.password || url.pathname !== "/") throw new Error("Use a credential-free HTTP proxy address");
  return url.origin;
}

export function validateProfile(input: unknown): ProviderProfile {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Invalid provider profile");
  const data = input as Record<string, unknown>;
  if (Object.keys(data).some(key => !FIELDS.includes(key))) throw new Error("Unknown provider profile field");
  if (data.protocol !== "openai-chat" && data.protocol !== "anthropic-messages") throw new Error("Unsupported provider protocol");
  const proxyMode = data.proxyMode ?? "direct";
  if (proxyMode !== "direct" && proxyMode !== "explicit") throw new Error("Invalid proxy mode");
  if (proxyMode === "direct" && data.proxyUrl !== undefined && data.proxyUrl !== "") throw new Error("Clear the proxy URL in direct mode");
  const baseUrl = nonempty(data.baseUrl,"base URL",2048);
  const root = urlRoot(baseUrl);
  const profile: ProviderProfile = {
    id: nonempty(data.id,"profile ID",128), name: nonempty(data.name,"provider name"),
    protocol: data.protocol as ProviderProtocol, baseUrl: root.href.replace(/\/$/,""),
    modelId: nonempty(data.modelId,"model ID"), maxOutputTokens: positive(data.maxOutputTokens,4096,"max output tokens",1000000),
    timeoutMs: positive(data.timeoutMs,60000,"timeout",3600000), proxyMode
  };
  if (data.allowInsecureHttpKey !== undefined && typeof data.allowInsecureHttpKey !== "boolean") {
    throw new Error("Invalid allowInsecureHttpKey flag");
  }
  if (proxyMode === "explicit") profile.proxyUrl = proxyRoot(data.proxyUrl);
  if (data.allowInsecureHttpKey === true) profile.allowInsecureHttpKey = true;
  return profile;
}

export function normalizeEndpoint(profile: ProviderProfile): URL {
  const validated = validateProfile(profile);
  const root = urlRoot(validated.baseUrl);
  const path = root.pathname.replace(/\/+$/, "");
  const versioned = /\/v1$/.test(path) ? path : path + "/v1";
  root.pathname = versioned + (validated.protocol === "openai-chat" ? "/chat/completions" : "/messages");
  return root;
}
