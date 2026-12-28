package io.github.smartdengc.devferry

import org.junit.Assert.*
import org.junit.Test
import java.nio.file.Files
import java.security.MessageDigest

class BundledCoreTest {
    private val binary="fixture node".toByteArray()
    private fun hash(bytes:ByteArray)=MessageDigest.getInstance("SHA-256").digest(bytes).joinToString(""){"%02x".format(it)}
    private val host=runtimeTarget() ?: "darwin-arm64"
    private val filename=if(host=="win-x64")"node.exe" else "node"
    private fun resources(target:String=host,digest:String=hash(binary))=mapOf(
        "chat-runtime/runtime.properties" to ("version=22.23.1\ntarget=$target\nfilename=$filename\nsha256=$digest\narchiveSha256="+ "a".repeat(64)+"\n").toByteArray(),
        "chat-runtime/$filename" to binary,
        "chat-core/stdio.cjs" to "fixture core".toByteArray()
    )
    @Test fun targetUsesHostOsAndArchitecture(){
        assertEquals("darwin-arm64",runtimeTarget("Mac OS X","aarch64"))
        assertEquals("linux-x64",runtimeTarget("Linux","amd64"))
        assertEquals("win-x64",runtimeTarget("Windows 11","x86_64"))
        assertNull(runtimeTarget("Windows 11","aarch64"))
    }
    @Test fun extractsVerifiedRuntimeAndCoreAndCleansUp(){
        val files=resources()
        val runtime=BundledCore(host){files[it]?.inputStream()}
        assertTrue(runtime.matchesHost());val node=runtime.node();val entry=runtime.entry()
        assertTrue(node.isAbsolute);assertTrue(Files.isExecutable(node))
        assertArrayEquals(binary,Files.readAllBytes(node))
        assertEquals("fixture core",Files.readString(entry))
        assertEquals(node,runtime.node())
        val dir=node.parent
        runtime.close()
        assertFalse(Files.exists(dir))
        assertTrue(runCatching{runtime.node()}.isFailure)
    }
    @Test fun actualPackagedNodeRunsWithoutGlobalPath(){
        val expected=System.getProperty("devferry.runtime.target")
        org.junit.Assume.assumeTrue(expected!=null&&expected==runtimeTarget())
        BundledCore().use{runtime->
            assertTrue(runtime.matchesHost())
            val node=runtime.node()
            val process=ProcessBuilder(node.toString(),"--version").apply{
                environment().remove("PATH")
                environment().keys.removeIf{it.startsWith("NODE_",ignoreCase=true)}
            }.start()
            try{
                assertTrue(process.waitFor(10,java.util.concurrent.TimeUnit.SECONDS))
                assertEquals(0,process.exitValue())
                assertEquals("v22.23.1",process.inputStream.bufferedReader().readText().trim())
            }finally{if(process.isAlive)process.destroyForcibly()}
            assertTrue(NodeSmokeClient.handshake(runtime.node(),runtime.entry()))
        }
    }
    @Test fun rejectsWrongArchitectureAndTamperedBinary(){
        for(files in listOf(resources(if(host=="linux-x64")"darwin-arm64" else "linux-x64"),resources(digest="0".repeat(64)),emptyMap())){
            BundledCore(host){files[it]?.inputStream()}.use{
                assertTrue(runCatching{it.node()}.isFailure)
            }
        }
    }
}
