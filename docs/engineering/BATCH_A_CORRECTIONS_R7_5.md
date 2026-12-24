# DevGenie — Post-P01-A-02 `R7.5` Targeted Corrections

## 1. Reviewed Baseline

- **Repository**: `https://github.com/DZT711/GeminiDevChatbot`
- **Reviewed Commit**: `32d317c5fee196f6da33b2bed3d75e1b97ca1cbb`
- **Hosted GitHub Actions Run**: `51568356752`
  - Verification job `159380608106`: `SUCCESS` (`67/67` mocked Playwright tests)
  - PostgreSQL integration job `159380608553`: `SUCCESS` (`28/28` real PostgreSQL Playwright tests; `DBR7-03` 25/25 PASS)
- **Prior Owner-Accepted Baselines (Preserved)**: `P01-A-01` (`d0a43874` / CI `49842962887`), `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`).
- **Authorized Scope**: Strictly `R7.5-01`, `R7.5-02`, and `R7.5-03`. Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, `P01-B-01` implementation, `LFR-01`–`LFR-10` audit execution, legacy recovery, DB schema changes, and frontend redesign remain paused.

## 2. Classification: Confirmed Defects vs Coverage Improvements

| Item | Classification | Root Cause / Finding | Resolution |
|---|---|---|---|
| `R7.5-01` | **Confirmed production correctness defect (P0)** | `ChatWindow.tsx:628` called `handleStop()` with no explicit session ID; `useChatSessions.ts` fell back to `activeStreamRunIdRef.current`, aborted global `abortControllerRef.current` whenever `!explicitSessionId` (killing later-started session `B` when stopping `A` or idle `C`), and deleted `abortControllersBySessionRef.get(sessionId)` in `finalizeGenerationRun` without checking `runId` (deleting newer `A2`'s controller when `A1` completed). | Added `resolveStopSessionId()` and `GenerationCancellationRegistry` (`{ sessionId, runId, controller }`) in `src/client/services/chatGenerationCoordinator.ts`; wired strictly in `useChatSessions.ts` (`handleStop`, `finalizeGenerationRun`, `handleSubmit` normal & override, account reset); passed `currentSessionId` in `ChatWindow.tsx:628`. |
| `R7.5-02` | **Confirmed CI coverage discrepancy (P1)** | `.github/workflows/ci.yml` summary echo listed `test:r7-4`, while the `verify` job jumped directly from `npm run test:batch-a-r7-2` to the sentinel build with no execution step for `R7.4`. | Added unconditional `npm run test:batch-a-r7-4` and `npm run test:batch-a-r7-5` steps before the sentinel build in `.github/workflows/ci.yml`; registered `test:r7-5` / `test:batch-a-r7-5` in `package.json`; wired `test:r7-5` into `scripts/run-ci-verification.mjs`; added dependency-free `scripts/verify-ci-coverage.mjs` rejecting summary-only, commented-out, echo-only, `continue-on-error: true`, `\|\| true`, and missing script/local-CI entries. |
| `R7.5-03` | **Regression coverage improvement (P1)** | `postA02Regressions.spec.ts` Scenario A waited for `key-or-b` to finish committing before switching back to `key-google-a`, and `r74Corrections.test.ts` `PREF07` relied on source-text assertions instead of runtime deferred-acknowledgement races. | Added behavioral deferred-promise race suite `RACE01`–`RACE08` in `src/server/tests/r75Corrections.test.ts` exercising real `IncrementalSessionSyncTracker` + `createSerializedStateSyncQueue`, plus real-browser controlled-barrier tests `R75-PW01`–`R75-PW04` in `e2e/r75Corrections.spec.ts`. |

## 3. Cancellation Ownership Guarantees (`R7.5-01`)

Reproduced deterministically against baseline code prior to editing:
1. Stopping `A` via no-argument UI handler when `B` started after `A`: `ctrlA.aborted=true`, **`ctrlB.aborted=true`**.
2. Stopping idle `C` while `B` was running: **`ctrlB.aborted=true`**, **`finalized=[2]`**.
3. Finalizing `A1` after `A2` started in the same session: **`A2 controller retained=false`**.

Enforced contract after fix:
- `resolveStopSessionId(targetSessionId, currentSessionId)` accepts only non-empty strings (never React `MouseEvent` objects).
- `handleStop` returns immediately if `!sessionId` or `coordinator.getRunForSession(sessionId) === undefined` — zero fallback to `activeStreamRunIdRef.current`, zero abort of unrelated `abortControllerRef.current`.
- `GenerationCancellationRegistry` stores immutable `{ sessionId, runId, controller }` ownership records; `abortRun(sessionId, runId)` is idempotent; `release(sessionId, runId, controller?)` removes entries only when identity matches; `abortAllForAccountReset()` runs strictly on genuine logout/account switch.
- `handleStop` stops only the target run's reveal controller without cancelling another session's `requestAnimationFrame` loop (`stopRafIfIdle()` handles shutdown when the last reveal controller finishes).

## 4. Feature-Impact Review (`R7.1-06`)

- **Model key-alias suffixes / selector / composer / context-window parity**: Untouched.
- **Stop / edit / regenerate metadata & `user_after_provider_complete`**: Preserved (`CANCEL08`).
- **History Archive restore & single-session incremental sync**: Preserved (`R75-PW01` verifies concurrent A/B restore via History Archive; `RACE01`–`RACE08` verify dirty-only preference sync).
- **Real PostgreSQL worker-scoped pool lifecycle (`R7.4-01`)**: Untouched (`e2e/fixtures/liveDbWorkerFixture.ts` preserved).
- **Single-credential smoke policy & `LFR-01`–`LFR-10` planning checkpoint**: Preserved; `LFR-01`–`LFR-10` audit not executed in this round.

## 5. Verification Boundary

- Local verification executes inside an exported Google AI Studio snapshot (`HAS_DOT_GIT=false`, no PostgreSQL/`DATABASE_URL`/Docker/Podman).
- Live PostgreSQL execution (`DB01–20`, `LOCK01–08`, `DBR7-01–10`, `PG-R71-01–05`, `LIVE-DB-PW01–10`, `LIVE-R7-PW01–10`, `LIVE-R72-PW01–08`) is honestly **`BLOCKED`** locally and requires hosted GitHub Actions CI after Git sync.
- Hosted CI run `51568356752` validates baseline `32d317c5fee196f6da33b2bed3d75e1b97ca1cbb` only — **not** these new local `R7.5` edits.
- All prior ADRs (`ADR-001`–`ADR-005`, `ADR-P00-001`–`ADR-P00-009`), 56 historical reconciliation entries, `P00`–`P12` roadmap, `P01-B-01` blueprint, and external Notion records remain preserved/untouched.
