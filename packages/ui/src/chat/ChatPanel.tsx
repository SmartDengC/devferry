import { useEffect,useLayoutEffect,useReducer,useRef,useState,type FormEvent,type KeyboardEvent as ReactKeyboardEvent } from "react";
import { contextByteLength,MAX_CONTEXT_BYTES,MAX_CONTEXT_ITEMS,parseEnvelope,type ChatEvent,type ChatStatusResult,type ChatStartPayload,type ChatRegeneratePayload,type PublicProviderProfile,type SelectionContext,type SessionSummary } from "@assistant/protocol";
import { BridgeRequestError,newId,type UiBridge } from "../bridge/client";
import { publicProfiles,sessionList,sessionSnapshot } from "../bridge/publicViews";
import { chatReducer,emptyChat,type Turn } from "./state";
import { ProviderForm } from "../settings/ProviderForm";
import { MarkdownMessage } from "../components/MarkdownMessage";

const followDistancePx=8;
type Attempt={requestId:string;sessionId:string;userMessageId:string;regenerate:boolean;draft:string;autoTitle:boolean;selection?:SelectionContext;contexts?:SelectionContext[];accepted:boolean;terminal:boolean};
function rejectionNotice(error:unknown):string {
  switch(error instanceof Error?error.message:""){
    case "HISTORY_CONFLICT":return "会话已在其他窗口更改，请先复制草稿，再重新加载本地会话重试。";
    case "HISTORY_BUSY":return "本地会话正被其他窗口使用，请等待其结束后再试。";
    case "HISTORY_DAMAGED":return "本地历史有损坏，原始文件已保留。";
    case "SESSION_LIMIT":return "当前会话已达到大小限制，草稿已保留。请先复制草稿，再开启新会话继续。";
    case "CONTEXT_LIMIT":return "上下文已达到 8 项或 128 KiB 上限，请移除部分内容再试。";
    case "KEY_REQUIRES_HTTPS":return "配置了 API Key 的 HTTP 供应商需在设置中勾选「允许通过 HTTP 明文发送 API Key」，或改用 HTTPS。";
    default:return "Host 拒绝了此次请求，未发送；原有内容已保留。";
  }
}

function requestStart(bridge:UiBridge,current:Attempt,profileId:string,assistantMessageId:string|null){
  const {requestId,sessionId,userMessageId,regenerate,draft,selection,contexts}=current;
  if(regenerate){
    const payload:ChatRegeneratePayload={requestId,sessionId,profileId,userMessageId,assistantMessageId};
    return bridge.request("chat.regenerate",payload);
  }
  const payload:ChatStartPayload={requestId,sessionId,profileId,userMessageId,prompt:draft.trim(),...(selection?{selection}:{}),...(contexts?.length?{contexts}:{})};
  return bridge.request("chat.start",payload);
}

function turnStatus(turn:Turn|undefined,settling:boolean,loading:boolean){
  if(turn?.phase==="streaming"){
    let label="正在提交…";
    if(turn.acceptance==="unknown")label="发送状态未确认";
    else if(turn.acceptance==="accepted")label="正在生成";
    return <span className="running">{label}</span>;
  }
  if(settling)return <span>正在同步本地历史…</span>;
  if(turn?.phase==="done")return <span className="success-text">生成完成</span>;
  if(turn?.phase==="canceled")return <span>已停止</span>;
  if(turn?.phase==="error")return <span className="error-text">{turn.error}</span>;
  return <span>{loading?"加载中":"准备就绪"}</span>;
}

