package io.github.smartdengc.devferry

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.util.TextRange
import com.intellij.openapi.util.text.StringUtil
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.openapi.ui.popup.JBPopupListener
import com.intellij.openapi.ui.popup.LightweightWindowEvent
import com.intellij.ui.JBColor
import com.intellij.ui.awt.RelativePoint
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextArea
import com.intellij.ui.components.JBTextField
import com.intellij.util.ui.JBUI
import java.awt.*
import java.awt.datatransfer.StringSelection
import javax.swing.*

@Service(Service.Level.PROJECT)
internal class InlineCoreService : Disposable {
    private var resource: BundledCore? = null
    private var core: CoreProcess? = null
    private var disposed = false

    @Synchronized
    fun process(): CoreProcess {
        check(!disposed)
        core?.let { return it }
        val target = runtimeTarget() ?: error("当前操作系统或架构不受支持")
        val bundled = BundledCore(target)
        check(bundled.matchesHost()) { "缺少或不匹配的运行环境 ($target)" }
        resource = bundled
        return CoreProcess({ bundled.node() }, { bundled.entry() }).also { core = it }
    }

    override fun dispose() {
        val (c, r) = synchronized(this) {
            disposed = true
            (core to resource).also {
                core = null
                resource = null
            }
        }
        ApplicationManager.getApplication().executeOnPooledThread {
            runCatching { c?.close() }
            runCatching { r?.close() }
        }
    }
}

private data class ModelOption(val id: String, val label: String) {
    override fun toString(): String = label
}

class InlineEditAction : AnAction() {
    override fun getActionUpdateThread() = ActionUpdateThread.BGT

    override fun update(event: AnActionEvent) {
        event.presentation.isEnabled = event.project != null && event.getData(CommonDataKeys.EDITOR) != null
    }

    override fun actionPerformed(event: AnActionEvent) {
        val project = event.project ?: return
        val editor = event.getData(CommonDataKeys.EDITOR) ?: return
        InlineEditPopup(project, editor).show()
    }
}

private class InlineEditPopup(private val project: Project, private val editor: Editor) {
    private val app = ApplicationManager.getApplication()
    private val document = editor.document
    private val hasSelection = editor.selectionModel.hasSelection()
    private val startOffset = if (hasSelection) editor.selectionModel.selectionStart else editor.caretModel.offset
    private val endOffset = if (hasSelection) editor.selectionModel.selectionEnd else startOffset
    private val selectedText = document.getText(TextRange(startOffset, endOffset))
    private val caretLine = document.getLineNumber(startOffset)
    private val caretColumn = startOffset - document.getLineStartOffset(caretLine)
    private val caretSymbol: String = extractSymbolAtOffset(document.charsSequence, startOffset)
    private val caretContext: String = if (hasSelection) "" else buildCaretContext(document.charsSequence, document, caretLine)
    private val marker = document.createRangeMarker(startOffset, endOffset).apply {
        isGreedyToLeft = false
        isGreedyToRight = false
    }
    private val virtualFile = FileDocumentManager.getInstance().getFile(document)
    private val fileName = virtualFile?.name ?: "snippet"
    private val language = virtualFile?.fileType?.name ?: "text"
    private val requests = InlineEditRequests()
    private val responseBuffer = StringBuilder()
    private var replacement: String? = null
    private var closed = false
    private lateinit var popup: JBPopup

    private val cardBg = JBColor(Color(0xFF, 0xFF, 0xFF), Color(0x2B, 0x2D, 0x30))
    private val borderColor = JBColor(Color(0xC9, 0xCC, 0xD6), Color(0x4E, 0x51, 0x57))
    private val focusColor = JBColor(Color(0x35, 0x74, 0xF0), Color(0x35, 0x74, 0xF0))
    private val mutedColor = JBColor(Color(0x6C, 0x70, 0x7E), Color(0x86, 0x8A, 0x91))
    private val errorColor = JBColor(Color(0xDB, 0x3B, 0x4B), Color(0xF7, 0x54, 0x64))
    private val outputBg = JBColor(Color(0xF7, 0xF8, 0xFA), Color(0x1E, 0x1F, 0x22))

    private val root = JPanel(BorderLayout(0, JBUI.scale(8))).apply {
        background = cardBg
        border = JBUI.Borders.compound(
            JBUI.Borders.customLine(borderColor, 1),
            JBUI.Borders.empty(10, 12, 10, 12)
        )
    }

