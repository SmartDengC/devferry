package io.github.smartdengc.devferry

import com.google.gson.*
import java.util.concurrent.*
import java.util.concurrent.atomic.AtomicBoolean

/** Same public UI contract as VS Code. All IO runs off EDT; only approved operations. */
class HostBridge(
    private val profiles:ProfileStore,private val history:HistoryStore,private val core:CoreProcess,
    private val selection:()->JsonObject?,private val clipboard:(String)->Unit,private val emit:(JsonObject)->Unit,
    private val shortcutSelection:()->JsonObject?={null},
    private val currentFile:()->JsonObject?={null},
    private val shortcutSelections:()->List<JsonObject> = {listOfNotNull(shortcutSelection())}
):AutoCloseable{
    private data class Run(val requestId:String,val session:JsonObject,val release:AutoCloseable,var answer:String="",var ended:Boolean=false)
    private val executor=Executors.newSingleThreadExecutor{r->Thread(r,"DevFerry-host").apply{isDaemon=true}}
    private val closed=AtomicBoolean()
    private val seen=mutableSetOf<String>();private val requests=mutableSetOf<String>()
    // Executor-confined start outcome ledger; never stores a provider Key.
    private data class Outcome(val sessionId:String,val result:JsonObject)
    private val outcomes=mutableMapOf<String,Outcome>()
    private val active=ConcurrentHashMap<String,Run>();private var preview:JsonObject?=null
    private val contexts=ChatContexts()
    private fun remember(set:MutableSet<String>,v:String){require(set.size<100000&&set.add(v))}
    fun handle(raw:String):CompletableFuture<JsonObject>{
        if(closed.get()||raw.toByteArray(Charsets.UTF_8).size>MAX_FRAME)return CompletableFuture.completedFuture(json("version" to 1,"id" to "invalid","ok" to false,"error" to "Host rejected request"))
        return CompletableFuture.supplyAsync({
            var replyId="invalid"
            try{
                require(!closed.get())
                val m=fields(JsonParser.parseString(raw),"version","id","method","payload")
                replyId=id(m["id"]);require(m["version"].isJsonPrimitive&&m["version"].asJsonPrimitive.isNumber&&m["version"].asString=="1")
                remember(seen,replyId)
                val result=dispatch(text(m["method"]),m["payload"]?:JsonObject())
                json("version" to 1,"id" to replyId,"ok" to true,"result" to result)
            }catch(e:Exception){
                val code=when(e){
                    is DamagedHistory->"HISTORY_DAMAGED"
                    is HistoryBusy->"HISTORY_BUSY"
                    is HistoryConflict->"HISTORY_CONFLICT"
                    is SessionLimit->"SESSION_LIMIT"
                    is ContextLimit->"CONTEXT_LIMIT"
                    is InsecureProviderException->"KEY_REQUIRES_HTTPS"
                    else->"Host rejected request"
                }
                json("version" to 1,"id" to replyId,"ok" to false,"error" to code)
            }
        },executor)
    }
    private fun dispatch(method:String,payload:JsonElement):Any? = when(method){
        "settings.list"->{fields(payload);profiles.list()}
        "settings.save"->{val p=fields(payload,"profile","apiKey");profiles.save(p["profile"],p["apiKey"]?.let{text(it,8192)})}
        "settings.delete"->{val p=fields(payload,"id");profiles.delete(id(p["id"]));json("ok" to true)}
        "settings.test"->{val p=fields(payload,"id");testConnection(id(p["id"]));json("message" to "连接测试通过")}
        "chat.list"->{fields(payload);history.list()}
        "chat.new"->{fields(payload);history.create()}
        "chat.load"->{val p=fields(payload,"sessionId");history.load(id(p["sessionId"]))}
        "chat.rename"->{
            val p=fields(payload,"sessionId","title");val sid=id(p["sessionId"]);val title=text(p["title"],100).trim()
            history.rename(sid,title).also{active[sid]?.session?.addProperty("title",title)}
        }
        "chat.delete"->{val p=fields(payload,"sessionId");val sid=id(p["sessionId"]);require(!active.containsKey(sid));history.delete(sid);json("ok" to true)}
        "chat.start"->beginTracked(fields(payload,"requestId","sessionId","profileId","userMessageId","prompt","selection","contexts"),false)
        "chat.regenerate"->beginTracked(fields(payload,"requestId","sessionId","profileId","userMessageId","assistantMessageId"),true)
        "chat.status"->{
            val p=fields(payload,"requestId","sessionId");val rid=id(p["requestId"]);val sid=id(p["sessionId"])
            outcomes[rid]?.takeIf{it.sessionId==sid}?.result?:json("status" to "unknown")
        }
        "chat.cancel"->{
            val p=fields(payload,"requestId","sessionId");val sid=id(p["sessionId"]);val rid=id(p["requestId"])
            require(active[sid]?.requestId==rid);core.cancel(rid,sid);json("ok" to true)
        }
        "context.getSelection"->{
            val p=fields(payload,"source")
            if(p.has("source")){
                require(text(p["source"])=="shortcut")
                shortcutSelection()?.let{validSelection(it).also{captured->preview=captured}}
            }else{
                preview=selection()?.let{validSelection(it)};preview
            }
        }
        "context.attach"->{
            val p=fields(payload,"sessionId","source");val sid=id(p["sessionId"])
            require(!active.containsKey(sid));history.load(sid)
            val captured=when(text(p["source"])){
                "selection"->listOfNotNull(selection())
                "file"->listOfNotNull(currentFile())
                "shortcut"->shortcutSelections()
                else->error("Unknown context source")
            }
            val list=contexts.attach(sid,captured)
            json("contexts" to list,"added" to captured.isNotEmpty())
        }
        "context.detach"->{
            val p=fields(payload,"sessionId","context");val sid=id(p["sessionId"])
            require(!active.containsKey(sid));contexts.detach(sid,validSelection(p["context"]))
        }
        "context.clear"->{fields(payload);contexts.clear();preview=null;json("ok" to true)}
        "clipboard.copy"->{val p=fields(payload,"text");clipboard(text(p["text"],512*1024));json("ok" to true)}
        else->error("Unknown host method")
    }
    private fun beginTracked(p:JsonObject,regenerate:Boolean):JsonObject{
        val rid=id(p["requestId"]);val sid=id(p["sessionId"]);val previous=outcomes[rid]
        require(previous==null||(previous.sessionId==sid&&previous.result["status"].asString!="accepted"))
        require(previous!=null||outcomes.size<100000)
        outcomes[rid]=Outcome(sid,json("status" to "rejected"))
        return begin(p,regenerate)
    }
    private fun begin(p:JsonObject,regenerate:Boolean):JsonObject{
        val rid=id(p["requestId"]);val sid=id(p["sessionId"]);val pid=id(p["profileId"])
        if(active.containsKey(sid))throw HistoryBusy()
        val release=history.reserveGeneration(sid)
        try{
        val session=history.load(sid);val (profile,key)=profiles.get(pid)
        val expected=session["messages"].asJsonArray
        val messages=expected.deepCopy();var autoTitle:String?=null
        if(regenerate){
            val prior=if(messages.size()>0&&messages[messages.size()-1].asJsonObject["role"].asString=="assistant")messages.remove(messages.size()-1).asJsonObject else null
            require(messages.size()>0&&messages[messages.size()-1].asJsonObject["role"].asString=="user")
            if(p.has("userMessageId")&&id(p["userMessageId"])!=messages[messages.size()-1].asJsonObject["id"].asString)throw HistoryConflict()
            if(p.has("assistantMessageId")){
                val expectedAssistant=if(p["assistantMessageId"].isJsonNull)null else id(p["assistantMessageId"])
                if(expectedAssistant!=prior?.get("id")?.asString)throw HistoryConflict()
            }
        }else{
            val prompt=text(p["prompt"],128*1024);val uid=id(p["userMessageId"])
            require(messages.none{it.asJsonObject["id"].asString==uid})
            var content=prompt
            require(!(p.has("selection")&&p.has("contexts")))
            if(p.has("contexts"))content=contexts.content(sid,array(p["contexts"]),prompt)
            else require(!contexts.has(sid))
            if(p.has("selection")){
                val chosen=validSelection(p["selection"]);require(chosen==preview)
                val desc=json("path" to chosen["path"]).apply{if(chosen.has("language"))add("language",chosen["language"])}
                content="Selected code ${desc}:\n${chosen["text"].asString}\n\nUser question:\n$prompt"
            }
            if(messages.size()==0&&session["title"].asString=="新会话")autoTitle=prompt.trim().take(40)
            messages.add(json("id" to uid,"role" to "user","content" to content))
        }
        remember(requests,rid);require(!closed.get())
        val committed=history.commitMessages(sid,expected,messages,autoTitle)
        outcomes[rid]=Outcome(sid,json("status" to "accepted"));preview=null;contexts.clear()
        val run=Run(rid,committed,release);active[sid]=run
        // A committed user turn is accepted, even if the Core fails to start.
        // Terminate via the same path used for streaming failures (release lease).
        if(closed.get())receive(run,error(run,"Core unavailable"))
        else try{
            core.start(json("requestId" to rid,"sessionId" to sid,"profile" to profile,"apiKey" to key,"messages" to messages)){event->
                if(!closed.get())runCatching{executor.execute{receive(run,event)}}
            }
        }catch(_:Exception){receive(run,error(run,"Core unavailable"))}
        return json("accepted" to true)
        }catch(e:Exception){release.close();throw e}
    }
    private fun receive(run:Run,event:JsonObject){
        val sid=run.session["id"].asString;if(run.ended||active[sid]!==run)return
        val type=event["type"].asString
        if(type=="delta"){
            run.answer+=event["text"].asString
            val candidate=run.session.deepCopy()
            candidate["messages"].asJsonArray.add(json("id" to "output","role" to "assistant","content" to run.answer))
            if(bytes(candidate)>MAX_SESSION){
                receive(run,error(run,"Session limit reached"));runCatching{core.cancel(run.requestId,sid)};return
            }
            if(!closed.get())emit(event);return
        }
        if(type=="usage"){if(!closed.get())emit(event);return}
        run.ended=true;active.remove(sid)
        var terminal=event
        try{
            if(type=="done"&&run.answer.isNotEmpty()){
                val expected=run.session["messages"].asJsonArray
                val next=expected.deepCopy().apply{add(json("id" to uuid(),"role" to "assistant","content" to run.answer))}
                history.commitMessages(sid,expected,next)
            }
        }catch(e:Exception){
            val message=when(e){
                is HistoryConflict->"History changed in another window; reload session"
                is HistoryBusy->"History is busy; reload session"
                is SessionLimit->"Session limit reached"
                else->"Could not save history"
            }
            terminal=error(run,message)
        }finally{
            run.release.close()
            outcomes[run.requestId]=Outcome(sid,json("status" to "accepted","terminal" to terminal))
            if(!closed.get())runCatching{emit(terminal)}
        }
    }
    private fun error(run:Run,message:String)=json("type" to "error","requestId" to run.requestId,"sessionId" to run.session["id"],"category" to "runtime","message" to message,"retryable" to false)
    private fun testConnection(pid:String){
        val (p,k)=profiles.get(pid);p.addProperty("maxOutputTokens",minOf(8,p["maxOutputTokens"].asInt));p.addProperty("timeoutMs",minOf(15000,p["timeoutMs"].asInt))
        val rid=uuid();val sid=uuid();val terminal=CompletableFuture<Boolean>()
        core.start(json("requestId" to rid,"sessionId" to sid,"profile" to p,"apiKey" to k,
            "messages" to JsonArray().apply{add(json("id" to uuid(),"role" to "user","content" to "Reply OK."))})){
            when(it["type"].asString){"done"->terminal.complete(true);"canceled","error"->terminal.complete(false)}
        }
        try{require(terminal.get(17,TimeUnit.SECONDS))}
        catch(e:Exception){runCatching{core.cancel(rid,sid)};throw e}
    }
    override fun close(){if(closed.compareAndSet(false,true)){
        try{core.close()}finally{executor.shutdownNow();active.values.forEach{it.release.close()};active.clear()}
    }}
}
