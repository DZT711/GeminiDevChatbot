# DevGenie — Post-P01-A-02 Batch A Independent Review Corrections (Round 1)

- **Scope**: `R54.1–R54.4`, `R55.1`, `R56.1–R56.3`, `R58.1–R58.2`
- **Reviewed Baseline Commit**: `42121eac498eeea5bff8f3a0eb246e2786173910`
- **Baseline Hosted CI**: `50626960552` (`SUCCESS` — Batch A `30/30`, Playwright `23/23`; mocked E2E only)
- **Previous Verified R53 Baseline**: `34ef19aa156249c92ede3bd0f3c3b44d5b875de7` (CI `50621423227`)
- **Owner-Accepted Milestones**: `P01-A-01`, `P01-A-02`
- **Paused / Out of Scope**: Batch B (`R57`, `R59`, `R60` — docs only), `P01-A-03`–`P12`
- **Local Environment Snapshot**: `Node v22.24.0`, `npm 10.9.9`, `HAS_DOT_GIT=false`, `PSQL=false`, `POSTGRES=false`, `DOCKER=false`, `DATABASE_URL_SET=false`
- **Sentinel Check**: `src/server/tests/agentActivityPersistence.test.ts` — `sha256: f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809` (UNMODIFIED)

---

## Correction Checklist & Root Cause Matrix

