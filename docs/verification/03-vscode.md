# P3 · VS Code Chat 插件验收

## 本阶段交付

- DevFerry Activity Bar / Chat Webview 与统一 React UI；`DevFerry: Open Chat` 命令。P0 smoke 保留用于回归。
- Webview 只使用版本化 postMessage，宿主按白名单校验 envelope、payload、ID、大小及项目边界；Webview 本地资源 URI 和 nonce CSP，不允许网络请求。
- VS Code Extension Host 直接调用原 P1 ChatController。OpenAI Chat Completions 和 Anthropic Messages 不重复实现，仍由共享 Core 处理 HTTP/SSE、代理和取消。
- Provider metadata 保存在用户级 globalState；API Key 仅在 VS Code SecretStorage，以 provider ID 查找。返回 hasKey 而不是 Key；更改已有配置的 API root/protocol/proxy 时须重新输入 Key，避免旧凭据被发往不同端点。没有读取 workspace settings 的路径。
- 历史 JSON 位于扩展的 globalStorageUri/history-v1，按 workspace 文件/目录 URI 集合的 SHA-256 隔离。未打开 workspace 时使用独立空工作区桶。以临时文件 + rename 原子替换，损坏文件保留并提示；存储上限为单会话 768 KiB、单项目 32 MiB。发送的用户消息先落盘，只有完成的助手回答落盘；取消/错误保留用户消息而不保存部分助手回答。重生成不重复用户消息。
- 只在主动点击添加选区后通过 activeTextEditor 读取选中的文本；不扫描文件，无选区返回 null；发送时验证是该 Webview 已预览的片段，移除后不上传。剪贴板仅响应明确的复制操作。
- 连接测试显式触发，最多 8 个输出 token、15 秒，不写聊天历史；可能计费。本次仅使用合成 Key 和 loopback HTTP fixture，无真实模型消费。
- esbuild 打包 Node Extension Host，Vite 静态产物复制到 dist/ui，vsce --no-dependencies 生成单独可安装 VSIX；无需仓库 node_modules 运行。

## 构建和安装

使用 Node 22.x / pnpm 9.3.0。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm -r build
pnpm -r typecheck
pnpm -r test
pnpm --filter devferry package
```

产物：`extensions/vscode/devferry-0.1.0.vsix`。在桌面 VS Code 1.100+ 的 Extensions 面板点击 ⋯ → Install from VSIX…，或有 code CLI 时执行：

```sh
code --install-extension extensions/vscode/devferry-0.1.0.vsix
```

点击左侧 DevFerry 图标 → 供应商设置，填写协议、Base URL、Model ID 和 API Key。Base URL 是 API 根地址（可以带 /v1），不是完整 chat/completions 或 messages 路径；生产网络使用 HTTPS，需要代理时选显式 HTTP 代理。保存后返回 Chat。手动测试连接会调用配置的模型，可能产生费用。

## 可复现验证

```sh
pnpm --filter devferry test
pnpm --filter devferry test:ide
pnpm --filter devferry test:chat:ide
pnpm --filter devferry test:persistence:ide
pnpm --filter @assistant/core test:stdio
pnpm --filter @assistant/core demo:mock
```

后两个 VS Code IDE 用例首先在隔离用户数据与扩展目录中安装生成的 VSIX，再用 VS Code 1.100.3 实际桌面窗口 + Playwright CDP 操作 Chat UI。不会在用户日常环境安装扩展。测试服务器只监听 127.0.0.1，使用合成数据。已有 VS Code 测试安装可通过 DEVFERRY_VSCODE_EXECUTABLE 指定。真正跨重启的持久化须用普通 VS Code 模式；Extension Development/Test Host 使用内存全局/密钥存储，不能拿其重启结果证明持久化。

## 测试矩阵（macOS ARM64；Node 22.23.1 / pnpm 9.3.0 / VS Code 1.100.3）

| 测试或验收 | 结果 |
|---|---|
| 冻结 lockfile / 4 个包 build/typecheck | PASS |
| Vitest：P0/P1/P2 70，P3 6 | 76/76 |
| Host 安全测试 | 非法/重复/超限消息、未知 profile、未预览选区、密钥隔离、损坏历史保留 |
| Host + 真实 Core 双协议 loopback | PASS：鉴权 header、流式、停止、重生成、测试连接和历史 |
| P0 VS Code Webview/Core ping-pong | PASS |
| 已安装 VSIX 的真实 IDE UI | PASS：OpenAI/Anthropic、短连接测试、选区移除与添加、取消、重生成 |
| 普通 VS Code 三次启动 | PASS：项目 A 创建并生成回答；重启 A 后恢复历史、密钥状态且连接测试成功；切换 B 后历史独立，恶意 workspace settings 不影响 provider/Key |
| VSIX | 9 个文件，约 407 KiB，确认为独立安装包 |
| P1 Node stdio / 两协议多轮 mock CLI | PASS |
| JetBrains P0 Gradle JUnit 强制重跑 | 2/2，BUILD SUCCESSFUL |

### 已知边界

- 未使用用户真实 API Key、真实收费供应商；未发布 Marketplace。JetBrains Chat 仍为 P4；其他 OS、远程 IDE、同一项目并发多窗口写入、主题适配及完整发布许可/依赖审计留待后续。没有设置同步、Agent、MCP、代码写入或命令执行。
- Vite 单 chunk 约 562 kB 的非失败提示仍存在；vsce 提示仓库尚无 LICENSE，需由仓库所有者在正式发布前确定授权许可。实测 Electron 调试端口提示与退出时 GPU mailbox 日志未造成测试失败。
