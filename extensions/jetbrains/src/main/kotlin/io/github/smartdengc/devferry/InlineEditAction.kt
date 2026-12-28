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
import java.awt.event.KeyAdapter
import java.awt.event.KeyEvent
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import javax.swing.*

@Service(Service.Level.PROJECT)
internal class InlineCoreService : Disposable {
    private var resource: BundledCore? = null
    private var core: CoreProcess? = null

    @Synchronized
    fun process(): CoreProcess {
        core?.let { return it }
        val target = runtimeTarget() ?: error("当前操作系统或架构不受支持")
        val bundled = BundledCore(target)
        check(bundled.matchesHost()) { "缺少或不匹配的运行环境 ($target)" }
        resource = bundled
        return CoreProcess({ bundled.node() }, { bundled.entry() }).also { core = it }
    }

    override fun dispose() {
        val c = synchronized(this) { core.also { core = null } }
        val r = synchronized(this) { resource.also { resource = null } }
        ApplicationManager.getApplication().executeOnPooledThread {
            runCatching { c?.close() }
            runCatching { r?.close() }
        }
    }
}

internal fun extractCodeReplacement(raw: String): String {
    val trimmed = raw.trim()
    val fence = Regex("^```[A-Za-z0-9_+.-]*\\r?\\n([\\s\\S]*?)\\r?\\n```$")
    fence.matchEntire(trimmed)?.let { return it.groupValues[1] }
    val inner = Regex("```[A-Za-z0-9_+.-]*\\r?\\n([\\s\\S]*?)\\r?\\n```")
    inner.find(trimmed)?.let { return it.groupValues[1] }
    return trimmed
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
        showPopup(project, editor)
    }

    private fun showPopup(project: Project, editor: Editor) {
        val document = editor.document
        val selectionModel = editor.selectionModel
        val hasSelection = selectionModel.hasSelection()
        val startOffset = if (hasSelection) selectionModel.selectionStart else editor.caretModel.offset
        val endOffset = if (hasSelection) selectionModel.selectionEnd else startOffset
        val selectedText = if (hasSelection) selectionModel.selectedText.orEmpty() else ""
        val marker = document.createRangeMarker(startOffset, endOffset)
        marker.isGreedyToLeft = false
        marker.isGreedyToRight = false
        val virtualFile = FileDocumentManager.getInstance().getFile(document)
        val fileName = virtualFile?.name ?: "snippet"
        val language = virtualFile?.fileType?.name ?: "text"

        val settings = service<DevFerrySettings>()
        val modelOptions = runCatching {
            settings.store.list()
                .map { it.asJsonObject }
                .filter { bool(it["hasKey"]) }
                .map { ModelOption(it["id"].asString, "${it["name"].asString} · ${it["modelId"].asString}") }
        }.getOrDefault(emptyList())

        val cardBg = JBColor(Color(0xFF, 0xFF, 0xFF), Color(0x2B, 0x2D, 0x30))
        val borderColor = JBColor(Color(0xC9, 0xCC, 0xD6), Color(0x4E, 0x51, 0x57))
        val focusColor = JBColor(Color(0x35, 0x74, 0xF0), Color(0x35, 0x74, 0xF0))
        val mutedColor = JBColor(Color(0x6C, 0x70, 0x7E), Color(0x86, 0x8A, 0x91))
        val errorColor = JBColor(Color(0xDB, 0x3B, 0x4B), Color(0xF7, 0x54, 0x64))
        val outputBg = JBColor(Color(0xF7, 0xF8, 0xFA), Color(0x1E, 0x1F, 0x22))

        val root = JPanel(BorderLayout(0, JBUI.scale(6))).apply {
            background = cardBg
            border = JBUI.Borders.compound(
                JBUI.Borders.customLine(borderColor, 1),
                JBUI.Borders.empty(10, 10, 8, 10)
            )
            preferredSize = Dimension(JBUI.scale(520), JBUI.scale(76))
        }

        val inputField = JBTextField().apply {
            emptyText.text = if (hasSelection) "输入问题或修改指令，回车发送…" else "输入问题或要生成的代码，回车发送…"
            border = JBUI.Borders.compound(
                JBUI.Borders.customLine(focusColor, 1),
                JBUI.Borders.empty(5, 8)
            )
        }
        val sendButton = JButton("→").apply {
            toolTipText = "发送 (Enter)"
            isEnabled = modelOptions.isNotEmpty()
            preferredSize = Dimension(JBUI.scale(38), JBUI.scale(30))
        }
        val inputRow = JPanel(BorderLayout(JBUI.scale(6), 0)).apply {
            isOpaque = false
            add(inputField, BorderLayout.CENTER)
            add(sendButton, BorderLayout.EAST)
        }

        val modelCombo = ComboBox<ModelOption>().apply {
            if (modelOptions.isEmpty()) {
                addItem(ModelOption("", "暂无可用模型"))
                isEnabled = false
            } else {
                modelOptions.forEach { addItem(it) }
            }
            font = font.deriveFont(font.size2D - 1f)
            maximumSize = Dimension(JBUI.scale(220), JBUI.scale(24))
        }
        val contextLabel = JBLabel(if (hasSelection) "编辑当前选区" else "在光标处提问").apply {
            foreground = mutedColor
            font = font.deriveFont(font.size2D - 1f)
        }
        val hintLabel = JBLabel("esc 关闭").apply {
            foreground = mutedColor
            font = font.deriveFont(font.size2D - 1f)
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
        root.add(topPanel, BorderLayout.NORTH)

        val statusLabel = JBLabel("").apply {
            foreground = mutedColor
            font = font.deriveFont(font.size2D - 1f)
        }
        val outputArea = JBTextArea().apply {
            isEditable = false
            lineWrap = true
            wrapStyleWord = true
            background = outputBg
            font = Font(Font.MONOSPACED, Font.PLAIN, JBUI.scale(12))
            border = JBUI.Borders.empty(6, 8)
        }
        val outputScroll = JBScrollPane(outputArea).apply {
            border = JBUI.Borders.customLine(borderColor, 1)
            preferredSize = Dimension(JBUI.scale(500), JBUI.scale(160))
        }
        val applyButton = JButton(if (hasSelection) "替换选区" else "插入代码").apply { isEnabled = false }
        val copyButton = JButton("复制").apply { isEnabled = false }
        val stopButton = JButton("停止").apply { isVisible = false }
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
        val resultPanel = JPanel(BorderLayout(0, JBUI.scale(6))).apply {
            isOpaque = false
            isVisible = false
            border = JBUI.Borders.compound(
                JBUI.Borders.customLine(borderColor, 1, 0, 0, 0),
                JBUI.Borders.emptyTop(6)
            )
            add(outputScroll, BorderLayout.CENTER)
            add(footerRow, BorderLayout.SOUTH)
        }
        root.add(resultPanel, BorderLayout.CENTER)

        val closed = AtomicBoolean(false)
        val activeRequest = AtomicReference<Pair<String, String>?>(null)
        val responseBuffer = StringBuilder()

        lateinit var popup: JBPopup

        fun cancelActive() {
            val req = activeRequest.getAndSet(null) ?: return
            ApplicationManager.getApplication().executeOnPooledThread {
                runCatching { project.service<InlineCoreService>().process().cancel(req.first, req.second) }
            }
        }

        fun expandForResult() {
            if (!resultPanel.isVisible) {
                resultPanel.isVisible = true
                root.preferredSize = Dimension(JBUI.scale(520), JBUI.scale(286))
                root.revalidate()
                popup.pack(true, true)
            }
        }

        fun submit() {
            val instruction = inputField.text.trim()
            val selectedModel = modelCombo.selectedItem as? ModelOption ?: return
            if (instruction.isEmpty() || selectedModel.id.isEmpty() || activeRequest.get() != null) return

            expandForResult()
            responseBuffer.setLength(0)
            outputArea.text = ""
            statusLabel.foreground = mutedColor
            statusLabel.text = "正在生成…"
            applyButton.isEnabled = false
            copyButton.isEnabled = false
            stopButton.isVisible = true
            sendButton.isEnabled = false
            inputField.isEnabled = false

            val rid = uuid()
            val sid = uuid()
            activeRequest.set(rid to sid)

            val prompt = buildString {
                if (hasSelection && selectedText.isNotBlank()) {
                    append("File: ").append(fileName).append(" (").append(language).append(")\n")
                    append("Selected code:\n```").append(language).append('\n')
                    append(selectedText)
                    if (!selectedText.endsWith("\n")) append('\n')
                    append("```\n\n")
                    append("User request:\n").append(instruction).append("\n\n")
                    append("If the user asks to modify or rewrite the code, respond ONLY with the replacement code inside a single fenced code block. Otherwise answer concisely.")
                } else {
                    append("File: ").append(fileName).append(" (").append(language).append(")\n")
                    append("User request:\n").append(instruction).append("\n\n")
                    append("If the user asks for code to insert, wrap it in a single fenced code block. Otherwise answer concisely.")
                }
            }

            ApplicationManager.getApplication().executeOnPooledThread {
                try {
                    val (profile, apiKey) = settings.store.get(selectedModel.id)
                    val request = json(
                        "requestId" to rid,
                        "sessionId" to sid,
                        "profile" to profile,
                        "apiKey" to apiKey,
                        "messages" to JsonArray().apply {
                            add(json("id" to uuid(), "role" to "user", "content" to prompt))
                        }
                    )
                    project.service<InlineCoreService>().process().start(request) { msg ->
                        if (closed.get() || activeRequest.get()?.first != rid) return@start
                        val type = msg["type"]?.asString ?: return@start
                        ApplicationManager.getApplication().invokeLater {
                            if (closed.get() || activeRequest.get()?.first != rid) return@invokeLater
                            when (type) {
                                "delta" -> {
                                    responseBuffer.append(msg["text"].asString)
                                    outputArea.text = responseBuffer.toString()
                                    outputArea.caretPosition = outputArea.document.length
                                }
                                "done" -> {
                                    activeRequest.set(null)
                                    stopButton.isVisible = false
                                    sendButton.isEnabled = true
                                    inputField.isEnabled = true
                                    val hasContent = responseBuffer.isNotBlank()
                                    applyButton.isEnabled = hasContent
                                    copyButton.isEnabled = hasContent
                                    statusLabel.foreground = mutedColor
                                    statusLabel.text = if (hasContent) "完成" else "无返回内容"
                                }
                                "canceled" -> {
                                    activeRequest.set(null)
                                    stopButton.isVisible = false
                                    sendButton.isEnabled = true
                                    inputField.isEnabled = true
                                    val hasContent = responseBuffer.isNotBlank()
                                    applyButton.isEnabled = hasContent
                                    copyButton.isEnabled = hasContent
                                    statusLabel.foreground = mutedColor
                                    statusLabel.text = "已停止"
                                }
                                "error" -> {
                                    activeRequest.set(null)
                                    stopButton.isVisible = false
                                    sendButton.isEnabled = true
                                    inputField.isEnabled = true
                                    statusLabel.foreground = errorColor
                                    statusLabel.text = when (msg["category"]?.asString) {
                                        "auth" -> "认证失败，请检查 API Key"
                                        "rate_limit" -> "供应商限流，请稍后重试"
                                        "timeout" -> "请求超时"
                                        "network" -> "网络错误"
                                        else -> "请求失败"
                                    }
                                }
                            }
                        }
                    }
                } catch (e: Exception) {
                    activeRequest.set(null)
                    ApplicationManager.getApplication().invokeLater {
                        if (closed.get()) return@invokeLater
                        stopButton.isVisible = false
                        sendButton.isEnabled = true
                        inputField.isEnabled = true
                        statusLabel.foreground = errorColor
                        statusLabel.text = e.message?.take(60) ?: "启动失败"
                    }
                }
            }
        }

        sendButton.addActionListener { submit() }
        stopButton.addActionListener { cancelActive() }
        copyButton.addActionListener {
            val content = extractCodeReplacement(responseBuffer.toString())
            if (content.isNotEmpty()) {
                CopyPasteManager.getInstance().setContents(StringSelection(content))
                statusLabel.foreground = mutedColor
                statusLabel.text = "已复制"
            }
        }
        applyButton.addActionListener {
            val replacement = extractCodeReplacement(responseBuffer.toString())
            if (replacement.isEmpty() || !marker.isValid) {
                statusLabel.foreground = errorColor
                statusLabel.text = "无法应用：选区已失效"
                return@addActionListener
            }
            WriteCommandAction.runWriteCommandAction(project, "DevFerry Inline Edit", null, {
                document.replaceString(marker.startOffset, marker.endOffset, replacement)
            })
            popup.closeOk(null)
        }
        inputField.addKeyListener(object : KeyAdapter() {
            override fun keyPressed(e: KeyEvent) {
                if (e.keyCode == KeyEvent.VK_ENTER && !e.isShiftDown) {
                    e.consume()
                    submit()
                }
            }
        })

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
                    closed.set(true)
                    cancelActive()
                    marker.dispose()
                }
            })
            .createPopup()

        val visualPoint = editor.visualPositionToXY(editor.offsetToVisualPosition(startOffset))
        val targetY = maxOf(0, visualPoint.y - JBUI.scale(92))
        val targetX = maxOf(0, minOf(visualPoint.x, editor.contentComponent.width - JBUI.scale(540)))
        val showPoint = RelativePoint(editor.contentComponent, Point(targetX, targetY))
        popup.show(showPoint)
    }
}