| ID | Summary | Confirmed Root Cause vs Hypothesis | Files Changed | Status | Known Limitations |
| --- | --- | --- | --- | --- | --- |
| `R54.1` | Adaptive reveal smoothness & no final `flushAll()` | **Confirmed**: `useChatSessions.ts` called `revealCtrl.flushAll()` and deleted the controller on transport finish. `adaptiveReveal.ts` joined the full grapheme array every frame (O(n)), re-segmented full text on boundary marks, and rescanned entire `displayedText` for code fences every step. | `src/shared/adaptiveReveal.ts`, `src/client/hooks/useChatSessions.ts`, `src/client/services/chatGenerationCoordinator.ts`, `src/shared/streamingProtocol.ts` | PASS (Local) | rAF timing varies under extreme CPU throttling; bounded safety drain timer (~1000ms) guarantees persistence completion. |
| `R54.2` | Bounded incremental fade-in for newly revealed text | **Confirmed**: `ChatMessage.tsx` wrapped the entire `tailBlock` in a single static `.stream-reveal-tail` container that only animated once on mount. | `src/client/components/ChatMessage.tsx`, `src/client/index.css`, `src/shared/adaptiveReveal.ts` | PASS (Local) | Plain prose uses O(1) settled text + keyed `.stream-reveal-delta` span; structured markdown uses `.stream-reveal-structured` opacity fade. Disabled under `prefers-reduced-motion`. |
| `R54.3` | Real backend SSE streaming integration test | **Confirmed** + **Production Bug Caught**: `p01ReviewR54BatchA.test.ts` #30 used a synthetic route. New real `ChatController` integration suite caught `AgentIntegrationService.ts:1095` silently swallowing mid-stream upstream `503` errors after partial text and emitting a false `event: end`. | `src/server/tests/batchAStreamingIntegration.test.ts`, `src/server/services/agentIntegration/AgentIntegrationService.ts`, `package.json`, `scripts/run-ci-verification.mjs`, `.github/workflows/ci.yml` | PASS (Local, 7/7) | Uses deterministic barrier-synchronized stub via `di.llmService.getClient` — zero live Gemini calls. |
| `R54.4` | Unexpected EOF classified as `interrupted` | **Confirmed**: `geminiService.ts` never tracked `onDone` (`event: end` / `[DONE]`), returning `accumulatedText` as normal success on premature EOF. | `src/client/services/geminiService.ts`, `src/shared/streamingProtocol.ts`, `src/client/services/chatGenerationCoordinator.ts`, `src/client/hooks/useChatSessions.ts`, `src/client/components/ChatMessage.tsx` | PASS (Local) | Distinguishes `unexpected_eof`, `invalid_terminal`, provider error, abort, and timeout without auto-retry. |
| `R55.1` | Session switching during draining & stale `finally` safety | **Confirmed**: `useChatSessions.ts` overwrote synchronous `sessionsRef.current` updates on unrelated renders; `AgentPanel.tsx` cleared `abortControllerRef.current` unconditionally; draining state was lost immediately on transport complete. | `src/client/hooks/useChatSessions.ts`, `src/client/components/workspace/AgentPanel.tsx`, `src/client/services/chatGenerationCoordinator.ts` | PASS (Local) | Multi-tab concurrent edits remain bounded by single-process revision map until durable `users.state_revision` migration is executed. |
| `R56.1` | Edit & version persistence (`DGA56`, `DG53-F`) | **Confirmed**: Unserialized `PUT /api/user/state` calls + stale debounced closure + unawaited edit persistence before `handleSubmit` allowed earlier `[2+3, 5]` PUTs to race against `[2+4]` / error snapshots. | `src/client/hooks/useChatSessions.ts`, `src/client/services/chatGenerationCoordinator.ts`, `src/server/controllers/UserController.ts` | PASS (Local) | Legacy stored `editHistory` remains `string[]` compatible alongside `MessageEditVersion` metadata. |
| `R56.2` | Revision durability, `staleIgnored` ack, partial/keepalive safety, cross-session guard | **Confirmed**: `UserController.ts` used process-local `userStateRevisions` Map, deleted missing sessions on partial/keepalive writes, let higher `clientRevision` overwrite newer `updatedAt`, overwrote omitted `attachments`/`imageUrl`/`videoUrl`, lacked `sessionId`/`userId` collision guard on `messages` upsert, and omitted user/session predicates on deletes. Client ignored `staleIgnored: true` and advanced `syncedRevisionRef`. | `src/server/controllers/UserController.ts`, `src/client/services/chatGenerationCoordinator.ts`, `src/client/hooks/useChatSessions.ts`, `src/client/services/storageService.ts` | PASS (Unit/Mocked) / DB01–DB20 CI Pending | Durable cross-instance `users.state_revision` requires additive schema migration (proposal below, NOT executed). Transactional `FOR UPDATE` row lock serializes concurrent PostgreSQL writes. |
| `R56.3` | Zero raw `thinkingContent` persisted/returned & `__dgMeta` validation | **Confirmed**: `streamingProtocol.ts`, `UserController.ts`, `chatGenerationCoordinator.ts`, and `useChatSessions.ts` encoded/persisted/returned raw `thinkingContent` in `__dgMeta: 1`. `ChatMessage.tsx` hid `ThinkingProcessDrawer` on historical messages when `thinkingContent` was absent. | `src/shared/streamingProtocol.ts`, `src/server/controllers/UserController.ts`, `src/client/services/chatGenerationCoordinator.ts`, `src/client/hooks/useChatSessions.ts`, `src/client/components/ChatMessage.tsx`, `src/server/tests/p01ReviewR39R45.test.ts`, `src/server/tests/p01ReviewR54BatchA.test.ts` | PASS (Local) | Live ephemeral reasoning stays in-memory only during active turn; numeric `thoughtDurationSeconds` persists and renders cleanly. |
| `R58.1` | Stopped/partial persistence across reload (`DGA54`) | **Confirmed**: Unawaited `savedAfterUser` PUT + unserialized Stop PUT + debounced stale closure + ignored `staleIgnored` + `sessionsRef` render overwrite could leave only user prompt on reload. | `src/client/hooks/useChatSessions.ts`, `src/client/services/chatGenerationCoordinator.ts`, `src/client/services/storageService.ts`, `src/server/controllers/UserController.ts` | PASS (Unit/Mocked) / DB & Prod Retest Pending | Local `sessionStorage` recovery (`devgenie_recovery_v1:*`) is secret/thinking-free, user+session scoped, cleared on acknowledged server save and logout. |
| `R58.2` | Real PostgreSQL persistence integration suite & CI job | **Confirmed**: No automated PostgreSQL integration suite existed in repo or `.github/workflows/ci.yml`. | `src/server/tests/batchAPersistenceIntegration.test.ts`, `.github/workflows/ci.yml`, `package.json` | BLOCKED (Local) / CI Job Wired | Local execution blocked (`psql`/`postgres`/`docker`/`DATABASE_URL` unavailable). Runs in dedicated `persistence-integration` CI job (`postgres:16-alpine`). Validates API/SQL semantics; non-superuser RLS verification remains separate. |

---

## Existing Test Adjustments (Part 18 — Test Integrity)

- `src/server/tests/p01ReviewR39R45.test.ts`:
  - `R43.1` and `R43.3`: previously updated in Batch A for `R56/DG53-E` and `R56/DG53-B`; aligned with Round 1.
  - `R43.2`: updated assertion from `assistant?.thinkingContent === 'Plan outline'` to `assistant?.thinkingContent === undefined` (`R56.3` privacy boundary).
  - `R43.5`: updated keepalive payload key assertion from `['sessions']` to `['keepalive', 'partial', 'sessions']` verifying explicit `partial: true` and `keepalive: true` (`R56.2`).
- `src/server/tests/p01ReviewR54BatchA.test.ts`:
  - Test #21: updated assertion from `decoded.thinkingContent === 'Checked arithmetic'` to `decoded.thinkingContent === undefined` while verifying `thoughtDurationSeconds`, `editHistory`, `activeVersionIndex`, `stopped`, `stoppedReason`, `error`, and `errorStatus` round-trip (`R56.3`).
