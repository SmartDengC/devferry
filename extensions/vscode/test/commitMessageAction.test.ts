import {afterEach,expect,it,vi} from "vitest";
import type {CancellationToken,ExtensionContext,SourceControl} from "vscode";
import {CommitMessageFeature} from "../src/commitMessageAction";
import {startOneShot,type OneShotRequest} from "../src/actionShared";

const vscode=vi.hoisted(()=>({
  extensions:{getExtension:vi.fn()},
  window:{showQuickPick:vi.fn(),showInformationMessage:vi.fn(),showWarningMessage:vi.fn(),withProgress:vi.fn()},
  ProgressLocation:{SourceControl:1}
}));
vi.mock("vscode",()=>vscode);
vi.mock("../src/actionShared",()=>({startOneShot:vi.fn()}));

afterEach(()=>vi.resetAllMocks());

function repository(path:string){
  const rootUri={path,fsPath:path,toString:()=>`file:${path}`};
  return {
    rootUri,inputBox:{value:`original ${path}`},
    state:{indexChanges:[{uri:{fsPath:`${path}/file.ts`},status:0}],workingTreeChanges:[]},
    diffIndexWithHEAD:vi.fn(async()=>"+ added")
  };
}

function progressToken(){
  let canceled=false;
  let listener:(()=>void)|undefined;
  const dispose=vi.fn();
  const token={
    get isCancellationRequested(){return canceled;},
    onCancellationRequested:vi.fn(callback=>{listener=callback;return {dispose};})
  } as CancellationToken;
  return {token,dispose,cancel(){canceled=true;listener?.();}};
}

function fixture(){
  const a=repository("/repo-a"),b=repository("/repo-b");
  vscode.extensions.getExtension.mockReturnValue({isActive:true,exports:{getAPI:()=>({repositories:[a,b]})}});
  vscode.window.showQuickPick.mockImplementation(async choices=>choices[0]);
  const tokens:ReturnType<typeof progressToken>[]=[];
  vscode.window.withProgress.mockImplementation((_options,task)=>{
    const progress=progressToken();
    tokens.push(progress);
    return task({},progress.token);
  });
  const runs:{request:OneShotRequest;cancel:ReturnType<typeof vi.fn>}[]=[];
  vi.mocked(startOneShot).mockImplementation(request=>{
    const cancel=vi.fn();
    runs.push({request,cancel});
    return cancel;
  });
  const feature=new CommitMessageFeature({
    globalState:{get:()=>[{
      id:"model",name:"test",protocol:"openai-chat",baseUrl:"https://example.test/v1",
      modelId:"test",maxOutputTokens:20,timeoutMs:1000,proxyMode:"direct"
    }]},
    secrets:{get:async()=>undefined}
  } as unknown as ExtensionContext);
  const generate=(repo:typeof a)=>feature.generate({rootUri:repo.rootUri} as SourceControl);
  return {a,b,feature,generate,tokens,runs};
}

it("claims the repository before collecting diffs and allows independent repositories to stream",async()=>{
  const f=fixture();
  let releaseDiff!:(diff:string)=>void;
  f.a.diffIndexWithHEAD.mockImplementationOnce(()=>new Promise(resolve=>{releaseDiff=resolve;}));
  try{
    const first=f.generate(f.a);
    await vi.waitFor(()=>expect(f.a.diffIndexWithHEAD).toHaveBeenCalledOnce());
    await f.generate({...f.a}); // A different wrapper for the same repository URI.
    expect(f.a.diffIndexWithHEAD).toHaveBeenCalledOnce();

    const other=f.generate(f.b);
    await vi.waitFor(()=>expect(f.runs).toHaveLength(1));
    f.runs[0].request.onDelta("feat: second repo");
    expect(f.b.inputBox.value).toBe("feat: second repo");
    expect(f.a.inputBox.value).toBe("original /repo-a");

    releaseDiff("+ first repo");
    await vi.waitFor(()=>expect(f.runs).toHaveLength(2));
    f.runs[1].request.onDelta("fix: first repo");
    f.runs[1].request.onDone("stop");
    await first;
    await f.generate(f.b);
    expect(f.b.diffIndexWithHEAD).toHaveBeenCalledOnce();
    f.runs[0].request.onDone("stop");
    await other;
  }finally{releaseDiff?.("");f.feature.dispose();}
});

it("cancels a repository and ignores its late callbacks during a replacement run",async()=>{
  const f=fixture();
  try{
    const first=f.generate(f.a);
    await vi.waitFor(()=>expect(f.runs).toHaveLength(1));
    const stale=f.runs[0];
    stale.request.onDelta("partial old reply");
    f.tokens[0].cancel();
    await first;
    expect(stale.cancel).toHaveBeenCalledOnce();
    expect(f.tokens[0].dispose).toHaveBeenCalledOnce();
    expect(f.a.inputBox.value).toBe("original /repo-a");

    const replacement=f.generate(f.a);
    await vi.waitFor(()=>expect(f.runs).toHaveLength(2));
    const current=f.runs[1].request;
    current.onDelta("fix: replacement");
    stale.request.onDelta("late");
    stale.request.onCanceled();
    stale.request.onDone("stop");
    expect(f.a.inputBox.value).toBe("fix: replacement");
    current.onDone("stop");
    await replacement;
    expect(f.a.inputBox.value).toBe("fix: replacement");
  }finally{f.feature.dispose();}
});
