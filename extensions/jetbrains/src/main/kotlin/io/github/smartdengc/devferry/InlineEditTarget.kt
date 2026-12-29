package io.github.smartdengc.devferry

import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.TextRange
import com.intellij.openapi.util.text.StringUtil

/** Captures the exact replacement range; only this object may edit it after approval. */
internal class InlineEditTarget(private val project: Project, private val editor: Editor, start: Int, end: Int) : AutoCloseable {
    private val document = editor.document
    val original: String = document.getText(TextRange(start, end))
    private val originalStamp = document.modificationStamp
    private val marker = document.createRangeMarker(start, end).apply {
        isGreedyToLeft = false
        isGreedyToRight = false
    }

    fun isCurrent(): Boolean = !editor.isDisposed && !project.isDisposed && document.isWritable && marker.isValid &&
        // A zero-width marker cannot verify its source content; reject changed documents for insertions.
        matchesInlineTarget(document.charsSequence, marker.startOffset, marker.endOffset, original,
            originalStamp, document.modificationStamp)

    fun apply(approval: InlineEditApproval): Boolean {
        val replacement = approval.consume() ?: return false
        var applied = false
        WriteCommandAction.runWriteCommandAction(project, "DevFerry Inline Edit", null, {
            // Verify *inside* the undoable command, after the user has reviewed both versions.
            if (isCurrent()) {
                document.replaceString(marker.startOffset, marker.endOffset, StringUtil.convertLineSeparators(replacement))
                applied = true
            }
        })
        return applied
    }

    override fun close() = marker.dispose()
}
