# IDEA multi-context chat verification
Base main: 2668bb7 (PR #14), macOS ARM64, IntelliJ IDEA 2025.2.5/JBR 21, Node 22.23.1, pnpm 9.3.0.
- Regression initially failed because IDEA had no current-file control; passed with explicit file/selection list, removal and send.
- Frozen offline install, pnpm typecheck, 114 Vitest (3 protocol, 60 core, 28 UI, 23 VS Code), 3 release tests, workspace build, stdio actual child handshake passed.
- IDEA 60 JUnit, zero failures, zero skipped, including host real loopback child sending two snapshots, refusing a tampered or stale preview, context count/UTF-8 limits, removal, and session scoping.
- Gradle test/buildPlugin/verifyPluginStructure passed. Both platform packages passed scripts/verify-packages.py darwin-arm64 (CRC, runtime digest, architecture, notices and credential fixture scans).
- No live supplier requests and no user configuration used. Interactive IDEA/JCEF clicking of the new current-file button has not been independently verified. Trial: open two disposable project text files, attach first full file, select code in the second, attach it, remove the first and send; inspect snapshot in history. Test a rejected request to confirm draft retention. Verify a subsequent new session has no unsent attachment.
