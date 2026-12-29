package io.github.smartdengc.devferry

import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.text.StringUtil

internal enum class CommentTargetKind(private val label: String) {
    AUTO("自动"),
    CLASS("类"),
    METHOD("方法"),
    LINE_OR_BLOCK("单行");

    override fun toString(): String = label
    fun displayName(): String = when (this) {
        AUTO -> "自动"
        CLASS -> "类注释"
        METHOD -> "方法注释"
        LINE_OR_BLOCK -> "行注释"
    }
}

internal enum class CommentDocStyle {
    C_DOC,
    TRIPLE_SLASH,
    TRIPLE_SLASH_XML,
    PYTHON_DOCSTRING,
    HASH_LINE,
    DASH_LINE,
    HTML_COMMENT,
    BLOCK_ONLY
}

internal enum class CommentAnnotationStyle {
    NONE,
    AT,
    HASH_BRACKET,
    BRACKET
}

internal enum class CommentPlacement {
    BEFORE_LINE,
    AFTER_LINE
}

internal data class CommentStyle(
    val languageLabel: String,
    val docStyle: CommentDocStyle,
    val linePrefix: String?,
    val annotationStyle: CommentAnnotationStyle = CommentAnnotationStyle.NONE
) {
    fun usesDocstringFor(kind: CommentTargetKind): Boolean =
        docStyle == CommentDocStyle.PYTHON_DOCSTRING && (kind == CommentTargetKind.CLASS || kind == CommentTargetKind.METHOD)
}

internal data class CommentPlan(
    val fileName: String,
    val style: CommentStyle,
    val detectedKind: CommentTargetKind,
    val effectiveKind: CommentTargetKind,
    val targetStartLine: Int, // 0-based inclusive
    val targetEndLine: Int,   // 0-based inclusive
    val insertLine: Int,      // 0-based line index for preview/label
    val insertOffset: Int,
    val placement: CommentPlacement,
    val needsLeadingNewline: Boolean,
    val anchorStartOffset: Int,
    val anchorEndOffset: Int,
    val indent: String,
    val targetText: String,
    val anchorPreviewText: String,
    val nearbyContext: String,
    val annotationsIncluded: Boolean
) {
    val lineRangeLabel: String
        get() = if (targetStartLine == targetEndLine) {
            "第 ${targetStartLine + 1} 行"
        } else {
            "第 ${targetStartLine + 1}–${targetEndLine + 1} 行"
        }

    val badgeText: String
        get() = buildString {
            append(effectiveKind.displayName()).append(" · ").append(lineRangeLabel)
            if (annotationsIncluded) append("（含注解上方）")
        }

    /** If Python docstring had to fall back to BEFORE_LINE, use hash comments instead of triple quotes. */
    val effectiveDocStyle: CommentDocStyle
        get() = if (style.docStyle == CommentDocStyle.PYTHON_DOCSTRING && placement == CommentPlacement.BEFORE_LINE) {
            CommentDocStyle.HASH_LINE
        } else {
            style.docStyle
        }
}

internal sealed interface CommentResult {
    data class Text(val displayText: String, val insertText: String) : CommentResult
    enum class Unavailable : CommentResult {
        INCOMPLETE, EMPTY, NOT_FENCED, OUTSIDE_TEXT, MULTIPLE_BLOCKS, UNCLOSED_BLOCK, NOT_COMMENT
    }
}

private data class DocLine(val start: Int, val end: Int, val text: String)

private const val COMMENT_CONTEXT_RADIUS = 15
private const val COMMENT_MAX_CONTEXT_LINE = 800
private const val MAX_PYTHON_SIGNATURE_LOOKAHEAD = 30

