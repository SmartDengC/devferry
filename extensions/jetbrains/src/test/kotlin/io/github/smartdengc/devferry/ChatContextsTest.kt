package io.github.smartdengc.devferry

import com.google.gson.JsonArray
import org.junit.Assert.*
import org.junit.Test

class ChatContextsTest {
    private fun item(path:String,text:String="class Example {}")=json("path" to path,"text" to text,"language" to "JAVA")
    @Test fun snapshotsAreDeduplicatedAndExact() {
        val drafts=ChatContexts()
        val a=item("src/A.java");val b=item("src/B.java")
        val first=drafts.attach("s",listOf(a,b,a))
        assertEquals(2,first.size())
        assertTrue(runCatching{drafts.content("other",first,"q")}.isFailure)
        val forged=first.deepCopy().apply{set(0,item("src/A.java","forged"))}
        assertTrue(runCatching{drafts.content("s",forged,"q")}.isFailure)
        val one=drafts.detach("s",a)
        assertTrue(runCatching{drafts.content("s",first,"q")}.isFailure)
        val content=drafts.content("s",one,"q")
        assertTrue(content.contains("src/B.java"));assertFalse(content.contains("src/A.java"))
        drafts.clear()
        assertFalse(drafts.has("s"))
        assertTrue(runCatching{drafts.content("s",one,"q")}.isFailure)
    }
    @Test fun rejectsOverflowWithoutDiscardingPreviousSnapshots() {
        val drafts=ChatContexts();val first=drafts.attach("s",listOf(item("A.java")))
        assertTrue(runCatching{drafts.attach("s",(1..8).map{item("$it.java")})}.exceptionOrNull() is ContextLimit)
        assertTrue(runCatching{drafts.attach("s",listOf(item("B.java","中".repeat(50000))))}.exceptionOrNull() is ContextLimit)
        assertEquals(first,drafts.attach("s",emptyList()))
        assertEquals(0,drafts.attach("next",emptyList()).size())
        assertFalse(drafts.has("s"))
    }
}
