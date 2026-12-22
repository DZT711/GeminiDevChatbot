# DevGenie — Post-P01-A-02 Emergency Corrections R5 (`R5-01`–`R5-06`)

**Status**: `IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI AND PRODUCTION PERFORMANCE RETEST PENDING`  
**Date**: `2026-12-22`  
**Reviewed Baseline**: `fa0691c1a951efca17cb0802e7e3f9add86d112e`  
**Hosted CI Context**: Run `51079976072`, failed job `157722246084` (`verify`, PostgreSQL persistence, and PostgreSQL lock contention passed; `persistence-integration` timed out after 5 minutes at `npx playwright install --with-deps chromium` so `LIVE-DB-PW01–10` never executed).  
**Owner-Accepted Baselines (Unchanged)**: `P01-A-01` (`d0a438743092be044285e7a4cf44dbfbd112279f` / CI `49842962887`), `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`).  
**Scope Preserved**: Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` remain paused. `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`. `package-lock.json` unmodified. Sentinel `src/server/tests/agentActivityPersistence.test.ts` untouched (`sha256: f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).

---

## 1. Independent Production Smoke Evidence Context (`fa0691c`)

- Vercel deployment matched `fa0691c1a951efca17cb0802e7e3f9add86d112e`.
- `KEY5` usable; explicit Gemini 3.1 Flash Lite selection respected; `FAST` mode returned the correct Vietnamese arithmetic answer.
- UI initialization indicator displayed `6059 ms`; PostgreSQL message timestamps differed by `886 ms` (**not** measured TTFT).
- Answer persisted across refresh/History; zero ByteString `8226` errors; Gemini 3.8 Flash restored.
- **Honest Limit**: Production end-to-end latency (TTFT, headers, first public text, visible paint) is **not** conclusively verified until `R5-06` telemetry runs on a live deployed build.

---

## 2. Implemented Corrections (`R5-01`–`R5-06`)

### `R5-01` — Reliable Playwright CI Provisioning (Option A)
- **Root Cause**: Unbounded combined `npx playwright install --with-deps chromium` inside `persistence-integration` hung past the 5-minute job limit without separating OS dependency installation from browser download or reporting distinct outcomes.
- **Changes**:
  - Added `/scripts/install-playwright-ci.mjs` (pure ESM JS) using the exact locked `./node_modules/.bin/playwright` CLI, separating `install-deps chromium` from `install chromium`, bounded retries (max `3`), per-attempt timeout (`180s`), and sanitized `$GITHUB_STEP_SUMMARY` reporting.
  - Updated `/.github/workflows/ci.yml` to pin `ubuntu-24.04`, configure bounded APT retries, separate install vs test steps (`install_pw_mock`/`test_pw_mock`/`install_pw_db`/`test_pw_db`), and wire all 4 R5 test suites.
  - Added `/src/server/tests/r5CiWorkflow.test.ts` (`npm run test:r5-ci`, `CI01–CI10`).
- **Why Option A**: Keeps exact locked Playwright version parity with `package-lock.json` while isolating APT/mirror flakes from browser test outcomes and preventing silent infinite hangs.

### `R5-02` — Unified Request Retry Governance
- **Root Cause**: SDK defaults multiplied retries silently (`@google/genai` defaults to 5 attempts, `openai` defaults to `maxRetries: 2`), and thought-signature recovery used a separate retry budget from transient retries.
- **Changes**:
  - Added `/src/server/services/agentIntegration/retryGovernance.ts` (`RetryBudgetGovernor`, `MAX_AUTOMATIC_RETRIES_PER_REQUEST = 1`, `SIDE_EFFECTING_TOOL_NAMES`, `isSideEffectingToolName`).
  - Disabled silent SDK retries in `/src/server/services/llmService.ts` (`openai`: `maxRetries: 0`; `GoogleGenAI`: `httpOptions.retryOptions: { attempts: 1 }`).
  - Wired `RetryBudgetGovernor` in `/src/server/services/agentIntegration/AgentIntegrationService.ts` across **both** transient and thought-signature recovery branches; initial attempt is free; checked/counted before dispatch; blocked after public text emission, cancellation/supersession, or side-effecting tool execution; normal tool continuation preserved.
  - Added `/src/server/tests/r5RetryAndLogging.test.ts` (`npm run test:r5-retry`, `RETRY01–RETRY12`).