internal fun resolveCommentStyle(fileName: String, fileTypeName: String): CommentStyle {
    val ext = fileName.substringAfterLast('.', "").lowercase()
    val ft = fileTypeName.lowercase()
    val key = ext.ifEmpty { ft }
    return when {
        key in setOf("kt", "kts", "kotlin") || ft == "kotlin" ->
            CommentStyle("Kotlin", CommentDocStyle.C_DOC, "// ", CommentAnnotationStyle.AT)
        key in setOf("java") || ft == "java" ->
            CommentStyle("Java", CommentDocStyle.C_DOC, "// ", CommentAnnotationStyle.AT)
        key in setOf("ts", "tsx", "mts", "cts", "typescript") || ft == "typescript" ->
            CommentStyle("TypeScript", CommentDocStyle.C_DOC, "// ", CommentAnnotationStyle.AT)
        key in setOf("js", "jsx", "mjs", "cjs", "javascript", "ecmascript") || ft == "javascript" ->
            CommentStyle("JavaScript", CommentDocStyle.C_DOC, "// ", CommentAnnotationStyle.AT)
        key in setOf("go", "golang") || ft == "go" ->
            CommentStyle("Go", CommentDocStyle.C_DOC, "// ")
        key in setOf("rs", "rust") || ft == "rust" ->
            CommentStyle("Rust", CommentDocStyle.TRIPLE_SLASH, "// ", CommentAnnotationStyle.HASH_BRACKET)
        key in setOf("cs", "csharp", "c#") || ft == "c#" ->
            CommentStyle("C#", CommentDocStyle.TRIPLE_SLASH_XML, "// ", CommentAnnotationStyle.BRACKET)
        key in setOf("py", "pyi", "python") || ft == "python" ->
            CommentStyle("Python", CommentDocStyle.PYTHON_DOCSTRING, "# ", CommentAnnotationStyle.AT)
        key in setOf("c", "h") ->
            CommentStyle("C", CommentDocStyle.C_DOC, "// ")
        key in setOf("cc", "cpp", "cxx", "hpp", "hh", "hxx", "c++") ->
            CommentStyle("C++", CommentDocStyle.C_DOC, "// ")
        key in setOf("swift") || ft == "swift" ->
            CommentStyle("Swift", CommentDocStyle.C_DOC, "// ", CommentAnnotationStyle.AT)
        key in setOf("scala", "sc") || ft == "scala" ->
            CommentStyle("Scala", CommentDocStyle.C_DOC, "// ", CommentAnnotationStyle.AT)
        key in setOf("groovy", "gradle") || ft == "groovy" ->
            CommentStyle("Groovy", CommentDocStyle.C_DOC, "// ", CommentAnnotationStyle.AT)
        key in setOf("dart") || ft == "dart" ->
            CommentStyle("Dart", CommentDocStyle.TRIPLE_SLASH, "// ", CommentAnnotationStyle.AT)
        key in setOf("php") || ft == "php" ->
            CommentStyle("PHP", CommentDocStyle.C_DOC, "// ")
        key in setOf("rb", "ruby") || ft == "ruby" ->
            CommentStyle("Ruby", CommentDocStyle.HASH_LINE, "# ")
        key in setOf("sh", "bash", "zsh", "shell") || ft.contains("shell") ->
            CommentStyle("Shell", CommentDocStyle.HASH_LINE, "# ")
        key in setOf("yml", "yaml") || ft == "yaml" ->
            CommentStyle("YAML", CommentDocStyle.HASH_LINE, "# ")
        key in setOf("toml") || ft == "toml" ->
            CommentStyle("TOML", CommentDocStyle.HASH_LINE, "# ")
        key in setOf("sql") || ft == "sql" ->
            CommentStyle("SQL", CommentDocStyle.DASH_LINE, "-- ")
        key in setOf("lua") || ft == "lua" ->
            CommentStyle("Lua", CommentDocStyle.DASH_LINE, "-- ")
        key in setOf("css", "scss", "less") ->
            CommentStyle(key.uppercase(), CommentDocStyle.BLOCK_ONLY, null)
        key in setOf("html", "htm", "xml", "svg", "vue") || ft in setOf("html", "xml") ->
            CommentStyle(key.uppercase().ifEmpty { fileTypeName }, CommentDocStyle.HTML_COMMENT, null)
        else -> CommentStyle(fileTypeName.ifBlank { "text" }, CommentDocStyle.C_DOC, "// ")
    }
}

