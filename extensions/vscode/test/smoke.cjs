const assert = require("node:assert/strict");
const vscode = require("vscode");
exports.run = async () => {
  const extension = vscode.extensions.getExtension("SmartDengC.devferry");
  assert.ok(extension);
  const api = await extension.activate();
  await vscode.commands.executeCommand("devferry.smoke.focus");
  const timeout = Date.now() + 15000;
  while (Date.now() < timeout && !api.hasRoundTrip()) await new Promise(r => setTimeout(r, 200));
  assert.equal(api.hasRoundTrip(), true, "Webview → host → Core → Webview pong acknowledgement missing");
  console.log("PASS: real VS Code Webview / Core ping-pong");
};
