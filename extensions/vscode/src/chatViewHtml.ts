/** Only local Vite assets and a nonce-protected native bridge are allowed. */
export function renderChatHtml(template:string,nonce:string,cspSource:string,uri:(path:string)=>string):string {
  const csp=`default-src 'none'; script-src 'nonce-${nonce}' ${cspSource}; style-src ${cspSource}; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';`;
  const bridge=`<script nonce="${nonce}">(()=>{const vscode=acquireVsCodeApi();window.devferryHostTransport={send(message){vscode.postMessage(message)},subscribe(listener){const handler=event=>listener(event.data);window.addEventListener("message",handler);return()=>window.removeEventListener("message",handler)}}})();</script>`;
  const output=template.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i,`<meta http-equiv="Content-Security-Policy" content="${csp}">${bridge}`)
    .replace(/(src|href)="\.\/(assets\/[A-Za-z0-9_.-]+)"/g,(_match,attr,path)=>`${attr}="${uri(path)}"`);
  if(!output.includes(bridge)||/["']\.\/assets\//.test(output))throw Error("Invalid UI assets");
  return output;
}
