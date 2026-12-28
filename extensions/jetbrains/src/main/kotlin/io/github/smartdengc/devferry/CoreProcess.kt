package io.github.smartdengc.devferry

import com.google.gson.*
import java.io.*
import java.nio.file.*
import java.util.concurrent.*
import java.util.concurrent.atomic.AtomicBoolean

/** One lazily launched, anonymous stdio child. No shell, Key only in chat.start stdin. */
class CoreProcess(private val node:()->Path,private val entry:()->Path):AutoCloseable {
    private data class Active(val sessionId:String,val callback:(JsonObject)->Unit)
    private class Child(val process:Process){
        val pending=ConcurrentHashMap<String,CompletableFuture<JsonObject>>()
        val active=ConcurrentHashMap<String,Active>()
        val ended=AtomicBoolean()
        val writer=process.outputStream.bufferedWriter(Charsets.UTF_8)
    }
    @Volatile private var child:Child?=null
    private val closed=AtomicBoolean()
    private fun builder(vararg arguments:String)=ProcessBuilder(*arguments).redirectError(ProcessBuilder.Redirect.DISCARD).apply{
        environment().keys.removeIf{it.startsWith("NODE_",ignoreCase=true)}
    }
    private fun runtime(shouldStart:()->Boolean):Pair<Path,Path>?{
        val n=node();val e=entry()
        require(n.isAbsolute&&Files.isRegularFile(n)&&Files.isExecutable(n)&&n.fileName.toString().lowercase() in listOf("node","node.exe"))
        require(e.isAbsolute&&Files.isRegularFile(e))
        if(!shouldStart())return null
        val probe=builder(n.toString(),"--version").start()
        try{
            require(probe.waitFor(4,TimeUnit.SECONDS)&&probe.exitValue()==0)
            val version=probe.inputStream.readNBytes(128).toString(Charsets.UTF_8).trim()
            require(version.matches(Regex("v22\\.\\d+\\.\\d+.*"))){"Node 22 is required"}
        }finally{if(probe.isAlive)probe.destroyForcibly()}
        return n to e
    }
    @Synchronized private fun ensure(shouldStart:()->Boolean):Child?{
        if(!shouldStart())return null
        require(!closed.get())
        child?.takeIf{it.process.isAlive&&!it.ended.get()}?.let{return it}
        val (n,e)=runtime(shouldStart)?:return null;require(!closed.get())
        if(!shouldStart())return null
        val c=Child(builder(n.toString(),e.toString()).start());child=c
        if(closed.get()){fail(c);error("Core closed")}
        Thread({read(c)},"DevFerry-stdio").apply{isDaemon=true;start()}
        val hid=uuid()
        try{
            val ready=exchange(c,json("version" to 1,"id" to hid,"type" to "hello"))
            require(ready["version"].asInt==1&&ready["id"].asString==hid&&ready["type"].asString=="ready")
            return c
        }catch(e:Exception){fail(c);throw e}
    }
    private fun exchange(c:Child,message:JsonObject):JsonObject{
        require(!c.ended.get()&&bytes(message)<=MAX_FRAME)
        val mid=id(message["id"]);val future=CompletableFuture<JsonObject>()
        require(c.pending.putIfAbsent(mid,future)==null)
        try{
            synchronized(c.writer){c.writer.write(message.toString());c.writer.newLine();c.writer.flush()}
            return future.get(6,TimeUnit.SECONDS)
        }catch(e:Exception){fail(c);throw e}finally{c.pending.remove(mid)}
    }
    fun start(request:JsonObject,callback:(JsonObject)->Unit){
        start(request,{true},callback)
    }
    internal fun start(request:JsonObject,shouldStart:()->Boolean,callback:(JsonObject)->Unit):Boolean{
        val rid=id(request["requestId"]);val sid=id(request["sessionId"]);val c=ensure(shouldStart)?:return false
        if(!shouldStart())return false
        require(c.active.putIfAbsent(rid,Active(sid,callback))==null)
        try{
            val response=exchange(c,json("version" to 1,"id" to uuid(),"method" to "chat.start","payload" to request))
            require(bool(response["ok"]))
            return true
        }catch(e:Exception){c.active.remove(rid);throw e}
    }
    fun cancel(rid:String,sid:String){
        val c=child?:error("No core")
        require(c.active[rid]?.sessionId==sid)
        val reply=exchange(c,json("version" to 1,"id" to uuid(),"method" to "chat.cancel","payload" to json("requestId" to rid,"sessionId" to sid)))
        require(bool(reply["ok"]))
    }
    private fun read(c:Child){
        try{
            c.process.inputStream.buffered().use{input->
                val frame=ByteArrayOutputStream()
                while(!c.ended.get()){
                    val b=input.read();if(b<0)break
                    if(b==10){if(frame.size()>0)receive(c,JsonParser.parseString(frame.toString(Charsets.UTF_8)).asJsonObject);frame.reset()}
                    else{require(frame.size()<MAX_FRAME);frame.write(b)}
                }
            }
        }catch(_:Exception){}finally{fail(c)}
    }
    private fun receive(c:Child,msg:JsonObject){
        require(msg["version"].asInt==1)
        if(msg["method"]?.asString=="chat.event"){
            require(msg.keySet().all{it in listOf("version","id","method","payload")})
            val v=msg["payload"].asJsonObject;val rid=id(v["requestId"]);val sid=id(v["sessionId"])
            val a=c.active[rid]?:return;if(a.sessionId!=sid)return
            val type=text(v["type"])
            val event=when(type){
                "delta"->fields(v,"requestId","sessionId","type","text").also{require(it["text"].asJsonPrimitive.isString)}
                "usage"->fields(v,"requestId","sessionId","type","inputTokens","outputTokens").also{p->listOf("inputTokens","outputTokens").forEach{k->if(p.has(k))require(p[k].asJsonPrimitive.isNumber&&p[k].asString.toLongOrNull()?.let{it>=0}==true)}}
                "done"->fields(v,"requestId","sessionId","type","reason").also{text(it["reason"],128)}
                "canceled"->fields(v,"requestId","sessionId","type")
                "error"->{
                    fields(v,"requestId","sessionId","type","category","message","retryable")
                    val category=text(v["category"]);require(category in listOf("auth","rate_limit","network","timeout","protocol","provider","runtime"))
                    json("type" to "error","requestId" to rid,"sessionId" to sid,"category" to category,"message" to "Model request failed","retryable" to bool(v["retryable"]))
                }
                else->error("Unknown event")
            }
            if(type in listOf("done","error","canceled")){if(!c.active.remove(rid,a))return}
            a.callback(event)
        }else{
            val mid=id(msg["id"]);c.pending[mid]?.complete(msg)
        }
    }
    private fun fail(c:Child){
        if(!c.ended.compareAndSet(false,true))return
        c.pending.values.forEach{it.completeExceptionally(IOException("Core process stopped"))};c.pending.clear()
        c.active.forEach{(rid,a)->
            if(c.active.remove(rid,a))runCatching{a.callback(json("requestId" to rid,"sessionId" to a.sessionId,"type" to "error","category" to "runtime","message" to "Core process stopped","retryable" to false))}
        }
        runCatching{c.process.outputStream.close()}
        if(c.process.isAlive){c.process.destroy();Thread({if(!c.process.waitFor(2,TimeUnit.SECONDS))c.process.destroyForcibly()},"DevFerry-stop").apply{isDaemon=true;start()}}
    }
    fun isAlive()=child?.process?.isAlive==true
    override fun close(){
        closed.set(true)
        child?.let{c->
            fail(c)
            // Called off EDT: wait before removing the extracted runtime (especially Windows).
            if(c.process.isAlive&&!c.process.waitFor(3,TimeUnit.SECONDS)){
                c.process.destroyForcibly();c.process.waitFor(2,TimeUnit.SECONDS)
            }
        }
    }
}
