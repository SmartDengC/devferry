# P4 · JetBrains Chat 插件与私有 stdio

## 交付与边界

- IntelliJ Platform ToolWindow 加载同一份 P2 React production bundle，使用 nonce CSP 的纯本地 JCEF 文档和 JBCefJSQuery；禁止外部导航、网络、远程资源。JCEF 不可用时显示提示。
- Kotlin HostBridge 使用 P3 同一公开消息契约。Node 子进程经匿名 stdin/stdout 调用同一个共享 Core，不监听对话 HTTP 服务，无额外后端。按需启动，校验 Node 22 路径和版本，固定参数、不通过 shell、Key 不放 argv 或环境变量；异常退出只反馈 runtime error，下次用户主动请求才启动新进程。
- 子进程 stdio v1：`hello/ready` 原 P0 兼容；`chat.start` 私有 payload 含 requestId/sessionId/profile/messages/apiKey；`chat.cancel` 只含 requestId/sessionId；`chat.event` 为共享 ChatEvent。单行最大 2 MiB，严格 UTF-8、拒绝未知字段与方法、重复活跃请求，EOF 取消活跃流；stdout 只写协议帧。
- 用户级供应商与 Node 路径通过应用级 PersistentState + IDE config/devferry 原子写穿非秘密文件存储，不读项目设置；Key 仅 IDE PasswordSafe（IDE 自己的密钥存储策略决定跨重启可用性），只返回 hasKey。更改已保存端点/协议/代理需重新输 Key。
- 按项目 base path 哈希隔离本地 JSON 历史，发送用户消息先落盘、仅完成助手回答落盘，取消/错误不保存部分回复。单会话 768 KiB、单项目 32 MiB；损坏历史保留并提示。
- 只读取明确选中的编辑器内容，预览后可移除，发送时必须匹配预览；只允许明确复制文本，无 Agent、MCP、代码写入或执行命令。所有 IDE IO 在后台，JCEF/编辑器操作分派 EDT。
- P4 ZIP 内包含 Core 单文件 bundle 和共享 UI，不包含 Node runtime。本阶段需在 JetBrains 内明确选择本机 Node 22，P5 再进行官方 runtime 分发、校验、许可及跨平台发布验收。

## 构建、使用

仓库根目录，Node 22.x / pnpm 9.3.0：

```sh
pnpm install --frozen-lockfile
pnpm -r build
pnpm --filter @assistant/core bundle:stdio
pnpm -r typecheck
pnpm -r test
```

JetBrains 模块，JDK 21（macOS 现有 IDEA 的 JBR 21 也可）：

```sh
cd extensions/jetbrains
# 本机已有 IntelliJ IDEA 2025.2.5 时：
./gradlew -PlocalIdePath="/Applications/IntelliJ IDEA.app" buildPlugin
```

其他系统的开发者可用固定 SDK（省略 localIdePath）；尚未实测。产物 `build/distributions/devferry-jetbrains-0.1.0.zip`。在 IDEA Settings → Plugins → 齿轮 → Install Plugin from Disk… 选择 ZIP；重启打开右侧 **DevFerry**，点击“选择 Node 22”选择本机 Node 22 可执行文件（例如 nvm 安装后用 `nvm use 22; command -v node` 查看路径），填写自定义供应商协议、Base URL、Model ID、API Key，返回 Chat。手动连接测试可能产生小额模型费用；生产 Base URL 使用 HTTPS，HTTP 仅 loopback。

## 复现实测

```sh
# 执行实际打包 worker 的 Kotlin 子进程测试：
./gradlew -PlocalIdePath="/Applications/IntelliJ IDEA.app" \
  -PsmokeNode="$(command -v node)" -PsmokeEntry="$(cd ../../packages/core && pwd)/dist/stdio.cjs" test
# 真实隔离 runIde，合成项目；不修改日常 IDE：
FIXTURE="$(mktemp -d)"; printf 'val example = 42\n' > "$FIXTURE/example.kt"
./gradlew -PlocalIdePath="/Applications/IntelliJ IDEA.app" \
  -PchatNode="$(command -v node)" -PchatAutoOpen=true -PchatDebug=true runIde --args="$FIXTURE"
```

仅 `chatDebug=true` 的 synthetic runIde 沙箱启用 test-only 本地随机 JCEF debug 端口和 fixture 选区，使用 in-process JCEF 便于 CDP；普通安装不会开启。查看沙箱 log/idea.log 末尾 DEVFERRY_P4_CDP_PORT，在另一终端运行：

```sh
DEVFERRY_JCEF_PORT=<log-port> DEVFERRY_TEST_STATE=/tmp/devferry-p4-test-state.json \
  node scripts/test-ide.cjs
# 退出该测试 IDE，重开同项目，取新的端口：
DEVFERRY_JCEF_PORT=<new-log-port> DEVFERRY_TEST_STATE=/tmp/devferry-p4-test-state.json \
  DEVFERRY_TEST_MODE=restore node scripts/test-ide.cjs
# 再打开独立合成项目，取新端口，DEVFERRY_TEST_MODE=isolation。
```

仅使用 synthetic fixture 和 127.0.0.1 SSE，不能对真实用户 IDE/项目运行该调试脚本。开发 IDE 的授权与 JCEF 能力以实际平台为准；不验证未测试的其他 IDE 产品。

## 已验证

macOS ARM64 / IntelliJ IDEA 2025.2.5 (252.28238.7) / JBR 21.0.9 / JCEF 122 / Node 22.23.1 / pnpm 9.3.0。

- 78/78 Vitest：P0–P3 76 项 + 新增 IPC 2 项；workspace build/typecheck、Node stdio 与双协议 mock CLI、VS Code P0 及真实 VSIX Chat 流程回归通过。
- 11/11 Kotlin JUnit：实际 bundled Node、Profile/History/Host、执行权限和子进程关闭、异常退出后主动重启、错误握手与握手超时、JCEF HTML、元数据写穿；0 skipped、0 failures。
- 真实 IDEA JCEF React UI：双协议、短连接测试、选区添加与移除、停止与重生成，成功通过。供应商 metadata 立即落盘且无 synthetic Key。重新启动项目 A 后恢复历史与 PasswordSafe 密钥状态，实际短连接测试再次成功；项目 B 独立空历史且可见同一用户级配置。测试 IDE 停止时 Node 子进程退出。
- Gradle buildPlugin 成功，ZIP 内部 JAR 含 chat-ui、chat-core、插件描述与 Kotlin classes，并附运行时说明；尚不发布 Marketplace。


首次跨重启测试发现 IDE PersistentState 在强制停止开发 IDE 前没有及时生成 XML；因此增加用户级非密钥元数据原子写穿文件。之后实际 A→重启 A→B 验收通过。实际 runIde 经明确调试旗标使用 in-process JCEF；默认 out-of-process JCEF 完整 Chat、其他 OS/IDE 产品、同项目并发写入和最终独立 Node runtime 分发在 P5 继续验收。Vite chunk 大小提示、macOS 测试启动器的 JCEF sandbox 警告不作为生产安全验证结论。
