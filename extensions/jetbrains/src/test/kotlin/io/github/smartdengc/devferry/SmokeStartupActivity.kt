package io.github.smartdengc.devferry

import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity
import com.intellij.openapi.wm.ToolWindowManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.vfs.LocalFileSystem
import java.nio.file.Path

/** Only runs the P0 smoke automatically when an explicit development JVM flag is set. */
class SmokeStartupActivity : ProjectActivity {
    override suspend fun execute(project: Project) {
        val chat = java.lang.Boolean.getBoolean("devferry.chat.autoOpen")
        if (!chat && !java.lang.Boolean.getBoolean("devferry.smoke.autoOpen")) return
        val manager = ToolWindowManager.getInstance(project)
        manager.invokeLater {
            if(project.isDisposed)return@invokeLater
            if(chat&&java.lang.Boolean.getBoolean("devferry.chat.debug")){
                // Explicit development fixture only; no file reads during normal plugin startup.
                project.basePath?.let{base->
                    LocalFileSystem.getInstance().findFileByNioFile(Path.of(base).resolve("example.kt"))?.let{file->
                        FileEditorManager.getInstance(project).openTextEditor(OpenFileDescriptor(project,file),true)?.let{editor->
                            if(editor.document.text.startsWith("val example = 42"))editor.selectionModel.setSelection(0,16)
                        }
                    }
                }
            }
            manager.getToolWindow(if(chat) "DevFerry" else "DevFerry Smoke")?.show()
        }
    }
}
