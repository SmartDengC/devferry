import { useEffect,useReducer,useRef,useState,type FormEvent } from "react";
import type { ChatStartPayload,ChatRegeneratePayload,PublicProviderProfile,SelectionContext,SessionSummary } from "@assistant/protocol";
import { newId,type UiBridge } from "../bridge/client";
import { publicProfiles,sessionList,sessionSnapshot } from "../bridge/publicViews";
import { chatReducer,emptyChat } from "./state";
import { ProviderForm } from "../settings/ProviderForm";
import { MarkdownMessage } from "../components/MarkdownMessage";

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
  const [confirmDelete,setConfirmDelete]=useState(false);
  const [stopping,setStopping]=useState(false);
  const end=useRef<HTMLDivElement>(null);
  const startLock=useRef(false);
  const selected=profiles.find(p=>p.id===selectedId);
  const active=state.turn?.phase==="streaming";

  useEffect(()=>{
    let alive=true;
    const detach=bridge.subscribe(event=>dispatch({type:"event",event}));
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

  useEffect(()=>{end.current?.scrollIntoView?.({block:"end"});},[state.messages.length,state.turn?.text,state.turn?.phase]);
  const copy=(value:string)=>bridge.request("clipboard.copy",{text:value});

  async function loadSession(id?:string){
    if(active||loading)return;
    setLoading(true);setNotice("");setConfirmDelete(false);
    try{
      const session=sessionSnapshot(id?await bridge.request("chat.load",{sessionId:id}):await bridge.request("chat.new",{}));
      dispatch({type:"load",session});setPrompt("");setSelection(undefined);
      setSessions(sessionList(await bridge.request("chat.list",{})));
    }catch{setNotice("会话加载失败。");}finally{setLoading(false);}
  }

  async function deleteSession(){
    if(active||loading||!state.sessionId)return;
    setLoading(true);setConfirmDelete(false);
    try{
      await bridge.request("chat.delete",{sessionId:state.sessionId});
      let list=sessionList(await bridge.request("chat.list",{}));
      const next=sessionSnapshot(list.length?await bridge.request("chat.load",{sessionId:list[0].id}):await bridge.request("chat.new",{}));
      if(!list.length)list=[{id:next.id,title:next.title}];
      setSessions(list);dispatch({type:"load",session:next});setPrompt("");setSelection(undefined);setNotice("");
    }catch{setNotice("删除会话失败。");}finally{setLoading(false);}
  }

  async function send(regenerate=false){
    if(startLock.current||active||loading||!state.sessionId||!selected?.hasKey||(!regenerate&&!prompt.trim()))return;
    if(regenerate&&!state.messages.length)return;
    startLock.current=true;setStopping(false);setNotice("");
    const requestId=newId(),sessionId=state.sessionId;
    try{
      if(regenerate){
        dispatch({type:"start",requestId,regenerate:true});
        const payload:ChatRegeneratePayload={requestId,sessionId,profileId:selected.id};
        await bridge.request("chat.regenerate",payload);
      }else{
        const userMessageId=newId(),question=prompt.trim(),context=selection;
        const payload:ChatStartPayload={requestId,sessionId,profileId:selected.id,userMessageId,prompt:question,...(context?{selection:context}:{})};
        dispatch({type:"start",requestId,prompt:question,userId:userMessageId});
        if(!state.messages.length)setSessions(old=>old.map(s=>s.id===sessionId?{...s,title:question.slice(0,40)}:s));
        setPrompt("");setSelection(undefined);
        await bridge.request("chat.start",payload);
      }
    }catch{
      dispatch({type:"event",event:{type:"error",requestId,sessionId,category:"runtime",message:"Host failed",retryable:false}});
    }finally{startLock.current=false;}
  }

  async function stop(){
    if(!active||!state.turn||stopping)return;
    const requestId=state.turn.requestId,sessionId=state.sessionId;
    setStopping(true);
    try{
      await bridge.request("chat.cancel",{requestId,sessionId});
      // Mark canceled on acknowledged stop even if a host terminal event arrives slightly later.
      dispatch({type:"event",event:{type:"canceled",requestId,sessionId}});
    }catch{
      setNotice("停止请求失败，请重试。");
    }finally{setStopping(false);}
  }

  async function addSelection(){
    if(active||loading)return;
    try{
      const value=await bridge.request<SelectionContext|null>("context.getSelection",{});
      if(value?.text&&typeof value.path==="string")setSelection(value);else setNotice("当前没有选中的代码。");
    }catch{setNotice("获取选区失败。");}
  }
  function onSaved(profile:PublicProviderProfile){
    setProfiles(old=>old.some(p=>p.id===profile.id)?old.map(p=>p.id===profile.id?profile:p):[...old,profile]);setSelectedId(profile.id);
  }
  function onDeleted(id:string){
    const remaining=profiles.filter(p=>p.id!==id);setProfiles(remaining);
    if(selectedId===id)setSelectedId(remaining[0]?.id??"");
  }

  const turn=state.turn;
  return <div className="app-shell">
    <header className="app-header">
      <div className="brand"><div className="brand-mark" aria-hidden="true"><span>DF</span></div><div><strong>DevFerry</strong><div className="brand-subtitle">Your IDE. Your models.</div></div></div>
      <div className="header-actions">
        {mock&&<span className="badge mock">MOCK · 未调用模型</span>}
        <button className="quiet" type="button" onClick={()=>setHistoryOpen(v=>!v)} aria-expanded={historyOpen}>会话列表</button>
        <button type="button" disabled={active||loading} onClick={()=>setSettings(v=>!v)}>供应商设置</button>
      </div>
    </header>
    <div className={"workspace"+(!historyOpen?" history-hidden":"")}>
      {historyOpen&&<aside className="history" aria-label="历史会话">
        <div className="side-heading"><span className="eyebrow">SESSIONS</span><button className="primary compact" disabled={active||loading} onClick={()=>void loadSession()} aria-label="新建会话">＋ 新建会话</button></div>
        <nav className="session-list">{sessions.map(s=><button key={s.id} className={"session-item"+(s.id===state.sessionId?" selected":"")} aria-current={s.id===state.sessionId?"true":undefined} disabled={active||loading} onClick={()=>void loadSession(s.id)}><span className="session-dot" aria-hidden="true"></span><span>{s.title}</span></button>)}</nav>
        <div className="history-footer"><button className="quiet danger" type="button" disabled={!state.sessionId||active||loading} onClick={()=>setConfirmDelete(true)}>删除当前会话</button></div>
      </aside>}
      <main className="main-panel">
        {settings?<ProviderForm profiles={profiles} selectedId={selectedId} bridge={bridge} onSaved={onSaved} onDeleted={onDeleted} onBack={()=>setSettings(false)}/>:
        <>
          <section className="chat-top"><div className="chat-title"><div className="eyebrow">CHAT / V0.1</div><h1>{state.title}</h1></div><label className="model-select"><span>模型</span><select aria-label="模型" value={selectedId} disabled={active||loading} onChange={e=>setSelectedId(e.target.value)}>{profiles.length?profiles.map(p=><option key={p.id} value={p.id}>{p.name} · {p.modelId}</option>):<option value="">尚未配置供应商</option>}</select></label></section>
          <div className="message-log" role="log" aria-label="对话消息" aria-live="polite">
            {!state.messages.length&&!turn&&<div className="empty"><div className="empty-icon" aria-hidden="true">✳</div><h2>从你的模型开始对话</h2><p>{mock?"这里是 Mock 演示环境，无真实请求。":"选择一个供应商，然后输入问题。"}</p><div className="tip">可手动添加编辑器选中的代码，发送前可以预览和移除。</div></div>}
            {state.messages.map(message=><article key={message.id} className={"message "+message.role}><div className="message-label">{message.role==="user"?"YOU":"DEVFERRY"}</div><div className="message-bubble">{message.role==="assistant"?<MarkdownMessage text={message.content} onCopy={copy}/>:<div className="user-text">{message.content}</div>}</div></article>)}
            {turn&&turn.phase!=="done"&&(turn.text||turn.phase==="streaming")&&<article className="message assistant"><div className="message-label">DEVFERRY <span className="stream-dot" aria-hidden="true"></span></div><div className="message-bubble">{turn.text?<MarkdownMessage text={turn.text} onCopy={copy}/>:<span className="muted-text">正在等待模型响应…</span>}</div></article>}
            <div ref={end}/>
          </div>
          <div className="composer-area">
            <div className="turn-status" role="status">{active?<span className="running">正在生成</span>:turn?.phase==="done"?<span className="success-text">生成完成</span>:turn?.phase==="canceled"?<span>已停止</span>:turn?.phase==="error"?<span className="error-text">{turn.error}</span>:loading?<span>加载中</span>:<span>准备就绪</span>}
              {turn?.reason==="length"&&<span className="badge">输出已截断</span>}
              {(turn?.inputTokens!==undefined||turn?.outputTokens!==undefined)&&<span className="muted-text">输入 {turn.inputTokens??"—"} · 输出 {turn.outputTokens??"—"} token</span>}
            </div>
            {selection&&<div className="selection-card"><div><strong>{selection.path}</strong><button type="button" className="quiet" onClick={()=>setSelection(undefined)} aria-label="移除选中代码">移除选中代码</button></div><pre>{selection.text}</pre></div>}
            <form className="composer" onSubmit={(e:FormEvent)=>{e.preventDefault();void send();}}>
              <label className="sr-only" htmlFor="message-input">消息</label>
              <textarea id="message-input" rows={3} value={prompt} disabled={active||loading} onChange={e=>setPrompt(e.target.value)} placeholder="输入你的问题…"/>
              <div className="composer-toolbar"><button type="button" disabled={active||loading} onClick={()=>void addSelection()}>添加选中代码</button>
                <div className="compose-right">{!active&&state.messages.length>0&&<button type="button" disabled={loading||!selected?.hasKey} onClick={()=>void send(true)}>重新生成</button>}
                  {active?<button className="stop" type="button" disabled={stopping} onClick={()=>void stop()}>停止生成</button>:<button className="primary" type="submit" disabled={!prompt.trim()||loading||!selected?.hasKey}>发送</button>}
                </div>
              </div>
            </form>
            {!selected?.hasKey&&!loading&&<div className="notice">请先配置供应商密钥。</div>}
            {notice&&<div className="notice" role="alert">{notice}</div>}
            <div className="composer-footnote">{mock?"Mock 模式：输入仅存内存，密钥不持久化、不发送到网络。":"仅发送你确认的消息与选区。"}</div>
          </div>
        </>}
      </main>
    </div>
    {confirmDelete&&<div className="modal-backdrop"><section role="alertdialog" aria-label="确认删除会话" className="modal"><h2>删除当前会话？</h2><p>将移除本地会话中的全部消息。</p><div><button type="button" onClick={()=>setConfirmDelete(false)}>取消</button><button className="danger" type="button" onClick={()=>void deleteSession()}>确认删除</button></div></section></div>}
  </div>;
}
