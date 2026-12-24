# Post-P01-A-02 `R7.2` Final CI & Real E2E Corrections Report (`R7.2-01`–`R7.2-04`)

- **Date**: 2026-12-24
- **Reviewed Baseline Commit**: `5b684c437b04bded488fe0144032b5e76ccc9d0e`
- **Hosted GitHub Actions Run**: `51324560575`
  - Verification job `158556016773`: **`SUCCESS`** (Typecheck, security regressions, sentinel build, bundle verification, mocked Playwright `67/67`, PG persistence integration, PG lock contention, R7 PG concurrency `10/10`, `DBR7-03` repeated barrier race `25/25`, R7.1 PG checks `5/5`, per-account diagnostics isolation)
  - PostgreSQL integration job `158556017311`: **`FAILURE`** — real PG browser suite **`17/20`** (`LIVE-R7-PW01`, `LIVE-R7-PW02`, `LIVE-R7-PW08` failed waiting for assistant response text)
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND HOSTED POSTGRESQL BROWSER VERIFICATION PENDING`** (not self-accepted)
- **External Notion References (NOT modified externally)**:
  - Master Roadmap: `https://www.notion.so/437fb68a9070818b8840c202cbc927d2`
  - Project State: `https://www.notion.so/3ebfb68a9070813fb8c9dc6e3c60d051`

---

## 1. Scope & Strict Boundaries

Only **`R7.2-01` through `R7.2-04`** are implemented in this round:

- **`R7.2-01`**: Root-cause fix for `LIVE-R7-PW01`, `LIVE-R7-PW02`, and `LIVE-R7-PW08` incompatible SSE fixture events (`'token'` → `'text'`).
- **`R7.2-02`**: Eight supplemental real-DB Playwright browser scenarios (`LIVE-R72-PW01`–`PW08`) in `e2e/liveDbRecoveryR72.spec.ts`.
- **`R7.2-03`**: Reusable strictly typed SSE fixture helper (`e2e/helpers/controlledChatStream.ts`, test-only) plus `r72ProtocolContract.test.ts` (`PROTO01`–`PROTO10`).
- **`R7.2-04`**: Markdown ordered-list `<ol start>` rendering defect fix in `src/client/components/ChatMessage.tsx` plus `r72MarkdownLists.test.ts` (`MD-R72-01`–`MD-R72-08`).

**Explicitly untouched / paused**:
- Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, `P01-B-01` implementation, Legacy Feature Audit (`LFR-01`–`LFR-10`) execution, legacy feature recovery, and frontend redesign remain paused.
- No unsupported `'token'` compatibility alias was added to the production SSE parser (`src/client/services/geminiService.ts`).
- `package-lock.json`, dependency versions, database schema, production credentials/env/DB, `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`, and sentinel `src/server/tests/agentActivityPersistence.test.ts` (`sha256: f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`) remain untouched.

---

## 2. Production Retest Evidence (R7.1 Deployed)

Single Google credential, Gemini 3.1 Flash Lite (recorded from user-supplied production retest evidence):

- **Observed Working (preserved)**: streaming, Stop during partial text, `STOPPED` badge, no Stop-save error, F5 reload preserved `STOPPED`, History Archive restored stopped response, PostgreSQL stored `5,107` chars with `stopped: true`, model name, and key alias; browser & DB ended with `"She went"`; model selector & composer label restoration succeeded.
- **Minor Unconfirmed Observation**: browser automation reported ~item `69` while raw PostgreSQL text ended with item `68` (`68. She went`). Exact cause is **NOT established**; do not claim this minor observation is resolved in production without live retest.

---

## 3. Root Causes & Code Changes

### `R7.2-01` — Incompatible `'token'` SSE Fixture Events (Confirmed P0 Root Cause)
- `src/client/services/geminiService.ts:799-889` parses exact SSE event types: `routing`, `status`, `text`, `thinking`, `thinking_done`, `metadata`, `system_event`, `model_switch`, `message_saved`, `error` (plus `event: end` / `[DONE]`). `'token'` is NOT supported.
- `e2e/liveDbRecoveryR7.spec.ts` previously emitted `'token'` in `LIVE-R7-PW01`, `LIVE-R7-PW02`, and `LIVE-R7-PW08`, causing all three failures in hosted CI job `158556017311`.
- Fixed by migrating `e2e/liveDbRecoveryR7.spec.ts` onto `installControlledChatFetchInBrowser` from `e2e/helpers/controlledChatStream.ts`, emitting `'text'`, scoping `PW08`'s simulated HTTP `503` strictly to `operationType === 'chat_stop'`, and clicking `getByTestId('stop-generation-btn')` in `PW02` & `PW08`.

