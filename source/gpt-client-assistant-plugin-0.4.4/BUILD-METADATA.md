# GPT Client Assistant 0.4.4 Batch Build Metadata

- Build scope: Codex Desktop data-readability recovery, Windows App Server runtime discovery, selected-thread local telemetry identity, feature-menu preferences, context engineering and durable team-batch checkpoints.
- Exact source commit/tree, Manifest, Actions run and artifact identity are maintained in the repository root `docs/CURRENT-BASELINE.md`; this file does not duplicate those changing identifiers.
- Codex App Server executable discovery supports explicit GCA/Codex command overrides, standalone Windows installation, versioned per-user Codex Desktop runtime cache, CODEX_HOME and PATH. Runtime cache access failures fall through to other configured candidates.
- Local telemetry receives the selected host/session identity and performs an exact SQLite thread lookup. A mismatch returns `SELECTED_THREAD_NOT_FOUND` instead of displaying another recent thread's metrics.
- Exact thread/Rollout identity matches are marked `selected-thread-matched`. Account-level usage remains distinct from thread-level token usage; API-key-only sessions do not receive fabricated account totals.
- Automated regression: 327 tests on Linux (326 passed, 0 failed, 1 Windows-only skipped); 327 tests passed on Windows Node 24 and Node 26.15.1. Windows packaging, installer rollback and single-layer distribution checks passed.
- Real target-machine Codex Desktop/App Server connection and account/session data comparison remain HOST_NOT_VERIFIED until the updated TEST-ONLY package is installed and checked on the user's Windows host.
- This is a TEST-ONLY development candidate, not a final production release.
