package io.github.smartdengc.devferry

import org.junit.Assert.*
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

    @Test fun truncatesLineFileAndTotalBudgets() {
        assertEquals("+ a\n... (+2 more lines)", summarizeDiff(null, "a\nb\nc", 1))
        assertEquals("- a\n... (-1 more lines)", summarizeDiff("a\nb", null, 1))
        assertEquals("@@ line 2 @@\n- b\n... (3 more changed lines)", summarizeDiff("a\nb\nc\nz", "a\nB\nC\nz", 2))
        assertEquals("", summarizeDiff("a\nb", "a\nb"))

        var read = 0
        val files = List(MAX_DIFF_FILES + 2) { CommitDiffFile("Added", "file-$it") { read++; "" } }
        val summary = formatCommitDiff(files)
        assertEquals(MAX_DIFF_FILES, read)
        assertTrue(summary.contains("### Added: file-19\n"))
        assertTrue(summary.endsWith("... and 2 more file(s)\n"))

        val huge = listOf(CommitDiffFile("Modified", "large") { "+ " + "x".repeat(MAX_DIFF_CHARS * 2) }) + files
        val truncated = formatCommitDiff(huge)
        assertTrue(truncated.length <= MAX_DIFF_CHARS)
        assertTrue(truncated.contains("... (truncated)"))
        assertTrue(truncated.endsWith("... and 22 more file(s)\n"))
        assertEquals(MAX_DIFF_FILES, read)
    }

    @Test fun cancellationGatesQueuedPartialAndFinalWrites() {
        val request = CommitGeneration()
        val writes = mutableListOf<String>()
        var canceled = false
        val partial = { request.writePartial({ canceled }, { writes.add(it) }) }
        val final = { request.writeFinal({ canceled }, { writes.add(it) }) }
        assertTrue(request.append("partial"))
        partial()
        request.complete()
        canceled = true
        partial()
        final()
        request.cancel()
        assertFalse(request.append("late"))
        assertEquals(listOf("partial"), writes)
    }

    @Test fun successfulAndFailedTerminalEventsGateQueuedDeltas() {
        val writes = mutableListOf<String>()
        val success = CommitGeneration()
        success.append(" final ")
        success.complete()
        success.writePartial({ false }, { writes.add(it) })
        assertNull(success.writeFinal({ false }, { writes.add(it) }))
        success.writeFinal({ false }, { writes.add(it) })

        val failed = CommitGeneration()
        failed.append("failed draft")
        failed.fail("network error")
        failed.writePartial({ false }, { writes.add(it) })
        assertEquals("network error", failed.writeFinal({ false }, { writes.add(it) }))
        assertEquals(listOf("final"), writes)
    }

    @Test fun projectsHaveIndependentRequestsAndOldFinishesCannotReleaseNewOnes() {
        val projectA = CommitGenerations()
        val projectB = CommitGenerations()
        val old = CommitGeneration()
        val next = CommitGeneration()
        assertTrue(projectA.begin(old))
        assertTrue(projectB.begin(CommitGeneration()))
        assertFalse(projectA.begin(next))
        old.cancel()
        projectA.finish(old)
        assertTrue(projectA.begin(next))
        projectA.finish(old)
        assertTrue(projectA.isRunning())
        assertFalse(old.append("stale response"))
    }
}
