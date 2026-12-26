# DevGenie — Current Context Snapshot (`CURRENT_CONTEXT.md`)

> **Last Updated**: `2026-12-26` (`PRC-02` targeted production reliability corrections implemented locally on top of `7adad708`; `LFR-R1` / `LFR-R1.2` remains **`ACCEPTED / CLOSED`**; `PRC-02` awaits independent source review, exact-commit hosted CI, production requalification & owner acceptance)  
> **Purpose**: Authoritative compact context sheet for Google AI Studio's single locked conversation. Read this first at the start of every task; treat older chat turns as historical background when they conflict with verified files below.

## 1. Project Identity
- **Name**: **DevGenie** — Universal Personal Cloud AI Agent (personal-first, public-ready; cloud-first, chat-first, model-agnostic), preserving verified `M01–M06` `src/agent/` core internally.
- **Repository**: `https://github.com/DZT711/GeminiDevChatbot` (`main`)
- **Local Workspace**: Exported Google AI Studio snapshot (`HAS_DOT_GIT=false`, Node `v22.24.0`, `DATABASE_URL`/`E2B_API_KEY` absent).

## 2. Current Active Status & Mode
- **Latest Formally Accepted Checkpoint**: **`LFR-R1` / `LFR-R1.2` (`ACCEPTED / CLOSED`, `2026-12-25`)** — Commit `a71dfab20efd2dc7e24a7debc6e392f411bfc026`, closure docs commit `c4ed090ffea673bc3fd103392af5e6da1d233f11`.
- **Current Provider Recovery Implementation**: Commit **`ee6ac9a65547ecbb2b051bfed2f681c351584902`** (deployed `READY` at `https://gemini-dev-chatbot.vercel.app`, SHA confirmed via Vercel). Status: **`IMPLEMENTED & PRODUCTION-OBSERVED — PENDING INDEPENDENT SOURCE REVIEW, PROTECTED TEST BASELINE ACCEPTANCE, AND EXACT-COMMIT HOSTED CI`**.
- **Independently Reviewed `PRC-01` Commit**: **`ca4fb679f3430cea4576774a3b1a91159d30b434`** (`READY` on Vercel; **actual scope was `20` paths**, not docs-only). Historical failed CI run `30` / ID [`51938789863`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51938789863) (`OWNER_SUPPLIED_CI`): Job 1 `160584340616` failed mocked PW `69/71` (`PW06`/`PW08`); Job 2 `160584340378` PG `SUCCESS`.
- **Independently Reviewed `PRC-01.1` Commit**: **`157757fd590b1051fb8175cb0e303561ef878a69`** (`READY` on Vercel). Hosted CI run `31` / ID [`51941866909`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51941866909) (`OWNER_SUPPLIED_INDEPENDENT_REVIEW_EVIDENCE`): **`SUCCESS`** (mocked PW `71/71`, real PG PW `28/28`, `PW06`/`PW08` `PASS`, `providerKeyValidation` `9/9`, `brainLearningSync` `31/31`, 6 lessons + 6 audits confirmed in Notion). Two edge-case findings opened: `PRC-01.1-F01` & `PRC-01.1-F02`.
- **Current Baseline (`PRC-01.2` — `OWNER_SUPPLIED` / `INDEPENDENT_REVIEWER_SUPPLIED`)**: Commit **`7adad70860e3f85f733eef9af31f3a84a6813996`** / Hosted CI [`51944225570`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51944225570) **`SUCCESS`** (`READY` on Vercel).
- **Active Corrective Task**: **`PRC-02`** — Production Reliability & Targeted Corrections (`PRC-02-01` Stop/Retry duplicate persistence guards, `PRC-02-02` autocomplete timeout/abort/provider gating, `PRC-02-03` OpenAI-compatible reasoning stream chunks + abort check, `PRC-02-04` desktop `1363×936` flex/scroll header containment). Implemented locally with `src/server/tests/prc02Reliability.test.ts` (`13/13 PASS`); **CI-registration gap disclosed** (`package.json`/`.github/workflows/ci.yml` untouched by task scope).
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
- **`PRC-02` (`IMPLEMENTED LOCALLY — PENDING REVIEW/CI/PROD/OWNER`)**:
  - `PRC-02-01` (HIGH): `ChatController.ts` switched `req.on('close')` → `req.on('aborted')`; `AgentIntegrationService.ts` guards assistant/error persistence, `message_saved`, and `IDLE` status against `externalSignal?.aborted || res?.destroyed || res?.writableEnded` and passes `preventDuplicateChatFinalForParent`; `ConversationMessageService.ts` blocks duplicate non-stopped `CHAT_FINAL` siblings per `(sessionId, parentMessageId)` in-memory and atomically in PG via `pg_advisory_xact_lock`; `UserController.ts` + `useChatSessions.ts` track/prune explicit `supersededMessageIds` scoped to `sessionId`.
  - `PRC-02-02` (MEDIUM): `KeyAndAiHelperController.ts` adds `autocompleteTimeoutMs` (default `<= 8s`, preserving shorter injected `upstreamTimeoutMs`); `geminiService.ts` forwards `AbortSignal`; `useChatSessions.ts` aborts stale requests and skips Google autocomplete for short/slash prompts or non-Google active keys.
  - `PRC-02-03` (MEDIUM): `llmService.ts` surfaces `delta.reasoning_content`/`delta.reasoning` as ephemeral `{ thought: true }` parts (never persisted), guards `choices?.[0]?.delta`, and checks `abortSignal?.aborted` inside the stream loop.
  - `PRC-02-04` (MEDIUM): `DevEngine.tsx` + `Sidebar.tsx` enforce `h-full min-h-0 overflow-hidden` / scrollable inner nav pane / `shrink-0` bottom panel (`max-h-40` model list); protected `ChatWindow.tsx` untouched.
  - Local verification: `prc02Reliability.test.ts` `13/13 PASS`, `typecheck` `PASS`, `verify:ci` `PASS`; real PG & Playwright execution **`BLOCKED`** locally (`DATABASE_URL` & Chromium absent).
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
- Keep `docs/brain/`, `.agents/`, and `AGENTS.md` excluded from runtime prompts and `dist/` (`ADR-P00-002` / Invariant 17).
- User-uploaded screenshots are task context unless explicitly intended as application assets — never leave them in `public/` or `dist/`.