### `R5-03` — Sanitized Error Logging
- **Changes**:
  - Enhanced `/src/shared/errorSanitizer.ts` to redact URL userinfo and sensitive query parameters (preserving safe params and literal `[REDACTED]`/`[REDACTED_SECRET]` markers without percent-encoding), HTTP header secrets, nested `.cause` chains, `AggregateError.errors`, and circular/malformed objects; added `formatSafeLogError()`.
  - Added `sanitizeServerLogEntry()` in `/src/server/utils/publicError.ts`.
  - Sanitized raw `console.warn` / `console.error` calls across `AgentIntegrationService.ts` and `ChatController.ts`.
  - Verified with synthetic runtime sentinels in `/src/server/tests/r5RetryAndLogging.test.ts` (`LOG01–LOG06`).

### `R5-04` — Correct Incremental Session Synchronization
- **Changes**:
  - Added `/src/client/services/incrementalSyncTracker.ts` (`IncrementalSessionSyncTracker` + shared singleton `getSharedSessionSyncTracker()` shared between `useChatInteractions` and `useDevEngineEffects` in `useChatSessions.ts`).
  - Detects earlier message edits, same-length edits keeping the last 256 characters identical, attachment-only edits, metadata-only edits (`editHistory`, `rating`, `stoppedReason`, `errorStatus`, `thoughtDurationSeconds`, `isFallback`, `activeVersionIndex`, `generationPhase`), `stopped`/`interrupted`/`error` flips, `authoritativeMessages`, title, and pin changes.
  - Uses per-message `WeakMap` digest caching for O(changed) streaming performance; resets on user/account switch; ignores stale/wrong-account acks; keeps in-flight mutations and failed PUTs dirty; emits zero redundant PUTs on hydration; preserves local mutations made prior to initial `seedBaseline` (fixed `SYNC11` so initial `null -> userId` transition when unseeded adopts `userId` without wiping `pendingLocalDirtySessionIds`); skips duplicate debounced PUTs after immediate terminal saves (`markSessionSynced`); excludes `apiKeys` from debounced sync.
  - Added `/src/server/tests/r5Sync.test.ts` (`npm run test:r5-sync`, `SYNC01–SYNC12`).

### `R5-05` — Deterministic Behavioral Performance Regressions
- Added `/src/server/tests/r5Performance.test.ts` (`npm run test:r5-performance`, `PERF01–PERF12`) using deterministic deferred promises and stub streams (no paid provider calls, no flaky wall-clock thresholds). Updated `PERF02` to synchronize on a deterministic `providerDispatched` deferred promise and resolve `sessionGate` inside `finally`.
- Updated legacy source-string assertions in `/src/server/tests/r4Performance.test.ts` (`PERF06`) and `/src/server/tests/r4Sync.test.ts` (`SYNC03`) to verify the stronger R5-02 `retryGovernor.consumeIfAllowed` and R5-04 `diff.hasChanges` implementations without weakening security invariants.

### `R5-06` — End-to-End Privacy-Safe Latency Observability & Pre-Generation Offload
- Expanded `/src/shared/executionModes.ts` (`ServerLatencyMetrics`, `ClientLatencyMetrics`, `ChatDiagnosticsSnapshot`, `GenerationTimingReport`, `formatLatencyValue()` returning `'unavailable'` for missing metrics).
- Threaded opaque `requestId` (`X-DevGenie-Request-Id` header + SSE `routing`/`metadata` + `AgentAdapter.toAgentRequest`).
- Added `/src/client/services/latencyDiagnostics.ts` (`ClientLatencyTracker` + privacy-safe diagnostics ring buffer) and wired into `/src/client/services/geminiService.ts` distinguishing headers, first SSE event, first public text (excluding `status`/`thinking`/heartbeat/`metadata`), `rAF` paint, completion, and cancellation latency.
- Added compact privacy-safe card (`data-testid="latency-diagnostics-card"`) in `/src/client/components/views/AdminDebugView.tsx` showing `'unavailable'` for missing metrics.
- Offloaded optional pre-generation session/user-message DB writes concurrently with provider dispatch in `AgentIntegrationService.ts` while keeping `registerExecutionOwner` synchronous and **awaiting** `preGenPersistencePromise` before `res.end()` (preventing serverless drops).
- Added optional `timingsOut?: CredentialTimingBreakdown` on `resolveGoogleApiKey` in `/src/server/controllers/utils.ts` and recorded `credentialLookupMs` / `credentialDecryptMs` in `ChatController.ts`.

