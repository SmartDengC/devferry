import {runInNewContext} from "node:vm";
import {expect,it,vi} from "vitest";
import {renderChatHtml} from "../src/chatViewHtml";

it("tracks theme classes until teardown and resyncs restored pages",()=>{
  const template='<meta http-equiv="Content-Security-Policy" content="old">';
  const html=renderChatHtml(template,"test","vscode-webview:",path=>path);
  const script=html.match(/<script nonce="test">([\s\S]+)<\/script>/)?.[1];
  const window=new EventTarget();
  let themeClass="vscode-light";
  const body={classList:{contains:(name:string)=>name===themeClass}};
  const document={documentElement:{dataset:{}},body:undefined as typeof body|undefined};
  const themes:string[]=[];
  window.addEventListener("devferry:theme",event=>themes.push((event as CustomEvent<string>).detail));
  let notify:()=>void=()=>{};
  const observe=vi.fn();
  const disconnect=vi.fn();
  class MutationObserver {
    constructor(callback:()=>void){notify=callback;}
    observe=observe;
    disconnect=disconnect;
  }
  const lifecycle=(type:string,persisted:boolean)=>window.dispatchEvent(Object.assign(new Event(type),{persisted}));
  runInNewContext(script!,{window,document,Event,CustomEvent,MutationObserver,acquireVsCodeApi:()=>({})});

  expect(document.documentElement.dataset).toEqual({host:"vscode"});
  expect(observe).not.toHaveBeenCalled();
  document.body=body;
  window.dispatchEvent(new Event("DOMContentLoaded"));
  expect(observe).toHaveBeenCalledExactlyOnceWith(document.body,{attributes:true,attributeFilter:["class"]});
  themeClass="vscode-high-contrast";
  notify();
  expect(themes).toEqual(["light","dark"]);

  lifecycle("pagehide",true);
  expect(disconnect).toHaveBeenCalledTimes(1);
  themeClass="vscode-high-contrast-light";
  lifecycle("pageshow",true);
  expect(observe).toHaveBeenCalledTimes(2);
  expect(themes).toEqual(["light","dark","light"]);

  lifecycle("pagehide",false);
  expect(disconnect).toHaveBeenCalledTimes(2);
  lifecycle("pageshow",true);
  expect(observe).toHaveBeenCalledTimes(2);
});
