import {createHash,randomUUID} from "node:crypto";
import {mkdir,open,rename,rm} from "node:fs/promises";
import {join,dirname} from "node:path";
import {validateProfile} from "@assistant/core";
import type {ChatMessage,ProviderProfile,PublicProviderProfile,SessionSnapshot,SessionSummary} from "@assistant/protocol";
import {acquireHistoryLock} from "./historyLock";
export {HistoryBusyError} from "./historyLock";

export interface MetadataStore {get(key:string):unknown;update(key:string,value:unknown):PromiseLike<void>}
export interface Secrets {get(key:string):PromiseLike<string|undefined>;store(key:string,value:string):PromiseLike<void>;delete(key:string):PromiseLike<void>}
const PROFILE_KEY="devferry.profiles.v1";
const secretName=(id:string)=>"devferry.provider.v1."+id;
export class InsecureProviderError extends Error {}
function requireSecureKey(profile:ProviderProfile,key?:string){
  if(key&&new URL(profile.baseUrl).protocol!=="https:"&&!profile.allowInsecureHttpKey)throw new InsecureProviderError();
}
export const validId=(value:unknown):value is string=>typeof value==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(value);
function id(value:unknown){if(!validId(value))throw Error("Invalid ID");return value;}

export class ProfileStore {
  constructor(private readonly metadata:MetadataStore,private readonly secrets:Secrets){}
  private profiles():ProviderProfile[]{
    const raw=this.metadata.get(PROFILE_KEY)??[];
    if(!Array.isArray(raw)||raw.length>100)throw Error("Invalid provider storage");
    const profiles=raw.map(validateProfile);
    if(profiles.some(p=>!validId(p.id))||new Set(profiles.map(p=>p.id)).size!==profiles.length)throw Error("Invalid provider storage");
    return profiles;
  }
  private async publicView(profile:ProviderProfile):Promise<PublicProviderProfile>{return {...profile,hasKey:Boolean(await this.secrets.get(secretName(profile.id)))};}
  async list(){return Promise.all(this.profiles().map(p=>this.publicView(p)));}
  async availableProfiles(){
    const all=await this.list();
    return all.filter(p=>!(p.hasKey&&/^http:/i.test(p.baseUrl)&&!p.allowInsecureHttpKey));
  }
  async get(profileId:string){
    const profile=this.profiles().find(p=>p.id===id(profileId));if(!profile)throw Error("Unknown provider");
    const apiKey=(await this.secrets.get(secretName(profile.id)))??"";
    requireSecureKey(profile,apiKey);
    return {profile,apiKey};
  }
  async save(input:unknown,key?:unknown){
    const profile=validateProfile(input);id(profile.id);
    if(key!==undefined&&(typeof key!=="string"||!key.trim()||key.length>8192||/[\u0000-\u001f\u007f]/.test(key)))throw Error("Invalid key");
    const all=this.profiles(),old=all.find(p=>p.id===profile.id);
    if(!old&&all.length>=100)throw Error("Too many providers");
    const previous=old?await this.secrets.get(secretName(profile.id)):undefined;
    requireSecureKey(profile,key??previous);
    // A saved secret may not silently follow a changed endpoint/protocol/proxy.
    if(previous&&key===undefined&&old&&["baseUrl","protocol","proxyMode","proxyUrl"].some(k=>old[k as keyof ProviderProfile]!==profile[k as keyof ProviderProfile]))throw Error("Re-enter key for changed endpoint");
    const next=old?all.map(p=>p.id===profile.id?profile:p):[...all,profile];
    if(typeof key==="string")await this.secrets.store(secretName(profile.id),key);
    try{await this.metadata.update(PROFILE_KEY,next);}
    catch(e){if(typeof key==="string"){if(previous)await this.secrets.store(secretName(profile.id),previous);else await this.secrets.delete(secretName(profile.id));}throw e;}
    return this.publicView(profile);
  }
  async delete(profileId:string){
    const all=this.profiles();if(!all.some(p=>p.id===id(profileId)))throw Error("Unknown provider");
    await this.secrets.delete(secretName(profileId));
    await this.metadata.update(PROFILE_KEY,all.filter(p=>p.id!==profileId));
  }
}