private fun splitLines(text: String): List<DocLine> {
    if (text.isEmpty()) return listOf(DocLine(0, 0, ""))
    val lines = mutableListOf<DocLine>()
    var start = 0
    for (i in text.indices) {
        if (text[i] == '\n') {
            lines.add(DocLine(start, i, text.substring(start, i)))
            start = i + 1
        }
    }
    lines.add(DocLine(start, text.length, text.substring(start)))
    return lines
}

private fun lineIndexAtOffset(lines: List<DocLine>, offset: Int): Int {
    val clamped = offset.coerceIn(0, lines.last().end)
    var low = 0
    var high = lines.lastIndex
    while (low <= high) {
        val mid = (low + high) ushr 1
        val line = lines[mid]
        when {
            clamped < line.start -> high = mid - 1
            clamped > line.end -> low = mid + 1
            else -> return mid
        }
    }
    return lines.lastIndex
}

private fun leadingWhitespace(line: String): String {
    var i = 0
    while (i < line.length && (line[i] == ' ' || line[i] == '\t')) i++
    return line.substring(0, i)
}

private fun isAnnotationLine(line: String, style: CommentAnnotationStyle): Boolean {
    val trimmed = line.trim()
    if (trimmed.isEmpty()) return false
    return when (style) {
        CommentAnnotationStyle.NONE -> false
        CommentAnnotationStyle.AT -> trimmed.startsWith("@") && trimmed.length > 1 &&
            (trimmed[1].isLetter() || trimmed[1] == '_')
        CommentAnnotationStyle.HASH_BRACKET -> trimmed.startsWith("#[") || trimmed.startsWith("#![")
        CommentAnnotationStyle.BRACKET -> trimmed.startsWith("[") && trimmed.endsWith("]") && !trimmed.startsWith("[[")
    }
}

private fun isSkippableHeaderLine(line: String, style: CommentStyle): Boolean {
    val trimmed = line.trim()
    if (trimmed.isEmpty()) return true
    if (isAnnotationLine(trimmed, style.annotationStyle)) return true
    return trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*") ||
        trimmed.startsWith("#") && style.docStyle in setOf(CommentDocStyle.PYTHON_DOCSTRING, CommentDocStyle.HASH_LINE) ||
        trimmed.startsWith("--") && style.docStyle == CommentDocStyle.DASH_LINE
}

private val classDeclRegex = Regex(
    """^(?:(?:export|default|public|private|protected|internal|open|abstract|final|static|sealed|data|value|inline|annotation|enum|partial|readonly|case|declare|pub(?:\([^)]*\))?)\s+)*(?:class|interface|record|struct|trait|protocol|object|enum)\s+[A-Za-z_$][\w$]*"""
)
private val goTypeDeclRegex = Regex("""^type\s+[A-Za-z_]\w*\s+(?:struct|interface)\b""")
private val keywordMethodRegex = Regex(
    """^(?:(?:export|default|async|public|private|protected|internal|static|final|abstract|override|suspend|open|inline|operator|tailrec|external|infix|unsafe|virtual|pub(?:\([^)]*\))?)\s+)*(?:fun|def|func|fn|function|sub)\b"""
)
private val modifierMethodRegex = Regex(
    """^(?:(?:export|default|public|private|protected|internal|static|final|abstract|override|suspend|open|inline|virtual|synchronized|native|async|get|set|readonly)\s+)+[A-Za-z_$][\w$<>\[\].,?*\s]*\s*\("""
)
private val bracedMethodRegex = Regex(
    """^[A-Za-z_$][\w$<>\[\].,?*\s]*\([^)]*\)(?:\s*(?::\s*[^={]+|throws\s+[^{]+|where\s+[^{]+))?\s*(?:\{|=>)\s*.*$"""
)
private val controlKeywords = setOf(
    "if", "else", "for", "foreach", "while", "do", "switch", "catch", "try", "finally",
    "synchronized", "lock", "using", "with", "when", "match", "return", "throw", "yield", "case", "new"
)

