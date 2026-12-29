package io.github.smartdengc.devferry

import org.junit.Assert.*
import org.junit.Test

class InlineEditTest {
    private fun edit(raw: String, reason: String = "stop", language: String = "Kotlin") =
        extractCodeReplacement(raw, InlineMode.EDIT, reason, language)

    @Test fun canceledStartNeverResolvesNodeOrEntry() {
        val requests = InlineEditRequests()
        val pending = InlineEditRequest()
        assertTrue(requests.begin(pending))
        assertNull(requests.cancel())
        CoreProcess({ fail("Node lookup"); error("unreachable") }, { fail("Entry lookup"); error("unreachable") }).use { core ->
            val payload = json("requestId" to pending.id, "sessionId" to pending.sessionId)
            assertFalse(core.start(payload, { requests.isCurrent(pending) }) { fail("Unexpected event") })
            assertFalse(core.isAlive())
        }
    }

    @Test fun lateCancelTargetsOriginalConnectionAndStaleTerminalsCannotClearNewRequest() {
        val requests = InlineEditRequests()
        val old = InlineEditRequest()
        val next = InlineEditRequest()
        val canceled = mutableListOf<String>()
        assertTrue(requests.begin(old))
        assertNull(requests.cancel())
        assertTrue(requests.begin(next))
        old.connected { canceled.add(old.id) }
        assertFalse(requests.finish(old))
        assertTrue(requests.isCurrent(next))
        next.connected { canceled.add(next.id) }
        requests.cancel()?.invoke()
        assertEquals(listOf(old.id, next.id), canceled)
        assertFalse(requests.finish(next))
    }

    @Test fun rejectsUnfencedTextAndProseAroundCode() {
        assertTrue(edit("  raw\n") is InlineReplacement.Unavailable)
        assertTrue(edit("Explanation\r\n```kotlin\r\n  val x = 1\r\n```\r\nMore prose") is InlineReplacement.Unavailable)
        assertTrue(edit("```kotlin\nval x = 1\n```\nMore prose") is InlineReplacement.Unavailable)
        assertTrue(edit("Explanation\n```kotlin\nval x = 1\n```") is InlineReplacement.Unavailable)
    }

    @Test fun extractsOnlyOneCompleteBlockAndPreservesCodeWhitespace() {
        assertEquals(InlineReplacement.Text("  val x = 1"), edit("\r\n```kotlin\r\n  val x = 1\r\n```\r\n"))
        assertEquals(InlineReplacement.Text("```\ninside"), edit("````md\n```\ninside\n````", language="Markdown"))
        assertEquals(InlineReplacement.Unavailable.MULTIPLE_BLOCKS, edit("```\na\n```\n\n~~~kotlin\nb\n~~~"))
        assertEquals(InlineReplacement.Unavailable.UNCLOSED_BLOCK, edit("```kotlin\npartial"))
        assertEquals(InlineReplacement.Unavailable.EMPTY, edit("```\n```"))
    }

    @Test fun askNeverOffersReplacementEvenWhenAnswerIsOnlyCode() {
        assertEquals(InlineMode.ASK, InlineEditRequest().mode)
        assertEquals(InlineReplacement.Unavailable.ASK_MODE,
            extractCodeReplacement("```kotlin\nval x = 1\n```", InlineMode.ASK, "stop", "Kotlin"))
    }

    @Test fun aClosedFenceFromAnIncompleteOrUnrecognizedTerminalIsNotApplicable() {
        for (reason in listOf("length", "tool_calls", "content_filter", "other", "")) {
            assertEquals(InlineReplacement.Unavailable.INCOMPLETE, edit("```kotlin\nval x = 1\n```", reason))
        }
    }

    @Test fun rejectsPatchOrWrongLanguageButAcceptsMatchingAliasesAndUnlabelledCode() {
        for (label in listOf("diff", "patch", "python", "kotlin extra-directive")) {
            assertEquals(InlineReplacement.Unavailable.WRONG_LANGUAGE, edit("```$label\nval x = 1\n```"))
        }
        assertTrue(edit("```\n--- a/x.kt\n+++ b/x.kt\n@@ -1 +1 @@\n-old\n+new\n```") is InlineReplacement.Unavailable)
        assertTrue(edit("```\n@@ -1 +1 @@\n-old\n+new\n```") is InlineReplacement.Unavailable)
        assertTrue(edit("```\n*** Begin Patch\n*** Update File: x.kt\n*** End Patch\n```") is InlineReplacement.Unavailable)
        assertEquals(InlineReplacement.Text("x"), edit("```kt\nx\n```"))
        assertEquals(InlineReplacement.Text("x"), edit("~~~\nx\n~~~"))
    }

    @Test fun replacementNeedsFreshPreviewBeforeApplyAndDiscardedResultCannotBeApplied() {
        val approval = InlineEditApproval()
        approval.stage(edit("```\n  new code\n```"))
        assertTrue(approval.hasCandidate)
        assertNull(approval.approvedText())
        assertEquals("  new code", approval.preview())
        assertEquals("  new code", approval.approvedText())
        assertEquals("  new code", approval.consume())
        assertNull(approval.consume())
        approval.stage(edit("```\nnext\n```"))
        assertNull(approval.approvedText())
        assertEquals("next", approval.preview())
        approval.stage(InlineReplacement.Unavailable.INCOMPLETE)
        assertFalse(approval.hasCandidate)
        assertNull(approval.preview())
        assertNull(approval.approvedText())
        approval.stage(edit("```\nx\n```"))
        approval.preview()
        approval.reset()
        assertNull(approval.approvedText())
    }

    @Test fun requiresOriginalSelectionAtCurrentRangeAndAZeroWidthInsertion() {
        assertTrue(matchesInlineSelection("+abcdef", 3, 5, "cd"))
        assertFalse(matchesInlineSelection("+abXXef", 3, 5, "cd"))
        assertFalse(matchesInlineSelection("+abcdef", 3, 99, "cd"))
        assertTrue(matchesInlineSelection("+abcdef", 3, 3, ""))
        assertFalse(matchesInlineSelection("+abcdef", 3, 4, ""))
        assertTrue(matchesInlineTarget("+abcdef", 3, 5, "cd", 1, 2))
        assertFalse(matchesInlineTarget("+abXXef", 3, 5, "cd", 1, 2))
        assertTrue(matchesInlineTarget("+abcdef", 3, 3, "", 1, 1))
        assertFalse(matchesInlineTarget("+abcdef", 3, 3, "", 1, 2))
    }
}
