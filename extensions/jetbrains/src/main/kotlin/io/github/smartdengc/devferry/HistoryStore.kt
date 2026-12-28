package io.github.smartdengc.devferry

import com.google.gson.*
import java.nio.file.*
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

class DamagedHistory:RuntimeException("Local history is damaged; original preserved")
class HistoryStore(root:Path,projectKey:String){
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
        return json("id" to id(s["id"]),"title" to text(s["title"],100),"messages" to msgs).also{require(bytes(it)<=MAX_SESSION)}
    }
    private fun read():List<JsonObject>{
        if(!Files.exists(file))return emptyList()
        try{
            require(Files.size(file)<=32L*1024*1024)
            val all=array(JsonParser.parseString(Files.readString(file))).map{session(it)}
            require(all.map{it["id"].asString}.distinct().size==all.size)
            return all
        }catch(_:Exception){throw DamagedHistory()}
    }
    private fun write(all:List<JsonObject>){
        val body=gson.toJson(all.map{session(it)});require(body.toByteArray().size<=32*1024*1024)
        Files.createDirectories(file.parent)
        val temp=Files.createTempFile(file.parent,"session-",".tmp")
        try{Files.writeString(temp,body)
            try{Files.move(temp,file,StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING)}
            catch(_:AtomicMoveNotSupportedException){Files.move(temp,file,StandardCopyOption.REPLACE_EXISTING)}
        }finally{Files.deleteIfExists(temp)}
    }
    @Synchronized fun list():JsonArray=JsonArray().apply{read().forEach{add(json("id" to it["id"],"title" to it["title"]))}}
    @Synchronized fun load(sid:String):JsonObject=read().firstOrNull{it["id"].asString==sid}?:error("Unknown session")
    @Synchronized fun save(s:JsonObject):JsonObject{
        val value=session(s);val all=read();write(listOf(value)+all.filter{it["id"]!=value["id"]});return value
    }
    @Synchronized fun create()=save(json("id" to uuid(),"title" to "新会话","messages" to JsonArray()))
    @Synchronized fun rename(sid:String,title:String):JsonObject{
        val all=read();val index=all.indexOfFirst{it["id"].asString==sid};require(index>=0)
        val updated=all[index].deepCopy().apply{addProperty("title",title)}
        val validated=session(updated)
        write(all.mapIndexed{i,s->if(i==index)validated else s})
        return json("id" to validated["id"],"title" to validated["title"])
    }
    @Synchronized fun delete(sid:String){val all=read();require(all.any{it["id"].asString==sid});write(all.filter{it["id"].asString!=sid})}
}