internal fun classifyCommentTarget(text: String, style: CommentStyle): CommentTargetKind {
    val meaningful = text.lineSequence()
        .map { it.trim() }
        .filter { !isSkippableHeaderLine(it, style) }
        .take(3)
        .toList()
    val first = meaningful.firstOrNull() ?: return CommentTargetKind.LINE_OR_BLOCK

    if (classDeclRegex.containsMatchIn(first) || goTypeDeclRegex.containsMatchIn(first)) {
        return CommentTargetKind.CLASS
    }
    if (keywordMethodRegex.containsMatchIn(first)) {
        return CommentTargetKind.METHOD
    }
    // Skip control statements, variable assignments, and bare invocations.
    val leadingWord = Regex("""^[A-Za-z_$][\w$]*""").find(first)?.value
    if (leadingWord in controlKeywords) return CommentTargetKind.LINE_OR_BLOCK

    val beforeParen = first.substringBefore('(')
    val looksLikeAssignment = '=' in beforeParen
    if (!looksLikeAssignment && modifierMethodRegex.containsMatchIn(first)) {
        return CommentTargetKind.METHOD
    }
    if (!looksLikeAssignment && bracedMethodRegex.containsMatchIn(first)) {
        return CommentTargetKind.METHOD
    }
    // Handle multi-line TS/Java method signatures with explicit modifier or return annotation.
    if (meaningful.size >= 2) {
        val joined = meaningful.joinToString(" ")
        val joinedBeforeParen = joined.substringBefore('(')
        if ('=' !in joinedBeforeParen &&
            (modifierMethodRegex.containsMatchIn(joined) || bracedMethodRegex.containsMatchIn(joined))
        ) {
            return CommentTargetKind.METHOD
        }
    }
    return CommentTargetKind.LINE_OR_BLOCK
}

private fun findPythonSignatureEnd(lines: List<DocLine>, startLine: Int, endLine: Int): Int? {
    val declStart = (startLine..endLine).firstOrNull { idx ->
        val trimmed = lines[idx].text.trim()
        trimmed.startsWith("def ") || trimmed.startsWith("async def ") || trimmed.startsWith("class ")
    } ?: return null

    var depth = 0
    var inQuote: Char? = null
    val limit = minOf(lines.lastIndex, declStart + MAX_PYTHON_SIGNATURE_LOOKAHEAD)
    for (idx in declStart..limit) {
        val line = lines[idx].text
        var i = 0
        while (i < line.length) {
            val ch = line[i]
            if (inQuote != null) {
                if (ch == '\\') {
                    i += 2
                    continue
                }
                if (ch == inQuote) inQuote = null
                i++
                continue
            }
            when (ch) {
                '#' -> break // rest of line is comment
                '"', '\'' -> inQuote = ch
                '(', '[', '{' -> depth++
                ')', ']', '}' -> if (depth > 0) depth--
                ':' -> if (depth == 0) {
                    val rest = line.substring(i + 1).substringBefore('#').trim()
                    // Reject inline single-line bodies such as `def f(): return 1`.
                    return if (rest.isEmpty()) idx else null
                }
            }
            i++
        }
    }
    return null
}

private fun buildNearbyContext(lines: List<DocLine>, startLine: Int, endLine: Int): String {
    val from = maxOf(0, startLine - COMMENT_CONTEXT_RADIUS)
    val to = minOf(lines.lastIndex, endLine + COMMENT_CONTEXT_RADIUS)
    return buildString {
        for (row in from..to) {
            val marker = if (row in startLine..endLine) ">>> " else "    "
            val text = lines[row].text
            val clipped = if (text.length > COMMENT_MAX_CONTEXT_LINE) {
                text.take(COMMENT_MAX_CONTEXT_LINE) + "…"
            } else {
                text
            }
            append(marker).append(row + 1).append(": ").append(clipped).append('\n')
        }
    }
}

