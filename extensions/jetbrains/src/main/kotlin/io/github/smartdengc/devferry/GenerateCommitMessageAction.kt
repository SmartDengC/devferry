package io.github.smartdengc.devferry

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.intellij.icons.AllIcons
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.components.service
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.ui.DialogBuilder
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.util.CheckedDisposable
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.vcs.CheckinProjectPanel
import com.intellij.openapi.vcs.CommitMessageI
import com.intellij.openapi.vcs.VcsDataKeys
import com.intellij.openapi.vcs.VcsException
import com.intellij.openapi.vcs.changes.Change
import com.intellij.openapi.vcs.changes.ChangeListManager
import com.intellij.openapi.vcs.ui.Refreshable
import com.intellij.ui.components.JBLabel
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import java.awt.Dimension
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicBoolean
import javax.swing.JPanel

class GenerateCommitMessageAction : AnAction(
    "Generate Commit Message with DevFerry",
    "Generate commit message from selected changes using DevFerry",
    AllIcons.Actions.IntentionBulb
) {
    init {
        isEnabledInModalContext = true
    }

    override fun getActionUpdateThread() = ActionUpdateThread.BGT

    private fun resolveControl(event: AnActionEvent): CommitMessageI? {
        VcsDataKeys.COMMIT_MESSAGE_CONTROL.getData(event.dataContext)?.let { return it }
        val messageUi = VcsDataKeys.COMMIT_WORKFLOW_UI.getData(event.dataContext)?.commitMessageUi ?: return null
        return CommitMessageI { messageUi.text = it.orEmpty() }
    }

    override fun update(event: AnActionEvent) {
        val project = event.project
        event.presentation.isVisible = project != null
        event.presentation.isEnabled = project != null && resolveControl(event) != null &&
            !project.service<CommitGenerations>().isRunning()
    }

    override fun actionPerformed(event: AnActionEvent) {
        val project = event.project ?: return
        val control = resolveControl(event) ?: return
        val generations = project.service<CommitGenerations>()
        if (generations.isRunning()) return
        val files = selectedFiles(event, project)
        if (files.isEmpty()) {
            Messages.showInfoMessage(project, "请先勾选需要提交的文件。", "DevFerry")
            return
        }
        val profileId = chooseModel(project) ?: return
        val request = CommitGeneration()
        val lifetime = Disposer.newCheckedDisposable("DevFerry commit generation")
        val parent = control as? Disposable ?: event.getData(VcsDataKeys.COMMIT_WORKFLOW_UI) ?: project
        if (!Disposer.tryRegister(parent, lifetime)) return
        if (!generations.begin(request)) {
            Disposer.dispose(lifetime)
            return
        }
        GenerateCommitTask(project, control, generations, request, profileId, files, lifetime).queue()
    }

    private fun selectedFiles(event: AnActionEvent, project: Project): List<CommitDiffFile> {
        val workflow = VcsDataKeys.COMMIT_WORKFLOW_UI.getData(event.dataContext)
        val panel = Refreshable.PANEL_KEY.getData(event.dataContext) as? CheckinProjectPanel
        val changes = workflow?.getIncludedChanges() ?: panel?.selectedChanges?.toList()
            ?: event.getData(VcsDataKeys.CHANGES)?.toList()
            ?: ChangeListManager.getInstance(project).defaultChangeList.changes.toList()
        val tracked = changes.flatMap { listOfNotNull(it.beforeRevision?.file?.path, it.afterRevision?.file?.path) }.toSet()
        val unversioned = workflow?.getIncludedUnversionedFiles()?.map { it.path }
            ?: panel?.virtualFiles.orEmpty().map { it.path }.filterNot(tracked::contains)
        return changes.mapNotNull { it.toDiffFile(project) } +
            unversioned.map { CommitDiffFile("Added", relativePath(project, it)) }
    }

    private fun chooseModel(project: Project): String? {
        val profiles = try {
            service<DevFerrySettings>().store.availableProfiles()
        } catch (error: ProcessCanceledException) {
            throw error
        } catch (_: Exception) {
            Messages.showWarningDialog(project, "读取模型配置失败，请检查 DevFerry 供应商设置。", "DevFerry")
            return null
        }
        if (profiles.isEmpty()) {
            Messages.showInfoMessage(project, "请在 DevFerry 供应商设置中配置可用模型。", "DevFerry")
            return null
        }
        val labels = profiles.map {
            "%s · %s (%s)".format(it["name"].asString, it["modelId"].asString, it["baseUrl"].asString)
        }.toTypedArray()
        val models = ComboBox(labels).apply {
            accessibleContext.accessibleName = "Commit 信息模型"
            val metrics = getFontMetrics(font)
            val maxLabelWidth = labels.maxOfOrNull { metrics.stringWidth(it) } ?: 0
            val targetWidth = (maxLabelWidth + JBUI.scale(56)).coerceIn(JBUI.scale(420), JBUI.scale(720))
            val height = preferredSize.height
            minimumSize = Dimension(targetWidth, height)
            preferredSize = Dimension(targetWidth, height)
        }
        val dialog = DialogBuilder(project).apply {
            setTitle("选择生成 Commit 信息的模型")
            setCenterPanel(JPanel(BorderLayout(0, JBUI.scale(8))).apply {
                add(JBLabel("所选变更将发送给此模型。"), BorderLayout.NORTH)
                add(models, BorderLayout.CENTER)
            })
            setPreferredFocusComponent(models)
        }
        if (!dialog.showAndGet()) return null
        return profiles.getOrNull(models.selectedIndex)?.get("id")?.asString
    }
}

