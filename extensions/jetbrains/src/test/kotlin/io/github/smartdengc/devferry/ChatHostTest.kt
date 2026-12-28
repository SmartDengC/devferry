package io.github.smartdengc.devferry
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.sun.net.httpserver.HttpServer
import org.junit.Assert.*
import org.junit.Test
import org.junit.Assume.assumeTrue
import java.net.InetSocketAddress
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class ChatHostTest {
    private fun profile(url:String="https://example.test/v1")=json("id" to "p","name" to "fixture","protocol" to "openai-chat","baseUrl" to url,"modelId" to "fixture","maxOutputTokens" to 20,"timeoutMs" to 3000,"proxyMode" to "direct")
    private class Fixture {
        var metadata="[]"
        val keys=mutableMapOf<String,String>()
        val profiles=ProfileStore({metadata},{metadata=it},object:SecretAccess{
            override fun get(id:String)=keys[id]
            override fun put(id:String,value:String){keys[id]=value}
            override fun remove(id:String){keys.remove(id)}
        })
        val root=Files.createTempDirectory("devferry-test")
        val history=HistoryStore(root, "project-a")
    }
    @Test fun profilesNeverReturnOrPersistKeyAndEndpointChangeRequiresReentry() {
        val f=Fixture()
        val saved=f.profiles.save(profile(),"fixture-secret")
        assertTrue(saved["hasKey"].asBoolean)
        assertFalse(saved.toString().contains("fixture-secret"))
        assertFalse(f.metadata.contains("fixture-secret"))
        assertEquals("fixture-secret",f.profiles.get("p").second)
        assertTrue(runCatching{f.profiles.save(profile("https://other.test"),null)}.isFailure)
        f.profiles.save(profile(),"rotated")
        assertEquals("rotated",f.keys["p"])
        f.profiles.delete("p")
        assertTrue(f.keys.isEmpty());assertEquals(0,f.profiles.list().size())
    }
    @Test fun allowsKeylessHttpAndBlocksExistingOrNewAuthenticatedHttpProfiles() {
        val f=Fixture()
        val url="http://gateway.example:15000/api/v1"
        val saved=f.profiles.save(profile("$url/"),null)
        assertEquals(url,saved["baseUrl"].asString)
        assertFalse(saved["hasKey"].asBoolean)
        assertEquals(saved,f.profiles.list()[0])
        assertEquals("",f.profiles.get("p").second)
        assertTrue(runCatching{f.profiles.save(profile("http://127.0.0.1:1"),"fixture-key")}.exceptionOrNull() is InsecureProviderException)
        assertTrue(f.keys.isEmpty())
        f.keys["p"]="older-secure-key"
        assertTrue(runCatching{f.profiles.get("p")}.exceptionOrNull() is InsecureProviderException)
        assertEquals("older-secure-key",f.keys["p"])
    }
    @Test fun providerMetadataWriteThroughSurvivesNewServiceInstance(){
        val root=Files.createTempDirectory("devferry-provider")
        val first=LocalMetadata(root)
        first.writeProfiles("[{\"id\":\"fixture\"}]")
        first.writeNode("/example/node")
        assertEquals("[{\"id\":\"fixture\"}]",LocalMetadata(root).readProfiles())
        assertEquals("/example/node",LocalMetadata(root).readNode())
    }
    @Test fun historyIsProjectScopedAndCorruptionIsPreserved() {
        val f=Fixture();val s=f.history.create()
        assertEquals(s,HistoryStore(f.root,"project-a").load(s["id"].asString))
        assertTrue(HistoryStore(f.root,"project-b").list().isEmpty())
        Files.writeString(f.history.file,"oops")
        assertTrue(runCatching{f.history.list()}.isFailure);assertEquals("oops",Files.readString(f.history.file))
    }
    @Test fun actualChildLifecycleAndHostStreamingCancelSelectionAndRegenerate() {
        val node=System.getProperty("devferry.smoke.node");val entry=System.getProperty("devferry.smoke.entry")
        assumeTrue(node!=null&&entry!=null)
        val f=Fixture();val requests=CopyOnWriteArrayList<JsonObject>();var slow=false
        val server=HttpServer.create(InetSocketAddress("127.0.0.1",0),0)
        server.createContext("/"){exchange->
            requests.add(JsonParser.parseString(exchange.requestBody.bufferedReader().readText()).asJsonObject)
            exchange.responseHeaders.add("Content-Type","text/event-stream");exchange.sendResponseHeaders(200,0)
            val output=exchange.responseBody
            try{
                if(exchange.requestURI.path.endsWith("messages")){
                    output.write(("event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"你好\"}}\n\n"+
                        "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n").toByteArray())
                }else{
                    output.write("data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n\n".toByteArray());output.flush()
                    if(slow)Thread.sleep(1500)
                    output.write("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".toByteArray())
                }
            }catch(_:Exception){}finally{exchange.close()}
        };server.start()
        val events=CopyOnWriteArrayList<JsonObject>()
        val core=CoreProcess({Path.of(node!!)},{Path.of(entry!!)})
        val selected=json("path" to "test.kt","text" to "val x=1","language" to "kotlin")
        val inbox=ChatSelectionInbox()
        val bridge=HostBridge(f.profiles,f.history,core,{null},{}, {events.add(it)},inbox::take)
        val n=AtomicInteger()
        fun req(method:String,payload:JsonObject=JsonObject(),id:String=n.incrementAndGet().toString())=bridge.handle(json("version" to 1,"id" to id,"method" to method,"payload" to payload).toString()).get(10,TimeUnit.SECONDS)
        fun ok(method:String,p:JsonObject=JsonObject())=req(method,p).also{assertTrue(method,it["ok"].asBoolean)}.get("result")
        fun waitFor(r:String,t:String){repeat(250){if(events.any{it["requestId"].asString==r&&it["type"].asString==t})return;Thread.sleep(20)};fail("Missing "+r+" "+t)}
        try {
            val url="http://127.0.0.1:"+server.address.port
            ok("settings.save",json("profile" to profile(url)))
            val anth=profile(url).apply{addProperty("id","p2");addProperty("protocol","anthropic-messages")}
            ok("settings.save",json("profile" to anth))
            val sid=ok("chat.new").asJsonObject["id"].asString
            ok("chat.rename",json("sessionId" to sid,"title" to "Pinned title"))
            val start=json("requestId" to "r1","sessionId" to sid,"profileId" to "p","userMessageId" to "u","prompt" to "question","selection" to selected)
            assertFalse(req("chat.start",start)["ok"].asBoolean)
            val shortcut=json("source" to "shortcut")
            inbox.offer(selected)
            assertEquals(selected,ok("context.getSelection",shortcut))
            assertTrue(ok("context.getSelection",shortcut).isJsonNull)
            ok("chat.start",start);waitFor("r1","done")
            assertEquals("Pinned title",f.history.load(sid)["title"].asString)
            assertTrue(requests[0]["messages"].asJsonArray[0].asJsonObject["content"].asString.contains("val x=1"))
            ok("chat.regenerate",json("requestId" to "r2","sessionId" to sid,"profileId" to "p2"));waitFor("r2","done")
            assertEquals(2,f.history.load(sid)["messages"].asJsonArray.size())
            slow=true;ok("chat.start",json("requestId" to "r3","sessionId" to sid,"profileId" to "p","userMessageId" to "u2","prompt" to "cancel"))
            waitFor("r3","delta");ok("chat.cancel",json("sessionId" to sid,"requestId" to "r3"));waitFor("r3","canceled")
            assertEquals(3,f.history.load(sid)["messages"].asJsonArray.size())
            assertFalse(req("shell.exec")["ok"].asBoolean)
            assertFalse(req("settings.list",json("extra" to true))["ok"].asBoolean)
            assertTrue(req("settings.list",JsonObject(),"same")["ok"].asBoolean)
            assertFalse(req("settings.list",JsonObject(),"same")["ok"].asBoolean)
            assertTrue(core.isAlive())
        }finally{bridge.close();server.stop(0)}
        repeat(100){if(!core.isAlive())return;Thread.sleep(20)};fail("Node child leaked")
    }
    @Test fun invalidRuntimeDoesNotSpawn() {
        val c=CoreProcess({Path.of("/missing/node")},{Path.of("/missing/core.js")})
        assertTrue(runCatching{c.start(json(),{})}.isFailure);assertFalse(c.isAlive());c.close()
    }
}
