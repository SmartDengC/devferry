package io.github.smartdengc.devferry

/** Inline only the production Vite bundle in a local JCEF document, avoiding file module CORS. */
internal fun renderChatHtml(template:String,nonce:String,nativeSend:String,asset:(String)->String):String {
    require(nonce.matches(Regex("[A-Za-z0-9-]+")))
    val csp="default-src 'none'; script-src 'nonce-$nonce'; style-src 'nonce-$nonce'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none';"
    val bridge="""<script nonce="$nonce">(()=>{document.documentElement.dataset.host="jetbrains";const listeners=new Set();window.__devferryReceive=message=>{for(const listener of listeners)listener(message)};window.devferryHostTransport={send(message){$nativeSend},subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener)}}})();</script>"""
    val meta=Regex("""<meta\s+http-equiv="Content-Security-Policy"[^>]*>""",RegexOption.IGNORE_CASE)
    require(meta.containsMatchIn(template))
    var output=meta.replace(template){"""<meta http-equiv="Content-Security-Policy" content="$csp">$bridge"""}
    val script=Regex("""<script[^>]+src="\./(assets/[A-Za-z0-9_.-]+\.js)"[^>]*></script>""")
    val css=Regex("""<link[^>]+href="\./(assets/[A-Za-z0-9_.-]+\.css)"[^>]*>""")
    require(script.findAll(output).count()==1&&css.findAll(output).count()==1)
    output=script.replace(output){m->"""<script type="module" nonce="$nonce">${asset(m.groupValues[1]).replace("</script","<\\/script",ignoreCase=true)}</script>"""}
    output=css.replace(output){m->"""<style nonce="$nonce">${asset(m.groupValues[1]).replace("</style","<\\/style",ignoreCase=true)}</style>"""}
    return output
}
