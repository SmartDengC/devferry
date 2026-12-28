package io.github.smartdengc.devferry

import com.google.gson.JsonObject
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.project.Project
import com.intellij.openapi.ide.CopyPasteManager
import java.awt.datatransfer.StringSelection
import java.nio.file.Path

class SelectionSource(private val project:Project){
    /** Host worker calls EDT for a snapshot of only the selection, not the document. */
    fun get():JsonObject?{
        var result:JsonObject?=null
        ApplicationManager.getApplication().invokeAndWait{
            if(project.isDisposed)return@invokeAndWait
            val editor=FileEditorManager.getInstance(project).selectedTextEditor?:return@invokeAndWait
            result=snapshot(editor)
        }
        return result
    }
    fun snapshot(editor:Editor):JsonObject?{
        val selected=editor.selectionModel.selectedText?.takeIf{it.isNotBlank()&&it.length<=128*1024}?:return null
        val file=FileDocumentManager.getInstance().getFile(editor.document)?:return null
        val relative=runCatching{
            val base=Path.of(project.basePath?:error("No project")).normalize()
            val full=Path.of(file.path).normalize()
            if(full.startsWith(base))base.relativize(full).toString().replace('\\','/') else file.name
        }.getOrDefault(file.name)
        return json("path" to relative,"text" to selected,"language" to file.fileType.name)
    }
    fun copy(text:String){ApplicationManager.getApplication().invokeAndWait{if(!project.isDisposed)CopyPasteManager.getInstance().setContents(StringSelection(text))}}
}
