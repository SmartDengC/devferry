package io.github.smartdengc.devferry

internal const val MAX_DIFF_FILES = 20
internal const val MAX_DIFF_CHARS = 12_000
private const val MAX_FILE_LINES = 80
private val messageFence = Regex("^" + "\u0060".repeat(3) + "[A-Za-z0-9_-]*\\r?\\n([\\s\\S]*?)\\r?\\n" + "\u0060".repeat(3) + "$")

internal fun cleanCommitMessage(raw: String): String {
    val text = raw.trim()
    return messageFence.matchEntire(text)?.groupValues?.get(1)?.trim() ?: text
}

internal fun summarizeDiff(before: String?, after: String?, maxLines: Int = MAX_FILE_LINES): String {
    require(maxLines > 0)
    if (before == null) return oneSidedDiff(after, "+", maxLines)
    if (after == null) return oneSidedDiff(before, "-", maxLines)
    val oldLines = before.lines()
    val newLines = after.lines()
    val common = minOf(oldLines.size, newLines.size)
    val prefix = (0 until common).firstOrNull { oldLines[it] != newLines[it] } ?: common
    val suffix = (0 until common - prefix).firstOrNull {
        oldLines[oldLines.lastIndex - it] != newLines[newLines.lastIndex - it]
    } ?: (common - prefix)
    val removed = oldLines.subList(prefix, oldLines.size - suffix)
    val added = newLines.subList(prefix, newLines.size - suffix)
    if (removed.isEmpty() && added.isEmpty()) return ""
    val changes = removed.asSequence().map { "- $it" } + added.asSequence().map { "+ $it" }
    val total = removed.size + added.size + 1
    return buildString {
        append("@@ line ").append(prefix + 1).append(" @@")
        changes.take(maxLines - 1).forEach { append('\n').append(it) }
        if (total > maxLines) append("\n... (").append(total - maxLines).append(" more changed lines)")
    }
}

private fun oneSidedDiff(content: String?, sign: String, maxLines: Int): String {
    val lines = content?.lines().orEmpty()
    return buildString {
        append(lines.take(maxLines).joinToString("\n") { "$sign $it" })
        if (lines.size > maxLines) append("\n... (").append(sign).append(lines.size - maxLines).append(" more lines)")
    }
}

internal data class CommitDiffFile(val status: String, val path: String, val diff: () -> String = { "" })

internal fun formatCommitDiff(files: List<CommitDiffFile>, checkCanceled: () -> Unit = {}): String {
    if (files.isEmpty()) return ""
    val text = StringBuilder("Changed files (${files.size}):\n")
    val detailLimit = MAX_DIFF_CHARS - 80 // Reserve room to report both limits.
    var included = 0
    for (file in files.take(MAX_DIFF_FILES)) {
        if (text.length >= detailLimit) break
        checkCanceled()
        included++
        val header = "\n### ${file.status}: ${file.path}\n"
        val diff = file.diff()
        val entry = header + diff
        val remaining = detailLimit - text.length
        text.append(entry, 0, minOf(entry.length, remaining))
        if (entry.length > remaining) {
            text.append("\n... (truncated)\n")
            break
        }
        text.append('\n')
    }
    if (included < files.size) text.append("\n... and ").append(files.size - included).append(" more file(s)\n")
    return text.toString()
}
