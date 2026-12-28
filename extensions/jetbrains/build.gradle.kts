import java.util.Properties
import java.security.MessageDigest

plugins {
    kotlin("jvm") version "2.1.20"
    id("org.jetbrains.intellij.platform") version "2.5.0"
}
group = "io.github.smartdengc.devferry"
version = "0.1.0"
repositories {
    mavenCentral()
    intellijPlatform { defaultRepositories() }
}
dependencies {
    intellijPlatform {
        val localIde = providers.gradleProperty("localIdePath").orNull
        if (localIde != null) local(localIde)
        else intellijIdeaUltimate(providers.gradleProperty("platformVersion").get())
    }
    testImplementation("junit:junit:4.13.2")
    intellijPlatform { pluginVerifier("1.411") }
}
kotlin { jvmToolchain(21) }
intellijPlatform {
    // P0 provides no searchable settings.
    buildSearchableOptions = false
    pluginVerification {
        ides {
            val localIde = providers.gradleProperty("localIdePath").orNull
            if (localIde != null) local(localIde)
            else ide(org.jetbrains.intellij.platform.gradle.IntelliJPlatformType.IntellijIdeaUltimate, providers.gradleProperty("platformVersion").get())
        }
    }
    pluginConfiguration {
        ideaVersion {
            sinceBuild = "252"
            untilBuild = "252.*"
        }
    }
}
tasks.withType<Test>().configureEach {
    useJUnit()
    providers.gradleProperty("smokeNode").orNull?.let { systemProperty("devferry.smoke.node", it) }
    providers.gradleProperty("smokeEntry").orNull?.let { systemProperty("devferry.smoke.entry", it) }
}
tasks.named<JavaExec>("runIde") {
    // Gradle plugin 2.5.0 resolves the macOS local IDE boot JAR one directory too high.
    providers.gradleProperty("localIdePath").orNull?.let { localIde ->
        val root = file(localIde)
        val bootJar = if (root.name.endsWith(".app")) root.resolve("Contents/lib/nio-fs.jar") else root.resolve("lib/nio-fs.jar")
        if (bootJar.isFile && (root.name.endsWith(".app") || root.name == "Contents")) {
            jvmArgs("-Xbootclasspath/a:${bootJar.absolutePath}")
        }
    }
    if (providers.gradleProperty("smokeAutoOpen").orNull == "true") systemProperty("devferry.smoke.autoOpen", "true")
    providers.gradleProperty("smokeNode").orNull?.let { systemProperty("devferry.smoke.node", it) }
    providers.gradleProperty("smokeEntry").orNull?.let { systemProperty("devferry.smoke.entry", it) }
}

val runtimeTarget = providers.gradleProperty("runtimeTarget").orElse(providers.provider {
    val os = System.getProperty("os.name").lowercase()
    val family = when {
        os.startsWith("mac") -> "darwin"
        os.startsWith("windows") -> "win"
        os.startsWith("linux") -> "linux"
        else -> error("Unsupported build OS")
    }
    val arch = when (System.getProperty("os.arch").lowercase()) {
        "aarch64", "arm64" -> "arm64"
        "amd64", "x86_64", "x64" -> "x64"
        else -> error("Unsupported build architecture")
    }
    "$family-$arch"
})
val runtimeStage = runtimeTarget.map { target ->
    require(target in setOf("darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win-x64"))
    layout.buildDirectory.dir("runtime/$target").get().asFile
}
// Package exactly the same production UI and bundled Node worker used by the shared workspace.
tasks.withType<Test>().configureEach {
    systemProperty("devferry.runtime.target", runtimeTarget.get())
}
tasks.processResources {
    val ui = rootProject.file("../../packages/ui/dist")
    val core = rootProject.file("../../packages/core/dist/stdio.cjs")
    doFirst { require(ui.resolve("index.html").isFile && core.isFile) { "Run pnpm -r build and pnpm --filter @assistant/core bundle:stdio first" } }
    from(ui) { into("chat-ui") }
    from(core) { into("chat-core") }
    val notices = rootProject.file("../../extensions/vscode/dist/ThirdPartyNotices.txt")
    from(notices) { into("META-INF") }
    doFirst { require(notices.isFile) { "Run pnpm -r build to generate dependency notices" } }
    from(runtimeStage) { into("chat-runtime"); include("node", "node.exe", "runtime.properties", "LICENSE") }
    doFirst {
        val stage = runtimeStage.get()
        val binary = if(runtimeTarget.get() == "win-x64") "node.exe" else "node"
        require(stage.resolve(binary).isFile && stage.resolve("runtime.properties").isFile && stage.resolve("LICENSE").isFile) {
            "Run node scripts/runtime.mjs " + runtimeTarget.get() + " from repository root first"
        }
        val props = Properties().apply { stage.resolve("runtime.properties").inputStream().use { load(it) } }
        require(props.getProperty("target") == runtimeTarget.get() && props.getProperty("filename") == binary)
        val digest = MessageDigest.getInstance("SHA-256")
        stage.resolve(binary).inputStream().use { input ->
            val buffer = ByteArray(65536)
            while(true) { val n = input.read(buffer); if(n < 0) break; digest.update(buffer,0,n) }
        }
        require(digest.digest().joinToString("") { "%02x".format(it) } == props.getProperty("sha256")) { "Runtime stage checksum mismatch" }
    }
}
tasks.named<JavaExec>("runIde") {
    if (providers.gradleProperty("chatAutoOpen").orNull == "true") systemProperty("devferry.chat.autoOpen", "true")
    if (providers.gradleProperty("chatDebug").orNull == "true") {
        // Only the synthetic runIde test sandbox uses these JVM flags; installed IDE is unchanged.
        systemProperty("devferry.chat.debug", "true")
        systemProperty("idea.trust.all.projects", "true")
        systemProperty("jcef.remote.enabled", "false")
        systemProperty("ide.browser.jcef.debug.port.random.enabled", "true")
    }
}

// Platform-specific distribution, with Node's full license available inside the JAR.
tasks.named<Zip>("buildPlugin") {
    archiveFileName.set(runtimeTarget.map { "devferry-jetbrains-${project.version}-$it.zip" })
    from(rootProject.file("README.md"))
}
