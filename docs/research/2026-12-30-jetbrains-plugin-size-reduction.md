# Research: JetBrains 插件包大小压缩可行性评估

- **Date:** 2026-12-30
- **Verdict:** adapt
- **Ask from:** 用户提问（评估 JetBrains 插件包的大小是否可以压缩）

## Claim

在不违反 **P4**（保留自带、经校验的 Node 22 运行时）和 **P7**（保留官方签名与 SHA-256 校验）的前提下，可以显著压缩 `devferry-jetbrains-0.1.2-darwin-arm64.zip`（当前实测 `35.52 MB`，目标 `≤ 45 MB`），从而改善分发与下载体验。

## Principles check

- [ ] P1 — 显式凭据与传输安全
- [ ] P2 — 宁可拒绝，不静默破坏现场
- [ ] P3 — 显式触发、预览确认、不越界扫仓
- [x] P4 — 零隐式环境依赖：排除“移除内置 Node、改用用户全局 Node”的方案；任何压缩手段都必须保留自包含运行时。
- [ ] P5 — 核心共享、原生先行
- [ ] P6 — 遵循宿主 IDE 原生习惯
- [x] P7 — 只声明已实测的兼容与验证范围：排除破坏官方代码签名或跳过 SHA-256 校验的方案（如 `strip`/UPX）。

## Goals check

- [ ] G1 — 双端对话与本地历史可靠性
- [ ] G2 — 真实供应商双协议可用性
- [x] G3 — 可复现打包与跨平台构建校验
- [ ] G4 — 安全与传输边界零退化
- [ ] Chat Core 与共享协议 → serves G1
- [ ] 共享 React UI 与前端体积 → serves G3
- [ ] VS Code 扩展包与宿主 → serves G1
- [x] JetBrains 插件包与原生动作 → serves G3

- Target metric + baseline: JetBrains 发行 ZIP 体积（2026-12-30 实测 `35.52 MB`，当前已低于 `GOALS.md` 目标上限 `45 MB`）。
- Guardrails at risk: 内置 Node 运行时官方签名与 SHA-256 完整性、首次启动冷启动耗时、打包脚本可复现性、跨平台解压依赖体积。

## Cheapest falsifying check

采用 Level 1–2 只读检查（不修改任何构建产物或源码）：

1. 用 Python `zipfile` 拆解 `extensions/jetbrains/build/distributions/devferry-jetbrains-0.1.2-darwin-arm64.zip` 及内层 JAR 的字节构成，确认大头究竟在哪。
2. 对大头二进制执行只读压缩对比测试（JAR 当前 Deflate vs. Deflate Level 9 vs. XZ/LZMA2 preset 6），并检查 `file`、`lipo -archs`、`codesign -dv`。

预先设定的裁决阈值：
- **Adopt**：存在不破坏签名与校验、不引入显著复杂度且能减少 ≥ 5 MB 体积的方案，并立即值得实施。
- **Adapt**：常规瘦身（代码/JS/Deflate-9/去 fat binary）无效或违规，但存在一条无损方案（如内嵌 XZ）可大幅减重且需权衡冷启动与依赖成本。
- **Reject**：在不违反 P4/P7 的前提下几乎没有可压缩空间（总收益 < 2 MB）。

## Evidence

### 观察到的事实（2026-12-30，基于 `devferry-jetbrains-0.1.2-darwin-arm64.zip`）

1. **字节构成极度集中：**
   - 外层 ZIP：`35.52 MB`（内层 `devferry-jetbrains-0.1.2.jar` 未压缩 `35.96 MB`）。
   - `chat-runtime/node`：原始大小 `107.70 MB`，JAR 内 Deflate 压缩后 **`35.28 MB`**，占整个外层 ZIP 的 **99.3%**（其余全部内容：`stdio.cjs` `0.22 MB`、`chat-ui` `0.17 MB`、`LICENSE` `0.02 MB`、Kotlin class、`ThirdPartyNotices.txt` 等合计约 `0.68 MB`）。
   - 外层 ZIP 对已经 Deflate 过的 JAR 再次 Deflate 仅省下 `0.44 MB`（`35.96 → 35.52 MB`）。
