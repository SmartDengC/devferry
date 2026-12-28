import { useState,type FormEvent } from "react";
import type { ProviderProfile,PublicProviderProfile } from "@assistant/protocol";
import { newId,type UiBridge } from "../bridge/client";
import { publicProfile } from "../bridge/publicViews";

const fresh=():ProviderProfile=>({id:newId(),name:"",protocol:"openai-chat",baseUrl:"",modelId:"",maxOutputTokens:4096,timeoutMs:60000,proxyMode:"direct"});
function plain(p:PublicProviderProfile):ProviderProfile {
  const {hasKey,...profile}=p;return profile;
}
export function ProviderForm({profiles,selectedId,bridge,onSaved,onDeleted,onBack}:{
  profiles:PublicProviderProfile[];selectedId:string;bridge:UiBridge;
  onSaved:(profile:PublicProviderProfile)=>void;onDeleted:(id:string)=>void;onBack:()=>void;
}) {
  const initial=profiles.find(p=>p.id===selectedId);
  const [profile,setProfile]=useState<ProviderProfile>(()=>initial?plain(initial):fresh());
  const [hasKey,setHasKey]=useState(Boolean(initial?.hasKey));
  const [key,setKey]=useState("");
  const [pending,setPending]=useState(false);
  const [notice,setNotice]=useState("");
  const [confirmDelete,setConfirmDelete]=useState(false);
  const update=<K extends keyof ProviderProfile>(field:K,value:ProviderProfile[K])=>setProfile(old=>({...old,[field]:value}));
  const choose=(p?:PublicProviderProfile)=>{setProfile(p?plain(p):fresh());setHasKey(Boolean(p?.hasKey));setKey("");setNotice("");setConfirmDelete(false);};
  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending)return;
    const apiKey=key;setKey("");setPending(true);setNotice("");
    try {
      const saved=publicProfile(await bridge.request("settings.save",{profile,...(apiKey?{apiKey}:{})}));
      choose(saved);onSaved(saved);setNotice("供应商已保存");
    }catch{setNotice("保存失败，请检查供应商配置。");}finally{setPending(false);}
  }
  const existing=profiles.some(x=>x.id===profile.id);
  return <section className="settings-panel" aria-label="供应商配置">
    <header className="section-header"><div><div className="eyebrow">PROVIDERS</div><h2>供应商设置</h2><p>自定义协议、网关和模型。</p></div><button type="button" onClick={()=>{setKey("");onBack();}} disabled={pending}>返回聊天</button></header>
    <div className="provider-tabs">{profiles.map(p=><button type="button" key={p.id} className={p.id===profile.id?"selected":""} disabled={pending} onClick={()=>choose(p)}>{p.name}</button>)}<button type="button" disabled={pending} onClick={()=>choose()} aria-label="新增供应商">＋ 新增供应商</button></div>
    <form onSubmit={save} className="provider-form">
      <label>供应商名称<input required value={profile.name} onChange={e=>update("name",e.target.value)} disabled={pending}/></label>
      <label>协议<select value={profile.protocol} onChange={e=>update("protocol",e.target.value as ProviderProfile["protocol"])} disabled={pending}><option value="openai-chat">OpenAI Chat Completions</option><option value="anthropic-messages">Anthropic Messages</option></select></label>
      <label>Base URL<input type="url" required placeholder="https://gateway.example/v1" value={profile.baseUrl} onChange={e=>update("baseUrl",e.target.value)} disabled={pending}/></label>
      <label>Model ID<input required placeholder="model-name" value={profile.modelId} onChange={e=>update("modelId",e.target.value)} disabled={pending}/></label>
      <label>API Key<input type="password" autoComplete="off" placeholder={hasKey?"留空以保留已配置密钥":"输入密钥"} value={key} onChange={e=>setKey(e.target.value)} disabled={pending}/></label>
      <span className={hasKey?"badge success":"badge muted"}>{hasKey?"密钥已配置":"密钥未配置"}</span>
      <div className="settings-grid"><label>最大输出 Token<input required type="number" min="1" max="1000000" value={profile.maxOutputTokens} onChange={e=>update("maxOutputTokens",Number(e.target.value))}/></label>
      <label>超时（毫秒）<input required type="number" min="1" max="3600000" value={profile.timeoutMs} onChange={e=>update("timeoutMs",Number(e.target.value))}/></label></div>
      <label>代理模式<select value={profile.proxyMode} onChange={e=>setProfile(old=>{const {proxyUrl,...rest}=old;return e.target.value==="explicit"?{...rest,proxyMode:"explicit",proxyUrl:proxyUrl??""}:{...rest,proxyMode:"direct"};})}><option value="direct">直连</option><option value="explicit">显式 HTTP 代理</option></select></label>
      {profile.proxyMode==="explicit"&&<label>HTTP 代理 URL<input type="url" required placeholder="http://127.0.0.1:7890" value={profile.proxyUrl??""} onChange={e=>update("proxyUrl",e.target.value)}/></label>}
      <div className="settings-actions">
        <button className="primary" type="submit" disabled={pending}>保存供应商</button>
        <button type="button" disabled={pending||!existing||!hasKey} onClick={async()=>{
          setPending(true);setNotice("");try{const result=await bridge.request<{message:string}>("settings.test",{id:profile.id});
            setNotice(result.message==="Mock 连接测试通过（未调用模型）"?result.message:"连接测试通过。");
          }catch{setNotice("连接测试失败。")}finally{setPending(false);}
        }}>测试连接</button>
        {existing&&!confirmDelete&&<button className="danger" type="button" disabled={pending} onClick={()=>setConfirmDelete(true)}>删除供应商</button>}
        {existing&&confirmDelete&&<button className="danger" type="button" disabled={pending} onClick={async()=>{
          setPending(true);setNotice("");try{await bridge.request("settings.delete",{id:profile.id});onDeleted(profile.id);choose();setNotice("供应商已删除");}
          catch{setNotice("删除失败。");}finally{setPending(false);}
        }}>确认删除供应商</button>}
        {confirmDelete&&<button type="button" disabled={pending} onClick={()=>setConfirmDelete(false)}>取消删除</button>}
      </div>
      <p className="muted-text">正式连接测试可能发起极短模型请求并计费；Mock 模式不会调用模型。</p><div role="status" className="notice">{notice}</div>
    </form>
  </section>;
}
