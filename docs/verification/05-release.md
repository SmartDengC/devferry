# P5 · v0.1 release candidate verification

> Historical v0.1.0 evidence. For current builds and behavior, use [P6 / v0.1.1 verification](06-reliability.md). This was a locally verified release candidate, not a Marketplace publication. Live providers were deliberately not called. All model traffic below uses synthetic loopback SSE servers, synthetic editor code and synthetic API keys.

## 1. Installation and provider setup

### Desktop VS Code

Use **Extensions → ⋯ → Install from VSIX…**, choose `devferry-0.1.0.vsix`, then open the DevFerry Activity Bar icon or run **DevFerry: Open Chat**. VS Code uses its own desktop extension-host runtime; there is no separate Node installation.

### Desktop IntelliJ IDEA

Use **Settings → Plugins → gear → Install Plugin from Disk…**, select the correct platform ZIP, restart, open **DevFerry** on the right. There is no Node setup. The host lazily extracts the verified runtime and Core into a private temporary directory and launches an anonymous stdio process. Closing/disposal stops the child and removes the temporary files; after an abnormal OS shutdown residual temporary files may remain. P4's stored Node path is ignored on upgrade; provider and history data remain unchanged.

### Custom provider settings

| Field | OpenAI-compatible example | Anthropic-compatible example |
| --- | --- | --- |
| Protocol | OpenAI Chat Completions | Anthropic Messages |
| Base URL | `https://gateway.example/v1` | `https://gateway.example/v1` |
| Model ID | `your-openai-model` | `your-anthropic-model` |
| API Key | enter in IDE | enter in IDE |
| Proxy | direct or explicit HTTP proxy | direct or explicit HTTP proxy |

The example domain and IDs are placeholders, not working providers. Enter a trusted supplier's actual API root; the Core appends `/chat/completions` or `/messages` and normalizes one `/v1` suffix. HTTPS and HTTP API roots are supported. Do not enter a complete operation endpoint such as `…/v1/messages`. OpenAI Responses API is not supported in this version.

Choose **直连** or **显式 HTTP 代理**, with an address such as `http://127.0.0.1:7890` only if your own proxy is running there and supports HTTP CONNECT. The proxy URL cannot contain credentials, a path, or a query. The Core does not fall back to inherited shell proxy variables, does not auto-discover system proxies, does not follow redirects, and keeps TLS verification enabled. Re-enter the model Key when changing the endpoint, protocol, or proxy. Click 保存供应商 and optionally 测试连接 (one short request, capped at 8 output tokens and 15 seconds; a real service may bill for it).

## 2. Reproducible development and packaging

Build prerequisites: Node **22.23.1**, pnpm **9.3.0**, JDK **21**, Git, curl and tar (Windows built-in bsdtar), Python 3 for archive inspection. End users do not need these build tools. Build downloads are explicit; installation and plugin runtime do not download Node.

```bash
pnpm install --frozen-lockfile
pnpm -r typecheck
pnpm -r test
pnpm test:release
pnpm -r build
pnpm --filter @assistant/core bundle:stdio
pnpm --filter @assistant/core test:stdio
pnpm --filter devferry package
node scripts/package-jetbrains.mjs darwin-arm64 --verify
python3 scripts/verify-packages.py darwin-arm64
```

With an already installed IDEA rather than a downloaded SDK, set `DEVFERRY_LOCAL_IDE` to the application's absolute path before packaging. For example, on macOS: `export DEVFERRY_LOCAL_IDE="/Applications/IntelliJ IDEA.app"`. Gradle uses the pinned SDK 2025.2.5 otherwise. The root convenience scripts are `pnpm package:vscode` and `pnpm package:jetbrains -- darwin-arm64 --verify` (or run the explicit commands above). Omit target to select the current build machine's supported native platform. `--verify` additionally runs full IntelliJ Plugin Verifier **1.411**; structural verification always runs. Plugin Verifier or the SDK may need a network download. If the target differs from the build host, packaging is possible but native runtime tests are intentionally not claimed.

