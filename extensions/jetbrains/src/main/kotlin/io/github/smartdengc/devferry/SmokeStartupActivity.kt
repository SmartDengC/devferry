package io.github.smartdengc.devferry

import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity
import com.intellij.openapi.wm.ToolWindowManager

/** Only runs the P0 smoke automatically when an explicit development JVM flag is set. */
class SmokeStartupActivity : ProjectActivity {
    override suspend fun execute(project: Project) {
        if (!java.lang.Boolean.getBoolean("devferry.smoke.autoOpen")) return
        val manager = ToolWindowManager.getInstance(project)
        manager.invokeLater {
            if (!project.isDisposed) manager.getToolWindow("DevFerry Smoke")?.show()
        }
    }
}
