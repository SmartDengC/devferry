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

**Status:** P0 toolchain and bridge smoke tests are implemented; model chat is not implemented yet. The initial validation targets desktop VS Code and IntelliJ IDEA on macOS ARM64. Agent mode, MCP, automatic editing, and code completion are outside the first release.

## Development (P0)

See [P0 toolchain and smoke-test verification](docs/verification/00-toolchain.md) for setup, commands and observed results.
