import { createInterface } from "node:readline";
import { handleSmoke } from "./index";

// P0 has no provider or credentials. Only hello is accepted through stdin.
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
lines.on("line", line => {
  if (Buffer.byteLength(line, "utf8") > 4096) return;
  let value: unknown;
  try { value = JSON.parse(line); } catch { return; }
  const reply = handleSmoke(value);
  if (reply?.type === "ready") process.stdout.write(JSON.stringify(reply) + "\n");
});
