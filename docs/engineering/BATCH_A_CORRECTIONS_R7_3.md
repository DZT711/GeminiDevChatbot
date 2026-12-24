# Batch A Corrections `R7.3` — Targeted Persistence & Test Contract Fix

- **Date**: `2026-12-24`
- **Scope**: `R7.3-01` through `R7.3-04` ONLY (minimal, evidence-driven corrections; no general persistence refactor, no unrelated features, no DB migrations, no dependency/lockfile changes, no new GitHub Actions)
- **Reviewed Baseline Commit**: `17cade0496ffd67e3f9ebd703cf0f03868ef60d6`
- **Hosted GitHub Actions Run**: `51552922218`
  - Verification job `159329093137`: **PASS** (typecheck, security verification, sentinel build, SSE protocol regressions, Markdown regressions, mocked Playwright `67/67`, PostgreSQL persistence integration, lock contention, R7 concurrency, `DBR7-03` repeated race `25/25`, R7.1 PG verification)
  - PostgreSQL integration job `159329092753`: **FAIL** — real PostgreSQL Playwright **`24/28`** (all 28 tests discovered and executed)
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND HOSTED POSTGRESQL VERIFICATION PENDING`**
- **Owner-Accepted Baselines Preserved**: `P01-A-01` (`d0a43874` / CI `49842962887`), `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`)
- **Paused / Deferred Work**: Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, `P01-B-01` implementation, `LFR-01`–`LFR-10` audit execution, and legacy feature recovery implementation remain paused. External Notion records remain untouched.

---

## 1. Exact Four Failures in Hosted CI `51552922218`

| Test ID | Spec Location | Hosted CI Outcome | Classification |
|---|---|---|---|
| `LIVE-R72-PW08` | `e2e/liveDbRecoveryR72.spec.ts` | Expected `{ stopped: true, stoppedReason: 'user_after_provider_complete' }`, received `{ stopped: true, stoppedReason: undefined }` | **Confirmed P0 defect (`R7.3-01`)** |
| `LIVE-R7-PW02` | `e2e/liveDbRecoveryR7.spec.ts` | SQL assertion `{ stopped: true, content: '1. First line. 2. Second line. Stopped cleanly.' }` passed; fresh Context B failed `pageB.getByText(partial)` | **Confirmed P1 test/render contract mismatch (`R7.3-03`)** |
| `LIVE-R7-PW01` | `e2e/liveDbRecoveryR7.spec.ts` | Browser displayed `'Trả lời được lưu PostgreSQL thật.'`, SQL matching count returned `0` | **Unconfirmed without hosted PG diagnostics (`R7.3-02` / `R7.3-04`)** |
| `LIVE-R72-PW01` | `e2e/liveDbRecoveryR72.spec.ts` | Browser displayed `'22'`, SQL returned `[]` instead of `['user:13+9', 'model:22']` | **Unconfirmed without hosted PG diagnostics (`R7.3-02` / `R7.3-04`)** |

---

## 2. Confirmed Root Causes & Fixes

### `R7.3-01` — `stoppedReason: 'user_after_provider_complete'` Dropped by `mergePersistedMessageMeta` (P0)
- **Root Cause**: In `src/shared/streamingProtocol.ts`, `StoppedReason`, `decodeMessageMetaFromAttachments`, and `encodeMessageMetaIntoAttachments` all accepted `'user_after_provider_complete'`, but `mergePersistedMessageMeta` only checked `'user_before_text'`, `'user_partial'`, and `'interrupted'`. When `UserController.ts` merged message metadata via `mergePersistedMessageMeta`, `'user_after_provider_complete'` was silently stripped while `stopped: true` remained intact.
- **Consumer Audit**: Verified across `src/` (`shared/`, `server/controllers/`, `server/services/`, `client/`) that no other module drops or narrows `stoppedReason`.
- **Fix**:
  - Defined one authoritative `VALID_STOPPED_REASONS` `ReadonlySet<string>` and exported `isStoppedReason(value: unknown): value is StoppedReason` in `src/shared/streamingProtocol.ts`.
  - Replaced all three inline checks (`decodeMessageMetaFromAttachments`, `encodeMessageMetaIntoAttachments`, `mergePersistedMessageMeta`) with `isStoppedReason(...)`.
  - Preserved clearing semantics (`''`, `null`, `clearMetaFields`) and omitted-field preservation on partial writes.
  - Invalid/malformed/non-string/uppercase/whitespace values continue to be rejected.
- **Regression Coverage**: Added narrow table-driven checks `FINAL17`–`FINAL21` in `src/server/tests/r71StopFinality.test.ts` (all 4 valid values through guard/merge/encode/decode, 11 invalid/malformed values rejected, partial merge preservation, explicit clearing semantics, clean metadata without `stoppedReason`).

### `R7.3-03` — Ordered-List Markdown Rendering vs Raw `getByText` in `LIVE-R7-PW02` (P1)
- **Root Cause**: While streaming in Context A, `ChatMessage.tsx` renders single-line `'1. First line. 2. Second line. Stopped cleanly.'` via `StreamTailBlock` because `PLAIN_PROSE_MARKDOWN_DELIM` does not match `'1. '` on a single line, so `pageA.getByText(partial)` matches literally. Once stopped and recovered in Context B, `<ReactMarkdown>` + `remarkGfm` renders semantic HTML `<ol><li>First line. 2. Second line. Stopped cleanly.</li></ol>`. The `'1. '` marker is rendered as a CSS `list-decimal` `::marker` pseudo-element, not a DOM text node, so `pageB.getByText(partial)` fails even when PostgreSQL stores the exact raw string and `STOPPED` badge.
- **Fix**:
  - Left production Markdown rendering untouched (no distinct rendering defect proven; minor plain-to-list transition noted honestly as an observation).
  - Preserved the exact SQL assertion `{ stopped: true, content: partial }` unchanged.
  - Scoped Context B's UI assertion in `e2e/liveDbRecoveryR7.spec.ts` to the stopped assistant message container (`div.rounded-2xl` containing `data-testid="message-stopped-badge"`), asserting `STOPPED` badge, `ol > li` count `1`, exact ordered item text `'First line. 2. Second line. Stopped cleanly.'`, and matching raw SQL content.

### `R7.3-02` — `LIVE-R7-PW01` and `LIVE-R72-PW01` First-Test SQL Miss (Unconfirmed Locally)
- **Observation**: Both failing tests were the **first** test executed in their respective spec files (`e2e/liveDbRecoveryR7.spec.ts` and `e2e/liveDbRecoveryR72.spec.ts`), whereas subsequent chat tests in `liveDbRecoveryR72.spec.ts` (`PW02`–`PW07`) passed using the identical `sendPrompt`, `installControlledChatFetchInBrowser`, `'text'` + `close`, and `attachRealBackend` helpers.
- **Local Headless Chromium Probe (No PostgreSQL)**: Reproducing the `LIVE-R72-PW01` client flow fired all 3 `PUT /api/user/state` requests cleanly (`clientRevision: 1` `[user:13+9]`, `clientRevision: 2` `[user:13+9, model:22]`, `clientRevision: 3` `autosave`).
- **Unresolved Hypotheses (To Confirm via Hosted CI `R7.3-04` Diagnostics)**:
  1. Cold first-test startup/hydration race where `useChatSessions.ts` sets `isStateLoaded = true` in `finally` even if an initial `GET /api/auth/me` or `GET /api/user/state` fails transiently, allowing `/app` to render and answer via the `/api/chat` stub without authenticated persistence readiness.
  2. First PostgreSQL pool connection / lock / transaction timeout or non-2xx / `staleIgnored` `PUT /api/user/state` response in CI, previously unlogged by `attachRealBackend`.
  3. Timing/ordering difference between immediate UI render and `PUT /api/user/state` completion on the first test of each worker.
- **Minimal Hardening (Without Speculative Production Refactor or Arbitrary Sleeps)**:
  - Added deterministic `gotoHydratedApp(page, diag)` in `e2e/liveDbRecoveryR7.spec.ts` and `e2e/liveDbRecoveryR72.spec.ts` waiting for real HTTP `200` on both `GET /api/auth/me` and `GET /api/user/state` (preserving R6 pre-hydration coverage separately in `e2e/emergencyCorrectionsR6.spec.ts` `PW-R6-03`).
  - Kept all SQL assertions, timeouts, and test counts strictly intact.

### `R7.3-04` — Sanitized Real-DB Failure Diagnostics Helper
- **Added**: `e2e/helpers/liveDbDiagnostics.ts` (test-only; zero imports from `src/client/` or `src/server/`).
- **Minimal Extension**: Added read-only `__prefixStats()` to `e2e/helpers/controlledChatStream.ts` exposing `{ streamCount, textEventCount, completed, aborted, closed }` without altering SSE output.
- **Wired Into**: `LIVE-R7-PW01`, `LIVE-R7-PW02`, `LIVE-R72-PW01`, and `LIVE-R72-PW08`. On failure, emits one redacted stdout line `[LIVE-DB-R73-DIAG] { ... }` before rethrowing so hosted GitHub Actions logs carry full evidence without leaking JWTs, auth headers, API keys, encryption keys, `DATABASE_URL`, emails, raw conversation content, raw SQL parameters, or full HTML dumps.
- **Captured Fields**: `testId`, `workerIndex`, hashed `fixtureRef`, `hasActiveKey`, `lifecycleStage`, `elapsedMs`, `stopInvoked`, `authReadiness`, `hydrationReadiness`, `statePuts` (`seq`, `operationType`, `payloadBytes`, `submittedSessionCount`, `submittedMessageCount`, `clientRevision`, `partial`, `status`, `acceptedWrite`, `staleIgnored`, `appliedSessionCount`, `staleSessionCount`, sanitized `errorCode`, `elapsedMs`), `sqlSummary` (`sessionRowCount`, `messageRowCount`, `roleCounts`, `stoppedMessageCount`, allowlisted `stoppedReasons`), and `browserSnapshot` (stream/text/transport/abort/closed counts, generation lifecycle state, DOM counts).

---

## 3. Verification Limits & Remaining Hosted Gates

- **Real PostgreSQL Execution**: `BLOCKED` locally (`DATABASE_URL`, PostgreSQL binaries, and container runtime absent).
- **Required Hosted CI Verification**: Re-run `DevGenie Security & Build CI` on GitHub Actions (`verify` + `persistence-integration` jobs) confirming:
  - `67/67` mocked Playwright tests remain green.
  - All `28/28` mandatory real PostgreSQL Playwright tests pass (`LIVE-DB-PW01–10`, `LIVE-R7-PW01–10`, `LIVE-R72-PW01–08`).
  - If `LIVE-R7-PW01` or `LIVE-R72-PW01` still fails in hosted CI, inspect the emitted `[LIVE-DB-R73-DIAG]` stdout line to isolate the exact root cause before making any production persistence change.
- **Next Checkpoint (Paused Pending Owner Authorization)**: `LEGACY FEATURE AUDIT AND RECOVERY PLANNING` (`LFR-01`–`LFR-10`).