    private val inputField = JBTextField().apply {
        emptyText.text = if (hasSelection) "输入问题或修改指令，回车发送…" else "输入问题或要生成的代码，回车发送…"
        border = JBUI.Borders.compound(
            JBUI.Borders.customLine(focusColor, 1),
            JBUI.Borders.empty(5, 8)
        )
    }
    private val sendButton = JButton("→").apply {
        toolTipText = "发送 (Enter)"
        accessibleContext.accessibleName = "发送"
        isEnabled = false
        preferredSize = Dimension(JBUI.scale(38), JBUI.scale(30))
    }
    private val modelCombo = ComboBox<ModelOption>().apply {
        isEnabled = false
        accessibleContext.accessibleName = "模型"
        font = font.deriveFont(font.size2D - 1f)
        maximumSize = Dimension(JBUI.scale(220), JBUI.scale(24))
    }
    private val contextLabel = JBLabel(
        when {
            hasSelection -> "编辑当前选区"
            caretSymbol.isNotEmpty() -> "光标行 ${caretLine + 1} · $caretSymbol"
            else -> "光标行 ${caretLine + 1}"
        }
    ).apply {
        foreground = mutedColor
        font = font.deriveFont(font.size2D - 1f)
    }
    private val hintLabel = JBLabel("esc 关闭").apply {
        foreground = mutedColor
        font = font.deriveFont(font.size2D - 1f)
    }
    private val statusLabel = JBLabel("").apply {
        foreground = mutedColor
        font = font.deriveFont(font.size2D - 1f)
    }
    private val outputArea = JEditorPane("text/html", "").apply {
        isEditable = false
        putClientProperty(JEditorPane.HONOR_DISPLAY_PROPERTIES, true)
        background = outputBg
        border = JBUI.Borders.empty(8, 10)
    }
    private val outputScroll = JBScrollPane(outputArea).apply {
        border = JBUI.Borders.customLine(borderColor, 1)
        preferredSize = Dimension(JBUI.scale(540), JBUI.scale(240))
    }
    private val applyButton = JButton(if (hasSelection) "替换选区" else "插入代码").apply { isEnabled = false }
    private val copyButton = JButton("复制").apply { isEnabled = false }
    private val stopButton = JButton("停止").apply { isVisible = false }
    private val resultPanel = createResultPanel()

    private fun createTopPanel(): JPanel {
        val inputRow = JPanel(BorderLayout(JBUI.scale(6), 0)).apply {
            isOpaque = false
            add(inputField, BorderLayout.CENTER)
            add(sendButton, BorderLayout.EAST)
        }

        val metaLeft = JPanel(FlowLayout(FlowLayout.LEFT, JBUI.scale(8), 0)).apply {
            isOpaque = false
            add(modelCombo)
            add(contextLabel)
        }
        val metaRow = JPanel(BorderLayout()).apply {
            isOpaque = false
            add(metaLeft, BorderLayout.WEST)
            add(hintLabel, BorderLayout.EAST)
        }

        val topPanel = JPanel(BorderLayout(0, JBUI.scale(6))).apply {
            isOpaque = false
            add(inputRow, BorderLayout.NORTH)
            add(metaRow, BorderLayout.SOUTH)
        }
        return topPanel

    }

    private fun createResultPanel(): JPanel {
        val actionBar = JPanel(FlowLayout(FlowLayout.RIGHT, JBUI.scale(6), 0)).apply {
            isOpaque = false
            add(stopButton)
            add(copyButton)
            add(applyButton)
        }
        val footerRow = JPanel(BorderLayout()).apply {
            isOpaque = false
            add(statusLabel, BorderLayout.WEST)
            add(actionBar, BorderLayout.EAST)
        }
        return JPanel(BorderLayout(0, JBUI.scale(6))).apply {
            isOpaque = false
            isVisible = false
            border = JBUI.Borders.compound(
                JBUI.Borders.customLine(borderColor, 1, 0, 0, 0),
                JBUI.Borders.emptyTop(6)
            )
            add(outputScroll, BorderLayout.CENTER)
            add(footerRow, BorderLayout.SOUTH)
        }

    }

