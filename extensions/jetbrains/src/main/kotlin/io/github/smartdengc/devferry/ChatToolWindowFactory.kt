package io.github.smartdengc.devferry

import com.google.gson.JsonObject
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.ide.ui.LafManagerListener
import com.intellij.ui.JBColor
import com.intellij.ui.content.ContentFactory
import com.intellij.ui.jcef.*
import org.cef.browser.CefBrowser
import org.cef.browser.CefFrame
import org.cef.handler.CefRequestHandlerAdapter
import org.cef.network.CefRequest
import java.awt.BorderLayout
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
        val runtimeTarget=runtimeTarget()
        if(runtimeTarget==null){
            panel.add(JLabel("DevFerry: 当前操作系统或架构不受支持，请安装对应平台版本。"))
            return
        }
        val resource=BundledCore(runtimeTarget)
        if(!resource.matchesHost()){
            panel.add(JLabel("DevFerry: 缺少或不匹配的运行环境，请安装 $runtimeTarget 平台版本。"))
            return
        }
        val browser=JBCefBrowser()
        val query=JBCefJSQuery.create(browser as JBCefBrowserBase)
        Disposer.register(lifetime,browser);Disposer.register(lifetime,query)
        val source=SelectionSource(project)
        val selectionInbox=project.service<ChatSelectionInbox>()
        val chatReady=AtomicBoolean()
        val id=uuid();val url="file:///devferry-$id/index.html"
        // Exact virtual document only; no external navigation or arbitrary local file access.
        browser.setOpenLinksInExternalBrowser(false)
        browser.jbCefClient.addRequestHandler(object:CefRequestHandlerAdapter(){
            override fun onBeforeBrowse(b:CefBrowser,f:CefFrame,r:CefRequest,userGesture:Boolean,isRedirect:Boolean):Boolean =
                r.url!=url
        },browser.cefBrowser)
        val core=CoreProcess({resource.node()},{resource.entry()})
        val projectKey=project.basePath?:project.locationHash
        val history=HistoryStore(Path.of(PathManager.getConfigPath()).resolve("devferry"),projectKey)
        fun execute(script:String){
            if(disposed.get())return
            ApplicationManager.getApplication().invokeLater{
                if(!disposed.get()&&!project.isDisposed&&!browser.isDisposed)
                    browser.cefBrowser.executeJavaScript(script,url,0)
            }
        }
        fun post(message:JsonObject)=execute("window.__devferryReceive?.(JSON.parse("+gson.toJson(message.toString())+"))")
        fun notifySelection(){
            if(chatReady.get()&&selectionInbox.hasSelection())execute("window.dispatchEvent(new Event('devferry:editor-selection'))")
        }
        fun notifyTheme(){
            val theme=if(JBColor.isBright())"light" else "dark"
            execute("window.dispatchEvent(new CustomEvent('devferry:theme',{detail:'$theme'}))")
        }
        project.messageBus.connect(lifetime).subscribe(ChatSelectionListener.TOPIC,ChatSelectionListener{notifySelection()})
        ApplicationManager.getApplication().messageBus.connect(lifetime).subscribe(LafManagerListener.TOPIC,LafManagerListener{if(chatReady.get())notifyTheme()})
        val bridge=HostBridge(settings.store,history,core,{source.get()},{source.copy(it)},
            {post(json("version" to 1,"id" to uuid(),"method" to "chat.event","payload" to it))},selectionInbox::take)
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
                if(bool(reply["ok"])&&runCatching{com.google.gson.JsonParser.parseString(raw).asJsonObject["method"].asString=="chat.list"}.getOrDefault(false)){
                    chatReady.set(true)
                    notifyTheme()
                    notifySelection()
                    if(java.lang.Boolean.getBoolean("devferry.chat.autoOpen"))
                        Logger.getInstance(ChatToolWindowFactory::class.java).info("DEVFERRY_P5_HOST_READY")
                }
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
