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
}
kotlin { jvmToolchain(21) }
intellijPlatform {
    // P0 provides no searchable settings.
    buildSearchableOptions = false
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

// Package exactly the same production UI and bundled Node worker used by the shared workspace.
tasks.processResources {
    val ui = rootProject.file("../../packages/ui/dist")
    val core = rootProject.file("../../packages/core/dist/stdio.cjs")
    doFirst { require(ui.resolve("index.html").isFile && core.isFile) { "Run pnpm -r build and pnpm --filter @assistant/core bundle:stdio first" } }
    from(ui) { into("chat-ui") }
    from(core) { into("chat-core") }
}
tasks.named<JavaExec>("runIde") {
    providers.gradleProperty("chatNode").orNull?.let { systemProperty("devferry.chat.node", it) }
    if (providers.gradleProperty("chatAutoOpen").orNull == "true") systemProperty("devferry.chat.autoOpen", "true")
    if (providers.gradleProperty("chatDebug").orNull == "true") {
        // Only the synthetic runIde test sandbox uses these JVM flags; installed IDE is unchanged.
        systemProperty("devferry.chat.debug", "true")
        systemProperty("idea.trust.all.projects", "true")
        systemProperty("jcef.remote.enabled", "false")
        systemProperty("ide.browser.jcef.debug.port.random.enabled", "true")
    }
}

// Include the developer-preview runtime instructions alongside the built plugin JAR.
tasks.named<Zip>("buildPlugin") { from(rootProject.file("README.md")) }
