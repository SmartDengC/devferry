# DevFerry for JetBrains · P4 developer preview

Your IDE. Your models.

This ZIP contains the same shared React UI and bundled JavaScript Chat Core as the DevFerry VS Code extension. Install the ZIP through Settings → Plugins → gear → Install Plugin from Disk and restart. Open the **DevFerry** tool window on the right.

**Node runtime:** P4 requires an installed Node.js 22 executable (not a shell command). Choose it with the native **选择 Node 22** button. For example, after `nvm use 22`, run `command -v node` in your terminal to locate the executable. P5 will package and verify platform-specific Node runtimes; P4 does not download runtimes or launch a server.

In the Chat panel configure an OpenAI Chat Completions or Anthropic Messages compatible provider: Base URL (API root, not the full endpoint), Model ID and API Key. Save the profile, optionally run the short connection test, then chat. Real provider calls may cost money. API keys use the IDE PasswordSafe and chat history is local to the project. Only explicitly selected code is uploaded when attached to a sent question.

Verified on macOS ARM64 with IntelliJ IDEA 2025.2.5 (252.28238.7), JBR 21.0.9 and Node 22.23.1. Other JetBrains products/OS/runtime distribution remain unverified. No Agent mode, MCP, automatic code edits, telemetry or Marketplace release.

Source and detailed verification: https://github.com/SmartDengC/devferry
