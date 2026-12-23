# DevGenie — Post-P01-A-02 Emergency Corrections R7 (`R7-01`–`R7-09`)

- **Date**: `2026-12-23`
- **Repository**: `https://github.com/DZT711/GeminiDevChatbot`
- **Reviewed Baseline**: `d384b0fa7e0b4b0cd773b448b3bb0319b9ddba04` (hosted GitHub Actions **`51301431403`**, status `SUCCESS`)
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI, REAL POSTGRESQL CONCURRENCY VERIFICATION AND PRODUCTION RETEST PENDING`**
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, and `P01-B-01` runtime implementation remain paused. Zero DB schema migrations, zero dependency/lockfile changes, zero Git push/deploy, zero production DB/credential/LLM access, and zero external Notion mutations. `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`.

---

## 1. Confirmed Incidents: Root Causes vs Hypotheses

| Incident | Observed Production Symptom | Confirmed Code Root Cause | Hypothesis / Unproven Live Factor |
|---|---|---|---|
| **Incident A** | `PUT /api/user/state` `DB_LOCK_TIMEOUT` (`SQLSTATE 55P03`) on `SELECT ... FROM users WHERE id = $1 FOR NO KEY UPDATE` (15 records in Supabase PG logs) | Every partial session/preference write acquired a user-wide `users` row lock (`FOR NO KEY UPDATE`), serializing unrelated writes from the same user and amplifying contention while also doing sequential per-session message reads. | The **specific external blocking PID/transaction** in live Supabase PG logs was not directly captured via `pg_stat_activity`. Do not attribute the 15 timeouts to a single unproven blocking query until verified live. |
| **Incident B** | Edit persistence failure (`13+9 -> 13+10`, answer `22 -> 23`) with premature UI truncation and double error toast (`"Edit saved locally only..."` + `"Edit could not be saved to server."`) | `handleEditMessage` mutated/truncated UI before awaiting server ack and emitted both `setValidationStatus` and `addNotification` for the same failure without a recoverable edit draft or per-session lock. | Whether the underlying HTTP call timed out via Incident A lock contention or another transient error requires live retest. |
| **Incident C** | Regenerate cleared existing assistant answer before server save succeeded and showed double error toast | `handleRegenerateMessage` lacked a per-session in-flight lock and cleared the committed assistant turn before `persistSessionSnapshot` succeeded. | Same live transport caveat as Incident B. |
| **Incident D** | Stop persistence divergence (300-sentence response): UI showed ~140 sentences + `STOPPED` badge, PG held 300 sentences with no `stopped` metadata in `attachments` | Race between client `PUT /api/user/state` saving `stopped: true` and server `AgentIntegrationService` -> `ConversationMessageService.saveMessage(..., attachments: [])` overwriting content and wiping `__dgMeta: 1` metadata; `AgentIntegrationService` did not re-check cancellation right before saving. | Exact production interleaving timing not replayed against live Supabase. |
| **Incident E** | Over-sized immediate persistence (`persistSessionSnapshot`, `flushUserState`, `handleSubmit`, `deleteSession`, keepalive) | Client paths sent the full `sessions` array plus unrelated `preferences`/`customSkills` on targeted single-session or delete operations. | Exact live production account payload size before R7 not queried. |

---

## 2. Persistence Ownership Matrix

| Resource / Lifecycle Event | Primary Writer | Lock Scope (`UserController.ts`) | Contract |
|---|---|---|---|
| Preference-only partial update | `PUT /api/user/state` (`partial: true`, no sessions/skills/keys/deletes) | `'none'` (no `users` row lock) | Omits `sessions`, `customSkills`, `apiKeys` |
| Single-session chat submit / edit / revert / regenerate / stop / autosave | `PUT /api/user/state` (`partial: true`, `sessions: [target]`) | `'session_rows'` (sorted `.orderBy(sessions.id).for('no key update')`, no `users` lock) | Skips cross-session stale `clientRevision` rejection; rejects intra-session stale/conflict safely |
| Session delete (`devgenie:session-deleted`) | `PUT /api/user/state` (`partial: true`, `authoritativeDelete: true`, `deletedSessionIds: [id]`) or `DELETE /api/user/sessions/:id` | `'user_row'` (`users FOR NO KEY UPDATE`) | Sends **no** `sessions` array |
| Unload keepalive | `buildKeepaliveSessionsPayload(..., dirtySessionIds)` (`partial: true`, `operationType: 'unload'`) | `'session_rows'` (or `'none'` if empty) | Filtered strictly to dirty session IDs |
| Full sync / credential / mixed writes | `PUT /api/user/state` | `'user_row'` (`users FOR NO KEY UPDATE`) | Preserves `batchAR3.test.ts` & `DB09` contracts |
| API keys CRUD | Dedicated `/api/user/keys` (`R2-11` / `R3-01`) | Unchanged (`POST` commits key before separate activation tx) | Routine state PUTs omit `apiKeys` |
| Server-side stream save | `AgentIntegrationService` -> `ConversationMessageService.saveMessage` | SQL row-level `ON CONFLICT (id) DO UPDATE ... WHERE` guard | Re-checks `!activeExecution.cancelled && !abortController.signal.aborted`; never overwrites durable `stopped` turn or clears non-empty `attachments` |

---

## 3. Locking Before vs After (`Incident A`)

- **Before**: Every `PUT /api/user/state` (including single-session autosaves and preference updates) ran `SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE`, serializing all writes for that user behind one row lock, and queried `messages` sequentially per session inside the transaction.
- **After**:
  - `isPreferenceOnlyPartialWrite`: `lockScope: 'none'` (no `users` row lock).
  - `isSessionOnlyPartialWrite`: `lockScope: 'session_rows'` (locks **only** existing target session rows in deterministic ascending `sessions.id` order via `.for('no key update')`, zero `users` lock, skips global `parsedClientRevision < currentRevision` rejection so concurrent writes to distinct sessions proceed cleanly).
  - Full-sync, explicit delete, credential, and mixed writes: retain `users FOR NO KEY UPDATE` (preserving `LOCK01–LOCK08`, `batchAR3.test.ts`, and `DB09`).
  - Session ownership checks skip already-known IDs and message reads are batched via `inArray(messages.sessionId, msgReadSessionIds)`.

---

## 4. Durable Stop Finality (`Incident D`)

- Shared helper `evaluateGenerationFinality()` and `hasDurableStoppedFlag()` in `src/shared/persistenceDiagnostics.ts`.
- `ConversationMessageService.saveMessage()`:
  - In-memory cache enforces `evaluateGenerationFinality()` and preserves existing `__dgMeta: 1` metadata when incoming `attachments` is omitted or empty.
  - SQL `ON CONFLICT (id) DO UPDATE` enforces `notStoppedGuardSql` (`messages.session_id = excluded.session_id AND NOT EXISTS (... __dgMeta='1' AND (stopped='true' OR generationPhase='stopped'))`) and `attachmentsUpdateSql` (preserves non-empty `messages.attachments` when `excluded.attachments` is `[]`).
- `AgentIntegrationService.ts`: re-checks `!activeExecution.cancelled && !abortController.signal.aborted` immediately before `saveMessage()` and before emitting `message_saved`.
- `UserController.ts`: enforces `evaluateGenerationFinality()` before message upserts.

---

## 5. Minimal Incremental Payload Examples (`Incident E`)

- **Single-session submit / edit / revert / regenerate / stop** (`persistSessionSnapshot` / `handleSubmit`):
  ```json
  { "partial": true, "operationType": "edit", "sessions": [{ "id": "s-1", "messages": ["..."] }], "authoritativeMessages": true }
  ```
- **Session delete**:
  ```json
  { "partial": true, "operationType": "session_delete", "deletedSessionIds": ["s-1"], "authoritativeDelete": true }
  ```
- **Preference-only autosave**:
  ```json
  { "partial": true, "operationType": "preference_update", "preferences": { "theme": "dark" } }
  ```
- **Unload keepalive** (`flushWithKeepalive` — server infers `operationType: 'unload'` from `keepalive: true`, preserving `R43.5` exact keys):
  ```json
  { "partial": true, "keepalive": true, "sessions": ["...only dirty sessions..."] }
  ```

---

## 6. Synthetic Fixture Payload Benchmark (`R7-07` — Measured via `npm run test:r7-incremental`)

Measured locally on Node `v22.24.0` using synthetic Vietnamese/Unicode/Markdown/stopped message fixtures (not live production accounts):

| Fixture | Before (Full Bytes) | After (1-Session Bytes) | Reduction | Target Msgs |
|---|---:|---:|---:|---:|
| `SMALL (1x10)` | `2,227` | `2,162` | `2.9%` | `10` |
| `MEDIUM (20x50)` | `179,791` | `9,071` | `95.0%` | `50` |
| `LARGE (100x50)` | `902,519` | `9,071` | `99.0%` | `50` |
| `XLARGE (500x50)` | `4,557,439` | `9,174` | `99.8%` | `50` |

---

## 7. Privacy-Safe Diagnostics & Production Verification Runbook (`R7-08`)

- **Shared module**: `src/shared/persistenceDiagnostics.ts` (bounded 25-entry ring buffer, strips prompts/secrets/SQL params, distinguishes `measured` vs `estimated` vs `unavailable`).
- **Server endpoint**: authenticated `GET /api/user/state/diagnostics`.
- **Response timings**: `PUT /api/user/state` returns sanitized `timingsMs` (`lockAcquisitionMs`, `ownershipValidationMs`, `sessionReadMs`, `messageReadMs`, `sessionWriteMs`, `messageWriteMs`, `transactionDurationMs`, `totalMs`), forwarded by `createSerializedStateSyncQueue` into `useChatSessions.ts` and displayed read-only in `AdminDebugView.tsx` (`PersistenceDiagnosticsCard`).
- **Production retest runbook (manual owner execution after push + CI + deploy)**:
  1. Verify hosted CI `verify` and `persistence-integration` (incl. `LOCK01–08`, `DBR7-01–10`, `LIVE-DB-PW01–10`, `LIVE-R7-PW01–10`) pass.
  2. Following `docs/engineering/AI_STUDIO_WORKFLOW.md` Section 7 (one owner-approved free Google Flash Lite key), retest Incidents A–E:
     - Concurrent edits across two open tabs/sessions -> confirm `lockScope: 'session_rows'` and zero `55P03` errors.
     - Edit `13+9 -> 13+10` and reload -> confirm `13+10 -> 23` persisted; simulate failure -> confirm no premature truncation and exactly one error toast.
     - Regenerate -> confirm previous answer stays visible until save ACK; simulate failure -> confirm preserved answer and one toast.
     - Stop a long streaming reply -> confirm UI text, `STOPPED` badge, and reloaded PG content match identically.
     - Check network payload bytes for single-session submit/edit/delete -> confirm single session or `deletedSessionIds` only.
  3. If any `55P03` recurs in Supabase PG, capture live `pg_stat_activity` + `pg_locks` during the wait window before attributing a blocking query.

---

## 8. Notion Sync Delta (Local Brain Only — No External Writes)

- No external Notion API mutations were performed.
- Local Brain delta recorded in `docs/brain/pages/{Project State,Tasks,Decisions}.md`, `IMPLEMENTATION_PLAN.md` Sections 37–38 (incl. `P01-B-01` future architecture A–I, docs only), `docs/TECHNICAL_DEBT.md`, and `docs/engineering/AI_STUDIO_WORKFLOW.md` Section 7 (owner-approved API key testing policy).
