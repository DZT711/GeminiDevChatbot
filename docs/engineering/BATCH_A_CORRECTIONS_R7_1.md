# DevGenie — Post-P01-A-02 Batch A Corrections `R7.1`

- **Reviewed Baseline Commit**: `9990cbe966111f04d6ef830679b2ba11532ccc22`
- **Hosted CI Reference**: `https://github.com/DZT711/GeminiDevChatbot/actions/runs/51316891054`
  - Verification job `158529931649`: **SUCCESS**
  - PostgreSQL integration job `158529932216`: **FAILURE** (`r7PostgresConcurrency` `9/10` — `[FAIL] DBR7-03: Expected: Same B / Received: Same A`; real PG browser suite skipped)
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW, HOSTED CI, POSTGRESQL VERIFICATION AND PRODUCTION STOP CONSISTENCY RETEST PENDING`** (not self-accepted; Batch B `R57`/`R59`/`R60`, `P01-A-03`–`P12`, `P01-B-01` implementation, and legacy feature recovery implementation remain paused).
- **External Notion References (NOT mutated)**:
  - Master Roadmap: `https://www.notion.so/437fb68a9070818b8840c202cbc927d2`
  - Project State: `https://www.notion.so/3ebfb68a9070813fb8c9dc6e3c60d051`

---

## 1. Root Causes Identified

1. **`DBR7-03` Session Race (`R7.1-01`)**: Initial `SELECT id FROM sessions WHERE id IN (...) FOR NO KEY UPDATE` locks **0 rows** when a session ID does not yet exist. The subsequent `INSERT INTO sessions ... ON CONFLICT (id) DO UPDATE` checked `user_id` ownership without an atomic `excluded.updated_at >= sessions.updated_at` predicate or `.returning({ id })`. When request B committed first with a newer timestamp and request A resumed with an older timestamp, A overwrote `Same B` with `Same A`.
2. **Stop Finality, Key Alias Loss & Premature Recovery Clearing (`R7.1-02`)**:
   - Stopping a response after provider transport completed lacked a distinct `'user_after_provider_complete'` stopped reason distinguishing display interruption from mid-stream cancellation.
   - Conflicting `messages` upserts could erase an existing `modelUsed` key-alias suffix (e.g., `"gemini-3.1-flash-lite (Key A)"` overwritten by `"gemini-3.1-flash-lite"`).
   - `UserController.ts` needed a SQL-level finality guard matching `evaluateGenerationFinality()` with SQL three-valued logic (`COALESCE(..., false)`) so rows without `__dgMeta` still update normally while durably stopped rows cannot be downgraded by late writes.
   - Recovery snapshot clearing in `useChatSessions.ts` needed to occur strictly **after** `tracker.markSessionSynced(...)` accepted the ack and matched both epoch and mutation version.
3. **Cross-Account Persistence Diagnostics Contamination (`R7.1-03`)**: In-process persistence diagnostics were not scoped per verified account identity or cleared on account switch/logout, creating a risk of cross-user visibility inside shared runtimes or client sessions.
4. **Real PostgreSQL Browser Coverage Gap (`R7.1-04`)**: `e2e/liveDbRecoveryR7.spec.ts` needed 10 independent `LIVE-R7-PW01`–`PW10` tests covering real Express + `UserController` + `ConversationMessageService` + PostgreSQL + History Archive + fresh BrowserContext B recovery with fail-closed `DATABASE_URL` enforcement inside `test.beforeAll`.
5. **Model Selection UI Inconsistency (`R7.1-05`)**: `ModelSelector.tsx`, `ChatWindow.tsx`, and `DevEngine.tsx` used duplicated inline ternary logic for display labels/context capacity, and `pickBestModelForContext()` line 349 rejected explicit selections (e.g., `gemini-4-helium`) when `activeKey.models === undefined` (unrestricted key).

---

## 2. Targeted Corrections Implemented (`R7.1-01`–`R7.1-06`)

### `R7.1-01` — Atomic Session Write Ordering
- `/src/shared/persistenceDiagnostics.ts`: Added `evaluateSessionWriteOrdering()` (deterministic `>=` equal-timestamp policy) and `mergePreservingModelAlias()`.
- `/src/server/controllers/UserController.ts`: Replaced `sessions` upsert with atomic `setWhere: sql\`${sessions.userId} = excluded.user_id AND (${sessions.updatedAt} IS NULL OR excluded.updated_at >= ${sessions.updatedAt})\`` + `.returning({ id: sessions.id })`. On `0` returned rows, distinguishes foreign owner (`skippedForeignSessionCount`) from stale same-owner write (`staleSessionIds`), skipping message writes, pruning, `affectedRowCount`, and `appliedSessionIds` while preserving `lockScope: 'session_rows'`.

### `R7.1-02` — Stop Finality, Key Alias Preservation & Recovery Ordering
- `/src/shared/streamingProtocol.ts`, `/src/client/services/chatSessionManager.ts`, `/src/client/services/chatGenerationCoordinator.ts`, `/src/client/components/ChatMessage.tsx`: Added `'user_after_provider_complete'` stopped reason, mapped `user_partial` during `draining` / `transport_complete` (or explicit `afterTransportComplete`), and displayed `'Display stopped after provider response had already finished.'`.
- `/src/server/services/message/ConversationMessageService.ts` & `/src/server/controllers/UserController.ts`: Preserved existing `modelUsed` key-alias suffixes via `mergePreservingModelAlias()` (in-memory) and `modelUsedUpdateSql` `CASE` (SQL), plus SQL `messageFinalityGuardSql` with `COALESCE(..., false)` on every `__dgMeta` sub-predicate.
- `/src/client/hooks/useChatSessions.ts`: Added `recoveryVersionBySessionRef`, optional `mutationVersion` / `expectedVersion` recovery guards, ordered `tracker.markSessionSynced(...)` strictly before clearing recovery snapshots, cleared `stop-save:${generationId}` error banner on `chat_stop` ack, and passed `afterTransportComplete` into `finalizeGenerationRun`.