export function ChatPanel({bridge,mock=false}:{bridge:UiBridge;mock?:boolean}){
  const [state,dispatch]=useReducer(chatReducer,emptyChat);
  const [profiles,setProfiles]=useState<PublicProviderProfile[]>([]);
  const [sessions,setSessions]=useState<SessionSummary[]>([]);
  const [selectedId,setSelectedId]=useState("");
  const [settings,setSettings]=useState(false);
  const [historyOpen,setHistoryOpen]=useState(true);
  const [loading,setLoading]=useState(true);
  const [notice,setNotice]=useState("");
  const [prompt,setPrompt]=useState("");
  const [selection,setSelection]=useState<SelectionContext>();
  const [contexts,setContexts]=useState<SelectionContext[]>([]);
  const [contextPending,setContextPending]=useState(false);
  const contextLock=useRef(false);
  const ideaContext=typeof document!=="undefined"&&(document.documentElement.dataset.host==="vscode"||document.documentElement.dataset.host==="jetbrains");
  const [shortcutPending,setShortcutPending]=useState(false);
  const [deleteTargetId,setDeleteTargetId]=useState<string|null>(null);
  const [replyMenu,setReplyMenu]=useState<{x:number;y:number;text:string}|null>(null);
  const [renamingId,setRenamingId]=useState<string|null>(null);
  const [renameDraft,setRenameDraft]=useState("");
  const isIdeHost=typeof document!=="undefined"&&(document.documentElement.dataset.host==="vscode"||document.documentElement.dataset.host==="jetbrains");
  const [theme,setTheme]=useState<"light"|"dark">(()=>{
    if(typeof document!=="undefined"&&document.body){
      if(document.body.classList.contains("vscode-dark")||document.body.classList.contains("vscode-high-contrast"))return "dark";
      if(document.body.classList.contains("vscode-light")||document.body.classList.contains("vscode-high-contrast-light"))return "light";
    }
    return typeof window!=="undefined"&&window.matchMedia?.("(prefers-color-scheme: dark)")?.matches?"dark":"light";
  });
  const [stopping,setStopping]=useState(false);
  const messageLog=useRef<HTMLDivElement>(null);
  const replyActions=useRef<HTMLFieldSetElement>(null);
  const followLatest=useRef(true);
  const messageInput=useRef<HTMLTextAreaElement>(null);
  const renameInput=useRef<HTMLInputElement>(null);
  const renameCanceled=useRef(false);
  const startLock=useRef(false);
  const attempt=useRef<Attempt|undefined>(undefined);
  const checkingRef=useRef(false);
  const [checking,setChecking]=useState(false);
  const [settling,setSettling]=useState(false);
  const [requiresReload,setRequiresReload]=useState(false);
  const selected=profiles.find(p=>p.id===selectedId);
  const blocked=Boolean(selected?.hasKey&&/^http:/i.test(selected.baseUrl)&&!selected.allowInsecureHttpKey);
  const canSend=Boolean(selected&&!blocked);
  const active=state.turn?.phase==="streaming";
  const busy=active||settling||contextPending;
  const confirmed=state.turn?.acceptance==="accepted";
  const unknown=state.turn?.acceptance==="unknown";
  const requestUnfinished=()=>Boolean(attempt.current&&!attempt.current.terminal);

  function accept(current:Attempt){
    if(attempt.current!==current||current.accepted)return;
    current.accepted=true;
    dispatch({type:"accepted",requestId:current.requestId});
    if(!current.regenerate){
      setPrompt(old=>old===current.draft?"":old);
      setSelection(old=>old===current.selection?undefined:old);
      setContexts(old=>old===current.contexts?[]:old);
      if(current.autoTitle)setSessions(old=>old.map(session=>session.id===current.sessionId&&session.title===emptyChat.title?{...session,title:current.draft.trim().slice(0,40)}:session));
    }
    setNotice("");
  }
  function reject(current:Attempt,error:unknown){
    if(attempt.current!==current||current.accepted||current.terminal)return;
    attempt.current=undefined;startLock.current=false;
    dispatch({type:"rejected",requestId:current.requestId});
    setNotice(rejectionNotice(error));
  }
  function reportStartFailure(current:Attempt,error:unknown){
    if(attempt.current!==current||current.accepted||current.terminal)return;
    if(error instanceof BridgeRequestError&&error.kind==="rejected")reject(current,error);
    else dispatch({type:"unknown",requestId:current.requestId});
  }
  async function syncHistory(current:Attempt){
    try{
      const session=sessionSnapshot(await bridge.request("chat.load",{sessionId:current.sessionId}));
      if(attempt.current!==current)return;
      dispatch({type:"sync",session,requestId:current.requestId});
      setSessions(old=>old.map(s=>s.id===session.id?{id:session.id,title:session.title}:s));
    }catch{
      if(attempt.current===current){setRequiresReload(true);setNotice("无法读取最新本地历史，请重新加载会话核对结果。");}
    }finally{if(attempt.current===current)setSettling(false);}
  }
  function receive(event:ChatEvent){
    const current=attempt.current;
    if(!current||current.terminal||event.sessionId!==current.sessionId||event.requestId!==current.requestId)return;
    accept(current);
    dispatch({type:"event",event});
    if(event.type==="done"||event.type==="error"||event.type==="canceled"){
      current.terminal=true;startLock.current=false;setSettling(true);
      void syncHistory(current);
    }
  }

  useEffect(()=>{
    let alive=true;
    const detach=bridge.subscribe(receive);
    void (async()=>{
      try{
        const [profileResult,sessionResult]=await Promise.all([
          bridge.request("settings.list",{}),bridge.request("chat.list",{})
        ]);
        const initialProfiles=publicProfiles(profileResult),initialSessions=sessionList(sessionResult);
        if(!alive)return;
        setProfiles(initialProfiles);setSelectedId(initialProfiles[0]?.id??"");
        const session=sessionSnapshot(initialSessions.length
          ?await bridge.request("chat.load",{sessionId:initialSessions[0].id})
          :await bridge.request("chat.new",{}));
        if(!alive)return;
        setSessions(initialSessions.length?initialSessions:[{id:session.id,title:session.title}]);
        dispatch({type:"load",session});
      }catch{if(alive)setNotice("Host 连接失败，请重新打开界面。");}
      finally{if(alive)setLoading(false);}
    })();
    return()=>{alive=false;detach();};
  },[bridge]);

  useLayoutEffect(()=>{followLatest.current=true;},[state.sessionId]);
  useLayoutEffect(()=>{
    const log=messageLog.current;
    if(log&&followLatest.current)log.scrollTop=Math.max(0,log.scrollHeight-log.clientHeight);
  },[settings,state.sessionId,state.messages.length,state.turn?.text,state.turn?.phase]);
  useEffect(()=>{
    const onSelection=()=>setShortcutPending(true);
    window.addEventListener("devferry:editor-selection",onSelection);
    return()=>window.removeEventListener("devferry:editor-selection",onSelection);
  },[]);
  useEffect(()=>{
    if(!shortcutPending||loading||busy)return;
    setShortcutPending(false);
    if(ideaContext){void attachContext("shortcut");return;}
    void bridge.request<SelectionContext|null>("context.getSelection",{source:"shortcut"}).then(value=>{
      if(requestUnfinished()||!value?.text||typeof value.path!=="string")return;
      setSelection(value);setSettings(false);setNotice("");
    }).catch(()=>setNotice("获取选区失败。"));
  },[bridge,loading,shortcutPending,busy]);
  useEffect(()=>{
    document.documentElement.dataset.theme=theme;
  },[theme]);
  useEffect(()=>{
    const onTheme=(event:Event)=>{
      const next=(event as CustomEvent<string>).detail;
      if(next==="dark"||next==="light")setTheme(next);
    };
    window.addEventListener("devferry:theme",onTheme);
    return()=>window.removeEventListener("devferry:theme",onTheme);
  },[]);
  function selectedReplyText():string{
    const log=messageLog.current,sel=window.getSelection?.();
    if(!log||!sel||sel.isCollapsed||!sel.rangeCount)return "";
    const text=sel.toString().trim();
    if(!text)return "";
    const anchorEl=sel.anchorNode instanceof Element?sel.anchorNode:sel.anchorNode?.parentElement;
    const focusEl=sel.focusNode instanceof Element?sel.focusNode:sel.focusNode?.parentElement;
    if(!anchorEl||!focusEl||!log.contains(anchorEl)||!log.contains(focusEl))return "";
    if(!anchorEl.closest(".message-bubble")&&!focusEl.closest(".message-bubble"))return "";
    return text;
  }
  function quoteIntoPrompt(text:string){
    const trimmed=text.trim();
    if(!trimmed||requestUnfinished())return;
    const quoted=trimmed.split("\n").map(line=>`> ${line}`).join("\n");
    setPrompt(old=>old.trim()?`${old.trimEnd()}\n\n${quoted}\n\n`:`${quoted}\n\n`);
    setReplyMenu(null);
    window.getSelection?.()?.removeAllRanges();
    messageInput.current?.focus();
  }
  function openReplyActions(x:number,y:number){
    const text=selectedReplyText();
    if(!text)return false;
    setReplyMenu({x:Math.min(x,Math.max(8,window.innerWidth-196)),y:Math.min(y,Math.max(8,window.innerHeight-92)),text});
    return true;
  }
  function closeReplyActions(event:ReactKeyboardEvent<HTMLButtonElement>){
    if(event.key!=="Escape")return;
    event.preventDefault();
    messageLog.current?.focus({preventScroll:true});
    setReplyMenu(null);
  }
  useEffect(()=>{
    const onKeyDown=(e:KeyboardEvent)=>{
      const log=messageLog.current;
      if((e.key==="ContextMenu"||(e.shiftKey&&e.key==="F10"))&&log&&document.activeElement===log){
        const {left,top}=log.getBoundingClientRect();
        if(openReplyActions(left+8,top+8))e.preventDefault();
        return;
      }
      if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==="l"){
        const text=selectedReplyText();
        if(!text)return;
        e.preventDefault();
        quoteIntoPrompt(text);
      }
    };
    window.addEventListener("keydown",onKeyDown);
    return()=>window.removeEventListener("keydown",onKeyDown);
  },[]);
  useEffect(()=>{
    if(!replyMenu)return;
    replyActions.current?.querySelector("button")?.focus({preventScroll:true});
    const close=()=>setReplyMenu(null);
    const outside=(e:PointerEvent)=>{
      if(e.target instanceof Node&&!replyActions.current?.contains(e.target))close();
    };
    window.addEventListener("pointerdown",outside);
    window.addEventListener("blur",close);
    return()=>{window.removeEventListener("pointerdown",outside);window.removeEventListener("blur",close);};
  },[replyMenu]);
  useEffect(()=>{
    if(renamingId){
      renameCanceled.current=false;
      renameInput.current?.focus();
      renameInput.current?.select();
    }
  },[renamingId]);
  useEffect(()=>{
    if((selection||contexts.length)&&!settings&&!loading&&!active)messageInput.current?.focus();
  },[selection,contexts,settings,loading,active]);
  const copy=(value:string)=>bridge.request("clipboard.copy",{text:value});

  async function loadSession(id?:string){
    if(busy||loading)return;
    attempt.current=undefined;
    setLoading(true);setNotice("");setDeleteTargetId(null);
    try{
      const session=sessionSnapshot(id?await bridge.request("chat.load",{sessionId:id}):await bridge.request("chat.new",{}));
      if(ideaContext)await bridge.request("context.clear",{});
      dispatch({type:"load",session});setPrompt("");setSelection(undefined);setContexts([]);setRequiresReload(false);
      setSessions(sessionList(await bridge.request("chat.list",{})));
    }catch{setNotice("会话加载失败。");}finally{setLoading(false);}
  }

  async function deleteSession(targetId=deleteTargetId??state.sessionId){
    if(busy||loading||!targetId)return;
    attempt.current=undefined;
    setLoading(true);setDeleteTargetId(null);
    try{
      await bridge.request("chat.delete",{sessionId:targetId});
      let list=sessionList(await bridge.request("chat.list",{}));
      if(targetId===state.sessionId){
        const next=sessionSnapshot(list.length?await bridge.request("chat.load",{sessionId:list[0].id}):await bridge.request("chat.new",{}));
        if(!list.length)list=[{id:next.id,title:next.title}];
        if(ideaContext)await bridge.request("context.clear",{});
        dispatch({type:"load",session:next});setPrompt("");setSelection(undefined);setContexts([]);setRequiresReload(false);
      }
      setSessions(list);setNotice("");
    }catch{setNotice("删除会话失败。");}finally{setLoading(false);}
  }

  async function send(regenerate=false){
    if(contextLock.current||startLock.current||requestUnfinished()||busy||loading||requiresReload||!state.sessionId||!selected||!canSend||(!regenerate&&!prompt.trim()))return;
    const last=state.messages.at(-1),lastUser=last?.role==="assistant"?state.messages.at(-2):last;
    if(regenerate&&(lastUser?.role!=="user"||prompt.trim()||selection||contexts.length))return;
    followLatest.current=true;
    startLock.current=true;setStopping(false);setNotice("");
    const requestId=newId(),sessionId=state.sessionId,userMessageId=regenerate?lastUser!.id:newId();
    const current:Attempt={requestId,sessionId,userMessageId,regenerate,draft:prompt,autoTitle:!state.messages.length&&state.title===emptyChat.title,selection,contexts,accepted:false,terminal:false};
    attempt.current=current;
    dispatch({type:"start",requestId,...(regenerate?{regenerate:true}:{prompt:prompt.trim(),userId:userMessageId})});
    try{
      const result=await requestStart(bridge,current,selected.id,last?.role==="assistant"?last.id:null);
      if(!result||typeof result!=="object"||!("accepted" in result)||result.accepted!==true)throw new BridgeRequestError("unknown","Invalid acceptance");
      accept(current);
    }catch(error){
      reportStartFailure(current,error);
    }
  }

  async function reportUnconfirmedStatus(current:Attempt){
    // A durable message confirms the start, but generation can still be in progress.
    let found=false;
    if(!current.regenerate){
      const session=sessionSnapshot(await bridge.request("chat.load",{sessionId:current.sessionId}));
      found=session.messages.some(m=>m.role==="user"&&m.id===current.userMessageId);
    }
    if(attempt.current===current&&!current.terminal)setNotice(found
      ?"本地历史已有此次消息，但生成状态尚无法核实。请勿重发；确认没有正在生成的请求后，重新打开会话查看历史。"
      :"尚无法确认此次请求是否送达，不会自动重发。请稍后再检查；可复制草稿并在重新打开会话后核对本地历史。");
  }

  function receiveTerminal(terminal:unknown){
    if(!terminal)return;
    const envelope=parseEnvelope({version:1,id:"status",method:"chat.event",payload:terminal});
    if("method" in envelope&&envelope.method==="chat.event"&&["done","error","canceled"].includes(envelope.payload.type))receive(envelope.payload);
  }

  async function checkStatus(){
    const current=attempt.current;
    if(!current||current.terminal||checkingRef.current)return;
    checkingRef.current=true;setChecking(true);
    try{
      const status=await bridge.request<ChatStatusResult>("chat.status",{requestId:current.requestId,sessionId:current.sessionId});
      if(attempt.current!==current||current.terminal)return;
      if(status?.status==="accepted"){
        accept(current);
        receiveTerminal(status.terminal);
      }else if(status?.status==="rejected"&&!current.accepted)reject(current,new Error("Host request failed"));
      else await reportUnconfirmedStatus(current);
    }catch{
      if(attempt.current===current&&!current.terminal)setNotice("无法确认发送状态，草稿不会自动重发。请稍后再检查或重新打开会话核对历史。");
    }finally{checkingRef.current=false;setChecking(false);}
  }

  async function stop(){
    if(!active||!confirmed||!state.turn||stopping)return;
    const requestId=state.turn.requestId,sessionId=state.sessionId;
    setStopping(true);
    try{
      await bridge.request("chat.cancel",{requestId,sessionId});
      // Only the host's correlated terminal event (or status) decides whether
      // cancellation won the race against normal completion.
    }catch{
      setNotice("停止请求失败，请检查生成状态后重试。");
    }finally{setStopping(false);}
  }

  async function attachContext(source:"selection"|"file"|"shortcut"){
    if(contextLock.current||busy||loading||!state.sessionId)return;
    contextLock.current=true;setContextPending(true);
    try{
      const value=await bridge.request<{contexts:SelectionContext[];added:boolean}>("context.attach",{sessionId:state.sessionId,source});
      if(!Array.isArray(value.contexts))throw new Error("Invalid contexts");
      setContexts(value.contexts);setSettings(false);
      setNotice(value.added?"":source==="file"?"当前没有可添加的项目文本文件。":"当前没有选中的代码。");
    }catch(error){setNotice(error instanceof Error&&error.message==="CONTEXT_LIMIT"?rejectionNotice(error):"获取上下文失败。");}
    finally{contextLock.current=false;setContextPending(false);}
  }
  async function detachContext(context:SelectionContext){
    if(contextLock.current||busy||loading)return;
    contextLock.current=true;setContextPending(true);
    try{setContexts(await bridge.request<SelectionContext[]>("context.detach",{sessionId:state.sessionId,context}));setNotice("");}
    catch{setNotice("移除失败，请重试。");}
    finally{contextLock.current=false;setContextPending(false);}
  }
  async function clearContexts(){
    if(contextLock.current||busy||loading)return;
    contextLock.current=true;setContextPending(true);
    try{await bridge.request("context.clear",{});setContexts([]);setNotice("");}
    catch{setNotice("清空失败，请重试。");}
    finally{contextLock.current=false;setContextPending(false);}
  }
  async function addSelection(){
    if(ideaContext){await attachContext("selection");return;}
    if(busy||loading)return;
    try{
      const value=await bridge.request<SelectionContext|null>("context.getSelection",{});
      if(requestUnfinished())return;
      if(value?.text&&typeof value.path==="string")setSelection(value);else setNotice("当前没有选中的代码。");
    }catch{setNotice("获取选区失败。");}
  }
  function beginRename(session:SessionSummary){
    if(busy||loading)return;
    renameCanceled.current=false;
    setRenamingId(session.id);
    setRenameDraft(session.title);
    setNotice("");
  }
  function cancelRename(){
    renameCanceled.current=true;
    setRenamingId(null);
    setRenameDraft("");
  }
  async function commitRename(session:SessionSummary){
    if(renameCanceled.current)return;
    renameCanceled.current=true;
    const next=renameDraft.trim();
    setRenamingId(null);
    setRenameDraft("");
    if(!next||next===session.title)return;
    try{
      await bridge.request("chat.rename",{sessionId:session.id,title:next});
      setSessions(old=>old.map(s=>s.id===session.id?{...s,title:next}:s));
      dispatch({type:"rename",sessionId:session.id,title:next});
    }catch{
      setNotice("重命名会话失败。");
    }
  }
  function onSaved(profile:PublicProviderProfile){
    setProfiles(old=>old.some(p=>p.id===profile.id)?old.map(p=>p.id===profile.id?profile:p):[...old,profile]);setSelectedId(profile.id);
  }
  function onDeleted(id:string){
    const remaining=profiles.filter(p=>p.id!==id);setProfiles(remaining);
    if(selectedId===id)setSelectedId(remaining[0]?.id??"");
  }

  const turn=state.turn;
  const showHistory=historyOpen&&!settings;
  return <div className="app-shell">
    <header className="app-header">
      <div className="brand"><div className="brand-mark" aria-hidden="true"><span>DF</span></div><strong>DevFerry</strong></div>
      <div className="header-actions">
        {mock&&<span className="badge mock">MOCK · 未调用模型</span>}
        {!isIdeHost&&<button className="quiet icon-btn" type="button" onClick={()=>setTheme(t=>t==="dark"?"light":"dark")} aria-label={theme==="dark"?"切换亮色主题":"切换暗色主题"} title={theme==="dark"?"切换亮色主题":"切换暗色主题"}>{theme==="dark"?"☀ 浅色":"☾ 深色"}</button>}
        {!settings&&<button className="quiet" type="button" onClick={()=>setHistoryOpen(v=>!v)} aria-expanded={historyOpen}>会话列表</button>}
        <button type="button" disabled={busy||loading} onClick={()=>setSettings(v=>!v)}>供应商设置</button>
      </div>
    </header>
    <div className={"workspace"+(!showHistory?" history-hidden":"")}>
      {showHistory&&<aside className="history" aria-label="历史会话">
        <div className="side-heading"><span className="eyebrow">SESSIONS</span><button className="primary compact" disabled={busy||loading} onClick={()=>void loadSession()} aria-label="新建会话">＋ 新建会话</button></div>
        <nav className="session-list">{sessions.map(s=>{
          const current=s.id===state.sessionId;
          const editing=renamingId===s.id;
          return <div key={s.id} className={"session-entry"+(current?" selected":"")+(editing?" editing":"")}>
            {editing?
              <input ref={renameInput} className="session-rename-input" type="text" maxLength={100} value={renameDraft}
                aria-label="编辑会话名称"
                onChange={e=>setRenameDraft(e.target.value)}
                onBlur={()=>void commitRename(s)}
                onKeyDown={e=>{
                  if(e.key==="Escape"){e.preventDefault();cancelRename();return;}
                  if(e.key==="Enter"&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){e.preventDefault();void commitRename(s);}
                }}/>:
              <>
                <button className={"session-item"+(current?" selected":"")} aria-current={current?"true":undefined} disabled={busy||loading}
                  onClick={()=>void loadSession(s.id)} onDoubleClick={()=>beginRename(s)} title="双击重命名">
                  <span className="session-dot" aria-hidden="true"></span><span>{s.title}</span>
                </button>
                <button className="session-action session-rename" type="button" disabled={busy||loading} aria-label={`重命名会话 ${s.title}`} title="重命名会话" onClick={()=>beginRename(s)}>✎</button>
                <button className="session-action session-delete" type="button" disabled={busy||loading} aria-label={current?"删除当前会话":`删除会话 ${s.title}`} title="删除会话" onClick={()=>setDeleteTargetId(s.id)}>×</button>
              </>}
          </div>;
        })}</nav>
      </aside>}
      <main className="main-panel">
        {settings?<ProviderForm profiles={profiles} selectedId={selectedId} bridge={bridge} onSaved={onSaved} onDeleted={onDeleted} onBack={()=>setSettings(false)}/>:
        <>
          <section className="chat-top"><div className="chat-title"><h1>{state.title}</h1></div>
            <label className="model-select"><span>模型</span><select aria-label="模型" value={selectedId} disabled={busy||loading} onChange={e=>setSelectedId(e.target.value)}>{profiles.length?profiles.map(p=><option key={p.id} value={p.id}>{p.name} · {p.modelId}</option>):<option value="">尚未配置供应商</option>}</select></label>
            <button className="quiet compact" type="button" aria-controls="chat-message-log" onClick={()=>messageLog.current?.focus({preventScroll:true})}>浏览对话</button>
          </section>
          <div id="chat-message-log" ref={messageLog} className="message-log" role="log" aria-label="对话消息" aria-live="polite" tabIndex={-1}
            onContextMenu={e=>{
              if(openReplyActions(e.clientX,e.clientY))e.preventDefault();
            }}
            onScroll={e=>{
            if(replyMenu)setReplyMenu(null);
            const {scrollHeight,scrollTop,clientHeight}=e.currentTarget;
            followLatest.current=scrollHeight-scrollTop-clientHeight<=followDistancePx;
          }}>
            {!state.messages.length&&!turn&&<div className="empty"><div className="empty-icon" aria-hidden="true">✳</div><h2>从你的模型开始对话</h2><p>{mock?"这里是 Mock 演示环境，无真实请求。":"选择一个供应商，然后输入问题。"}</p><div className="tip">可手动添加编辑器选中的代码，发送前可以预览和移除。</div></div>}
            {state.messages.map(message=><article key={message.id} className={"message "+message.role}><div className="message-label">{message.role==="user"?"YOU":"DEVFERRY"}</div><div className="message-bubble">{message.role==="assistant"?<MarkdownMessage text={message.content} onCopy={copy}/>:<div className="user-text">{message.content}</div>}</div></article>)}
            {turn&&turn.phase!=="done"&&(turn.text||(turn.phase==="streaming"&&confirmed))&&<article className="message assistant"><div className="message-label">DEVFERRY <span className="stream-dot" aria-hidden="true"></span></div><div className="message-bubble">{turn.text?<MarkdownMessage text={turn.text} onCopy={copy}/>:<span className="muted-text">正在等待模型响应…</span>}</div></article>}
          </div>
          <div className="composer-area">
            <output className="turn-status">{turnStatus(turn,settling,loading)}
              {turn?.reason==="length"&&<span className="badge">输出已截断</span>}
              {(turn?.inputTokens!==undefined||turn?.outputTokens!==undefined)&&<span className="muted-text">输入 {turn.inputTokens??"—"} · 输出 {turn.outputTokens??"—"} token</span>}
            </output>
            {ideaContext&&contexts.length>0&&<section aria-label="聊天上下文" className="context-list">
              <div className="context-summary"><span>已附加 {contexts.length}/{MAX_CONTEXT_ITEMS} 项 · {Math.ceil(contextByteLength(contexts)/1024)} / {MAX_CONTEXT_BYTES/1024} KiB</span><button type="button" disabled={busy||loading} onClick={()=>void clearContexts()}>清空上下文</button></div>
              {contexts.map((item,index)=><div className="selection-card" key={index}><div><strong title={item.path}>{item.path}</strong><button type="button" className="quiet" disabled={busy||loading} onClick={()=>void detachContext(item)} aria-label={`移除 ${item.path}`}>移除</button></div><pre>{item.text}</pre></div>)}
              <p className="muted-text">仅发送预览的快照；已发送内容会随本会话历史继续发送。</p>
            </section>}
            {selection&&<div className="selection-card"><div><strong title={selection.path}>{selection.path}</strong><button type="button" className="quiet" disabled={busy} onClick={()=>setSelection(undefined)} aria-label="移除选中代码">移除选中代码</button></div><pre>{selection.text}</pre></div>}
            <form className="composer" onSubmit={(e:FormEvent)=>{e.preventDefault();void send();}}>
              <label className="sr-only" htmlFor="message-input">消息</label>
              <textarea ref={messageInput} id="message-input" rows={3} value={prompt} disabled={loading||settling||(active&&confirmed)} readOnly={active&&!confirmed} onChange={e=>setPrompt(e.target.value)} placeholder="输入你的问题…" onKeyDown={e=>{
                if(e.key!=="Enter"||e.shiftKey||e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return;
                e.preventDefault();
                if(!e.repeat)void send();
              }}/>
              <div className="composer-toolbar"><button type="button" disabled={busy||loading} onClick={()=>void addSelection()}>添加选中代码</button>{ideaContext&&<button type="button" disabled={busy||loading} onClick={()=>void attachContext("file")}>添加当前文件</button>}
                <div className="compose-right">{!active&&state.messages.length>0&&<button type="button" disabled={busy||loading||requiresReload||!canSend||Boolean(prompt.trim())||Boolean(selection)||contexts.length>0} title={blocked?"当前 HTTP 供应商已配置密钥，请在「供应商设置」中勾选允许明文发送或改用 HTTPS":undefined} onClick={()=>void send(true)}>重新生成</button>}
                  {active?<>{(confirmed||unknown)&&<button type="button" disabled={checking} onClick={()=>void checkStatus()}>检查发送状态</button>}{confirmed&&<button className="stop" type="button" disabled={stopping} onClick={()=>void stop()}>停止生成</button>}</>:<button className="primary" type="submit" disabled={!prompt.trim()||busy||loading||requiresReload||!canSend} title={blocked?"当前 HTTP 供应商已配置密钥，请在「供应商设置」中勾选允许明文发送或改用 HTTPS":undefined}>发送</button>}
                </div>
              </div>
            </form>
            {unknown&&<div className="notice">请求可能已送出。请检查发送状态，避免重复发送；草稿可复制。</div>}
            {!selected&&!loading&&<div className="notice">请先配置供应商。</div>}
            {notice&&<div className="notice" role="alert">{notice}</div>}
            {mock&&<div className="composer-footnote">Mock 模式：输入仅存内存，密钥不持久化、不发送到网络。</div>}
          </div>
        </>}
      </main>
    </div>
    {replyMenu&&<fieldset ref={replyActions} className="context-menu" style={{left:replyMenu.x,top:replyMenu.y}}
      onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setReplyMenu(null);}}>
      <legend className="sr-only">选中内容操作</legend>
      <button type="button" className="context-menu-item" onClick={()=>quoteIntoPrompt(replyMenu.text)} onKeyDown={closeReplyActions}><span>引用到提问</span><span className="shortcut-hint">{navigator.platform.includes("Mac")?"⌘L":"Ctrl+L"}</span></button>
      <button type="button" className="context-menu-item" onKeyDown={closeReplyActions} onClick={()=>{
        void copy(replyMenu.text).catch(()=>setNotice("复制失败。"));
        messageLog.current?.focus({preventScroll:true});setReplyMenu(null);
      }}>复制</button>
    </fieldset>}
    {deleteTargetId&&<div className="modal-backdrop"><section role="alertdialog" aria-label="确认删除会话" className="modal"><h2>{deleteTargetId===state.sessionId?"删除当前会话？":"删除该会话？"}</h2><p>将移除本地会话中的全部消息。</p><div><button type="button" onClick={()=>setDeleteTargetId(null)}>取消</button><button className="danger" type="button" onClick={()=>void deleteSession(deleteTargetId)}>确认删除</button></div></section></div>}
  </div>;
}
