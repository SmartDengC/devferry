/** Only local Vite assets and a nonce-protected native bridge are allowed. */
export function renderChatHtml(template:string,nonce:string,cspSource:string,uri:(path:string)=>string):string {
  const csp=`default-src 'none'; script-src 'nonce-${nonce}' ${cspSource}; style-src ${cspSource}; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';`;
  const bridge=`<script nonce="${nonce}">(()=>{
    const vscode=acquireVsCodeApi();
    document.documentElement.dataset.host="vscode";
    const syncTheme=()=>{
      const classes=document.body.classList;
      const dark=classes.contains("vscode-dark")||classes.contains("vscode-high-contrast");
      window.dispatchEvent(new CustomEvent("devferry:theme",{detail:dark?"dark":"light"}));
    };
    const observer=typeof MutationObserver==="undefined"?undefined:new MutationObserver(syncTheme);
    const observeTheme=()=>{
      if(!document.body)return;
      syncTheme();
      observer?.observe(document.body,{attributes:true,attributeFilter:["class"]});
    };
    const resumeTheme=event=>{if(event.persisted)observeTheme()};
    if(document.body)observeTheme();
    else window.addEventListener("DOMContentLoaded",observeTheme,{once:true});
    window.addEventListener("pageshow",resumeTheme);
    // A cached page resumes observation on pageshow. A replaced webview does not.
    window.addEventListener("pagehide",event=>{
      observer?.disconnect();
      if(!event.persisted){
        window.removeEventListener("DOMContentLoaded",observeTheme);
        window.removeEventListener("pageshow",resumeTheme);
      }
    });
    window.devferryHostTransport={
      send(message){vscode.postMessage(message)},
      subscribe(listener){
        const handler=event=>{
          if(event.data?.type==="devferry.editorSelection")window.dispatchEvent(new Event("devferry:editor-selection"));
          else if(event.data?.type==="devferry.theme")window.dispatchEvent(new CustomEvent("devferry:theme",{detail:event.data.theme}));
          else listener(event.data);
        };
        window.addEventListener("message",handler);
        return()=>window.removeEventListener("message",handler);
      }
    };
  })();</script>`;
  const output=template.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i,`<meta http-equiv="Content-Security-Policy" content="${csp}">${bridge}`)
    .replace(/(src|href)="\.\/(assets\/[A-Za-z0-9_.-]+)"/g,(_match,attr,path)=>`${attr}="${uri(path)}"`);
  if(!output.includes(bridge)||/["']\.\/assets\//.test(output))throw Error("Invalid UI assets");
  return output;
}
