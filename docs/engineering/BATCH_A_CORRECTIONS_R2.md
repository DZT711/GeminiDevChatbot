# DevGenie — Post-P01-A-02 Batch A Independent Review Corrections — Round 2 (`R2-01`–`R2-12`)

- **Repository**: `DZT711/GeminiDevChatbot`
- **Reviewed Baseline**: `a161eeaa27e2e33b80524ddcfe601a3ae8ce74af`
- **Hosted CI Run (Baseline)**: `50776179583` — main `verify` job `156690769963` **SUCCESS**; `persistence-integration` job `156690770244` **FAILED** at `DB01` (`404 !== 200`, `src/server/tests/batchAPersistenceIntegration.test.ts:253`).
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW, HOSTED CI, POSTGRESQL VERIFICATION AND PRODUCTION RETEST PENDING`**
- **Scope Preserved**: `P01-A-01` and `P01-A-02` remain **OWNER ACCEPTED**. Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` remain paused and unstarted. `package-lock.json` and sentinel `src/server/tests/agentActivityPersistence.test.ts` (`sha256: f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`) remain untouched.

---

## 1. Correction Checklist (`R2-01`–`R2-12`)

| ID | Summary | Root Cause / Action | Verification |
|---|---|---|---|
| **R2-01** | PostgreSQL CI router mount `404` at `DB01` | `batchAPersistenceIntegration.test.ts:220` mounted `app.use('/api/user', userRouter)` while `UserController` defines `/user/state`, yielding `/api/user/user/state`. Added shared `mountUserController(app)` (`app.use('/api', router)`) and exported `USER_STATE_ROUTE` / `USER_KEYS_ROUTE`. | `ROUTE-01` **PASS** (non-DB Express check) + `DB01` wired in CI |
| **R2-02** | Startup migration race & nondeterministic ordering | `src/server/db/index.ts` fired non-blocking `runDatabaseMigrations(pool)` at module import time. Added test-only `DEVGENIE_SKIP_AUTO_MIGRATIONS=true` guard (production unchanged). Added `chk_interaction_response_compatibility` parity in test schema and `sortMessagesDeterministically` (`createdAt` asc, role tie-break `user < system < tool < model`, lexical `id`). | `ORDER-01` **PASS** + `DB20` wired in CI |
| **R2-03** | Hardcoded `/18 suites` denominator | Replaced combined `run()` groups and hardcoded `/18 suites` with 20 independent `DB01–DB20` cases, `EDIT01–EDIT03`, `KEY-DB01–KEY-DB10`, and `DB-FRESH-PROC`, reporting exact dynamic `registered / executed / passed / failed / blocked / skipped` counts. | Code updated; DB execution **BLOCKED locally** |
| **R2-04 / R2-05** | Edit persistence (`R1-F`, `2+3 → 2+4`) | `handleEditMessage`, `handleRevertMessage`, and `handleRegenerateMessage` read closure `messages` and ignored `persistSessionSnapshot(...)` return value. Switched to synchronous `messagesRef`, enforced strict ack checking before invoking `handleSubmit`, kept edits visible with honest error notice on failure, and fixed `ChatGenerationCoordinator.finalize` so superseded runs can never emit `shouldPersist: true`. | `EDIT01–EDIT12` (coordinator/queue) **PASS**; DB-backed `EDIT01–EDIT03` wired in CI |
| **R2-06** | Truthful server acknowledgements & post-commit revision | `PUT /api/user/state` previously returned `{ success: true }` even on skipped/stale sessions and mutated `userStateRevisions` inside `db.transaction`. Now returns `{ success, acceptedWrite, staleIgnored, noOp, partial, revision, appliedSessionIds, staleSessionIds, skippedSessionCount }`, updates `userStateRevisions` strictly **after** transaction commit, and checks `targetSessionIds` in `createSerializedStateSyncQueue`. | `ACK-01–ACK-03` **PASS** + `DB08`/`DB09`/`DB19` wired in CI |
| **R2-07** | Partial/keepalive metadata merge | Added `mergePersistedMessageMeta` using explicit field presence (never truthiness), honoring `false`, `0`, `[]`, explicit `null`, and `clearMetaFields`, stripping `thinkingContent`, and guaranteeing a single `__dgMeta: 1` envelope. | `META01–META10` **PASS** + `DB11`/`DB16`/`DB17` wired in CI |
| **R2-08** | Ordering, late-hydration guard, fresh process hydration | Added `sortMessagesDeterministically`, guarded `fetchUserAndState` against overwriting newer local sessions or newly saved keys, and added `DB-FRESH-PROC` spawning a separate `tsx` process with a fresh in-memory `userStateRevisions` Map. | `ORDER-01` **PASS**; `DB-FRESH-PROC` wired in CI |
| **R2-09** | Deterministic stop regressions | Added `STOP01–STOP05` covering exact prefix freeze, before-text placeholder, draining stop freeze, session A/B isolation, and follow-up run superseding old run. | `STOP01–STOP05` **PASS** |
| **R2-10** | Real-backend browser suite | Added `playwright.db.config.ts` and `e2e/liveDbPersistence.spec.ts` (`LIVE-DB-PW01–LIVE-DB-PW10`) hitting real React + real Express + real `UserController` + real disposable PostgreSQL without intercepting `/api/user/state` or `/api/user/keys`. Wired into CI `persistence-integration` job. | **BLOCKED locally** (no PostgreSQL); wired in CI |
| **R2-11** | Stuck `"SAVING GOOGLE CREDENTIAL..."` | `KeysView` previously held `isSubmittingKey = true` across un-timed `syncUserStateImmediate` (shared with chat streaming queue), un-timed `verifyKeyById`, and a second stale-closure `syncUserStateImmediate` with no cancel or catch. Replaced with `createCredentialRegistrationController` (`idle/validating/saving/saved/verifying/verified/verification_pending/verification_failed/save_failed/cancelled/save_status_unknown`), bounded timeouts (`15s` persist, `10s` verify, `15s` discovery), `Cancel Save` button, strict save-before-verify decoupling, lost-ack reconciliation via `GET /api/user/keys`, and dedicated `GET/POST/PATCH/DELETE /api/user/keys` endpoints. | `KEY01–KEY24` (`20/20` suites) **PASS** + `KEY-PW01–KEY-PW08` (`8/8`) **PASS** |
| **R2-12** | Credential security & masked hydration | `GET /api/user/state` and `GET /api/user/keys` return safe masked metadata only (`hasKey`, `maskedKey`, `lastFour`, never plaintext or `enc::` ciphertext). Missing `ENCRYPTION_MASTER_KEY` fails closed with `503 ENCRYPTION_UNAVAILABLE`. Cross-user key ID collisions return `409 KEY_ID_CONFLICT` without leaking ownership. Routine session `PUT /api/user/state` omits `apiKeys`, and legacy masked keys never overwrite ciphertext. `KeysView` clears plaintext input immediately on save, disables reveal on masked-only keys, and routes `Remove` to `DELETE /api/user/keys/:id`. | `KEY01–KEY24`, `KEY-PW08` **PASS**; `KEY-DB01–KEY-DB10` wired in CI |

