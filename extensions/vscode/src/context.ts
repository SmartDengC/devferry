import * as vscode from "vscode";
import {basename} from "node:path";
import type {SelectionContext} from "@assistant/protocol";
export function currentSelection():SelectionContext|null {
  const editor=vscode.window.activeTextEditor;
  if(!editor||editor.selection.isEmpty)return null;
  const text=editor.document.getText(editor.selection);
  if(!text.trim()||text.length>128*1024)return null;
  const uri=editor.document.uri;
  const folder=vscode.workspace.getWorkspaceFolder(uri);
  const path=folder?vscode.workspace.asRelativePath(uri,false):basename(uri.path)||"untitled";
  return {path,text,language:editor.document.languageId};
}
