package io.github.smartdengc.devferry

import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.PosixFilePermissions
import java.security.MessageDigest
import java.util.Locale
import java.util.Properties

/** Maps JVM host architecture, not a workspace setting or inherited PATH. */
internal fun runtimeTarget(os:String=System.getProperty("os.name"),arch:String=System.getProperty("os.arch")):String? {
    val family=when{
        os.lowercase(Locale.ROOT).startsWith("mac") -> "darwin"
        os.lowercase(Locale.ROOT).startsWith("windows") -> "win"
        os.lowercase(Locale.ROOT).startsWith("linux") -> "linux"
        else -> return null
    }
    val cpu=when(arch.lowercase(Locale.ROOT)){
        "aarch64","arm64" -> "arm64"
        "amd64","x86_64","x64" -> "x64"
        else -> return null
    }
    return "$family-$cpu".takeUnless{it=="win-arm64"}
}

/** Extracts only two known plugin resources, in a private temporary directory.
 * No downloading, shell lookup, or executable path from the project. */
internal class BundledCore(
    private val target:String?=runtimeTarget(),
    private val resource:(String)->InputStream?={BundledCore::class.java.classLoader.getResourceAsStream(it)}
):AutoCloseable {
    private var dir:Path?=null
    private var closed=false
    private val filename=if(target=="win-x64")"node.exe" else "node"
    private fun open(name:String)=resource(name)?:error("Missing bundled runtime resource")
    private fun manifest():Properties {
        require(target!=null){"Unsupported operating system or architecture"}
        val manifest=Properties().apply{open("chat-runtime/runtime.properties").use{load(it)}}
        require(manifest.getProperty("target")==target){"Wrong DevFerry package for this operating system or architecture"}
        require(manifest.getProperty("version")=="22.23.1"&&manifest.getProperty("filename")==filename)
        require(manifest.getProperty("sha256")?.matches(Regex("[a-f0-9]{64}"))==true)
        return manifest
    }
    fun matchesHost():Boolean=runCatching{manifest()}.isSuccess
    @Synchronized private fun prepare():Path {
        check(!closed)
        dir?.let{return it}
        val digest=manifest().getProperty("sha256")
        val temp=Files.createTempDirectory("devferry-core-")
        try{
            if(Files.getFileStore(temp).supportsFileAttributeView("posix")) {
                Files.setPosixFilePermissions(temp,PosixFilePermissions.fromString("rwx------"))
            }
            val node=temp.resolve(filename)
            open("chat-runtime/$filename").use{Files.copy(it,node)}
            val sha=MessageDigest.getInstance("SHA-256")
            Files.newInputStream(node).use{input->
                val buffer=ByteArray(64*1024)
                while(true){val count=input.read(buffer);if(count<0)break;sha.update(buffer,0,count)}
            }
            require(sha.digest().joinToString(""){"%02x".format(it)}==digest){"Bundled runtime checksum mismatch"}
            if(Files.getFileStore(temp).supportsFileAttributeView("posix")) {
                Files.setPosixFilePermissions(node,PosixFilePermissions.fromString("rwx------"))
            }
            require(Files.isExecutable(node)){"Bundled runtime cannot execute"}
            open("chat-core/stdio.cjs").use{Files.copy(it,temp.resolve("stdio.cjs"))}
            dir=temp;return temp
        }catch(e:Exception){cleanup(temp);throw e}
    }
    fun node():Path=prepare().resolve(filename)
    fun entry():Path=prepare().resolve("stdio.cjs")
    private fun cleanup(path:Path) {
        // Windows can keep a process image open briefly after termination.
        for(file in listOf(path.resolve("stdio.cjs"),path.resolve(filename),path)) {
            try{Files.deleteIfExists(file)}catch(_:Exception){file.toFile().deleteOnExit()}
        }
    }
    @Synchronized override fun close(){closed=true;dir?.let{cleanup(it)};dir=null}
}