## 7. Open Investigations & Pending Gates
- **Pending Acceptance**: Independent source review of `PRC-02` (plus open baseline notes for `ee6ac9a6`, `p01a01SecretIsolation.test.ts`), exact-commit hosted CI (incl. real PG & Chromium Playwright), production requalification, and owner acceptance.
- **New `PRC-01` Investigation Debt (`docs/TECHNICAL_DEBT.md`)**: `PERF-01` (high TTFT to public text: `178845 ms` / `59672 ms`), `PERF-02` / `PROD-09` (OpenRouter `458` models UI latency), `PERF-03` (persistence ack `3245 ms` / `5094 ms`), `OBS-01` (missing server timing on stopped request), `UI-01` (transient Stop control after stopped state).
- **`PRC-02` Read-Only / Deferred Note**: Protected `ChatWindow.tsx:257` contains `selectedCommandRef.current.scrollIntoView`; not modified during `PRC-02`. Registering `prc02Reliability.test.ts` into `package.json`/`.github/workflows/ci.yml` deferred pending owner approval.
- **Reconciled Historical Findings**: `PROD-06` resolved for tested NVIDIA; `PROD-08` resolved for tested OpenRouter; `PROD-07` corrected in code / not reproduced in tested flow; `PROD-05`, `PROD-09`, `PROD-10`, and `PROD-01`–`04` remain open.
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
