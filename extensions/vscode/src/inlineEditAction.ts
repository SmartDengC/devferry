import * as vscode from "vscode";
import {basename} from "node:path";
import {ChatController} from "@assistant/core";
import {actionPage,escapeHtml,startOneShot} from "./actionShared";
import {
  buildCaretContext,buildInlinePrompt,extractCodeReplacement,inlineErrorMessage,
  inlineReplacementHint,matchesInlineTarget,type InlineMode
} from "./inlineEditLogic";
import {InsecureProviderError,ProfileStore} from "./storage";

const PREVIEW_SCHEME="devferry-inline-preview";

class InlinePreviewProvider implements vscode.TextDocumentContentProvider {
  private readonly contents=new Map<string,string>();
  private readonly emitter=new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange=this.emitter.event;
  set(uri:vscode.Uri,text:string){this.contents.set(uri.toString(),text);this.emitter.fire(uri);}
  delete(uri:vscode.Uri){this.contents.delete(uri.toString());}
  provideTextDocumentContent(uri:vscode.Uri):string {return this.contents.get(uri.toString())??"";}
  dispose(){this.contents.clear();this.emitter.dispose();}
}

function formatStatusPath(doc:vscode.TextDocument):string {
  const folder=vscode.workspace.getWorkspaceFolder(doc.uri);
  return folder?vscode.workspace.asRelativePath(doc.uri,false):basename(doc.uri.path)||"untitled";
}

export class InlineEditFeature implements vscode.Disposable {
  private readonly previewProvider=new InlinePreviewProvider();
  private readonly providerRegistration:vscode.Disposable;
  private readonly activeCancels=new Set<()=>void>();

  constructor(private readonly context:vscode.ExtensionContext){
    this.providerRegistration=vscode.workspace.registerTextDocumentContentProvider(PREVIEW_SCHEME,this.previewProvider);
  }

