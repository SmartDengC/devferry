import {createHash,randomUUID} from "node:crypto";
import {mkdir,readFile,rename,rm,writeFile} from "node:fs/promises";
import {join,dirname} from "node:path";
import {validateProfile} from "@assistant/core";
import type {ProviderProfile,PublicProviderProfile,SessionSnapshot,SessionSummary} from "@assistant/protocol";

export interface MetadataStore {get(key:string):unknown;update(key:string,value:unknown):PromiseLike<void>}
export interface Secrets {get(key:string):PromiseLike<string|undefined>;store(key:string,value:string):PromiseLike<void>;delete(key:string):PromiseLike<void>}
const PROFILE_KEY="devferry.profiles.v1";
const secretName=(id:string)=>"devferry.provider.v1."+id;
export class InsecureProviderError extends Error {}
function requireSecureKey(profile:ProviderProfile,key?:string){
  if(key&&new URL(profile.baseUrl).protocol!=="https:")throw new InsecureProviderError();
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
const MAX_FILE=32*1024*1024;
export const MAX_SESSION=768*1024;
function checkSession(value:unknown):SessionSnapshot {
  if(!value||typeof value!=="object")throw Error("Invalid history");
  const s=value as SessionSnapshot;
  if(!validId(s.id)||typeof s.title!=="string"||s.title.length>100||!Array.isArray(s.messages)||
    s.messages.some(m=>!m||!validId(m.id)||(m.role!=="user"&&m.role!=="assistant")||typeof m.content!=="string")||
    new Set(s.messages.map(m=>m.id)).size!==s.messages.length)throw Error("Invalid history");
  const safe={id:s.id,title:s.title,messages:s.messages.map(({id,role,content})=>({id,role,content}))};
  if(Buffer.byteLength(JSON.stringify(safe))>MAX_SESSION)throw Error("Session too large");
  return safe;
}
export class HistoryStore {
  readonly file:string;
  constructor(root:string,projectId:string){
    if(!/^[a-f0-9]{64}$/.test(projectId))throw Error("Invalid project");
    this.file=join(root,"history-v1",projectId+".json");
  }
  private async read():Promise<SessionSnapshot[]>{
    let raw:string;
    try{raw=await readFile(this.file,"utf8");}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return [];throw Error("Cannot read history");}
    try{
      if(Buffer.byteLength(raw)>MAX_FILE)throw Error();
      const sessions=JSON.parse(raw);if(!Array.isArray(sessions)||new Set(sessions.map(s=>s?.id)).size!==sessions.length)throw Error();
      return sessions.map(checkSession);
    }catch{throw new HistoryDamagedError("Local history is damaged; original file preserved");}
  }
  private async write(sessions:SessionSnapshot[]){
    const body=JSON.stringify(sessions.map(checkSession));if(Buffer.byteLength(body)>MAX_FILE)throw Error("History too large");
    await mkdir(dirname(this.file),{recursive:true,mode:0o700});
    const temp=this.file+"."+randomUUID()+".tmp";
    try{await writeFile(temp,body,{mode:0o600,flag:"wx"});await rename(temp,this.file);}finally{await rm(temp,{force:true});}
  }
  async list():Promise<SessionSummary[]>{return (await this.read()).map(({id,title})=>({id,title}));}
  async load(sessionId:string){const s=(await this.read()).find(s=>s.id===id(sessionId));if(!s)throw Error("Unknown session");return s;}
  async save(session:SessionSnapshot){
    const all=await this.read();const s=checkSession(session);await this.write([s,...all.filter(x=>x.id!==s.id)]);return s;
  }
  async create(){return this.save({id:randomUUID(),title:"新会话",messages:[]});}
  async rename(sessionId:string,title:string):Promise<SessionSummary>{
    const all=await this.read();
    const index=all.findIndex(s=>s.id===id(sessionId));
    if(index<0||!title.trim())throw new Error("Invalid session rename");
    const summary={id:sessionId,title:title.trim()};
    all[index]={...all[index],...summary};
    await this.write(all);
    return summary;
  }
  async delete(sessionId:string){
    const all=await this.read();if(!all.some(s=>s.id===id(sessionId)))throw Error("Unknown session");
    await this.write(all.filter(s=>s.id!==sessionId));
  }
}
