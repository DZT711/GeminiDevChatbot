# DevGenie — Current Context Snapshot (`CURRENT_CONTEXT.md`)

> **ENG-01** — Use `agents/` for current engineering assets. Earlier recovery records refer to the old path. AI Studio round-trip verification remains pending.

> **Last Updated**: `2026-12-28` (`PRC-02.5` local implementation & verification complete for `F01`–`F03` on top of `ENG-01` baseline `9e056c18edb6e9e58d2ecb1a270d431995b8e62d` / hosted CI `#42` `52181089596` [`REVIEWER_SUPPLIED`, baseline-only]; `LFR-R1` / `LFR-R1.2` remains **`ACCEPTED / CLOSED`**; `PRC-02` remains **`OPEN`** pending independent review, exact-commit hosted CI incl. real PG, production requalification & owner acceptance)  
> **Purpose**: Authoritative compact context sheet for Google AI Studio's single locked conversation. Read this first at the start of every task; treat older chat turns as historical background when they conflict with verified files below.

## 1. Project Identity
- **Name**: **DevGenie** — Universal Personal Cloud AI Agent (personal-first, public-ready; cloud-first, chat-first, model-agnostic), preserving verified `M01–M06` `src/agent/` core internally.
- **Repository**: `https://github.com/DZT711/GeminiDevChatbot` (`main`)
- **Local Workspace**: Exported Google AI Studio snapshot (`HAS_DOT_GIT=false`, Node `v22.24.0`, NPM `10.9.9`, `DATABASE_URL`/`E2B_API_KEY`/`NOTION_PAT` absent; **Chromium IS present** at `/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell`; all 6 tracked `agents/*` files verified locally post-`ENG-01`, `EXPORT_PERSISTENCE_UNCONFIRMED`; pre-existing empty `.agents/` directory left untouched).

