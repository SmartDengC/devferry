import {afterEach,describe,expect,it} from "vitest";
import {mkdtemp,mkdir,writeFile,readFile,rm,stat,truncate} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {spawn,execFile} from "node:child_process";
import {promisify} from "node:util";
import {build} from "esbuild";
import {randomUUID} from "node:crypto";
import {HistoryStore,projectKey} from "../src/storage";
import type {ChatMessage} from "@assistant/protocol";

const dirs:string[]=[];
afterEach(async()=>{for(const dir of dirs.splice(0))await rm(dir,{recursive:true,force:true});});
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),"df-history-race-"));dirs.push(root);
  const make=()=>new HistoryStore(root,projectKey(["file:///same-project"]));
  return {root,make,a:make(),b:make()};
}
const user=(id:string):ChatMessage=>({id,role:"user",content:id});
const assistant=(id:string):ChatMessage=>({id,role:"assistant",content:id});

describe("project history transactions",()=>{
  it("preserves every concurrent create across independent stores",async()=>{
    const {make,a}=await fixture();
    const created=await Promise.all(Array.from({length:12},()=>make().create()));
    expect(new Set((await a.list()).map(s=>s.id))).toEqual(new Set(created.map(s=>s.id)));
  });
  it("preserves concurrent creates across actual Node processes",async()=>{
    const {root,a}=await fixture();const bundle=join(root,"history-fixture.cjs");
    await build({entryPoints:["src/storage.ts"],bundle:true,platform:"node",format:"cjs",target:"node22",outfile:bundle,logLevel:"silent"});
    const invoke=promisify(execFile);
    const worker=`const {HistoryStore,projectKey}=require(process.argv[1]);new HistoryStore(process.argv[2],projectKey(["file:///same-project"])).create().then(s=>console.log(s.id)).catch(e=>{console.error(e.message);process.exitCode=1;});`;
    const ids=await Promise.all(Array.from({length:4},async()=>{
      const {stdout}=await invoke(process.execPath,["-e",worker,bundle,root]);return stdout.trim();
    }));
    expect(new Set((await a.list()).map(s=>s.id))).toEqual(new Set(ids));
  },15000);
  it("holds a per-session generation lease, allows independent sessions and releases for retry",async()=>{
    const {a,b}=await fixture(),s=await a.create(),other=await b.create();
    const release=await a.reserveGeneration(s.id);
    try{
      await expect(b.reserveGeneration(s.id)).rejects.toThrow(/busy/i);
      const otherRelease=await b.reserveGeneration(other.id);await otherRelease();
      await b.rename(s.id,"renamed while streaming");
    }finally{await release();}
    const retry=await b.reserveGeneration(s.id);await retry();
    expect((await a.load(s.id)).title).toBe("renamed while streaming");
  });
  it("keeps a rename and a message append from independent stores",async()=>{
    const {a,b}=await fixture(),s=await a.create();
    await Promise.all([a.rename(s.id,"My title"),b.commitMessages(s.id,[],[user("u1")],"auto title")]);
    expect(await a.load(s.id)).toEqual({...s,title:"My title",messages:[user("u1")]});
    await Promise.all([b.commitMessages(s.id,[user("u1")],[user("u1"),assistant("a1")]),a.rename(s.id,"Second title")]);
    expect(await b.load(s.id)).toEqual({...s,title:"Second title",messages:[user("u1"),assistant("a1")]});
  });
  it("rejects one of two conflicting updates and retains exactly the winner",async()=>{
    const {a,b}=await fixture(),s=await a.create();
    const starts=await Promise.allSettled([a.commitMessages(s.id,[],[user("u1")]),b.commitMessages(s.id,[],[user("u2")])]);
    expect(starts.filter(x=>x.status==="fulfilled")).toHaveLength(1);
    expect(starts.filter(x=>x.status==="rejected")).toHaveLength(1);
    const winner=starts.find(x=>x.status==="fulfilled")!;
    expect(await b.load(s.id)).toEqual(winner.value);
    expect((await a.load(s.id)).messages).toHaveLength(1);
  });
  it("never recreates a deleted session from stale completion",async()=>{
    const {a,b}=await fixture(),s=await a.create();
    await a.commitMessages(s.id,[],[user("u1")]);
    await b.delete(s.id);
    await expect(a.commitMessages(s.id,[user("u1")],[user("u1"),assistant("answer")])).rejects.toThrow(/conflict/i);
    expect(await a.list()).toEqual([]);
  });
  it("retains v1 messages exactly and fails closed when history is corrupt",async()=>{
    const {a,b}=await fixture(),s=await a.create();
    const legacy=[{...s,title:"旧对话",messages:[user("u1"),{id:"a1",role:"assistant" as const,content:"你好\n```java\nint x = 1;\n```"}]}];
    await writeFile(a.file,JSON.stringify(legacy));
    expect(await b.load(s.id)).toEqual(legacy[0]);
    await b.rename(s.id,"new title");
    expect((await a.load(s.id)).messages).toEqual(legacy[0].messages);
    await writeFile(a.file,"broken legacy history");
    await expect(b.create()).rejects.toThrow(/damaged/i);
    expect(await readFile(a.file,"utf8")).toBe("broken legacy history");
  });
  it("recovers an orphaned lock only after its owner process has exited",async()=>{
    const {a,b}=await fixture(),s=await a.create();
    const child=spawn(process.execPath,["-e","process.exit(0)"],{stdio:"ignore"});
    const pid=child.pid;expect(pid).toBeDefined();await once(child,"exit");
    const lock=a.file+".lock";
    await mkdir(lock);await writeFile(join(lock,`${pid}-${randomUUID()}`),"");
    const created=await Promise.all(Array.from({length:8},()=>b.create()));
    expect(new Set((await a.list()).map(x=>x.id))).toEqual(new Set([s.id,...created.map(x=>x.id)]));
    await expect(stat(lock)).rejects.toMatchObject({code:"ENOENT"});
  });
  it("preserves a non-directory lock path and leaves history unchanged",async()=>{
    const {a,b}=await fixture(),session=await a.create();
    const lock=a.file+".lock";
    await writeFile(lock,"unexpected lock file");
    await expect(b.rename(session.id,"blocked")).rejects.toThrow();
    expect(await readFile(lock,"utf8")).toBe("unexpected lock file");
    expect(await a.load(session.id)).toEqual(session);
  });
  it("does not write a session that exceeds its storage cap",async()=>{
    const {a,b}=await fixture(),s=await a.create();
    await expect(b.commitMessages(s.id,[],[{id:"big",role:"user",content:"x".repeat(768*1024)}])).rejects.toThrow(/limit/i);
    expect(await a.load(s.id)).toEqual(s);
  });
  it("rejects oversized or invalid UTF-8 history without replacing it",async()=>{
    const {a,b}=await fixture();await a.create();
    await truncate(a.file,32*1024*1024+1);
    await expect(b.create()).rejects.toThrow(/damaged/i);
    expect((await stat(a.file)).size).toBe(32*1024*1024+1);
    const invalid=Buffer.from([0x5b,0xff,0x5d]);await writeFile(a.file,invalid);
    await expect(b.create()).rejects.toThrow(/damaged/i);
    expect(await readFile(a.file)).toEqual(invalid);
  });
  it("never steals a lock from a live process",async()=>{
    const {a,b}=await fixture(),s=await a.create();
    const lock=a.file+".lock",owner=String(process.pid)+"-"+randomUUID();
    await mkdir(lock);await writeFile(join(lock,owner),"");
    await expect(b.rename(s.id,"blocked")).rejects.toThrow(/busy/i);
    expect((await a.load(s.id)).title).toBe(s.title);
    expect(await readFile(join(lock,owner),"utf8")).toBe("");
  },10000);
});
