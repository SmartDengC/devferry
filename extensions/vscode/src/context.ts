import * as vscode from "vscode";
import {basename} from "node:path";
import type {SelectionContext} from "@assistant/protocol";
import {MAX_CONTEXT_BYTES} from "./chatContexts";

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

export function currentFile():SelectionContext|null {
  const editor=vscode.window.activeTextEditor;
  if(!editor||!isReadableScheme(editor.document.uri))return null;
  const text=editor.document.getText();
  if(!text.trim()||text.includes("\u0000")||Buffer.byteLength(text,"utf8")>MAX_CONTEXT_BYTES)return null;
  return {path:documentPath(editor.document),text,language:editor.document.languageId};
}
