package io.github.smartdengc.devferry

import com.google.gson.*
import java.nio.file.*
import java.nio.charset.StandardCharsets
import java.nio.channels.FileChannel
import java.nio.channels.OverlappingFileLockException
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Semaphore
import java.util.concurrent.atomic.AtomicBoolean

class DamagedHistory:RuntimeException("Local history is damaged; original preserved")
class HistoryConflict:RuntimeException("History conflict; reload session")
class HistoryBusy:RuntimeException("History is busy; retry after the other window finishes")
class SessionLimit:RuntimeException("Session limit reached")
class HistoryStore(root:Path,projectKey:String){
    companion object {private val processLocks=ConcurrentHashMap<Path,Semaphore>()}
    val file:Path=root.resolve("history-v1").resolve(MessageDigest.getInstance("SHA-256").digest(projectKey.toByteArray(StandardCharsets.UTF_8)).joinToString(""){"%02x".format(it)}+".json")
    private fun message(v:JsonElement):JsonObject{
        val m=fields(v,"id","role","content")
        val role=text(m["role"]);require(role in listOf("user","assistant"))
        require(m["content"].isJsonPrimitive&&m["content"].asJsonPrimitive.isString)
        return json("id" to id(m["id"]),"role" to role,"content" to m["content"].asString)
    }
    private fun session(v:JsonElement):JsonObject{
        val s=fields(v,"id","title","messages")
        val msgs=JsonArray().apply{array(s["messages"]).forEach{add(message(it))}}
        require(msgs.map{it.asJsonObject["id"].asString}.distinct().size==msgs.size())
        return json("id" to id(s["id"]),"title" to text(s["title"],100),"messages" to msgs).also{if(bytes(it)>MAX_SESSION)throw SessionLimit()}
    }
    private fun read():List<JsonObject>{
        try{
            // Stat and read the same inode with a fixed allocation. Atomic writers may
            // replace the path meanwhile; unexpected growth or truncated UTF-8 fails closed.
            return FileChannel.open(file,StandardOpenOption.READ).use{channel->
                val size=channel.size();require(size in 2L..(32L*1024*1024))
                val buffer=ByteBuffer.allocate(size.toInt()+1)
                while(buffer.hasRemaining()){if(channel.read(buffer)<=0)break}
                require(buffer.position().toLong()==size);buffer.flip()
                val raw=StandardCharsets.UTF_8.newDecoder().decode(buffer).toString()
                val all=array(JsonParser.parseString(raw)).map{session(it)}
                require(all.map{it["id"].asString}.distinct().size==all.size)
                all
            }
        }catch(_:NoSuchFileException){return emptyList()}
        catch(_:Exception){throw DamagedHistory()}
    }
    private fun write(all:List<JsonObject>){
        val body=gson.toJson(all.map{session(it)}).toByteArray(StandardCharsets.UTF_8);require(body.size<=32*1024*1024)
        Files.createDirectories(file.parent)
        val temp=Files.createTempFile(file.parent,"session-",".tmp")
        try{
            FileChannel.open(temp,StandardOpenOption.WRITE).use{channel->
                val buffer=ByteBuffer.wrap(body)
                while(buffer.hasRemaining())channel.write(buffer)
                channel.force(true)
            }
            // No non-atomic overwrite fallback: if this filesystem cannot safely replace
            // the file, the original history stays intact and the request fails closed.
            Files.move(temp,file,StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING)
        }finally{runCatching{Files.deleteIfExists(temp)}}
    }
    /** Stable lock files are never removed. OS locks disappear automatically on process death,
     * and a process-local semaphore guards multiple channels in the same JVM. */
    private fun lock(path:Path,waitMs:Long):AutoCloseable{
        Files.createDirectories(path.parent)
        val canonical=path.parent.toRealPath().resolve(path.fileName)
        val local=processLocks.computeIfAbsent(canonical){Semaphore(1,true)}
        val deadline=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(waitMs)
        if(!local.tryAcquire(waitMs,TimeUnit.MILLISECONDS))throw HistoryBusy()
        var channel:FileChannel?=null
        try{
            // Serialize same-JVM channels too: on some OSes closing a second channel
            // could release an existing OS lock held by this JVM on the same file.
            val opened=FileChannel.open(canonical,StandardOpenOption.CREATE,StandardOpenOption.WRITE)
            channel=opened
            while(true){
                val held=try{opened.tryLock()}catch(_:OverlappingFileLockException){null}
                if(held!=null){
                    val released=AtomicBoolean()
                    return AutoCloseable{
                        if(released.compareAndSet(false,true)){
                            runCatching{held.release()};runCatching{opened.close()};local.release()
                        }
                    }
                }
                if(System.nanoTime()>=deadline)throw HistoryBusy()
                Thread.sleep(15)
            }
        }catch(e:Exception){runCatching{channel?.close()};local.release();throw e}
    }
    private fun <T> mutate(operation:(List<JsonObject>)->T):T=lock(file.resolveSibling(file.fileName.toString()+".lock"),4000).use{operation(read())}
    fun reserveGeneration(sid:String):AutoCloseable{
        val valid=id(JsonPrimitive(sid))
        return lock(file.resolveSibling(file.fileName.toString()+".$valid.generation.lock"),200)
    }
    fun list():JsonArray=JsonArray().apply{read().forEach{add(json("id" to it["id"],"title" to it["title"]))}}
    fun load(sid:String):JsonObject=read().firstOrNull{it["id"].asString==sid}?:error("Unknown session")
    fun create():JsonObject=mutate{all->
        val value=session(json("id" to uuid(),"title" to "新会话","messages" to JsonArray()))
        write(listOf(value)+all);value
    }
    fun commitMessages(sid:String,expected:JsonArray,next:JsonArray,autoTitle:String?=null):JsonObject=mutate{all->
        val current=all.firstOrNull{it["id"].asString==sid}?:throw HistoryConflict()
        if(current["messages"].asJsonArray!=expected)throw HistoryConflict()
        val title=if(expected.size()==0&&current["title"].asString=="新会话"&&autoTitle!=null)autoTitle else current["title"].asString
        val updated=session(json("id" to sid,"title" to title,"messages" to next))
        write(listOf(updated)+all.filter{it["id"].asString!=sid});updated
    }
    fun rename(sid:String,title:String):JsonObject=mutate{all->
        val index=all.indexOfFirst{it["id"].asString==sid};if(index<0)throw HistoryConflict()
        val updated=all[index].deepCopy().apply{addProperty("title",title)}
        val validated=session(updated)
        write(all.mapIndexed{i,s->if(i==index)validated else s})
        json("id" to validated["id"],"title" to validated["title"])
    }
    fun delete(sid:String)=mutate{all->
        if(all.none{it["id"].asString==sid})throw HistoryConflict()
        write(all.filter{it["id"].asString!=sid})
    }
}
