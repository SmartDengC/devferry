package io.github.smartdengc.devferry

import java.nio.file.*

/** Write-through non-secret settings in IDE config, outside projects and independent of IDE save timing. */
class LocalMetadata(private val root:Path){
    private fun read(name:String):String?{
        val file=root.resolve(name)
        if(!Files.exists(file))return null
        require(Files.size(file)<=1024*1024)
        return Files.readString(file)
    }
    private fun write(name:String,value:String){
        require(value.toByteArray(Charsets.UTF_8).size<=1024*1024)
        Files.createDirectories(root);val temp=Files.createTempFile(root,"metadata-",".tmp")
        try{Files.writeString(temp,value)
            try{Files.move(temp,root.resolve(name),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING)}
            catch(_:AtomicMoveNotSupportedException){Files.move(temp,root.resolve(name),StandardCopyOption.REPLACE_EXISTING)}
        }finally{Files.deleteIfExists(temp)}
    }
    @Synchronized fun readProfiles()=read("providers-v1.json")
    @Synchronized fun writeProfiles(value:String)=write("providers-v1.json",value)
    @Synchronized fun readNode()=read("node-path.txt")
    @Synchronized fun writeNode(value:String)=write("node-path.txt",value)
}
