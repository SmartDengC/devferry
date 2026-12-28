package io.github.smartdengc.devferry

import com.google.gson.JsonObject
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.fileChooser.FileChooser
import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.ui.content.ContentFactory
import com.intellij.ui.jcef.*
import org.cef.browser.CefBrowser
import org.cef.browser.CefFrame
import org.cef.handler.CefRequestHandlerAdapter
import org.cef.network.CefRequest
import java.awt.BorderLayout
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicBoolean
import javax.swing.*

class ChatToolWindowFactory:ToolWindowFactory {
    override fun createToolWindowContent(project:Project,toolWindow:ToolWindow){
        val panel=JPanel(BorderLayout())
        val lifetime=Disposer.newDisposable("DevFerry Chat")
        val disposed=AtomicBoolean()
        val content=ContentFactory.getInstance().createContent(panel,"",false)
        content.setDisposer(lifetime);toolWindow.contentManager.addContent(content)
        if(!JBCefApp.isSupported()){
            panel.add(JLabel("DevFerry: JCEF 不可用，请使用包含 JCEF 的 JetBrains Runtime。"))
            return
        }
        val settings=service<DevFerrySettings>()
        fun configuredNode()=System.getProperty("devferry.chat.node")?.takeIf{it.isNotBlank()}?:settings.nodePath
        val label=JLabel(if(configuredNode().isBlank())"请选择本机 Node 22 可执行文件" else "Node 22: 已配置")
        val choose=JButton("选择 Node 22")
        val controls=JPanel();controls.add(label);controls.add(choose);panel.add(controls,BorderLayout.NORTH)
        choose.addActionListener{
            val file=FileChooser.chooseFile(FileChooserDescriptorFactory.singleFile(),project,null)
            if(file!=null&&file.name.lowercase() in listOf("node","node.exe")){
                settings.nodePath=file.path;label.text="Node 22: 已配置（重开 Chat 生效）"
            }
        }
        val browser=JBCefBrowser()
        val query=JBCefJSQuery.create(browser as JBCefBrowserBase)
        Disposer.register(lifetime,browser);Disposer.register(lifetime,query)
        val source=SelectionSource(project)
        val id=uuid();val url="file:///devferry-$id/index.html"
        // Exact virtual document only; no external navigation or arbitrary local file access.
        browser.setOpenLinksInExternalBrowser(false)
        browser.jbCefClient.addRequestHandler(object:CefRequestHandlerAdapter(){
            override fun onBeforeBrowse(b:CefBrowser,f:CefFrame,r:CefRequest,userGesture:Boolean,isRedirect:Boolean):Boolean =
                r.url!=url
        },browser.cefBrowser)
        val resource=CoreResource()
        val core=CoreProcess({Path.of(configuredNode())},{resource.entry()})
        val projectKey=project.basePath?:project.locationHash
        val history=HistoryStore(Path.of(PathManager.getConfigPath()).resolve("devferry"),projectKey)
        fun post(message:JsonObject){
            if(disposed.get())return
            ApplicationManager.getApplication().invokeLater{
                if(!disposed.get()&&!project.isDisposed&&!browser.isDisposed)
                    browser.cefBrowser.executeJavaScript("window.__devferryReceive?.(JSON.parse("+gson.toJson(message.toString())+"))",url,0)
            }
        }
        val bridge=HostBridge(settings.store,history,core,{source.get()},{source.copy(it)},{post(json("version" to 1,"id" to uuid(),"method" to "chat.event","payload" to it))})
        Disposer.register(lifetime){
            disposed.set(true)
            ApplicationManager.getApplication().executeOnPooledThread{bridge.close();resource.close()}
        }
        query.addHandler { raw->
            if(!disposed.get())bridge.handle(raw).thenAccept{reply->
                if(!bool(reply["ok"])&&reply["error"]?.asString=="HISTORY_DAMAGED")ApplicationManager.getApplication().invokeLater{
                    if(!project.isDisposed)com.intellij.openapi.ui.Messages.showWarningDialog(project,"本地会话历史损坏，原文件已保留。","DevFerry")
                }
                post(reply)
            }
            JBCefJSQuery.Response("accepted")
        }
        try{
            val template=resourceText("chat-ui/index.html")
            val injection=query.inject("JSON.stringify(message)")
            browser.loadHTML(renderChatHtml(template,id,injection){resourceText("chat-ui/$it")},url)
            panel.add(browser.component,BorderLayout.CENTER)
            if(java.lang.Boolean.getBoolean("devferry.chat.debug"))JBCefApp.getInstance().getRemoteDebuggingPort{port->
                Logger.getInstance(ChatToolWindowFactory::class.java).info("DEVFERRY_P4_CDP_PORT=$port")
            }
        }catch(_:Exception){panel.add(JLabel("DevFerry UI 资源不可用，请重新构建插件。"),BorderLayout.CENTER)}
    }
    private fun resourceText(name:String)=javaClass.classLoader.getResourceAsStream(name)?.bufferedReader(Charsets.UTF_8)?.use{it.readText()}?:error("Missing bundled resource")
}
private class CoreResource:AutoCloseable{
    private var dir:Path?=null
    private var closed=false
    @Synchronized fun entry():Path{
        require(!closed);dir?.let{return it.resolve("stdio.cjs")}
        val temp=Files.createTempDirectory("devferry-core-")
        try{
            javaClass.classLoader.getResourceAsStream("chat-core/stdio.cjs")?.use{Files.copy(it,temp.resolve("stdio.cjs"))}?:error("Missing Core")
            dir=temp;return temp.resolve("stdio.cjs")
        }catch(e:Exception){Files.deleteIfExists(temp.resolve("stdio.cjs"));Files.deleteIfExists(temp);throw e}
    }
    @Synchronized override fun close(){closed=true;dir?.let{Files.deleteIfExists(it.resolve("stdio.cjs"));Files.deleteIfExists(it)};dir=null}
}