---

## 2. Unconfirmed Production Hypotheses (Documented Honestly)

- **Exact Production `R1-F` Cause (Partially Unconfirmed)**: While ignoring `persistSessionSnapshot(...)` return values and stale `messages` closure reads were confirmed in code and fixed, an unacknowledged/stale `PUT` race on session `session-1797848354595` in production before R2 deployment cannot be ruled out without live production DB verification after redeploy.
- **`DGA56` & Gemini 3.8 Flash Formulating State**: Remains under observation for live production retest once Round 2 is synced and deployed; no speculative model-routing rewrite was performed in Round 2.

---

## 3. Existing Test Adjustments Log

1. **`src/server/tests/p01PostA02Regressions.test.ts`** (Group B `KeysView` contract): Updated assertion from legacy `syncUserStateImmediate` coupling to verify `createCredentialRegistrationController` + `/api/user/keys` + `persistKey:` ordered before `verifyKey:`.
2. **`e2e/postA02Regressions.spec.ts`** (`setupStatefulBackend`): Added `/api/user/keys` (`GET`, `POST`, `PATCH`, `DELETE`) route handlers respecting `putDelayMs` and returning masked records, plus truthful ack fields on `PUT /api/user/state`, so Scenario B exercises the real R2-11 credential path.
3. **`playwright.config.ts`**: Added `testIgnore: '**/liveDbPersistence.spec.ts'` so default mocked CI Playwright runs independently from the real-DB browser suite (`playwright.db.config.ts`).
4. **`src/server/tests/batchAR2.test.ts`**: Aligned `STOP04` with the existing `R58.1-c` contract (`STOPPED_BEFORE_TEXT_MESSAGE` with `stoppedReason: 'interrupted'` and `generationPhase: 'interrupted'`) and `EDIT07`/`STOP05` with `ChatGenerationCoordinator.finalize` returning `null` or `{ alreadyFinalized: true, shouldPersist: false }`.

