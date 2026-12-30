package io.github.smartdengc.devferry

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.application.ApplicationManager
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
import com.intellij.util.ui.JBUI
import java.awt.*
import java.awt.datatransfer.StringSelection
import java.awt.event.ActionEvent
import java.awt.event.KeyEvent
import javax.swing.*

private data class CommentModelOption(val id: String, val label: String) {
    override fun toString(): String = label
}

class AddCommentAction : AnAction() {
    override fun getActionUpdateThread() = ActionUpdateThread.BGT

    override fun update(event: AnActionEvent) {
        event.presentation.isEnabled = event.project != null && event.getData(CommonDataKeys.EDITOR) != null
    }

    override fun actionPerformed(event: AnActionEvent) {
        val project = event.project ?: return
        val editor = event.getData(CommonDataKeys.EDITOR) ?: return
        AddCommentPopup(project, editor).show()
    }
}

private class AddCommentPopup(private val project: Project, private val editor: Editor) {
    private val app = ApplicationManager.getApplication()
    private val document = editor.document
    private val initialStamp = document.modificationStamp
    private val rawStart = if (editor.selectionModel.hasSelection()) {
        editor.selectionModel.selectionStart
    } else {
        editor.caretModel.offset
    }
    private val rawEnd = if (editor.selectionModel.hasSelection()) {
        editor.selectionModel.selectionEnd
    } else {
        rawStart
    }
    private val virtualFile = FileDocumentManager.getInstance().getFile(document)
    private val fileName = virtualFile?.name ?: "snippet"
    private val fileTypeName = virtualFile?.fileType?.name ?: "text"

    private val requests = InlineEditRequests()
    private val responseBuffer = StringBuilder()
    private var currentPlan: CommentPlan = buildPlan(CommentTargetKind.AUTO)
    private var target: CommentInsertTarget = CommentInsertTarget(project, editor, currentPlan)
    private var approvedResult: CommentResult.Text? = null
    private var generating = false
    private var modelsLoaded = false
    private var closed = false
    private lateinit var popup: JBPopup

    private val cardBg = JBColor(Color(0xFF, 0xFF, 0xFF), Color(0x2B, 0x2D, 0x30))
    private val borderColor = JBColor(Color(0xC9, 0xCC, 0xD6), Color(0x4E, 0x51, 0x57))
    private val mutedColor = JBColor(Color(0x6C, 0x70, 0x7E), Color(0x86, 0x8A, 0x91))
    private val errorColor = JBColor(Color(0xDB, 0x3B, 0x4B), Color(0xF7, 0x54, 0x64))
    private val outputBg = JBColor(Color(0xF7, 0xF8, 0xFA), Color(0x1E, 0x1F, 0x22))

    private val root = JPanel(BorderLayout(0, JBUI.scale(8))).apply {
        background = cardBg
        border = JBUI.Borders.compound(
            JBUI.Borders.customLine(borderColor, 1),
            JBUI.Borders.empty(10, 10, 8, 10)
        )
    }

    private val kindCombo = ComboBox(CommentTargetKind.entries.toTypedArray()).apply {
        selectedItem = CommentTargetKind.AUTO
        accessibleContext.accessibleName = "注释目标类型"
        toolTipText = "自动识别或手动指定：类 / 方法 / 单行"
    }
    private val modelCombo = ComboBox<CommentModelOption>().apply {
        isEnabled = false
        accessibleContext.accessibleName = "模型"
        font = font.deriveFont(font.size2D - 1f)
        prototypeDisplayValue = CommentModelOption("", "Model identifier · provider")
    }
    private val badgeLabel = JBLabel(currentPlan.badgeText).apply {
        font = font.deriveFont(Font.BOLD, font.size2D)
    }
    private val hintLabel = JBLabel("Enter 插入 · Esc 关闭").apply {
        foreground = mutedColor
        font = font.deriveFont(font.size2D - 1f)
    }
    private val statusLabel = JBLabel("正在加载模型…").apply {
        foreground = mutedColor
        font = font.deriveFont(font.size2D - 1f)
    }
    private val previewArea = JBTextArea().apply {
        isEditable = false
        background = outputBg
        font = Font(Font.MONOSPACED, Font.PLAIN, JBUI.scale(12))
        border = JBUI.Borders.empty(8, 10)
        text = formatCommentPreview(currentPlan, "")
    }
    private val previewScroll = JBScrollPane(previewArea).apply {
        border = JBUI.Borders.customLine(borderColor, 1)
        preferredSize = Dimension(JBUI.scale(560), JBUI.scale(200))
    }
    private val stopButton = JButton("停止").apply { isVisible = false }
    private val regenerateButton = JButton("重新生成").apply { isEnabled = false }
    private val copyButton = JButton("复制").apply { isEnabled = false }
    private val applyButton = JButton("插入注释").apply {
        isEnabled = false
        toolTipText = "确认后插入注释（Enter，可用 IDE 撤销）"
    }

    private fun buildPlan(kind: CommentTargetKind): CommentPlan =
        resolveCommentPlan(document.text, fileName, fileTypeName, rawStart, rawEnd, kind)

