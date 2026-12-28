# DevFerry P1 — 共享 Chat Core 验收记录

日期：2026-12-28。仅 P1：完成自定义供应商配置、HTTP/SSE 与双协议、会话生命周期。没有调用真实模型、引入 Agent、变更两个 IDE 的 UI 或发布市场。UI 和 IDE 适配层的 Chat 集成仍属于 P2–P4。

## 模块和职责

| 模块 | 职责 |
|---|---|
| packages/protocol/src/provider.ts | 无密钥的 ProviderProfile、协议与代理类型 |
| packages/protocol/src/chat.ts | ChatRequest、PrivateChatRequest、ChatMessage 与统一 ChatEvent |
| packages/protocol/src/bridge.ts | version=1 公开消息契约、允许的方法、2 MiB 检查 |
| packages/core/src/provider/endpoint.ts | 供应商校验、URL 拼接与配置默认值 |
| packages/core/src/network/transport.ts | HTTP/SSE 响应流；明确 direct 或显式 HTTP CONNECT 代理 |
| packages/core/src/network/sse.ts | 增量 UTF-8、CR/LF/CRLF、2 MiB 帧上限及不完整 EOF |
| packages/core/src/provider/openai.ts | OpenAI Chat Completions 请求和 SSE 解析 |
| packages/core/src/provider/anthropic.ts | Anthropic Messages 请求和 SSE 解析 |
| packages/core/src/session/chatController.ts | 同会话一个活跃请求、唯一终止事件、取消/迟到事件隔离 |
| packages/core/src/session/history.ts | 多轮已提交历史、用户明确选中代码、重生成、完成后追加助手回复 |

P0 原有 hello/ready 与 ping/pong 保持不变；P4 才开发完整私有 Chat IPC，与 P1 公共消息契约区分。

## 供应商配置与网络

公开 profile 只接受规定字段；API Key 单独由宿主传入 PrivateChatRequest，不通过公开 profile 或错误回调。请求 URL 示例：`https://example.test/v1` 或 `https://example.test/api/v1`，分别追加相应 endpoint，不重复 /v1；拒绝 query、fragment、内嵌凭据、完整终端路径。默认 HTTPS，开发 mock 只允许明确 loopback HTTP。模型 ID 手工配置；默认 maxOutputTokens=4096、timeoutMs=60000。

OpenAI 发送 Bearer、model/messages/stream/max_tokens；Anthropic 发送 x-api-key 与固定 anthropic-version 2023-06-01、独立 system、model/messages/stream/max_tokens。V0.1 的 OpenAI-compatible 采用常见 Chat Completions max_tokens 字段，不保证所有供应商或只支持 max_completion_tokens/Responses API 的模型兼容；不为参数不兼容自动重试以免重复付费。

网络包使用固定版本 Undici 7.30.5（官方 npm 注册表声明 Node >=20.18.1，实测 Node 22.23.1）。每个请求单独使用 Agent 或 ProxyAgent，不读取环境代理做隐式切换：显式 HTTP CONNECT 代理需由用户提供 credential-free proxy URL；切回 direct 时清空 proxyUrl。请求不得跟随重定向，不关闭 TLS 验证；超时是包含流式读取的整次绝对时间预算。

401/403 为 auth，429 为 rate_limit，HTTP 5xx 为 provider；SSE 内错误归类但不回显原始正文，网络异常、超时、截断等明确区分，不自动重试。OpenAI 需 finish_reason 和 [DONE]，Anthropic 需 stop_reason 与 message_stop；提前 EOF 不视作成功。等价停止原因归一为 stop，length/max_tokens 为 length（截断）。文本 delta 不包含 thinking、tool calls 或已结束 block 的迟到数据；usage 值可省略，不假造为零。

## 调用核心与历史

从 Core 的 index 导出 validateProfile、normalizeEndpoint、createProvider、ChatController、buildMessages、finalizeHistory 和 regenerateHistory。ChatController.start 接收完整请求和事件回调；cancel(requestId) 立即发一次 canceled 并中止网络，同 session 可以开始下一次请求，旧流的迟到事件不修改新回复。

P1 核心不保存持久化历史或长期密钥，由后续宿主提供实际已发送消息及完成的助手回复。finalizeHistory(messages, events) 只有收到 done 才追加有效助手文本；取消、错误和未收到完成标志不追加部分回答。regenerateHistory 移除末尾助手回答，保留原用户消息，调用方使用新 requestId 再发送，不能重复追加用户消息。已选代码以明确的用户消息上下文加入，不读取文件或整个项目。

## 可复现验证

在仓库根目录，用 Node 22 与 pnpm 9.3.0：

```bash
pnpm install --frozen-lockfile
pnpm -r build
pnpm -r typecheck
pnpm -r test
pnpm --filter @assistant/core test:stdio
pnpm --filter @assistant/core demo:mock
pnpm --filter devferry test:ide
```

demo:mock 只监听 127.0.0.1 临时端口，调用合成 fixture，不需要真实凭据；两种协议分别两轮，示例输出如下（时间随机器变化）：

```
[openai-chat] 你好 → 你好
[openai-chat] 继续 → 你好
[anthropic-messages] 你好 → 你好
[anthropic-messages] 继续 → 你好
```

第二句输出相同是固定 fixture 的结果，不是实际模型推理。实际断言同时检查两种协议第二轮收到 user/assistant/user 完整消息序列。

## 本次实测结果（macOS ARM64）

| 验证 | 结果 |
|---|---|
| lockfile / 四包 build / typecheck | 通过 |
| Protocol P0 | 3 项通过 |
| Core P0 smoke | 2 项通过 |
| P1 供应商配置 / 端点 / 公开桥接 | 17 项通过 |
| P1 SSE 增量解析 | 5 项通过 |
| P1 HTTP 传输、认证/限流、代理、停止 | 7 项通过 |
| P1 双模型适配器 | 16 项通过 |
| P1 会话状态机、历史与真实取消 | 7 项通过 |
| Vitest 合计 | 57/57，0 失败 |
| Node 真正 stdio / 两协议 mock CLI | 通过 |
| VS Code 1.100.3 P0 真机 Webview 回归 | 真实往返 PASS，退出 0 |
| JetBrains P0 Gradle/JUnit 强制重跑 | 2/2，0 skipped、0 failures；真实 Kotlin→新 Core stdio 握手通过 |

P1 按四小步先编写失败测试、实现、再跑测试。自审额外修复：Anthropic block 已停止时，删除 block 类型会让迟到 text_delta 被当成未识别 block；增加真实失败用例，保存 closed 标记后通过。另验证无效 Key 不发送网络与真实取消关闭响应连接。

真实供应商及计费未验证；无需提供 Key 就可复现本阶段。下一阶段 P2：基于公开 Envelope 和 ChatEvent 做共享 React UI（mock host），避免在 IDE 中复制协议解析逻辑。
