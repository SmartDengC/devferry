package io.github.smartdengc.devferry

private const val DARK_TEXT = "#dfe1e5"
private const val DARK_PANEL = "#2b2d30"
private val inlineTokens = Regex("""(?<!\x60)(\x60++)(.+?)(?<!\x60)\1(?!\x60)|\*\*""")
private val heading = Regex("""(#{1,3}) (.+)""")
private val fence = Regex("""^(\x60{3,})[^\x60]*$""")
private val tableSeparator = Regex("""^\|(?:\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?$""")

internal fun renderInlineMarkdownHtml(markdown: String, dark: Boolean): String {
    val background = if (dark) "#1e1f22" else "#f7f8fa"
    val foreground = if (dark) DARK_TEXT else "#1e2024"
    val codeBackground = if (dark) DARK_PANEL else "#eceff4"
    val tableBorder = if (dark) "#393b40" else "#d9dde5"
    val headerBackground = if (dark) DARK_PANEL else "#eef1f6"
    val body = InlineMarkdown(markdown.lines(), foreground, codeBackground, tableBorder, headerBackground).render()
    return "<html><body style='background:$background;color:$foreground;font-size:11px;margin:0'>$body</body></html>"
}

private class InlineMarkdown(
    private val lines: List<String>,
    private val foreground: String,
    private val codeBackground: String,
    private val tableBorder: String,
    private val headerBackground: String
) {
    private var index = 0
    private val body = StringBuilder()

    fun render(): String {
        while (index < lines.size) {
            val line = lines[index++].trim()
            val openingFence = fence.matchEntire(line)
            val title = heading.matchEntire(line)
            when {
                openingFence != null -> codeBlock(openingFence.groupValues[1])
                isTableHeader(line) -> table(line)
                title != null -> element("h${title.groupValues[1].length}", inline(title.groupValues[2]))
                isListItem(line) -> list(line)
                line.isNotEmpty() -> element("p", inline(line))
            }
        }
        return body.toString()
    }

    private fun codeBlock(opening: String) {
        val start = index
        while (index < lines.size && !isClosingFence(lines[index].trim(), opening)) index++
        val code = lines.subList(start, index).joinToString("\n")
        if (index < lines.size) index++
        element("pre", escapeHtml(code), "background:$codeBackground;color:$foreground;padding:6px 8px;margin:4px 0;font-family:monospace;font-size:10px")
    }

    private fun isClosingFence(line: String, opening: String) =
        line.startsWith(opening) && line.all { it == '\u0060' }

    private fun isTableHeader(line: String) =
        line.startsWith("|") && lines.getOrNull(index)?.trim()?.matches(tableSeparator) == true

    private fun table(header: String) {
        index++ // Skip the separator.
        body.append("<table cellspacing='0' cellpadding='4'>")
        tableRow(header, "th", "border:1px solid $tableBorder;background:$headerBackground")
        while (lines.getOrNull(index)?.trimStart()?.startsWith("|") == true) {
            tableRow(lines[index++].trim(), "td", "border:1px solid $tableBorder")
        }
        body.append("</table>")
    }

    private fun tableRow(line: String, tag: String, style: String) {
        body.append("<tr>")
        line.trim('|').split('|').forEach { element(tag, inline(it.trim()), style) }
        body.append("</tr>")
    }

    private fun isListItem(line: String) = line.startsWith("- ") || line.startsWith("* ")

    private fun list(first: String) {
        body.append("<ul>")
        element("li", inline(first.substring(2)))
        while (index < lines.size && isListItem(lines[index].trim())) {
            element("li", inline(lines[index++].trim().substring(2)))
        }
        body.append("</ul>")
    }

    private fun element(tag: String, content: String, style: String = "") {
        body.append('<').append(tag)
        if (style.isNotEmpty()) body.append(" style='").append(style).append('\'')
        body.append('>').append(content).append("</").append(tag).append('>')
    }

    private fun inline(raw: String): String = buildString {
        val tokens = inlineTokens.findAll(raw).toList()
        var boldTags = tokens.count { it.value == "**" } / 2 * 2
        var bold = false
        var start = 0
        for (token in tokens) {
            append(escapeHtml(raw.substring(start, token.range.first)))
            if (token.value == "**") {
                if (boldTags-- > 0) {
                    append(if (bold) "</b>" else "<b>")
                    bold = !bold
                } else append(token.value)
            } else {
                append("<code style='background:$codeBackground;font-family:monospace;font-size:10px'>")
                append(escapeHtml(token.groupValues[2])).append("</code>")
            }
            start = token.range.last + 1
        }
        append(escapeHtml(raw.substring(start)))
    }
}

private fun escapeHtml(text: String): String = buildString(text.length) {
    for (ch in text) when (ch) {
        '&' -> append("&amp;")
        '<' -> append("&lt;")
        '>' -> append("&gt;")
        '"' -> append("&quot;")
        else -> append(ch)
    }
}
