# DevFerry
A cross-IDE AI assistant for VS Code and JetBrains IDEs, with custom OpenAI and Anthropic-compatible providers.

**Your IDE. Your models.**

DevFerry is a planned local-first AI chat assistant for developers. The first release focuses on desktop IDE chat with user-configured model providers, streaming responses, conversation history, and explicitly selected code context.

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

**Status:** P0 toolchain/bridge validation, P1 standalone Chat Core, P2 shared React Chat UI, P3 VS Code Chat integration and P4 JetBrains Chat integration are implemented. Both providers are verified using local mocks; the UI can be previewed with a non-networked Mock Host. Desktop VS Code VSIX and JetBrains plugin ZIP can be built and installed; the P4 JetBrains package uses an explicitly selected local Node 22 executable until P5 bundles the runtime. The initial validation targets desktop VS Code and IntelliJ IDEA on macOS ARM64. Agent mode, MCP, automatic editing, and code completion are outside the first release.

## Development (P0)

See [P0 toolchain and smoke-test verification](docs/verification/00-toolchain.md) for setup, commands and observed results.

## Development (P1)

See [P1 Chat Core verification](docs/verification/01-core.md) for configuration, API contracts, tests and a no-cost local mock demo.

## Development (P2)

Run `pnpm -r build` then `pnpm --filter @assistant/ui dev` and open the localhost URL to preview the shared Mock Chat UI. See [P2 UI verification and host contracts](docs/verification/02-ui.md).

## Development (P3)

Run `pnpm -r build` and `pnpm --filter devferry package` to produce `extensions/vscode/devferry-0.1.0.vsix`; install via **Extensions → Install from VSIX…** in desktop VS Code. See [P3 VS Code verification](docs/verification/03-vscode.md) for the install, configuration and repeatable IDE acceptance tests.

## Development (P4)

Run `pnpm -r build`, `pnpm --filter @assistant/core bundle:stdio`, then run `./gradlew buildPlugin` in `extensions/jetbrains` with JDK 21. See [P4 JetBrains verification](docs/verification/04-jetbrains.md) for the installation, Node 22 setup, private stdio contract and real IDE tests.