    fun show() {
        root.add(createTopPanel(), BorderLayout.NORTH)
        root.add(resultPanel, BorderLayout.CENTER)
        sendButton.addActionListener { submit() }
        inputField.addActionListener { submit() }
        stopButton.addActionListener {
            cancelActive()
            finish("已停止")
        }
        copyButton.addActionListener {
            CopyPasteManager.getInstance().setContents(StringSelection(responseBuffer.toString()))
            statusLabel.text = "已复制"
        }
        applyButton.addActionListener { applyReplacement() }

        popup = JBPopupFactory.getInstance()
            .createComponentPopupBuilder(root, inputField)
            .setRequestFocus(true)
            .setCancelOnClickOutside(true)
            .setCancelOnOtherWindowOpen(true)
            .setCancelKeyEnabled(true)
            .setMovable(true)
            .setResizable(true)
            .addListener(object : JBPopupListener {
                override fun onClosed(event: LightweightWindowEvent) {
                    closed = true
                    cancelActive()
                    marker.dispose()
                }
            })
            .createPopup()

        val point = editor.visualPositionToXY(editor.offsetToVisualPosition(startOffset))
        root.doLayout()
        val naturalHeight = root.preferredSize.height
        val popupWidth = JBUI.scale(560)
        root.preferredSize = Dimension(popupWidth, naturalHeight)
        val aboveY = point.y - naturalHeight - JBUI.scale(8)
        val y = if (aboveY >= 0) aboveY else point.y + editor.lineHeight + JBUI.scale(4)
        val x = maxOf(0, minOf(point.x, editor.contentComponent.width - popupWidth - JBUI.scale(12)))
        popup.show(RelativePoint(editor.contentComponent, Point(x, y)))
        loadModels()
    }

    private fun loadModels() {
        app.executeOnPooledThread {
            val options = runCatching {
                service<DevFerrySettings>().store.list()
                    .map { it.asJsonObject }
                    .map { ModelOption(it["id"].asString, "${it["name"].asString} · ${it["modelId"].asString}") }
            }.getOrDefault(emptyList())

            app.invokeLater {
                if (closed) return@invokeLater
                modelCombo.removeAllItems()
                options.forEach { modelCombo.addItem(it) }
                modelCombo.isEnabled = options.isNotEmpty()
                sendButton.isEnabled = options.isNotEmpty()
                if (options.isEmpty()) modelCombo.addItem(ModelOption("", "暂无可用模型"))
            }
        }
    }

    private fun cancelActive() {
        val cancel = requests.cancel() ?: return
        app.executeOnPooledThread { cancel() }
    }

    private fun setGenerating(generating: Boolean) {
        stopButton.isVisible = generating
        inputField.isEnabled = !generating
        modelCombo.isEnabled = !generating
        sendButton.isEnabled = !generating
    }

    private fun submit() {
        val instruction = inputField.text.trim()
        val model = modelCombo.selectedItem as? ModelOption ?: return
        if (instruction.isEmpty() || model.id.isEmpty()) return
        val request = InlineEditRequest()
        if (!requests.begin(request)) return

        if (!resultPanel.isVisible) {
            resultPanel.isVisible = true
            val collapsedHeight = root.preferredSize.height
            root.preferredSize = Dimension(JBUI.scale(560), maxOf(JBUI.scale(380), collapsedHeight + JBUI.scale(290)))
            root.revalidate()
            popup.pack(true, true)
        }
        responseBuffer.setLength(0)
        outputArea.text = renderInlineMarkdownHtml("", !JBColor.isBright())
        replacement = null
        applyButton.isEnabled = false
        copyButton.isEnabled = false
        statusLabel.foreground = mutedColor
        statusLabel.text = "正在生成…"
        setGenerating(true)

        val prompt = buildPrompt(instruction)
        app.executeOnPooledThread { start(request, model.id, prompt) }
    }

    private fun buildPrompt(instruction: String) = buildString {
        append("File: ").append(fileName).append(" (").append(language).append(")\n")
        if (hasSelection) {
            append("Selected code:\n```").append(language).append('\n')
            append(selectedText)
            if (!selectedText.endsWith("\n")) append('\n')
            append("```\n\n")
        } else {
            append("Cursor position: line ").append(caretLine + 1).append(", column ").append(caretColumn + 1)
            if (caretSymbol.isNotEmpty()) append(" (symbol at cursor: `").append(caretSymbol).append("`)")
            append('\n')
            append("Surrounding code (line marked with >>> is the cursor line):\n```").append(language).append('\n')
            append(caretContext)
            if (!caretContext.endsWith("\n")) append('\n')
            append("```\n\n")
        }
        append("User request:\n").append(instruction).append("\n\n")
        append("If the user asks to insert or replace code, return the code inside a single fenced code block. Otherwise answer concisely about the selected code or the symbol/line at the cursor.")
    }

    private fun start(request: InlineEditRequest, profileId: String, prompt: String) {
        try {
            if (!requests.isCurrent(request)) return
            val (profile, key) = service<DevFerrySettings>().store.get(profileId)
            val payload = json(
                "requestId" to request.id,
                "sessionId" to request.sessionId,
                "profile" to profile,
                "apiKey" to key,
                "messages" to JsonArray().apply { add(json("id" to uuid(), "role" to "user", "content" to prompt)) }
            )
            if (!requests.isCurrent(request) || project.isDisposed) return
            val core = project.service<InlineCoreService>().process()
            if (core.start(payload, { requests.isCurrent(request) }) { event -> receive(request, event) }) {
                request.connected { runCatching { core.cancel(request.id, request.sessionId) } }
            }
        } catch (_: Exception) {
            app.invokeLater { if (requests.finish(request)) finish("启动失败", isError = true) }
        }
    }

