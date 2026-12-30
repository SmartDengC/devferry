import * as vscode from "vscode";
import {basename,relative} from "node:path";
import {ChatController} from "@assistant/core";
import {startOneShot} from "./actionShared";
import {buildCommitPrompt,cleanCommitMessage,commitErrorMessage,formatCommitDiff,type CommitDiffFile} from "./commitMessageLogic";
import {InsecureProviderError,ProfileStore} from "./storage";

interface GitChange {
  uri:vscode.Uri;
  originalUri?:vscode.Uri;
  status:number;
}

interface GitRepository {
  rootUri:vscode.Uri;
  inputBox:{value:string};
  state:{indexChanges:GitChange[];workingTreeChanges:GitChange[]};
  diffWithHEAD(path?:string):Promise<string>;
  diffIndexWithHEAD(path?:string):Promise<string>;
}

type CommitGeneration={cancel?:()=>void};
type CommitProfile=Awaited<ReturnType<ProfileStore["get"]>>;

interface GitAPI {
  repositories:GitRepository[];
}

interface GitExtensionExports {
  getAPI(version:1):GitAPI;
}

function statusLabel(code:number):string {
  // VS Code built-in git Status enum values (common subset).
  switch(code){
    case 0:case 5:return "Modified";
    case 1:case 7:return "Added";
    case 2:case 6:return "Deleted";
    case 3:return "Renamed";
    case 4:return "Copied";
    default:return "Modified";
  }
}

export class CommitMessageFeature implements vscode.Disposable {
  private readonly active=new Map<string,CommitGeneration>();
  private disposed=false;
  private readonly controller=new ChatController();

  constructor(private readonly context:vscode.ExtensionContext){}

  private async pickRepository(sourceControl?:vscode.SourceControl):Promise<GitRepository|undefined> {
    const gitExtension=vscode.extensions.getExtension<GitExtensionExports>("vscode.git");
    if(!gitExtension){
      void vscode.window.showWarningMessage("DevFerry：未检测到 VS Code 内置 Git 扩展。");
      return undefined;
    }
    const exports=gitExtension.isActive?gitExtension.exports:await gitExtension.activate();
    const repos=exports.getAPI(1).repositories;
    if(!repos.length){
      void vscode.window.showInformationMessage("DevFerry：当前工作区没有可用的 Git 仓库。");
      return undefined;
    }
    if(sourceControl?.rootUri){
      const match=repos.find(r=>r.rootUri.toString()===sourceControl.rootUri!.toString());
      if(match)return match;
    }
    if(repos.length===1)return repos[0];
    const picked=await vscode.window.showQuickPick(
      repos.map(repo=>({label:basename(repo.rootUri.fsPath)||repo.rootUri.path,description:repo.rootUri.fsPath,repo})),
      {placeHolder:"选择要生成 Commit 信息的 Git 仓库"}
    );
    return picked?.repo;
  }

  private async collectDiffFiles(repo:GitRepository):Promise<CommitDiffFile[]> {
    const staged=repo.state.indexChanges;
    const useStaged=staged.length>0;
    const changes=useStaged?staged:repo.state.workingTreeChanges;
    if(!changes.length)return [];
    const rootPath=repo.rootUri.fsPath;
    const files:CommitDiffFile[]=[];
    for(const change of changes){
      const rel=(relative(rootPath,change.uri.fsPath)||basename(change.uri.fsPath)).replaceAll("\\","/");
      let diff="";
      if(change.status!==7){
        try{
          diff=useStaged
            ?await repo.diffIndexWithHEAD(change.uri.fsPath)
            :await repo.diffWithHEAD(change.uri.fsPath);
        }catch{diff="";}
      }
      files.push({status:statusLabel(change.status),path:rel,diff});
    }
    return files;
  }

