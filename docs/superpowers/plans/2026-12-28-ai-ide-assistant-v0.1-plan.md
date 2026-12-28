# DevFerry V0.1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 此文件是实施计划，不代表已开发或测试。执行前先阅读设计文档。

**Goal:** 让 VS Code 和 IntelliJ IDEA 共用一套 Chat UI 与 Chat Core，支持用户自定义 OpenAI Chat Completions、Anthropic Messages 供应商及流式多轮 Chat。

**Architecture:** Monorepo 中的 protocol、core、ui 三个共享包与两个 IDE Adapter。VS Code 直接调用 Core；JetBrains 使用 Kotlin/JCEF，通过私有 stdio 调用按需启动的同一 Node Core；没有外部服务。

**Tech Stack:** TypeScript、Node.js 22.x、pnpm、React/Vite、Vitest、VS Code Extension API、Kotlin、JDK 21、Gradle IntelliJ Platform Plugin 2.x、HTTP/SSE。

**Spec:** `docs/superpowers/specs/2026-12-28-ai-ide-assistant-design.md`（本仓库设计文档）。

## Global Constraints

- V0.1 只做 Chat；不使用 Agent、MCP、自动改文件、命令执行、代码补全、RAG、账号同步或外部后端。
- OpenAI Chat Completions 和 Anthropic Messages 由独立 Adapter 实现；禁止 IDE 或 UI 复制 Provider 逻辑。
- Node 22.x、JDK21、IntelliJ 2025.3（253）为首次编译候选；P0 核对并固定版本。默认 maxOutputTokens=4096、timeoutMs=60000。HTTP 只允许 loopback；禁止关闭 TLS 校验；不跟随带凭据的请求重定向。
- SecretStorage/PasswordSafe 存储密钥，用户级设置不允许仓库覆盖；不把 Key 放日志、UI 事件、历史、命令行或 Git；无遥测。
- 代码上下文只有用户明确选取并确认发送的文本；本地会话按项目隔离，不跨 IDE 同步。
- 每阶段有测试、验证记录、独立提交或 PR；用户审阅后合并，不自动发布市场。

## Review Focus

1. 自定义 URL 已带 /v1 或 /api/v1 时不会重复拼接；禁止带凭据、查询、终端路径的 URL（P1.1）。
2. SSE 多字节中文跨 chunk、分隔符分片、网络半途断开与协议内错误，不损坏文本或伪报成功（P1.2–P1.3）。
3. 取消后迟到事件不能修改下一次生成，重生成不得叠加旧回答（P1.4/P2）。
4. 工作区设置注入、恶意 Markdown / 桥接消息、Key 误入日志/历史；未授权代码不会发送（P2/P3/P4）。
5. JetBrains 子进程崩溃、无 JCEF、没有全局 Node、错误平台 runtime，必须及时提示，不能阻塞 UI 或遗留进程（P0/P4/P5）。

## 目录和接口

```
devferry/
  package.json, pnpm-workspace.yaml, pnpm-lock.yaml, tsconfig.base.json
  packages/protocol/src/{provider.ts,chat.ts,bridge.ts}
  packages/core/src/{provider/,network/,session/,ipc/}
  packages/ui/src/{bridge/,chat/,settings/,components/}
  extensions/vscode/src/{extension.ts,chatView.ts,hostBridge.ts,storage.ts}
  extensions/jetbrains/{build.gradle.kts,gradle.properties,src/main/kotlin/...}
  tests/fixtures/{openai/,anthropic/}
  docs/{superpowers/,verification/}
```

以下为计划级契约，非产品代码：

