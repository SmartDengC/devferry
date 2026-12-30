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
import com.intellij.openapi.editor.colors.EditorColorsListener
import com.intellij.openapi.editor.colors.EditorColorsManager
import com.intellij.ui.JBColor
import com.intellij.ui.content.ContentFactory
import com.intellij.ui.jcef.*
import org.cef.browser.CefBrowser
import org.cef.browser.CefFrame
import org.cef.handler.CefRequestHandlerAdapter
import org.cef.network.CefRequest
import java.awt.BorderLayout
import java.awt.Color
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
            val vars=gson.toJson(readIdeaThemeVars(theme=="dark"))
            execute("(()=>{const r=document.documentElement;const v=$vars;for(const [k,val] of Object.entries(v))r.style.setProperty(k,val);window.dispatchEvent(new CustomEvent('devferry:theme',{detail:'$theme'}))})()")
        }
        project.messageBus.connect(lifetime).subscribe(ChatSelectionListener.TOPIC,ChatSelectionListener{notifySelection()})
        ApplicationManager.getApplication().messageBus.connect(lifetime).subscribe(LafManagerListener.TOPIC,LafManagerListener{if(chatReady.get())notifyTheme()})
        ApplicationManager.getApplication().messageBus.connect(lifetime).subscribe(EditorColorsManager.TOPIC,EditorColorsListener{if(chatReady.get())notifyTheme()})
        val bridge=HostBridge(settings.store,history,core,{source.get()},{source.copy(it)},
            {post(json("version" to 1,"id" to uuid(),"method" to "chat.event","payload" to it))},selectionInbox::take,source::getCurrentFile,selectionInbox::takeAll)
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

private fun readIdeaThemeVars(isDark:Boolean):Map<String,String> {
    val scheme=runCatching{EditorColorsManager.getInstance().globalScheme}.getOrNull()
    return ideaThemeVars(isDark,UIManager::getColor,scheme?.defaultBackground,scheme?.defaultForeground)
}

internal fun ideaThemeVars(
    isDark:Boolean,
    uiColor:(String)->Color?,
    editorBackground:Color?,
    editorForeground:Color?
):Map<String,String> {
    fun hex(c:Color)=String.format("#%02x%02x%02x",c.red,c.green,c.blue)
    fun mix(a:Color,b:Color,ratio:Double):Color {
        val r=ratio.coerceIn(0.0,1.0)
        return Color(
            (a.red*(1-r)+b.red*r).toInt().coerceIn(0,255),
            (a.green*(1-r)+b.green*r).toInt().coerceIn(0,255),
            (a.blue*(1-r)+b.blue*r).toInt().coerceIn(0,255)
        )
    }
    fun pick(vararg keys:String,fallback:Color):Color {
        for(k in keys)uiColor(k)?.let{return it}
        return fallback
    }
    val panelFallback=if(isDark)Color(0x1e1f22) else Color(0xffffff)
    val bgFallback=if(isDark)Color(0x25272b) else Color(0xf0f2f5)
    val inkFallback=if(isDark)Color(0xdfe1e5) else Color(0x1e2024)
    val accentFallback=Color(0x3574f0)

    val bg=pick("ToolWindow.Header.background","MainToolbar.background","Panel.background",fallback=bgFallback)
    val panel=pick("EditorPane.background","Panel.background",fallback=editorBackground?:panelFallback)
    val ink=pick("Label.foreground","Panel.foreground",fallback=editorForeground?:inkFallback)
    val muted=pick("Label.infoForeground","Component.infoForeground",fallback=mix(ink,panel,0.42))
    val border=pick("Component.borderColor","Group.separatorColor","Borders.color",fallback=mix(ink,bg,0.82))
    val borderStrong=pick("Component.disabledBorderColor","Borders.ContrastBorderColor","Component.borderColor",fallback=mix(ink,bg,0.70))
    val accent=pick("Button.default.startBackground","Component.focusColor","Link.activeForeground",fallback=accentFallback)
    val accentHover=pick("Button.default.endBackground",fallback=mix(accent,if(isDark)Color.WHITE else Color.BLACK,0.12))
    val onAccent=pick("Button.default.foreground",fallback=Color.WHITE)
    val surface=if(hex(bg)==hex(panel))mix(panel,ink,if(isDark)0.05 else 0.03) else bg
    val hover=pick("List.hoverBackground","ActionButton.hoverBackground",fallback=mix(bg,ink,0.08))
    val accentSoft=mix(panel,accent,if(isDark)0.24 else 0.12)
    val error=pick("Label.errorForeground","Component.errorFocusColor",fallback=if(isDark)Color(0xf75464) else Color(0xdb3b4b))
    val success=pick("Actions.Green",fallback=if(isDark)Color(0x57965c) else Color(0x369650))
    val code=editorBackground?:panel
    val codeInk=editorForeground?:ink
    val scrollbar=pick("ScrollBar.Mac.thumbColor","ScrollBar.thumbColor",fallback=borderStrong)
    val tabInactive=if(isDark)hex(mix(bg,Color.WHITE,0.05)) else hex(mix(bg,Color.BLACK,0.04))

    return linkedMapOf(
        "--bg" to hex(bg),
        "--panel" to hex(panel),
        "--surface" to hex(surface),
        "--hover" to hex(hover),
        "--border" to hex(border),
        "--border-strong" to hex(borderStrong),
        "--ink" to hex(ink),
        "--muted" to hex(muted),
        "--accent" to hex(accent),
        "--accent-hover" to hex(accentHover),
        "--accent-soft" to hex(accentSoft),
        "--on-accent" to hex(onAccent),
        "--strong" to hex(accent),
        "--error" to hex(error),
        "--success" to hex(success),
        "--code" to hex(code),
        "--code-ink" to hex(codeInk),
        "--code-border" to hex(border),
        "--tab-inactive" to tabInactive,
        "--scrollbar" to hex(scrollbar),
    )
}