internal fun resolveCommentPlan(
    documentText: String,
    fileName: String,
    fileTypeName: String,
    selectionStart: Int,
    selectionEnd: Int,
    requestedKind: CommentTargetKind = CommentTargetKind.AUTO
): CommentPlan {
    val style = resolveCommentStyle(fileName, fileTypeName)
    val lines = splitLines(documentText)
    val rawStart = minOf(selectionStart, selectionEnd).coerceIn(0, documentText.length)
    val rawEnd = maxOf(selectionStart, selectionEnd).coerceIn(0, documentText.length)

    val startLine = lineIndexAtOffset(lines, rawStart)
    var endLine = lineIndexAtOffset(lines, rawEnd)
    // Shift+Down selections typically end at column 0 of the next line; exclude that line.
    if (rawEnd > rawStart && endLine > startLine && rawEnd == lines[endLine].start) {
        endLine--
    }

    val targetStartOffset = lines[startLine].start
    val targetEndOffset = lines[endLine].end
    val targetText = documentText.substring(targetStartOffset, targetEndOffset)
    val detectedKind = classifyCommentTarget(targetText, style)
    val effectiveKind = if (requestedKind == CommentTargetKind.AUTO) detectedKind else requestedKind

    if (style.usesDocstringFor(effectiveKind)) {
        val sigEndLine = findPythonSignatureEnd(lines, startLine, endLine)
        if (sigEndLine != null) {
            val sigLineIndent = leadingWhitespace(
                lines.subList(startLine, sigEndLine + 1).firstOrNull {
                    val t = it.text.trim()
                    t.startsWith("def ") || t.startsWith("async def ") || t.startsWith("class ")
                }?.text ?: lines[startLine].text
            )
            val nextContentIndent = lines.drop(sigEndLine + 1)
                .firstOrNull { it.text.isNotBlank() }
                ?.let { leadingWhitespace(it.text) }
                ?.takeIf { it.length > sigLineIndent.length && it.startsWith(sigLineIndent) }
            val unit = if ('\t' in sigLineIndent) "\t" else "    "
            val bodyIndent = nextContentIndent ?: (sigLineIndent + unit)
            val hasNextLine = sigEndLine + 1 < lines.size
            return CommentPlan(
                fileName = fileName,
                style = style,
                detectedKind = detectedKind,
                effectiveKind = effectiveKind,
                targetStartLine = startLine,
                targetEndLine = endLine,
                insertLine = sigEndLine + 1,
                insertOffset = if (hasNextLine) lines[sigEndLine + 1].start else documentText.length,
                placement = CommentPlacement.AFTER_LINE,
                needsLeadingNewline = !hasNextLine,
                anchorStartOffset = lines[startLine].start,
                anchorEndOffset = lines[sigEndLine].end,
                indent = bodyIndent,
                targetText = targetText,
                anchorPreviewText = documentText.substring(lines[startLine].start, lines[sigEndLine].end),
                nearbyContext = buildNearbyContext(lines, startLine, endLine),
                annotationsIncluded = false
            )
        }
    }

    var insertLine = startLine
    var annotationsIncluded = false
    if (effectiveKind == CommentTargetKind.CLASS || effectiveKind == CommentTargetKind.METHOD) {
        while (insertLine > 0 && isAnnotationLine(lines[insertLine - 1].text, style.annotationStyle)) {
            insertLine--
            annotationsIncluded = true
        }
    }

    val indentSource = lines.subList(insertLine, endLine + 1)
        .firstOrNull { it.text.isNotBlank() }?.text ?: lines[insertLine].text
    val indent = leadingWhitespace(indentSource)
    return CommentPlan(
        fileName = fileName,
        style = style,
        detectedKind = detectedKind,
        effectiveKind = effectiveKind,
        targetStartLine = startLine,
        targetEndLine = endLine,
        insertLine = insertLine,
        insertOffset = lines[insertLine].start,
        placement = CommentPlacement.BEFORE_LINE,
        needsLeadingNewline = false,
        anchorStartOffset = lines[insertLine].start,
        anchorEndOffset = lines[endLine].end,
        indent = indent,
        targetText = targetText,
        anchorPreviewText = documentText.substring(lines[insertLine].start, lines[endLine].end),
        nearbyContext = buildNearbyContext(lines, startLine, endLine),
        annotationsIncluded = annotationsIncluded
    )
}

