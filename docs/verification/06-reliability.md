# P6 · DevFerry v0.1.1 可靠性加固

本阶段基于 PR #8 已合并的 IDEA 界面、会话重命名、引用和 Inline Edit 能力，改进日常试用中可能破坏会话、误发消息或误改代码的路径。不引入 Agent、MCP、全项目扫描、自动修改或模型自动调用。

## 1. 这一阶段改变了什么

| 模块 | P6 行为 |
| --- | --- |
| 构建和打包 | 干净 checkout 先生成共享 protocol/core 声明，再 typecheck、test；统一版本号 0.1.1，校验两个安装包内部版本与文件名。 |
| 本地历史 | 相同 IDE 配置、相同项目的多个 Host 实例在锁内读取与修改同一个历史文件；会话创建、重命名、消息更新、删除不会互相覆盖。独立会话可同时生成，同一会话正在生成时其它窗口不能启动新一轮。 |
| 会话恢复 | 用户消息成功写入本地历史后才算接受；明确拒绝保留原草稿、选区和会话，未发送；传输结果未知时不自动重发，通过同 Host 的 requestId 查询状态。 |
| 重新生成 | UI 附带当前最后一条 user ID 与 assistant ID（或空），防止另一个窗口更改对话后重新生成错误的一轮。明确拒绝不会删掉原答案；明确接受后维持 v0.1.0 的语义：移除原答案，并重新请求同一条用户消息。若接受后取消或失败，保留用户消息而不持久化部分回答。 |
| IDEA Inline Edit | 默认 Ask 只读问答，无 Apply；显式选择 Edit 后要求正常结束的单个完整 fenced replacement，禁止围栏外说明、多段代码、截断、补丁格式和语言不匹配。点击“预览修改”查看原文/替换内容，再点击“确认替换/插入”；应用时检查原文、有效范围、文档状态，使用单独命名的 IDE 写操作，支持常规 Undo。 |
| 长上下文保护 | 保留既有本地单会话 768 KiB（序列化数据）上限；超限按拒绝/错误处理，已有历史不截断、不自动压缩。供应商实际模型上下文限制仍需其自身支持。 |

## 2. 升级与恢复注意事项

升级前先**完全退出所有使用相同历史目录的 v0.1.0 IDE 或扩展宿主进程**。旧版本不识别新锁协议，禁止让它与 v0.1.1 同时写入同一个项目的历史文件。不要把 VS Code 和 IDEA 的本地历史当作云端同步；两端保持原有各自的存储位置。

- 历史文件仍为原来的 `history-v1/<project-hash>.json` 格式，无迁移脚本、无清空操作。原版有效 Unicode、代码块、标题和消息 ID 保留；损坏/非法 UTF-8、超文件大小限制的数据拒绝覆盖。
- VS Code 使用原子创建的唯一所有者锁目录，只有 OS 明确确认 PID 已退出时才尝试回收；活跃或无法确认的所有者不自动接管。遇到“本地会话正被其他窗口使用”先等待生成结束，或关闭其它窗口后再重试。若所有扩展宿主已退出仍持续报锁冲突，先备份完整历史目录，检查对应 `.json.lock` 或 `.json.<sessionId>.generation.lock` 的所有者标识及 PID，确认没有进程使用后才可将锁目录移出；不要删除历史 JSON 文件、不要仅按时间判断锁失效。
- IDEA 保留稳定的锁文件，由操作系统文件锁协调进程，JVM 内还有同路径信号量；进程退出时系统释放锁，请不要以锁文件仍存在判断锁未释放。
- 两端历史读写针对普通本地文件系统；网络挂载、远程 IDE、不同版本混跑和跨 IDE 历史同步不在本次保证范围内。P6 也未改造供应商元数据的跨窗口编辑事务。
- 传输超时不是明确拒绝。界面提示“检查发送状态”；已进入本地历史的用户 ID 可用来核对，不代表模型一定已结束。若 Host 已重新创建且无从确认原请求，先复制草稿（及需要保留的选区文本），再使用 VS Code 的 Developer: Reload Window、IDEA 的重新打开项目或重启 IDE；核对本地历史，确认旧请求不在生成后再决定是否发送。仅隐藏工具窗口可能不会重建 Host；不自动重发。
- IDEA Edit 输出仍由模型生成，不代表代码正确或编译通过。仅接受确切可预览格式，使用者必须核对差异后自行确认；模型在代码块内的内容不做语义安全判断。

## 3. 构建、启动和验证方式

