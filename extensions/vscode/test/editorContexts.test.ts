import {afterEach,describe,expect,it,vi} from "vitest";
import {mkdir,mkdtemp,rm,symlink,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,relative,sep} from "node:path";
import {MAX_CONTEXT_BYTES,MAX_CONTEXT_ITEMS,contextByteLength} from "@assistant/protocol";
import type {ExtensionContext} from "vscode";
import {currentFile} from "../src/context";
import {ChatView} from "../src/chatView";

const vscode=vi.hoisted(()=>({
  window:{activeTextEditor:undefined as unknown,showInformationMessage:vi.fn()},
  workspace:{getWorkspaceFolder:vi.fn(),asRelativePath:vi.fn(),onDidChangeWorkspaceFolders:vi.fn()},
  commands:{executeCommand:vi.fn()}
}));
vi.mock("vscode",()=>vscode);

const dirs:string[]=[];
afterEach(async()=>{
  vi.resetAllMocks();
  vscode.window.activeTextEditor=undefined;
  await Promise.all(dirs.splice(0).map(path=>rm(path,{recursive:true,force:true})));
});

const uri=(path:string,scheme="file")=>({scheme,path,fsPath:path,toString:()=>`${scheme}:${path}`});
function select(path:string,text:string,scheme="file"){
  const getText=vi.fn(()=>text);
  vscode.window.activeTextEditor={document:{uri:uri(path,scheme),languageId:"typescript",getText},selection:{isEmpty:false}};
  return getText;
}
function workspace(root:string){
  vscode.workspace.getWorkspaceFolder.mockImplementation(file=>
    file.fsPath.startsWith(root+sep)?{uri:uri(root)}:undefined
  );
  vscode.workspace.asRelativePath.mockImplementation(file=>relative(root,file.fsPath));
  vscode.workspace.onDidChangeWorkspaceFolders.mockReturnValue({dispose:vi.fn()});
}

describe("current workspace file",()=>{
  async function fixture(){
    const base=await mkdtemp(join(tmpdir(),"devferry-context-"));
    dirs.push(base);
    const root=join(base,"workspace"),outside=join(base,"outside");
    await Promise.all([mkdir(root),mkdir(outside)]);
    workspace(root);
    return {root,outside};
  }

  it("captures the active text snapshot and accepts an in-workspace symlink",async()=>{
    const {root}=await fixture();
    const sources=join(root,"code");
    await mkdir(sources);
    await symlink(sources,join(root,"link"),"junction");
    await writeFile(join(sources,"source.ts"),"old");
    select(join(root,"link","source.ts"),"未保存的代码");
    expect(await currentFile()).toEqual({path:join("link","source.ts"),text:"未保存的代码",language:"typescript"});
  });

  it("excludes outside files, escaping symlinks, directories, missing files and unsupported schemes",async()=>{
    const {root,outside}=await fixture();
    const external=join(outside,"external.ts");
    await writeFile(external,"outside");
    await symlink(outside,join(root,"link"),"junction");
    await mkdir(join(root,"dir"));
    for(const [path,scheme] of [
      [external,"file"],[join(root,"link","external.ts"),"file"],[join(root,"dir"),"file"],
      [join(root,"missing.ts"),"file"],[join(root,"draft"),"untitled"],[join(root,"result"),"git"]
    ]){
      const getText=select(path,"outside",scheme);
      expect(await currentFile()).toBeNull();
      expect(getText).not.toHaveBeenCalled();
    }
  });

  it("excludes binary and blank text and caps both disk and editor snapshot sizes",async()=>{
    const {root}=await fixture();
    const file=join(root,"source.ts");
    await writeFile(file,"source");
    for(const text of [" \r\n\t", "binary\u0000", "binary\u0001", "中".repeat(44_000)]){
      select(file,text);
      expect(await currentFile()).toBeNull();
    }
    await writeFile(file,Buffer.alloc(MAX_CONTEXT_BYTES+1));
    const getText=select(file,"small replacement");
    expect(await currentFile()).toBeNull();
    expect(getText).not.toHaveBeenCalled();
  });
});

it("bounds shortcuts queued before the view is ready and shares the budget with current files",async()=>{
  const root=await mkdtemp(join(tmpdir(),"devferry-queue-"));
  dirs.push(root);
  workspace(root);
  const view=new ChatView({} as ExtensionContext);
  try{
    for(let i=0;i<MAX_CONTEXT_ITEMS+1;i++){
      select(join(root,`f${i}.ts`),"snapshot");
      await view.addSelectionToChat();
    }
    expect(view["takeSelections"]().map(item=>item.path)).toEqual(
      Array.from({length:MAX_CONTEXT_ITEMS},(_,i)=>`f${i}.ts`)
    );
    expect(vscode.commands.executeCommand).toHaveBeenCalledTimes(MAX_CONTEXT_ITEMS);

    const text="中".repeat(24_000);
    const file=join(root,"source.ts");
    await writeFile(file,text);
    select(file,text);
    await view.addFileToChat();
    select(join(root,"another.ts"),text);
    await view.addSelectionToChat();
    const remaining=view["takeSelections"]();
    expect(remaining).toEqual([{path:"source.ts",text,language:"typescript"}]);
    expect(contextByteLength(remaining)).toBeLessThan(MAX_CONTEXT_BYTES);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(2);
  }finally{view.dispose();}
});