### `R7.1-03` — Per-Account Diagnostics Isolation
- `/src/shared/persistenceDiagnostics.ts`: Added `DIAGNOSTICS_SCOPE = 'account_instance_local'`, `DEFAULT_LOCAL_DIAG_SCOPE = '__local__'`, `MAX_DIAGNOSTIC_ACCOUNTS = 100`, `MAX_RECENT_DIAGNOSTICS = 25`, and bounded per-account LRU/FIFO buckets.
- `/src/server/controllers/UserController.ts`: Added process-local random HMAC salt (`diagHmacSalt`) and `deriveServerDiagScope(userId)` (`acct_<24hex>`). `GET /user/state/diagnostics` reads strictly from verified JWT `userId` (ignoring query/header/body IDs) and returns `scope: DIAGNOSTICS_SCOPE`. All 6 `PUT /user/state` outcomes record under `diagScope`.
- `/src/client/hooks/useChatSessions.ts`, `/src/client/components/LogoutTransitionModal.tsx`, `/src/client/components/views/AdminDebugView.tsx`: Cleared client diagnostics and `recoveryVersionBySessionRef` on account switch, auth failure, and logout; updated card header to `Persistence Diagnostics (Privacy-Safe · account_instance_local)`.

### `R7.1-04` — Real PostgreSQL Browser Suite
- `/e2e/liveDbRecoveryR7.spec.ts`: Implemented 10 independent `LIVE-R7-PW01`–`PW10` tests targeting real Express + `UserController` + `ConversationMessageService` + PostgreSQL + `/app` + History Archive + controlled `/api/chat` SSE stub + fresh BrowserContext B. `requireDisposableDbUrl()` runs inside `test.beforeAll` (allows `--list` discovery, fails closed on execution without `DATABASE_URL`).

### `R7.1-05` — Model Selection UI Consistency
- `/src/client/services/modelSelectionPolicy.ts`: Added single-source-of-truth `ActiveModelDisplayState`, `formatContextCapacity()`, and `deriveActiveModelDisplayState()`; fixed `pickBestModelForContext()` to allow `rawKeyModels === undefined` (unrestricted key) while keeping explicit allowlists (`[]`, `['OFF:...']`, arrays) fail-closed.
- `/src/client/components/ModelSelector.tsx`, `/src/client/components/ChatWindow.tsx`, `/src/client/pages/DevEngine.tsx`: Adopted `deriveActiveModelDisplayState` with `data-testid="model-selector-label"` and `data-testid="composer-model-chip"`.
- `/src/client/hooks/useModelSettings.ts`: Added `currentModelRef` to eliminate stale closures across rapid A→B→A switching or late catalog refreshes.

### `R7.1-06` — Governance, Legacy Feature Preservation Audit Plan (`LFR-01`–`LFR-10`, Docs Only) & CI Wiring
- Added Feature-Impact Review Rule to `AGENTS.md`.
- Recorded approved `LFR-01`–`LFR-10` planning checkpoint (docs/inventory only — no populated `docs/LEGACY_FEATURE_AUDIT.md`, no legacy feature implementation code) across `IMPLEMENTATION_PLAN.md` Section 39, `docs/TECHNICAL_DEBT.md`, `docs/engineering/AI_STUDIO_WORKFLOW.md`, and `docs/brain/pages/{Project State,Tasks,Decisions}.md`.
- Added 5 new test suites:
  - `src/server/tests/r71Ordering.test.ts` (`ATOM01–ATOM10`, `npm run test:r7-1-ordering`)
  - `src/server/tests/r71PostgresOrdering.test.ts` (`PG-R71-01–05`, incl. 25x repeated `DBR7-03` barrier race, `npm run test:r7-1-pg`, requires `DATABASE_URL`)
  - `src/server/tests/r71StopFinality.test.ts` (`FINAL01–FINAL16`, `npm run test:r7-1-finality`)
  - `src/server/tests/r71DiagnosticsIsolation.test.ts` (`DIAG01–DIAG10`, `npm run test:r7-1-diagnostics`)
  - `src/server/tests/r71ModelConsistency.test.ts` (`MODEL-R7-01–08`, `npm run test:r7-1-model`)
- Wired into `package.json`, `scripts/run-ci-verification.mjs`, and `.github/workflows/ci.yml`.

---

## 3. Environment Parity & Verification Matrix

- **Local AI Studio Snapshot**: `HAS_DOT_GIT=false`, Node `v22.24.0`, npm `10.9.9`; no local PostgreSQL (`DATABASE_URL`, `psql`, Docker/Podman absent); `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; sentinel `src/server/tests/agentActivityPersistence.test.ts` preserved (`sha256: f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Verification**: Run results are recorded honestly in the task handoff summary (`PASS` / `FAIL` / `BLOCKED` / `NOT EXECUTED`). Real PostgreSQL suites (`test:persistence-integration`, `test:pg-locks`, `test:r7-pg`, `test:r7-1-pg`, `LIVE-DB-PW01–10`, `LIVE-R7-PW01–10`) are **`BLOCKED`** locally and wired into hosted CI `persistence-integration`.
- **Pending Owner Gates**: Independent review, hosted GitHub Actions CI (`verify` + `persistence-integration`), real PostgreSQL concurrency verification, and production Stop consistency retest.