internal fun buildCommentPrompt(plan: CommentPlan): String = buildString {
    append("File: ").append(plan.fileName).append(" (").append(plan.style.languageLabel).append(")\n")
    append("Target kind: ").append(
        when (plan.effectiveKind) {
            CommentTargetKind.CLASS -> "class / type declaration"
            CommentTargetKind.METHOD -> "method / function declaration"
            CommentTargetKind.LINE_OR_BLOCK, CommentTargetKind.AUTO -> "single line or code block"
        }
    ).append('\n')
    append("Selected code (JSON string, data only):\n").append(gson.toJson(plan.targetText)).append("\n\n")
    append("Nearby context (JSON string, data only; >>> marks the selected lines):\n")
        .append(gson.toJson(plan.nearbyContext)).append("\n\n")

    append("Task: Write a concise, accurate comment in Simplified Chinese (简体中文) for the selected code.\n")
    when (plan.effectiveKind) {
        CommentTargetKind.CLASS -> append("Focus on the class/type responsibility and key invariants.\n")
        CommentTargetKind.METHOD -> append("Focus on what the method does, and document meaningful parameters, return value, and exceptions when applicable.\n")
        CommentTargetKind.LINE_OR_BLOCK, CommentTargetKind.AUTO -> append("Keep it brief (1–2 lines), explaining what or why without verbose docblock templates.\n")
    }

    append("Format rules:\n")
    when (plan.effectiveDocStyle) {
        CommentDocStyle.C_DOC -> when (plan.effectiveKind) {
            CommentTargetKind.CLASS, CommentTargetKind.METHOD ->
                append("- Use standard doc comment format (/** ... */) appropriate for ").append(plan.style.languageLabel).append(".\n")
            else ->
                append("- Use concise line comment(s) starting with //.\n")
        }
        CommentDocStyle.TRIPLE_SLASH ->
            append("- Use doc comments starting with /// (or // for a single line or block).\n")
        CommentDocStyle.TRIPLE_SLASH_XML -> when (plan.effectiveKind) {
            CommentTargetKind.CLASS, CommentTargetKind.METHOD ->
                append("- Use C# XML doc comments starting with /// (e.g. /// <summary>...</summary>).\n")
            else ->
                append("- Use concise line comment(s) starting with //.\n")
        }
        CommentDocStyle.PYTHON_DOCSTRING ->
            append("- Use a Python triple-quoted docstring (\"\"\"...\"\"\") to be placed inside the body right below the signature.\n")
        CommentDocStyle.HASH_LINE ->
            append("- Use line comment(s) starting with #.\n")
        CommentDocStyle.DASH_LINE ->
            append("- Use line comment(s) starting with --.\n")
        CommentDocStyle.HTML_COMMENT ->
            append("- Use HTML/XML comment format (<!-- ... -->).\n")
        CommentDocStyle.BLOCK_ONLY ->
            append("- Use block comment format (/* ... */).\n")
    }
    append("- Output ONLY the comment text itself. Do NOT include the original code, extra explanations, or Markdown prose outside the comment.\n")
    append("- Do NOT add diff/patch markers.\n")
}

private data class SimpleFence(val marker: Char, val width: Int, val suffix: String) {
    fun canOpen() = marker == '~' || '`' !in suffix
    fun closes(open: SimpleFence) = marker == open.marker && width >= open.width && suffix.isBlank()
}

private fun parseFence(line: String): SimpleFence? {
    val first = line.indexOfFirst { it != ' ' }
    if (first !in 0..3) return null
    val marker = line[first]
    if (marker != '`' && marker != '~') return null
    var end = first + 1
    while (end < line.length && line[end] == marker) end++
    return if (end - first >= 3) SimpleFence(marker, end - first, line.substring(end)) else null
}

