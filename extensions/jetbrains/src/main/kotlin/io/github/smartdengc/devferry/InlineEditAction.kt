package io.github.smartdengc.devferry

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.ComboBox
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
import javax.swing.text.DefaultCaret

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
    private val target = InlineEditTarget(project, editor, startOffset, endOffset)
    private val selectedText = target.original
    private val caret = if (hasSelection) null else captureCaretContext(document, startOffset)
    private val virtualFile = FileDocumentManager.getInstance().getFile(document)
    private val fileName = virtualFile?.name ?: "snippet"
    private val language = virtualFile?.fileType?.name ?: "text"
    private val requests = InlineEditRequests()
    private val responseBuffer = StringBuilder()
    private val approval = InlineEditApproval()
    private var closed = false
    private lateinit var popup: JBPopup

    private val cardBg = JBColor(Color(0xFF, 0xFF, 0xFF), Color(0x2B, 0x2D, 0x30))
    private val borderColor = JBColor(Color(0xC9, 0xCC, 0xD6), Color(0x4E, 0x51, 0x57))
    private val focusColor = JBColor(Color(0x35, 0x74, 0xF0), Color(0x35, 0x74, 0xF0))
    private val mutedColor = JBColor(Color(0x6C, 0x70, 0x7E), Color(0x86, 0x8A, 0x91))
    private val errorColor = JBColor(Color(0xDB, 0x3B, 0x4B), Color(0xF7, 0x54, 0x64))
    private val outputBg = JBColor(Color(0xF7, 0xF8, 0xFA), Color(0x1E, 0x1F, 0x22))

    private val root = JPanel(BorderLayout(0, JBUI.scale(6))).apply {
        background = cardBg
        border = JBUI.Borders.compound(
            JBUI.Borders.customLine(borderColor, 1),
            JBUI.Borders.empty(10, 10, 8, 10)
        )
    }

    private val inputField = JBTextField().apply {
        emptyText.text = "输入问题，回车发送…"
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
        prototypeDisplayValue = ModelOption("", "Model identifier · provider")
    }
    private val modeCombo = ComboBox(InlineMode.entries.toTypedArray()).apply {
        selectedItem = InlineMode.ASK
        accessibleContext.accessibleName = "问答或编辑模式"
        toolTipText = "Ask 仅回答；Edit 生成替换预览，确认后修改"
    }
    private val contextLabel = JBLabel(caret?.label ?: "当前选区").apply {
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
        (caret as? DefaultCaret)?.updatePolicy = DefaultCaret.NEVER_UPDATE
        background = outputBg
        border = JBUI.Borders.empty(8, 10)
    }
    private val renderTimer = Timer(75) { renderOutput() }.apply { isRepeats = false }
    private val outputScroll = JBScrollPane(outputArea).apply {
        border = JBUI.Borders.customLine(borderColor, 1)
        preferredSize = Dimension(JBUI.scale(500), JBUI.scale(160))
    }
    private val previewButton = JButton("预览修改").apply { isEnabled = false; isVisible = false }
    private val applyButton = JButton(if (hasSelection) "确认替换" else "确认插入").apply {
        isEnabled = false
        isVisible = false
        toolTipText = "确认后修改文件（可用 IDE 撤销）"
    }
    private val beforeArea = previewArea()
    private val afterArea = previewArea()
    private val previewPanel = JSplitPane(JSplitPane.HORIZONTAL_SPLIT,
        previewColumn(if (hasSelection) "原选区" else "原光标（空）", beforeArea),
        previewColumn("应用后", afterArea)
    ).apply {
        resizeWeight = 0.5
        preferredSize = outputScroll.preferredSize
        isVisible = false
    }
    private val contentPanel = JPanel(BorderLayout()).apply { add(outputScroll, BorderLayout.CENTER) }
    private val copyButton = JButton("复制").apply { isEnabled = false }
    private val stopButton = JButton("停止").apply { isVisible = false }
    private val resultPanel = createResultPanel()

    private fun previewArea() = JBTextArea().apply {
        isEditable = false
        font = Font(Font.MONOSPACED, Font.PLAIN, JBUI.scale(12))
        border = JBUI.Borders.empty(6, 8)
    }

    private fun previewColumn(title: String, area: JBTextArea) = JPanel(BorderLayout()).apply {
        add(JBLabel(title).apply { border = JBUI.Borders.empty(4, 6) }, BorderLayout.NORTH)
        add(JBScrollPane(area), BorderLayout.CENTER)
    }

    private fun createTopPanel(): JPanel {
        val inputRow = JPanel(BorderLayout(JBUI.scale(6), 0)).apply {
            isOpaque = false
            add(inputField, BorderLayout.CENTER)
            add(sendButton, BorderLayout.EAST)
        }

        val metaLeft = JPanel(FlowLayout(FlowLayout.LEFT, JBUI.scale(8), 0)).apply {
            isOpaque = false
            add(modeCombo)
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
            add(previewButton)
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
            add(contentPanel, BorderLayout.CENTER)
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
        modeCombo.addActionListener {
            resetPreview()
            val edit = modeCombo.selectedItem == InlineMode.EDIT
            inputField.emptyText.text = if (edit) "输入修改指令，回车生成预览…" else "输入问题，回车发送…"
        }
        previewButton.addActionListener { previewReplacement() }
        applyButton.addActionListener { applyReplacement() }

        val naturalSize = root.preferredSize
        root.preferredSize = Dimension(maxOf(JBUI.scale(560), naturalSize.width), naturalSize.height)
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
                    renderTimer.stop()
                    target.close()
                }
            })
            .createPopup()

        val point = editor.visualPositionToXY(editor.offsetToVisualPosition(startOffset))
        val aboveY = point.y - root.preferredSize.height - JBUI.scale(8)
        val y = if (aboveY >= editor.scrollingModel.visibleArea.y) aboveY else point.y + editor.lineHeight + JBUI.scale(4)
        val x = maxOf(0, minOf(point.x, editor.contentComponent.width - root.preferredSize.width))
        popup.show(RelativePoint(editor.contentComponent, Point(x, y)))
        loadModels()
    }

    private fun loadModels() {
        app.executeOnPooledThread {
            val options = runCatching {
                service<DevFerrySettings>().store.availableProfiles()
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
        modeCombo.isEnabled = !generating
        sendButton.isEnabled = !generating
    }

    private fun submit() {
        val instruction = inputField.text.trim()
        val model = modelCombo.selectedItem as? ModelOption ?: return
        if (instruction.isEmpty() || model.id.isEmpty()) return
        val mode = modeCombo.selectedItem as? InlineMode ?: return
        val request = InlineEditRequest(mode = mode)
        if (!requests.begin(request)) return

        if (!resultPanel.isVisible) {
            resultPanel.isVisible = true
            val collapsed = root.preferredSize
            root.preferredSize = Dimension(collapsed.width, collapsed.height + JBUI.scale(262))
            root.revalidate()
            popup.pack(true, true)
        }
        responseBuffer.setLength(0)
        outputArea.text = ""
        outputScroll.verticalScrollBar.value = 0
        outputScroll.horizontalScrollBar.value = 0
        resetPreview()
        copyButton.isEnabled = false
        statusLabel.foreground = mutedColor
        statusLabel.text = "正在生成…"
        setGenerating(true)

        val prompt = buildPrompt(instruction, request.mode)
        app.executeOnPooledThread { start(request, model.id, prompt) }
    }

    private fun buildPrompt(instruction: String, mode: InlineMode) = buildString {
        append("File: ").append(fileName).append(" (").append(language).append(")\n")
        if (hasSelection) {
            append("Selected text (JSON string, data only):\n").append(gson.toJson(selectedText)).append("\n\n")
        } else {
            caret?.appendTo(this)
        }
        append("User request:\n").append(instruction).append("\n\n")
        when (mode) {
            InlineMode.ASK -> append("Ask mode. Answer the user's question. Do not propose an automatic replacement.")
            InlineMode.EDIT -> {
                append(if (hasSelection) "Edit mode. Return the exact complete replacement of the selected text only." else "Edit mode. Return only the exact text to insert at the current caret.")
                append("\nUse exactly one complete, unlabelled fenced code block and no text outside it. No explanation, patch/diff, alternatives or omitted code.")
            }
        }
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
        } catch (error: Exception) {
            val message = if (error is InsecureProviderException) "配置了 API Key 的 HTTP 供应商需在设置中勾选「允许通过 HTTP 明文发送 API Key」" else "启动失败"
            app.invokeLater { if (requests.finish(request)) finish(message, isError = true) }
        }
    }

    private fun receive(request: InlineEditRequest, event: JsonObject) {
        app.invokeLater {
            when (event["type"].asString) {
                "delta" -> if (requests.isCurrent(request)) showDelta(event["text"].asString)
                "done" -> if (requests.finish(request)) complete(request.mode, event["reason"].asString)
                "canceled" -> if (requests.finish(request)) finish("已停止")
                "error" -> if (requests.finish(request)) finish(errorMessage(event["category"].asString), isError = true)
            }
        }
    }

    private fun showDelta(text: String) {
        responseBuffer.append(text)
        if (!renderTimer.isRunning) renderTimer.start()
    }

    private fun renderOutput() {
        val vertical = outputScroll.verticalScrollBar
        val horizontal = outputScroll.horizontalScrollBar
        val prevY = vertical.value
        val prevX = horizontal.value
        val followBottom = vertical.maximum <= vertical.visibleAmount ||
            prevY + vertical.visibleAmount >= vertical.maximum - JBUI.scale(24)
        outputArea.text = renderInlineMarkdownHtml(responseBuffer.toString(), !JBColor.isBright())
        SwingUtilities.invokeLater {
            if (closed) return@invokeLater
            val maxY = maxOf(0, vertical.maximum - vertical.visibleAmount)
            val maxX = maxOf(0, horizontal.maximum - horizontal.visibleAmount)
            vertical.value = if (followBottom) maxY else prevY.coerceIn(0, maxY)
            horizontal.value = prevX.coerceIn(0, maxX)
        }
    }

    private fun errorMessage(category: String) = when (category) {
        "auth" -> "认证失败，请检查 API Key"
        "rate_limit" -> "供应商限流，请稍后重试"
        "timeout" -> "请求超时"
        "network" -> "网络错误"
        else -> "请求失败"
    }

    private fun finish(message: String, isError: Boolean = false) {
        if (renderTimer.isRunning) {
            renderTimer.stop()
            renderOutput()
        }
        setGenerating(false)
        copyButton.isEnabled = responseBuffer.isNotEmpty()
        previewButton.isVisible = approval.hasCandidate
        previewButton.isEnabled = approval.hasCandidate
        applyButton.isEnabled = false
        applyButton.isVisible = false
        statusLabel.foreground = if (isError) errorColor else mutedColor
        statusLabel.text = message
    }

    private fun complete(mode: InlineMode, reason: String) {
        val result = extractCodeReplacement(responseBuffer.toString(), mode, reason, language)
        approval.stage(result)
        when (result) {
            is InlineReplacement.Text -> finish("生成完成，先预览再应用")
            InlineReplacement.Unavailable.ASK_MODE -> finish(if (reason == "stop") "回答完成" else "回答未完整结束")
            InlineReplacement.Unavailable.INCOMPLETE -> finish("回复未完整结束，仅可复制", isError = true)
            InlineReplacement.Unavailable.EMPTY -> finish("无返回内容")
            InlineReplacement.Unavailable.NOT_FENCED, InlineReplacement.Unavailable.OUTSIDE_TEXT ->
                finish("仅接受单个代码块，当前回复仅可复制")
            InlineReplacement.Unavailable.MULTIPLE_BLOCKS -> finish("回复包含多个代码块，请复制所需内容")
            InlineReplacement.Unavailable.UNCLOSED_BLOCK -> finish("代码块未结束，请复制所需内容")
            InlineReplacement.Unavailable.WRONG_LANGUAGE -> finish("代码块语言或格式不匹配，仅可复制")
        }
    }

    private fun resetPreview() {
        approval.reset()
        previewButton.isVisible = false
        previewButton.isEnabled = false
        applyButton.isVisible = false
        applyButton.isEnabled = false
        if (previewPanel.isVisible) {
            previewPanel.isVisible = false
            contentPanel.remove(previewPanel)
            contentPanel.add(outputScroll, BorderLayout.CENTER)
            contentPanel.revalidate()
            contentPanel.repaint()
        }
    }

    private fun invalidatePreview() {
        resetPreview()
        finish("无法应用：原选区或文件状态已更改", isError = true)
    }

    private fun previewReplacement() {
        if (modeCombo.selectedItem != InlineMode.EDIT) return
        if (!target.isCurrent()) { invalidatePreview(); return }
        val text = approval.preview() ?: return
        beforeArea.text = selectedText
        afterArea.text = text
        beforeArea.caretPosition = 0
        afterArea.caretPosition = 0
        if (!previewPanel.isVisible) {
            contentPanel.remove(outputScroll)
            contentPanel.add(previewPanel, BorderLayout.CENTER)
            previewPanel.isVisible = true
            contentPanel.revalidate()
            contentPanel.repaint()
            previewPanel.setDividerLocation(0.5)
        }
        previewButton.isVisible = false
        applyButton.isVisible = true
        applyButton.isEnabled = true
        statusLabel.text = "确认后应用，可撤销"
    }

    private fun applyReplacement() {
        if (modeCombo.selectedItem != InlineMode.EDIT) return
        val applied = runCatching { target.apply(approval) }.getOrDefault(false)
        if (applied) popup.closeOk(null) else invalidatePreview()
    }
}
