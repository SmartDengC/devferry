import { createRoot } from "react-dom/client";
import { BridgeClient,type Transport } from "./bridge/client";
import { createMockHost } from "./bridge/mockHost";
import { ChatPanel } from "./chat/ChatPanel";
import "./styles.css";
declare global {interface Window { devferryHostTransport?:Transport }}
const host=window.devferryHostTransport;
const mockMode=!host&&(import.meta.env.DEV||new URLSearchParams(window.location.search).get("mock")==="1");
const root=createRoot(document.getElementById("root")!);
if(host||mockMode){
  const simulated=mockMode?createMockHost():undefined;
  const bridge=new BridgeClient(host??simulated!.transport);
  root.render(<ChatPanel bridge={bridge} mock={mockMode}/>);
  window.addEventListener("pagehide",()=>{bridge.dispose();simulated?.dispose();},{once:true});
}else{
  root.render(<main className="unconnected"><h1>DevFerry</h1><p>未连接 IDE Host。开发预览请使用 Mock 模式。</p></main>);
}
