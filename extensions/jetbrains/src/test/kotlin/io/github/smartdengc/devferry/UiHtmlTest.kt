package io.github.smartdengc.devferry
import org.junit.Assert.*
import org.junit.Test

class UiHtmlTest {
    @Test fun embedsTrustedAssetsAndNativeBridgeWithNoNetwork(){
        val template="""<html><head><meta http-equiv="Content-Security-Policy" content="old"><script type="module" src="./assets/app.js"></script><link rel="stylesheet" href="./assets/app.css"></head><body></body></html>"""
        val html=renderChatHtml(template,"nonce-test","nativeSend(message)",{if(it.endsWith(".js"))"console.log('ok')" else "body{color:red}"})
        assertTrue(html.contains("connect-src 'none'"))
        assertTrue(html.contains("nonce-nonce-test"))
        assertTrue(html.indexOf("window.devferryHostTransport")<html.indexOf("console.log('ok')"))
        assertFalse(html.contains("src=\"./assets/"));assertFalse(html.contains("content=\"old\""))
    }
}
