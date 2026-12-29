package io.github.smartdengc.devferry

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GenerateCommitMessageTest {
    @Test fun cleansCodeFenceFromCommitMessage() {
        val raw = "```text\n- 新增参数校验\n- 更新调用处\n```"
        assertEquals("- 新增参数校验\n- 更新调用处", cleanCommitMessage(raw))
    }

    @Test fun summarizesModifiedAddedAndDeletedContent() {
        val mod = summarizeDiff("a\nb\nc", "a\nB\nc")
        assertTrue(mod.contains("@@ line 2 @@"))
        assertTrue(mod.contains("- b"))
        assertTrue(mod.contains("+ B"))

        val added = summarizeDiff(null, "x\ny")
        assertTrue(added.contains("+ x"))
        assertTrue(added.contains("+ y"))

        val deleted = summarizeDiff("x", null)
        assertTrue(deleted.contains("- x"))
    }
}
