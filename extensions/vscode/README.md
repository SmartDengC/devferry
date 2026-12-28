# DevFerry
Your IDE. Your models.

Local-first AI chat for desktop VS Code (v0.1 release candidate). No additional Node installation is required. Open **DevFerry** from the Activity Bar, select **供应商设置**, and enter your own provider's OpenAI Chat Completions or Anthropic Messages base URL, model ID, and API key. If you change a saved endpoint, protocol or proxy, enter its key again. Save the provider, optionally test the connection (may incur a small model charge), then return to Chat.

- Stream responses, stop generation, regenerate, switch providers, create and restore local conversations.
- Select text in the editor and explicitly attach it using **添加选中代码**; preview/remove it before sending.
- Keys use VS Code SecretStorage. Conversation history is local and scoped to the workspace.
- No agent mode, automatic code changes, indexing, telemetry, or hosted DevFerry service.

For explicit network routing, choose **显式 HTTP 代理** and enter your trusted HTTP CONNECT proxy URL; shell proxy variables are intentionally not used.

Verified on VS Code 1.100.3 desktop macOS ARM64 with local mock OpenAI/Anthropic protocols. Other platforms and live suppliers are not yet qualified.

Development: see the [project repository](https://github.com/SmartDengC/devferry).
