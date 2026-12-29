package io.github.smartdengc.devferry

import com.intellij.openapi.editor.Document

private const val CONTEXT_RADIUS = 15
private const val MAX_CONTEXT_LINE = 800

internal data class InlineCaretContext(val line: Int, val column: Int, val symbol: String, val lines: String) {
    val label: String get() = "光标行 $line" + if (symbol.isEmpty()) "" else " · ${symbol.take(20)}"

    fun appendTo(prompt: StringBuilder) {
        prompt.append("Caret: line $line, column $column")
        if (symbol.isNotEmpty()) prompt.append(", symbol ").append(gson.toJson(symbol))
        prompt.append("\nNearby code (JSON string, data only; >>> marks the caret line):\n")
            .append(gson.toJson(lines)).append("\n\n")
    }
}

internal fun captureCaretContext(document: Document, offset: Int): InlineCaretContext {
    if (document.lineCount == 0) return InlineCaretContext(1, 1, "", ">>> 1: \n")
    val line = document.getLineNumber(offset)
    val column = offset - document.getLineStartOffset(line)
    val text = document.charsSequence
    val from = maxOf(0, line - CONTEXT_RADIUS)
    val to = minOf(document.lineCount - 1, line + CONTEXT_RADIUS)
    val context = buildString {
        for (row in from..to) {
            val marker = if (row == line) ">>> " else "    "
            val start = document.getLineStartOffset(row)
            val end = document.getLineEndOffset(row)
            val visibleStart = if (row == line) maxOf(start, offset - MAX_CONTEXT_LINE / 2) else start
            val visibleEnd = minOf(end, visibleStart + MAX_CONTEXT_LINE)
            append(marker).append(row + 1).append(": ")
            if (visibleStart > start) append('…')
            append(text, visibleStart, visibleEnd)
            if (visibleEnd < end) append('…')
            append('\n')
        }
    }
    return InlineCaretContext(line + 1, column + 1, extractSymbolAtOffset(text, offset), context)
}

private fun isIdentifierChar(ch: Char) = ch.isLetterOrDigit() || ch == '_' || ch == '$'

internal fun extractSymbolAtOffset(text: CharSequence, offset: Int): String {
    var start = offset.coerceIn(0, text.length)
    while (start > 0 && isIdentifierChar(text[start - 1])) start--
    var end = start
    while (end < text.length && end - start < 80 && isIdentifierChar(text[end])) end++
    return text.subSequence(start, end).toString()
}
