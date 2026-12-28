package io.github.smartdengc.devferry

import java.util.concurrent.atomic.AtomicReference

internal class InlineEditRequest(val id: String = uuid(), val sessionId: String = uuid()) {
    private val connection = AtomicReference<(() -> Unit)?>(null)

    // The first side to arrive records its state. If cancel arrives first, the
    // worker stops the exact request as soon as its start has been acknowledged.
    fun connected(cancel: () -> Unit) {
        if (!connection.compareAndSet(null, cancel)) cancel()
    }

    fun cancel(): (() -> Unit)? = connection.getAndSet(canceled)?.takeUnless { it === canceled }

    private companion object {
        val canceled: () -> Unit = {}
    }
}

internal class InlineEditRequests {
    private val active = AtomicReference<InlineEditRequest?>(null)

    fun begin(request: InlineEditRequest) = active.compareAndSet(null, request)
    fun isCurrent(request: InlineEditRequest) = active.get() === request
    fun finish(request: InlineEditRequest) = active.compareAndSet(request, null)
    fun cancel(): (() -> Unit)? = active.getAndSet(null)?.cancel()
}

internal sealed interface InlineReplacement {
    data class Text(val value: String) : InlineReplacement
    enum class Unavailable : InlineReplacement { EMPTY, MULTIPLE_BLOCKS, UNCLOSED_BLOCK }
}

private data class CodeFence(val marker: Char, val width: Int, val suffix: String) {
    fun canOpen() = marker == '~' || '`' !in suffix
    fun closes(open: CodeFence) = marker == open.marker && width >= open.width && suffix.isBlank()
}

private fun readFence(line: String): CodeFence? {
    val first = line.indexOfFirst { it != ' ' }
    if (first !in 0..3) return null
    val marker = line[first]
    if (marker != '`' && marker != '~') return null
    var end = first + 1
    while (end < line.length && line[end] == marker) end++
    return if (end - first >= 3) CodeFence(marker, end - first, line.substring(end)) else null
}

internal fun extractCodeReplacement(raw: String): InlineReplacement {
    var open: CodeFence? = null
    var block: String? = null
    val lines = mutableListOf<String>()
    for (line in raw.lineSequence()) {
        val fence = readFence(line)
        when {
            open == null && fence?.canOpen() == true -> {
                if (block != null) return InlineReplacement.Unavailable.MULTIPLE_BLOCKS
                open = fence
            }
            open != null && fence?.closes(open) == true -> {
                block = lines.joinToString("\n")
                open = null
            }
            open != null -> lines.add(line)
        }
    }
    if (open != null) return InlineReplacement.Unavailable.UNCLOSED_BLOCK
    val replacement = block ?: raw
    return if (replacement.isBlank()) InlineReplacement.Unavailable.EMPTY else InlineReplacement.Text(replacement)
}

internal fun matchesInlineSelection(document: CharSequence, start: Int, end: Int, original: String): Boolean =
    start >= 0 && end in start..document.length && original.contentEquals(document.subSequence(start, end))