推荐 Node 22.23.1、pnpm 9.3.0、JDK 21。在独立的开发目录运行：

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm test:release
pnpm -r build
pnpm --filter @assistant/core bundle:stdio
pnpm --filter @assistant/core test:stdio
pnpm --filter devferry package
node scripts/package-jetbrains.mjs darwin-arm64 --verify
python3 scripts/verify-packages.py darwin-arm64
```

CI 的 shared job 先 `pnpm -r build` 再递归 typecheck/test；根命令 `pnpm typecheck` / `pnpm test` 会先构建 protocol/core。安装产物：

- `extensions/vscode/devferry-0.1.1.vsix`
- `extensions/jetbrains/build/distributions/devferry-jetbrains-0.1.1-<target>.zip`

实际 IDE 测试均使用独立临时测试配置、虚构文件和 loopback mock；不需要模型 Key，不调用真实模型。

```sh
# 桌面 VS Code 1.100.3；也可设置 DEVFERRY_VSCODE_EXECUTABLE 指向已有测试 IDE。
pnpm --filter devferry test:chat:ide
pnpm --filter devferry test:persistence:ide
# macOS 本机 IDEA 2025.2.5；在原生 Gradle test 和 buildPlugin 后执行。
DEVFERRY_LOCAL_IDE="/Applications/IntelliJ IDEA.app" node extensions/jetbrains/scripts/run-installed-ide.cjs
```

IDEA 启动脚本使用已安装的实际 ZIP，并从 test classes 单独制作仅存在于临时目录的测试启动辅助插件（选中虚构代码、打开 DevFerry）；辅助插件不会包含在发布包中。JCEF 临时调试端口只用于测试实例，正常使用不要开启。

## 4. 验收与发布记录

验证日期：2026-12-29；macOS ARM64，Node 22.23.1、pnpm 9.3.0、VS Code 1.100.3、IntelliJ IDEA 2025.2.5 (IU-252.28238.7)、JBR 21.0.9。真实模型调用为零。

| 验证项 | 实测结果 |
| --- | --- |
| 冷启动 CI 顺序 | 在原 main 的无 dist 冷安装后复现 TS2307；在另一个无 node_modules/dist 的完整 P6 源码快照重新冻结安装（574 个缓存包），按新 CI 顺序 build/typecheck/test/release/stdio/VSIX 全部通过。 |
| Vitest | **108/108**：protocol 3、Core 59、UI 26、VS Code host/storage 20；无失败。 |
| 发布脚本 | **3/3**（官方目标/哈希、拒绝错误归档、跨包版本一致）。 |
| IDEA JUnit | **34/34**，0 failure、0 error、0 skipped（含 9 InlineEdit、安全范围门控、跨 JVM 文件锁、两个真实 HostBridge 共享历史及流式 mock、Core 生命周期）。 |
| Node stdio | 实际启动，hello/ready、坏帧忽略、EOF 干净退出。 |
| 两个安装包 | VSIX 与 macOS ARM64 ZIP 均已构建；版本、白名单、ZIP/JAR CRC、内置 Node 22.23.1 架构/哈希、许可证和测试凭据标记扫描通过。 |
| Plugin Verifier | Gradle 在线 verifier 首次遭遇 Marketplace TLS 握手失败；使用同一官方 Verifier 1.411 的 `check-plugin -offline` 对实际 ZIP / 本机 SDK 完整执行（无下载），结果 **Compatible**（IU-252.28238.7），没有跳过问题或放宽 TLS。 |
| VS Code 安装实测 | 实际 v0.1.1 VSIX 装入独立桌面实例：两个协议、中文多轮、明确拒绝超长草稿后保留选区/草稿且不访问模型、取消/重生、401/429/断流、显式代理及失败、删除会话全过；普通桌面实例重启历史/密钥状态恢复、不同 workspace 隔离和禁止 workspace 覆盖设置通过。 |
| IDEA 安装实测 | 实际 v0.1.1 ZIP、自带 Node（不使用全局 Node）、默认独立 JCEF：同样的明确拒绝/草稿/选区保留、双协议、中文多轮、401/429/断流、显式代理及失败、取消/重生、删除会话全部通过；同一测试项目重启后历史和 PasswordSafe 状态恢复、keyless 连接测试通过。 |

实际 Native mock 脚本的前两次 IDEA 测试暴露了验收工具自身的限制：CDP 超长字符串传输和 PR8 的图标式删除按钮定位，已分别改为渲染器本地生成长草稿及 aria-label 选择；最终完整测试通过。正常用户 IDEA 配置未用于测试。

本地构建产物 SHA-256（不是远程 CI 附件哈希）：

- VSIX: `c7e3d0f0841ee96e7ed8dba7f64c09ec38eca557bf39c708abb8e49404827463`
- macOS ARM64 ZIP: `389975c0a7aaa375af08ec1c4f5c9313a4be7086aa1c699abb9cf983f8ad846e`

### 后续使用者试验

- IDEA 的实际 Swing Inline Edit 按钮点击、预览、应用和 IDE Undo 尚未做完整 GUI 自动化；安全解析、审批门控、原文/范围判断和编译已验证，建议用一个可丢弃文件手动走一遍 Ask → Edit → 预览 → 确认 → Undo（不要使用真实公司代码）。模型返回代码仍需自行检查。
- P6 未再次实测 IDEA 不同项目的桌面隔离（此前 P5 实测，P6 有原生存储隔离回归），也不声称 Windows/Linux/macOS Intel 的真实 IDE GUI、其他 JetBrains 产品、网络文件系统、实际自定义模型供应商已验收。
- 长对话的模型 token 预算/压缩策略留到后续；现阶段不截断历史。Vite 大 bundle 与 VSCE 缺少项目 LICENSE 为既有构建提示，不能据此声称可公开发布。
- CI 各平台由 PR checks 独立确认；本阶段不自动合并、公开发布或上传真实供应商凭据。
