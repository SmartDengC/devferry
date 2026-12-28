import {randomUUID} from "node:crypto";
import type {Readable,Writable} from "node:stream";
import {makeReady,MAX_BRIDGE_BYTES,type ChatMessage,type PrivateChatRequest} from "@assistant/protocol";
import {validateProfile} from "../provider";
import {ChatController} from "../session/chatController";

function obj(v:unknown,fields:string[]):Record<string,unknown>{
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).some(k=>!fields.includes(k)))throw Error("Invalid IPC payload");
  return v as Record<string,unknown>;
}
function id(v:unknown):string{if(typeof v!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(v))throw Error("Invalid ID");return v;}
function str(v:unknown,max:number){if(typeof v!=="string"||!v.trim()||v.length>max)throw Error("Invalid text");return v;}
function request(v:unknown):PrivateChatRequest {
  const p=obj(v,["requestId","sessionId","profile","apiKey","messages","system"]);
  if(!Array.isArray(p.messages)||p.messages.length===0||p.messages.length>10000)throw Error("Invalid messages");
  const messages:ChatMessage[]=p.messages.map(v=>{
    const m=obj(v,["id","role","content"]);
    if(m.role!=="user"&&m.role!=="assistant")throw Error("Invalid role");
    return {id:str(m.id,128),role:m.role,content:str(m.content,MAX_BRIDGE_BYTES)};
  });
  const apiKey=p.apiKey===""?"":str(p.apiKey,8192);
  if(/[\u0000-\u001f\u007f]/.test(apiKey))throw Error("Invalid key");
  return {requestId:id(p.requestId),sessionId:id(p.sessionId),profile:validateProfile(p.profile),messages,apiKey,
    ...(p.system===undefined?{}:{system:str(p.system,MAX_BRIDGE_BYTES)})};
}

/** Bounded UTF-8 NDJSON. The only stdout writes are protocol frames; EOF aborts all active streams. */
export function serveIpc(input:Readable,output:Writable):()=>void {
  const controller=new ChatController(),active=new Map<string,string>(),used=new Set<string>(),frames=new Set<string>();
  let ready=false,closed=false,dropping=false,parts:Buffer[]=[],size=0;
  function send(value:unknown){
    if(closed)return;
    const line=JSON.stringify(value);
    if(Buffer.byteLength(line)>MAX_BRIDGE_BYTES||output.writableLength>MAX_BRIDGE_BYTES*4){close();return;}
    output.write(line+"\n");
  }
  function close(){
    if(closed)return;closed=true;input.removeListener("data",onData);input.removeListener("end",close);input.removeListener("error",close);
    for(const id of active.keys())controller.cancel(id);active.clear();parts=[];size=0;
  }
  function onLine(line:Buffer){
    if(closed)return;
    let v:unknown;try{v=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(line));}catch{return;}
    const hello=makeReady(v);
    if(hello&&!ready){ready=true;send(hello);return;}
    // P0 backward compatibility: wrong version/hello and malformed JSON are ignored.
    if(!v||typeof v!=="object"||!("method" in v))return;
    let replyId="invalid";
    try{
      const m=obj(v,["version","id","method","payload"]);
      replyId=id(m.id);
      if(m.version!==1||!ready||frames.has(replyId)||frames.size>=100000)throw Error("Invalid IPC envelope");
      frames.add(replyId);
      if(m.method==="chat.start"){
        const r=request(m.payload);
        if(used.has(r.requestId)||used.size>=100000||[...active.values()].includes(r.sessionId))throw Error("Duplicate request");
        used.add(r.requestId);active.set(r.requestId,r.sessionId);
        send({version:1,id:replyId,ok:true,result:{accepted:true}});
        void controller.start(r,e=>{
          if(e.type==="done"||e.type==="error"||e.type==="canceled")active.delete(r.requestId);
          send({version:1,id:randomUUID(),method:"chat.event",payload:e});
        }).catch(()=>{
          active.delete(r.requestId);
          send({version:1,id:randomUUID(),method:"chat.event",payload:{type:"error",requestId:r.requestId,sessionId:r.sessionId,category:"runtime",message:"Chat execution failed",retryable:false}});
        });
      }else if(m.method==="chat.cancel"){
        const p=obj(m.payload,["requestId","sessionId"]),rid=id(p.requestId),sid=id(p.sessionId);
        if(active.get(rid)!==sid)throw Error("Unknown request");
        controller.cancel(rid);send({version:1,id:replyId,ok:true});
      }else throw Error("Unsupported IPC method");
    }catch{send({version:1,id:replyId,ok:false,error:"IPC rejected request"});}
  }
  function onData(chunk:Buffer|string){
    const data=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    let offset=0;
    while(offset<data.length&&!closed){
      const end=data.indexOf(10,offset),last=end<0?data.length:end;
      if(!dropping&&last>offset){
        size+=last-offset;
        if(size>MAX_BRIDGE_BYTES){parts=[];dropping=true;}
        else parts.push(data.subarray(offset,last));
      }
      if(end<0)break;
      if(!dropping&&size){const line=Buffer.concat(parts,size);onLine(line.at(-1)===13?line.subarray(0,-1):line);}
      parts=[];size=0;dropping=false;offset=end+1;
    }
  }
  input.on("data",onData);input.on("end",close);input.on("error",close);output.on("error",close);
  return close;
}
