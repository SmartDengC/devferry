package io.github.smartdengc.devferry

import com.google.gson.JsonObject
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.wm.ToolWindowManager
import com.intellij.util.messages.Topic
import java.util.ArrayDeque

class AddSelectionToChatAction : AnAction() {
    override fun getActionUpdateThread() = ActionUpdateThread.BGT

    override fun update(event: AnActionEvent) {
        event.presentation.isEnabled = event.project != null &&
            event.getData(CommonDataKeys.EDITOR)?.selectionModel?.hasSelection() == true
    }

    override fun actionPerformed(event: AnActionEvent) {
        val project = event.project ?: return
        val editor = event.getData(CommonDataKeys.EDITOR) ?: return
        val selection = SelectionSource(project).snapshot(editor) ?: return
        val window = ToolWindowManager.getInstance(project).getToolWindow("DevFerry") ?: return
        if(!project.service<ChatSelectionInbox>().offer(selection)){
            com.intellij.openapi.ui.Messages.showWarningDialog(project,"待添加上下文已达上限，请先打开聊天处理。","DevFerry")
            return
        }
        window.activate {
            if (!project.isDisposed) project.messageBus.syncPublisher(ChatSelectionListener.TOPIC).selectionAvailable()
        }
    }
}

internal fun interface ChatSelectionListener {
    fun selectionAvailable()

    companion object {
        val TOPIC = Topic.create("DevFerry editor selection", ChatSelectionListener::class.java, Topic.BroadcastDirection.NONE)
    }
}

@Service(Service.Level.PROJECT)
internal class ChatSelectionInbox {
    private val pending = ArrayDeque<JsonObject>()

    @Synchronized fun offer(selection: JsonObject): Boolean {
        if (pending.size >= MAX_CONTEXT_ITEMS) return false
        pending.addLast(selection.deepCopy())
        return true
    }
    @Synchronized fun hasSelection() = pending.isNotEmpty()
    @Synchronized fun take(): JsonObject? = pending.pollFirst()
    @Synchronized fun takeAll(): List<JsonObject> = pending.toList().also { pending.clear() }
}
