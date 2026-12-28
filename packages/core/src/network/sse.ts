export interface SseEvent { event?: string; data: string }
const MAX_FRAME = 2 * 1024 * 1024;

/** SSE frames are emitted only on a blank line. An unfinished EOF stays unfinished. */
export async function* parseSse(chunks: AsyncIterable<Uint8Array>): AsyncIterable<SseEvent> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "";
  let data: string[] = [];
  let event: string | undefined;
  let frameBytes = 0;

  function line(value: string): SseEvent | undefined {
    if (value === "") {
      const result = data.length ? { ...(event ? {event} : {}), data: data.join("\n") } : undefined;
      data = []; event = undefined; frameBytes = 0;
      return result;
    }
    frameBytes += Buffer.byteLength(value, "utf8") + 1;
    if (frameBytes > MAX_FRAME) throw new Error("SSE frame too large");
    if (value.startsWith(":")) return undefined;
    const colon = value.indexOf(":");
    const field = colon < 0 ? value : value.slice(0,colon);
    let content = colon < 0 ? "" : value.slice(colon+1);
    if (content.startsWith(" ")) content = content.slice(1);
    if (field === "data") data.push(content);
    else if (field === "event") event = content;
    return undefined;
  }

  function* drain(final: boolean): Iterable<SseEvent> {
    while (true) {
      const end = buffer.search(/[\r\n]/);
      if (end < 0) break;
      if (!final && buffer[end] === "\r" && end === buffer.length - 1) break;
      const width = buffer[end] === "\r" && buffer[end+1] === "\n" ? 2 : 1;
      const next = line(buffer.slice(0,end));
      buffer = buffer.slice(end+width);
      if (next) yield next;
    }
    if (Buffer.byteLength(buffer,"utf8") + frameBytes > MAX_FRAME) throw new Error("SSE frame too large");
  }

  for await (const chunk of chunks) {
    buffer += decoder.decode(chunk,{stream:true});
    yield* drain(false);
  }
  buffer += decoder.decode();
  yield* drain(true);
  // Per SSE framing, incomplete frames are discarded rather than marked complete.
}
