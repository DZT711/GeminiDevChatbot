# DevGenie — Post-P01-A-02 Emergency Corrections `R7.4`

- **Repository**: `https://github.com/DZT711/GeminiDevChatbot`
- **Reviewed Baseline**: `ed742e6ed2d007ba2ccecbd750947d82266120f7`
- **Hosted GitHub Actions Baseline**: Run `51561184816`
  - Verification job `159356539788`: `FAILURE` — Mocked Playwright `66/67` (`postA02Regressions.spec.ts` Scenario A failed).
  - PostgreSQL integration job `159356539293`: `FAILURE` — Real PostgreSQL Playwright `25/28` (`LIVE-R7-PW01`, `LIVE-R72-PW01`, `LIVE-R72-PW05` failed; PG backend integration, `DBR7-03` 25x, R7.3 `stoppedReason`, and R7.3 semantic Markdown assertion passed).
- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW AND HOSTED POSTGRESQL VERIFICATION PENDING`
- **Scope**: `R7.4-01` through `R7.4-04` only. Batch B (`R57`/`R59`/`R60`), `P01-A-03+`, `P01-B-01` implementation, `LFR-01`–`LFR-10` audit execution, and legacy recovery implementation remain paused.

---

## Root Causes & Implemented Fixes

### `R7.4-01` — Worker-Scoped PostgreSQL Application Pool Lifecycle (`LIVE-R7-PW01`, `LIVE-R72-PW01`)
- **Root Cause**: All three real-DB Playwright specs (`e2e/liveDbPersistence.spec.ts`, `e2e/liveDbRecoveryR7.spec.ts`, `e2e/liveDbRecoveryR72.spec.ts`) imported the per-worker ESM-cached singleton `dbMod.pool` from `src/server/db/index.js` and closed it inside their own file-scoped `test.afterAll()`. When Playwright ran the next spec in the same worker process, `GET /api/user/state` threw `Cannot use a pool after calling end on the pool` (`HTTP 500 STATE_READ_FAILED`) within ~5–6ms.
- **Fix**: Added test-only Playwright worker-scoped fixture `e2e/fixtures/liveDbWorkerFixture.ts` (`appPoolLifecycle` with `{ scope: 'worker', auto: true }`) and dependency-injectable `createWorkerPoolOwner()`. It initializes the shared application pool once per worker, keeps it open across sequential specs, closes it idempotently once on worker teardown, fails closed if reused after teardown, and exposes only opaque lifecycle metadata (`appPoolId`, `poolOwnerScope`, `poolInitCount`, `poolEndCount`, `poolClosed`). Migrated all 3 live-DB specs to `liveDbWorkerFixture` and removed spec-level `appPool.end()`. Production pooling (`src/server/db/index.ts`) was left untouched.

### `R7.4-02` — Active Credential Preference Synchronization (`postA02Regressions.spec.ts` Scenario A)
- **Root Causes**:
  1. `IncrementalSessionSyncTracker.computeDiff()` compared `prefsHash` solely against `lastSyncedPrefsHash`. During `A -> B (in-flight) -> A`, `lastSyncedPrefsHash` was still `H(A)`, so switching back to `A` produced `prefsDirty = false` and dropped the corrective `PUT A`, leaving the backend stuck on `B` once `PUT B` settled.
  2. `useChatSessions.ts` bailed out of the 300ms debounced auto-sync timer whenever an unrelated session write bumped `pendingSyncRevisionRef.current`.
- **Fix**:
  - Extended `IncrementalSessionSyncTracker` (`src/client/services/incrementalSyncTracker.ts`) with `latestDesiredPrefsHash`, monotonic `latestPrefsMutationVersion`, `lastAckedPrefsVersion`, `prefsVersion` on `DispatchedSyncBatch`, `hasInFlightPrefsConflict()`, `hasInFlightPrefsMatching()`, `getPrefsSyncState()`, and `needsPrefsReconcile()`. Switching back to `A` while `PUT B` is in flight keeps `prefsDirty = true` and queues corrective `PUT A` behind `PUT B`, while stale out-of-order ACKs never regress newer baselines and failed PUTs stay dirty.
  - Updated `useChatSessions.ts` debounced auto-sync to recompute live diffs from `latestSyncPayloadRef.current` guarded by account epoch instead of returning early on `pendingSyncRevisionRef`, and to run a single bounded follow-up reconcile after an accepted ACK if `needsPrefsReconcile()` remains true and no matching prefs batch is in flight.
  - Strengthened `e2e/postA02Regressions.spec.ts` Scenario A to assert deterministic ordering: backend observes `key-or-b` before switching back to `key-google-a`, `statePutLog` records `key-or-b` followed by `key-google-a`, final `activeKeyId` settles on `key-google-a`, and reload restores Google A with compatible models.

### `R7.4-03` — Concurrent Conversation Isolation & Safe Cleanup (`LIVE-R72-PW05`)
- **Fixes**:
  - `src/client/hooks/useChatSessions.ts`: Isolated `abortControllerRef` on Stop so stopping one session never aborts another session's controller, and guarded new session ID generation against same-millisecond collisions.
  - `e2e/helpers/controlledChatStream.ts`: Added safe `__prefixCleanupAll()` helper to release held streams and abort open streams during teardown, plus `opened`, `activeCount`, `completedCount`, and `abortedCount` counters on `__prefixStats()` (no SSE protocol change; zero `'token'` alias).
  - `e2e/liveDbRecoveryR72.spec.ts` (`LIVE-R72-PW05`): Switched initial load to `gotoHydratedApp(pageA, diag)`, added per-stage diagnostics, emitted `[LIVE-DB-R74-DIAG]` before closing contexts/rows on failure, and wrapped teardown in `runSafeCleanup()` so open controlled streams are released/aborted and secondary cleanup errors never overwrite primary test failures.
- **Note**: Local headless Chromium stubbed probe of `LIVE-R72-PW05` completed cleanly; the hosted PostgreSQL run `51561184816` 45s timeout remains pending hosted PostgreSQL confirmation with the new `[LIVE-DB-R74-DIAG]` telemetry.

### `R7.4-04` — Sanitized Failure Diagnostics (`[LIVE-DB-R74-DIAG]`)
- Extended `e2e/helpers/liveDbDiagnostics.ts` with `classifyFailureCategory()`, `runSafeCleanup()`, and R7.4 lifecycle fields (`appPoolId`, `poolOwnerScope`, `poolInitCount`, `poolEndCount`, `poolClosed`, `hydrationComplete`, `activeControlledStreams`, `streamOpened`, `streamCompleted`, `streamAborted`, `putDispatched`, `putAcked`, `latestPrefMutationVersion`, `latestAckedPrefVersion`, `pendingPrefWrites`, `primaryFailureCategory`, `secondaryCleanupFailureCategory`). Zero credentials, JWTs, `DATABASE_URL`, emails, raw conversation content, or HTML dumps are emitted.

---

## Verification Suite Added
- `src/server/tests/r74Corrections.test.ts` (`npm run test:r7-4` / `npm run test:batch-a-r7-4`), wired into `package.json` and `scripts/run-ci-verification.mjs`:
  - `POOL01`–`POOL06`: Worker-scoped pool lifecycle regressions.
  - `PREF01`–`PREF10`: Preference sync regressions including `A -> B (in-flight) -> A`, out-of-order ACK rejection, unrelated revision bumps, failed PUT retryability, account switch isolation, and immutable active-generation execution snapshot.
  - `CONC01`–`CONC04`: Concurrent A/B coordinator isolation, `runSafeCleanup` primary error preservation, `classifyFailureCategory` redaction, and `[LIVE-DB-R74-DIAG]` schema/hygiene checks.