    private fun createTopPanel(): JPanel {
        val headerRow = JPanel(BorderLayout(JBUI.scale(8), 0)).apply {
            isOpaque = false
            add(badgeLabel, BorderLayout.WEST)
            add(hintLabel, BorderLayout.EAST)
        }
        val controlsRow = JPanel(FlowLayout(FlowLayout.LEFT, JBUI.scale(8), 0)).apply {
            isOpaque = false
            add(JBLabel("类型:").apply { foreground = mutedColor })
            add(kindCombo)
            add(JBLabel("模型:").apply { foreground = mutedColor })
            add(modelCombo)
        }
        return JPanel(BorderLayout(0, JBUI.scale(6))).apply {
            isOpaque = false
            add(headerRow, BorderLayout.NORTH)
            add(controlsRow, BorderLayout.SOUTH)
        }
    }

    private fun createFooterPanel(): JPanel {
        val actions = JPanel(FlowLayout(FlowLayout.RIGHT, JBUI.scale(6), 0)).apply {
            isOpaque = false
            add(stopButton)
            add(regenerateButton)
            add(copyButton)
            add(applyButton)
        }
        return JPanel(BorderLayout(JBUI.scale(8), 0)).apply {
            isOpaque = false
            add(statusLabel, BorderLayout.WEST)
            add(actions, BorderLayout.EAST)
        }
    }

