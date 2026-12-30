package io.github.smartdengc.devferry

import com.google.gson.*
import java.net.URI

interface SecretAccess {fun get(id:String):String?;fun put(id:String,value:String);fun remove(id:String)}
internal class InsecureProviderException : IllegalArgumentException()
private fun requireSecureKey(profile:JsonObject,key:String?) {
    val allowed = profile["allowInsecureHttpKey"]?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean == true
    if(!key.isNullOrEmpty()&&!URI(profile["baseUrl"].asString).scheme.equals("https",ignoreCase=true)&&!allowed) {
        throw InsecureProviderException()
    }
}
/** Validate public metadata independently of workspace files; Core revalidates before network. */
internal fun validateProfile(input:JsonElement?):JsonObject {
    val p=fields(input,"id","name","protocol","baseUrl","modelId","maxOutputTokens","timeoutMs","proxyMode","proxyUrl","allowInsecureHttpKey")
    fun clean(v:JsonElement?,limit:Int):String=text(v,limit).trim().also{require(it.none{c->c.code<32||c.code==127})}
    val protocol=clean(p["protocol"],128);require(protocol in listOf("openai-chat","anthropic-messages"))
    val base=clean(p["baseUrl"],2048)
    val uri=URI(base);require(uri.host!=null&&uri.userInfo==null&&uri.rawQuery==null&&uri.rawFragment==null)
    require(uri.scheme.equals("https",ignoreCase=true)||uri.scheme.equals("http",ignoreCase=true))
    val path=(uri.rawPath?:"").trimEnd('/')
    require(!Regex("%2f|%5c|/(chat/completions|messages)$",RegexOption.IGNORE_CASE).containsMatchIn(path))
    val mode=clean(p["proxyMode"],128);require(mode in listOf("direct","explicit"))
    val result=json("id" to id(p["id"]),"name" to clean(p["name"],512),"protocol" to protocol,
        "baseUrl" to base.trimEnd('/'),"modelId" to clean(p["modelId"],512),
        "maxOutputTokens" to integer(p["maxOutputTokens"],1_000_000),"timeoutMs" to integer(p["timeoutMs"],3_600_000),"proxyMode" to mode)
    if(mode=="explicit"){
        val proxy=URI(clean(p["proxyUrl"],2048))
        require(proxy.scheme=="http"&&proxy.host!=null&&proxy.userInfo==null&&proxy.rawQuery==null&&proxy.rawFragment==null&&proxy.path in listOf("","/"))
        result.addProperty("proxyUrl",proxy.toString().trimEnd('/'))
    }else require(!p.has("proxyUrl")||p["proxyUrl"].asString.isEmpty())
    if(p.has("allowInsecureHttpKey")){
        val flag=p["allowInsecureHttpKey"]
        require(flag.isJsonPrimitive&&flag.asJsonPrimitive.isBoolean)
        if(flag.asBoolean)result.addProperty("allowInsecureHttpKey",true)
    }
    return result
}
class ProfileStore(private val getMetadata:()->String,private val putMetadata:(String)->Unit,private val secrets:SecretAccess) {
    private fun all():List<JsonObject> = array(JsonParser.parseString(getMetadata())).map{validateProfile(it)}.also{
        require(it.size<=100&&it.map{p->p["id"].asString}.distinct().size==it.size)
    }
    private fun public(p:JsonObject)=p.deepCopy().apply{addProperty("hasKey",!secrets.get(p["id"].asString).isNullOrEmpty())}
    private fun write(values:List<JsonObject>)=putMetadata(gson.toJson(values))
    @Synchronized fun list():JsonArray=JsonArray().apply{all().forEach{add(public(it))}}
    @Synchronized fun get(profileId:String):Pair<JsonObject,String>{
        val p=all().firstOrNull{it["id"].asString==profileId}?:error("Unknown provider")
        val key=secrets.get(profileId).orEmpty()
        requireSecureKey(p,key)
        return p to key
    }
    @Synchronized fun save(input:JsonElement?,key:String?):JsonObject {
        val p=validateProfile(input);val pid=p["id"].asString
        require(key==null||(key.isNotBlank()&&key.length<=8192&&key.none{it.code<32||it.code==127}))
        val all=all();val old=all.firstOrNull{it["id"].asString==pid};require(old!=null||all.size<100)
        val previous=old?.let{secrets.get(pid)}
        requireSecureKey(p,key?:previous)
        if(previous!=null&&key==null)require(listOf("baseUrl","protocol","proxyMode","proxyUrl").all{old[it]==p[it]})
        if(key!=null)secrets.put(pid,key)
        try{write(if(old==null)all+p else all.map{if(it["id"].asString==pid)p else it})}
        catch(e:Exception){if(key!=null){if(previous!=null)secrets.put(pid,previous) else secrets.remove(pid)};throw e}
        return public(p)
    }
    @Synchronized fun delete(pid:String){
        val all=all();require(all.any{it["id"].asString==pid});secrets.remove(pid);write(all.filter{it["id"].asString!=pid})
    }
}

internal fun ProfileStore.availableProfiles(): List<JsonObject> =
    list().map { it.asJsonObject }.filterNot {
        bool(it["hasKey"]) &&
            it["baseUrl"].asString.startsWith("http:", ignoreCase = true) &&
            !bool(it["allowInsecureHttpKey"])
    }
