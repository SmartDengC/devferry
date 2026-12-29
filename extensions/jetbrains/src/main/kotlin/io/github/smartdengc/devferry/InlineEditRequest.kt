package io.github.smartdengc.devferry

import java.util.concurrent.atomic.AtomicReference

internal enum class InlineMode(private val label: String) {
    ASK("问答 Ask"), EDIT("编辑 Edit");
    override fun toString() = label
}

internal class InlineEditRequest(val id: String = uuid(), val sessionId: String = uuid(), val mode: InlineMode = InlineMode.ASK) {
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
    enum class Unavailable : InlineReplacement {
        ASK_MODE, INCOMPLETE, EMPTY, NOT_FENCED, OUTSIDE_TEXT, MULTIPLE_BLOCKS, UNCLOSED_BLOCK, WRONG_LANGUAGE
    }
}

/** A staged answer cannot become a write until the user opens its exact before/after preview. */
internal class InlineEditApproval {
    private var candidate: String? = null
    private var previewed = false
    val hasCandidate: Boolean get() = candidate != null

    fun stage(result: InlineReplacement) {
        candidate = (result as? InlineReplacement.Text)?.value
        previewed = false
    }

    fun reset() = stage(InlineReplacement.Unavailable.EMPTY)
    fun preview(): String? = candidate?.also { previewed = true }
    fun approvedText(): String? = candidate?.takeIf { previewed }
    fun consume(): String? = approvedText()?.also { reset() }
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

private val languageAliases = listOf(
    setOf("kotlin", "kt", "kts"), setOf("javascript", "js", "jsx", "ecmascript"),
    setOf("typescript", "ts", "tsx"), setOf("python", "py"), setOf("ruby", "rb"),
    setOf("markdown", "md"), setOf("plain_text", "plaintext", "text", "txt"),
    setOf("shell script", "shell", "sh", "bash", "zsh"), setOf("c++", "cpp", "cxx"),
    setOf("c#", "csharp", "cs"), setOf("yaml", "yml")
)

private fun matchesFenceLanguage(label: String, language: String): Boolean {
    val actual = label.trim().lowercase()
    val expected = language.trim().lowercase()
    // An unlabelled fence is permitted, but never a patch/diff or extra fence directives.
    if (actual.isEmpty()) return true
    if (actual in setOf("diff", "patch")) return false
    return actual == expected || languageAliases.any { actual in it && expected in it }
}

internal fun extractCodeReplacement(raw: String, mode: InlineMode, reason: String, language: String): InlineReplacement {
    if (mode != InlineMode.EDIT) return InlineReplacement.Unavailable.ASK_MODE
    if (reason != "stop") return InlineReplacement.Unavailable.INCOMPLETE
    if (raw.isBlank()) return InlineReplacement.Unavailable.EMPTY
    return readReplacement(raw, language)
}

private fun readReplacement(raw: String, language: String): InlineReplacement {
    var open: CodeFence? = null
    var block: String? = null
    var outsideText = false
    val lines = mutableListOf<String>()
    for (line in raw.lineSequence()) {
        val fence = readFence(line)
        when {
            open == null && fence?.canOpen() == true -> {
                if (block != null) return InlineReplacement.Unavailable.MULTIPLE_BLOCKS
                if (!matchesFenceLanguage(fence.suffix, language)) return InlineReplacement.Unavailable.WRONG_LANGUAGE
                open = fence
            }
            open != null && fence?.closes(open) == true -> {
                block = lines.joinToString("\n")
                open = null
            }
            open != null -> lines.add(line)
            line.isNotBlank() -> outsideText = true
        }
    }
    return when {
        open != null -> InlineReplacement.Unavailable.UNCLOSED_BLOCK
        block == null -> InlineReplacement.Unavailable.NOT_FENCED
        outsideText -> InlineReplacement.Unavailable.OUTSIDE_TEXT
        looksLikePatch(lines) -> InlineReplacement.Unavailable.WRONG_LANGUAGE
        block.isBlank() -> InlineReplacement.Unavailable.EMPTY
        else -> InlineReplacement.Text(block)
    }
}

// Some providers omit a language label from a patch. Do not insert patch syntax as code.
private fun looksLikePatch(lines: List<String>): Boolean {
    val patchHunk = Regex("^@@(?: |$)")
    return lines.any { it.startsWith("diff --git ") || patchHunk.containsMatchIn(it) || it == "*** Begin Patch" } ||
        lines.any { it.startsWith("--- ") } && lines.any { it.startsWith("+++ ") }
}

internal fun matchesInlineSelection(document: CharSequence, start: Int, end: Int, original: String): Boolean =
    start >= 0 && end in start..document.length && original.contentEquals(document.subSequence(start, end))

internal fun matchesInlineTarget(document: CharSequence, start: Int, end: Int, original: String,
                                 originalStamp: Long, currentStamp: Long): Boolean =
    matchesInlineSelection(document, start, end, original) && (original.isNotEmpty() || originalStamp == currentStamp)