    private fun receive(request: InlineEditRequest, event: JsonObject) {
        app.invokeLater {
            when (event["type"].asString) {
                "delta" -> if (requests.isCurrent(request)) showDelta(event["text"].asString)
                "done" -> if (requests.finish(request)) complete()
                "canceled" -> if (requests.finish(request)) finish("已停止")
                "error" -> if (requests.finish(request)) finish(errorMessage(event["category"].asString), isError = true)
            }
        }
    }

    private fun showDelta(text: String) {
        responseBuffer.append(text)
        outputArea.text = renderInlineMarkdownHtml(responseBuffer.toString(), !JBColor.isBright())
        outputArea.caretPosition = outputArea.document.length
    }

    private fun errorMessage(category: String) = when (category) {
        "auth" -> "认证失败，请检查 API Key"
        "rate_limit" -> "供应商限流，请稍后重试"
        "timeout" -> "请求超时"
        "network" -> "网络错误"
        else -> "请求失败"
    }

    private fun finish(message: String, isError: Boolean = false) {
        setGenerating(false)
        copyButton.isEnabled = responseBuffer.isNotEmpty()
        applyButton.isEnabled = replacement != null
        statusLabel.foreground = if (isError) errorColor else mutedColor
        statusLabel.text = message
    }

    private fun complete() {
        outputArea.text = renderInlineMarkdownHtml(responseBuffer.toString(), !JBColor.isBright())
        outputArea.caretPosition = 0
        when (val result = extractCodeReplacement(responseBuffer.toString())) {
            is InlineReplacement.Text -> {
                replacement = result.value
                finish("完成")
            }
            InlineReplacement.Unavailable.EMPTY -> finish("无返回内容")
            InlineReplacement.Unavailable.MULTIPLE_BLOCKS -> finish("回复包含多个代码块，请复制所需内容")
            InlineReplacement.Unavailable.UNCLOSED_BLOCK -> finish("代码块未结束，请复制所需内容")
        }
    }

    private fun applyReplacement() {
        val text = replacement ?: return
        WriteCommandAction.runWriteCommandAction(project, "DevFerry Inline Edit", null, {
            if (marker.isValid && matchesInlineSelection(document.charsSequence, marker.startOffset, marker.endOffset, selectedText)) {
                document.replaceString(marker.startOffset, marker.endOffset, StringUtil.convertLineSeparators(text))
                popup.closeOk(null)
            } else {
                replacement = null
                finish("无法应用：原选区已更改", isError = true)
            }
        })
    }
}

private fun isIdentChar(ch: Char): Boolean = ch.isLetterOrDigit() || ch == '_' || ch == '$'

internal fun extractSymbolAtOffset(text: CharSequence, offset: Int): String {
    if (text.isEmpty()) return ""
    var pos = offset.coerceIn(0, text.length)
    if (pos == text.length || !isIdentChar(text[pos])) {
        if (pos > 0 && isIdentChar(text[pos - 1])) pos-- else return ""
    }
    var start = pos
    while (start > 0 && isIdentChar(text[start - 1])) start--
    var end = pos
    while (end < text.length && isIdentChar(text[end])) end++
    return text.subSequence(start, end).toString().take(80)
}

