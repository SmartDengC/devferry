import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { handleSmoke } from "@assistant/core";
import { ChatView } from "./chatView";
import { InlineEditFeature } from "./inlineEditAction";
import { AddCommentFeature } from "./addCommentAction";
import { CommitMessageFeature } from "./commitMessageAction";

export function activate(context: vscode.ExtensionContext) {
  let roundTrip = false;
  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(view) {
      roundTrip = false;
      let pongSent = false;
      view.webview.options = { enableScripts: true, localResourceRoots: [] };
      const subscription = view.webview.onDidReceiveMessage(async (input: unknown) => {
        if (typeof input !== "object" || input === null) return;
        const message = input as Record<string, unknown>;
        if (message.version === 1 && message.id === "p0-vscode" && message.type === "ack" && pongSent) {
          roundTrip = true;
          return;
        }
        const reply = handleSmoke(message);
        if (reply?.type === "pong" && reply.id === "p0-vscode") {
          pongSent = true;
          await view.webview.postMessage(reply);
        }
      });
      view.onDidDispose(() => subscription.dispose());
      const nonce = randomBytes(16).toString("hex");
      view.webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src \x27none\x27; script-src \x27nonce-${nonce}\x27">
<title>DevFerry P0</title></head><body><h2>DevFerry P0</h2><p id="status">Testing bridge...</p>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
window.addEventListener("message", event => {
  const message = event.data;
  if (message?.version === 1 && message.id === "p0-vscode" && message.type === "pong") {
    document.getElementById("status").textContent = "PASS: Webview ↔ Core";
    vscode.postMessage({version:1,id:"p0-vscode",type:"ack"});
  }
});
vscode.postMessage({version:1,id:"p0-vscode",type:"ping"});
</script></body></html>`;
    }
  };
  context.subscriptions.push(vscode.window.registerWebviewViewProvider("devferry.smoke", provider));
  const chat=new ChatView(context);
  const inlineEdit=new InlineEditFeature(context);
  const addComment=new AddCommentFeature(context);
  const commitMessage=new CommitMessageFeature(context);
  context.subscriptions.push(
    chat,inlineEdit,addComment,commitMessage,
    vscode.window.registerWebviewViewProvider("devferry.chat",chat,{webviewOptions:{retainContextWhenHidden:true}}),
    vscode.commands.registerCommand("devferry.openChat",()=>vscode.commands.executeCommand("devferry.chat.focus")),
    vscode.commands.registerCommand("devferry.addSelectionToChat",()=>chat.addSelectionToChat()),
    vscode.commands.registerCommand("devferry.addFileToChat",()=>chat.addFileToChat()),
    vscode.commands.registerCommand("devferry.inlineEdit",()=>inlineEdit.open()),
    vscode.commands.registerCommand("devferry.addComment",()=>addComment.open()),
    vscode.commands.registerCommand("devferry.generateCommitMessage",(sc?:vscode.SourceControl)=>commitMessage.generate(sc))
  );
  return { hasRoundTrip: () => roundTrip, hasChatRoundTrip: () => chat.hasRoundTrip };
}
