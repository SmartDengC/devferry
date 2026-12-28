import { describe, it, expect } from "vitest";
import { parseSse } from "../src/network/sse";
import { collect } from "./helpers/mockServer";

const encode = (s:string) => new TextEncoder().encode(s);
async function* chunks(...parts:Uint8Array[]) { yield* parts; }

describe("SSE parsing", () => {
  it("preserves multibyte characters and handles every byte split, comments and CRLF", async () => {
    const bytes=encode(":ping\r\nevent: text\r\ndata: 你好\r\ndata: line2\r\n\r\ndata: [DONE]\n\n");
    expect(await collect(parseSse(chunks(...Array.from(bytes,b=>Uint8Array.of(b)))))).toEqual([
      {event:"text",data:"你好\nline2"},{data:"[DONE]"}
    ]);
  });
  it("emits multiple events, empty data, and ignores event without data", async () => {
    expect(await collect(parseSse(chunks(encode("event: ignored\n\ndata:\n\ndata: second\n\n"))))).toEqual([{data:""},{data:"second"}]);
  });
  it("does not dispatch partially delivered frames at EOF", async () => {
    expect(await collect(parseSse(chunks(encode("data: first\n\ndata: unfinished"))))).toEqual([{data:"first"}]);
  });
  it("handles lone CR at EOF", async () => {
    expect(await collect(parseSse(chunks(encode("data: ok\r\r"))))).toEqual([{data:"ok"}]);
  });
  it("rejects a frame over 2 MiB, truncated UTF-8", async () => {
    await expect(collect(parseSse(chunks(encode("data: "+"x".repeat(2*1024*1024)+"\n\n"))))).rejects.toThrow();
    await expect(collect(parseSse(chunks(Uint8Array.of(0xe4,0xbd))))).rejects.toThrow();
  });
});
