# DevFerry V0.1 技术设计

日期：2026-12-28｜项目：DevFerry｜状态：技术架构已确认，尚未实现

## 1. 产品目标和边界

一款可安装到桌面版 VS Code 与 IntelliJ Platform IDE 的 AI Chat 插件，用户自带模型供应商、URL、API Key 和模型名称，不依赖官方 AI 助手订阅。V0.1 在两个 IDE 内完成流式多轮文字对话、停止、重新生成、切换模型、新建/恢复本地会话、Markdown/代码高亮与复制、显式添加当前选中代码。提供配置和连接测试，以及显式代理设置。跨 IDE 是功能与代码复用，而非同步两边的历史记录。

非目标：Agent、MCP、自动补全、自动写文件、执行命令、全仓库索引、RAG、图片、工具调用、云端账号/同步、额外常驻后端、VS Code Web、公开市场发布。OpenAI Responses API 不是第一版必需能力；后续可以新增 Adapter。Anthropic thinking 与 tool-use 不启用，不把隐藏推理当作正文。

## 2. 方案选择（已确认）

| 方案 | 优点 | 代价 |
|---|---|---|
| 两套原生插件 | 各自生态自然 | 聊天和模型协议逻辑重复 |
| 共享核心、UI、两套 IDE Adapter | 一套业务逻辑、可逐步扩展 Agent；无需服务端 | 需要设计桥接协议、分发 JetBrains Node runtime |
| 独立后端 | 便于云端同步、集中监控 | 增加部署、认证、隐私与可用性成本 |

选择第二种。共享 React/TypeScript/Vite UI，Chat Core 使用 TypeScript/Node.js；VS Code 宿主进程直接调用 Core，JetBrains Kotlin/Gradle 插件通过 stdin/stdout 与本机按需启动的 Core 子进程通信；不监听 HTTP 端口。JetBrains 发布包包含对应 OS/架构的 Node runtime；开发阶段允许明确指定本机 Node 路径。发布验收不能依赖用户全局 Node。

## 3. 责任边界

- protocol：纯类型与可校验消息定义；请求 ID、会话 ID、事件版本、消息长度限制。
- core：Provider 配置校验、SSE 解析、对话请求组装、取消/错误/完成、会话状态；不依赖 IDE 与 DOM。
- ui：呈现会话、配置表单、事件状态；不持有长期凭据，不直连供应商。
- vscode：WebviewView、命令、用户级配置、SecretStorage、本地历史、编辑器选区；直接调用 Chat Core。
- jetbrains：ToolWindow、JCEF、PasswordSafe、PersistentState/本地历史、选区、子进程生命周期；转发消息，不重复实现 Provider。

两端 UI→Host 仅允许定义好的命令；Host 读取凭据后才调用 Core。JetBrains Host→Core 仅在匿名 stdio 中注入临时请求凭据；绝不放 argv、环境持久文件、日志或 UI 回传。配置表单录入 Key 的值仅在提交时短暂存在，保存后清空，宿主只返回 hasKey。Markdown 禁止原始 HTML、远程资源和自动打开链接；选区片段在发送前可见、可移除，未明确添加不读取/上传源码。会话历史仅本地保存，按项目隔离，可删除；没有遥测。

## 4. API 与网络

ProviderProfile：id、name、protocol（openai-chat / anthropic-messages）、baseUrl、modelId、maxOutputTokens、timeoutMs、proxyMode（direct / explicit）、proxyUrl（可选，无用户名密码）。密钥单独储存，通过 profile.id 查询。默认 maxOutputTokens=4096，timeoutMs=60000；供应商不支持时在 UI 中展示原始类别的去敏错误。

baseUrl 定义为 API 根地址（如 https://gateway.example/v1）；若用户提供域名根或路径末尾已经是 /v1，归一化确保只追加一次 /v1，再追加 /chat/completions 或 /messages；拒绝已包含终端路径、query、fragment、URL 内凭据。支持自定义前缀 /api/v1。默认 HTTPS；HTTP 仅允许 loopback 完整地址用于开发 mock 或本地服务。Anthropic 同时携带 x-api-key、anthropic-version: 2023-06-01（适配目标版本，可在未来增加版本配置）；OpenAI Authorization: Bearer。OpenAI Chat Completions 用 stream=true；Anthropic Messages 用 stream=true、max_tokens 与独立 system 字段（如有）。

统一事件 delta(text)、usage(input/output，可缺省)、done(reason)、error(category,retryable)、canceled。不能把断开的 SSE 连接误认为成功；明确结束标志及对应停止原因才能完成。无自动重试已开始产生的内容，重新生成由用户发起新请求。429、401、网络错误、超时、流中错误、子进程中断明确区分。显式 HTTP 代理不依赖终端环境变量，默认 direct；代理只经配置用于模型请求，不禁用 TLS 校验，不跟随带凭据请求的重定向。默认不替用户发请求；连接测试需手动触发，提示可能计费。

## 5. 实现顺序、支持矩阵与验收

V0.1 分五个里程碑：Core 两协议 → UI → VS Code → JetBrains → 完整交付。首次技术验证优先 macOS ARM64；VS Code 桌面与 IntelliJ IDEA 是首批实际运行目标，其他系统/架构和 JetBrains 产品须额外构建与验证，不预先声称兼容。构建基线 Node 22.x、pnpm 锁定版本、TypeScript、JDK 21、IntelliJ Platform 2025.3（253）作为首个 SDK 编译候选，实际 Gradle/JBR/插件依赖在 P0 核实并固定；IDE 兼容区间只公布已验证范围。IDE 运行时 JCEF 不可用时显示可理解的提示。最终安装包分别为 .vsix 与 JetBrains .zip，不发布市场。

验收：两类 mock SSE（含分片、中文、取消、错误）通过；同一供应商配置在两端均能完成正常流式多轮对话；停止不会继续追加；历史恢复、移除选区、切换模型和手动测试连接可用；项目文件、Key 不会被意外上传或持久化；生成各自可安装包，实际运行记录注明 IDE/平台/版本。模型调用真实供应商使用用户主动提供的凭据和小额测试，不作为默认 CI 测试。

## 6. 官方参考

- [VS Code Webview](https://code.visualstudio.com/api/extension-guides/webview)
- [VS Code API / SecretStorage](https://code.visualstudio.com/api/references/vscode-api)
- [JetBrains Tool Windows](https://plugins.jetbrains.com/docs/intellij/tool-windows.html)
- [JetBrains JCEF](https://plugins.jetbrains.com/docs/intellij/embedded-browser-jcef.html)
- [JetBrains Credentials Store](https://plugins.jetbrains.com/docs/intellij/persisting-sensitive-data.html)
- [JetBrains Build Number Ranges](https://plugins.jetbrains.com/docs/intellij/build-number-ranges.html)
- [IntelliJ Platform Gradle Plugin 2.x](https://plugins.jetbrains.com/docs/intellij/tools-intellij-platform-gradle-plugin.html)
- [OpenAI Chat Completions streaming events](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events)
- [Anthropic Streaming Messages](https://platform.claude.com/docs/en/build-with-claude/streaming)
- [Anthropic API versioning](https://platform.claude.com/docs/en/api/versioning)