    private fun registerEnterBinding() {
        val inputMap = root.getInputMap(JComponent.WHEN_ANCESTOR_OF_FOCUSED_COMPONENT)
        inputMap.put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, 0), "devferry.applyComment")
        root.actionMap.put("devferry.applyComment", object : AbstractAction() {
            override fun actionPerformed(e: ActionEvent?) {
                tryApplyFromEnter()
            }
        })
    }

    private fun tryApplyFromEnter() {
        val allowed = canApplyCommentWithEnter(
            generating = generating,
            hasCandidate = approvedResult != null,
            targetCurrent = target.isCurrent(),
            anyDropdownOpen = kindCombo.isPopupVisible || modelCombo.isPopupVisible
        )
        if (allowed) applyComment()
    }

    fun show() {
        root.add(createTopPanel(), BorderLayout.NORTH)
        root.add(previewScroll, BorderLayout.CENTER)
        root.add(createFooterPanel(), BorderLayout.SOUTH)
        registerEnterBinding()

        stopButton.addActionListener {
            cancelActive()
            finish("已停止")
        }
        regenerateButton.addActionListener { startGeneration() }
        copyButton.addActionListener {
            val content = approvedResult?.displayText ?: responseBuffer.toString()
            if (content.isNotEmpty()) {
                CopyPasteManager.getInstance().setContents(StringSelection(content))
                statusLabel.foreground = mutedColor
                statusLabel.text = "已复制"
            }
        }
        applyButton.addActionListener { applyComment() }
        kindCombo.addActionListener {
            if (!modelsLoaded) return@addActionListener
            rebuildTargetAndGenerate()
        }

        val naturalSize = root.preferredSize
        root.preferredSize = Dimension(maxOf(JBUI.scale(580), naturalSize.width), naturalSize.height)
        popup = JBPopupFactory.getInstance()
            .createComponentPopupBuilder(root, previewArea)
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
                    target.close()
                }
            })
            .createPopup()

        val anchorOffset = currentPlan.insertOffset.coerceIn(0, document.textLength)
        val point = editor.visualPositionToXY(editor.offsetToVisualPosition(anchorOffset))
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
                    .map { CommentModelOption(it["id"].asString, "${it["name"].asString} · ${it["modelId"].asString}") }
            }.getOrDefault(emptyList())

            app.invokeLater {
                if (closed) return@invokeLater
                modelsLoaded = true
                modelCombo.removeAllItems()
                options.forEach { modelCombo.addItem(it) }
                if (options.isEmpty()) {
                    modelCombo.addItem(CommentModelOption("", "暂无可用模型"))
                    modelCombo.isEnabled = false
                    regenerateButton.isEnabled = false
                    statusLabel.foreground = errorColor
                    statusLabel.text = "请在 DevFerry 供应商设置中配置可用模型"
                    return@invokeLater
                }
                modelCombo.isEnabled = true
                regenerateButton.isEnabled = true
                startGeneration()
            }
        }
    }

    private fun rebuildTargetAndGenerate() {
        cancelActive()
        if (document.modificationStamp != initialStamp || !target.isCurrent()) {
            invalidateTarget()
            return
        }
        val selectedKind = kindCombo.selectedItem as? CommentTargetKind ?: CommentTargetKind.AUTO
        val newPlan = buildPlan(selectedKind)
        target.close()
        currentPlan = newPlan
        target = CommentInsertTarget(project, editor, newPlan)
        badgeLabel.text = newPlan.badgeText
        startGeneration()
    }

    private fun cancelActive() {
        val cancel = requests.cancel() ?: return
        app.executeOnPooledThread { cancel() }
    }

    private fun setGenerating(active: Boolean) {
        generating = active
        stopButton.isVisible = active
        regenerateButton.isEnabled = !active && modelsLoaded && hasUsableModel()
        modelCombo.isEnabled = !active && modelsLoaded && hasUsableModel()
        kindCombo.isEnabled = !active
    }

    private fun hasUsableModel(): Boolean {
        val option = modelCombo.selectedItem as? CommentModelOption ?: return false
        return option.id.isNotEmpty()
    }

    private fun startGeneration() {
        val model = modelCombo.selectedItem as? CommentModelOption ?: return
        if (model.id.isEmpty()) return
        if (!target.isCurrent()) {
            invalidateTarget()
            return
        }
        cancelActive()
        val request = InlineEditRequest(mode = InlineMode.ASK)
        if (!requests.begin(request)) return

        approvedResult = null
        applyButton.isEnabled = false
        copyButton.isEnabled = false
        responseBuffer.setLength(0)
        previewArea.text = formatCommentPreview(currentPlan, "")
        previewArea.caretPosition = 0
        statusLabel.foreground = mutedColor
        statusLabel.text = "正在生成${currentPlan.effectiveKind.displayName()}…"
        setGenerating(true)

        val prompt = buildCommentPrompt(currentPlan)
        val planSnapshot = currentPlan
        app.executeOnPooledThread { send(request, model.id, prompt, planSnapshot) }
    }

    private fun send(request: InlineEditRequest, profileId: String, prompt: String, planSnapshot: CommentPlan) {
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
            if (core.start(payload, { requests.isCurrent(request) }) { event -> receive(request, event, planSnapshot) }) {
                request.connected { runCatching { core.cancel(request.id, request.sessionId) } }
            }
        } catch (error: Exception) {
            val message = if (error is InsecureProviderException) "配置了 API Key 的 HTTP 供应商需在设置中勾选「允许通过 HTTP 明文发送 API Key」" else "启动失败"
            app.invokeLater { if (requests.finish(request)) finish(message, isError = true) }
        }
    }

    private fun receive(request: InlineEditRequest, event: JsonObject, planSnapshot: CommentPlan) {
        app.invokeLater {
            when (event["type"].asString) {
                "delta" -> if (requests.isCurrent(request)) {
                    responseBuffer.append(event["text"].asString)
                    previewArea.text = formatCommentPreview(planSnapshot, responseBuffer.toString())
                    previewArea.caretPosition = 0
                }
                "done" -> if (requests.finish(request)) complete(planSnapshot, event["reason"].asString)
                "canceled" -> if (requests.finish(request)) finish("已停止")
                "error" -> if (requests.finish(request)) finish(errorMessage(event["category"].asString), isError = true)
            }
        }
    }

    private fun errorMessage(category: String) = when (category) {
        "auth" -> "认证失败，请检查 API Key"
        "rate_limit" -> "供应商限流，请稍后重试"
        "timeout" -> "请求超时"
        "network" -> "网络错误"
        else -> "请求失败"
    }

    private fun complete(planSnapshot: CommentPlan, reason: String) {
        when (val result = extractCommentText(responseBuffer.toString(), reason, planSnapshot)) {
            is CommentResult.Text -> {
                approvedResult = result
                previewArea.text = formatCommentPreview(planSnapshot, result.displayText)
                previewArea.caretPosition = 0
                if (!target.isCurrent()) {
                    invalidateTarget()
                    return
                }
                finish("生成完成，按 Enter 或点击插入（可撤销）")
                applyButton.requestFocusInWindow()
            }
            CommentResult.Unavailable.INCOMPLETE -> finish("回复未完整结束，仅可复制或重新生成", isError = true)
            CommentResult.Unavailable.EMPTY -> finish("未返回有效注释内容", isError = true)
            CommentResult.Unavailable.NOT_FENCED,
            CommentResult.Unavailable.OUTSIDE_TEXT,
            CommentResult.Unavailable.MULTIPLE_BLOCKS,
            CommentResult.Unavailable.UNCLOSED_BLOCK -> finish("返回格式异常，仅可复制或重新生成", isError = true)
            CommentResult.Unavailable.NOT_COMMENT -> finish("内容不是合法注释格式，请重试或复制", isError = true)
        }
    }

    private fun finish(message: String, isError: Boolean = false) {
        setGenerating(false)
        copyButton.isEnabled = approvedResult != null || responseBuffer.isNotEmpty()
        applyButton.isEnabled = approvedResult != null && target.isCurrent()
        statusLabel.foreground = if (isError) errorColor else mutedColor
        statusLabel.text = message
    }

    private fun invalidateTarget() {
        approvedResult = null
        applyButton.isEnabled = false
        setGenerating(false)
        statusLabel.foreground = errorColor
        statusLabel.text = "无法插入：文件或目标位置已更改"
    }

    private fun applyComment() {
        val result = approvedResult ?: return
        approvedResult = null
        val applied = runCatching { target.apply(result.insertText) }.getOrDefault(false)
        if (applied) {
            popup.closeOk(null)
        } else {
            invalidateTarget()
        }
    }
}