private fun Change.toDiffFile(project: Project): CommitDiffFile? {
    val before = beforeRevision
    val after = afterRevision
    val path = (after?.file ?: before?.file)?.path ?: return null
    val status = when {
        before == null -> "Added"
        after == null -> "Deleted"
        isMoved || isRenamed -> "Renamed"
        else -> "Modified"
    }
    return CommitDiffFile(status, relativePath(project, path)) {
        try {
            summarizeDiff(before?.content, after?.content)
        } catch (_: VcsException) {
            ""
        }
    }
}

private fun relativePath(project: Project, rawPath: String): String {
    val base = project.basePath ?: return rawPath
    return runCatching {
        val basePath = Path.of(base).normalize()
        val fullPath = Path.of(rawPath).normalize()
        if (fullPath.startsWith(basePath)) basePath.relativize(fullPath).toString().replace('\\', '/') else rawPath
    }.getOrDefault(rawPath)
}

private class GenerateCommitTask(
    project: Project,
    private val control: CommitMessageI,
    private val generations: CommitGenerations,
    private val request: CommitGeneration,
    private val profileId: String,
    private val files: List<CommitDiffFile>,
    private val lifetime: CheckedDisposable
) : Task.Backgroundable(project, "DevFerry: 正在生成 Commit 信息…", true) {
    private val owner = project
    private val app = ApplicationManager.getApplication()
    private val partialQueued = AtomicBoolean()
    @Volatile private var startedTask = false

    override fun run(indicator: ProgressIndicator) {
        startedTask = true
        val isCanceled = { indicator.isCanceled || lifetime.isDisposed || owner.isDisposed }
        try {
            indicator.isIndeterminate = true
            indicator.text = "正在读取变更内容…"
            val diffSummary = formatCommitDiff(files, indicator::checkCanceled)
            indicator.checkCanceled()
            indicator.text = "正在调用模型生成 Commit 信息…"
            generate(diffSummary, isCanceled)
        } catch (error: ProcessCanceledException) {
            request.cancel()
            throw error
        } catch (_: InterruptedException) {
            request.cancel()
            Thread.currentThread().interrupt()
        } catch (_: InsecureProviderException) {
            request.fail("配置了 API Key 的 HTTP 供应商需在设置中勾选「允许通过 HTTP 明文发送 API Key」。")
        } catch (_: Exception) {
            request.fail("生成 Commit 信息失败，请检查模型配置和 DevFerry 运行环境。")
        } finally {
            app.invokeLater({ finishOnEdt(isCanceled) }, ModalityState.any())
        }
    }

    override fun onCancel() = release()

    override fun onFinished() {
        if (!startedTask) release()
    }

    private fun release() {
        request.cancel()
        generations.finish(request)
        if (!lifetime.isDisposed) Disposer.dispose(lifetime)
    }

    private fun finishOnEdt(isCanceled: () -> Boolean) {
        val error = try {
            request.writeFinal(isCanceled, control::setCommitMessage)
        } finally {
            release()
        }
        if (error != null) Messages.showWarningDialog(owner, error, "DevFerry")
    }

    private fun generate(diff: String, isCanceled: () -> Boolean) {
        val (profile, apiKey) = service<DevFerrySettings>().store.get(profileId)
        val payload = json(
            "requestId" to request.id,
            "sessionId" to request.sessionId,
            "profile" to profile,
            "apiKey" to apiKey,
            "messages" to JsonArray().apply {
                add(json("id" to uuid(), "role" to "user", "content" to commitPrompt(diff)))
            }
        )
        val canStart = { !isCanceled() && request.isStreaming() }
        if (!canStart()) return
        val core = owner.service<InlineCoreService>().process()
        if (!core.start(payload, canStart) { receive(it, isCanceled) }) return
        try {
            while (!isCanceled() && !request.awaitTerminal()) {
                // A bounded wait allows progress cancellation even when the provider sends no deltas.
            }
        } finally {
            if (isCanceled() || request.isStreaming()) {
                request.cancel()
                runCatching { core.cancel(request.id, request.sessionId) }
            }
        }
    }

    private fun receive(event: JsonObject, isCanceled: () -> Boolean) {
        if (isCanceled() || !request.isStreaming()) return
        when (event["type"].asString) {
            "delta" -> queueDelta(event["text"].asString, isCanceled)
            "done" -> {
                if (event["reason"].asString == "stop") request.complete()
                else request.fail("模型回复未完整结束。")
            }
            "canceled" -> request.cancel()
            "error" -> request.fail(commitError(event["category"].asString))
        }
    }

    private fun queueDelta(text: String, isCanceled: () -> Boolean) {
        if (!request.append(text) || !partialQueued.compareAndSet(false, true)) return
        app.invokeLater({
            partialQueued.set(false)
            request.writePartial(isCanceled, control::setCommitMessage)
        }, ModalityState.any())
    }
}

private fun commitError(category: String) = when (category) {
    "auth" -> "认证失败，请检查 API Key。"
    "rate_limit" -> "供应商限流，请稍后重试。"
    "timeout" -> "模型请求超时。"
    "network" -> "网络连接失败。"
    else -> "生成 Commit 信息失败。"
}

private fun commitPrompt(diff: String) = """
    根据所选 Git 变更生成中文 Conventional Commits 消息。
    第一行使用 <type>(<scope>): <简短中文摘要>，建议 25 字以内。
    type 可用 feat、fix、refactor、docs、test、style、perf、chore、build、ci。
    scope 使用变更模块或目录，跨多个不相关模块时可以省略。
    标题后空一行，用 1–5 条以 "- " 开头的条目说明具体改动。
    只输出消息正文，不使用代码围栏，只根据下方变更内容生成。
""".trimIndent() + "\n\n" + diff