  private async pickProfile():Promise<CommitProfile|undefined> {
    const profileStore=new ProfileStore(this.context.globalState,this.context.secrets);
    const profiles=await profileStore.availableProfiles();
    if(this.disposed)return;
    if(!profiles.length){
      void vscode.window.showWarningMessage("DevFerry：暂无可用模型，请先在供应商设置中配置。");
      return;
    }
    const selected=await vscode.window.showQuickPick(
      profiles.map(p=>({label:`${p.name} · ${p.modelId}`,id:p.id})),
      {placeHolder:"选择用于生成 Commit 信息的模型"}
    );
    if(!selected||this.disposed)return;
    try{
      return await profileStore.get(selected.id);
    }catch(error){
      const msg=error instanceof InsecureProviderError
        ?"配置了 API Key 的 HTTP 供应商需在设置中勾选「允许通过 HTTP 明文发送 API Key」。"
        :"无法读取供应商配置。";
      void vscode.window.showWarningMessage(`DevFerry：${msg}`);
    }
  }

  async generate(sourceControl?:vscode.SourceControl){
    if(this.disposed)return;
    const repo=await this.pickRepository(sourceControl);
    if(!repo||this.disposed)return;
    const key=repo.rootUri.toString();
    if(this.active.has(key)){
      void vscode.window.showInformationMessage("DevFerry：该仓库正在生成 Commit 信息，请稍候。");
      return;
    }
    const operation:CommitGeneration={};
    this.active.set(key,operation);

    try{
      const files=await this.collectDiffFiles(repo);
      if(this.disposed)return;
      if(!files.length){
        void vscode.window.showInformationMessage("DevFerry：没有检测到已暂存或未暂存的 Git 变更。");
        return;
      }
      const configured=await this.pickProfile();
      if(!configured||this.disposed)return;
      const prompt=buildCommitPrompt(formatCommitDiff(files));
      await vscode.window.withProgress(
        {location:vscode.ProgressLocation.SourceControl,title:"DevFerry：正在生成 Commit 信息…",cancellable:true},
        (_progress,token)=>this.stream(repo,key,operation,configured,prompt,token)
      );
    }finally{
      if(this.active.get(key)===operation)this.active.delete(key);
    }
  }

  private async stream(repo:GitRepository,key:string,operation:CommitGeneration,configured:CommitProfile,prompt:string,token:vscode.CancellationToken){
    if(this.disposed||token.isCancellationRequested||this.active.get(key)!==operation)return;
    const previousValue=repo.inputBox.value;
    let raw="";
    let finished=false;
    let subscription:vscode.Disposable|undefined;

    try{
      await new Promise<void>(resolve=>{
        const isCurrent=()=>!finished&&this.active.get(key)===operation;
        const finish=(value:string,warning?:string)=>{
          if(!isCurrent())return;
          finished=true;
          repo.inputBox.value=value;
          if(warning)void vscode.window.showWarningMessage(`DevFerry：${warning}`);
          resolve();
        };
        const cancel=startOneShot({
          controller:this.controller,...configured,prompt,
          onDelta:chunk=>{
            if(!isCurrent()||token.isCancellationRequested)return;
            raw+=chunk;
            repo.inputBox.value=raw;
          },
          onDone:reason=>{
            if(token.isCancellationRequested){finish(previousValue);return;}
            if(reason!=="stop"){
              finish(previousValue,"模型回复未完整结束，已保留原 Commit 信息。");
              return;
            }
            const message=cleanCommitMessage(raw);
            if(message)finish(message);
            else finish(previousValue,"模型未返回有效的 Commit 信息。");
          },
          onCanceled:()=>finish(previousValue),
          onError:category=>finish(previousValue,commitErrorMessage(category))
        });
        operation.cancel=()=>{
          finish(previousValue);
          cancel();
        };
        subscription=token.onCancellationRequested(operation.cancel);
        if(token.isCancellationRequested)operation.cancel();
      });
    }finally{
      subscription?.dispose();
      operation.cancel=undefined;
    }
  }

  dispose(){
    this.disposed=true;
    for(const operation of this.active.values())operation.cancel?.();
    this.active.clear();
  }
}