private fun buildCaretContext(text: CharSequence, document: com.intellij.openapi.editor.Document, caretLine: Int, radius: Int = 15): String {
    val lineCount = document.lineCount
    if (lineCount == 0) return ""
    val from = maxOf(0, caretLine - radius)
    val to = minOf(lineCount - 1, caretLine + radius)
    return buildString {
        for (line in from..to) {
            val lineStart = document.getLineStartOffset(line)
            val lineEnd = document.getLineEndOffset(line)
            val prefix = if (line == caretLine) ">>> " else "    "
            append(prefix).append(line + 1).append(": ").append(text.subSequence(lineStart, lineEnd)).append('\n')
        }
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

private fun formatInlineMarkdown(raw: String, codeBg: String, codeFg: String): String {
    var html = escapeHtml(raw)
    html = Regex("`([^`]+)`").replace(html) { m ->
        "<code style='background:$codeBg;color:$codeFg;padding:1px 3px;font-family:monospace'>${m.groupValues[1]}</code>"
    }
    html = Regex("\\*\\*(.+?)\\*\\*").replace(html) { m -> "<b>${m.groupValues[1]}</b>" }
    return html
}

internal fun renderInlineMarkdownHtml(markdown: String, dark: Boolean): String {
    val bg = if (dark) "#1e1f22" else "#f7f8fa"
    val fg = if (dark) "#dfe1e5" else "#1e2024"
    val muted = if (dark) "#868a91" else "#6c707e"
    val border = if (dark) "#393b40" else "#d9dde5"
    val codeBg = if (dark) "#2b2d30" else "#eceff4"
    val codeFg = if (dark) "#dfe1e5" else "#1e2024"
    val preBg = if (dark) "#2b2d30" else "#1e1f22"
    val preFg = "#dfe1e5"
    val thBg = if (dark) "#2b2d30" else "#eef1f6"

    val body = StringBuilder()
    val lines = markdown.replace("\r\n", "\n").split('\n')
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val trimmed = line.trim()
        when {
            trimmed.startsWith("```") -> {
                i++
                val code = StringBuilder()
                while (i < lines.size && !lines[i].trim().startsWith("```")) {
                    if (code.isNotEmpty()) code.append('\n')
                    code.append(lines[i])
                    i++
                }
                i++
                body.append("<pre style='background:$preBg;color:$preFg;padding:8px;margin:6px 0;font-family:monospace;font-size:11px'>")
                    .append(escapeHtml(code.toString()))
                    .append("</pre>")
            }
            trimmed.startsWith("|") && i + 1 < lines.size && lines[i + 1].trim().matches(Regex("\\|[\\s|:-]+\\|?")) -> {
                val headers = trimmed.trim('|').split('|').map { it.trim() }
                i += 2
                body.append("<table style='border-collapse:collapse;width:100%;margin:6px 0;font-size:12px'><tr>")
                headers.forEach {
                    body.append("<th style='border:1px solid $border;background:$thBg;padding:4px 8px;text-align:left'>")
                        .append(formatInlineMarkdown(it, codeBg, codeFg))
                        .append("</th>")
                }
                body.append("</tr>")
                while (i < lines.size && lines[i].trim().startsWith("|")) {
                    val cells = lines[i].trim().trim('|').split('|').map { it.trim() }
                    body.append("<tr>")
                    cells.forEach {
                        body.append("<td style='border:1px solid $border;padding:4px 8px'>")
                            .append(formatInlineMarkdown(it, codeBg, codeFg))
                            .append("</td>")
                    }
                    body.append("</tr>")
                    i++
                }
                body.append("</table>")
            }
            trimmed.startsWith("### ") -> {
                body.append("<div style='font-weight:bold;font-size:12px;margin:8px 0 3px'>")
                    .append(formatInlineMarkdown(trimmed.removePrefix("### "), codeBg, codeFg))
                    .append("</div>")
                i++
            }
            trimmed.startsWith("## ") -> {
                body.append("<div style='font-weight:bold;font-size:13px;margin:8px 0 4px'>")
                    .append(formatInlineMarkdown(trimmed.removePrefix("## "), codeBg, codeFg))
                    .append("</div>")
                i++
            }
            trimmed.startsWith("# ") -> {
                body.append("<div style='font-weight:bold;font-size:14px;margin:8px 0 4px'>")
                    .append(formatInlineMarkdown(trimmed.removePrefix("# "), codeBg, codeFg))
                    .append("</div>")
                i++
            }
            trimmed.startsWith("- ") || trimmed.startsWith("* ") -> {
                body.append("<ul style='margin:4px 0 4px 16px;padding:0'>")
                while (i < lines.size) {
                    val item = lines[i].trim()
                    if (!item.startsWith("- ") && !item.startsWith("* ")) break
                    body.append("<li style='margin:2px 0'>")
                        .append(formatInlineMarkdown(item.substring(2), codeBg, codeFg))
                        .append("</li>")
                    i++
                }
                body.append("</ul>")
            }
            trimmed.isEmpty() -> {
                body.append("<div style='height:5px'></div>")
                i++
            }
            else -> {
                body.append("<div style='margin:2px 0'>")
                    .append(formatInlineMarkdown(line, codeBg, codeFg))
                    .append("</div>")
                i++
            }
        }
    }
    if (body.isEmpty()) body.append("<span style='color:$muted'>正在生成…</span>")
    return "<html><body style='background:$bg;color:$fg;font-family:-apple-system,Segoe UI,PingFang SC,sans-serif;font-size:12px;line-height:1.5;margin:0;padding:0'>$body</body></html>"
}
