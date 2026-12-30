import type { ChatMessage,PublicProviderProfile,SessionSnapshot,SessionSummary } from "@assistant/protocol";

const object=(input:unknown):Record<string,unknown>=>{
  if(!input||typeof input!=="object"||Array.isArray(input))throw Error("Invalid public view");
  return input as Record<string,unknown>;
};
const str=(value:unknown):string=>{if(typeof value!=="string")throw Error("Invalid public view");return value;};
const pos=(value:unknown):number=>{if(typeof value!=="number"||!Number.isSafeInteger(value)||value<=0)throw Error("Invalid public view");return value;};
function safeUrl(value:unknown,proxy=false):string {
  const raw=str(value),url=new URL(raw);
  if(url.username||url.password||/[?#]/.test(raw))throw Error("Invalid public URL");
  if(proxy){
    if(url.protocol!=="http:"||url.pathname!=="/")throw Error("Invalid public proxy");
  }else if(url.protocol!=="https:"&&url.protocol!=="http:")throw Error("Invalid public URL");
  return raw;
}
/** Reconstruct only documented fields; unexpected Key or private fields are discarded. */
export function publicProfile(input:unknown):PublicProviderProfile {
  const p=object(input);
  if(p.protocol!=="openai-chat"&&p.protocol!=="anthropic-messages")throw Error("Invalid public protocol");
  if(p.proxyMode!=="direct"&&p.proxyMode!=="explicit")throw Error("Invalid public proxy mode");
  if(p.allowInsecureHttpKey!==undefined&&typeof p.allowInsecureHttpKey!=="boolean")throw Error("Invalid public HTTP key flag");
  if(typeof p.hasKey!=="boolean")throw Error("Invalid public Key status");
  return {id:str(p.id),name:str(p.name),protocol:p.protocol,baseUrl:safeUrl(p.baseUrl),modelId:str(p.modelId),
    maxOutputTokens:pos(p.maxOutputTokens),timeoutMs:pos(p.timeoutMs),proxyMode:p.proxyMode,
    ...(p.proxyMode==="explicit"?{proxyUrl:safeUrl(p.proxyUrl,true)}:{}),
    ...(p.allowInsecureHttpKey===true?{allowInsecureHttpKey:true}:{}),hasKey:p.hasKey};
}
export function publicProfiles(input:unknown):PublicProviderProfile[]{
  if(!Array.isArray(input))throw Error("Invalid public provider list");
  return input.map(publicProfile);
}
function sessionSummary(input:unknown):SessionSummary {
  const s=object(input);return {id:str(s.id),title:str(s.title)};
}
export function sessionList(input:unknown):SessionSummary[]{
  if(!Array.isArray(input))throw Error("Invalid public session list");return input.map(sessionSummary);
}
export function sessionSnapshot(input:unknown):SessionSnapshot {
  const s=object(input);if(!Array.isArray(s.messages))throw Error("Invalid public messages");
  return {...sessionSummary(s),messages:s.messages.map((entry):ChatMessage=>{
    const m=object(entry);if(m.role!=="user"&&m.role!=="assistant")throw Error("Invalid public message");
    return {id:str(m.id),role:m.role,content:str(m.content)};
  })};
}