- `e2e/postA02Regressions.spec.ts`:
  - Updated mocked SSE helpers (`__e2eCloseStream` and `chatMode === 'stream-normal'`) to emit `event: end\ndata: {}\n\n` before closing, matching the real `ChatController` protocol required by `R54.4`.

---

## Verification Matrix (Local Snapshot `HAS_DOT_GIT=false`, `Node v22.24.0`, `npm 10.9.9`)

- `bootstrap:skills` / `verify:skills` / `verify:portability`: **PASS** (`9` skills, `18` assets, `downloaded=0, repaired=0, preserved=18`, `42` tracked sources, `11/11` private exclusions).
- `typecheck` / `lint`: **PASS** (`0` errors).
- `test:batch-a-corrections`: **PASS (`18/18`)** *(LOCAL UNIT/MOCKED)*.
- `test:review-r39-r45`: **PASS (`16/16`)** *(LOCAL UNIT)*.
- `test:review-r54-batch-a`: **PASS (`30/30`)** *(LOCAL UNIT + SYNTHETIC SSE)*.
- `test:streaming-integration`: **PASS (`7/7`)** *(REAL `ChatController` + `AgentIntegrationService` + BARRIER-SYNCED STUB LLM)*.
- `verify:ci` (`test:unit`, `test:security`, `test:sandbox-security`, `test:regressions`, `test:review-r39-r45`, `test:review-r46-r48`, `test:review-r49-r52`, `test:review-r53`, `test:review-r54-batch-a`, `test:batch-a-corrections`, `test:streaming-integration`, sentinel `build`, `test:build-security --require-sentinels`, `verify:bundle`, `verify:serverless-smoke`): **PASS**.
- `npx playwright test --reporter=list`: **PASS (`37/37` across final runs — `23/23` existing + `14/14` new `PW01–PW14`)** *(SYNTHETIC MOCKED BACKEND)*.
- `node scripts/report-npm-audit.mjs`: **BASELINE (`32` advisories: `4` critical, `11` high, `12` moderate, `5` low — TD-07)**.
- `test:persistence-integration` (`DB01–DB20`): **BLOCKED LOCALLY** (`DATABASE_URL`, `psql`, `postgres`, `docker` absent); **WIRED** in `.github/workflows/ci.yml` (`postgres:16-alpine`).
- Hosted GitHub Actions CI & live production TinyFish retest (`DGA54`, `DGA56`, `DG53-F`, `DG53-B`): **NOT EXECUTED / PENDING PUSH & DEPLOY**.
- Sentinel untouched: `src/server/tests/agentActivityPersistence.test.ts` (`sha256: f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).

---

## `find-skills` Coverage Gap Assessment

- Current 9 pinned engineering skills cover debugging, TDD, completion verification, CI hardening/efficiency, Playwright testing, frontend design, and code review.
- **Unfilled Gaps (no unreviewed third-party skills auto-installed)**: PostgreSQL transactional/RLS integration testing, React concurrent state synchronization, SSE streaming reliability, browser recovery storage hygiene, React render performance profiling, and Unicode grapheme segmentation.

---

## Non-Executed Additive Schema Migration Proposal (Future Review Only — DO NOT RUN)

To eliminate the remaining process-local `userStateRevisions` Map limitation across serverless instances and remove the `__dgMeta: 1` envelope overload inside `messages.attachments`:

```sql
-- PROPOSAL ONLY — NOT EXECUTED IN BATCH A R1
-- 1. Durable per-user monotonic revision column
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS state_revision bigint NOT NULL DEFAULT 0;

-- 2. Structured message metadata column (keeps attachments purely for user files)
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
```

**Backward-Compatible Rollout Plan**:
1. Deploy additive DDL (`DEFAULT 0` / `DEFAULT '{}'::jsonb` — zero locking rewrite on modern PostgreSQL).
2. Dual-write `messages.metadata` while continuing to strip legacy `__dgMeta: 1` and raw `thinkingContent` on read/write.
3. Switch `UserController` revision check from in-memory `Map` to `UPDATE users SET state_revision = GREATEST(state_revision, $1) WHERE id = $2 RETURNING state_revision` inside the existing `FOR UPDATE` transaction.
4. Backfill `messages.metadata` from validated legacy `__dgMeta: 1` rows (explicitly omitting `thinkingContent`).
5. **Rollback**: Application falls back to reading `__dgMeta: 1` seamlessly; additive columns are harmless and remain intact without destructive drops.

---

## Production Incident Investigation Notes (`DGA54`, `DGA56`, `DG53-F`, `DG53-B`)

- **Do NOT modify or delete production TinyFish sessions (`DGA54`, `DGA56`, `DG53-F`, `DG53-B`).**
- Production retest remains **PENDING** after owner pushes changes, hosted CI (including PostgreSQL job) passes, and Vercel deploys.
