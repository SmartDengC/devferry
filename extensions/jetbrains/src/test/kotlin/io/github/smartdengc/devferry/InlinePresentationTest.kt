package io.github.smartdengc.devferry

import com.intellij.openapi.editor.impl.DocumentImpl
import org.junit.Assert.*
import org.junit.Test
import javax.swing.JEditorPane
import javax.swing.SwingUtilities
import javax.swing.text.html.HTML
import javax.swing.text.html.HTMLDocument

class InlinePresentationTest {
    @Test fun findsSymbolsInsideAndAtTheirTrailingBoundary() {
        val text = "val _名称\$2 = 1"
        assertEquals("_名称\$2", extractSymbolAtOffset(text, text.indexOf('名')))
        assertEquals("_名称\$2", extractSymbolAtOffset(text, text.indexOf('2') + 1))
        assertEquals("end", extractSymbolAtOffset("end", 3))
        assertEquals("", extractSymbolAtOffset(text, text.indexOf('=')))
        assertEquals("", extractSymbolAtOffset("", 0))
    }

    @Test fun capturesCaretCoordinatesAndFifteenLinesOnEitherSide() {
        val text = (1..40).joinToString("\n") { "line$it" }
        val offset = text.indexOf("line20") + 2
        val document = DocumentImpl(text)
        val context = captureCaretContext(document, offset)
        assertEquals(20, context.line)
        assertEquals(3, context.column)
        assertEquals("line20", context.symbol)
        assertEquals("    5: line5", context.lines.lineSequence().first())
        assertTrue(context.lines.contains("\n>>> 20: line20\n"))
        assertTrue(context.lines.endsWith("    35: line35\n"))
        assertEquals(1, captureCaretContext(DocumentImpl(""), 0).line)
        assertEquals(40, captureCaretContext(document, text.length).line)
    }

    @Test fun keepsCaretVisibleOnLongLines() {
        val prefix = "a".repeat(1500)
        val text = "$prefix target " + "b".repeat(1500)
        val context = captureCaretContext(DocumentImpl(text), prefix.length + 2)
        assertEquals("target", context.symbol)
        assertTrue(context.lines.contains(" target "))
        assertTrue(context.lines.startsWith(">>> 1: …"))
        assertTrue(context.lines.length < 850)
    }

    @Test fun rendersLiteralInlineCodeSecurelyInBothThemes() {
        val tick = '\u0060'
        val markdown = "**Outside " + tick + "**<tag>&**" + tick + " text** and " +
            tick.toString().repeat(2) + "x" + tick + "y" + tick.toString().repeat(2) + " <img src=x>"
        for (dark in listOf(false, true)) {
            val html = renderInlineMarkdownHtml(markdown, dark)
            assertTrue(html.contains("<b>Outside <code"))
            assertTrue(html.contains("**&lt;tag&gt;&amp;**</code> text</b>"))
            assertTrue(html.contains("x" + tick + "y</code>"))
            assertTrue(html.contains("&lt;img src=x&gt;"))
            assertFalse(html.contains("<img"))
        }
    }

    @Test fun rendersBlocksAndSupportsSwingHtmlParsing() {
        val fence = "\u0060".repeat(3)
        val markdown = "# Answer\n\nUse \u0060code\u0060.\n\n- Item\n\n| A | B |\n| --- | --- |\n| x | y |\n\n" +
            fence + "kt\r\n\r\n  val x = 1\n"
        val html = renderInlineMarkdownHtml(markdown, false)
        assertTrue(html.contains("<h1>Answer</h1>"))
        assertTrue(html.contains("<ul><li>Item</li></ul>"))
        assertTrue(html.contains("<table"))
        assertTrue(html.contains(">\n  val x = 1\n</pre>"))
        SwingUtilities.invokeAndWait {
            val pane = JEditorPane("text/html", html)
            val document = pane.document as HTMLDocument
            assertTrue(document.getIterator(HTML.Tag.CODE).isValid)
            assertTrue(document.getText(0, document.length).contains("val x = 1"))
        }
    }
}
