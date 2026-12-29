# DevFerry for JetBrains · v0.1.1 reliability release candidate

**Your IDE. Your models.**

Choose the ZIP matching your OS and the architecture of the IDE/JBR (not an emulated shell):

| Target | ZIP suffix |
| --- | --- |
| macOS Apple Silicon | darwin-arm64 |
| macOS Intel | darwin-x64 |
| Windows x64 | win-x64 |
| Linux x64 / ARM64 | linux-x64 / linux-arm64 |

Install from **Settings → Plugins → gear → Install Plugin from Disk**, select the ZIP without unpacking it, and restart the IDE. Open the **DevFerry** tool window on the right. The plugin includes official Node.js 22.23.1; **no global Node, terminal launch, or runtime download is required**. Upgrading from P4 preserves provider and history data; the obsolete local Node path is not used.

The actual verified desktop IDE is IntelliJ IDEA 2025.2.5 (252.28238.7), macOS ARM64, JBR 21.0.9. Other products, other OS targets and remote IDEs are not yet claimed compatible. A JCEF-enabled JetBrains Runtime is required.

In Chat, select **供应商设置**, choose an OpenAI Chat Completions or Anthropic Messages compatible provider, and enter its Base URL (API root), Model ID and API Key if required. Save the profile, optionally run the short connection test, then return to Chat. Choose **直连** or **显式 HTTP 代理** for an explicit CONNECT proxy. The connection test can incur a small model charge. API keys use PasswordSafe. Local conversation history is scoped to the project. Chat includes editor text when you attach it. Inline Edit includes the selection captured when you open its popup and sends it when you submit.

Providers can use HTTP or HTTPS with an optional API key. HTTPS verifies certificates, including through an HTTP CONNECT proxy. HTTP sends any API key, prompts, attached code and model replies in cleartext. DevFerry rejects redirects.

Node's complete distribution license is bundled in the plugin JAR under chat-runtime/LICENSE; dependency notices are under META-INF/ThirdPartyNotices.txt. Source, build instructions, privacy notes, troubleshooting and verified compatibility: https://github.com/SmartDengC/devferry

No Agent mode, MCP, automatic code editing, telemetry, hosted DevFerry service, or automatic marketplace publication.
