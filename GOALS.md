# 项目目标（Project Goals）

定义 DevFerry 整体与各子系统的可衡量成功标准。每条目标均包含指标、基线、目标值、护栏和测量方法。目标冲突时，按本文件排列顺序裁决。

## Project goals

### G1 — 双端对话与本地历史可靠性

- **Metric:** 自动化回归与跨窗口历史/恢复测试通过率（%）
- **Baseline:** 2026-12-30 共享与 VS Code Vitest 114/114 通过（100%），发布脚本 3/3 通过；JetBrains JUnit 34/34 通过（2026-12-29 记录，不含后续新增的 `AddCommentTest` / `InlinePresentationTest`）。
- **Target:** v0.2 发布前，Vitest、发布脚本及 JetBrains JUnit 全部 100% 通过，且在 macOS ARM64 实装包上完成双端 mock 验收（含历史锁、超限拒绝、取消/重生、未知确认不重发）。
- **Guardrail:** 零历史文件损坏覆盖、零静默截断、零未知状态自动重发；单会话 768 KiB 上限保护测试不可退化或删除。
- **Method:** `pnpm typecheck && pnpm test && pnpm test:release && pnpm --filter @assistant/core test:stdio` 及 `extensions/jetbrains` 下 `./gradlew test`、`pnpm --filter devferry test:chat:ide`、`pnpm --filter devferry test:persistence:ide`、`DEVFERRY_LOCAL_IDE="/Applications/IntelliJ IDEA.app" node extensions/jetbrains/scripts/run-installed-ide.cjs`。

### G2 — 真实供应商双协议可用性

- **Metric:** 经脱敏验收清单验证通过的真实模型供应商协议数量（个）
- **Baseline:** 0/2（2026-12-30；目前仅完成本地 loopback mock SSE 验收，未接入真实供应商）。
- **Target:** v0.2 发布前，至少完成 1 个 OpenAI 兼容和 1 个 Anthropic 兼容真实供应商的人工冒烟验收（流式回答、中文多轮、取消、重启恢复、连接测试）。
- **Guardrail:** 验收记录与仓库中零真实 API Key / 隐私代码泄露；不得为通过真实供应商验收而跳过 `verify-packages.py` 凭据扫描或禁用 TLS 校验。
- **Method:** 按 `docs/verification/05-release.md` 第 5 节执行人工脱敏冒烟验收并将结果（仅含 IDE、协议、成功/失败类别）记入版本验证文档，CI 与默认测试保持零真实模型调用。

### G3 — 可复现打包与跨平台构建校验

- **Metric:** 完成构建与结构校验的目标平台数（个），以及主平台实装校验通过率
- **Baseline:** 2026-12-30 本地 `darwin-arm64`（v0.1.2）`verify-packages.py` 全部 PASS（1/5 打包目标本地实测）；CI 工作流已配置 `macos-15`、`ubuntu-24.04`、`windows-2025` 三平台矩阵构建与校验。
- **Target:** v0.2 发布前，`darwin-arm64` 完成端到端实装与 Plugin Verifier 离线兼容性校验；CI 三个 OS runner 均完成构建、打包及 `verify-packages.py` 结构校验 100% 通过。
- **Guardrail:** 不得在 README 中把未实测 GUI 的 Windows/Linux/其他 JetBrains 产品标为“已全面支持”；Node 归档 SHA-256 校验、跨包版本一致性和凭据哨兵扫描必须全部保留。
- **Method:** `pnpm package:vscode && pnpm package:jetbrains darwin-arm64 --verify && python3 scripts/verify-packages.py darwin-arm64`，以及查看 `.github/workflows/ci.yml` 三平台 matrix 构建日志。

### G4 — 安全与传输边界零退化

- **Metric:** 传输安全、凭据隔离与人工确认门控回归测试通过率（%）
- **Baseline:** 2026-12-30 `packages/core/test/transport.test.ts`、`endpoint.test.ts`、`ipc.test.ts` 与 `packages/ui/test/security.test.tsx` 全部通过（注：工作区存在待提交的 `allowInsecureHttpKey` 显式开关改动）。
- **Target:** v0.2 发布前，默认 HTTPS-only、HTTP 带 Key 显式 per-provider 开关、显式代理不读环境变量、不跟随重定向、Markdown 禁 HTML/远程资源、编辑动作预览确认门控全部有对应回归测试并 100% 通过。
- **Guardrail:** 零默认允许明文发送 API Key 的路径；零向 argv、日志、历史 JSON 或 UI 回传明文密钥的路径；零无预览自动写回编辑器的行为。
- **Method:** `pnpm --filter @assistant/core test -- test/transport.test.ts test/endpoint.test.ts test/ipc.test.ts`、`pnpm --filter @assistant/ui test -- test/security.test.tsx test/settings.test.tsx` 及 `extensions/jetbrains` 下 `InlineEditTest`、`AddCommentTest`。

