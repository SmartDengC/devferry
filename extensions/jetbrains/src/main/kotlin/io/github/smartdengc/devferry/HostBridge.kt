package io.github.smartdengc.devferry

import com.google.gson.*
import java.util.concurrent.*
import java.util.concurrent.atomic.AtomicBoolean

/** Same public UI contract as VS Code. All IO runs off EDT; only approved operations. */
class HostBridge(
    private val profiles:ProfileStore,private val history:HistoryStore,private val core:CoreProcess,
    private val selection:()->JsonObject?,private val clipboard:(String)->Unit,private val emit:(JsonObject)->Unit,
    private val shortcutSelection:()->JsonObject?={null}
):AutoCloseable{
    private data class Run(val requestId:String,val session:JsonObject,var answer:String="",var ended:Boolean=false)
    private val executor=Executors.newSingleThreadExecutor{r->Thread(r,"DevFerry-host").apply{isDaemon=true}}
    private val closed=AtomicBoolean()
    private val seen=mutableSetOf<String>();private val requests=mutableSetOf<String>()
    private val active=mutableMapOf<String,Run>();private var preview:JsonObject?=null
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
        "chat.start"->begin(fields(payload,"requestId","sessionId","profileId","userMessageId","prompt","selection"),false)
        "chat.regenerate"->begin(fields(payload,"requestId","sessionId","profileId"),true)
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
        "clipboard.copy"->{val p=fields(payload,"text");clipboard(text(p["text"],512*1024));json("ok" to true)}
        else->error("Unknown host method")
    }
    private fun begin(p:JsonObject,regenerate:Boolean):JsonObject{
        val rid=id(p["requestId"]);val sid=id(p["sessionId"]);val pid=id(p["profileId"])
        require(!active.containsKey(sid))
        val session=history.load(sid);val (profile,key)=profiles.get(pid)
        val messages=session["messages"].asJsonArray
        if(regenerate){
            if(messages.size()>0&&messages[messages.size()-1].asJsonObject["role"].asString=="assistant")messages.remove(messages.size()-1)
            require(messages.size()>0&&messages[messages.size()-1].asJsonObject["role"].asString=="user")
        }else{
            val prompt=text(p["prompt"],128*1024);val uid=id(p["userMessageId"])
            require(messages.none{it.asJsonObject["id"].asString==uid})
            var content=prompt
            if(p.has("selection")){
                val chosen=validSelection(p["selection"]);require(chosen==preview)
                val desc=json("path" to chosen["path"]).apply{if(chosen.has("language"))add("language",chosen["language"])}
                content="Selected code ${desc}:\n${chosen["text"].asString}\n\nUser question:\n$prompt"
            }
            if(messages.size()==0&&session["title"].asString=="新会话")session.addProperty("title",prompt.trim().take(40))
            messages.add(json("id" to uid,"role" to "user","content" to content))
        }
        remember(requests,rid);require(!closed.get());history.save(session);preview=null
        val run=Run(rid,session);active[sid]=run
        try{
            core.start(json("requestId" to rid,"sessionId" to sid,"profile" to profile,"apiKey" to key,"messages" to messages)){event->
                if(!closed.get())runCatching{executor.execute{receive(run,event)}}
            }
        }catch(_:Exception){active.remove(sid);error("Core unavailable")}
        return json("accepted" to true)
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
        try{
            if(type=="done"&&run.answer.isNotEmpty()){
                run.session["messages"].asJsonArray.add(json("id" to uuid(),"role" to "assistant","content" to run.answer))
                history.save(run.session)
            }
            if(!closed.get())emit(event)
        }catch(_:Exception){if(!closed.get())emit(error(run,"Could not save history"))}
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
    override fun close(){if(closed.compareAndSet(false,true)){core.close();executor.shutdownNow()}}
}
