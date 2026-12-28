# DevFerry P0 — 工具链与桥接验证

日期：2026-12-28。范围：工程骨架、版本固定、最小握手。不是可用 Chat 产品；无模型调用、API Key、远程后端或 MCP。

## 已验证的工具链

| 工具 | 版本/范围 |
|---|---|
| OS | macOS ARM64 |
| Node | 22.23.1；项目要求 Node 22.x |
| pnpm | 9.3.0，packageManager 与 lockfile 已固定 |
| TypeScript / Vitest | 5.8.3 / 3.2.4 |
| VS Code 测试实例 | 1.100.3 ARM64（测试框架临时下载） |
| IntelliJ IDEA / JBR | 2025.2.5 / 252.28238.7，JBR 21.0.9 JCEF |
| Gradle / IntelliJ Platform Gradle Plugin | 8.12 / 2.5.0 |
| Kotlin / JUnit | 2.1.20 / 4.13.2 |

P0 调整：原设计的 2025.3 为候选；为验证实际现有 SDK，先固定 2025.2.5（252.*）；不宣称较新或其他 JetBrains IDE 已兼容。Gradle 插件 2.5.0 是本次通过验证的旧版，后续扩大兼容范围时重新评估。JCEF 在 252 随 JBR/平台提供，不引入其它 IDE 产品依赖。VS Code 扩展包名使用 devferry（对应扩展 ID），仍属于 pnpm workspace。UI 包仅占位，React 在 P2 实现。

## 代码结构及原理

- packages/protocol：严格的版本 1 ping/pong、hello/ready 契约。
- packages/core：调用同一协议函数；stdio 只接受非秘密 hello，逐行输出 ready，非法帧忽略；EOF 后退出。P1 才引入 ChatRequest 与真正的 2 MiB 分帧协议。
- packages/ui：共享 UI 的空包边界。
- extensions/vscode：Explorer 内 DevFerry Smoke Webview。实际 JS 发 ping，插件调用 Core 并返回 pong，Webview 回 ack；实例集成测试等待完整 round trip。
- extensions/jetbrains：ToolWindow 用静态本地 JCEF 页调用 Kotlin；JS 回 ack；Kotlin 通过检验过的显式开发路径启动 Node 并从私有 stdin/stdout 读取 ready。固定参数、不通过 shell、不使用模型。
- JetBrains Gradle wrapper 8.12 与官方 distribution SHA256 固定。runIde 用独立开发沙箱，不操作已有项目。

## 可复现运行

在项目根目录选择 Node 22 与 pnpm 9.3.0，不改变机器全局默认版本：

```bash
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm -r build
pnpm -r typecheck
pnpm -r test
pnpm --filter @assistant/core test:stdio
pnpm --filter devferry test:ide
```

VS Code 测试自动下载 1.100.3 并使用独立 user-data/extension 目录；也可显式设置 DEVFERRY_VSCODE_EXECUTABLE 为匹配版本的现有可执行文件。不安装到日常 VS Code。

从仓库根目录运行 IDEA：

```bash
# 使用 JDK 21；如本机已装 IDEA，可使用其 JBR 21：
export JAVA_HOME="/Applications/IntelliJ IDEA.app/Contents/jbr/Contents/Home"
export PATH="$JAVA_HOME/bin:$PATH"
NODE="$(command -v node)"
ENTRY="$(pwd)/packages/core/dist/stdio.js"
cd extensions/jetbrains
./gradlew -PlocalIdePath="/Applications/IntelliJ IDEA.app" \
  -PsmokeNode="$NODE" -PsmokeEntry="$ENTRY" test buildPlugin

# 只在 P0 开发实例内自动打开自检窗口（可选）。
FIXTURE="$(mktemp -d)"
printf "DevFerry P0 test project\n" > "$FIXTURE/README.md"
./gradlew -PlocalIdePath="/Applications/IntelliJ IDEA.app" \
  -PsmokeNode="$NODE" -PsmokeEntry="$ENTRY" -PsmokeAutoOpen=true \
  runIde --args="$FIXTURE"
```

非 macOS 或未安装该版本，使用 JDK 21 并省略 localIdePath 让 Gradle 解析固定 SDK；其它平台仍需验证。默认不自动打开 P0 窗口或启动 Node（须主动打开并点击，或由开发参数显式启用）。

回看 DevFerry Smoke ToolWindow：应看到 PASS: JCEF ↔ Kotlin 与 PASS: Kotlin ↔ Node。日志对应 DEVFERRY_P0_JCEF_PASS / DEVFERRY_P0_NODE_PASS；退出 IDE 后 runIde 结束。

## 本次真实结果

| 检查 | 结果 |
|---|---|
| pnpm build / typecheck | 通过（4 个 workspace 包） |
| Vitest | 5/5（协议 3、Core 2；先确认缺失实现时失败） |
| 真正 Node 子进程 | hello/ready、错误帧忽略、EOF 后退出，PASS |
| VS Code 开发宿主 | 真实 Webview → host → Core → Webview ack，PASS，测试进程退出 0 |
| Kotlin/JUnit | 2/2，0 skipped、0 failures、0 errors（包括实际 Kotlin→Node 进程） |
| Gradle buildPlugin | BUILD SUCCESSFUL，临时生成 devferry-jetbrains-0.1.0.zip |
| IDEA runIde | 实际 252 SDK 加载 DevFerry，在合成项目打开 ToolWindow；两条 PASS 标记均出现 |
| 清理 | 验证完成后只结束已确认的独立开发 IDEA 进程；未修改日常 IDE 配置 |

关键诊断：Gradle 2.5.0 本机 .app 路径生成的 bootclasspath 少了 Contents，导致 MultiRoutingFileSystemProvider ClassNotFoundException；检查 product-info 和本机 nio-fs.jar 后仅给 local IDE 的 runIde 补实际 jar。无 settings 的 P0 不需要 buildSearchableOptions，明确关闭。最终构建、真实 runIde 都通过。测试 launcher 的 JCEF 日志提示沙箱与普通 launcher 不同；仅加载固定的本地测试 HTML，不作为正式 UI 安全验证，P2/P4 还要完成 CSP、输入校验及导航保护。

## 下一阶段边界

P1 实现 ProviderProfile、HTTP/SSE、两种模型协议与会话控制；不要直接把 P0 的固定 hello/ready 当作正式 IPC schema。P5 打包时需从 Node 官方发行版按 OS/架构取 runtime，核对对应 SHA256（及签名）、附带 Node 许可证和第三方许可，验证独立安装；P0 不分发 runtime，不发布市场。
