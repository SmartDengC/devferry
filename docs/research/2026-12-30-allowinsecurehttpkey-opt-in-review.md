# Research: allowInsecureHttpKey opt-in review

- **Date:** 2026-12-30
- **Verdict:** adapt
- **Ask from:** 工作区未提交改动（`git diff` 覆盖 16 个文件，基于 `fff06db`）

## Claim

引入按供应商隔离的显式布尔开关 `allowInsecureHttpKey`，可以在满足 **P1**（默认 HTTPS-only、HTTP 带 Key 需用户显式勾选并提示明文风险）的前提下支持受信任内网 HTTP 模型网关，保持 **G4**（安全与传输边界零退化，无默认明文发 Key、无 `proxy-authorization`、无跟随重定向）和 **G1**（Vitest 100% 通过）。

## Principles check

- [x] P1 — 显式凭据与传输安全：方向一致，将此前在 `37b5c2e` → `bed6e40` → `036f2de` → `76347e6` 间反复反转的全局开关改为按供应商显式 opt-in。
- [x] P2 — 宁可拒绝，不静默破坏现场：暴露两处边界细节——切换到 `https://` 后旧的 `allowInsecureHttpKey: true` 未自动清除；旧版 HTTP 供应商已有 Key 时允许在不重输 Key 的情况下开启开关。
- [ ] P3 — 显式触发、预览确认、不越界扫仓
- [x] P4 — 零隐式环境依赖：无新增隐式回退，仍保持 `direct` / 显式代理、`rejectUnauthorized: true` 和 `redirect: "manual"`。
- [ ] P5 — 核心共享、原生先行
- [ ] P6 — 遵循宿主 IDE 原生习惯
- [x] P7 — 只声明已实测的兼容与验证范围：本次未执行 JetBrains Gradle JUnit 测试，必须如实标出。

## Goals check

- [x] G1 — 双端对话与本地历史可靠性
- [ ] G2 — 真实供应商双协议可用性
- [ ] G3 — 可复现打包与跨平台构建校验
- [x] G4 — 安全与传输边界零退化
- [x] Chat Core 与共享协议 → serves G1
- [ ] 共享 React UI 与前端体积 → serves G3
- [x] VS Code 扩展包与宿主 → serves G1
- [x] JetBrains 插件包与原生动作 → serves G3

- Target metric + baseline: `G4` 安全与传输边界回归测试通过率（2026-12-30 基线：`pnpm test` 114/114、`pnpm typecheck` 通过、`pnpm test:release` 3/3）。
- Guardrails at risk: 零默认明文发 Key、零 `proxy-authorization` 放行、零跟随重定向放行、零旧开关残留在 HTTPS 配置上、零未覆盖的端到端 stdio 正向路径。

## Cheapest falsifying check

采用最低成本的 Level 1–2 检查（代码走查 + 现有类型检查与单元测试）：

1. 核对 `git diff` 涉及的全部 16 个文件，以及 `grep` 检查仓库所有 `streamHttp`、`NetworkOptions`、`KEY_REQUIRES_HTTPS`、`InsecureProvider`、`allowInsecureHttpKey` 引用点，确认开关是否完整透传且未削弱其他护栏。
2. 在当前工作区运行 `pnpm typecheck`、`pnpm test`、`pnpm test:release`。

预先设定的裁决阈值：
- **Adopt**：所有链路均默认拒绝未勾选的 HTTP Key、无残留/泄露/旁路路径，且所有新增与既有测试（含 stdio 正向路径与 JetBrains JUnit）通过。
- **Adapt**：核心设计符合 P1 且测试通过，但发现可修补的边界残留、缺少关键回归测试或需明确声明的策略细节。
- **Reject**：发现默认放行明文 HTTP Key、破坏 `proxy-authorization` / `redirect: "manual"` / `rejectUnauthorized: true`，或存在绕过凭据库的路径。

## Evidence

### 观察到的事实（2026-12-30，基于 `fff06db` + 未提交工作区改动，本机 Node `v24.24.0`）

