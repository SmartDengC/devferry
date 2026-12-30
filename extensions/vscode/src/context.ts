import * as vscode from "vscode";
import {realpath,stat} from "node:fs/promises";
import {basename,isAbsolute,relative,sep} from "node:path";
import {MAX_CONTEXT_BYTES,type SelectionContext} from "@assistant/protocol";

function documentPath(doc:vscode.TextDocument):string {
  const uri=doc.uri;
  const folder=vscode.workspace.getWorkspaceFolder(uri);
  return folder?vscode.workspace.asRelativePath(uri,false):basename(uri.path)||"untitled";
}

function isReadableScheme(uri:vscode.Uri):boolean {
  return uri.scheme==="file"||uri.scheme==="untitled";
}

export function currentSelection():SelectionContext|null {
  const editor=vscode.window.activeTextEditor;
  if(!editor||editor.selection.isEmpty||!isReadableScheme(editor.document.uri))return null;
  const text=editor.document.getText(editor.selection);
  if(!text.trim()||Buffer.byteLength(text,"utf8")>MAX_CONTEXT_BYTES)return null;
  return {path:documentPath(editor.document),text,language:editor.document.languageId};
}

async function isWorkspaceFile(uri:vscode.Uri,folder:vscode.WorkspaceFolder):Promise<boolean> {
  try{
    const [root,file]=await Promise.all([realpath(folder.uri.fsPath),realpath(uri.fsPath)]);
    const path=relative(root,file);
    if(!path||path===".."||path.startsWith(`..${sep}`)||isAbsolute(path))return false;
    const info=await stat(file);
    return info.isFile()&&info.size<=MAX_CONTEXT_BYTES;
  }catch{
    return false;
  }
}

export async function currentFile():Promise<SelectionContext|null> {
  const doc=vscode.window.activeTextEditor?.document;
  if(doc?.uri.scheme!=="file")return null;
  const folder=vscode.workspace.getWorkspaceFolder(doc.uri);
  if(folder?.uri.scheme!=="file"||!await isWorkspaceFile(doc.uri,folder))return null;
  if(vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.toString()!==folder.uri.toString())return null;
  const text=doc.getText();
  if(Buffer.byteLength(text,"utf8")>MAX_CONTEXT_BYTES||!text.trim())return null;
  // Binary files reopened as text can contain control characters even without NULs.
  for(let i=0;i<text.length;i++){
    const code=text.charCodeAt(i);
    if(code<9||(code>13&&code<32)||(code>=127&&code<=159))return null;
  }
  return {path:vscode.workspace.asRelativePath(doc.uri,false),text,language:doc.languageId};
}