### Additional Real Defect Discovered & Fixed by `PW-R5-05`
- **Root Cause**: `ChatWindow.tsx:621` passed `onClick={handleStop}` directly, so React forwarded a `MouseEvent` object as `targetSessionId`. In `useChatSessions.ts:630`, `targetSessionId || currentSessionIdRef.current` evaluated to the truthy `MouseEvent` object, causing `abortControllersBySessionRef.current.get(MouseEvent)` to miss and `sessionId === currentSessionIdRef.current` to return `false` — so clicking Stop Generation showed `STOPPED` in the UI without aborting the active HTTP SSE `AbortController`.
- **Fix**: Guarded `handleStop` in `src/client/hooks/useChatSessions.ts` to accept only non-empty strings as `explicitSessionId`, and changed `ChatWindow.tsx:621` to `onClick={() => handleStop()}`. Verified by `PW-R5-05` confirming both `message-stopped-badge` visibility and stream abort signal firing (`entry.aborted === true`).

---

## 3. Verification Results (Separated & Honest)

| Check / Suite | Status | Result / Notes |
|---|---|---|
| `npm run bootstrap:skills && npm run verify:skills && npm run verify:portability` | `PASS` | `9` skills, `18` assets (`downloaded=0, repaired=0`), `11/11` private exclusions |
| `npm run test:r5-ci` (`CI01–CI10`) | `PASS` | `10/10` |
| `npm run test:r5-retry` (`RETRY01–RETRY12`, `LOG01–LOG06`) | `PASS` | `18/18` |
| `npm run test:r5-sync` (`SYNC01–SYNC12`) | `PASS` | `12/12` (re-verified after `handleStop` edit) |
| `npm run test:r5-performance` (`PERF01–PERF12`) | `PASS` | `12/12` (re-verified after `handleStop` edit) |
| `npm run verify:ci` (full pipeline + sentinel build + bundle + serverless smoke) | `PASS` | Exit `0` (prior to final `handleStop` fix; `typecheck`, `test:r4-sync`, `test:r5-sync`, `test:r5-performance`, `npm run build`, and `test:build-security` all re-run and passed after `handleStop` fix) |
| `npm run test:r4-routing` / `test:r4-performance` / `test:r4-sync` | `PASS` | `25/25` / `10/10` / `10/10` (`test:r4-sync` re-verified post-fix) |
| `npm run test:batch-a-corrections` / `r2` / `r3` / `credential-registration` / `streaming-integration` | `PASS` | `18/18` / `17/17` / `15/15` / `23/23` (`KEY01–KEY27`) / `7/7` |
| `node scripts/report-npm-audit.mjs` | `PASS` (info) | `32` historical advisories unchanged (`4` critical, `11` high, `12` moderate, `5` low — `TD-07`) |
| Mocked Playwright `e2e/emergencyCorrectionsR5.spec.ts` (`PW-R5-01`–`PW-R5-12`) | `PASS` | `12/12` (post-`handleStop` fix + fresh `npm run build`) |
| Mocked Playwright `e2e/postA02Regressions.spec.ts` (`Scenario D`, `Scenario E`, `Scenario G`) | `PASS` | `3/3` (post-`handleStop` fix + fresh `npm run build`) |
| Full mocked Playwright suite (`58` tests) | `PASS` (prior) | `57/58` before `handleStop` fix (`PW-R5-05` caught real bug; re-run of full 58-test suite deferred to hosted CI after single-command RPC stream limit) |
| `test:persistence-integration`, `test:pg-locks`, `test:persistence-browser` (`LIVE-DB-PW01–10`) | `BLOCKED` | No reachable PostgreSQL instance in isolated AI Studio container (`ECONNREFUSED 127.0.0.1:5432`); wired to CI `persistence-integration` job |
| Hosted GitHub Actions CI | `NOT EXECUTED` | `HAS_DOT_GIT=false` in exported snapshot |
| Production latency retest | `NOT EXECUTED` | Requires deploy + live browser/diagnostics check |
| Sentinel `src/server/tests/agentActivityPersistence.test.ts` | `PASS` | SHA-256 unchanged: `f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809` |

---

## 4. Environment Parity & Notion Sync Delta

- **Local vs Hosted CI Parity**: AI Studio runs without `.git/` (`HAS_DOT_GIT=false`), without a reachable PostgreSQL server (`ECONNREFUSED 127.0.0.1:5432`), and with `USE_EXECUTION_TOOLS=false` / `E2B_API_KEY` unset. Hosted GitHub Actions provides `ubuntu-24.04`, real `postgres:16-alpine`, and separate Playwright OS/browser install steps.
- **External Notion Sync Delta (Not Mutated Externally)**: Record R5 completion locally pending review (`R5-01`–`R5-06` + `handleStop` MouseEvent abort fix), keep `P01-A-01`/`P01-A-02` accepted, keep Batch B (`R57`/`R59`/`R60`) and `P01-A-03`–`P12` paused, and note pending hosted CI (`persistence-integration` + `LIVE-DB-PW01–10`) and production R5 latency retest.
