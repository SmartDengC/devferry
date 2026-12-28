package io.github.smartdengc.devferry

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.ui.content.ContentFactory
import com.intellij.ui.jcef.JBCefApp
import com.intellij.ui.jcef.JBCefBrowser
import com.intellij.ui.jcef.JBCefBrowserBase
import com.intellij.ui.jcef.JBCefJSQuery
import java.awt.BorderLayout
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicBoolean
import javax.swing.JButton
import javax.swing.JLabel
import javax.swing.JPanel

class SmokeToolWindowFactory : ToolWindowFactory {
    override fun createToolWindowContent(project: Project, toolWindow: ToolWindow) {
        val panel = JPanel(BorderLayout())
        val lifetime = Disposer.newDisposable("DevFerry P0")
        val disposed = AtomicBoolean(false)
        Disposer.register(lifetime) { disposed.set(true) }
        if (JBCefApp.isSupported()) {
            val browser = JBCefBrowser()
            val query = JBCefJSQuery.create(browser as JBCefBrowserBase)
            Disposer.register(lifetime, browser)
            Disposer.register(lifetime, query)
            query.addHandler { message ->
                when (message) {
                    "ping" -> JBCefJSQuery.Response("pong")
                    "ack" -> {
                        Logger.getInstance(SmokeToolWindowFactory::class.java).info("DEVFERRY_P0_JCEF_PASS")
                        JBCefJSQuery.Response("ok")
                    }
                    else -> JBCefJSQuery.Response("unsupported")
                }
            }
            val ack = query.inject("String.fromCharCode(97,99,107)")
            val ping = query.inject(
                "String.fromCharCode(112,105,110,103)",
                "function(response) { if(response === \"pong\") { document.getElementById(\"status\").textContent = \"PASS: JCEF ↔ Kotlin\"; $ack } }",
                "function(code,message) { document.getElementById(\"status\").textContent = \"Bridge failed\"; }"
            )
            browser.loadHTML("""<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>
                <h2>DevFerry P0</h2><p id="status">Testing bridge...</p>
                <script>$ping</script></body></html>""")
            panel.add(browser.component, BorderLayout.CENTER)
        } else {
            panel.add(JLabel("JCEF is unavailable in this IDE runtime."), BorderLayout.CENTER)
        }

        val status = JLabel("Node not tested")
        val button = JButton("Run Node hello/ready")
        val actions = JPanel()
        actions.add(button)
        actions.add(status)
        panel.add(actions, BorderLayout.SOUTH)
        button.addActionListener {
            val node = System.getProperty("devferry.smoke.node")
            val entry = System.getProperty("devferry.smoke.entry")
            if (node.isNullOrBlank() || entry.isNullOrBlank()) {
                status.text = "Configure smokeNode and smokeEntry in runIde"
            } else {
                button.isEnabled = false
                status.text = "Testing..."
                ApplicationManager.getApplication().executeOnPooledThread {
                    val passed = runCatching { NodeSmokeClient.handshake(Path.of(node), Path.of(entry)) }.getOrDefault(false)
                    if (passed) Logger.getInstance(SmokeToolWindowFactory::class.java).info("DEVFERRY_P0_NODE_PASS")
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed && !disposed.get()) {
                            status.text = if (passed) "PASS: Kotlin ↔ Node" else "Node handshake failed"
                            button.isEnabled = true
                        }
                    }
                }
            }
        }
        val content = ContentFactory.getInstance().createContent(panel, "", false)
        content.setDisposer(lifetime)
        toolWindow.contentManager.addContent(content)
        if (java.lang.Boolean.getBoolean("devferry.smoke.autoOpen")) button.doClick()
    }
}
