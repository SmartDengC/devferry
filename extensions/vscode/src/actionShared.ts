import {randomBytes,randomUUID} from "node:crypto";
import {ChatController} from "@assistant/core";
import type {ChatEvent,ProviderProfile} from "@assistant/protocol";

export interface OneShotRequest {
  controller:ChatController;
  profile:ProviderProfile;
  apiKey:string;
  prompt:string;
  onDelta:(text:string)=>void;
  onDone:(reason:string)=>void;
  onCanceled:()=>void;
  onError:(category:string)=>void;
}

/** Starts a single-turn Core request and returns its cancel handle. */
export function startOneShot(req:OneShotRequest):()=>void {
  const requestId=randomUUID();
  const sessionId=randomUUID();
  let ended=false;
  const finish=(fn:()=>void)=>{
    if(ended)return;
    ended=true;
    fn();
  };
  void req.controller.start({
    requestId,
    sessionId,
    profile:req.profile,
    apiKey:req.apiKey,
    messages:[{id:randomUUID(),role:"user",content:req.prompt}]
  },(event:ChatEvent)=>{
    if(ended)return;
    switch(event.type){
      case "delta":req.onDelta(event.text);break;
      case "done":finish(()=>req.onDone(event.reason));break;
      case "canceled":finish(req.onCanceled);break;
      case "error":finish(()=>req.onError(event.category));break;
      case "usage":break;
    }
  }).catch(()=>{finish(()=>req.onError("runtime"));});
  return ()=>req.controller.cancel(requestId);
}

export function createNonce():string {
  return randomBytes(16).toString("hex");
}

export function escapeHtml(text:string):string {
  return text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
}

export function actionCss():string {
  return `
:root{color-scheme:light dark;}
*{box-sizing:border-box;}
body{
  margin:0;padding:12px 14px;
  font-family:var(--vscode-font-family,system-ui,-apple-system,sans-serif);
  font-size:var(--vscode-font-size,13px);
  color:var(--vscode-foreground);
  background:var(--vscode-editor-background);
}
header{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;}
h2{margin:0;font-size:14px;font-weight:600;}
.badge{
  font-size:11px;padding:2px 8px;border-radius:10px;
  background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);
  white-space:nowrap;
}
.controls{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px;align-items:center;}
.controls label{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--vscode-descriptionForeground);}
select,textarea,input{
  font:inherit;color:var(--vscode-input-foreground);
  background:var(--vscode-input-background);
  border:1px solid var(--vscode-input-border,var(--vscode-widget-border,transparent));
  border-radius:4px;padding:5px 8px;
}
select:focus,textarea:focus,input:focus{outline:1px solid var(--vscode-focusBorder);}
textarea{width:100%;min-height:68px;resize:vertical;}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0;align-items:center;}
button{
  font:inherit;font-size:12px;padding:5px 12px;border-radius:4px;cursor:pointer;
  border:1px solid var(--vscode-button-border,transparent);
  color:var(--vscode-button-secondaryForeground,var(--vscode-foreground));
  background:var(--vscode-button-secondaryBackground,transparent);
}
button:hover:not(:disabled){background:var(--vscode-button-secondaryHoverBackground,rgba(127,127,127,.18));}
button.primary{
  color:var(--vscode-button-foreground);
  background:var(--vscode-button-background);
}
button.primary:hover:not(:disabled){background:var(--vscode-button-hoverBackground);}
button:disabled{opacity:.45;cursor:not-allowed;}
.status{font-size:12px;color:var(--vscode-descriptionForeground);min-height:18px;margin:4px 0 8px;}
.status.error{color:var(--vscode-errorForeground);}
pre.output{
  margin:0;padding:10px;border-radius:6px;overflow:auto;max-height:58vh;
  white-space:pre-wrap;word-break:break-word;
  font-family:var(--vscode-editor-font-family,ui-monospace,SFMono-Regular,Menlo,monospace);
  font-size:calc(var(--vscode-editor-font-size,12px));
  background:var(--vscode-textCodeBlock-background,var(--vscode-editorWidget-background));
  border:1px solid var(--vscode-widget-border,rgba(127,127,127,.25));
}
.hint{font-size:11px;color:var(--vscode-descriptionForeground);margin-top:8px;}
`;
}

export function actionPage(title:string,body:string,script:string):string {
  const nonce=createNonce();
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<title>${title}</title>
<style nonce="${nonce}">${actionCss()}</style>
</head><body>${body}<script nonce="${nonce}">${script}</script></body></html>`;
}
