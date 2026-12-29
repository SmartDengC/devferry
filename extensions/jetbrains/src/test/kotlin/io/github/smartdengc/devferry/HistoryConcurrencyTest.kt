package io.github.smartdengc.devferry

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import org.junit.Assert.*
import org.junit.Test
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class HistoryConcurrencyTest {
    private fun messages(vararg values:JsonObject)=JsonArray().apply{values.forEach{add(it)}}
    private fun user(id:String)=json("id" to id,"role" to "user","content" to id)
    private fun assistant(id:String)=json("id" to id,"role" to "assistant","content" to id)
    private fun <T> concurrent(count:Int,action:(Int)->T):List<Result<T>>{
        val pool=Executors.newFixedThreadPool(count)
        val ready=CountDownLatch(count);val go=CountDownLatch(1)
        try{
            val jobs=(0 until count).map{i->pool.submit<Result<T>>{ready.countDown();go.await();runCatching{action(i)}}}
            assertTrue(ready.await(10,TimeUnit.SECONDS));go.countDown()
            return jobs.map{it.get(15,TimeUnit.SECONDS)}
        }finally{pool.shutdownNow()}
    }
    @Test fun concurrentIndependentStoresDoNotLoseCreates(){
        val root=Files.createTempDirectory("df-history-race");try{
            val created=concurrent(12){HistoryStore(root,"project").create()}.map{it.getOrThrow()["id"].asString}.toSet()
            val actual=HistoryStore(root,"project").list().map{it.asJsonObject["id"].asString}.toSet()
            assertEquals(created,actual)
        }finally{root.toFile().deleteRecursively()}
    }
    @Test fun perSessionGenerationLeaseIsExclusiveAndReleasedForRetry(){
        val root=Files.createTempDirectory("df-history-race");try{
            val a=HistoryStore(root,"project");val b=HistoryStore(root,"project");val sid=a.create()["id"].asString;val other=b.create()["id"].asString
            a.reserveGeneration(sid).use{
                assertTrue(runCatching{b.reserveGeneration(sid)}.exceptionOrNull() is HistoryBusy)
                b.reserveGeneration(other).use{}
                b.rename(sid,"renamed while streaming")
            }
            b.reserveGeneration(sid).use{}
            assertEquals("renamed while streaming",a.load(sid)["title"].asString)
        }finally{root.toFile().deleteRecursively()}
    }
    @Test fun generationLeaseRespectsAnActualOtherJvmAndReleasesOnProcessDeath(){
        val root=Files.createTempDirectory("df-history-race");try{
            val a=HistoryStore(root,"project");val sid=a.create()["id"].asString
            val lock=a.file.resolveSibling(a.file.fileName.toString()+".$sid.generation.lock")
            val source=root.resolve("LeaseHolder.java")
            Files.writeString(source,"""
                import java.nio.channels.FileChannel;
                import java.nio.file.*;
                class LeaseHolder {
                    public static void main(String[] args) throws Exception {
                        try(var ch=FileChannel.open(Path.of(args[0]),StandardOpenOption.CREATE,StandardOpenOption.WRITE);var held=ch.lock()){
                            System.out.println("locked"); System.out.flush(); System.in.read();
                        }
                    }
                }
            """.trimIndent())
            val bin=Path.of(System.getProperty("java.home"),"bin",if(System.getProperty("os.name").startsWith("Windows"))"java.exe" else "java")
            val child=ProcessBuilder(bin.toString(),source.toString(),lock.toString()).redirectErrorStream(true).start()
            try{
                assertEquals("locked",child.inputStream.bufferedReader().readLine())
                assertTrue(runCatching{a.reserveGeneration(sid)}.exceptionOrNull() is HistoryBusy)
            }finally{child.destroyForcibly();assertTrue(child.waitFor(10,TimeUnit.SECONDS))}
            a.reserveGeneration(sid).use{}
        }finally{root.toFile().deleteRecursively()}
    }
    @Test fun concurrentRenameAndAppendPreserveBoth(){
        val root=Files.createTempDirectory("df-history-race");try{
            val a=HistoryStore(root,"project");val b=HistoryStore(root,"project");val s=a.create();val sid=s["id"].asString
            concurrent(2){if(it==0)a.rename(sid,"My title")else b.commitMessages(sid,messages(),messages(user("u1")),"auto title")}.forEach{it.getOrThrow()}
            assertEquals("My title",a.load(sid)["title"].asString)
            assertEquals(messages(user("u1")),b.load(sid)["messages"])
            concurrent(2){if(it==0)b.commitMessages(sid,messages(user("u1")),messages(user("u1"),assistant("a1")))else a.rename(sid,"Second title")}.forEach{it.getOrThrow()}
            assertEquals("Second title",b.load(sid)["title"].asString)
            assertEquals(messages(user("u1"),assistant("a1")),a.load(sid)["messages"])
        }finally{root.toFile().deleteRecursively()}
    }
    @Test fun oneConcurrentMessageUpdateWinsAndStaleCompletionCannotResurrect(){
        val root=Files.createTempDirectory("df-history-race");try{
            val a=HistoryStore(root,"project");val b=HistoryStore(root,"project");val sid=a.create()["id"].asString
            val outcomes=concurrent(2){HistoryStore(root,"project").commitMessages(sid,messages(),messages(user("u$it")))}
            assertEquals(1,outcomes.count{it.isSuccess});assertEquals(1,outcomes.count{it.isFailure})
            val winner=outcomes.first{it.isSuccess}.getOrThrow();assertEquals(winner,b.load(sid))
            val previous=winner["messages"].asJsonArray;val next=previous.deepCopy().apply{add(assistant("answer"))}
            b.delete(sid)
            assertTrue(runCatching{a.commitMessages(sid,previous,next)}.exceptionOrNull() is HistoryConflict)
            assertTrue(a.list().isEmpty)
        }finally{root.toFile().deleteRecursively()}
    }
    @Test fun oversizedSessionAndInvalidUtf8NeverReplaceCommittedHistory(){
        val root=Files.createTempDirectory("df-history-race");try{
            val a=HistoryStore(root,"project");val s=a.create();val sid=s["id"].asString
            val oversized=json("id" to "big","role" to "user","content" to "x".repeat(MAX_SESSION))
            assertTrue(runCatching{a.commitMessages(sid,messages(),messages(oversized))}.exceptionOrNull() is SessionLimit)
            assertEquals(s,a.load(sid))
            val invalid=byteArrayOf(0x5b,0xff.toByte(),0x5d);Files.write(a.file,invalid)
            assertTrue(runCatching{a.create()}.exceptionOrNull() is DamagedHistory)
            assertArrayEquals(invalid,Files.readAllBytes(a.file))
        }finally{root.toFile().deleteRecursively()}
    }
    @Test fun v1DataRetainedAndCorruptionNeverReplaced(){
        val root=Files.createTempDirectory("df-history-race");try{
            val a=HistoryStore(root,"project");val s=a.create();val sid=s["id"].asString
            val stored=s.deepCopy().apply{addProperty("title","旧对话");add("messages",messages(user("u1"),json("id" to "a1","role" to "assistant","content" to "你好\n```java\nint x=1;\n```")))}
            Files.writeString(a.file,gson.toJson(listOf(stored)))
            val b=HistoryStore(root,"project");assertEquals(stored,b.load(sid));b.rename(sid,"new title")
            assertEquals(stored["messages"],a.load(sid)["messages"])
            Files.writeString(a.file,"broken legacy history")
            assertTrue(runCatching{b.create()}.exceptionOrNull() is DamagedHistory)
            assertEquals("broken legacy history",Files.readString(a.file))
        }finally{root.toFile().deleteRecursively()}
    }
}
