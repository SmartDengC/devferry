package io.github.smartdengc.devferry

import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/** P0 only, a fixed non-secret hello. No arbitrary commands or model requests. */
object NodeSmokeClient {
    private const val HELLO = """{"version":1,"id":"p0-node","type":"hello"}"""
    private const val READY = """{"version":1,"id":"p0-node","type":"ready"}"""

    fun isReady(line: String): Boolean = line.trimEnd() == READY

    fun handshake(node: Path, entry: Path): Boolean {
        require(node.isAbsolute && Files.isExecutable(node)) { "Set an explicit executable Node path" }
        require(entry.isAbsolute && Files.isRegularFile(entry)) { "Build the Core and set its stdio entry path" }
        val process = ProcessBuilder(node.toString(), entry.toString())
            .redirectError(ProcessBuilder.Redirect.DISCARD)
            .start()
        try {
            process.outputStream.bufferedWriter(Charsets.UTF_8).use {
                it.write(HELLO)
                it.newLine()
            }
            val output = CompletableFuture.supplyAsync {
                process.inputStream.use { it.readNBytes(4097) }
            }.get(5, TimeUnit.SECONDS)
            return output.size <= 4096 &&
                isReady(output.toString(Charsets.UTF_8)) &&
                process.waitFor(2, TimeUnit.SECONDS) &&
                process.exitValue() == 0
        } finally {
            if (process.isAlive) {
                process.destroy()
                if (!process.waitFor(1, TimeUnit.SECONDS)) {
                    process.destroyForcibly()
                    process.waitFor(1, TimeUnit.SECONDS)
                }
            }
        }
    }
}