1. **核心护栏保留完整（未触发 Reject）：**
   - `packages/core/src/network/transport.ts:35` 仅在 `!network.allowInsecureHttpKey` 时阻止 HTTP 上的 `authorization`/`x-api-key`；第 38 行仍无条件拒绝 `proxy-authorization`；第 63、65 行仍强制 `rejectUnauthorized: true`；第 68 行仍强制 `redirect: "manual"`。
   - `packages/core/src/provider/adapter.ts:77` 直接将 `request.profile` 传入 `streamHttp`；`packages/core/src/ipc/server.ts:23` 经 `validateProfile` 透传 `allowInsecureHttpKey: true`。
   - `extensions/vscode/src/storage.ts:15` 与 `extensions/jetbrains/src/main/kotlin/io/github/smartdengc/devferry/ProfileStore.kt:9-12` 均在未开启开关时抛出 `InsecureProviderError` / `InsecureProviderException`；`ProfileStore.kt:70-75` 的 `availableProfiles()` 同步过滤未授权的旧 HTTP 带 Key 供应商。
2. **工作区检查结果：**
   - `pnpm typecheck`：退出码 0（`protocol`、`core`、`ui`、`vscode` 全部通过）。
   - `pnpm test`：退出码 0，**114/114** 通过（`protocol` 3、`core` 61、`ui` 27、`vscode` 23；含新增的 `transport.test.ts` 与 `hostBridge.test.ts`、`settings.test.tsx` 用例）。
   - `pnpm test:release`：退出码 0，**3/3** 通过。
   - **未执行**：JetBrains `./gradlew test`（本次未运行更新后的 `ChatHostTest.kt`）。
3. **发现的三处待收敛细节（触发 Adapt）：**
   - **HTTPS 残留旧开关：** `packages/core/src/provider/endpoint.ts`、`extensions/jetbrains/.../ProfileStore.kt` 及 `packages/ui/src/settings/ProviderForm.tsx` 在用户将 `baseUrl` 从 `http://` 改为 `https://` 时不会自动清除已有的 `allowInsecureHttpKey: true`（虽然 UI 仍会保留复选框可见，但会在 HTTPS 配置里静默持久化一个无意义的危险开关）。
   - **旧 HTTP Key 开关策略未显式测试/决策：** `extensions/vscode/src/storage.ts:45` 与 `ProfileStore.kt:59` 只在 `baseUrl`/`protocol`/`proxyMode`/`proxyUrl` 变更时要求重输 Key；若用户把旧版被拦的 HTTP 配置直接勾选 `allowInsecureHttpKey: true` 并保存，可在不重输 Key 的情况下启用明文发送。这可能是有意的迁移便利，但应在文档/测试中明确决策（`storage.ts` / `hostBridge.test.ts` 当前用例传入了新 `apiKey`）。
   - **缺少两项关键回归测试：** `packages/core/test/ipc.test.ts` 仅验证了未勾选时拒发 HTTP Key，未验证 `allowInsecureHttpKey: true` 经 stdio IPC → `validateProfile` → `adapter` → `streamHttp` 的正向路径；`packages/core/test/transport.test.ts` 未验证开启 `allowInsecureHttpKey: true` 时 **HTTPS → HTTP 重定向** 仍被拒绝。

## Verdict and next step

**Adapt.** 核心设计完全符合 **P1**，未削弱 **P4** 与 **G4** 的既有网络护栏；建议在提交本次改动前完成以下最小收口：

1. 在 `endpoint.ts` 与 `ProfileStore.kt` 中规定：当 `baseUrl` 为 `https:` 时自动丢弃（或拒绝）`allowInsecureHttpKey: true`；并在 `ProviderForm.tsx` 切换为 `https:` 时同步清除该状态，避免残留危险开关（回应 **P1**、**P2**）。
2. 在 `packages/core/test/ipc.test.ts` 补充 `allowInsecureHttpKey: true` 的 stdio 正向回归测试，并在 `packages/core/test/transport.test.ts` 补充 `allowInsecureHttpKey: true` 下 HTTPS → HTTP 重定向仍被拦截的测试（回应 **G4**）。
3. 明确并固化一条规则：把旧版被拦的 HTTP 配置改为 `allowInsecureHttpKey: true` 时，是否允许保留已有 Key 或要求重输 Key，并补齐对应单测（回应 **P2**）。
4. 在提交或合入前补跑 JetBrains `./gradlew test`（包含更新后的 `ChatHostTest.kt`），并按 **P7** 在 PR/验证文档中如实记录实测结果。
