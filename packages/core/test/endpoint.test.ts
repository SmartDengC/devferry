import { describe, expect, it } from "vitest";
import { normalizeEndpoint, validateProfile } from "../src/provider/endpoint";
import { parseEnvelope } from "@assistant/protocol";

const profile = (baseUrl: string, protocol = "openai-chat") => ({
  id: "test", name: "Mock", protocol, baseUrl, modelId: "model"
});
describe("provider profiles", () => {
  it.each([
    ["https://example.test", "openai-chat", "https://example.test/v1/chat/completions"],
    ["https://example.test/v1/", "openai-chat", "https://example.test/v1/chat/completions"],
    ["https://example.test/api/v1", "anthropic-messages", "https://example.test/api/v1/messages"],
    ["http://gateway.example:15000/api/v1/", "openai-chat", "http://gateway.example:15000/api/v1/chat/completions"],
    ["http://192.168.1.1", "anthropic-messages", "http://192.168.1.1/v1/messages"],
    ["http://127.0.0.1:8080", "openai-chat", "http://127.0.0.1:8080/v1/chat/completions"],
    ["http://[::1]:8080/v1", "anthropic-messages", "http://[::1]:8080/v1/messages"],
  ])("normalizes %s without duplicate v1", (base, protocol, expected) => {
    expect(normalizeEndpoint(validateProfile(profile(base, protocol))).href).toBe(expected);
  });
  it.each(["https://example.test?x=1","https://example.test#fragment","https://user:key@example.test",
    "https://example.test/v1/chat/completions","https://example.test/v1/messages/",
    "http://user:key@example.test","ftp://example.test","https://example.test/v1?"])("rejects invalid root %s", base => {
    expect(() => validateProfile(profile(base))).toThrow();
  });
  it("uses defaults and excludes any Key from public profile", () => {
    expect(validateProfile(profile("https://example.test"))).toMatchObject({maxOutputTokens:4096,timeoutMs:60000,proxyMode:"direct"});
    expect(() => validateProfile({...profile("https://example.test"), apiKey:"fake-key"})).toThrow();
    expect(() => validateProfile({...profile("https://example.test"), modelId:" "})).toThrow();
    expect(() => validateProfile({...profile("https://example.test"), maxOutputTokens:0})).toThrow();
    expect(() => validateProfile({...profile("https://example.test"), timeoutMs:"60000"})).toThrow();
  });
  it("requires a valid explicit proxy without credentials", () => {
    expect(validateProfile({...profile("https://example.test"),proxyMode:"explicit",proxyUrl:"http://127.0.0.1:7890"}).proxyUrl).toBe("http://127.0.0.1:7890");
    for (const proxyUrl of [undefined,"http://user:pass@localhost:7890","http://localhost:7890/path","socks5://localhost:7890"]) {
      expect(() => validateProfile({...profile("https://example.test"),proxyMode:"explicit",proxyUrl})).toThrow();
    }
  });
});
describe("public bridge envelopes", () => {
  it("accepts only version 1 allowlisted methods", () => {
    const request={version:1,id:"p1",method:"chat.start",payload:{sessionId:"s"}};
    expect(parseEnvelope(request)).toEqual(request);
    for (const input of [{...request,version:2},{...request,method:"shell.exec"},{...request,id:""},{...request,apiKey:"fake-key"},null]) expect(() => parseEnvelope(input)).toThrow();
  });
});
