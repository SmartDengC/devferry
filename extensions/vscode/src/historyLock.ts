import {randomInt,randomUUID} from "node:crypto";
import {mkdir,mkdtemp,readdir,rename,rmdir,unlink,writeFile} from "node:fs/promises";
import {dirname,join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";

export class HistoryBusyError extends Error {
  constructor(){super("History is busy; retry after the other window finishes");}
}
const code=(error:unknown)=>(error as NodeJS.ErrnoException).code;
const ownerPattern=/^([1-9]\d{0,9})-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function removeEmpty(path:string){
  // Never remove recursively: another contender may already own a populated directory.
  try{await rmdir(path);}catch(e){if(!["ENOENT","ENOTEMPTY","EEXIST","EPERM","EACCES"].includes(code(e)??""))throw e;}
}
function pidIsDead(pid:number){
  if(!Number.isSafeInteger(pid)||pid<1||pid>0x7fffffff)return false;
  try{process.kill(pid,0);return false;}
  catch(e){return code(e)==="ESRCH";}
}
async function reclaimDeadOwner(path:string){
  let entries:string[];
  try{entries=await readdir(path);}catch(e){
    if(code(e)==="ENOENT"){
      return;
    }
    throw e;
  }
  if(!entries.length){await removeEmpty(path);return;}
  if(entries.length!==1)return; // Unexpected format: fail closed, never destroy unknown data.
  const marker=entries[0],matched=ownerPattern.exec(marker);
  if(!matched||!pidIsDead(Number(matched[1])))return;
  // Only the contender which removes this exact dead owner's unique marker may remove
  // its now-empty directory. If a new owner wins meanwhile, rmdir fails ENOTEMPTY.
  try{await unlink(join(path,marker));}catch(e){
    if(code(e)==="ENOENT"){
      return;
    }
    throw e;
  }
  await removeEmpty(path);
}

/** Atomic pre-populated directory lock, shared across extension host processes.
 * No age-based takeover. A dead owner is reclaimed only after an OS PID probe.
 * PID reuse/permission ambiguity fail closed instead of stealing a live owner's lock.
 */
export async function acquireHistoryLock(path:string,waitMs=4000):Promise<()=>Promise<void>>{
  const deadline=performance.now()+waitMs;
  await mkdir(dirname(path),{recursive:true,mode:0o700});
  const candidate=await mkdtemp(path+".candidate-");
  const owner=`${process.pid}-${randomUUID()}`;
  let acquired=false;
  try{
    await writeFile(join(candidate,owner),"",{mode:0o600,flag:"wx"});
    while(true){
      try{await rename(candidate,path);acquired=true;break;}
      catch(e){
        if(!["EEXIST","ENOTEMPTY","EPERM","EACCES"].includes(code(e)??""))throw e;
        // A populated target cannot be replaced with rename. Only a genuinely
        // empty or provably dead owner's lock may be removed, even under races.
        await reclaimDeadOwner(path);
        if(performance.now()>=deadline)throw new HistoryBusyError();
        await sleep(randomInt(10,30));
      }
    }
  }finally{
    if(!acquired){await unlink(join(candidate,owner)).catch(()=>undefined);await removeEmpty(candidate).catch(()=>undefined);}
  }
  let released=false;
  return async()=>{
    if(released){
      return;
    }
    released=true;
    // Cleanup cannot turn an already committed history update into a false rejection.
    try{await unlink(join(path,owner));await removeEmpty(path);}catch{/* A later attempt fails closed or reclaims a dead owner. */}
  };
}