| Target | Upstream archive | Native build/GUI status |
| --- | --- | --- |
| darwin-arm64 | node-v22.23.1-darwin-arm64.tar.gz | Built, native tested |
| darwin-x64 | node-v22.23.1-darwin-x64.tar.gz | Supported packaging input, unverified native |
| linux-x64 | node-v22.23.1-linux-x64.tar.gz | Supported packaging input, unverified native |
| linux-arm64 | node-v22.23.1-linux-arm64.tar.gz | Supported packaging input, unverified native |
| win-x64 | node-v22.23.1-win-x64.zip | Supported packaging input, unverified native |

The five archive SHA-256 digests are pinned in `scripts/runtime.mjs` from the official [Node distribution SHASUMS256.txt](https://nodejs.org/dist/v22.23.1/SHASUMS256.txt). The script checks the whole archive before extracting only its exact executable and LICENSE. Gradle rechecks the staged binary digest and packages a target-specific manifest. Kotlin checks the manifest against the JVM OS/architecture before running and verifies the binary before making it executable. Runtime and worker files are private temporary files; no shell, PATH fallback, global runtime, or API Key in command arguments.

Artifacts:
- `extensions/vscode/devferry-0.1.0.vsix`
- `extensions/jetbrains/build/distributions/devferry-jetbrains-0.1.0-<target>.zip`

`scripts/verify-packages.py` checks ZIP integrity, allowed VSIX paths, JAR resource integrity, target and executable SHA-256, license text, and known synthetic credential/private-key markers. Dependency notices are generated from the locked installed production dependency closure (110 packages on the verified build) and included in both artifacts. Node's original bundled LICENSE is included in the JetBrains JAR. The repository owner has not yet selected a project license; VSCE warns about missing project LICENSE. This does not block local installation but should be settled before public release.

GitHub Actions builds shared packages, runs unit/mock tests and prepares native packages on macOS, Linux and Windows runners; there are no real provider credentials or publishing steps. CI definition is added here; a platform is not considered verified until the corresponding run/actual install succeeds.

## 3. Test evidence

Environment: macOS 27.3 (26C62), ARM64, Node v22.23.1, pnpm 9.3.0, desktop VS Code 1.100.3, IntelliJ IDEA 2025.2.5 IU-252.28238.7, JBR 21.0.9. Node distribution SHA-256 for darwin-arm64: `ef28d8fab2c0e4314522d4bb1b7173270aa3937e93b92cb7de79c112ac1fa953`.

- Frozen install, recursive typecheck/build, **78 Vitest tests**, **2 release-script tests**, actual stdio handshake and EOF passed.
- JetBrains **15 JUnit tests** (including the extracted bundled Node version and real hello/ready; wrong architecture and tampered executable rejected). `buildPlugin`, `verifyPluginStructure` and Plugin Verifier 1.411 against IU-252.28238.7: compatible.
- Installed actual VSIX into isolated VS Code configuration and actual ZIP (expanded into the isolated IDE plugins directory, not a source/dev JAR) in the native IDEA launcher. No Node in the isolated GUI launcher PATH. Two protocols and explicit HTTP CONNECT loopback proxy tested. IDEA sandbox enabled in native launcher. No provider keys or company code used.
- The final full IDEA acceptance matrix ran in default out-of-process JCEF (native CefServer confirmed); an earlier restart in the same default mode recovered the prior history and PasswordSafe key; actual connection test passed. VS Code persistence tests run in ordinary desktop instances, not extension-test mode. Closing the isolated IDEA stopped the extracted bundled Node worker.
- No output or API-key raw values are written by the acceptance script into release archives. Artifact scan checks known sentinel values; it is not a universal secret scanner.

| Case | VS Code OpenAI | VS Code Anthropic | IDEA OpenAI | IDEA Anthropic |
| --- | --- | --- | --- | --- |
| Actual streamed answer, Chinese, multi-turn | PASS | PASS | PASS | PASS |
| HTTP 401, 429, incomplete SSE | PASS | PASS | PASS | PASS |
| Model switching and explicitly attached selected code | PASS | PASS | PASS | PASS |
| Cancel, late event isolation, regenerate same user turn | PASS (OpenAI path) | Core test | PASS (OpenAI path) | Core test |
| Explicit HTTP CONNECT proxy + disconnected proxy error | PASS (OpenAI path) | Shared transport test | PASS (OpenAI path) | Shared transport test |
| Session delete/previous history behavior | PASS | Shared UI/host | PASS | Shared UI/host |
| Restart, workspace/project isolation and Key storage | PASS | Shared host | PASS | Shared host |

Tests: `pnpm --filter devferry test:chat:ide`, `pnpm --filter devferry test:persistence:ide`; JetBrains `extensions/jetbrains/scripts/test-ide.cjs` with synthetic CDP port/state and `DEVFERRY_RELEASE_MATRIX=1`. IDE debug/fixture flags apply only to the isolated tests, not normal installed usage. Full JCEF matrix and restart use a local-only debug endpoint; never enable the test port in a daily IDE. The release mock tests cover cancellation on OpenAI in both hosts, while shared Core tests cover cancellation and provider-independent stream errors. Native Windows/Linux/macOS Intel tests, an actual IDE without JCEF, remote IDEs, all other JetBrains products and live custom providers remain unverified.

## 4. Privacy and diagnosis

- Profile metadata is user-level, not workspace-level. Keys live in SecretStorage (VS Code) / PasswordSafe (JetBrains); a Key is never returned by provider-list UI messages, stored in chat history, or supplied in child argv/env. Key changes are intentional.
- Sent messages, explicitly included selections, and completed assistant replies are stored locally in per-workspace/project history. Canceled partial replies are not stored; the user question can remain. Delete a session in the UI to delete that stored conversation; uninstalling a plugin alone may not remove IDE-managed credentials or local history. Do not use shared untrusted IDE configuration directories.
- A model is contacted only when the user submits a message, regenerates, or clicks connection test; the selected supplier receives conversation content and the confirmed selection. It may retain data under its own policy. No automatic file scan, indexing, whole-project upload, tools, edits, telemetry, or DevFerry cloud service.
- 401: check model Key, gateway and protocol. 429: provider rate/quota limit; wait or check quota. Protocol response error: verify that the supplier implements the selected streaming endpoint and emits the required terminal markers. Network error: verify reachability and explicit proxy configuration. Timeout: adjust the profile timeout if appropriate. Error bodies are not rendered. Connection test may show a generic failure; Chat shows the sanitized error category.
- Missing/mismatched runtime: install the correct OS/JBR architecture ZIP; no shell Node workaround is needed. Missing JCEF: use a JetBrains Runtime that includes JCEF. If an executable is damaged or blocked, re-install a verified package or check OS policy. Do not disable TLS verification or install an untrusted binary.
- Multi-window simultaneous writes to the exact same project, remote development environments, authenticated proxies, custom CA installation UI, and other JetBrains products are not qualified in v0.1. Do not present this as production-grade enterprise distribution.

## 5. Live provider acceptance (owner action, optional)

After installing, enter one trusted OpenAI-compatible and one trusted Anthropic-compatible supplier's settings inside the IDE. Send only a short synthetic question (e.g. “Reply OK”), check streaming, cancel, and verify restart. This requires your own Key and may incur model charges. Never commit the Key or paste it into a PR/log; record only IDE, protocol, success/failure category, and non-sensitive gateway details. Neither live provider was supplied or called for P5.

Locally built release candidate archive SHA-256 values:
- VSIX: `46a5ac230b69ac2c8e25938fb2114c46bcd4c87c904f870a441162720e0c31e6`
- macOS ARM64 ZIP: `ed712516e1cfefe5e07a26a6a1ad0be0fb84af3bddde7cce47aece0de2f9b8f5`

No automatic publishing. The owner reviews and manually merges the P5 PR before any release decision.