---

## 4. Verification Matrix (Honest Status Classification)

| Check | Status | Notes |
|---|---|---|
| `npm run bootstrap:skills` / `verify:skills` / `verify:portability` | **PASS** | 9 skills, 18 reproducible assets, 11/11 exclusions, snapshot mode (`HAS_DOT_GIT=false`) |
| `npm run typecheck` | **PASS** | 0 errors |
| `npm run verify:ci` (all unit/security/sandbox/R09–R58/R2/credential/streaming suites + sentinel build + build-security + bundle + serverless smoke) | **PASS** | Includes `test:batch-a-r2` (`17/17`), `test:credential-registration` (`20/20`), `test:streaming-integration` (`7/7`), 123 dist files scanned (0 leaks) |
| `npx playwright test e2e/credentialRegistration.spec.ts --reporter=list` (`KEY-PW01–KEY-PW08`) | **PASS** | `8/8` passed in `22.3s` (secret-safe, trace/screenshot off, mocked backend) |
| `npx playwright test e2e/batchACorrectionsR1.spec.ts e2e/batchAStreamingReliability.spec.ts e2e/postA02Regressions.spec.ts --reporter=list` | **PASS** | `37/37` passed in `2.3m` (mocked backend; total `45/45` mocked browser tests) |
| `node scripts/report-npm-audit.mjs` | **PASS (informational)** | `32` historical lockfile advisories unchanged (`TD-07`; no `npm audit fix --force`) |
| Sentinel `src/server/tests/agentActivityPersistence.test.ts` SHA-256 | **PASS** | Unchanged: `f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809` |
| `npm run test:persistence-integration` (`DB01–DB20`, `EDIT01–EDIT03`, `KEY-DB01–KEY-DB10`, `DB-FRESH-PROC`) | **BLOCKED (local)** | No local PostgreSQL / Docker / `DATABASE_URL`; wired into CI `persistence-integration` job |
| `npm run test:persistence-browser` (`LIVE-DB-PW01–LIVE-DB-PW10`) | **BLOCKED (local)** | Requires disposable PostgreSQL `DATABASE_URL`; wired into CI `persistence-integration` job |
| Hosted GitHub Actions CI run | **NOT EXECUTED** | `HAS_DOT_GIT=false` (AI Studio snapshot; owner pushes manually) |
| Live production TinyFish retest & non-superuser RLS check | **NOT EXECUTED** | Pending owner deploy & independent review |

---

## 5. Environment Parity & Pending Owner / Notion Sync Delta

- Local snapshot: `Node v22.24.0`, `npm 10.9.9`, `HAS_DOT_GIT=false`, `DATABASE_URL` unset, `E2B_API_KEY` unset, no `psql`/`postgres`/`docker`.
- **Notion / Owner Sync Delta (Not Mutated by Agent)**: Record Round 2 (`R2-01`–`R2-12`), hosted CI `50776179583` failure at `DB01` (`404`), credential registration fix (`POST /api/user/keys` + masked hydration), deferred Batch B (`R57`/`R59`/`R60`), and owner-observed Gemini free test model priority order.
