package io.github.smartdengc.devferry

import com.google.gson.JsonArray
import com.intellij.icons.AllIcons
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.components.service
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.vcs.CheckinProjectPanel
import com.intellij.openapi.vcs.CommitMessageI
import com.intellij.openapi.vcs.VcsDataKeys
import com.intellij.openapi.vcs.changes.Change
import com.intellij.openapi.vcs.changes.ChangeListManager
import com.intellij.openapi.vcs.ui.Refreshable
import com.intellij.openapi.vfs.VirtualFile
import java.nio.file.Path
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

private const val MAX_DIFF_FILES = 20
private const val MAX_DIFF_CHARS = 12_000
private const val MAX_FILE_LINES = 80

internal fun cleanCommitMessage(raw: String): String {
    var text = raw.trim()
    val fence = Regex("^```[A-Za-z0-9_-]*\\r?\\n([\\s\\S]*?)\\r?\\n```$")
    fence.matchEntire(text)?.let { text = it.groupValues[1].trim() }
    return text
}

internal fun summarizeDiff(before: String?, after: String?, maxLines: Int = MAX_FILE_LINES): String {
    val oldLines = before?.lines() ?: emptyList()
    val newLines = after?.lines() ?: emptyList()
    if (before == null) {
        return newLines.take(maxLines).joinToString("\n") { "+ $it" } +
            if (newLines.size > maxLines) "\n... (+${newLines.size - maxLines} more lines)" else ""
    }
    if (after == null) {
        return oldLines.take(maxLines).joinToString("\n") { "- $it" } +
            if (oldLines.size > maxLines) "\n... (-${oldLines.size - maxLines} more lines)" else ""
    }
    val prefix = oldLines.zip(newLines).takeWhile { (a, b) -> a == b }.count()
    var suffix = 0
    while (suffix < oldLines.size - prefix && suffix < newLines.size - prefix &&
        oldLines[oldLines.size - 1 - suffix] == newLines[newLines.size - 1 - suffix]
    ) {
        suffix++
    }
    val removed = oldLines.subList(prefix, oldLines.size - suffix)
    val added = newLines.subList(prefix, newLines.size - suffix)
    if (removed.isEmpty() && added.isEmpty()) return ""
    val out = mutableListOf<String>()
    out += "@@ line ${prefix + 1} @@"
    removed.forEach { if (out.size < maxLines) out += "- $it" }
    added.forEach { if (out.size < maxLines) out += "+ $it" }
    val total = removed.size + added.size + 1
    if (total > maxLines) out += "... (${total - maxLines} more changed lines)"
    return out.joinToString("\n")
}