- ProviderProfile = {id,name,protocol,baseUrl,modelId,maxOutputTokens,timeoutMs,proxyMode,proxyUrl?}。protocol = openai-chat | anthropic-messages。
- ChatMessage = {id,role:user|assistant,content:string}。系统提示独立于历史；V0.1 不启用 tools / thinking。
- ChatRequest = {requestId,sessionId,profile:ProviderProfile,messages:ChatMessage[],system?:string}；历史中仅包含实际发送消息和已完成助手回答。Host→Core 的 PrivateChatRequest = ChatRequest + apiKey（仅内存/匿名 stdio，绝不返回 UI）。
- ChatEvent = {requestId,sessionId,type:delta|usage|done|error|canceled, ...}。delta.text:string；usage.inputTokens?/outputTokens?；done.reason:string；error.category:auth|rate_limit|network|timeout|protocol|provider|runtime、error.message（去敏）、retryable:boolean。
- ProviderAdapter.stream(request:PrivateChatRequest,signal:AbortSignal):AsyncIterable<ChatEvent>。
- Core ChatController.start(request:PrivateChatRequest,onEvent:(event:ChatEvent)=>void):Promise<void>；cancel(requestId:string):void；每个 session 仅一个活跃请求。任何 terminal 事件只发生一次。
- HostBridge 允许：settings.list/save/delete/test、chat.start/cancel/regenerate/new/load/delete、context.getSelection；host 向 UI 发送响应与 chat.event；每条 envelope 带 version=1、id，响应关联 id；不同会话使用 sessionId/requestId。
- Host 负责读取 Secret、持久化和组装所选上下文；UI 不直接调用模型。私有 stdio 仅使用 `hello`、`chat.start`、`chat.cancel`、`chat.event`，一行一 JSON；最大单帧 2 MiB，超限明确拒绝。诊断写 stderr 但无密钥和聊天正文。

---

## P0 构建基线与最小技术验证（PR 1，预计 1–2 个工作日）

