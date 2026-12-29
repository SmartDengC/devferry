package io.github.smartdengc.devferry

import com.intellij.openapi.components.Service
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@Service(Service.Level.PROJECT)
internal class CommitGenerations {
    private val active = AtomicReference<CommitGeneration>()

    fun isRunning() = active.get() != null
    fun begin(request: CommitGeneration) = active.compareAndSet(null, request)
    fun finish(request: CommitGeneration) {
        active.compareAndSet(request, null)
    }
}

internal class CommitGeneration {
    val id = uuid()
    val sessionId = uuid()
    private val terminal = CountDownLatch(1)
    private val text = StringBuilder()
    private var closed = false
    private var error: String? = null

    @Synchronized fun isStreaming() = !closed && terminal.count > 0

    @Synchronized fun append(delta: String): Boolean {
        if (!isStreaming()) return false
        text.append(delta)
        return true
    }

    @Synchronized fun complete() {
        terminal.countDown()
    }

    @Synchronized fun fail(message: String) {
        if (closed) return
        error = message
        terminal.countDown()
    }

    fun awaitTerminal() = terminal.await(150, TimeUnit.MILLISECONDS)

    @Synchronized fun cancel() {
        closed = true
        terminal.countDown()
    }

    @Synchronized fun writePartial(isCanceled: () -> Boolean, write: (String) -> Unit) {
        if (isStreaming() && !isCanceled()) write(text.toString())
    }

    /** Runs once on the EDT. Cancellation can still win after a successful network response. */
    @Synchronized fun writeFinal(isCanceled: () -> Boolean, write: (String) -> Unit): String? {
        if (closed || terminal.count != 0L || isCanceled()) return null
        closed = true
        error?.let { return it }
        val message = cleanCommitMessage(text.toString())
        if (message.isEmpty()) return "模型未返回有效的 Commit 信息。"
        write(message)
        return null
    }
}
