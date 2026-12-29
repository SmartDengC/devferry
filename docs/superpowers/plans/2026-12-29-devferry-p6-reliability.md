# DevFerry P6 / v0.1.1 Reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Make the already usable cross-IDE chat safer for daily usage without adding new product modes.

**Architecture:** Keep the existing shared Core / React UI and native IDE hosts. Serialize history mutations across instances, use durable turn identity for acknowledgment recovery, and restrict IDEA inline edits to explicitly reviewed replacements.

**Tech Stack:** TypeScript, React, Vitest, Kotlin/JCEF, JUnit, Node 22.23.1, pnpm 9.3.0, JDK 21.

**Spec:** [V0.1 design and boundaries](../specs/2026-12-28-ai-ide-assistant-design.md); P6 approved scope below supersedes conflicting v0.1 non-goals only for the PR8 explicit inline-edit action.

## Global constraints

- Preserve PR8 features, v1 UI and anonymous local Core communication. No real provider calls, automatic file scanning, Agent/MCP, autonomous edits or cloud service.
- Existing history and provider settings must remain readable in place. Never overwrite damaged storage, silently truncate context, or resurrect deleted sessions.
- User must preview selected code and review/apply an explicit inline edit; IDE undo must remain available.
- Work from latest main on an independent branch; submit PR, no merge/publish.
- Build and verify macOS ARM64 locally; report unrun platform and live-provider checks honestly.

## Review focus

1. A second IDE window creates/renames/deletes while the first saves an assistant turn; no lost updates or resurrection.
2. Unknown bridge acknowledgment after durable user commit; no automatic duplicate request or regenerate of a prior turn.
3. Terminal events before acknowledgment, send failure, cancel and provider error; correct draft, selected code and persisted turn.
4. Ask response or incomplete/multi-block Edit response must not be applicable; changed source or read-only file must not be overwritten.
5. Oversized session or lock contention must visibly reject without silently dropping stored messages.

## Tasks

### 1. Reproducible clean build and version

**Files:** root and workspace package.json, .github/workflows/ci.yml, JetBrains build.gradle.kts, release verification and IDE invocation scripts.

- [x] RED: fresh frozen install and recursive typecheck fails before protocol/core emit declarations.
- [x] Build prerequisites before typecheck/test in CI and root development commands; sync v0.1.1 and package paths; verify package metadata.
- [x] GREEN: frozen install, typecheck, test, release tests, build and stdio pass.

### 2. History safety across hosts

**Files:** VS Code storage/host; JetBrains HistoryStore/HostBridge and dedicated regression suites.

- [x] RED: concurrent independent stores create, rename, append and delete; stale snapshot must not overwrite newer history.
- [x] Serialize on the same local history path across processes, use atomic replacement and compare-and-set messages (title remains independent), preserve existing v1 format; surface conflicts, size and lock errors.
- [x] GREEN: two-store/concurrent mutation, damaged-data and old-format tests pass in both native hosts.

### 3. Chat acceptance and recovery

**Files:** shared UI bridge/chat state and tests, protocol, both native HostBridge implementations.

- [x] RED: definite rejection restores draft and selection; event-before-ack proves acceptance; timeout cannot cause resend or wrong regenerate.
- [x] Distinguish rejection from uncertain transport, reconcile by request/turn identity, mark accepted only when the user turn is durably committed; surface terminal startup failure after commit.
- [x] GREEN: shared UI and native host contract tests confirm rejection, uncertain status, acceptance, cancel and regenerate semantics.

### 4. Explicit safe inline edit

**Files:** IDEA InlineEditAction/InlineEditRequest and tests.

- [x] RED: Ask/text/multi-block/truncated response cannot produce a replacement; changed source cannot apply.
- [x] Strict single replacement output and normal completion, preview before explicit Apply; verify live range/original source and preserve named IDE undo.
- [x] GREEN: parser/guard native tests plus available isolated IDE entry-point testing.

### 5. End-to-end verification

- [x] Run all shared tests, stdio, both native suites, package verification and installed mock IDE flows.
- [x] Record observed results, local artifact digests, limitations and user trial checklist in P6 verification.
- [ ] Push branch and create/verify PR against main; report CI state, do not merge.

Long context budgeting, token estimation and compaction remain future work. v0.1.1 rejects an oversized session explicitly; it does not summarize or remove stored turns.
