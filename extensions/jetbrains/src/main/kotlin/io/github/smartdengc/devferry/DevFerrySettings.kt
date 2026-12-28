package io.github.smartdengc.devferry

import com.intellij.openapi.components.*
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.PathManager
import java.nio.file.Path
import com.intellij.credentialStore.CredentialAttributes
import com.intellij.ide.passwordSafe.PasswordSafe

@Service(Service.Level.APP)
@State(name="DevFerrySettings",storages=[Storage("devferry.xml",roamingType=RoamingType.DISABLED)])
class DevFerrySettings:PersistentStateComponent<DevFerrySettings.Data>{
    data class Data(var profiles:String="[]",var nodePath:String="")
    @Volatile private var data=Data()
    private val local=LocalMetadata(Path.of(PathManager.getConfigPath()).resolve("devferry"))
    override fun getState()=data.copy()
    override fun loadState(state:Data){data=state.copy()}
    var nodePath:String
        get()=local.readNode()?:data.nodePath
        set(value){local.writeNode(value);data=data.copy(nodePath=value);saveSoon()}
    // Saving a provider is an explicit settings action. Schedule IDE persistence on EDT.
    private fun saveSoon(){val app=ApplicationManager.getApplication();app.invokeLater{if(!app.isDisposed)app.saveSettings()}}
    val store by lazy {
        ProfileStore({local.readProfiles()?:data.profiles},{local.writeProfiles(it);data=data.copy(profiles=it);saveSoon()},object:SecretAccess{
            private fun attr(id:String)=CredentialAttributes("DevFerry:provider:"+id)
            override fun get(id:String)=PasswordSafe.instance.getPassword(attr(id))
            override fun put(id:String,value:String){PasswordSafe.instance.setPassword(attr(id),value)}
            override fun remove(id:String){PasswordSafe.instance.setPassword(attr(id),null)}
        })
    }
}
