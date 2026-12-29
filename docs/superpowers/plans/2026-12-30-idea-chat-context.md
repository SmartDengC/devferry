# IDEA explicit chat context
## Design and plan
- Scope: IDEA first, explicit user attachment; retain VS Code single-selection workflow. No scanning, indexing, tool calls, or automatic upload.
- Alternatives: automatic repository search (too broad/privacy-sensitive), concatenating into the prompt client-side (bypasses the host preview authorization), or explicit host-owned attachments (chosen).
- Support current file and selected code (including selected methods/classes), repeated additions, remove/clear and preview. Use snapshots only after an explicit click, deduplicate; cap 8 items and encoded context at 128 KiB. Reject rather than silently truncate.
- Keep per-draft approved snapshots on the host, validate matching session and exact list before starting; clear only after commit or session switch; preserve rejected draft; regenerate from persisted user message. Files must be current project text files. User can inspect all attached content before sending.
- Add optional public v1 context methods and context array in ChatStartPayload. Use existing shared UI only for IDEA capability; mock fixture supports tests. No VS Code adapter feature expansion.
- Tests: new IDEA UI attachment flow, remove/duplicate/reject; Kotlin host approves only explicit matching snapshots, rejects forged/overbudget, retains context after rejection, clears on commit/switch. Verify existing tests, full typecheck/build and native package.