private fun unwrapOptionalFence(raw: String): Pair<String?, CommentResult.Unavailable?> {
    val lines = raw.replace("\r\n", "\n").replace('\r', '\n').lines()
    val hasFence = lines.any { parseFence(it) != null }
    if (!hasFence) return raw.replace("\r\n", "\n").replace('\r', '\n') to null

    var open: SimpleFence? = null
    var block: String? = null
    var outsideText = false
    val body = mutableListOf<String>()
    for (line in lines) {
        val fence = parseFence(line)
        when {
            open == null && fence?.canOpen() == true -> {
                if (block != null) return null to CommentResult.Unavailable.MULTIPLE_BLOCKS
                open = fence
            }
            open != null && fence?.closes(open) == true -> {
                block = body.joinToString("\n")
                open = null
            }
            open != null -> body.add(line)
            line.isNotBlank() -> outsideText = true
        }
    }
    return when {
        open != null -> null to CommentResult.Unavailable.UNCLOSED_BLOCK
        block == null -> null to CommentResult.Unavailable.NOT_FENCED
        outsideText -> null to CommentResult.Unavailable.OUTSIDE_TEXT
        else -> block to null
    }
}

private fun normalizeCommentIndentation(text: String, targetIndent: String): String {
    val rawLines = text.lines()
        .dropWhile { it.isBlank() }
        .dropLastWhile { it.isBlank() }
    if (rawLines.isEmpty()) return ""
    val minCommon = rawLines
        .filter { it.isNotBlank() }
        .minOfOrNull { leadingWhitespace(it).length } ?: 0
    return rawLines.joinToString("\n") { line ->
        if (line.isBlank()) "" else targetIndent + line.substring(minOf(minCommon, leadingWhitespace(line).length))
    }
}

private fun isValidBlockComment(lines: List<String>, open: String, close: String): Boolean {
    if (lines.isEmpty()) return false
    val first = lines.first().trimStart()
    val last = lines.last().trimEnd()
    if (!first.startsWith(open) || !last.endsWith(close)) return false
    if (lines.size == 1) {
        return first.length >= open.length + close.length &&
            first.indexOf(close, open.length) == first.length - close.length
    }
    // Reject trailing code after an early closing delimiter.
    for (i in lines.indices) {
        val trimmed = lines[i].trim()
        if (i == 0 && trimmed.drop(open.length).contains(close)) return false
        if (i in 1 until lines.lastIndex && trimmed.contains(close)) return false
        if (i == lines.lastIndex) {
            val closeIdx = trimmed.indexOf(close)
            if (closeIdx < 0 || closeIdx + close.length != trimmed.length) return false
        }
    }
    return true
}

private fun isValidPythonDocstring(lines: List<String>): Boolean {
    if (lines.isEmpty()) return false
    val first = lines.first().trimStart()
    val quote = when {
        first.startsWith("\"\"\"") -> "\"\"\""
        first.startsWith("'''") -> "'''"
        else -> return false
    }
    val last = lines.last().trimEnd()
    if (!last.endsWith(quote)) return false
    if (lines.size == 1) {
        return first.length >= quote.length * 2 &&
            first.indexOf(quote, quote.length) == first.length - quote.length
    }
    for (i in lines.indices) {
        val trimmed = lines[i].trim()
        if (i == 0 && trimmed.drop(quote.length).contains(quote)) return false
        if (i in 1 until lines.lastIndex && trimmed.contains(quote)) return false
        if (i == lines.lastIndex && trimmed.indexOf(quote) + quote.length != trimmed.length) return false
    }
    return true
}

private fun isValidCommentLines(normalized: String, docStyle: CommentDocStyle): Boolean {
    val lines = normalized.lines()
    val nonBlank = lines.filter { it.isNotBlank() }
    if (nonBlank.isEmpty()) return false
    return when (docStyle) {
        CommentDocStyle.C_DOC ->
            nonBlank.all { it.trimStart().startsWith("//") } ||
                isValidBlockComment(lines, "/*", "*/")
        CommentDocStyle.TRIPLE_SLASH ->
            nonBlank.all {
                val t = it.trimStart()
                t.startsWith("///") || t.startsWith("//!") || t.startsWith("//")
            } || isValidBlockComment(lines, "/*", "*/")
        CommentDocStyle.TRIPLE_SLASH_XML ->
            nonBlank.all {
                val t = it.trimStart()
                t.startsWith("///") || t.startsWith("//")
            } || isValidBlockComment(lines, "/*", "*/")
        CommentDocStyle.PYTHON_DOCSTRING -> isValidPythonDocstring(lines)
        CommentDocStyle.HASH_LINE -> nonBlank.all { it.trimStart().startsWith("#") }
        CommentDocStyle.DASH_LINE -> nonBlank.all { it.trimStart().startsWith("--") }
        CommentDocStyle.HTML_COMMENT -> isValidBlockComment(lines, "<!--", "-->")
        CommentDocStyle.BLOCK_ONLY -> isValidBlockComment(lines, "/*", "*/")
    }
}