2. **二进制属性：**
   - `file node`：`Mach-O 64-bit executable arm64`。
   - `lipo -archs node`：`arm64`（已经是单架构 thin 二进制，不存在多架构脂肪二进制可裁剪）。
   - `codesign -dv node`：`flags=0x10000(runtime)`、`TeamIdentifier=HX7739G8FX`、`Signature size=8986`（带官方 hardened-runtime 签名）。
3. **只读压缩对比（内存测试，未改动构建产物）：**
   - JAR 当前 Deflate：`35.28 MB`（基准）。
   - Raw Deflate Level 9：`35.15 MB`（**仅省 `0.13 MB`，`-0.4%`**）。
   - XZ / LZMA2 preset 6：`22.70 MB`（**立省 `12.58 MB`，`-35.7%`**；压缩耗时约 34s）。
4. **未测量项（如实记录）：**
   - 尚未实测 JVM 内使用 `org.tukaani:xz` 解压 `22.70 MB → 107.70 MB` 的冷启动耗时与内存峰值；若后续推进实施，须先做限时 spike。
   - 尚未检查其他 4 个平台（`darwin-x64`、`linux-x64`、`linux-arm64`、`win-x64`）的 Node 压缩率。

### 方案排查

| 方案 | 预估收益 | 是否合规（P4 / P7） | 结论 |
| --- | --- | --- | --- |
| 删减 UI/Core/Kotlin 或依赖 | < 0.3 MB | 合规 | 无效，占比不足 2% |
| Deflate 调至 Level 9 | -0.13 MB | 合规 | 基本无效 |
| `lipo` 裁剪架构 | 0 MB | 合规 | 已是单架构 `arm64` |
| `strip` / UPX 压缩二进制 | 未知 | **违规**（破坏官方签名与 SHA-256 溯源，Apple Silicon 上可能直接无法运行） | 排除 |
| 移除内置 Node（改用全局 Node） | ~ -35.3 MB | **违规**（违反 P4 与 G3 护栏） | 排除 |
| JAR 内改为 `node.xz` 无损压缩，运行时解压并校验原始 SHA-256 | **-12.58 MB（整包约 23 MB）** | 合规（解压后字节、签名、SHA-256 完全不变） | 唯一可行方案，但需新增 XZ 解压依赖并权衡冷启动耗时 |

## Verdict and next step

**Adapt.** 插件包大小**确实可以显著压缩**——但不是靠裁剪代码/UI 或提高 ZIP 压缩等级，而是**唯一一条合规且有效的路径**：在 JAR 内无损以 `node.xz`（LZMA2）替代 `node`（Deflate），可从 `35.52 MB` 降到约 **`23 MB`（-35.7%）**，解压后二进制、官方签名和 SHA-256 均保持原样。

建议下一步：
1. **现状已达标（`35.52 MB ≤ 45 MB`）：** 如果当前分发/上传带宽没有真实痛点，**暂不实施**，避免白加 XZ 解压依赖和冷启动开销。
2. **若需要更小分发包（目标 ~23 MB）：** 先做一次限时 spike 验证 JVM 端 `org.tukaani:xz`（~150 KB）解压耗时与内存开销；若首次启动增量可接受，再同步更新打包脚本、`BundledCore.kt`（解压后按原 `sha256` 校验）和 `scripts/verify-packages.py`（解压后做 SHA-256 校验，保持 **P7** 与 **G3** 护栏不变）。
3. **不做的事：** 不碰 UI/Kotlin 瘦身（收益 < 0.3 MB），不做 `strip`/UPX，不移除内置 Node（守住 **P4**）。
