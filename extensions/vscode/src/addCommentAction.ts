import * as vscode from "vscode";
import {basename} from "node:path";
import {ChatController} from "@assistant/core";
import {actionPage,startOneShot} from "./actionShared";
import {
  buildCommentPrompt,commentKindDisplayName,commentUnavailableHint,extractCommentText,
  formatCommentBadge,formatCommentPreview,resolveCommentPlan,type CommentPlan,type CommentTargetKind
} from "./addCommentLogic";
import {InsecureProviderError,ProfileStore} from "./storage";

function escapeHtml(text:string):string {
  return text.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function formatStatusPath(doc:vscode.TextDocument):string {
  const folder=vscode.workspace.getWorkspaceFolder(doc.uri);
  return folder?vscode.workspace.asRelativePath(doc.uri,false):basename(doc.uri.path)||"untitled";
}

export class AddCommentFeature implements vscode.Disposable {
  private readonly activeCancels=new Set<()=>void>();
  constructor(private readonly context:vscode.ExtensionContext){}

  async open(){
    const editor=vscode.window.activeTextEditor;
    if(!editor||(editor.document.uri.scheme!=="file"&&editor.document.uri.scheme!=="untitled")){
      void vscode.window.showInformationMessage("DevFerry：请先打开一个代码文件。");
      return;
    }
    const document=editor.document;
    const selectionStart=document.offsetAt(editor.selection.start);
    const selectionEnd=document.offsetAt(editor.selection.end);
    const initialVersion=document.version;
    const fileName=formatStatusPath(document);
    const languageId=document.languageId;
    const initialText=document.getText();
    const profileStore=new ProfileStore(this.context.globalState,this.context.secrets);

    let currentPlan:CommentPlan=resolveCommentPlan(initialText,selectionStart,selectionEnd,fileName,languageId,"auto");
    let anchorText=initialText.slice(currentPlan.anchorStartOffset,currentPlan.anchorEndOffset);
    let rawOutput="";
    let approvedInsert:string|undefined;
    let cancelActive:(()=>void)|undefined;
    let disposed=false;

    const panel=vscode.window.createWebviewPanel(
      "devferry.addComment",
      `DevFerry 代码注释 · ${basename(fileName)}`,
      vscode.ViewColumn.Beside,
      {enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[]}
    );

    const controller=new ChatController();

    const post=(msg:Record<string,unknown>)=>{if(!disposed)void panel.webview.postMessage(msg);};
    const isTargetCurrent=()=>{
      if(document.version!==initialVersion)return false;
      const live=document.getText();
      return live.slice(currentPlan.anchorStartOffset,currentPlan.anchorEndOffset)===anchorText;
    };

    const stop=()=>{
      const cancel=cancelActive;
      cancelActive=undefined;
      if(cancel){this.activeCancels.delete(cancel);cancel();}
    };

    const sendModels=async()=>{
      const profiles=await profileStore.availableProfiles();
      const models=profiles.map(p=>({id:p.id,label:`${p.name} · ${p.modelId}`}));
      post({type:"models",models,badge:formatCommentBadge(currentPlan),preview:formatCommentPreview(currentPlan,"")});
      if(models.length)await generate(models[0].id,currentPlan);
      else post({type:"state",generating:false,canApply:false,canCopy:false,status:"暂无可用模型，请先在供应商设置中配置。",isError:true});
    };

    const generate=async(profileId:string,planSnapshot:CommentPlan)=>{
      stop();
      if(!profileId)return;
      if(!isTargetCurrent()){
        post({type:"state",generating:false,canApply:false,canCopy:false,status:"原文已修改，请重新打开添加注释。",isError:true});
        return;
      }
      rawOutput="";
      approvedInsert=undefined;
      post({
        type:"state",generating:true,canApply:false,canCopy:false,
        badge:formatCommentBadge(planSnapshot),
        preview:formatCommentPreview(planSnapshot,""),
        status:`正在生成${commentKindDisplayName(planSnapshot.effectiveKind)}…`,isError:false
      });
      let configured:{profile:import("@assistant/protocol").ProviderProfile;apiKey:string};
      try{
        configured=await profileStore.get(profileId);
      }catch(error){
        const message=error instanceof InsecureProviderError
          ?"配置了 API Key 的 HTTP 供应商需在设置中勾选「允许通过 HTTP 明文发送 API Key」"
          :"无法读取供应商配置";
        post({type:"state",generating:false,canApply:false,canCopy:false,status:message,isError:true});
        return;
      }
      const prompt=buildCommentPrompt(planSnapshot);
      const clearActive=()=>{if(cancelActive){this.activeCancels.delete(cancelActive);cancelActive=undefined;}};
      const cancel=startOneShot({
        controller,
        profile:configured.profile,
        apiKey:configured.apiKey,
        prompt,
        onDelta:chunk=>{
          rawOutput+=chunk;
          post({type:"preview",preview:formatCommentPreview(planSnapshot,rawOutput),canCopy:Boolean(rawOutput)});
        },
        onDone:reason=>{
          clearActive();
          const result=extractCommentText(rawOutput,reason,planSnapshot);
          if(!result.ok){
            post({type:"state",generating:false,canApply:false,canCopy:Boolean(rawOutput),
              status:commentUnavailableHint(result.reason),isError:true});
            return;
          }
          approvedInsert=result.insertText;
          const current=isTargetCurrent();
          post({
            type:"state",generating:false,canApply:current,canCopy:true,
            preview:formatCommentPreview(planSnapshot,result.displayText),
            status:current?"生成完成，按 Enter 或点击「插入注释」（支持撤销）。":"原文已修改，仅可复制。",
            isError:!current
          });
        },
        onCanceled:()=>{
          clearActive();
          post({type:"state",generating:false,canApply:false,canCopy:Boolean(rawOutput),status:"已停止",isError:false});
        },
        onError:category=>{
          clearActive();
          const message=category==="auth"?"认证失败，请检查 API Key"
            :category==="rate_limit"?"供应商限流，请稍后重试"
            :category==="timeout"?"请求超时"
            :category==="network"?"网络错误":"请求失败";
          post({type:"state",generating:false,canApply:false,canCopy:Boolean(rawOutput),status:message,isError:true});
        }
      });
      cancelActive=cancel;
      this.activeCancels.add(cancel);
    };

    const rebuildAndGenerate=async(profileId:string,kind:CommentTargetKind)=>{
      stop();
      if(!isTargetCurrent()){
        post({type:"state",generating:false,canApply:false,canCopy:false,status:"原文已修改，请重新打开添加注释。",isError:true});
        return;
      }
      const liveText=document.getText();
      currentPlan=resolveCommentPlan(liveText,selectionStart,selectionEnd,fileName,languageId,kind);
      anchorText=liveText.slice(currentPlan.anchorStartOffset,currentPlan.anchorEndOffset);
      await generate(profileId,currentPlan);
    };

    const apply=async()=>{
      if(!approvedInsert)return;
      if(!isTargetCurrent()){
        approvedInsert=undefined;
        post({type:"state",generating:false,canApply:false,canCopy:Boolean(rawOutput),
          status:"原文已修改，已拒绝插入。",isError:true});
        return;
      }
      const text=approvedInsert;
      approvedInsert=undefined;
      const edit=new vscode.WorkspaceEdit();
      edit.insert(document.uri,document.positionAt(currentPlan.insertOffset),text);
      const ok=await vscode.workspace.applyEdit(edit);
      post({
        type:"state",generating:false,canApply:false,canCopy:true,
        status:ok?"已插入注释（可按撤销键恢复）。":"插入失败（文档可能为只读）。",
        isError:!ok
      });
    };

    panel.webview.html=actionPage(
      "DevFerry 代码注释",
      `<header><h2>DevFerry 代码注释</h2><span id="badge" class="badge">${escapeHtml(formatCommentBadge(currentPlan))}</span></header>
<div class="controls">
  <label>模型 <select id="model"></select></label>
  <label>类型 <select id="kind">
    <option value="auto">自动</option>
    <option value="class">类</option>
    <option value="method">方法</option>
    <option value="line">单行</option>
  </select></label>
</div>
<div class="actions">
  <button id="apply" class="primary" type="button" disabled>插入注释</button>
  <button id="regen" type="button" disabled>重新生成</button>
  <button id="stop" type="button" hidden>停止</button>
  <button id="copy" type="button" disabled>复制</button>
</div>
<div id="status" class="status">正在加载模型…</div>
<pre id="preview" class="output"></pre>
<p class="hint">文件：${escapeHtml(fileName)} · 生成完成后按 Enter 插入，插入后支持原生 Undo。</p>`,
      `const vscode=acquireVsCodeApi();
const modelEl=document.getElementById("model");
const kindEl=document.getElementById("kind");
const badgeEl=document.getElementById("badge");
const applyEl=document.getElementById("apply");
const regenEl=document.getElementById("regen");
const stopEl=document.getElementById("stop");
const copyEl=document.getElementById("copy");
const statusEl=document.getElementById("status");
const previewEl=document.getElementById("preview");
let generating=false,canApply=false,dropdownFocused=false;
for(const el of [modelEl,kindEl]){
  el.addEventListener("focus",()=>dropdownFocused=true);
  el.addEventListener("blur",()=>dropdownFocused=false);
}
kindEl.addEventListener("change",()=>vscode.postMessage({type:"replan",profileId:modelEl.value,kind:kindEl.value}));
modelEl.addEventListener("change",()=>vscode.postMessage({type:"regen",profileId:modelEl.value}));
regenEl.addEventListener("click",()=>vscode.postMessage({type:"regen",profileId:modelEl.value}));
stopEl.addEventListener("click",()=>vscode.postMessage({type:"stop"}));
applyEl.addEventListener("click",()=>vscode.postMessage({type:"apply"}));
copyEl.addEventListener("click",()=>vscode.postMessage({type:"copy"}));
window.addEventListener("keydown",e=>{
  if(e.key==="Enter"&&!generating&&canApply&&!dropdownFocused&&document.activeElement!==regenEl&&document.activeElement!==copyEl){
    e.preventDefault();vscode.postMessage({type:"apply"});
  }
});
window.addEventListener("message",event=>{
  const m=event.data;
  if(m.type==="models"){
    modelEl.innerHTML="";
    for(const item of m.models){const opt=document.createElement("option");opt.value=item.id;opt.textContent=item.label;modelEl.appendChild(opt);}
    if(!m.models.length){const opt=document.createElement("option");opt.value="";opt.textContent="暂无可用模型";modelEl.appendChild(opt);}
    if(m.badge)badgeEl.textContent=m.badge;
    if(typeof m.preview==="string")previewEl.textContent=m.preview;
  }else if(m.type==="preview"){
    previewEl.textContent=m.preview;
    copyEl.disabled=!m.canCopy;
  }else if(m.type==="state"){
    generating=m.generating;canApply=Boolean(m.canApply);
    if(m.badge)badgeEl.textContent=m.badge;
    if(typeof m.preview==="string")previewEl.textContent=m.preview;
    stopEl.hidden=!generating;
    regenEl.disabled=generating||!modelEl.value;
    modelEl.disabled=generating||!modelEl.value;
    kindEl.disabled=generating;
    applyEl.disabled=generating||!canApply;
    copyEl.disabled=!m.canCopy;
    statusEl.textContent=m.status||"";
    statusEl.className=m.isError?"status error":"status";
    if(!generating&&canApply)applyEl.focus();
  }
});
vscode.postMessage({type:"ready"});`
    );

    const subscription=panel.webview.onDidReceiveMessage(async(msg:Record<string,unknown>)=>{
      switch(msg.type){
        case "ready":await sendModels();break;
        case "regen":await generate(String(msg.profileId??""),currentPlan);break;
        case "replan":{
          const rawKind=msg.kind;
          const kind:CommentTargetKind=rawKind==="class"||rawKind==="method"||rawKind==="line"?rawKind:"auto";
          await rebuildAndGenerate(String(msg.profileId??""),kind);
          break;
        }
        case "stop":stop();break;
        case "apply":await apply();break;
        case "copy":if(approvedInsert||rawOutput)await vscode.env.clipboard.writeText((approvedInsert??rawOutput).trimEnd());break;
      }
    });

    panel.onDidDispose(()=>{
      disposed=true;
      stop();
      subscription.dispose();
    });
  }

  dispose(){
    for(const cancel of this.activeCancels)cancel();
    this.activeCancels.clear();
  }
}