export function projectKey(uris:readonly string[]):string {
  return createHash("sha256").update(JSON.stringify([...new Set(uris)].sort())).digest("hex");
}
export class HistoryDamagedError extends Error {}
export class HistoryConflictError extends Error {constructor(){super("History conflict; reload session");}}
export class SessionLimitError extends Error {constructor(){super("Session limit reached");}}
const MAX_FILE=32*1024*1024;
export const MAX_SESSION=768*1024;
function checkSession(value:unknown):SessionSnapshot {
  if(!value||typeof value!=="object")throw Error("Invalid history");
  const s=value as SessionSnapshot;
  if(!validId(s.id)||typeof s.title!=="string"||s.title.length>100||!Array.isArray(s.messages)||
    s.messages.some(m=>!m||!validId(m.id)||(m.role!=="user"&&m.role!=="assistant")||typeof m.content!=="string")||
    new Set(s.messages.map(m=>m.id)).size!==s.messages.length)throw Error("Invalid history");
  const safe={id:s.id,title:s.title,messages:s.messages.map(({id,role,content})=>({id,role,content}))};
  if(Buffer.byteLength(JSON.stringify(safe))>MAX_SESSION)throw new SessionLimitError();
  return safe;
}
export class HistoryStore {
  readonly file:string;
  constructor(root:string,projectId:string){
    if(!/^[a-f0-9]{64}$/.test(projectId))throw Error("Invalid project");
    this.file=join(root,"history-v1",projectId+".json");
  }
  private async read():Promise<SessionSnapshot[]>{
    let handle:Awaited<ReturnType<typeof open>>;
    try{handle=await open(this.file,"r");}catch(e){
      if((e as NodeJS.ErrnoException).code==="ENOENT"){
        return [];
      }
      throw new Error("Cannot read history");
    }
    try{
      const {size}=await handle.stat();
      if(size>MAX_FILE||size<2)throw new Error("Invalid history file size");
      // Stat and read the same open inode. Concurrent atomic replacement is safe;
      // even a malformed externally grown file cannot force an unbounded allocation.
      const raw=Buffer.allocUnsafe(size+1);let offset=0;
      while(offset<raw.length){
        const {bytesRead}=await handle.read(raw,offset,raw.length-offset,null);
        if(!bytesRead){
          break;
        }
        offset+=bytesRead;
      }
      if(offset!==size)throw new Error("History file size changed during read");
      const sessions=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw.subarray(0,offset)));
      if(!Array.isArray(sessions)||new Set(sessions.map(s=>s?.id)).size!==sessions.length)throw new Error("Invalid history session list");
      return sessions.map(checkSession);
    }catch{throw new HistoryDamagedError("Local history is damaged; original file preserved");}
    finally{await handle.close();}
  }
  private async write(sessions:SessionSnapshot[]){
    const body=JSON.stringify(sessions.map(checkSession));if(Buffer.byteLength(body)>MAX_FILE)throw Error("History too large");
    await mkdir(dirname(this.file),{recursive:true,mode:0o700});
    const temp=this.file+"."+randomUUID()+".tmp";
    try{
      const handle=await open(temp,"wx",0o600);
      try{await handle.writeFile(body);await handle.sync();}finally{await handle.close();}
      await rename(temp,this.file);
    }finally{await rm(temp,{force:true}).catch(()=>undefined);}
  }
  private async mutate<T>(operation:(all:SessionSnapshot[])=>Promise<T>):Promise<T>{
    const release=await acquireHistoryLock(this.file+".lock");
    try{return await operation(await this.read());}finally{await release();}
  }
  /** A generation lease prevents a second host from starting/regenerating this session
   * while its first answer is still in flight; independent sessions can run concurrently. */
  async reserveGeneration(sessionId:string){
    return acquireHistoryLock(this.file+"."+id(sessionId)+".generation.lock",200);
  }
  async list():Promise<SessionSummary[]>{return (await this.read()).map(({id,title})=>({id,title}));}
  async load(sessionId:string){const s=(await this.read()).find(s=>s.id===id(sessionId));if(!s)throw Error("Unknown session");return s;}
  async create(){
    return this.mutate(async all=>{
      const s=checkSession({id:randomUUID(),title:"新会话",messages:[]});
      await this.write([s,...all]);return s;
    });
  }
  /** Compare only the messages: titles can be edited independently in other windows.
   * Missing or changed sessions are never silently overwritten or resurrected. */
  async commitMessages(sessionId:string,expectedMessages:ChatMessage[],nextMessages:ChatMessage[],autoTitle?:string){
    return this.mutate(async all=>{
      const current=all.find(s=>s.id===id(sessionId));
      if(!current||JSON.stringify(current.messages)!==JSON.stringify(expectedMessages))throw new HistoryConflictError();
      const title=!current.messages.length&&current.title==="新会话"&&autoTitle?autoTitle:current.title;
      const next=checkSession({...current,title,messages:nextMessages});
      await this.write([next,...all.filter(s=>s.id!==sessionId)]);return next;
    });
  }
  async rename(sessionId:string,title:string):Promise<SessionSummary>{
    return this.mutate(async all=>{
      const index=all.findIndex(s=>s.id===id(sessionId));
      if(index<0)throw new HistoryConflictError();
      if(!title.trim())throw new Error("Invalid session rename");
      const summary={id:sessionId,title:title.trim()};
      all[index]={...all[index],...summary};
      await this.write(all);
      return summary;
    });
  }
  async delete(sessionId:string){
    return this.mutate(async all=>{
      if(!all.some(s=>s.id===id(sessionId)))throw new HistoryConflictError();
      await this.write(all.filter(s=>s.id!==sessionId));
    });
  }
}
