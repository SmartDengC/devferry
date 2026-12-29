package io.github.smartdengc.devferry
import java.awt.Color
import org.junit.Assert.*
import org.junit.Test

class UiHtmlTest {
    @Test fun embedsTrustedAssetsAndNativeBridgeWithNoNetwork(){
        val template="""<html><head><meta http-equiv="Content-Security-Policy" content="old"><script type="module" src="./assets/app.js"></script><link rel="stylesheet" href="./assets/app.css"></head><body></body></html>"""
        val html=renderChatHtml(template,"nonce-test","nativeSend(message)",{if(it.endsWith(".js"))"console.log('ok')" else "body{color:red}"})
        assertTrue(html.contains("connect-src 'none'"))
        assertTrue(html.contains("nonce-nonce-test"))
        assertTrue(html.indexOf("window.devferryHostTransport")<html.indexOf("console.log('ok')"))
        assertTrue(html.indexOf("dataset.host=\"jetbrains\"") in 0 until html.indexOf("console.log('ok')"))
        assertFalse(html.contains("src=\"./assets/"));assertFalse(html.contains("content=\"old\""))
    }

    @Test fun usesIdeChromeColorsAndKeepsEditorColorsForCode(){
        val colors=mapOf(
            "ToolWindow.Header.background" to Color(0x123456),
            "Panel.background" to Color(0x223344),
            "Label.foreground" to Color(0xeedddd)
        )
        val vars=ideaThemeVars(true,colors::get,Color(0x182838),Color(0xddeeff))
        assertEquals("#123456",vars["--bg"])
        assertEquals("#223344",vars["--panel"])
        assertEquals("#eedddd",vars["--ink"])
        assertEquals("#182838",vars["--code"])
        assertEquals("#ddeeff",vars["--code-ink"])
    }

    @Test fun fillsInReadableLightAndDarkPalettesWhenIdeColorsAreAbsent(){
        val light=ideaThemeVars(false,{null},null,null)
        val dark=ideaThemeVars(true,{null},null,null)
        assertEquals(light.keys,dark.keys)
        assertEquals("#ffffff",light["--panel"])
        assertEquals("#1e2024",light["--code-ink"])
        assertEquals("#1e1f22",dark["--panel"])
        assertEquals("#dfe1e5",dark["--code-ink"])
        assertTrue((light.values+dark.values).all{it.matches(Regex("#[0-9a-f]{6}"))})
    }
}