## 2. Current Active Status & Mode
- **Latest Formally Accepted Checkpoint**: **`LFR-R1` / `LFR-R1.2` (`ACCEPTED / CLOSED`, `2026-12-25`)** — Commit `a71dfab20efd2dc7e24a7debc6e392f411bfc026`, closure docs commit `c4ed090ffea673bc3fd103392af5e6da1d233f11`.
- **Current Provider Recovery Implementation**: Commit **`ee6ac9a65547ecbb2b051bfed2f681c351584902`** (deployed `READY` at `https://gemini-dev-chatbot.vercel.app`, SHA confirmed via Vercel). Status: **`IMPLEMENTED & PRODUCTION-OBSERVED — PENDING INDEPENDENT SOURCE REVIEW, PROTECTED TEST BASELINE ACCEPTANCE, AND EXACT-COMMIT HOSTED CI`**.
- **Independently Reviewed `PRC-01` Commit**: **`ca4fb679f3430cea4576774a3b1a91159d30b434`** (`READY` on Vercel; **actual scope was `20` paths**, not docs-only). Historical failed CI run `30` / ID [`51938789863`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51938789863) (`OWNER_SUPPLIED_CI`): Job 1 `160584340616` failed mocked PW `69/71` (`PW06`/`PW08`); Job 2 `160584340378` PG `SUCCESS`.
- **Independently Reviewed `PRC-01.1` Commit**: **`157757fd590b1051fb8175cb0e303561ef878a69`** (`READY` on Vercel). Hosted CI run `31` / ID [`51941866909`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51941866909) (`OWNER_SUPPLIED_INDEPENDENT_REVIEW_EVIDENCE`): **`SUCCESS`** (mocked PW `71/71`, real PG PW `28/28`, `PW06`/`PW08` `PASS`, `providerKeyValidation` `9/9`, `brainLearningSync` `31/31`, 6 lessons + 6 audits confirmed in Notion). Two edge-case findings opened: `PRC-01.1-F01` & `PRC-01.1-F02`.
- **Current Baseline (`PRC-01.2` — `OWNER_SUPPLIED` / `INDEPENDENT_REVIEWER_SUPPLIED`)**: Commit **`7adad70860e3f85f733eef9af31f3a84a6813996`** / Hosted CI [`51944225570`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51944225570) **`SUCCESS`** (`READY` on Vercel).
- **Previous `PRC-02` Baseline (`OWNER_SUPPLIED` / `INDEPENDENT_REVIEWER_SUPPLIED`)**: Commit **`96ddf2ae7c5be6a0c577f317841c0125000bf748`** (`READY` on Vercel `dpl_DNrbrQTBb1AwpWHPpQ7h8LSkGQ5K`), hosted CI run `33` / ID [`51963460420`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51963460420) **`SUCCESS`**.
- **Previous `PRC-02.1` Baseline (`INDEPENDENT_REVIEWER_SUPPLIED`)**: Commit **`a6bd89b8fa5e3cf744acc0f7e30f40fa412413e1`** (`READY` on Vercel), hosted CI run `34` / ID [`51968071343`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51968071343) **`FAILURE`** (PG job `160676384680` `SUCCESS` `8/8` + `28/28`; verify job `160676385011` `FAILURE` mocked PW `71 PASS / 3 FAIL` — `PRC02-PW01..PW03` used `/` instead of `/app`).
- **Previous `PRC-02.2` Baseline (`INDEPENDENT_REVIEWER_SUPPLIED`)**: Commit **`88ad65a689cd61c7f33d99a6b5cda3d01145fbab`**, hosted CI run `35` / ID [`52105076675`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/52105076675) (`verify` job `161114843401` **`SUCCESS`**; `persistence-integration` PG job `161114843714` **`FAILURE`** on `LIVE-R72-PW05`).
- **Previous `PRC-02.3` Baseline (`INDEPENDENT_REVIEWER_SUPPLIED`)**: Commit **`81e57c679a49ef43e08092a5f8e690a41d8802ee`**, hosted CI run `36` / ID [`52140067165`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/52140067165) (**`FAILURE`**: `verify` job `161226698802` failed at missing `.agents/skill-registry.json`; `persistence-integration` PG job `161226698660` **`SUCCESS`**: `PRC-02` PG `12/12`, DB PW `28/28`, `LIVE-R72-PW05`, `PRC02-PG-11`, `PRC02-PG-12`).
- **Authoritative Post-`ENG-01` Baseline (`REVIEWER_SUPPLIED` — Baseline Only, Does NOT Cover `PRC-02.5` Edits)**: Commit **`9e056c18edb6e9e58d2ecb1a270d431995b8e62d`** (`main` after `ENG-01` PR #2), hosted CI **`#42`** / ID [`52181089596`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/52181089596) (**`SUCCESS`** — jobs `161358486508` & `161358486255`; reliability `49/49`, PRC-02 PG `13/13`, mocked PW `78/78`, DB PW `28/28`). Earlier production smoke on `9e9babc6` observed stale warnings at server revisions `1` and `9` with no visible data loss (`REVIEWER_SUPPLIED`).
- **Active Corrective Task (`PRC-02.5` — `2026-12-28`, Local Implementation & Verification Complete)**: (1) **`F01`** replaced all 6 raw `console.warn`/`errorMessage` sinks in `ConversationMessageService.ts` and 5 persistence warnings in `AgentIntegrationService.ts` (incl. `user_message_persist`) with flat allowlisted diagnostic helpers (`LOG01`–`LOG10`, pre-fix RED leaks reproduced on 10 original sinks, post-fix GREEN `log=[]` across all 11 sinks); (2) **`F02` (`PROD-05`)** fixed `pendingSyncRevisionRef` lag in `useChatSessions.ts` (`flushUserState` & `dispatchAutoSync` accepted branches) matching hydration, with NO blind auto-retry on `staleIgnored` preference/skill writes due to missing `updatedAt`/OCC columns (`SYNC01`–`SYNC14`); (3) **`F03` (`A05`/Option A)** read-only qualification concluded **`B REQUIRES_ADDITIONAL_DURABLE_STATE`** (additional durable state: `YES`; physical migration: `NO` if `sessions.metadata` JSONB authorized / `YES` if normalized column/table required; `R7-05` change: `YES` for Option A; zero migration/hidden markers added; characterization `A05-01`–`A05-14`). Fresh checks: `test:prc02-reliability` **`87/87 PASS`**, `verify:ci` **`PASS`**, mocked Chromium PW **`78/78 PASS`**, PG suites **`BLOCKED_ENVIRONMENT`**, `NOTION_SYNC_SKIPPED`. **`PRC-02` remains `OPEN`**.
- **Strategic Roadmap**: [`docs/PRODUCT_ROADMAP.md`](../PRODUCT_ROADMAP.md) — **`PROPOSED / PENDING OWNER APPROVAL`**.
- **Paused Workstreams**: Legacy recovery implementation (`REC-01`–`16`), `P01-A-03`–`P12`, `P01-B-01/02`, `P01-C-01..04`, and Batch B (`R57`, `R59`, `R60`) remain **paused** until explicit owner authorization.

## 3. Accepted Milestones & Verified Baseline
- **`P00`** (`APPROVED 2026-12-16`): `ADR-P00-001`–`009`, `P00–P12` roadmap (`P09–P12` tentative), `56` unique `LEG-*` IDs.
- **`P01-A-01`** (`ACCEPTED 2026-12-17`): Commit `d0a438743092be044285e7a4cf44dbfbd112279f` / CI `49842962887`.
- **`P01-A-02`** (`ACCEPTED 2026-12-18`): Commit `0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`.
- **`LFR-R1` / `LFR-R1.2`** (`ACCEPTED / CLOSED 2026-12-25` — *owner-supplied independent evidence*): Commit `a71dfab20efd2dc7e24a7debc6e392f411bfc026` / CI [`51833560829`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51833560829) (`SUCCESS`), scanner matrix **`20/20 PASS`**, smoke test **`12/13 PASS`** (`PROD-01`–`04` preserved).
- **Provider Recovery (`ee6ac9a6` — *`OWNER_SUPPLIED_INDEPENDENT_PRODUCTION_EVIDENCE`*)**:
  - `PR-01` NVIDIA NIM inference (`nemotron-3-nano-omni-30b-a3b-reasoning`, `FAST`): **`PASS`**.
  - `PR-02` Stop before first response (`N73`): **`PASS`** (single stopped notice + 1 Retry button).
  - `PR-03` Retry after stop (`N73 Retry`): **`PASS`** (`N73-BEGIN`..`N73-END`).
  - `PR-04` OpenRouter inference (`O84`, `~recursive/flint-latest:free`): **`PASS`** (mid-generation cancel **`NOT_VERIFIED`**).
  - `PR-05` NVIDIA partial cancel (`N74`): **`PASS`** client-side (`4 ms` browser cancel; upstream cancel propagation **`NOT_VERIFIED`**).
  - `PR-06` Provider switching (`NVIDIA → OpenRouter → NVIDIA`): **`PASS`**.
  - `PR-07` Admin Console diagnostics: **`PASS`** for success/stop paths (error-path completeness **`NOT_VERIFIED`**).
  - Details & individual browser timings: [`docs/TECHNICAL_DEBT.md`](../TECHNICAL_DEBT.md).
- **Protected Test Baseline Discrepancy**: `src/server/tests/p01a01SecretIsolation.test.ts` changed pre-`PRC-01` in `ee6ac9a6` (`b391db6f...c451` → `7013446d...d160`) to cover `ollama` `UNSUPPORTED_PROVIDER` + untrusted `nvidia` `UNTRUSTED_ENDPOINT`. Preserved byte-for-byte; pending independent review.
- **Historical Failures Preserved**: Run `51770274248` (`b213c51d`) remains historical only; prior full-green Batch A baseline `5366320f` / CI `51577176699`.

## 4. `PRC-01`, `PRC-01.1`, `PRC-01.2` & `PRC-02` Status (`2026-12-26`)
- **`PRC-01`**: Removed `public/assets/aistudio/{image_096d4d1c,image_5d0dfa25,image_7fcc8b44}.png`, matching `dist/` copies, and empty parent directories (`public/favicon.svg` preserved; `SEC-01` **`RESOLVED LOCALLY — HOSTED CONFIRMATION PENDING`**).
- **`PRC-01.1`**: Hosted CI run `31` (`51941866909`) **`SUCCESS`** (`71/71` mocked PW, `28/28` real PG PW, `9/9` provider validation, `31/31` brain learning sync, 6 lessons + 6 audits confirmed in Notion).
- **`PRC-01.2`**: Committed at `7adad70860e3f85f733eef9af31f3a84a6813996` (Hosted CI `51944225570` **`SUCCESS`** per owner-supplied baseline); resolved `PRC-01.1-F01` and `PRC-01.1-F02` (`N21`–`N25`, `36/36`).
- **`PRC-02.1` (`IMPLEMENTED LOCALLY — PRC-02 REMAINS OPEN PENDING REVIEW/CI/PROD/OWNER`)**:
  - `PRC-02-F01` (HIGH): Replaced client session-wide `Map` with `RunScopedSupersessionTracker` (`useChatSessions.ts`, `persistenceDiagnostics.ts`); replaced blind server `supersededMessageIds` delete with fail-closed `selectValidatedSupersededIds` using finality-preserved attachment metadata (`UserController.ts`).
  - `PRC-02-F02` (HIGH): Added bounded `retryOfMessageId`/`retryAttemptAt` lineage inside existing `__dgMeta` JSONB (`streamingProtocol.ts`, zero schema migration); replaced first-writer-wins guard with `evaluateChatFinalSiblingWrite`; fixed `ConversationMessageService.ts` DB-first cache writes, DB-authoritative `getSessionMessages`, and session-row-first `FOR NO KEY UPDATE` lock order. *Honest remaining gap*: Case E-cancelled (late Run 1 landing in empty gap after delete before a cancelled/failed Retry Run 2) requires schema-level durable turn fencing (`BLOCKED_PENDING_OWNER_APPROVAL`).
  - `PRC-02-F03` (HIGH): Rewrote `src/server/tests/prc02Reliability.test.ts` (`22/22 PASS`, incl. `CI-PRC02-01`–`08`), added guarded real-PG `src/server/tests/prc02Postgres.test.ts` (`PRC02-PG-01`–`08`) and mocked browser `e2e/prc02Reliability.spec.ts` (`PRC02-PW01`–`PW03`), and registered both in `package.json`, `scripts/run-ci-verification.mjs`, `scripts/verify-ci-coverage.mjs`, and `.github/workflows/ci.yml`.
  - `PRC-02-F04` (MEDIUM): Reverted unverified `delta.reasoning_content` / `delta.reasoning` synthetic `{ thought: true }` emission in `llmService.ts` (correcting prior `PRC-02` claim that raw reasoning was verified safe/ephemeral); verified zero sentinel leakage across `LLMService` → `AgentIntegrationService` → `createSseStreamParser` → `thinkingStore`/persistence/logs and incremental content delivery via deferred `ReadableStream` barrier.
  - Local verification: `test:prc02-reliability` **`22/22 PASS`**, `verify-ci-coverage.mjs` **`PASS`** (46 verify steps), `typecheck`/`lint` **`PASS`**, `verify:ci` **`PASS`**, `compile_applet`/`lint_applet` **`PASS`**, Playwright discovery **`74 tests in 9 files`** + DB config **`28 tests in 3 files`**. Real PG & Chromium execution **`BLOCKED`** locally (`DATABASE_URL` & Chromium absent).
- **Preserved Historical CI Failures**: Run `51770274248` (`b213c51d`, forbidden `public/` screenshot) and Run `51938789863` (`ca4fb679`, Job 1 `160584340616` mocked PW `69/71`, Job 2 `160584340378` PG `SUCCESS`).
- **Existing Notion Evidence URLs (preserved, not duplicated; zero external Notion writes in `PRC-02`)**: `https://app.notion.com/p/442fb68a907081f5bbc3e533c4c43ad8`, `https://app.notion.com/p/442fb68a9070818f8b4dfbb69b391da5`, `https://app.notion.com/p/442fb68a90708182b924c46ce4f58a11`.

## 5. Key Owner Architecture Decisions
- **DevGenie ↔ Ollama-Ngrok Independence (`2026-12-24`)**: Completely separate projects. Generic Ollama belongs strictly under **`P02-A`**.
- **Master Plan Containment Order**: `P01-C-01` → `P01-A-05` → `P01-A-06` → `P01-A-03` → `P01-A-04` → coordinated `P01-B`/`P01-C` → `P02` → `P03`–`P12`.
- **Mandatory Gates**: `find-skills` discovery before `P01-C`; design research + owner-reviewed interactive prototype + visual/WCAG AA checks before broad `P03-A` redesign.
- **Historical Data Protection**: Preserve `ADR-001`–`005`, `ADR-P00-001`–`009`, all `56` `LEG-*` IDs, `CL-001`–`CL-100` (`98/1/1`), sentinel `agentActivityPersistence.test.ts` (`f1d26799...96809`), and all `186` historical prod `experience_records` untouched.

## 6. Hard Operational Constraints
- Runtime flags unchanged: `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`.
- Never execute live model/DB/cloud-sandbox calls inside AI Studio (`HAS_DOT_GIT=false`).
- Never push, deploy, write to external Notion during `PRC-01`, run `git init`, `npm audit fix --force`, or self-accept milestones.
- Keep `docs/brain/`, `agents/`, and `AGENTS.md` excluded from runtime prompts and `dist/` (`ADR-P00-002` / Invariant 17).
- User-uploaded screenshots are task context unless explicitly intended as application assets — never leave them in `public/` or `dist/`.

## 7. Open Investigations & Pending Gates
- **Pending Acceptance**: Independent source review of `PRC-02.5` (`F01`–`F03`) + exact-commit hosted CI (incl. real PG `test:prc02-pg` & `28` DB PW tests), production requalification, AI Studio `agents/` export round-trip check, and owner acceptance (plus open baseline notes for `ee6ac9a6`, `p01a01SecretIsolation.test.ts`). **`PRC-02` remains `OPEN`**.
- **New `PRC-01` Investigation Debt (`docs/TECHNICAL_DEBT.md`)**: `PERF-01` (high TTFT to public text: `178845 ms` / `59672 ms`), `PERF-02` / `PROD-09` (OpenRouter `458` models UI latency), `PERF-03` (persistence ack `3245 ms` / `5094 ms`), `OBS-01` (missing server timing on stopped request), `UI-01` (transient Stop control after stopped state).
- **`PRC-02.5` Read-Only / Deferred Note**: Protected `ChatWindow.tsx:257` contains `selectedCommandRef.current.scrollIntoView`; untouched. `F03` (`A05` cancelled retry) remains `B REQUIRES_ADDITIONAL_DURABLE_STATE` pending owner decision on bounded `sessions.metadata` JSONB vs. dedicated migration and whether `R7-05` Option A is authorized. `UserController.ts:62` `userStateRevisions` remains process-local in-memory only.
- **Reconciled Historical Findings**: `PROD-06` resolved for tested NVIDIA; `PROD-08` resolved for tested OpenRouter; `PROD-07` corrected in code / not reproduced in tested flow; `PROD-05` (client `pendingSyncRevisionRef` lag fixed in `PRC-02.5`; process-local server revision map & non-OCC preference/skill writes remain open), `PROD-09`, `PROD-10`, and `PROD-01`–`04` remain open.
- **Open Baselines**: `TD-07` (`32` advisories), `TD-10` (runtime Notion Brain + `DurableExperienceStore`), `TD-11` (startup secrets/provenance), `TD-12` (XSS), `TD-15` (bundle size), `TD-17`/`18`/`19`.

## 8. Top Confirmed Audit Findings (`LFR-01`–`LFR-10` — Still Open Until Authorized)
1. **Security Containment (`P01-C-01` / `P01-A-05` / `P01-A-06` / `P01-A-03`)**: `CodePreview.tsx` & `mathUtils.ts` XSS/iframe (`TD-12`); `USE_NOTION_BRAIN_LEARNING=true` + `DurableExperienceStore.ts:31-39` synthetic success on DB error; startup DDL + 8-file `rejectUnauthorized: false`; `ProtectedRoute.tsx:21-28` fails open.
2. **Disconnected UI Prop-Bag**: `DevEngine.tsx:1261-1345` passes no-op props for Skills Lab, Knowledge Node Edit/Delete, `onDrop`, and `handleKeyDown`.
3. **Ignored Flags & Stubs**: `activeSkillIds` / `useSearch` unread in `AgentIntegrationService.ts`; `compile_applet`/`lint_applet`/`search_web` stubs; unconditional `AGENT_TOOL_SUCCESS` logging.
4. **Providers & Context**: `16` UI configs vs **`4` server adapters** (`google`, `openai`, `openrouter`, `nvidia` — text/streaming only for OpenAI-compatible; tools/media/usage still unimplemented); `800ms` autocomplete & Google-key `AUTO`/auto-RAG; `chars/4` token heuristic.
5. **UX Gaps**: File-only submit blocked; silent `!res.ok` in `SettingsModal.tsx`; no `Sidebar` search; unused `manageSessionMemory()`.

## 9. Next Proposed Owner Decision (Do NOT Execute Without Approval)
- Complete independent review + exact-commit hosted CI for provider recovery & `PRC-01`, then review [`docs/PRODUCT_ROADMAP.md`](../PRODUCT_ROADMAP.md) (`DEC-PROP-01`–`05`). Recommended next milestone remains **`P01-C-01`** (client XSS containment, `TD-12`) after mandatory `find-skills` check.

## 10. Deferred / Paused Milestones
- `P01-A-03`–`06`, `P01-B-01/02`, `P01-C-01..04`, Batch B (`R57`, `R59`, `R60`), `P02`–`P08`, tentative `P09`–`P12`, `/video` (`501`), and `PROD-01`–`04` landing polish.

## 11. Canonical Document Links
- [`/AGENTS.md`](../../AGENTS.md) · [`/IMPLEMENTATION_PLAN.md`](../../IMPLEMENTATION_PLAN.md) · [`/FEATURE_INVENTORY.md`](../../FEATURE_INVENTORY.md)
- [`/docs/PRODUCT_ROADMAP.md`](../PRODUCT_ROADMAP.md) *(`PROPOSED`)* · [`/docs/TECHNICAL_DEBT.md`](../TECHNICAL_DEBT.md) · [`/docs/LEGACY_FEATURE_AUDIT.md`](../LEGACY_FEATURE_AUDIT.md)
- [`/docs/TOOL_CAPABILITY_MATRIX.md`](../TOOL_CAPABILITY_MATRIX.md) · [`/docs/FEATURE_RECOVERY_PLAN.md`](../FEATURE_RECOVERY_PLAN.md) · [`/docs/FEATURE_REGRESSION_MATRIX.md`](../FEATURE_REGRESSION_MATRIX.md)
- [`/docs/LEGACY_ROADMAP_RECONCILIATION.md`](../LEGACY_ROADMAP_RECONCILIATION.md) · [`/docs/engineering/AI_STUDIO_WORKFLOW.md`](../engineering/AI_STUDIO_WORKFLOW.md)
- [`./pages/Project State.md`](./pages/Project%20State.md) · [`./pages/Tasks.md`](./pages/Tasks.md) · [`./pages/Decisions.md`](./pages/Decisions.md)

## 12. Evidence Freshness & Single-Chat Rules
- Always tie claims to exact commit SHAs, run IDs, line numbers, and fresh command outputs; historical CI runs never validate later edits.
- Label checks separately as `PASS`, `FAIL`, `BLOCKED`, `NOT EXECUTED`, `OWNER_SUPPLIED_INDEPENDENT_PRODUCTION_EVIDENCE`, `OWNER_SUPPLIED_CI`, or `HISTORICAL_ONLY`.
- Never trust old conversation turns over `CURRENT_CONTEXT.md` and live workspace source.
