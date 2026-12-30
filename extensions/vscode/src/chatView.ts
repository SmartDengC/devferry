import * as vscode from "vscode";
import {randomBytes,randomUUID} from "node:crypto";
import {HostBridge} from "./hostBridge";
import {HistoryStore,ProfileStore,projectKey} from "./storage";
import {currentFile,currentSelection} from "./context";
import {renderChatHtml} from "./chatViewHtml";
import {ContextLimitError,mergeContexts,type SelectionContext} from "@assistant/protocol";

export class ChatView implements vscode.WebviewViewProvider,vscode.Disposable {
  private view?:vscode.WebviewView;
  private bridge?:HostBridge;
  private disposables:vscode.Disposable[]=[];
  private initialized=false;
  private pendingSelections:SelectionContext[]=[];
  private readonly workspaceChange:vscode.Disposable;
  constructor(private readonly context:vscode.ExtensionContext){
    this.workspaceChange=vscode.workspace.onDidChangeWorkspaceFolders(()=>{
      this.pendingSelections=[];
      if(this.view)void this.mount(this.view);
    });
  }
  get hasRoundTrip(){return this.initialized;}
  async addSelectionToChat(){
    const selection=currentSelection();
    if(!selection)return;
    await this.enqueueSelection(selection);
  }
  async addFileToChat(){
    const file=await currentFile();
    if(!file){
      void vscode.window.showInformationMessage("DevFerry：当前没有可添加的项目文本文件（或文件超过 128 KiB）。");
      return;
    }
    await this.enqueueSelection(file);
  }
  private async enqueueSelection(item:SelectionContext){
    try{
      this.pendingSelections=mergeContexts(this.pendingSelections,[item]);
    }catch(error){
      if(!(error instanceof ContextLimitError))throw error;
      void vscode.window.showInformationMessage("DevFerry：待添加的上下文最多 8 项，总计 128 KiB。");
      return;
    }
    await vscode.commands.executeCommand("devferry.chat.focus");
    await this.notifySelection();
  }
  private async notifySelection(){
    if(this.initialized&&this.pendingSelections.length&&this.view)
      await this.view.webview.postMessage({type:"devferry.editorSelection"});
  }
  private takeSelection(){
    return this.pendingSelections.shift()??null;
  }
  private takeSelections(){
    return this.pendingSelections.splice(0);
  }
  private project(){
    const folders=(vscode.workspace.workspaceFolders??[]).map(f=>f.uri.toString());
    if(vscode.workspace.workspaceFile)folders.push(vscode.workspace.workspaceFile.toString());
    return projectKey(folders);
  }
  private close(){this.bridge?.dispose();this.bridge=undefined;for(const d of this.disposables.splice(0))d.dispose();}
  async resolveWebviewView(view:vscode.WebviewView){this.view=view;await this.mount(view);}
  private async mount(view:vscode.WebviewView){
    this.close();this.initialized=false;
    const root=vscode.Uri.joinPath(this.context.extensionUri,"dist","ui");
    view.webview.options={enableScripts:true,localResourceRoots:[root]};
    const profileStore=new ProfileStore(this.context.globalState,this.context.secrets);
    const history=new HistoryStore(this.context.globalStorageUri.fsPath,this.project());
    const bridge=new HostBridge(profileStore,history,currentSelection,t=>vscode.env.clipboard.writeText(t),event=>{
      if(this.bridge===bridge)void view.webview.postMessage({version:1,id:randomUUID(),method:"chat.event",payload:event});
    },()=>this.takeSelection(),currentFile,()=>this.takeSelections());
    this.bridge=bridge;
    this.disposables.push(view.webview.onDidReceiveMessage(async(input:unknown)=>{
      const reply=await bridge.handle(input);
      if(this.bridge!==bridge)return;
      // Requests from the production UI prove real webview bootstrap and host dispatch.
      const ready=reply.ok&&input&&typeof input==="object"&&"method" in input&&input.method==="chat.list";
      if(ready)this.initialized=true;
      if(!reply.ok&&reply.error==="HISTORY_DAMAGED")void vscode.window.showWarningMessage("DevFerry：本地会话历史损坏，原文件已保留。请备份后检查或恢复历史文件。");
      await view.webview.postMessage(reply);
      if(ready&&this.bridge===bridge)await this.notifySelection();
    }),view.onDidDispose(()=>{if(this.view===view){this.close();this.view=undefined;}}));
    try{
      const template=Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root,"index.html"))).toString("utf8");
      if(this.bridge===bridge)view.webview.html=renderChatHtml(template,randomBytes(18).toString("hex"),view.webview.cspSource,path=>view.webview.asWebviewUri(vscode.Uri.joinPath(root,...path.split("/"))).toString());
    }catch{if(this.bridge===bridge)view.webview.html="<html><body>DevFerry UI assets missing. Rebuild the extension.</body></html>";}
  }
  dispose(){this.workspaceChange.dispose();this.close();this.view=undefined;this.pendingSelections=[];}
}
