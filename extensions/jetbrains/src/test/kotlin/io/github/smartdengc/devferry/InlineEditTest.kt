package io.github.smartdengc.devferry

import org.junit.Assert.*
import org.junit.Test

class InlineEditTest {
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

    @Test fun extractsOnlyOneCompleteBlockAndPreservesRawTextWhitespace() {
        assertEquals(InlineReplacement.Text("  raw\n"), extractCodeReplacement("  raw\n"))
        assertEquals(InlineReplacement.Text("  val x = 1"), extractCodeReplacement("Explanation\r\n```kotlin\r\n  val x = 1\r\n```\r\nMore prose"))
        assertEquals(InlineReplacement.Text("```\ninside"), extractCodeReplacement("````md\n```\ninside\n````"))
        assertEquals(InlineReplacement.Unavailable.MULTIPLE_BLOCKS, extractCodeReplacement("```\na\n```\n\n~~~js\nb\n~~~"))
        assertEquals(InlineReplacement.Unavailable.UNCLOSED_BLOCK, extractCodeReplacement("```kotlin\npartial"))
        assertEquals(InlineReplacement.Unavailable.EMPTY, extractCodeReplacement("```\n```"))
    }

    @Test fun requiresOriginalSelectionAtCurrentRangeAndAZeroWidthInsertion() {
        assertTrue(matchesInlineSelection("+abcdef", 3, 5, "cd"))
        assertFalse(matchesInlineSelection("+abXXef", 3, 5, "cd"))
        assertFalse(matchesInlineSelection("+abcdef", 3, 99, "cd"))
        assertTrue(matchesInlineSelection("+abcdef", 3, 3, ""))
        assertFalse(matchesInlineSelection("+abcdef", 3, 4, ""))
    }
}