### `R7.2-03` — Reusable Typed SSE Fixture Helper (Test-Only)
- Added `e2e/helpers/controlledChatStream.ts` exporting `SUPPORTED_CHAT_SSE_EVENT_TYPES`, `assertSupportedChatSseEventType` (throws on `'token'`, `'delta'`, or unknown types), `formatChatSseEvent`, `formatChatSseEnd`, `formatChatSseHeartbeat`, `createControlledChatStream`, and `installControlledChatFetchInBrowser`.
- Strictly test/dev-only; never imported by `src/client/` or `src/server/`.
- Added `src/server/tests/r72ProtocolContract.test.ts` (`PROTO01`–`PROTO10`) verifying exact parser parity with `geminiService.ts`, ordering, Unicode fidelity, strict rejection of unsupported event names, status/metadata isolation, single completion, post-abort rejection, partial-text error honesty, and zero raw `'token'` emissions in R7/R7.2 specs.

### `R7.2-02` — Eight Supplemental Real-DB Browser Scenarios (`e2e/liveDbRecoveryR72.spec.ts`)
Independent tests using real Express + `UserController` + disposable PostgreSQL + `/app` + History Archive + `controlledChatStream.ts` + fresh BrowserContext B (auth JWT only) + fail-closed `requireDisposableDbUrl()` inside `test.beforeAll`:
1. **`LIVE-R72-PW01`**: Real UI Edit (`13+9` → `13+10` → `23`, `editHistory`, single continuation, Context B).
2. **`LIVE-R72-PW02`**: Real UI Regenerate (replaces answer, no prompt duplication, Context B).
3. **`LIVE-R72-PW03`**: Failed Regenerate prerequisite (`operationType === 'regenerate'` → `503`, preserves original answer, single error, zero extra LLM calls).
4. **`LIVE-R72-PW04`**: Lost HTTP ack after real PG commit (`route.abort('connectionreset')` post-2xx `chat_completion`, zero dupes/retries, Context B).
5. **`LIVE-R72-PW05`**: Concurrent conversations A (held) & B via UI (`DevGenie AI` heading click), independent SQL/UI/History/Context B.
6. **`LIVE-R72-PW06`**: 100 seeded historical sessions, sends new message, verifies single-session `partial: true` PUT, zero historical IDs, zero raw key secret, zero `apiKeys`, all 100 rows preserved. *(Note: `messages` table has no `user_id` column; ownership joins through `sessions.user_id`.)*
7. **`LIVE-R72-PW07`**: Stop then follow-up question keeps earlier stopped turn immutable in PG and Context B.
8. **`LIVE-R72-PW08`**: Stop after provider transport complete (`'1. Initial visible sentence.\n'` + items `2..160` + `close(0, true)` then immediate Stop during `adaptiveReveal` ~700ms drain), asserting `user_after_provider_complete` and honest UI copy in PG and Context B.

### `R7.2-04` — Markdown Ordered-List `<ol start>` Fix
- **Confirmed Rendering Defect**: `src/client/components/ChatMessage.tsx` dropped the `start` prop in its custom `ol` renderer across all 4 `ReactMarkdown` render paths, breaking CommonMark lists starting at `N != 1` (including lists split across blank lines by `splitMarkdownBlocks()`).
- **Fix**: Forwarded `start={typeof start === 'number' && Number.isFinite(start) ? start : undefined}` on `<ol>`. Raw stored/provider text is untouched.
- **Verification Suite**: Added `src/server/tests/r72MarkdownLists.test.ts` (`MD-R72-01`–`MD-R72-08`) exercising real `renderToStaticMarkup` + `ReactMarkdown` + `remarkGfm`.

---

## 4. CI & Config Wiring

- `playwright.config.ts`: added `'**/liveDbRecoveryR72.spec.ts'` to `testIgnore`.
- `playwright.db.config.ts`: added `'**/liveDbRecoveryR72.spec.ts'` to `testMatch` (`10` `liveDbPersistence` + `10` `liveDbRecoveryR7` + `8` `liveDbRecoveryR72` = **`28`** real-DB tests).
- `package.json`: added `test:r7-2-protocol`, `test:r7-2-markdown`, `test:batch-a-r7-2`.
- `scripts/run-ci-verification.mjs`: added both R7.2 steps right after R7.1.
- `.github/workflows/ci.yml`: added `test:batch-a-r7-2` in `verify`, bumped `persistence-integration` timeout `22`→`25` and `test_pw_db` timeout `5`→`8` (keeping `install_pw_db` separate at `8`), updated `$GITHUB_STEP_SUMMARY`. No `continue-on-error` added.

---

## 5. Verification Status Matrix (Local vs Hosted CI)

Updated immediately after fresh command executions in the final handoff report.
- Hosted PostgreSQL execution (`LIVE-DB-PW01–10`, `LIVE-R7-PW01–10`, `LIVE-R72-PW01–08`, `test:r7-1-pg`, `DBR7-01–10`, `LOCK01–08`, `DB01–DB20`): **BLOCKED locally** (no local PostgreSQL, `DATABASE_URL`, or Docker/Podman); **PENDING in hosted CI**.
- Production Stop ~69 vs 68 observation: **Unconfirmed / pending live retest** after deployment.