  open(){
    const editor=vscode.window.activeTextEditor;
    if(!editor||(editor.document.uri.scheme!=="file"&&editor.document.uri.scheme!=="untitled")){
      void vscode.window.showInformationMessage("DevFerry：请先打开一个代码文件。");
      return;
    }
    const document=editor.document;
    const selection=editor.selection;
    const startOffset=document.offsetAt(selection.start);
    const endOffset=document.offsetAt(selection.end);
    const originalText=document.getText(selection);
    const originalVersion=document.version;
    const fileName=formatStatusPath(document);
    const language=document.languageId;
    const hasSelection=originalText.length>0;
    const caretContext=hasSelection?undefined:buildCaretContext(document.getText(),startOffset);
    const profileStore=new ProfileStore(this.context.globalState,this.context.secrets);

    const panel=vscode.window.createWebviewPanel(
      "devferry.inlineEdit",
      `DevFerry 行内编辑 · ${basename(fileName)}`,
      vscode.ViewColumn.Beside,
      {enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[]}
    );

    const controller=new ChatController();
    const previewUri=vscode.Uri.from({scheme:PREVIEW_SCHEME,path:`/${Date.now()}-${basename(fileName)}`});
    let cancelActive:(()=>void)|undefined;
    let rawOutput="";
    let candidate:string|undefined;
    let previewed=false;
    let disposed=false;

    const post=(msg:Record<string,unknown>)=>{if(!disposed)void panel.webview.postMessage(msg);};
    const isTargetCurrent=()=>matchesInlineTarget(document.getText(),startOffset,endOffset,originalText,originalVersion,document.version);

    const sendModels=async()=>{
      const profiles=await profileStore.availableProfiles();
      post({type:"models",models:profiles.map(p=>({id:p.id,label:`${p.name} · ${p.modelId}`}))});
    };

    const stop=()=>{
      const cancel=cancelActive;
      cancelActive=undefined;
      if(cancel){this.activeCancels.delete(cancel);cancel();}
    };

    const start=async(profileId:string,mode:InlineMode,instruction:string)=>{
      if(!instruction.trim()||!profileId)return;
      stop();
      rawOutput="";candidate=undefined;previewed=false;
      post({type:"state",generating:true,hasOutput:false,canPreview:false,canApply:false,output:"",status:"正在生成…",isError:false});
      let configured:{profile:import("@assistant/protocol").ProviderProfile;apiKey:string};
      try{
        configured=await profileStore.get(profileId);
      }catch(error){
        const message=error instanceof InsecureProviderError
          ?"配置了 API Key 的 HTTP 供应商需在设置中勾选「允许通过 HTTP 明文发送 API Key」"
          :"无法读取供应商配置";
        post({type:"state",generating:false,hasOutput:false,canPreview:false,canApply:false,status:message,isError:true});
        return;
      }
      const prompt=buildInlinePrompt({fileName,language,selectedText:originalText,caretContext,instruction,mode});
      const clearActive=()=>{if(cancelActive){this.activeCancels.delete(cancelActive);cancelActive=undefined;}};
      const cancel=startOneShot({
        controller,
        profile:configured.profile,
        apiKey:configured.apiKey,
        prompt,
        onDelta:chunk=>{
          rawOutput+=chunk;
          post({type:"delta",output:rawOutput});
        },
        onDone:reason=>{
          clearActive();
          const result=extractCodeReplacement(rawOutput,mode,reason,language);
          if(mode==="ask"){
            post({type:"state",generating:false,hasOutput:Boolean(rawOutput),canPreview:false,canApply:false,
              status:reason==="stop"?"回答完成":"回答未完整结束",isError:reason!=="stop"});
            return;
          }
          if(!result.ok){
            post({type:"state",generating:false,hasOutput:Boolean(rawOutput),canPreview:false,canApply:false,
              status:inlineReplacementHint(result.reason),isError:true});
            return;
          }
          candidate=result.value;
          const current=isTargetCurrent();
          post({type:"state",generating:false,hasOutput:true,canPreview:current,canApply:false,
            status:current?"生成完成，请先点击「预览修改」查看差异。":"原文已修改，仅可复制。",isError:!current});
        },
        onCanceled:()=>{
          clearActive();
          post({type:"state",generating:false,hasOutput:Boolean(rawOutput),canPreview:false,canApply:false,status:"已停止",isError:false});
        },
        onError:category=>{
          clearActive();
          post({type:"state",generating:false,hasOutput:Boolean(rawOutput),canPreview:false,canApply:false,
            status:inlineErrorMessage(category),isError:true});
        }
      });
      cancelActive=cancel;
      this.activeCancels.add(cancel);
    };

    const preview=async()=>{
      if(!candidate)return;
      if(!isTargetCurrent()){
        candidate=undefined;previewed=false;
        post({type:"state",generating:false,hasOutput:Boolean(rawOutput),canPreview:false,canApply:false,
          status:"原文已修改，请重新打开行内编辑。",isError:true});
        return;
      }
      const docText=document.getText();
      const updated=docText.slice(0,startOffset)+candidate+docText.slice(endOffset);
      this.previewProvider.set(previewUri,updated);
      previewed=true;
      await vscode.commands.executeCommand(
        "vscode.diff",
        document.uri,
        previewUri,
        `DevFerry 预览：${basename(fileName)}（左侧原文 / 右侧替换结果）`,
        {preview:true,preserveFocus:true}
      );
      post({type:"state",generating:false,hasOutput:true,canPreview:true,canApply:true,
        status:"已打开差异预览，确认无误后点击「确认替换/插入」（支持撤销）。",isError:false});
    };

    const apply=async()=>{
      if(!candidate||!previewed)return;
      if(!isTargetCurrent()){
        candidate=undefined;previewed=false;
        post({type:"state",generating:false,hasOutput:Boolean(rawOutput),canPreview:false,canApply:false,
          status:"原文已修改，已拒绝覆盖。",isError:true});
        return;
      }
      const textToApply=candidate;
      candidate=undefined;previewed=false;
      const edit=new vscode.WorkspaceEdit();
      const range=new vscode.Range(document.positionAt(startOffset),document.positionAt(endOffset));
      edit.replace(document.uri,range,textToApply);
      const ok=await vscode.workspace.applyEdit(edit);
      if(ok){
        post({type:"state",generating:false,hasOutput:true,canPreview:false,canApply:false,
          status:"已应用修改（可按撤销键恢复）。",isError:false});
      }else{
        post({type:"state",generating:false,hasOutput:true,canPreview:false,canApply:false,
          status:"应用修改失败（文档可能为只读）。",isError:true});
      }
    };

    panel.webview.html=actionPage(
      "DevFerry 行内编辑",
      `<header><h2>DevFerry 行内编辑</h2><span class="badge">${escapeHtml(hasSelection?"选中代码":"光标处")} · ${escapeHtml(fileName)}</span></header>
<div class="controls">
  <label>模型 <select id="model"></select></label>
  <label>模式 <select id="mode"><option value="ask">问答 Ask</option><option value="edit">编辑 Edit</option></select></label>
</div>
<textarea id="prompt" placeholder="输入你的问题或修改要求（Cmd/Ctrl+Enter 发送）…"></textarea>
<div class="actions">
  <button id="send" class="primary" type="button">生成</button>
  <button id="stop" type="button" hidden>停止</button>
  <button id="preview" type="button" disabled>预览修改</button>
  <button id="apply" class="primary" type="button" disabled>确认替换/插入</button>
  <button id="copy" type="button" disabled>复制</button>
</div>
<div id="status" class="status"></div>
<pre id="output" class="output"></pre>
<p class="hint">Edit 模式必须先预览差异再确认写入；支持原生 Undo。</p>`,
      `const vscode=acquireVsCodeApi();
const modelEl=document.getElementById("model");
const modeEl=document.getElementById("mode");
const promptEl=document.getElementById("prompt");
const sendEl=document.getElementById("send");
const stopEl=document.getElementById("stop");
const previewEl=document.getElementById("preview");
const applyEl=document.getElementById("apply");
const copyEl=document.getElementById("copy");
const statusEl=document.getElementById("status");
const outputEl=document.getElementById("output");
let generating=false;
const submit=()=>{
  const text=promptEl.value.trim();
  if(generating||!text||!modelEl.value)return;
  vscode.postMessage({type:"start",profileId:modelEl.value,mode:modeEl.value,instruction:text});
};
sendEl.addEventListener("click",submit);
stopEl.addEventListener("click",()=>vscode.postMessage({type:"stop"}));
previewEl.addEventListener("click",()=>vscode.postMessage({type:"preview"}));
applyEl.addEventListener("click",()=>vscode.postMessage({type:"apply"}));
copyEl.addEventListener("click",()=>vscode.postMessage({type:"copy"}));
promptEl.addEventListener("keydown",e=>{if(e.key==="Enter"&&(e.metaKey||e.ctrlKey)){e.preventDefault();submit();}});
window.addEventListener("message",event=>{
  const m=event.data;
  if(m.type==="models"){
    modelEl.innerHTML="";
    for(const item of m.models){const opt=document.createElement("option");opt.value=item.id;opt.textContent=item.label;modelEl.appendChild(opt);}
    if(!m.models.length){const opt=document.createElement("option");opt.value="";opt.textContent="暂无可用模型";modelEl.appendChild(opt);}
    sendEl.disabled=generating||!m.models.length;
  }else if(m.type==="delta"){
    outputEl.textContent=m.output;
    copyEl.disabled=!m.output;
  }else if(m.type==="state"){
    generating=m.generating;
    sendEl.disabled=generating||!modelEl.value;
    modelEl.disabled=generating;
    modeEl.disabled=generating;
    promptEl.disabled=generating;
    stopEl.hidden=!generating;
    previewEl.disabled=generating||!m.canPreview;
    applyEl.disabled=generating||!m.canApply;
    copyEl.disabled=!m.hasOutput;
    if(typeof m.output==="string")outputEl.textContent=m.output;
    statusEl.textContent=m.status||"";
    statusEl.className=m.isError?"status error":"status";
  }
});
vscode.postMessage({type:"ready"});`
    );

    const subscription=panel.webview.onDidReceiveMessage(async(msg:Record<string,unknown>)=>{
      switch(msg.type){
        case "ready":await sendModels();break;
        case "start":{
          const profileId=typeof msg.profileId==="string"?msg.profileId:"";
          const instruction=typeof msg.instruction==="string"?msg.instruction:"";
          await start(profileId,msg.mode==="edit"?"edit":"ask",instruction);
          break;
        }
        case "stop":stop();break;
        case "preview":await preview();break;
        case "apply":await apply();break;
        case "copy":if(rawOutput)await vscode.env.clipboard.writeText(rawOutput);break;
      }
    });

    panel.onDidDispose(()=>{
      disposed=true;
      stop();
      subscription.dispose();
      this.previewProvider.delete(previewUri);
    });
  }

  dispose(){
    for(const cancel of this.activeCancels)cancel();
    this.activeCancels.clear();
    this.providerRegistration.dispose();
    this.previewProvider.dispose();
  }
}
