package io.github.smartdengc.devferry
import org.junit.Test
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

class CoreLifecycleTest {
    private fun node():Path{
        val node=System.getProperty("devferry.smoke.node");assumeTrue(node!=null);return Path.of(node!!)
    }
    @Test fun rejectsWrongHandshakeAndStopsChild(){
        val entry=Files.createTempFile("devferry-handshake-", ".cjs")
        Files.writeString(entry,"""require('node:readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);console.log(JSON.stringify({version:2,id:m.id,type:'ready'}))})""")
        val core=CoreProcess({node()},{entry})
        try{assertTrue(runCatching{core.start(json("requestId" to "r","sessionId" to "s"),{})}.isFailure)}
        finally{core.close();Files.deleteIfExists(entry)}
        repeat(100){if(!core.isAlive())return;Thread.sleep(20)};fail("Invalid child leaked")
    }
    @Test fun handshakeTimeoutStopsUnresponsiveChild(){
        val entry=Files.createTempFile("devferry-timeout-", ".cjs")
        Files.writeString(entry,"process.stdin.resume();setInterval(()=>{},1000)")
        val core=CoreProcess({node()},{entry})
        try{assertTrue(runCatching{core.start(json("requestId" to "r","sessionId" to "s"),{})}.isFailure)}
        finally{core.close();Files.deleteIfExists(entry)}
        repeat(100){if(!core.isAlive())return;Thread.sleep(20)};fail("Unresponsive child leaked")
    }
    @Test fun crashProducesRuntimeErrorAndNextExplicitRequestStartsFreshChild(){
        val entry=Files.createTempFile("devferry-crash-", ".cjs")
        Files.writeString(entry,"""const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',l=>{const m=JSON.parse(l);if(m.type==='hello')console.log(JSON.stringify({version:1,id:m.id,type:'ready'}));else{console.log(JSON.stringify({version:1,id:m.id,ok:true}));setTimeout(()=>process.exit(3),40)}})""")
        val core=CoreProcess({node()},{entry})
        try{
            repeat(2){i->
                val future=CompletableFuture<String>()
                core.start(json("requestId" to "r$i","sessionId" to "s")){future.complete(it["category"].asString)}
                assertEquals("runtime",future.get(3,TimeUnit.SECONDS))
            }
        }finally{core.close();Files.deleteIfExists(entry)}
    }
}
