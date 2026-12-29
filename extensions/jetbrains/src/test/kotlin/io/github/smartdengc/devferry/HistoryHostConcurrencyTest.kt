package io.github.smartdengc.devferry

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.sun.net.httpserver.HttpServer
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.IOException
import java.net.InetSocketAddress
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class HistoryHostConcurrencyTest {
    @Test fun twoHostsRejectConcurrentGenerationRetainRenameAndNeverResurrectDeletion(){
        val node=System.getProperty("devferry.smoke.node");val entry=System.getProperty("devferry.smoke.entry")
        assumeTrue(node!=null&&entry!=null)
        val root=Files.createTempDirectory("df-history-host-race")
        val responses=ConcurrentHashMap<String,CountDownLatch>()
        val httpExecutor=Executors.newCachedThreadPool()
        val server=HttpServer.create(InetSocketAddress("127.0.0.1",0),0)
        server.executor=httpExecutor
        server.createContext("/"){exchange->
            try{
                val request=JsonParser.parseString(exchange.requestBody.bufferedReader().readText()).asJsonObject
                val prompt=request["messages"].asJsonArray.last().asJsonObject["content"].asString
                val gate=CountDownLatch(1);responses[prompt]=gate
                exchange.responseHeaders.add("Content-Type","text/event-stream");exchange.sendResponseHeaders(200,0)
                exchange.responseBody.write("data: {\"choices\":[{\"delta\":{\"content\":\"answer\"}}]}\n\n".toByteArray());exchange.responseBody.flush()
                if(gate.await(10,TimeUnit.SECONDS))exchange.responseBody.write("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".toByteArray())
            }catch(_:IOException){
                // Closing a fixture host during cleanup can disconnect its stream.
            }finally{exchange.close()}
        };server.start()
        var metadata="[]"
        val profiles=ProfileStore({metadata},{metadata=it},object:SecretAccess{
            override fun get(id:String):String?=null
            override fun put(id:String,value:String){
                error("The loopback fixture should never store a key")
            }
            override fun remove(id:String){
                error("The loopback fixture should never remove a key")
            }
        })
        profiles.save(json("id" to "p","name" to "fixture","protocol" to "openai-chat","baseUrl" to "http://127.0.0.1:${server.address.port}","modelId" to "test","maxOutputTokens" to 20,"timeoutMs" to 8000,"proxyMode" to "direct"),null)
        val history=HistoryStore(root,"project")
        val sid=history.create()["id"].asString
        val eventsA=CopyOnWriteArrayList<JsonObject>();val eventsB=CopyOnWriteArrayList<JsonObject>()
        fun bridge(events:CopyOnWriteArrayList<JsonObject>)=HostBridge(profiles,HistoryStore(root,"project"),CoreProcess({Path.of(node!!)},{Path.of(entry!!)}),{null},{},{events.add(it)})
        val a=bridge(eventsA);val b=bridge(eventsB);val ids=AtomicInteger()
        fun req(host:HostBridge,method:String,payload:JsonObject)=host.handle(json("version" to 1,"id" to ids.incrementAndGet().toString(),"method" to method,"payload" to payload).toString()).get(15,TimeUnit.SECONDS)
        fun start(rid:String,uid:String,prompt:String)=json("requestId" to rid,"userMessageId" to uid,"prompt" to prompt,"sessionId" to sid,"profileId" to "p")
        fun waitFor(events:List<JsonObject>,rid:String,type:String):JsonObject{
            repeat(250){events.firstOrNull{it["requestId"].asString==rid&&it["type"].asString==type}?.let{return it};Thread.sleep(20)}
            error("Missing event $rid $type")
        }
        try{
            assertTrue(req(a,"chat.start",start("r1","u1","first"))["ok"].asBoolean)
            waitFor(eventsA,"r1","delta")
            val blocked=req(b,"chat.start",start("r2","u2","blocked"));assertFalse(blocked["ok"].asBoolean);assertEquals("HISTORY_BUSY",blocked["error"].asString)
            assertFalse(responses.containsKey("blocked"))
            assertTrue(req(b,"chat.rename",json("sessionId" to sid,"title" to "Other window title"))["ok"].asBoolean)
            responses.getValue("first").countDown();waitFor(eventsA,"r1","done")
            val saved=history.load(sid);assertEquals("Other window title",saved["title"].asString)
            assertEquals(listOf("first","answer"),saved["messages"].asJsonArray.map{it.asJsonObject["content"].asString})
            assertTrue(req(b,"chat.start",start("r3","u3","second"))["ok"].asBoolean)
            waitFor(eventsB,"r3","delta")
            assertTrue(req(a,"chat.delete",json("sessionId" to sid))["ok"].asBoolean)
            responses.getValue("second").countDown()
            assertEquals("History changed in another window; reload session",waitFor(eventsB,"r3","error")["message"].asString)
            assertTrue(history.list().isEmpty)
        }finally{
            responses.values.forEach{it.countDown()};a.close();b.close();server.stop(0);httpExecutor.shutdownNow();root.toFile().deleteRecursively()
        }
    }
}