## Subsystem goals

### Chat Core 与共享协议 → serves G1

- **Metric:** Core 与 Protocol 单元测试通过数及 stdio 握手校验状态
- **Baseline:** 2026-12-30 Protocol 3/3、Core 61/61 通过（含 endpoint 18、providers 17、transport 10、chatController 7、sse 5、ipc 2、smoke 2）。
- **Target:** v0.2 发布前保持 100% 通过，且每次协议或传输规则变更均覆盖正常流、分片中文、取消、中断和异常分类。
- **Guardrail:** `packages/core` 不引入任何 IDE 或 DOM 依赖；`pnpm test` 总耗时维持在 30 秒以内（当前约 12 秒）。
- **Method:** `pnpm --filter @assistant/protocol test && pnpm --filter @assistant/core test && pnpm --filter @assistant/core bundle:stdio && pnpm --filter @assistant/core test:stdio`。

### 共享 React UI 与前端体积 → serves G3

- **Metric:** `packages/ui/dist/assets` JS 与 CSS 产物体积（KB）
- **Baseline:** 2026-12-30 实测 JS 564 KB、CSS 20 KB（UI Vitest 27/27 通过）。
- **Target:** v0.2 前保持 JS ≤ 650 KB、CSS ≤ 30 KB，防止依赖无节制膨胀（标准值，长期维持）。
- **Guardrail:** UI Vitest（含 `security.test.tsx`、`settings.test.tsx`、`chat.test.tsx`）保持 100% 通过；不得为压体积移除 Markdown 安全过滤或无障碍标签。
- **Method:** `pnpm --filter @assistant/ui build && ls -lh packages/ui/dist/assets/ && pnpm --filter @assistant/ui test`。

### VS Code 扩展包与宿主 → serves G1

- **Metric:** VSIX 安装包体积（KB）与宿主单测通过率
- **Baseline:** 2026-12-30 实测 `devferry-0.1.2.vsix` 422 KB，Vitest 23/23 通过，`verify-packages.py` PASS。
- **Target:** v0.2 前保持 VSIX ≤ 1 MB（1024 KB）且宿主 Vitest 与 `verify-packages.py` 100% 通过（标准值，长期维持）。
- **Guardrail:** 跨进程锁、工作区隔离与密钥存储隔离测试不可回退；不得把测试夹具或多余源码打入 VSIX 白名单之外。
- **Method:** `pnpm --filter devferry test && ls -lh extensions/vscode/devferry-*.vsix && python3 scripts/verify-packages.py darwin-arm64`。

### JetBrains 插件包与原生动作 → serves G3

- **Metric:** JetBrains 发行 ZIP 体积（MB）与插件校验状态
- **Baseline:** 2026-12-30 实测 `devferry-jetbrains-0.1.2-darwin-arm64.zip` 36 MB，`verify-packages.py` PASS；JUnit 34/34 通过（2026-12-29 记录）。
- **Target:** v0.2 前保持单平台 ZIP ≤ 45 MB（含内置 Node 22 运行时），`verify-packages.py` PASS，且 Plugin Verifier 对已声明目标 IDE 返回 Compatible。
- **Guardrail:** 不得为减小体积移除内置 Node 运行时或跳过 SHA-256 校验；`InlineEditAction` 与 `AddCommentAction` 必须维持预览确认与可 Undo 写操作。
- **Method:** `ls -lh extensions/jetbrains/build/distributions/devferry-jetbrains-*-darwin-arm64.zip && python3 scripts/verify-packages.py darwin-arm64` 及 JetBrains `test` / `verifyPlugin`。

## Met goals

- 2026-12-29 — v0.1.1（P6）可靠性加固验收完成：冷启动 CI 构建/测试顺序修复、Vitest 108/108、发布脚本 3/3、IDEA JUnit 34/34、VS Code 1.100.3 与 IDEA 2025.2.5（darwin-arm64）mock 实装及 Plugin Verifier 1.411 Compatible（目标为消除跨窗口历史覆盖与不确定重发）。
- 2026-12-30 — v0.1.2 打包与结构校验通过：`devferry-0.1.2.vsix`（422 KB）与 `devferry-jetbrains-0.1.2-darwin-arm64.zip`（36 MB）均通过 `scripts/verify-packages.py darwin-arm64`（目标为双端版本同步与发行包完整性验证）。