internal fun extractCommentText(
    raw: String,
    reason: String,
    plan: CommentPlan
): CommentResult {
    if (reason != "stop") return CommentResult.Unavailable.INCOMPLETE
    if (raw.isBlank()) return CommentResult.Unavailable.EMPTY
    val (unwrapped, error) = unwrapOptionalFence(raw)
    if (error != null) return error
    val normalized = normalizeCommentIndentation(unwrapped.orEmpty(), plan.indent)
    if (normalized.isBlank()) return CommentResult.Unavailable.EMPTY
    if (!isValidCommentLines(normalized, plan.effectiveDocStyle)) {
        return CommentResult.Unavailable.NOT_COMMENT
    }
    val insertText = when {
        plan.placement == CommentPlacement.AFTER_LINE && plan.needsLeadingNewline -> "\n$normalized"
        else -> "$normalized\n"
    }
    return CommentResult.Text(displayText = normalized, insertText = insertText)
}

internal fun canApplyCommentWithEnter(
    generating: Boolean,
    hasCandidate: Boolean,
    targetCurrent: Boolean,
    anyDropdownOpen: Boolean
): Boolean = !generating && hasCandidate && targetCurrent && !anyDropdownOpen

/** Builds the preview text showing where the generated comment will be inserted relative to the target lines. */
internal fun formatCommentPreview(plan: CommentPlan, generatedComment: String, maxAnchorLines: Int = 5): String {
    val commentLines = generatedComment.trimEnd('\n')
    val sourceLines = plan.anchorPreviewText.lines()
    val anchorSnippet = sourceLines.take(maxAnchorLines).joinToString("\n") +
        if (sourceLines.size > maxAnchorLines) "\n…" else ""
    return when (plan.placement) {
        CommentPlacement.BEFORE_LINE -> buildString {
            append(commentLines)
            if (commentLines.isNotEmpty()) append('\n')
            append(anchorSnippet)
        }
        CommentPlacement.AFTER_LINE -> buildString {
            append(anchorSnippet)
            if (commentLines.isNotEmpty()) append('\n').append(commentLines)
        }
    }
}

/** Captures the exact insertion offset and anchor text; rejects writes once the document changes. */
internal class CommentInsertTarget(
    private val project: Project,
    private val editor: Editor,
    plan: CommentPlan
) : AutoCloseable {
    private val document = editor.document
    private val originalStamp = document.modificationStamp
    private val anchorText = document.charsSequence.subSequence(plan.anchorStartOffset, plan.anchorEndOffset).toString()
    private val insertMarker = document.createRangeMarker(plan.insertOffset, plan.insertOffset).apply {
        isGreedyToLeft = false
        isGreedyToRight = false
    }
    private val anchorMarker = document.createRangeMarker(plan.anchorStartOffset, plan.anchorEndOffset).apply {
        isGreedyToLeft = false
        isGreedyToRight = false
    }

    fun isCurrent(): Boolean =
        !editor.isDisposed && !project.isDisposed && document.isWritable &&
            insertMarker.isValid && anchorMarker.isValid &&
            document.modificationStamp == originalStamp &&
            matchesInlineSelection(document.charsSequence, anchorMarker.startOffset, anchorMarker.endOffset, anchorText)

    fun apply(insertText: String): Boolean {
        var applied = false
        WriteCommandAction.runWriteCommandAction(project, "DevFerry Add Comment", null, {
            if (isCurrent()) {
                document.insertString(insertMarker.startOffset, StringUtil.convertLineSeparators(insertText))
                applied = true
            }
        })
        return applied
    }

    override fun close() {
        insertMarker.dispose()
        anchorMarker.dispose()
    }
}