**Files:** 根 package.json、pnpm-workspace.yaml、tsconfig.base.json、.gitignore；packages/* 最小 package.json；extensions/jetbrains 的 Gradle wrapper、build.gradle.kts、gradle.properties；docs/verification/00-toolchain.md。

- [ ] 写版本核对与烟雾验收清单：Node 22.x、pnpm 精确版、JDK21、VS Code 实际版本、IntelliJ SDK/JBR 构建 253 候选。依赖版本锁定，不写 latest。Gradle 版本与 IntelliJ 插件 2.x 的兼容组合以官方说明为准。
- [ ] 创建空包，命名 @assistant/protocol、@assistant/core、@assistant/ui、@assistant/vscode；每包设置 build、typecheck、test scripts。运行 `pnpm -r build` 与 `pnpm -r test`；至少 protocol 有一项最小测试，防止空测试误过。
- [ ] 在 VS Code Extension Development Host 中注册最小 WebviewView，用本地 HTML 实现一次 postMessage ping/pong。核实 JCEF：使用 installer/JBR，申明对应 SDK 所需 JCEF 依赖；最小 ToolWindow 加载本地 HTML，执行一次 Kotlin↔JS ping/pong；无 JCEF 时显示提示。执行 `./gradlew runIde` 并实际检查。
- [ ] 验证 Kotlin 启动本地 Node 22（开发时显式路径），stdout 单行 JSON 握手、stderr 去敏、关闭后子进程退出。记录 macOS ARM64 实测情况；明确发布包 runtime 的获取、校验和许可证处理。
- [ ] 提交 P0；如果 JCEF 或 runtime 不可行，先解决或调整架构，不继续搭 UI。

**验收：** 环境、IDE Webview/JCEF 与 Node 通信得到实际验证；尚未接入真实模型。

## P1 Chat Core（PR 2，预计 3–4 个工作日）

### P1.1 配置与统一类型

**Files:** packages/protocol/src/{provider.ts,chat.ts,bridge.ts}；packages/core/src/provider/endpoint.ts；packages/core/test/endpoint.test.ts。
**Interfaces:** `normalizeEndpoint(profile:ProviderProfile):URL`；`validateProfile(profile:unknown):ProviderProfile`；bridge `parseEnvelope(input:unknown):Envelope`。

- [ ] 写失败测试：`https://example.test`、`https://example.test/v1/` 均生成 /v1/chat/completions；`https://example.test/api/v1`+anthropic 生成 /api/v1/messages；带 query、fragment、URL credentials、终端路径、非 loopback HTTP、空 model id 均拒绝；非法 envelope / 版本拒绝。
- [ ] 执行 `pnpm --filter @assistant/core test -- endpoint`，确认失败。
- [ ] 实现接口及 schema 校验，配置默认值、锁定 protocol 字符串；Secret 类型与公开 profile 分开。
- [ ] 重跑测试通过、类型检查 `pnpm -r typecheck`，提交。

### P1.2 HTTP 与 SSE

**Files:** packages/core/src/network/{transport.ts,sse.ts}；packages/core/test/{transport,sse}.test.ts。
**Interfaces:** `streamHttp(url:URL,init:HttpRequest,signal:AbortSignal,network:NetworkOptions):AsyncIterable<Uint8Array>`；`parseSse(chunks:AsyncIterable<Uint8Array>):AsyncIterable<SseEvent>`（event?:string,data:string）。

- [ ] 测试：中文“你好”跨字节、CRLF/LF、多个 data 行、comment heartbeat、同 chunk 多事件、分片 EOF；本地 mock 返回 401/429/500；显式代理捕获目标，direct 不依赖 shell proxy；302 不转发 Key；超时/abort 中止底层连接。
- [ ] 测试先失败；实现增量 TextDecoder、行缓冲、受控帧大小、AbortController/超时与 HTTP proxy dispatcher（选择经核实能支持 HTTP CONNECT 的 Node 库、锁定版本）。响应流释放资源；禁止记录正文或头部。
- [ ] `pnpm --filter @assistant/core test -- transport sse` 通过，提交。

### P1.3 两个模型协议

**Files:** packages/core/src/provider/{adapter.ts,openai.ts,anthropic.ts,index.ts}；packages/core/test/providers.test.ts；tests/fixtures/{openai,anthropic}/。
**Interfaces:** ProviderAdapter、`createProvider(protocol:ProviderProfile['protocol']):ProviderAdapter`。

- [ ] 测试：mock OpenAI 接收 Bearer、model、messages、stream，返回 choices.delta.content + finish_reason（以及可选 usage）+ [DONE]；Anthropic 接收 x-api-key、anthropic-version、独立 system、max_tokens、stream，从 content_block_delta/text_delta 取文本、message_delta / usage、message_stop 取结束。两者归一化后均得 delta:“你”、delta:“好”、done；usage 可缺失，不请求不兼容额外参数。
- [ ] 加反例：HTTP401/429、Anthropic SSE error、OpenAI SSE error、截断流缺失终止事件、thinking/tool block、未知事件不误显示正文、max_tokens / length 正常结束但标记截断；日志不含 fake-key。
- [ ] 确认测试失败；实现两个 adapters（纯 HTTP 请求与各自事件解析）；使用相同 streamHttp/parseSse。认证/限流/网络/协议错误统一分类。
- [ ] `pnpm --filter @assistant/core test -- providers` 通过；简单 CLI 以本地 mock 为目标，打印文本和耗时、不打印密钥；提交。

### P1.4 会话和停止

**Files:** packages/core/src/session/{chatController.ts,history.ts}；packages/core/test/chatController.test.ts。
**Interfaces:** ChatController.start/cancel；`buildMessages(history:ChatMessage[],prompt:string,context?:SelectionContext):ChatMessage[]`；`regenerateHistory(history:ChatMessage[]):ChatMessage[]`。

- [ ] 测试：首次问题“你好”后续问“继续”发送完整已完成历史；取消后阻止迟到 delta，终止事件恰好一次；同一 session 重复 start 拒绝；重生成替换最后一条助手回答，不复制用户消息；失败/取消部分回答不得混入后续上下文。
- [ ] 测试先失败；实现请求/会话映射与 AbortController、事件状态机和历史组装，终止后清除内存凭据及活跃状态。
- [ ] `pnpm --filter @assistant/core test` 全绿，录入 docs/verification/01-core.md。**阶段验收：** 不依赖任一 IDE 即能运行两种 mock 流式多轮对话、取消和异常；提交。

## P2 共享 UI（PR 3，预计 2–3 个工作日）

**Files:** packages/ui/src/{bridge/client.ts,chat/state.ts,chat/ChatPanel.tsx,settings/ProviderForm.tsx,components/MarkdownMessage.tsx,main.tsx}；packages/ui/test/{chat,settings,security}.test.tsx。
**Interfaces:** `BridgeClient.request<T>(method:string,payload:unknown):Promise<T>`；`subscribe(listener:(event:ChatEvent)=>void):()=>void`；读取、保存、测试 profile；chat.start/cancel/new/regenerate；选择上下文/删除会话命令。

- [ ] 使用 mock HostBridge 写测试：配置 provider/baseUrl/model/Key 和显示 hasKey；切换模型；发送/流式追加/停止/重生成、新会话/历史面板，loading、401、429、超时显示明确信息；旧 requestId 的事件不能修改当前 session。
- [ ] 安全测试：原始 HTML、script、javascript: 链接和远程图片不渲染或不加载；复制代码仅显式点击；选择上下文在发送前可预览移除；保存后清空 Key，Key 不进入 localStorage 或 React 持久状态。
- [ ] `pnpm --filter @assistant/ui test` 先失败。
- [ ] 实现 React 组件、事件 reducer 与 transport-neutral bridge；在浏览器 mock 开发模式下调试，不直连任何供应商。加入 CSP，Markdown 渲染不允许 raw HTML，复制通过受限 host capability。
- [ ] `pnpm --filter @assistant/ui test && pnpm --filter @assistant/ui build`；UI 产物在两个 IDE 中使用同一份打包资源。录屏 1 次 mock 流式覆盖，提交。

## P3 VS Code 插件（PR 4，预计 2–3 个工作日）

**Files:** extensions/vscode/{package.json,src/extension.ts,src/chatView.ts,src/hostBridge.ts,src/storage.ts,src/context.ts}；extensions/vscode/test/hostBridge.test.ts；docs/verification/03-vscode.md。
**Interfaces:** `HostBridge.handle(envelope:Envelope):Promise<BridgeResponse>`；`ProfileStore.get(id)`、`save(profile,key?)`、`delete(id)`；`HistoryStore.list/load/save/delete(projectId,sessionId)`；`SelectionSource.getSelection():SelectionContext|null`。

- [ ] mock 宿主测试非法 method、profileId 越权、工作区 settings 不能改 provider URL/Key；SecretStorage 写入/更新/删除只回 hasKey；globalStorage 会话按 workspace 隔离、损坏 JSON 友好处理；只读明确选择的编辑器片段，无选区返回 null。
- [ ] 写集成测试使用 mock Core 发送事件、实际启动 Webview、停止和历史恢复；桥接收到未定义字段、重复 id、超限帧拒绝，不能调用任意文件或 shell。
- [ ] 测试先失败；注册 Activity Bar / WebviewView、命令、资源 URI 和 nonce CSP；Host 调用共享 ChatController；SecretStorage、用户级 profile/local JSON；网络和历史 IO 不堵住 UI。连接测试只在按钮触发时向该 profile 发极短请求，验证后提示可能计费。
- [ ] `pnpm --filter @assistant/vscode test && pnpm --filter @assistant/vscode package`（package 封装 vsce，产出 .vsix）；F5 在 Extension Development Host 验证 mock 流式、取消、模型切换、重开单独项目历史和选区确认；记录实际 IDE/平台版本并提交。

**验收：** 首个桌面版可安装 VSIX；无需 JetBrains 即可使用。

## P4 JetBrains 插件（PR 5，预计 3–5 个工作日）

**Files:** extensions/jetbrains/src/main/{resources/META-INF/plugin.xml,kotlin/.../ChatToolWindowFactory.kt,HostBridge.kt,CoreProcess.kt,ProfileStore.kt,HistoryStore.kt,SelectionSource.kt}；packages/core/src/ipc/server.ts；packages/core/test/ipc.test.ts；extensions/jetbrains/src/test/kotlin/...；docs/verification/04-jetbrains.md。
**Interfaces:** stdio 版本1 hello/ready、chat.start、chat.cancel、chat.event；Kotlin HostBridge 与 P3 共享公开消息契约，NativeStore 同等语义。无额外 HTTP 服务。

- [ ] Node IPC 测试：一行一 JSON、拆包/多行、握手版本冲突、2 MiB 上限、未知方法、同 requestId 重复、取消与迟到事件隔离；父进程 EOF 正常退出；stdout 只能协议事件（不存在业务日志）。
- [ ] Kotlin 测试：模拟 child handshake、delta、退出、超时、进程错误、平台 runtime 不匹配；销毁 ToolWindow/Project 后取消活跃请求，IDE 关闭后未遗留子进程；JCEF 不支持可见提示；密码只通过 PasswordSafe，桥接无任意命令/路径。
- [ ] 测试先失败；实现共享 Core stdio 入口；Kotlin ProcessBuilder 用固定可执行路径和固定参数、不通过 shell、不在命令行带 Key；秘密仅通过匿名管道临时传入。IO coroutine/background thread，UI 更新在 EDT；进程按需启动、生命周期绑定 project/插件；子进程异常生成 runtime error，下一次主动请求可以重启，自动不重复上一条。
- [ ] ToolWindow 使用 JCEF 提供本地 UI 资源、保护脚本桥接、不允许导航到外部页面或加载远程脚本；使用 PasswordSafe、项目级本地历史和选择 API，示例 Key 留在测试 fixture。
- [ ] `pnpm --filter @assistant/core test -- ipc` 与 `./gradlew test` 通过；`./gradlew runIde` 复用 P3 mock profile 完成多轮、取消、重启恢复、代码选区；执行 `./gradlew buildPlugin`，检查 .zip 中含 UI、Core 和开发/待分发 runtime 说明。记录 JCEF/SDK 实测。
- [ ] 提交 P4；没有经过实际运行的其他 JetBrains IDE 不写“已兼容”。

**验收：** VS Code 与 IDEA 共用 UI/Core，双端实际运行；不再编写第二套 Provider。

## P5 包装、网络、集成验收（PR 6，预计 2–4 个工作日）

**Files:** scripts/{package-vscode,package-jetbrains,verify-runtime}；extensions 两端配置；.github/workflows/ci.yml（仓库创建后）；docs/verification/05-release.md、README.md。
- [ ] 打包脚本使用明确 Node 版本与架构。JetBrains 分平台产物内置对应 Node runtime，来源官方发行包及 SHA256 校验、许可证随包；Windows/macOS/Linux 各有单独实际可测试目标。至少先完成 macOS arm64；其它目标未跑真机标注未验证，不在兼容宣称中混淆。
- [ ] 安装测试：干净 IDE 配置，从 VSIX/.zip 安装；IDE 图标可见，**不需要任何全局 Node**；模拟无 JCEF、无 provider、错误 Key、代理错误，信息清晰。macOS Dock/GUI 启动且无终端环境变量，显式代理仍可用；卸载/关闭进程退出。
- [ ] 用本地 mock 跑完整矩阵：OpenAI/Anthropic × VS Code/IDEA；中文流式、第二轮上下文、停止与迟到数据、手动重生成、模型切换、401/429/断流、历史删除、Key 和选区隐私。每格记录 pass/fail、IDE 与系统版本。
- [ ] 执行 `pnpm install --frozen-lockfile && pnpm -r typecheck && pnpm -r test && pnpm -r build`；JetBrains `./gradlew test buildPlugin verifyPlugin`，VS Code `pnpm --filter @assistant/vscode package`。CI 只用 mock，不索取真实 Key；校验产物无测试凭据、无私人文件、无隐式网络脚本。仅已测试平台记录兼容信息。
- [ ] 用户主动指定一个 OpenAI 和一个 Anthropic 自定义供应商后，在本机输入密钥做最小真实测试（仅测试短提示词，不使用公司代码）。记录结果、脱敏请求类别；不要求公开密钥；未提供时真实供应商项标记未验证，不阻止 mock 验收。
- [ ] 写安装、配置示例（占位值）、代理、错误诊断、数据及隐私说明，列出实际通过的兼容矩阵和已知限制；合并前保留手动审阅。提交 PR 6；不自动发布市场。

## 验收总表

| PR | 交付 | 进入下一阶段前必须证明 |
|---|---|---|
| 1 | 环境与架构验证 | JCEF / Node 私有管道真实运行 |
| 2 | 两协议 Chat Core | mock 两协议、取消、异常测试全绿 |
| 3 | 共享 Chat UI | mock host 流式、错误、配置与安全 |
| 4 | VS Code 插件 | VSIX 安装、真实 IDE 内端到端 |
| 5 | JetBrains 插件 | ZIP 构建与实际 IDEA 内端到端 |
| 6 | V0.1 release candidate | 兼容矩阵、runtime、代理与隐私测试 |

初步估算 13–21 个有效工作日（一个开发者顺序推进，实际取决于 SDK 下载、runtime 打包及真机测试；不作完成日期承诺）。优先完成 macOS 上的 VS Code 和 IDEA，后续再扩展平台和 JetBrains 产品。

## 执行与记录方式

推荐一阶段一分支一 PR，技术挑战先写失败测试、再实现、再跑验收命令，每次更新 docs/verification。在 DevFerry 仓库按上述 docs/superpowers 路径保留设计与计划。本计划没有执行任何代码、安装工具、创建远程仓库或真实 API 请求。