class GenerateCommitMessageAction : AnAction(
    "Generate Commit Message with DevFerry",
    "Generate commit message from selected changes using DevFerry",
    AllIcons.Actions.IntentionBulb
) {
    private val running = AtomicBoolean(false)

    init {
        isEnabledInModalContext = true
    }

    override fun getActionUpdateThread() = ActionUpdateThread.BGT

    private fun resolveControl(event: AnActionEvent): CommitMessageI? {
        VcsDataKeys.COMMIT_MESSAGE_CONTROL.getData(event.dataContext)?.let { return it }
        val messageUi = VcsDataKeys.COMMIT_WORKFLOW_UI.getData(event.dataContext)?.commitMessageUi ?: return null
        return object : CommitMessageI {
            override fun setCommitMessage(text: String?) {
                messageUi.text = text.orEmpty()
            }
        }
    }

    override fun update(event: AnActionEvent) {
        val hasControl = resolveControl(event) != null
        event.presentation.isEnabled = event.project != null && hasControl && !running.get()
        event.presentation.isVisible = event.project != null
    }

    override fun actionPerformed(event: AnActionEvent) {
        val project = event.project ?: return
        val control = resolveControl(event) ?: return
        val panel = Refreshable.PANEL_KEY.getData(event.dataContext) as? CheckinProjectPanel
        val workflowUi = VcsDataKeys.COMMIT_WORKFLOW_UI.getData(event.dataContext)
        val changes: List<Change> = when {
            panel != null -> panel.selectedChanges.toList()
            workflowUi != null -> workflowUi.getIncludedChanges()
            else -> VcsDataKeys.CHANGES.getData(event.dataContext)?.toList()
                ?.takeIf { it.isNotEmpty() }
                ?: ChangeListManager.getInstance(project).defaultChangeList.changes.toList()
        }
        val unversioned: List<VirtualFile> = if (changes.isEmpty() && panel != null) {
            panel.virtualFiles.toList()
        } else {
            emptyList()
        }
        if (changes.isEmpty() && unversioned.isEmpty()) {
            Messages.showInfoMessage(project, "请先勾选需要提交的文件。", "DevFerry")
            return
        }

        val profiles = runCatching {
            service<DevFerrySettings>().store.list().map { it.asJsonObject }
        }.getOrDefault(emptyList())
        if (profiles.isEmpty()) {
            Messages.showInfoMessage(project, "请先在 DevFerry 供应商设置中配置模型。", "DevFerry")
            return
        }
        val profileId = profiles.first()["id"].asString

        if (!running.compareAndSet(false, true)) return

        object : Task.Backgroundable(project, "DevFerry: 正在生成 Commit 信息…", true) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    indicator.isIndeterminate = true
                    indicator.text = "正在读取变更内容…"
                    val diffSummary = buildDiffSummary(project, changes, unversioned)
                    if (diffSummary.isBlank()) {
                        showMessage(project, "未能读取到所选文件的有效变更。")
                        return
                    }
                    indicator.checkCanceled()
                    indicator.text = "正在调用模型生成 Commit 信息…"
                    generate(project, control, profileId, diffSummary, indicator)
                } finally {
                    running.set(false)
                }
            }
        }.queue()
    }

    private fun relativePath(project: Project, rawPath: String): String {
        val base = project.basePath ?: return rawPath
        return runCatching {
            val basePath = Path.of(base).normalize()
            val fullPath = Path.of(rawPath).normalize()
            if (fullPath.startsWith(basePath)) basePath.relativize(fullPath).toString().replace('\\', '/') else rawPath
        }.getOrDefault(rawPath)
    }

    private fun buildDiffSummary(project: Project, changes: List<Change>, unversioned: List<VirtualFile>): String {
        val sb = StringBuilder()
        val fileLines = mutableListOf<String>()
        val diffBody = StringBuilder()
        var count = 0
        for (change in changes) {
            if (count >= MAX_DIFF_FILES || diffBody.length >= MAX_DIFF_CHARS) break
            val beforeRev = change.beforeRevision
            val afterRev = change.afterRevision
            val path = relativePath(project, (afterRev?.file ?: beforeRev?.file)?.path ?: continue)
            val status = when {
                beforeRev == null -> "Added"
                afterRev == null -> "Deleted"
                change.isMoved -> "Renamed"
                else -> "Modified"
            }
            fileLines += "- [$status] $path"
            val beforeContent = runCatching { beforeRev?.content }.getOrNull()
            val afterContent = runCatching { afterRev?.content }.getOrNull()
            val diff = summarizeDiff(beforeContent, afterContent)
            diffBody.append("### ").append(status).append(": ").append(path).append('\n')
            if (diff.isNotBlank()) diffBody.append(diff).append('\n')
            diffBody.append('\n')
            count++
        }
        if (count < MAX_DIFF_FILES && diffBody.length < MAX_DIFF_CHARS) {
            for (file in unversioned) {
                if (count >= MAX_DIFF_FILES || diffBody.length >= MAX_DIFF_CHARS) break
                val path = relativePath(project, file.path)
                fileLines += "- [Added] $path"
                diffBody.append("### Added: ").append(path).append('\n')
                count++
            }
        }
        if (changes.size > count) {
            diffBody.append("... and ").append(changes.size - count).append(" more file(s)\n")
        }
        if (fileLines.isEmpty()) return ""
        sb.append("Changed files (").append(fileLines.size).append("):\n")
        fileLines.forEach { sb.append(it).append('\n') }
        sb.append("\nDiff details:\n").append(diffBody)
        return if (sb.length > MAX_DIFF_CHARS) sb.substring(0, MAX_DIFF_CHARS) + "\n... (truncated)" else sb.toString()
    }

    private fun generate(
        project: Project,
        control: CommitMessageI,
        profileId: String,
        diffSummary: String,
        indicator: ProgressIndicator
    ) {
        val (profile, apiKey) = try {
            service<DevFerrySettings>().store.get(profileId)
        } catch (_: Exception) {
            showMessage(project, "读取模型配置失败，请检查 DevFerry 供应商设置。")
            return
        }
        val rid = uuid()
        val sid = uuid()
        val buffer = StringBuilder()
        val done = CompletableFuture<String?>()
        val prompt = buildString {
            append("请根据以下 Git 待提交变更，按 Conventional Commits 规范生成高质量的中文 Commit Message。\n\n")
            append("输出格式（严格遵守）：\n")
            append("<type>(<scope>): <简短中文摘要>\n\n")
            append("- <具体改动点 1>\n")
            append("- <具体改动点 2（如有）>\n\n")
            append("要求：\n")
            append("1. type 必须从以下选择：feat、fix、refactor、docs、test、style、perf、chore、build、ci（仅改注释/文档用 docs）。\n")
            append("2. scope 取变更文件所在的模块、子包或直接目录名（如 exercise01、jetbrains、ui）；跨多个不相关目录时可省略括号。\n")
            append("3. 标题行简明扼要（建议 25 字以内），概括目的而非罗列文件名，不要在标题中使用反引号。\n")
            append("4. 标题后空一行，用 1–5 条 `- ...` 中文条目说明具体改动（可提及关键类名、方法名、注解或字段，不要编造未出现在 diff 中的内容）。\n")
            append("5. 只输出 Commit Message 正文，不要包含代码块标记、引号或任何额外说明。\n\n")
            append(diffSummary)
        }
        val request = json(
            "requestId" to rid,
            "sessionId" to sid,
            "profile" to profile,
            "apiKey" to apiKey,
            "messages" to JsonArray().apply {
                add(json("id" to uuid(), "role" to "user", "content" to prompt))
            }
        )
        val core = try {
            project.service<InlineCoreService>().process()
        } catch (_: Exception) {
            showMessage(project, "DevFerry 运行环境不可用。")
            return
        }
        val started = try {
            core.start(request, { !done.isDone }) { event ->
                when (event["type"]?.asString) {
                    "delta" -> {
                        val text = event["text"].asString
                        val snapshot = synchronized(buffer) {
                            buffer.append(text)
                            buffer.toString()
                        }
                        ApplicationManager.getApplication().invokeLater({
                            if (!project.isDisposed && !done.isDone) {
                                control.setCommitMessage(snapshot)
                            }
                        }, ModalityState.any())
                    }
                    "done" -> done.complete(null)
                    "canceled" -> done.complete("已取消生成。")
                    "error" -> done.complete(
                        when (event["category"]?.asString) {
                            "auth" -> "认证失败，请检查 API Key。"
                            "rate_limit" -> "供应商限流，请稍后重试。"
                            "timeout" -> "模型请求超时。"
                            "network" -> "网络连接失败。"
                            else -> "生成 Commit 信息失败。"
                        }
                    )
                }
            }
        } catch (_: Exception) {
            showMessage(project, "启动 DevFerry 模型请求失败。")
            return
        }
        if (!started) return

        while (!done.isDone) {
            if (indicator.isCanceled || project.isDisposed) {
                runCatching { core.cancel(rid, sid) }
                return
            }
            runCatching { done.get(150, TimeUnit.MILLISECONDS) }
        }
        val error = done.getNow(null)
        if (error != null) {
            showMessage(project, error)
            return
        }
        val finalMessage = cleanCommitMessage(synchronized(buffer) { buffer.toString() })
        if (finalMessage.isNotBlank()) {
            ApplicationManager.getApplication().invokeLater({
                if (!project.isDisposed) control.setCommitMessage(finalMessage)
            }, ModalityState.any())
        }
    }

    private fun showMessage(project: Project, message: String) {
        ApplicationManager.getApplication().invokeLater({
            if (!project.isDisposed) Messages.showWarningDialog(project, message, "DevFerry")
        }, ModalityState.any())
    }
}
