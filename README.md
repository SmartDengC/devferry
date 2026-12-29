# DevFerry
A cross-IDE AI assistant for VS Code and JetBrains IDEs, with custom OpenAI and Anthropic-compatible providers.

**Your IDE. Your models.**

DevFerry is a local-first AI chat assistant for developers. The first release focuses on desktop IDE chat with user-configured model providers, streaming responses, conversation history, and explicitly selected code context.

## Architecture

- Shared TypeScript Chat Core and React UI.
- VS Code adapter (TypeScript / Webview).
- JetBrains adapter (Kotlin / JCEF) using the same Core via a local stdio process.
- OpenAI Chat Completions and Anthropic Messages protocol adapters.
- Local secret storage; no additional backend service required.

## V0.1 roadmap

| Stage | Deliverable |
| --- | --- |
| 1 | Toolchain, JCEF, and local Node communication validation |
| 2 | Shared Chat Core and two provider adapters |
| 3 | Shared Chat UI |
| 4 | VS Code extension |
| 5 | JetBrains plugin |
| 6 | Integration validation, proxy, security, and packaging |

## Documentation

- [V0.1 技术设计 / Design](docs/superpowers/specs/2026-12-28-ai-ide-assistant-design.md)
- [V0.1 实施计划 / Implementation plan](docs/superpowers/plans/2026-12-28-ai-ide-assistant-v0.1-plan.md)

**Status:** v0.1.1 (P6) hardens the P0–P5 release candidate and PR8’s IDEA inline-edit workflow. The same Chat Core and UI run in both desktop IDEs. JetBrains packages an official, verified, platform-specific Node 22 runtime; neither installed IDE needs a global Node installation. Native mock acceptance targets macOS ARM64 with VS Code 1.100.3 and IntelliJ IDEA 2025.2.5. Other platforms/products and live providers are not yet qualified. Agent mode, MCP, automatic editing and completion are outside v0.1.

## Install and configure

Before upgrading from v0.1.0, fully exit the older IDE windows/extension hosts sharing a history directory. They do not implement the v0.1.1 locks; simultaneous old/new writers are not supported. Existing local history and provider configuration remain in their original locations.

- VS Code: install `devferry-0.1.1.vsix` with **Extensions → Install from VSIX…**, then open DevFerry.
- JetBrains: choose the ZIP matching your OS/JBR architecture, install via **Settings → Plugins → Install Plugin from Disk**, restart and open DevFerry. macOS Apple Silicon uses `devferry-jetbrains-0.1.1-darwin-arm64.zip`.
- Open **供应商设置**, choose OpenAI Chat Completions or Anthropic Messages, fill a trusted Base URL (API root), Model ID and your API Key. Choose direct or explicit HTTP proxy. The Key is stored in the IDE's secure credential service; the connection test may make a small billable request.
- See [P6 reliability verification](docs/verification/06-reliability.md) and [historical P5 release verification, builds, privacy and troubleshooting](docs/verification/05-release.md) for precise support and local-only mock evidence.

## IDEA 聊天上下文

- 打开项目文本文件，点击聊天输入区的 **添加当前文件**；切换到其他文件可以继续添加。选中代码（或整个方法、类），点击 **添加选中代码** 或编辑器右键 **Add Selection to DevFerry Chat**。
- 预览每一段快照，可单独移除或全部清空。相同快照自动去重；每次最多 8 项、总计 128 KiB（序列化后），超限拒绝，不截断。文件内容以添加时的编辑器文本为准（包括未保存修改），不自动重新读取。
- 只有点击发送后才传给当前选定的供应商。成功发送的快照与问题一起保存在本地会话历史，后续轮次会随历史发送；不需旧上下文时请开启新会话。明确拒绝发送时保留草稿和已附加内容。
- 当前仅 IDEA 支持多上下文；VS Code 保留原有单选区交互。不自动扫描或索引整个项目，未引入 Agent 模式。

## Development (P0)

See [P0 toolchain and smoke-test verification](docs/verification/00-toolchain.md) for setup, commands and observed results.

## Development (P1)

See [P1 Chat Core verification](docs/verification/01-core.md) for configuration, API contracts, tests and a no-cost local mock demo.

## Development (P2)

Run `pnpm -r build` then `pnpm --filter @assistant/ui dev` and open the localhost URL to preview the shared Mock Chat UI. See [P2 UI verification and host contracts](docs/verification/02-ui.md).

## Development (P3)

Run `pnpm -r build` and `pnpm --filter devferry package` to produce `extensions/vscode/devferry-0.1.1.vsix`; install via **Extensions → Install from VSIX…** in desktop VS Code. See [P3 VS Code verification](docs/verification/03-vscode.md) for the install, configuration and repeatable IDE acceptance tests.

## Development (P4)

See [P4 historical JetBrains verification](docs/verification/04-jetbrains.md) for the original integration, private stdio contract and developer-runtime tests; P5 replaces P4's local Node setup.

## Development (P5)

Use Node 22.23.1, pnpm 9.3.0 and JDK 21:

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm test:release
pnpm package:vscode
pnpm package:jetbrains darwin-arm64 --verify
python3 scripts/verify-packages.py darwin-arm64
```

The native target is selected automatically when omitted. For an existing local SDK, set `DEVFERRY_LOCAL_IDE` to its path. Do not install global Node to use the built JetBrains ZIP. See the detailed P5 document for exact targets, build commands, compatibility and unresolved publication items.

## Development (P6)

See [P6 implementation plan](docs/superpowers/plans/2026-12-29-devferry-p6-reliability.md) and [v0.1.1 reliability / verification](docs/verification/06-reliability.md).
