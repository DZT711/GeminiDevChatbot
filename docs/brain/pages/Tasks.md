title:: Tasks
type:: [[type/task]]

- # Engineering Tasks & Canonical Roadmap

- ## Canonical Source of Truth
  - Detailed tasks, 22-field `P01-A/B/C` specifications, `P02–P03` workstreams, and `P00–P12` acceptance gates live in [`/IMPLEMENTATION_PLAN.md`](../../../IMPLEMENTATION_PLAN.md).
  - Legacy `M01–M20` inventory (`56` items, `0` unmapped), Deferred Backlog (`DEF-01`..`08`), and Research Backlog (`RES-01`..`08`) live in [`/docs/LEGACY_ROADMAP_RECONCILIATION.md`](../../LEGACY_ROADMAP_RECONCILIATION.md).

- ## Historical & Foundation Milestones (`[M01–M06 Preserved Historical Baseline]`)
  - [x] **M01**: Core chat, streaming markdown, and session persistence.
  - [x] **M02**: Architectural separation into provider-agnostic core (`src/agent/`).
  - [x] **M03**: Context building, RAG, and knowledge proposal workflow (`[Partially Integrated in DB]`).
  - [x] **M04**: Tool registry, input validator, and unified `ExecutionPipeline`.
  - [x] **M05**: Directed Task Graph planning engine and replanning heuristics (`[Core verified; PlanExecutionService uses mock tools & cross-user key fallback]`).
  - [x] **M06-01 / M06-02 / M06-03**: Shared canonical `AgentSession`, `AgentPanel.tsx`, React 19 state decoupling, KaTeX default rendering (`[tests/m06-* missing on disk; DB persistence Test 7 blocked without DATABASE_URL]`).

- ## Canonical P00–P12 Transition Roadmap (`[Approved: 2026-12-16 — Master Implementation Plan]`)
  - [x] **P00 — Architecture, Legacy Reconciliation & Approval Gate**: Product transition, security & frontend/streaming audits (`P00.1`/`P00.2`), `M01–M20` legacy reconciliation (`P00.3`), P00 Finalization amendments, `.gitignore` + `agentActivityPersistence.test.ts` (18 cases) verified on GitHub `main@7a35938`, canonical `/IMPLEMENTATION_PLAN.md`, and Notion manifest (`[Approved 2026-12-16]`).
  - [-] **P01-A — Security Remediation & Config Provenance (`P01-A-01..06` + Future Security Hardening)**:
    - [x] **`P01-A-01`** (**Client Secret Removal, `RC-01..RC-09` Hardening, `FINAL-01..08` Acceptance Fixes & CI Bootstrap**): **`[ACCEPTED 2026-12-17 — Commit d0a438743092be044285e7a4cf44dbfbd112279f / CI Run 49842962887]`**.
    - [-] **`P01-A-02`** (**Fail-Closed Cloud Sandbox Execution & Host FS Isolation**): **`[Third Review Targeted Corrections (R06.1 & R08.1) Implemented Locally 2026-12-18 — Independent Re-Review & Hosted CI Pending; Prior df0405c Passed R05/R07 Static Review]`** (`SandboxContract.ts`, `WorkspaceTypes.ts`, `AgentSessionEvents.ts`, `sandboxConfig.ts`, `workspacePolicy.ts`, `activeCommandRegistry.ts`, `boundedOutput.ts`, `E2BWorkspace.ts`, `E2BWorkspaceProvider.ts`, `WorkspaceService.ts`, `ChangeSetService.ts`, `ToolExecutionAdapter.ts`, `PlanExecutionService.ts`, `AgentIntegrationService.ts`, `WorkspaceController.ts`, `ChatController.ts`, `AgentSessionController.ts`, `R01`–`R08` + `R06.1`/`R08.1` corrections, truthful cancellation/truncation UI, `test:sandbox-security` `SEC-02` `28/28` PASS + `414` parameterized `R06.1`/`R08.1` regression subcases with mocked E2B / `USE_EXECUTION_TOOLS=false`, `typecheck` 0 errors, `test:unit` `11/11`, `test:security` `17/17`, `verify:ci` PASS; live E2B POC `RES-04` awaits `E2B_API_KEY`).
    - [ ] **`P01-A-03`** (`JWT/RBAC/OAuth/SSRF`), **`P01-A-04`** (`BYOK/AES-256-GCM/RLS/guest removal`), **`P01-A-05`** (`Dev Brain Invariant 17`), **`P01-A-06`** (`non-destructive DB/TLS/config/provenance`): **`[Paused — Awaiting Independent Source Review, Hosted CI & Explicit User Authorization After P01-A-02]`**. *(Future **Advanced Agent Security** prompt-injection/egress/DLP layers extend `P01-A` into `P06` & `P08` `[Approved Future Requirement — Not Implemented]`.)*
  - [ ] **P01-B — Reliability & Persistence Foundation (`P01-B-01..02` + `FINAL-10` Runtime Reliability)**: Durable canonical sessions/messages/executions/changesets, read-only boot schema readiness check, `PUT /user/state` upsert fix, explicit execution states, deterministic cancellation & interruption recovery, zero lost/duplicated records (`B-01`); durable `agent_events` + separate dual-cursor (`textSnapshotSeq` + `lastDurableSeq`) recovery, cross-instance cancellation vs SSE close, minimal checkpoints, bounded loops, and static log removal (`B-02`).
  - [ ] **P01-C — Frontend Engineering Foundation (`P01-C-01..04` + `FINAL-10` State/Transport — Zero Large UI Redesign)**: Mandatory `find-skills` / equivalent discovery check before start `[APPROVED 2026-12-18 — DOCS-ONLY PLANNING]`; immediate SVG/Mermaid/KaTeX/iframe XSS containment (`C-01`), centralized authenticated `apiClient` + typed errors + timeout/retry + server-import removal + unified SSE decoding transport (`C-02`), canonical atomic provider/model/credential/session state slices + stale async/cross-session isolation + explicit UI/server/streaming states + terminal clear on switch + `@theme` consolidation (`C-03`), lazy route splits `<= 400 KB` gz budget & perf instrumentation (`C-04`).
  - [ ] **P02 — Agent Intelligence, Universal Tools, Streaming & Basic Verification (`P02-A/B/C/D` + `FINAL-09` & `FINAL-10` + Approved Future Amendments)**: Unified Model Gateway + Capability/Provider Registries + **Adaptive Token Budget Management** + **Fast Mode & Adaptive Latency Optimization** + privacy/ZDR routing (`P02-A`), Unified Error Contract (`P02-A/C`), official `@modelcontextprotocol/sdk` + real `web_search`/`web_fetch` + **Dynamic Tool Intelligence** (progressive discovery/programmatic prep) + minimal Skills Registry (`P02-B`), `BaseStreamEvent v1` Streaming Engine w/ actual usage/finish reasons/truncation/dual-cursor replay & 8-state cancel (`P02-C`), and `M09` basic verification + **reusable Provider Contract & Reliability Test Suite** (`P02-D`).
  - [ ] **P03 — Functional Agent MVP & Chat-First UI/UX (`P03-A/B/C` + `FINAL-10` Diagnostics)**: Chat-First shell + lazy IDE Inspector Drawer + mandatory design research, owner-reviewed interactive prototype gate prior to broad redesign, visual regression checks & WCAG AA accessibility (`P03-A`, `[APPROVED 2026-12-18 — DOCS-ONLY PLANNING]`), typed `ContentBlock` Unified Renderer + Shiki Worker + Virtuoso + opaque preview sandbox (`P03-B`), inline tool/approval cards, Python doc/data sandbox, signed Storage artifacts, cited research, and **User-Facing Diagnostics** (`P03-C`).
  - [ ] **P04 — Durable Background Execution & Persistent Workspace (`M16` + `M18` + Approved Future Amendments)**: Durable job queue (`pgmq`), workers with leases/idempotency, **Durable Execution & Side-Effect Reconciliation**, **Dynamic Tool Intelligence** programmatic sandbox tool calls, bounded parallel DAG concurrency, and persistent project workspace FS/snapshots/Git surviving sandbox termination.
  - [ ] **P05 — Advanced Cognitive Intelligence (`M07` + `M08` + `M09` + `FINAL-09` + Approved Future Amendments)**: Hybrid lexical + `pgvector` HNSW RAG + **CAG & KAG Integration**, N+1 batching, multi-tier Runtime Memory + Memory Inbox + governed `PromotionService` under RLS, **Context Engineering** (tokenizer accuracy, dynamic packing, compression), and `M09` Critic/Verifier + bounded self-correction.
  - [ ] **P06 — Browser & External Connectors (`M15` + Advanced Agent Security)**: Encrypted OAuth connectors (GitHub, Drive, Notion, Gmail) + isolated Playwright browser (API/MCP-first; Full Computer Use stays deferred `DEF-01`) + **Advanced Agent Security** (indirect prompt-injection/egress/DLP containment).
  - [ ] **P07 — Automation & Autonomous Agents (`M16`)**: Scheduled `pg_cron` workflows, event triggers, proactive tasks, approval escalation, and budget limits.
  - [ ] **P08 — Evaluation Platform & Public Readiness (`M13` + `FINAL-09`/`FINAL-10` + Approved Future Amendments)**: **Agent Evaluation & Observability** (golden benchmark platform, distributed traces, scorecards), small-model harness optimization, **Fast Mode SLA** validation, **Advanced Agent Security** adversarial/red-team gates, multi-tenant quota/billing verification.
  - [ ] **P09–P12 *(Approved Strictly as Tentative Long-Term Milestones — Not Immediate Commitments)***: `P09` External Agent Gateway (`M17` `External -> DevGenie`), `P10` Multi-Agent Intelligence (`M10`), `P11` Agent OS Platform (`M19`), `P12` Advanced AI Research & Narrow Fine-Tuning POCs (`M20`).

- ## Immediate Pre-P01-A-03 Gate Queue
  - [x] Consolidate P00.1–P00.3 + P00 Finalization amendments into `/IMPLEMENTATION_PLAN.md`, `docs/LEGACY_ROADMAP_RECONCILIATION.md`, `docs/TECHNICAL_DEBT.md`, & [[P00_Notion_Reconciliation_Proposal]].
  - [x] Verify `src/server/tests/agentActivityPersistence.test.ts` (18 cases) & `.gitignore` preserved on GitHub (`main@7a35938`).
  - [x] Obtain explicit user approval (`2026-12-16`) of `ADR-P00-001`..`009`, `P00–P12` (`P09–P12` tentative), and `P01-A/B/C`.
  - [x] Complete `P01-A-01` acceptance (`d0a438743092be044285e7a4cf44dbfbd112279f` / hosted CI run `49842962887`).
  - [x] Implement `P01-A-02` Fail-Closed Cloud Sandbox Execution & Host FS Isolation + `R01`–`R08` + targeted `R06.1` & `R08.1` independent review corrections locally (`28/28` `SEC-02` + `414` parameterized subcases, `11/11` unit, `17/17` `P01-A-01` security, `verify:ci` PASS) & reconcile 7 owner-approved future roadmap amendments into Master Plan & Local Brain.
  - [ ] Push corrected `P01-A-02` (`R06.1` & `R08.1`) to GitHub, run `DevGenie Security & Build CI` on `main`/PR, & pass independent source re-review before authorizing `P01-A-03`.
  - [ ] Configure dedicated test PostgreSQL `DATABASE_URL` (+ `JWT_SECRET`/`ENCRYPTION_MASTER_KEY`/`APP_URL`) before `P01-A-04`/`P01-B` live verification, and `E2B_API_KEY` if live `RES-04` POC smoke check is desired.


---

## Post-P01-A-02 Regression Task (`R09–R38`) — 2026-12-18

- [x] Group A (`R09–R14`): Composite model preferences, strict provider/model filtering, neutral unknown pricing, immutable request snapshots, `AgentPanel` model/keyId wiring.
- [x] Group B (`R15–R21`): Explicit credential lifecycle, save-before-verify ordering, `AbortController`/sequence guards, `activeKeyId`-scoped warnings, plaintext `devengine_api_keys` scrubbed from `localStorage`.
- [x] Group C (`R22–R33`, `R37`): `useSandboxCapabilities`, backend tool gating & non-retryable loop exit, toast dedup, removed fake shell emulation & hardcoded container specs, honest disabled UI with local previews intact.
- [x] Group D (`R34`, `R35`, `R38`): Shared/server error sanitization + correlation IDs, offline serverless smoke verification.
- [x] Group E (`R36`): `ChatAbortedError` partial text preservation, `stopped: true` badge, immediate turn persistence + `pagehide`/`beforeunload` `keepalive: true` flush.
- [x] Regression unit suite (`npm run test:regressions`) & Playwright E2E (`e2e/postA02Regressions.spec.ts`).
- [ ] Independent source review & hosted GitHub Actions verification (pending).
- [ ] `P01-A-03`–`P12` remain paused pending owner authorization.

---

## Independent Review Corrections (`R39–R45`) — 2026-12-18

- [x] `R39`: Reconciled `package-lock.json` for `@playwright/test@1.66.1`, `playwright@1.66.1`, `playwright-core@1.66.1` with zero unrelated upgrades.
- [x] `R40`: Rewrote `e2e/postA02Regressions.spec.ts` with stateful mocked backend + controlled SSE behavioral checks A–G (separate from fixture hydration).
- [x] `R41`: Integrated locked Playwright Chromium + bounded timeouts + sanitized failure artifacts into `.github/workflows/ci.yml`.
- [x] `R42`: Enforced strict server-side fallback eligibility (`fallbackEligibility.ts`) across `ChatController.ts` and `AgentIntegrationService.ts` (`NO_ELIGIBLE_FALLBACK`).
- [x] `R43`: Added immutable `ChatGenerationCoordinator`, removed `setTimeout(..., 0)` from React state updaters, enforced cross-session safety, monotonic unload revision guard, and non-truncating sessions-only keepalive payload.
- [x] `R44`: Reproduced & fixed `TD-SEC02-HEX-FLAKINESS` in `p01a02SandboxIsolation.test.ts` Category `L2 (R08.1)` covering all 16 hex prefixes without weakening production redaction.
- [x] `R45`: Excluded Playwright artifacts/traces/auth state in `.gitignore`, removed `test-results/.last-run.json`, kept `package-lock.json` tracked.
- [x] Docs sync: Recorded owner-approved `2026-12-18` `P01-C` (`find-skills` gate) and `P03-A` (design research & owner-reviewed prototype gate) in `IMPLEMENTATION_PLAN.md` and Local Brain.
- [ ] Independent review & new hosted GitHub Actions run (pending).

---

## Targeted Corrections (`R46–R47`) & Workflow Hardening (`R48`) — 2026-12-18

- [x] `R46`: Explicit `KeyModelAuthorizationMode` (`'unrestricted' | 'allowlist' | 'unavailable'`), empty/all-`OFF:` treated as allowlist, deny-wins contradiction rule, fail-closed caller propagation (`ChatController.ts`, `AgentIntegrationService.ts`, `modelSelectionPolicy.ts`).
- [x] `R47`: Shared strict `src/shared/pricingPolicy.ts` used by server and client; rejects malformed/negative/null/boolean/`NaN`/`Infinity`/empty/object values as `'unknown'`; evaluates operation-relevant dimensions only.
- [x] `R48`: `AGENTS.md` (12-point verification policy + historical CI refs `50457053497` & `50460252496`), `.agents/skill-registry.json`, `.agents/skill-routing.md`, 9 reviewed MIT/Apache-2.0 vendored `SKILL.md` files (SHA-256 verified, zero unreviewed scripts), `docs/engineering/AI_STUDIO_WORKFLOW.md`, `scripts/verify-skill-registry.mjs` (`verify:skills`), `dist/` dev-artifact exclusions.
- [x] Regression tests: `src/server/tests/p01ReviewR46R48.test.ts` (`npm run test:review-r46-r48`) wired into `run-ci-verification.mjs` and `.github/workflows/ci.yml`.
- [x] ~~Owner decision on `.gitignore` exclusions for `.agents/` and `AGENTS.md`~~ *(implemented in `R49` via selective allowlist; `.gemini/` stays ignored)*.
- [ ] Independent review & new hosted GitHub Actions run (pending).

---

## Independent Review Corrections (`R49–R52`) — 2026-12-20

- [x] `R49`: Restored all 9 pinned MIT/Apache-2.0 `SKILL.md` + `LICENSE*` files; added narrow `.gitignore` allowlist for `AGENTS.md` and reviewed `.agents/` files; kept `.gemini/`, `/.claude/`, `.env*`, caches, and unreviewed files excluded; made `verify:skills` unconditional in `.github/workflows/ci.yml`.
- [x] `R50`: Implemented `scripts/verify-portability.mjs` (`npm run verify:portability`) supporting Git-authoritative and snapshot `.gitignore` modes; wired into `run-ci-verification.mjs` and `.github/workflows/ci.yml`.
- [x] `R51`: Added exact-zero mantissa underflow guard to `src/shared/pricingPolicy.ts` (`"1e-400"` -> `'unknown'`, `"0e-400"` -> `'free'`, `"5e-324"` -> `'paid'`); traced `allowedKeyModels` and removed unverified `(request as any).allowedKeyModels` trust path from `AgentIntegrationService.ts`.
- [x] `R52`: Corrected the prior mistyped `5dc9d15f…e2d8` SHA to verified `5dc9d15f74542ff0b8e456e5b75c9405526e36d0`; recorded CI lineage `50457053497`, `50460252496`, `50461842616`; added `src/server/tests/p01ReviewR49R52.test.ts` (`npm run test:review-r49-r52`).
- [ ] Manual owner Git sync (commit allowlisted engineering skill files), independent review, and new hosted GitHub Actions run (pending).

---

## Deterministic Skill Bootstrap & Portability (`R53`) — 2026-12-20

- [x] `R53.1`: Added `scripts/bootstrap-skills.mjs` (`npm run bootstrap:skills`), hardcoded approved repositories, 40-char immutable SHAs, verified `licenseSourcePath` + `licenseSha256` checksums, missing-only downloads, `--repair`, `--offline`, redirect/host/size/path/symlink rejections, bounded retries/timeouts, and atomic temp-file writes.
- [x] `R53.2`: Updated `.github/workflows/ci.yml` and `scripts/run-ci-verification.mjs` to execute `npm ci` → `npm run bootstrap:skills` → `npm run verify:skills` → `npm run verify:portability` unconditionally with bounded timeouts.
- [x] `R53.3`: Updated `scripts/verify-portability.mjs` to distinguish `required-tracked-source` vs `reproducible-reviewed-asset` (`--pre-bootstrap` mode) while keeping offline fully vendored workspaces supported.
- [x] `R53.4`: Added `src/server/tests/p01ReviewR53.test.ts` (`npm run test:review-r53`) + live isolated snapshot reproduction matching GitHub commit `f4e76c79a32565451096a65d788d79a6bdc42a2e` (CI `50620144525`).
- [x] `R53.5` / `R53.6`: Updated `AGENTS.md`, `docs/engineering/AI_STUDIO_WORKFLOW.md`, `IMPLEMENTATION_PLAN.md`, `docs/TECHNICAL_DEBT.md`, and Local Brain docs.
- [ ] Owner sync, independent review, and new hosted GitHub Actions run (pending).

---

## Post-P01-A-02 Batch A (`R54`, `R55`, `R56`, `R58`) — 2026-12-20

- [x] `R54`: Pure UTF-8/CRLF/heartbeat/`[DONE]` SSE parser (`src/shared/streamingProtocol.ts`), EOF flush (`genAiStreamPatch.ts`), SSE headers + immediate handshake + 15s keepalive + disconnect `AbortController` propagation (`ChatController.ts`, `AgentAdapter.ts`, `AgentIntegrationService.ts`).
- [x] `R55`: Grapheme-safe adaptive reveal (`src/shared/adaptiveReveal.ts`), progressive memoized Markdown (`src/shared/progressiveMarkdown.ts`, `ChatMessage.tsx`), reduced-motion + hidden-tab reconcile, privacy-safe numeric telemetry, smart scroll pause + `Jump to latest` (`ChatWindow.tsx`).
- [x] `R56`: Concurrent per-session `ChatGenerationCoordinator`, synchronous exact-visible-text `handleStop`, honest `STOPPED_BEFORE_TEXT_MESSAGE` persistence (`useChatSessions.ts`, `AgentPanel.tsx`), session-switch live state continuity without global lock.
- [x] `R58`: Backward-compatible `__dgMeta: 1` envelope in `messages.attachments` JSONB (`string[]` + object `editHistory`, `activeVersionIndex`, `stopped`, `stoppedReason`, `error`, `errorStatus`, thinking metadata), monotonic `clientRevision` + revision-safe diff/upsert (`UserController.ts`), immediate edit/revert persistence, manual-only `Retry` & `Regenerate` (zero paid auto-retry on HTTP `503`).
- [x] Tests & CI wiring: `src/server/tests/p01ReviewR54BatchA.test.ts` (`npm run test:review-r54-batch-a`) and `e2e/batchAStreamingReliability.spec.ts` (scenarios A–L) added to `scripts/run-ci-verification.mjs` and `.github/workflows/ci.yml`.
- [ ] Independent source review, hosted GitHub Actions CI run, and live production streaming verification (pending).
- [ ] Deferred Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` remain paused.

---

## Batch A Independent Review Corrections — Round 1 (`R54.1–R58.2`) — 2026-12-20

- [x] `R54.1`: Smooth post-transport `draining` phase (no `flushAll()` snap), O(delta) reveal, bounded tail re-segmentation, incremental `FenceState`.
- [x] `R54.2`: Bounded O(1) opacity-only `.stream-reveal-delta` / `.stream-reveal-structured` fade in `ChatMessage.tsx` + `index.css` (`prefers-reduced-motion` compliant).
- [x] `R54.3`: Real `ChatController` SSE integration suite (`batchAStreamingIntegration.test.ts`, `7/7`) + fixed `AgentIntegrationService.ts:1095` mid-stream error swallowing.
- [x] `R54.4`: Strict EOF / terminal event enforcement (`ChatStreamInterruptedError`, `INTERRUPTED` badge + honest notice + manual `Retry`).
- [x] `R55.1` / `R56.1` / `R56.2` / `R58.1`: Guarded `sessionsRef` & `abortControllerRef`, awaited edit persistence, `createSerializedStateSyncQueue`, `staleIgnored` handling, `FOR UPDATE` row lock, `partial: true, keepalive: true`, `409 MESSAGE_ID_CONFLICT`, logout-cleared `devgenie_recovery_v1:*` recovery snapshot.
- [x] `R56.3`: Removed raw `thinkingContent` from persisted metadata/DB/API (scrubs legacy rows on read); preserved numeric `thoughtDurationSeconds`.
- [x] `R58.2`: Added `batchAPersistenceIntegration.test.ts` (`DB01–DB20`) & dedicated CI `postgres:16-alpine` job (`persistence-integration`).
- [x] Playwright `PW01–PW14` (`e2e/batchACorrectionsR1.spec.ts`, `14/14` PASS) + existing `23/23` PASS (`37/37` total, mocked backend).
- [ ] Push changes, run hosted CI (including `persistence-integration`), independent source re-review, and production TinyFish retest (`DGA54`, `DGA56`, `DG53-F`, `DG53-B`).
- [ ] Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` remain paused.

---

## Batch A Independent Review Corrections — Round 2 (`R2-01`–`R2-12`) — 2026-12-21

- [x] `R2-01`–`R2-03`: Shared `mountUserController(app)`, `DEVGENIE_SKIP_AUTO_MIGRATIONS=true` test guard, schema constraint parity, deterministic ordering, exact dynamic counts (`DB01–DB20`, `EDIT01–03`, `KEY-DB01–10`, `DB-FRESH-PROC`).
- [x] `R2-04`–`R2-09`: `messagesRef` + strict edit persistence acks, superseded-run guard, post-commit `userStateRevisions.set()`, truthful ack payload, `mergePersistedMessageMeta`, late-hydration guards, `STOP01–STOP05` (`test:batch-a-r2` `17/17` PASS).
- [x] `R2-10`: Real-backend browser suite (`playwright.db.config.ts`, `e2e/liveDbPersistence.spec.ts`, `LIVE-DB-PW01–10`) wired into CI `persistence-integration` job.
- [x] `R2-11`–`R2-12`: Bounded `createCredentialRegistrationController`, dedicated idempotent `GET/POST/PATCH/DELETE /api/user/keys`, masked-only credential hydration, fail-closed encryption, `KeysView` safe display/delete (`test:credential-registration` `20/20` PASS, `KEY-PW01–08` `8/8` PASS).
- [x] Full non-DB verification (`verify:ci` PASS, mocked Playwright `45/45` PASS, `verify:portability` PASS, sentinel unchanged).
- [ ] Sync to Git, run hosted CI (`verify` + `persistence-integration` incl. `LIVE-DB-PW01–10`), independent review, and live production retest.
- [ ] Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` remain paused.

---

## Batch A Urgent Production Database Corrections R3 (`R3-01`–`R3-07`) — 2026-12-21

- [x] `R3-01`: Replaced `FOR UPDATE` with `FOR NO KEY UPDATE` on `users` in `PUT /api/user/state`; decoupled `POST /api/user/keys` `user_preferences` activation into a short separate post-commit tx.
- [x] `R3-03` / `R3-04`: Upsert-only `api_keys`, pre-transaction encryption/normalization, batched session ownership lookup, unchanged-row diffing (`preferences`, `customSkills`, `sessions`, `messages`).
- [x] `R3-05`: Separated `DB_LOCK_TIMEOUT` (`55P03`), `DB_TIMEOUT` (`57014`), and `DB_CONNECTION_TIMEOUT` + privacy-safe numeric `timingsMs`.
- [x] `R3-06` / `R3-07`: `authoritativeDelete` + `DELETE /api/user/sessions/:id` (`DB13`), `authoritativeMessages: true` (`EDIT01`/`EDIT02`), dedicated encryption key enforcement (`KEY-DB10`), removed unreferenced `public/assets/aistudio/*`.
- [x] Added `postgresLockContention.test.ts` (`LOCK01–LOCK08`) and `batchAR3.test.ts`, wired into `package.json`, `scripts/run-ci-verification.mjs`, and `.github/workflows/ci.yml`.
- [ ] Sync to Git, run hosted CI (`verify` + `persistence-integration` incl. `LOCK01–LOCK08`), independent review, and production credential registration retest.

---

## Post-P01-A-02 Emergency Corrections R5 (`R5-01`–`R5-06`) — 2026-12-22

- [x] `R5-01`: Added `/scripts/install-playwright-ci.mjs` (locked Playwright CLI, split OS deps vs browser install, bounded retries/timeouts, sanitized `$GITHUB_STEP_SUMMARY`) and pinned `ubuntu-24.04` in `/.github/workflows/ci.yml` (`test:r5-ci` `10/10`).
- [x] `R5-02`: Added unified `RetryBudgetGovernor` (max `1` automatic retry across transient + thought-signature recovery), disabled silent SDK retries (`openai`: `maxRetries: 0`, `GoogleGenAI`: `attempts: 1`), and blocked retries after public text, cancellation, or side-effecting tool execution.
- [x] `R5-03`: Hardened URL/header/nested-cause/`AggregateError`/circular error sanitization across `AgentIntegrationService.ts` and `ChatController.ts` (`test:r5-retry` `18/18` covering `RETRY01–RETRY12`, `LOG01–LOG06`).
- [x] `R5-04`: Added `IncrementalSessionSyncTracker` (`WeakMap` cache, full message/attachment/metadata hashing, account-epoch reset, stale-ack rejection, `SYNC11` pre-hydration edit preservation, `markSessionSynced` dedup; `test:r5-sync` `12/12`).
- [x] `R5-05` / `R5-06`: Added deterministic `PERF01–PERF12` behavioral tests (`12/12`), monotonic `requestId` latency observability (`ClientLatencyTracker`, `AdminDebugView.tsx` card showing `'unavailable'` for missing metrics), and concurrent pre-generation persistence awaited before `res.end()`.
- [x] Fixed real `handleStop` `MouseEvent` abort bug caught by `PW-R5-05` (`ChatWindow.tsx:621` / `useChatSessions.ts:630`); verified `PW-R5-01`–`PW-R5-12` (`12/12`) and `Scenario D/E/G` (`3/3`).
- [x] Docs & Local Brain sync (`docs/engineering/BATCH_A_CORRECTIONS_R5.md`, `IMPLEMENTATION_PLAN.md`, `docs/TECHNICAL_DEBT.md`, `Project State.md`, `Tasks.md`, `Decisions.md`).
- [ ] Sync to Git, run hosted CI (`verify` + `persistence-integration` incl. `LIVE-DB-PW01–10`), independent source review, and live production latency retest.

---

## Post-P01-A-02 Emergency Corrections R6 (`R6-01`–`R6-05`) — 2026-12-23

- [x] `R6-01`: Isolated all `LIVE-DB-PW01–10` fixtures in `e2e/liveDbPersistence.spec.ts` (per-test synthetic users/JWTs/keys/sessions, History Archive reload contract, `try/finally` cleanup).
- [x] `R6-02`: Wired `markLocalMutation` / `removeSession` in `useChatSessions.ts`, preserved pre-hydration mutations across `seedBaseline`, guarded `ensureUser`/`reset` with `isSeeded()`, and isolated account switch/logout (`test:r6-hydration` `8/8`).
- [x] `R6-03`: Implemented monotonic per-resource ACK tokens, delete tombstones, `sessionMutationVersions`, and strict `Array.isArray(appliedSessionIds)` (`[]` = zero sessions) (`test:r6-sync` `12/12`).
- [x] `R6-04`: Added generation-bound DOM commit tracking, separated `Browser Timings` / `Server Timings` in `AdminDebugView.tsx`, stale-generation overwrite guard, and fixed the ~5s `"Initializing neural generation process for model"` label (`test:r6-performance` `10/10`).
- [x] `R6-05`: Added `ActionKind` classification, removed fabricated `"Internal Monologue"` / analyzing copy, counted `Tools (N)` strictly from executed tools, returned `null` for trivial FAST/AUTO chat, restored `Thought for Ns` for real thinking metadata (`PW12`), and audited Stop (`test:r6-activity` `12/12`).
- [x] Wired `test:r6-*` and `test:batch-a-r6` into `package.json`, `scripts/run-ci-verification.mjs`, and `.github/workflows/ci.yml`; verified `npm run verify:ci` PASS and mocked Playwright `63/63` PASS.
- [x] Docs & Local Brain sync (`docs/engineering/BATCH_A_CORRECTIONS_R6.md`, `IMPLEMENTATION_PLAN.md`, `docs/TECHNICAL_DEBT.md`, `Project State.md`, `Tasks.md`, `Decisions.md`).
- [ ] Sync to Git, run hosted CI (`verify` + `persistence-integration` incl. `LIVE-DB-PW01–10`), independent source review, and live production retest.

---

## Post-P01-A-02 Emergency Corrections R7 (`R7-01`–`R7-09`) — 2026-12-23

- [x] `R7-01`–`R7-02`: Narrowed `PUT /api/user/state` lock scope (`'none'` / `'session_rows'` / `'user_row'`), batched session/message reads, and skipped cross-session stale rejection on session-only partial writes.
- [x] `R7-03`: Enforced `evaluateGenerationFinality()` in `ConversationMessageService.ts` (in-memory + SQL `notStoppedGuardSql` + non-empty `attachments` preservation) and abort re-check in `AgentIntegrationService.ts`.
- [x] `R7-04`–`R7-05`: Added per-session locks (`editingSessionsRef`, `regeneratingSessionsRef`), recoverable edit drafts (`devgenie_edit_draft_v1`), server-ack-before-commit UI preservation, and `operationId` notification deduplication in `useChatSessions.ts` and `useUIState.ts`.
- [x] `R7-06`–`R7-07`: Minimized immediate write payloads (`persistSessionSnapshot`, `handleSubmit`, `flushUserState`, `session_delete`, `buildKeepaliveSessionsPayload`) and added `SMALL/MEDIUM/LARGE/XLARGE` synthetic fixture benchmark (`r7Incremental.test.ts`).
- [x] `R7-08`: Added shared `src/shared/persistenceDiagnostics.ts`, `GET /api/user/state/diagnostics`, `timingsMs` forwarding in `chatGenerationCoordinator.ts`, and `PersistenceDiagnosticsCard` in `AdminDebugView.tsx`.
- [x] `R7-09`: Added `r7Persistence`, `r7Incremental`, `r7StopAndFinality`, `r7EditRegenerate`, `r7PostgresConcurrency` (`DBR7-01–10`), `e2e/emergencyCorrectionsR7.spec.ts` (`PW-R7-01–04`), and `e2e/liveDbRecoveryR7.spec.ts` (`LIVE-R7-PW01–10`); wired into `package.json`, `scripts/run-ci-verification.mjs`, `playwright.db.config.ts`, and `.github/workflows/ci.yml`.
- [x] Docs & Local Brain sync (`docs/engineering/BATCH_A_CORRECTIONS_R7.md`, `docs/engineering/AI_STUDIO_WORKFLOW.md` API key policy, `IMPLEMENTATION_PLAN.md` Section 37–38 incl. `P01-B-01` A–I, `docs/TECHNICAL_DEBT.md`, `Project State.md`, `Tasks.md`, `Decisions.md`).
- [ ] Sync to Git, run hosted CI (`verify` + `persistence-integration` incl. `test:r7-pg` & `LIVE-R7-PW01–10`), independent source review, real PostgreSQL concurrency verification, and live production retest (no external Notion writes performed).

---

## Post-P01-A-02 Targeted Corrections `R7.1` (`R7.1-01`–`R7.1-06`) — 2026-12-23

- [x] `R7.1-01`: Atomic `sessions` `setWhere` (`user_id` + `updated_at IS NULL OR excluded.updated_at >= sessions.updated_at`) + `.returning({ id })` fixing `DBR7-03` race (`test:r7-1-ordering` `ATOM01–10`, `test:r7-1-pg` `PG-R71-01–05`).
- [x] `R7.1-02`: `'user_after_provider_complete'` stopped reason, `mergePreservingModelAlias()` + SQL `modelUsedUpdateSql`, `COALESCE(..., false)`-guarded `messageFinalityGuardSql`, versioned post-sync recovery clearing, `stop-save` banner clearing on ack (`test:r7-1-finality` `FINAL01–16`).
- [x] `R7.1-03`: HMAC-scoped per-account diagnostics (`account_instance_local`, bounded LRU/FIFO buckets, JWT-only reads) cleared on switch/auth failure/logout (`test:r7-1-diagnostics` `DIAG01–10`).
- [x] `R7.1-04`: 10 independent `LIVE-R7-PW01–10` tests in `e2e/liveDbRecoveryR7.spec.ts` with fail-closed `requireDisposableDbUrl()` in `test.beforeAll`.
- [x] `R7.1-05`: Single-source `deriveActiveModelDisplayState()` across `ModelSelector`, `ChatWindow`, and `DevEngine`; unrestricted-key fix in `pickBestModelForContext()`; `currentModelRef` guard in `useModelSettings.ts` (`test:r7-1-model` `MODEL-R7-01–08`).
- [x] `R7.1-06`: Feature-Impact Review Rule in `AGENTS.md`, `LFR-01`–`LFR-10` planning checkpoint (docs only; no populated `docs/LEGACY_FEATURE_AUDIT.md`), `BATCH_A_CORRECTIONS_R7_1.md`, CI wiring across `package.json`, `run-ci-verification.mjs`, and `.github/workflows/ci.yml`.
- [ ] Sync to Git, run hosted CI (`verify` + `persistence-integration` incl. `test:r7-1-pg` & `LIVE-R7-PW01–10`), independent review, real PostgreSQL concurrency verification, and production Stop consistency retest (no external Notion writes performed).
- [ ] `LFR-01`–`LFR-10` legacy feature audit execution & recovery implementation remain paused until explicit owner authorization.

---

## Post-P01-A-02 Final CI & Real E2E Corrections `R7.2` (`R7.2-01`–`R7.2-04`) — 2026-12-24

- [x] `R7.2-03`: Built reusable test-only typed SSE fixture helper `e2e/helpers/controlledChatStream.ts` and `src/server/tests/r72ProtocolContract.test.ts` (`PROTO01–10`).
- [x] `R7.2-01`: Migrated `e2e/liveDbRecoveryR7.spec.ts` off unsupported `'token'` events to `'text'`, scoped `PW08` `503` strictly to `operationType === 'chat_stop'`, and updated Stop clicks to `getByTestId('stop-generation-btn')`.
- [x] `R7.2-02`: Added 8 independent real-DB browser scenarios `LIVE-R72-PW01`–`PW08` in `e2e/liveDbRecoveryR72.spec.ts` (`28` total real-DB tests in `playwright.db.config.ts`).
- [x] `R7.2-04`: Fixed `<ol>` dropping `start` attribute in `src/client/components/ChatMessage.tsx` and added `src/server/tests/r72MarkdownLists.test.ts` (`MD-R72-01–08`).
- [x] Wired `test:r7-2-protocol`, `test:r7-2-markdown`, and `test:batch-a-r7-2` into `package.json`, `scripts/run-ci-verification.mjs`, and `.github/workflows/ci.yml` (`persistence-integration` `22`→`25`, `test_pw_db` `5`→`8`).
- [x] Docs & Local Brain sync (`docs/engineering/BATCH_A_CORRECTIONS_R7_2.md`, `IMPLEMENTATION_PLAN.md` Section 40, `docs/TECHNICAL_DEBT.md`, `Project State.md`, `Tasks.md`, `Decisions.md`).
- [ ] Sync to Git, run hosted CI (`verify` + `persistence-integration` incl. `LIVE-DB-PW01–10`, `LIVE-R7-PW01–10`, `LIVE-R72-PW01–08`), independent review, and optional live retest of minor ~69 vs 68 observation (no external Notion writes performed).
- [ ] Next checkpoint: `LEGACY FEATURE AUDIT AND RECOVERY PLANNING` (`LFR-01`–`LFR-10`), paused until explicit owner authorization.

---

## Post-P01-A-02 Targeted Persistence & Test Contract Fix `R7.3` (`R7.3-01`–`R7.3-04`) — 2026-12-24

- [x] `R7.3-01`: Centralized `VALID_STOPPED_REASONS` + `isStoppedReason()` across `decodeMessageMetaFromAttachments`, `encodeMessageMetaIntoAttachments`, and `mergePersistedMessageMeta` in `src/shared/streamingProtocol.ts`; added table-driven regressions `FINAL17`–`FINAL21` in `src/server/tests/r71StopFinality.test.ts`.
- [x] `R7.3-03`: Kept production Markdown rendering untouched and updated `LIVE-R7-PW02` Context B assertion to scope to the stopped assistant message card verifying semantic `<ol><li>`, ordered visible text, `STOPPED` badge, and exact raw SQL content.
- [x] `R7.3-02` / `R7.3-04`: Added test-only sanitized diagnostics helper `e2e/helpers/liveDbDiagnostics.ts` + read-only `__prefixStats()` in `e2e/helpers/controlledChatStream.ts`, deterministic `gotoHydratedApp` waits, and `[LIVE-DB-R73-DIAG]` failure output on `LIVE-R7-PW01`, `LIVE-R7-PW02`, `LIVE-R72-PW01`, and `LIVE-R72-PW08`.
- [x] Docs & Local Brain sync (`docs/engineering/BATCH_A_CORRECTIONS_R7_3.md`, `IMPLEMENTATION_PLAN.md` Section 41, `docs/TECHNICAL_DEBT.md`, `Project State.md`, `Tasks.md`, `Decisions.md`).
- [ ] Sync to Git, run hosted CI (`verify` `67/67` + `persistence-integration` `28/28` real PG Playwright), and perform independent review (no external Notion writes performed).
- [ ] Next checkpoint: `LEGACY FEATURE AUDIT AND RECOVERY PLANNING` (`LFR-01`–`LFR-10`), paused until explicit owner authorization.

---

## Post-P01-A-02 Emergency Corrections `R7.4` (`R7.4-01`–`R7.4-04`) — 2026-12-24

- [x] `R7.4-01`: Added worker-scoped `e2e/fixtures/liveDbWorkerFixture.ts` (`createWorkerPoolOwner` + `appPoolLifecycle`) and removed premature spec-level `appPool.end()` from `liveDbPersistence.spec.ts`, `liveDbRecoveryR7.spec.ts`, and `liveDbRecoveryR72.spec.ts`.
- [x] `R7.4-02`: Extended `incrementalSyncTracker.ts` with desired-hash/version/in-flight conflict tracking, updated `useChatSessions.ts` debounced auto-sync (live diff + bounded post-ACK reconcile), and strengthened `postA02Regressions.spec.ts` Scenario A ordering.
- [x] `R7.4-03`: Isolated `abortControllerRef` on Stop, guarded same-ms session ID collisions, added `__prefixCleanupAll()` + stream counters, and hardened `LIVE-R72-PW05` with `gotoHydratedApp` and `runSafeCleanup()`.
- [x] `R7.4-04`: Extended `e2e/helpers/liveDbDiagnostics.ts` to emit redacted `[LIVE-DB-R74-DIAG]` lifecycle diagnostics.
- [x] Added `src/server/tests/r74Corrections.test.ts` (`POOL01–06`, `PREF01–10`, `CONC01–04`), wired into `package.json` (`test:r7-4`, `test:batch-a-r7-4`) and `scripts/run-ci-verification.mjs`.
- [x] Docs & Local Brain sync (`docs/engineering/BATCH_A_CORRECTIONS_R7_4.md`, `IMPLEMENTATION_PLAN.md` Section 42, `docs/TECHNICAL_DEBT.md`, `Project State.md`, `Tasks.md`, `Decisions.md`).
- [ ] Sync to Git, run hosted CI (`verify` `67/67` + `persistence-integration` `28/28` real PG Playwright), and perform independent source review (no external Notion writes performed).
- [ ] Next checkpoint: `LEGACY FEATURE AUDIT AND RECOVERY PLANNING` (`LFR-01`–`LFR-10`), paused until explicit owner authorization.




---

## Post-P01-A-02 `R7.5` Targeted Corrections (`R7.5-01`–`R7.5-03`) — 2026-12-24

- [x] `R7.5-01`: Reproduced all 3 cancellation defects, added `GenerationCancellationRegistry` + `resolveStopSessionId()`, removed `activeStreamRunIdRef.current` fallback and cross-session `abortControllerRef.current` abort in `useChatSessions.ts`, and passed `currentSessionId` from `ChatWindow.tsx:628`.
- [x] `R7.5-02`: Added unconditional `npm run test:batch-a-r7-4` and `npm run test:batch-a-r7-5` steps to `.github/workflows/ci.yml`, registered `test:r7-5` / `test:batch-a-r7-5` in `package.json` and `scripts/run-ci-verification.mjs`, and added dependency-free `scripts/verify-ci-coverage.mjs`.
- [x] `R7.5-03`: Added `src/server/tests/r75Corrections.test.ts` (`CANCEL01–10`, `CI-DRIFT01–06`, `RACE01–08`) and `e2e/r75Corrections.spec.ts` (`R75-PW01`–`R75-PW04`, mocked Playwright suite `67` → `71`).
- [x] Docs & Local Brain sync (`docs/engineering/BATCH_A_CORRECTIONS_R7_5.md`, `IMPLEMENTATION_PLAN.md` Section 43, `docs/TECHNICAL_DEBT.md`, `Project State.md`, `Tasks.md`, `Decisions.md`).
- [ ] Sync to Git, run hosted CI (`verify` `71/71` + `persistence-integration` `28/28` real PG Playwright), and perform independent source review (no external Notion writes performed).
- [ ] Next checkpoint: `LEGACY FEATURE AUDIT AND RECOVERY PLANNING` (`LFR-01`–`LFR-10`), paused until explicit owner authorization.

---

## In-Place Context Refresh & `LFR-01`–`LFR-10` Audit Checkpoint — 2026-12-24

- [x] Verified latest `main` commit `5366320fee0b88c815f66166d6fcd07a0171c8b7` and hosted CI `51577176699` (`SUCCESS`, jobs `159409967541` & `159409967995`) via read-only GitHub API; honestly logged Notion as `NOTION_READ_BLOCKED`.
- [x] Completed source audit across all 10 domains + 6 historical commits (`docs/LEGACY_FEATURE_AUDIT.md`, `docs/TOOL_CAPABILITY_MATRIX.md`).
- [x] Expanded root `FEATURE_INVENTORY.md` (`FI-*` mapping all `100` `featureCheckList.md` items), created `docs/FEATURE_RECOVERY_PLAN.md` (`REC-01`–`REC-16`), and created `docs/FEATURE_REGRESSION_MATRIX.md`.
- [x] Created compact `docs/brain/CURRENT_CONTEXT.md`, added Section 5 In-Place Context Refresh policy to `AGENTS.md`, and synced `IMPLEMENTATION_PLAN.md` Section 44, `docs/TECHNICAL_DEBT.md`, `AI_STUDIO_WORKFLOW.md`, and Local Brain docs.
- [ ] Independent review of `LFR-01`–`LFR-10` documentation checkpoint & optional manual external Notion sync.
- [ ] Explicit owner authorization before starting any recovery batch (`P01-C-01` → `P01-A-05` → `P01-A-06` → `P01-A-03` → `P01-A-04`), keeping `find-skills` before `P01-C` and interactive prototype approval before `P03-A`.

---

## `LFR-R1` — CI Export Hygiene & Feature Traceability (`ACCEPTED / CLOSED`) — 2026-12-25

- [x] `LFR-R1-01`: Removed unreferenced `public/assets/aistudio/image_9c563855.png` and empty `public/assets/aistudio/` + `public/assets/` (`public/favicon.svg` and `p01a01SecretIsolation.test.ts` preserved).
- [x] `LFR-R1-02`: Shared `FORBIDDEN_PUBLIC_BOUNDARY_RULES` between `scripts/verify-build-security.mjs` and read-only `scanExportHygiene()` in `scripts/verify-portability.mjs`; added deterministic clean/contaminated fixture test `R53.8` in `src/server/tests/p01ReviewR53.test.ts`; required final `npm run verify:portability` export hygiene check in `AGENTS.md` and `docs/engineering/AI_STUDIO_WORKFLOW.md`.
- [x] `LFR-R1.1` (`LFR-R1-F01` — **`ACCEPTED AS SUPERSEDED CORRECTIVE ITERATION`**): Unified `scanExportHygiene()` traversal across workspace, `public/`, and `dist/` with shared `isTransientReportDir()` / `isTransientArtifactFile()` helpers, `/(?:^|\.)trace\.zip$/i`, nested report/auth dir detection, symlink-loop/escape skip, deduplication, and `R53.9`–`R53.10` regressions.
- [x] `LFR-R1.2` (`LFR-R1.1-F01` — **`ACCEPTED / CLOSED`** @ `a71dfab20efd2dc7e24a7debc6e392f411bfc026`): Scoped `WORKSPACE_SKIP_DIR_NAMES` strictly to `scanZone === 'workspace'` preserving `public/` and `dist/` boundary scans; added `R53.11` Matrices A–G (`37` rejections, `22` allowed paths).
- [x] `LFR-R1-03`: Added exact 100-row checklist cross-reference (`CL-001`–`CL-100`: `98` `☑`, `1` `◐`, `1` `☐`) and split sub-capability `FI-*` IDs in `FEATURE_INVENTORY.md` (`featureCheckList.md` unchanged).
- [x] `LFR-R1-04` & Formal Closure (`2026-12-25`): Reconciled companion docs with owner-supplied hosted CI `51833560829` (`SUCCESS`), independent scanner verification (`16/16` + `20/20 PASS`), production smoke test (`12/13 PASS`, `PROD-01`–`04` logged in `docs/TECHNICAL_DEBT.md`), and created proposed strategic roadmap [`docs/PRODUCT_ROADMAP.md`](../../PRODUCT_ROADMAP.md). *(Historical CI `51770274248` preserved as historical failure evidence only.)*
- [ ] **Owner Review of Proposed Roadmap (`DEC-PROP-01`–`05`)**: Authorize the next single scoped batch (recommended: `P01-C-01` after `find-skills` discovery check; all paused/future milestones remain unchecked and unauthorized).
- [ ] **Optional Low-Priority Landing Polish (`PROD-01`–`04`)**: Unscheduled; pending owner brand decision (`DEC-PROP-04`).

---

## Bounded Maintenance: Provider Recovery & `PRC-01` — 2026-12-26

- [x] Provider recovery implementation (`ee6ac9a65547ecbb2b051bfed2f681c351584902`, `READY` on Vercel): OpenRouter/OpenAI/NVIDIA key validation, NVIDIA server chat adapter, duplicate stopped UI/Retry suppression.
- [x] Independent production testing (`OWNER_SUPPLIED_INDEPENDENT_PRODUCTION_EVIDENCE`, [`docs/TECHNICAL_DEBT.md`](../../TECHNICAL_DEBT.md)): `PR-01` NVIDIA inference `PASS`, `PR-02` `N73` stop-before-text `PASS`, `PR-03` `N73 Retry` `PASS`, `PR-04` OpenRouter `O84` `PASS` (mid-gen cancel `NOT_VERIFIED`), `PR-05` `N74` partial cancel `PASS` client-side (upstream cancel `NOT_VERIFIED`), `PR-06` provider switch `PASS`, `PR-07` Admin Console success/stop diagnostics `PASS` (error-path `NOT_VERIFIED`).
- [x] `PRC-01` cleanup & evidence sync: removed `public/assets/aistudio/image_{096d4d1c,5d0dfa25,7fcc8b44}.png`, matching `dist/` copies & empty parent dirs (`public/favicon.svg` preserved); minimal screenshot/handoff clarification in `docs/engineering/AI_STUDIO_WORKFLOW.md`; synced Local Brain & `docs/TECHNICAL_DEBT.md`.
- [ ] **Independent source review & protected test baseline acceptance** (`src/server/tests/p01a01SecretIsolation.test.ts`: `b391db6f...c451` → `7013446d...d160`).
- [ ] **Exact-commit hosted CI & corrected deployment verification** for `SEC-01` cleanup and provider recovery.
- [ ] **Open investigation debt** (`docs/TECHNICAL_DEBT.md`): `PERF-01` (TTFT to public text), `PERF-02` / `PROD-09` (OpenRouter `458` models UI latency), `PERF-03` (persistence ack latency), `OBS-01` (missing stopped server timing), `UI-01` (transient Stop control), `PROD-05`, `PROD-10`.
- [ ] **`P01-C-01` and all later milestones remain paused** until explicit owner authorization.

---

## Bounded Maintenance: `PRC-01.1` Targeted Corrections & Self-Learning Hardening — 2026-12-26

- [x] `PRC-F01`: Updated `e2e/batchACorrectionsR1.spec.ts` (`PW06`, `PW08`) to target error-card-scoped `message-inline-retry-btn`, preserving assertions and stopped-turn header Retry tests (`ChatMessage.tsx` and `useChatSessions.ts` untouched).
- [x] `PRC-F02`: Centralized redaction-before-truncation across `BrainGovernance.ts`, `NotionBrainService.ts`, and `sync-lessons-to-notion.ts` (titles, audit payloads, IDs, diagnostics, empty-after-redaction rejection).
- [x] `PRC-F03`: Implemented full Notion cursor pagination (`startCursor`/`start_cursor`, fail-closed) and shared safe canonical identity in `src/server/services/brain/lessonSyncHelper.ts`.
- [x] `PRC-F04`: Wired `test:provider-key-validation` (`9/9`) and `test:brain-learning-sync` (`31/31`) into `package.json`, `scripts/run-ci-verification.mjs`, `.github/workflows/ci.yml`, and `scripts/verify-ci-coverage.mjs`.
- [x] `PRC-F05`: Recorded 6 reusable lessons in `docs/brain/pages/Lessons.md` and reconciled `ca4fb679` (`20` actual paths), CI `51938789863` (`69/71` mocked PW failure, PG `SUCCESS`), and Local Brain docs.
- [ ] **Independent review & exact-commit hosted CI** for `ee6ac9a6`, `PRC-01`, and `PRC-01.1` (including hosted Playwright `71/71`, since local Chromium is absent).
- [ ] **Protected test baseline acceptance** for `src/server/tests/p01a01SecretIsolation.test.ts` (`7013446d...d160`).
- [ ] **`P01-C-01` and all later milestones remain paused** until explicit owner authorization.

---

## Bounded Maintenance: `PRC-01.2` Notion Sync Final Corrections — 2026-12-26

- [x] Reproduced `PRC-01.1-F01` (`created: 1, skipped: 1`) and `PRC-01.1-F02` Fixtures A/B/C/missing-`has_more` (`status: OK, writes: 1`) pre-fix against `157757fd` source state.
- [x] `PRC-01.1-F01`: Implemented durable sanitized `[id:<12hex>]` tag for unambiguous >120-char titles (short titles unchanged, zero schema change), cross-run idempotency, and `REVIEW_REQUIRED` / `LESSON_IDENTITY_AMBIGUOUS` handling (`src/server/services/brain/lessonSyncHelper.ts`, `scripts/sync-lessons-to-notion.ts`).
- [x] `PRC-01.1-F02`: Implemented strict fail-closed pagination validation (`validatePaginationPageResponse` + record validation in `fetchExistingLessonRecords`) with atomic zero-write abort on any page failure.
- [x] Added `N21`–`N25` regression groups to `src/server/tests/brainLearningSync.test.ts` (`36/36` passing, preserving all `31` prior tests untouched).
- [x] Recorded 2 durable lessons in `docs/brain/pages/Lessons.md` and reconciled Local Brain / `docs/TECHNICAL_DEBT.md` / `IMPLEMENTATION_PLAN.md` Section 48.
- [ ] **Final independent review, exact-commit hosted CI, post-deploy smoke & owner acceptance** for provider recovery, `PRC-01`, `PRC-01.1`, and `PRC-01.2`.
- [ ] **Protected test baseline acceptance** for `src/server/tests/p01a01SecretIsolation.test.ts` (`7013446d...d160`).
- [ ] **`P01-C-01` and all later milestones remain paused** until explicit owner authorization.

---

## Bounded Maintenance: `PRC-02` Production Reliability & Targeted Corrections — 2026-12-26

- [x] `PRC-02-01` (`HIGH`): Stop/Retry/Reload duplicate assistant response guards (`ChatController.ts`, `AgentIntegrationService.ts`, `ConversationMessageService.ts`, `UserController.ts`, `useChatSessions.ts`).
- [x] `PRC-02-02` (`MEDIUM`): Autocomplete bounded server timeout (`<= 8s`), client `AbortController`, slash/min-length guards, and non-Google provider gating (`KeyAndAiHelperController.ts`, `geminiService.ts`, `useChatSessions.ts`).
- [x] `PRC-02-03` (`MEDIUM`): Mid-stream `abortSignal` check kept; synthetic `{ thought: true }` emission for unverified raw OpenAI-compatible reasoning deltas reverted in `PRC-02.1` (`F04`).
- [x] `PRC-02-04` (`MEDIUM`): Desktop `1363×936` flex/scroll containment fixes (`DevEngine.tsx`, `Sidebar.tsx`; protected `ChatWindow.tsx` untouched).
- [x] `PRC-02.1-F01` (`HIGH`): `RunScopedSupersessionTracker` + fail-closed `selectValidatedSupersededIds` using finality-preserved attachment metadata.
- [x] `PRC-02.1-F02` (`HIGH`): Semantic `evaluateChatFinalSiblingWrite` retry ordering via `__dgMeta` lineage, DB-first cache writes, DB-authoritative `getSessionMessages`, and session-row-first lock order.
- [x] `PRC-02.1-F03` (`HIGH`): Behavioral `src/server/tests/prc02Reliability.test.ts` (`22/22 PASS`, incl. `CI-PRC02-01`–`08`), `src/server/tests/prc02Postgres.test.ts` (`PRC02-PG-01`–`08`), `e2e/prc02Reliability.spec.ts` (`PRC02-PW01`–`PW03`), and registration across `package.json`, `scripts/run-ci-verification.mjs`, `scripts/verify-ci-coverage.mjs`, and `.github/workflows/ci.yml`.
- [x] `PRC-02.1-F04` (`MEDIUM`): Zero reasoning sentinel leakage & incremental content barrier verified.
- [ ] **Schema-level Case E-cancelled turn fencing**: `BLOCKED_PENDING_OWNER_APPROVAL` (requires DB migration).
- [ ] **Independent source review, exact-commit hosted CI (incl. `test:prc02-pg` & Chromium `e2e/prc02Reliability.spec.ts`), production requalification & owner acceptance** (`PRC-02` remains `OPEN`).
- [ ] **`P01-B`, `P01-C`, `P02`, `P03`, and all later milestones remain paused** until explicit owner authorization.

---

## Bounded Maintenance: `PRC-02.3` Terminal State Safety, History Interaction, Transaction Rollback Verification & Option A Assessment — 2026-12-27

- [x] `PRC-02.3-01` (`PRC-02.2-F01` — HIGH): Enforced `isSuccessfulCompletedTerminalReplacement` across `selectValidatedSupersededIds`, `UserController`, `RunScopedSupersessionTracker.consumeForTerminal`, `evaluateChatFinalSiblingWrite`, and `ConversationMessageService`; added `T01`–`T25` (`25/25 PASS`) and `PRC02-PG-12` (`BLOCKED` locally).
- [x] `PRC-02.3-02` (`PRC-02.2-F02` — HIGH): Added semantic `aria-expanded` / `#sidebar-history-archive` / `history-archive-list` hooks in `Sidebar.tsx`, hardened `openHistorySession` (`LIVE-R72-PW03` byte-for-byte untouched), and added `H01`–`H14` (`7/7` × 3 repeats, full mocked PW `78/78 PASS`).
- [x] `PRC-02.3-03` (`PRC-02.2-F03` — HIGH test integrity): Replaced unpinned SQL rollback snippet in `PRC02-PG-08` with pinned-client check and added `PRC02-PG-11` (`PG-RB01`–`10`) real `ConversationMessageService.saveMessage` `db.transaction` rollback suite (`BLOCKED` locally: `DATABASE_URL` unset).
- [x] `PRC-02.3-04` (READ-ONLY): Completed Option A feasibility assessment (`A01`–`A15`, Options A/B/C/D comparison; zero Option A implementation).
- [ ] **Independent source review, exact-commit hosted CI (incl. real PG `PRC02-PG-01..12` & `LIVE-R72-PW05`), production requalification & owner acceptance** (`PRC-02` remains `OPEN`).
- [ ] **Snapshot preflight (ENG-02B)**: Verify all six sources under `docs/engineering/skills/` after import, after workspace recreation and on GitHub after authorized sync. Confirm bootstrap restores 18 pinned downloads without committing `agents/`.

---

## Bounded Maintenance: `PRC-02.4` Engineering Asset Recovery & Persistence Acknowledgement Integrity — 2026-12-27

- [x] `PRC-02.4-01` (`PRC-02.3-F01` — CRITICAL): Recovered all 6 missing `.agents/*` files byte-for-byte from `88ad65a689cd61c7f33d99a6b5cda3d01145fbab`, verified exact SHA-256 hashes, ran `bootstrap:skills` (`9` skills / `18` assets), `verify:skills`, and `verify:portability` (`LOCAL_FILES_VERIFIED`, `EXPORT_PERSISTENCE_UNCONFIRMED`, `REMOTE_GIT_CONFIRMATION_PENDING`).
- [x] `PRC-02.4-02` (HIGH): Documented asset-loss investigation, recovery procedure, and preflight checks in `docs/engineering/AI_STUDIO_WORKFLOW.md` only.
- [x] `PRC-02.4-03` (`PRC-02.3-F02` — HIGH): Reproduced all 3 false-positive `message_saved` ACK paths RED; implemented `saveMessageWithOutcome()` with `.returning({ id: messages.id })` (`ConversationMessageService.ts`) and fail-closed `message_saved` gating on completion + error paths (`AgentIntegrationService.ts`) with zero client/SSE protocol changes; added `ACK01`–`ACK24` (`49/49 PASS`) and guarded real-PG `PRC02-PG-13`.
- [ ] **Independent source review, exact-commit hosted CI (incl. `PRC02-PG-13` real PG & export persistence verification), production requalification & owner acceptance** (`PRC-02` remains `OPEN`).
- [ ] **`P01-B`, `P01-C`, `P02`–`P12` remain paused** until explicit owner authorization (`NOTION_READ_BLOCKED` / `NOTION_SYNC_SKIPPED`).

---

## Bounded Maintenance: `PRC-02.5` Final Persistence & Logging Hardening (`Post-ENG-01`) — 2026-12-28

- [x] `F01` (HIGH): Reproduced raw DB error/identifier/content leaks RED across 10 original sinks; replaced 6 sinks in `ConversationMessageService.ts` and 5 sinks in `AgentIntegrationService.ts` (incl. `user_message_persist`) with flat allowlisted diagnostic helpers (`log=[]` GREEN across all 11 sinks); added `LOG01`–`LOG10`.
- [x] `F02` (`PROD-05` — MEDIUM): Fixed `pendingSyncRevisionRef` lag in `useChatSessions.ts` (`flushUserState` & `dispatchAutoSync` accepted branches) matching hydration; documented process-local `userStateRevisions` `Map` and why no blind auto-retry was added for non-OCC preference/skill writes; added `SYNC01`–`SYNC14`.
- [x] `F03` (`A05` / Option A — READ-ONLY): Completed architecture qualification (`B REQUIRES_ADDITIONAL_DURABLE_STATE`; zero migration, zero `R7-05` change, zero hidden JSONB markers); added characterization tests `A05-01`–`A05-14`.
- [x] Fresh local checks: `test:prc02-reliability` **`87/87 PASS`**, `verify:ci` **`PASS`**, mocked Chromium Playwright **`78 passed (4.0m)`**, PG discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [ ] **Owner decision on `F03` (`A05`)**: Authorize bounded `sessions.metadata` JSONB fencing vs. physical schema migration and whether to alter `R7-05` for Option A.
- [ ] **Independent source review, exact-commit hosted CI (incl. real PG & `28` DB PW tests), AI Studio `agents/` export round-trip check, production requalification & owner acceptance** (`PRC-02` remains `OPEN`; `NOTION_SYNC_SKIPPED`).

---

## Bounded Maintenance: `PRC-02.6` Queued Sync, Real PostgreSQL Qualification & Safe Diagnostics — 2026-12-28

- [-] `F01` (`PARTIAL` — Queued Stale Sync): Added bounded epoch-guarded session-only rescue (`debounced-session-rescue`) on mixed-batch `staleIgnored` and checked `dirtyIds` before `rev <= syncedRevisionRef.current` in `flushWithKeepalive` (`useChatSessions.ts`); no blind `clientRevision` bump over potentially fresher server preferences (`PRC026-Q01`–`Q10`, `PRC026-PW01`).
- [x] `F02` (Tests Only — `A05` remains `KNOWN_GAP / UNRESOLVED`): Added real-PG qualification tests `PRC02-PG-14`–`25` in `src/server/tests/prc02Postgres.test.ts` (zero runtime changes, zero migrations, zero JSONB fencing, zero `R7-05` changes; execution `BLOCKED_ENVIRONMENT`).
- [x] `F03` (`LOCALLY_VERIFIED` — SQLSTATE Allowlist): Replaced open `SQL_STATE_PATTERN` regex in `ConversationMessageService.ts` with finite `REVIEWED_PG_SQLSTATES` allowlist (`X9Q7Z` & `EPIPE` rejected; transport classification preserved; `DIAG26-01`–`06`).
- [x] Fresh local checks: `test:prc02-reliability` **`103/103 PASS`**, `verify:ci` **`PASS`** (regenerated `api/index.js`), mocked Chromium PW **`79 passed (4.1m)`**, PG discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [ ] **Owner decisions**: `A05` durable fencing strategy (`R7-05` Option A vs. bounded metadata vs. migration) and server-side preference OCC for `F01` (`PRC-02` remains `OPEN`; `NOTION_SYNC_SKIPPED`).

---

## Bounded Maintenance: `PRC-02.8` Preference Persistence & Keepalive Isolation — 2026-12-28 / 2026-12-29

- [x] `PRC-02.8-R0` (Pinned 6-File Recovery): Restored all 6 tracked `agents/*` files byte-for-byte from `dd885262232f3cfece8ea7d0c3d171eaf1c6bdea` (SHA-256 verified `6/6`; re-restored `2026-12-29` after second AI Studio session deletion); `bootstrap:skills` (`18/18` assets) & `verify:skills` `PASS`; `EXPORT_PERSISTENCE_UNCONFIRMED`.
- [x] `PRC-02.8-F01` (`LOCALLY_VERIFIED`): Separated preference-only auto-sync from 300ms session debounce via `shouldDispatchPreferenceSyncImmediately` + `50ms` coalesce timer (`useChatSessions.ts`, preserves atomic `activeKeyId -> currentModel` pair for `R75-PW04` & literal `coalesceKey` strings for `r4Sync.test.ts:33`); added `syncQueueRef.current.resetForAccountSwitch()` on unmount (fixes real cross-account leak caught by `PRC027-PW04`). Unacknowledged navigation durability remains best-effort; `R7-02` keepalive stays dirty-session-only.
- [x] `PRC-02.8-F02` (`LOCALLY_VERIFIED`): Failed closed in `buildKeepaliveSessionsPayload` on explicit `[]` / empty dirty IDs; added `resolveKeepaliveFlushPlan` with identical-body dedup (`lastKeepaliveSnapshotRef`); removed `dirtyIds.length > 0 ? dirtyIds : undefined` fallback in `flushWithKeepalive`.
- [x] `PRC-02.8-F03` (`LOCALLY_VERIFIED`): Added `PRC028-P01`–`P12`, `PRC028-K01`–`K14`, `PRC028-PW01`–`PW06`; updated superseded `SYNC14`/`PRC026-Q09`/`PRC027-B05` & `PRC027-PW02`/`PW03`/`PW05` fixtures; captured RED-before-GREEN proof (`PW01`, `PW02`, `PW03`, `PW06`, empty `dirtyIds=[]`).
- [x] Fresh local checks: `typecheck`/`lint` `PASS`, `test:prc02-reliability` **`136/136 PASS`**, isolated `verify:ci` **`PASS`** (`api/index.js` untouched), 7 core PW specs **`67/67`**, `r75Corrections` **`4/4`**, `prc02Reliability` `19/20` + `PW04` `3/3`, final post-`coalesceKey`-edit targeted PW check **`12/12`**, real PG **`BLOCKED_ENVIRONMENT`** (`28 tests in 3 files` discovered).
- [ ] **Owner decisions & gates**: Proposed `ENG-02` asset-loss guard, `PROD-05` server-side preference OCC, `A05` durable fencing strategy, exact-commit hosted CI (incl. real PG), production requalification & owner acceptance (`PRC-02` remains `OPEN`; `NOTION_SYNC_SKIPPED`).

---

## Bounded Maintenance: `PRC-02.9` Preference Durability, Keepalive Failure Recovery & Post-`ENG-02B` Hygiene — 2026-12-29

- [x] `PRC-02.9-R0` (Exact 8-File Cleanup — `PASS`): Deleted all 8 obsolete files under `agents/`; verified `8/8` absent (shell + native `list_dir`), `AGENTS_TOTAL_FILES=18`, `AGENTS_NON_CACHE_COUNT=0`, `6/6` canonical `docs/engineering/skills/*` SHA-256 unchanged, `bootstrap:skills` (`0/0/18`), `verify:skills` `PASS`, `verify:portability` `PASS`.
- [-] `PRC-02.9-F01` (`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS`): Retained `50ms` preference coalesce + `shouldDispatchPreferenceSyncImmediately` for atomic `activeKeyId -> currentModel` updates (`R75-PW04`); real reload while PUT is received but uncommitted (`PRC029-PW01`) still loses unacknowledged changes without prohibited storage/`keepalive`/`sendBeacon`/server changes (`PRC029-P01`–`P08`).
- [x] `PRC-02.9-F02` (`LOCALLY_VERIFIED`): Replaced pre-fetch `lastKeepaliveSnapshotRef` poisoning with `createKeepaliveDeduplicationTracker()`, `classifyKeepaliveResponse()`, and dual-FNV-1a `fingerprintKeepaliveToken()` (`chatGenerationCoordinator.ts`, `useChatSessions.ts`); releases identical snapshots on sync throw, async rejection (zero `unhandledrejection`), abort, HTTP `500`/`503`/`429`, or non-accepted `200`/`204`; suppresses `401`/`403` retries for same token fingerprint+body; guards late callbacks with monotonic `attemptId`+`epoch`; preserves `R7-02` isolation.
- [x] `PRC-02.9-F03` (`LOCALLY_VERIFIED`): Added `PRC029-P01`–`P08`, `PRC029-K01`–`K14`, `PRC029-PW01`–`PW08`; RED-before-GREEN reproduced (`PW04` HTTP 503 dedup poison, `PW05` `unhandledrejection`, `PW06` non-accepted HTTP 200 dedup poison).
- [x] Fresh local checks: `test:prc02-reliability` **`158/158 PASS`**, `typecheck`/`lint`/`vite build` `PASS`, isolated `verify:ci` **`49/49 PASS`** (`api/index.js` untouched), `PRC029-PW01..PW08` `--repeat-each=3` **`24/24 PASS`**, full mocked PW **`97/99 PASS`** (`PRC027-PW05` passed `5.8s` on rerun; pre-existing `PRC02-PW03:569` race untouched), PG discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [ ] **Owner decisions & gates**: Independent source review of `PRC-02.9`, exact-commit hosted CI (incl. real PG), `ENG-02B` reverse GitHub round-trip & genuine workspace recreation, `PROD-05` server-side preference OCC, `A05` durable fencing strategy, pre-existing `PRC02-PW03:569` test race, production requalification & owner acceptance (`PRC-02` remains `OPEN`; `NOTION_SYNC_SKIPPED`).

---

## Bounded Maintenance: `PRC-02.10` Provider/Model Preference Persistence & Stale Revision Investigation — 2026-12-29

- [x] `PRC-02.10-F01` (`LOCALLY_VERIFIED` client fix + out-of-scope finding): Fixed `useModelSettings.ts` (`wasStateLoadedRef` + `isHydrationTransition`) preserving authoritative server-hydrated `liveCurrentModel` when `localStorage` is stale/blocked (`PRC0210-P01`, `PRC0210-PW-O` RED→GREEN). Documented out-of-scope `ModelController.ts:107` / `modelSelectionPolicy.ts:165–167` NVIDIA/catalog prefix mismatch (`PRC0210-P10`).
- [x] `PRC-02.10-F02` (`LOCALLY_VERIFIED` client diagnostics; `PROD-05` server root cause `OPEN`): *Historical framing corrected in `PRC-02.11`*: `UserController.ts:62` process-local `userStateRevisions` `Map` is a `SOURCE_CONFIRMED` architectural risk & `LOCALLY_REPRODUCED` modeled failure (NOT independently proven to have caused the `75cc65cf` ~343 ms rollback). Fixed silent drop in `useChatSessions.ts` `dispatchAutoSync` with sanitized `console.warn` matching `flushUserState:2692` and finite-revision guard (`PRC0210-R03/R04`, `PRC0210-PW-H/J` RED→GREEN); preserved non-blind-retry (`SYNC03`, `PRC026-Q01/Q04/Q06/Q07/Q10`).
- [x] `PRC-02.10-F03` (`LOCALLY_VERIFIED`): Added `PRC0210-P01..P16`, `R01..R16`, `K01..K06`, and `PRC0210-PW-A..O` (flat `/api/auth/me`). Verified: `test:prc02-reliability` **`196/196 PASS`**, `typecheck`/`lint`/`vite build` + 16 suites + `verify-ci-coverage.mjs` **`PASS`**, isolated `verify:ci` **`PASS`** (`api/index.js` untouched), `PRC0210-PW-A..O` `--repeat-each=3` **`45/45 PASS`**, full mocked PW **`114/114 PASS`** (`58/58` + `56/56`), PG discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [ ] **Owner decisions & gates**: Independent source review of `PRC-02.10`, exact-commit hosted CI (incl. real PG), `PROD-05` architectural fix (durable `users.state_revision` + `user_preferences.updated_at` OCC), `A05` durable fencing strategy, `ENG-02B` reverse GitHub round-trip & workspace recreation, production requalification & owner acceptance (`PRC-02` remains `OPEN`; `NOTION_SYNC_SKIPPED`).

---

## Bounded Maintenance: `PRC-02.11` Model Selection Durability, Reload Regression & Catalog Compatibility — 2026-12-30

- [-] `PRC-02.11-F01` (`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS`): Added pure `isModelOnlyPreferenceChange` (`chatGenerationCoordinator.ts`) + `lastDispatchedPrefsSnapshotRef` (`useChatSessions.ts`) for immediate `0ms` model-only dispatch while keeping `50ms` coalescing for provider/key/theme switches (`R75-PW04`). Honest pre-commit reload loss boundary remains (`PRC0211-PW01`/`PW02`/`PW05`).
- [x] `PRC-02.11-F02` (`LOCALLY_VERIFIED`): Audited `PRC0210` tests (`PRC0210-PW-C` mock-accepted vs true pre-dispatch reload); added transaction-aware `setupPrc0211Backend` (receipt, `commitGate`, `responseGate`, `catalogGate`, `olderAckGate`) and `PRC0211-PW01`–`PW20` + `PRC0211-P01`–`P05`.
- [x] `PRC-02.11-F03` (`LOCALLY_VERIFIED`): Fixed `modelSelectionPolicy.ts` publisher-prefix catalog compatibility for explicitly authorized namespaced non-proprietary-Google models on multi-publisher hosts (plus matching `deepseek`/`anthropic` families) with strict deny-wins, fail-closed, `google`, and `openrouter` isolation (`PRC0211-C01`–`C20`, `PRC0210-P10` updated).
- [x] Fresh local checks: RED (`8` F03 unit + `8` PW) → GREEN: `test:prc02-reliability` **`221/221 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, isolated `/tmp/prc0211-ci-verify` `verify:ci` + `verify-ci-coverage.mjs` **`PASS`** (`api/index.js` untouched), `PRC0211-PW01..PW20` `--repeat-each=3` **`60/60 PASS`**, `r75Corrections.spec.ts` **`4/4 PASS`**, full mocked PW 3 sequential shards **`134/134 PASS`** (`47 + 74 + 13`), PG discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [ ] **Owner decisions & gates**: Independent source review of `PRC-02.11`, exact-commit hosted CI (incl. real PG), `PROD-05` architectural fix (durable `users.state_revision` + `user_preferences.updated_at` OCC), pre-commit preference durability Option A–E decision, `A05` durable fencing strategy, `ENG-02B` reverse GitHub round-trip & workspace recreation, production requalification & owner acceptance (`PRC-02` remains `OPEN`; `NOTION_SYNC_SKIPPED`).

---

## Bounded Maintenance: `PRC-02.12` Explicit Model Selection, Dispatch Qualification, Compatibility Containment & Pending Preference Assessment — 2026-12-30

- [-] `PRC-02.12-F01` (`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS`): Reclassified `PRC0211-PW01` (HTTP `503` rejection, not pre-dispatch) and qualified `D0–D11` via `PRC0212-R01..R12` (`--repeat-each=3` `36/36 PASS`). No client mutation-loss defect found inside `dispatchAutoSync` / `syncQueue` / `tracker`; no root cause claimed for the `468 ms` prod reload observation.
- [x] `PRC-02.12-F02` (`LOCALLY_VERIFIED`): Added `createExplicitModelIntentTracker()` + `shouldDispatchModelSyncImmediately()` (`chatGenerationCoordinator.ts`), wired in `DevEngine.tsx` (`ChatWindow.tsx` & `ModelsView.tsx` byte-for-byte untouched), and gated `0ms` fast path in `useChatSessions.ts` on explicit intent (`PRC0212-I01..I18`, `PRC0211-P05` updated).
- [x] `PRC-02.12-F03` (`LOCALLY_VERIFIED`): Restricted `MULTI_PUBLISHER_CATALOG_PROVIDERS` strictly to `new Set(['nvidia'])`, removed `deepseek`/`anthropic` substring exceptions, hardened `isNamespacedThirdPartyModel()` (`PRC0212-C01..C24`, `PRC0211-C13/C14/C18` updated); preserved `OPENROUTER_POLICY_DECISION_REQUIRED`.
- [x] `PRC-02.12-A01` (`PROPOSED — READ_ONLY_ASSESSMENT — PENDING_OWNER_APPROVAL`): Recorded Options A–H, criteria matrix, lifecycle states, conflict scenarios `A01–A18`, security/XSS/data-minimization review, and 14 explicit conclusions in `IMPLEMENTATION_PLAN.md` §54 (**zero implementation, zero new browser storage, zero ADR**).
- [x] Fresh local checks: RED (`239 passed, 24 failed`) → GREEN: `test:prc02-reliability` **`263/263 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, 16+ suites + `verify-ci-coverage.mjs` **`PASS`**, isolated `/tmp/prc0212-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), `PRC0212-R01..R12` `--repeat-each=3` **`36/36 PASS`**, `prc02Reliability` + `r75Corrections` **`79/79 PASS`**, remaining 7 mocked PW specs **`35/35 + 32/32`** (**`146/146 PASS`** total), PG discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [ ] **Owner decisions & gates**: Independent source review of `PRC-02.12`, exact-commit hosted CI (incl. real PG), `OPENROUTER_POLICY_DECISION_REQUIRED`, `PRC-02.12-A01` pending-preference recovery option approval, `PROD-05` (`users.state_revision` + `user_preferences.updated_at` OCC), `A05` durable fencing strategy, `ENG-02B` reverse GitHub round-trip & workspace recreation, production requalification & owner acceptance (`PRC-02` remains `OPEN`; `NOTION_SYNC_SKIPPED`).

---

## Bounded Maintenance: `PREF-01A` Explicit Preference Intent Lifecycle, ACK Semantics & Regression Hardening — 2026-12-30

- [x] `PREF-01A-F01` (`LOCALLY_VERIFIED`): Causal `seq` matching + invalidation helpers (`chatGenerationCoordinator.ts`), no-op/incompatible guard (`DevEngine.tsx`), tuple mismatch/no-diff retirement & `scheduledIntentSeq`-pinned `consumeMatching` (`useChatSessions.ts`). Preserves `0ms` explicit fast path & `50ms` key+model coalesce (`R75-PW04` PASS).
- [x] `PREF-01A-F02` (`LOCALLY_VERIFIED`): Pure `classifyStateSyncResponse()` (`ACCEPTED`/`STALE_IGNORED`/`REJECTED`/`NO_OP`/`AMBIGUOUS`/`TRANSPORT_FAILURE`/`OBSOLETE_RESPONSE`), zero `clientRevision` fabrication, `unknown_batch` duplicate-ACK rejection (`incrementalSyncTracker.ts`), finite `result.revision`-gated lockstep & `OBSOLETE_RESPONSE`/`AMBIGUOUS` handling (`useChatSessions.ts`), preserving `R56.2-b`, `SYNC01`, and `PRC0210-R03/R04/R05`.
- [x] `PREF-01A-F03` (`LOCALLY_VERIFIED`): Added `PREF01A-I01..I14`, `PREF01A-A01..A18`, and `PREF01A-PW01..PW12`. RED (`268 passed, 27 failed`) → GREEN: `test:prc02-reliability` **`295/295 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, 16+ suites + `verify-ci-coverage.mjs` **`PASS`**, isolated `/tmp/pref01a-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), `PREF01A-PW01..PW12` `--repeat-each=3` **`36/36 PASS`**, full mocked PW **`158/158 PASS`** (`71 + 28 + 59`, `--workers=1 --retries=0`), PG discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [ ] **Owner decisions & gates**: Independent review & exact-commit hosted CI (incl. real PG) for `PREF-01A`; `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `OPENROUTER_POLICY_DECISION_REQUIRED`; `PROD-05`; `A05`; production requalification & owner acceptance (`PRC-02` remains `OPEN`; `NOTION_SYNC_SKIPPED`).

---

## Bounded Maintenance: `PREF-01A.1` Mixed-Domain ACK Correctness, Immutable Batch Integrity & Regression Hardening — 2026-12-31

- [x] `PREF-01A.1-R01` (`LOCALLY_VERIFIED`): Strengthened `PREF01A-PW11` (distinct committed `B` + actual `staleIgnored: true`), added `evaluateR01PostBCommitOracle` negative control (`PREF01A1-PW01`) and `A -> B -> C` (`PREF01A1-PW02`).
- [x] `PREF-01A.1-R02` (`LOCALLY_VERIFIED`): Relabeled `PREF01A-PW03` (`R02-C`), added `PREF01A1-R02-PREDISP`, and added `PREF01A1-PW03..PW10` reload/provider/account matrix.
- [x] `PREF-01A.1-R03` (`LOCALLY_VERIFIED`): Mixed-domain client ACK settlement (`PARTIAL_ACCEPTED`, `prefsAck`/`skillsAck`, `globalAcceptedWrite`, `ACK-01` fail-closed sibling-applied exception, single `runBoundedSessionRescue` helper) with zero `UserController.ts` edits (`PREF01A-A14` & `SYNC05` updated for R03; `PREF01A1-PW12` honestly scoped to fast-path zero-session verification).
- [x] `PREF-01A.1-R04` (`LOCALLY_VERIFIED`): Immutable cloned `Map` snapshots and `mapsExactlyEqual` (`Object.is`) validation prior to `inFlightBatches.delete()` in `IncrementalSessionSyncTracker`.
- [x] Fresh local checks: RED (`311 passed, 44 failed`) → GREEN: `test:prc02-reliability` **`355/355 PASS`**, `test:batch-a-r2` **`17/17 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, isolated `/tmp/pref01a1-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), targeted repeated PW `--repeat-each=3` **`216/216 PASS`**, full mocked PW **`170/170 PASS`** (`58 + 28 + 47 + 24 + 13`, `--workers=1 --retries=0`), PG discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [ ] **Owner decisions & gates**: Independent review & exact-commit hosted CI (incl. real PG) for `PREF-01A.1`; `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `OPENROUTER_POLICY_DECISION_REQUIRED`; `PROD-05`; `A05`; production requalification & owner acceptance (`PRC-02` remains `OPEN`; `NOTION_SYNC_SKIPPED`).

---

## `PREF-01A.2` — CI `#56` Corrective Iteration (`2026-12-31`, Tests-Only, `RUNTIME_FILES_CHANGED = 0`)

- [x] `PREF-01A.2-F01` (`LOCALLY_VERIFIED`): Reproduced CI `#56` (`52956245902` / `163957847166`) `PRC028-PW05` naturally (`3/20` FAIL, `trace.zip` proved `1.2–3.3 ms` mid-flight read before `PUT #2` ended / `PUT #3` started); hardened `PRC028-PW05` with `pendingFetchCount`, `txLog`, `inFlightCount`, and `evaluatePrc028ThemeConvergenceOracle` (`20/20 PASS`).
- [x] `PREF-01A.2-F02` (`LOCALLY_VERIFIED`): Audited directly related A1/B/A2 convergence assertions; hardened `PREF01A-PW11` (post-`A1` delivery settlement); classified read-only `R75-PW04` and remaining convergence tests `CORRECT_AS_IS`.
- [x] `PREF-01A.2-F03` (`LOCALLY_VERIFIED`): Added `PREF01A2-PW01..PW08` and `PREF01A2-01..10`; `RUNTIME_GATE: NOT_ELIGIBLE` (`RUNTIME_FILES_CHANGED = 0`).
- [x] Fresh local checks: `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`365/365 PASS`**, `PRC028-PW05` `--repeat-each=20` **`20/20 PASS`**, related repeat-3 **`69/69 PASS`** (`33 + 36`), full mocked PW **`178/178 PASS`** (`35 + 36 + 28 + 47 + 32`, `--workers=1 --retries=0`), `verify-ci-coverage.mjs` **`PASS`**, isolated `/tmp/pref01a2-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), PG discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [ ] **Owner decisions & gates**: Independent review & new exact-commit hosted CI (incl. real PG) required before CI `#56` is considered repaired; `PREF-01A` / `PREF-01A.1` / `PREF-01A.2` pending acceptance; `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `OPENROUTER_POLICY_DECISION_REQUIRED`; `PROD-05`; `A05`; production requalification & owner acceptance (`PRC-02` remains `OPEN`; `NOTION_SYNC_SKIPPED`).

---

## `PREF-01A.3` — Duplicate Preference PUT Investigation & CI `#57` Correction (`2026-12-31`, `RUNTIME_FILES_CHANGED = 2`)

- [x] `PREF-01A.3-F01` (`LOCALLY_VERIFIED`): Reproduced CI `#57` (`52963044186` / `163980332889`) `PREF01A2-PW01` duplicate `midnight` PUT deterministically in tracker+queue (`['light','midnight','midnight','light']`), unit tests (`366/11`), and mounted browser `PREF01A3-PW01` (`['light','midnight','midnight','light','light']`). Root cause: stale `50ms` `prefTimer` firing after post-ACK `dispatchAutoSync(true)` already dispatched the same `prefsHash`.
- [x] `PREF-01A.3-F02` (`LOCALLY_VERIFIED`): Added `hasLatestInFlightPrefsMatching(prefsHash)` (`src/client/services/incrementalSyncTracker.ts`), filtered redundant `prefsDirty` onto `liveDiff` in `dispatchAutoSync` (preserving mixed session/skill writes and `r4Sync`/`r7Incremental`/`PREF07`/`SYNC01`), and upgraded post-ACK reconcile (`src/client/hooks/useChatSessions.ts`). `chatGenerationCoordinator.ts` & `UserController.ts` untouched.
- [x] `PREF-01A.3-F03` (`LOCALLY_VERIFIED`): Added `PREF01A3-01..12` and `PREF01A3-PW01..PW06` (`PREF01A2-PW01` strict `txLog` equality unrelaxed).
- [x] `PREF-01A.3-F04` (`LOCALLY_VERIFIED`): `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`377/377 PASS`**, `verify-ci-coverage.mjs` **`PASS`**, isolated `/tmp/pref01a3-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), `PREF01A2-PW01` repeat 30 **`30/30 PASS`**, `PRC028-PW05` repeat 20 **`20/20 PASS`**, related repeat-3 **`87/87 PASS`**, full mocked PW **`184/184 PASS`** (`71 + 40 + 3 + 32 + 38`, `overlap_or_missing = 0`, `--workers=1 --retries=0`), PG discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [ ] **Owner decisions & gates**: Independent review & new exact-commit hosted CI (incl. real PG) required before CI `#57` is considered repaired; `PREF-01A` / `PREF-01A.1` / `PREF-01A.2` / `PREF-01A.3` pending acceptance; `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `PRC-02`, `PROD-05`, `A05` remain **`OPEN`**; `RAG-REC-01` `NOT STARTED`; `OPENROUTER_POLICY_DECISION_REQUIRED`; `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`.

---

## `PREF-01A.4` — Preference Ownership Preservation During Queue Replacement (`2027-01-01`, `RUNTIME_FILES_CHANGED = 3`)

- [x] `PREF-01A.4-F01` (`SOURCE_CONFIRMED` + `HELPER_LEVEL_REPRODUCED`): Reproduced `PREF-01A.3-R01` RED (`398 passed, 34 failed` before runtime edit; `B+K1 -> B+K2`, `B+S1 -> B+S2`, `B+K1 -> B+K2 -> B+K3` left `B` stranded dirty with zero owners).
- [x] `PREF-01A.4-F02` (`LOCALLY_VERIFIED`): Added `batchMeta`, `matchesTrackedBatch`, `markBatchDispatched`, `hasSurvivingPrefsOwnerForCoalesceKey` (`incrementalSyncTracker.ts`); `onBeforeDispatch` and epoch-before-coalesce check (`chatGenerationCoordinator.ts`); coalesce-aware owner check + `initialDispatchPhase: 'queued'` (`useChatSessions.ts`).
- [x] `PREF-01A.4-F03` (`LOCALLY_VERIFIED`): Preserved duplicate dispatched PUT prevention, `PREF01A3-12`, `SYNC01` lockstep, and mixed-domain `PARTIAL_ACCEPTED`/`unconfirmed` semantics.
- [x] `PREF-01A.4-F04` (`LOCALLY_VERIFIED`): Added 55 unit tests (`PREF01A4-A01..F05`, `432/432 PASS`) and 10 mounted PW tests (`PREF01A4-PW01..PW10`, `50/50` repeat-5 PASS); `30/30` suites + `verify-ci-coverage.mjs` **`PASS`**, isolated `/tmp/pref01a4-ci-verify` `verify:ci` **`PASS`**, `PREF01A2-PW01` `30/30`, `PRC028-PW05` `20/20`, related repeat-3 `81/81`, full mocked PW **`194/194 PASS`** (`71 + 48 + 75`, `overlap_or_missing = 0`), DB PW discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [ ] **Owner decisions & gates**: Independent review & exact-commit hosted CI (incl. real PG) for `PREF-01A.4`; `PREF-01A`..`PREF-01A.4` pending acceptance; `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `PRC-02`, `PROD-05`, `A05` remain **`OPEN`**; `RAG-REC-01` `NOT STARTED`; `OPENROUTER_POLICY_DECISION_REQUIRED`; `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`.

---

## `ENG-03` — CI Scalability, Deterministic Playwright Partitioning & Exact Coverage Enforcement (`2027-01-01`, CI-Only)

- [x] `ENG-03-F01` (`LOCALLY_VERIFIED`): Audited CI `#59` (`53125057693` / job `164508723540`, Step 44 timed out at 5m: `194` discovered, `165` passing recorded, `29` unconfirmed, `0` assertion failures) and measured per-file local durations across all 9 mocked spec files (`194` tests, `0` `beforeAll`/`afterAll`/`serial`/`skip`/`fixme`/`only`).
- [x] `ENG-03-F02` (`LOCALLY_VERIFIED`): Added `scripts/playwright-ci-partitions.mjs` (canonical unfiltered discovery, `U+203A` `--test-list`, deterministic `65/65/64` balance, DB exclusion, SHA-256 verification, group-isolated output) and partitioned `.github/workflows/ci.yml` `verify` job into sequential `test_pw_mock_a/b/c` (`5 min` each) + aggregate `test_pw_mock` (`1 min`) inside unchanged `25 min` `verify` cap (`persistence-integration` untouched; zero timeout/retry increases).
- [x] `ENG-03-F03` (`LOCALLY_VERIFIED`): Added `scripts/verify-playwright-ci-partitions.mjs` with fail-closed exact-coverage enforcement and `ENG03-C01..C26` negative controls (`26/26 PASS`), plus `verifyMockedPlaywrightPartitioning()` drift guard in `scripts/verify-ci-coverage.mjs` (`8/8 PASS`).
- [x] `ENG-03-F04` (`LOCALLY_VERIFIED`): Preserved group-isolated artifacts (`playwright-report/`, `test-results/**/*.png`, `test-results/**/*trace*.zip`, `manifest.json`, `summary.json`) under failure-only upload (`retention-days: 7`) with secret/path-redacted `GITHUB_STEP_SUMMARY`; verified `group-a` **`65/65`** (`194.4s`), `group-b` **`65/65`** (`222.7s`), `group-c` **`64/64`** (`265.8s`), verifier **`194/194 PASS`**, `OUTCOME_GROUP_B=failure` exit `1`, isolated `/tmp/eng03-ci-verify` `verify:ci` **`PASS`**.
- [ ] **Owner decisions & gates**: Independent review & exact-commit hosted CI confirmation required before CI `#59` is considered resolved (`PYYAML_AVAILABLE=false` locally; DB PW `BLOCKED_ENVIRONMENT`); `PREF-01A`..`PREF-01A.4` pending acceptance; `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `PRC-02`, `PROD-05`, `A05` remain **`OPEN`**; `RAG-REC-01` `NOT STARTED`; `OPENROUTER_POLICY_DECISION_REQUIRED`; `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`.

---

## `PREF-01A.5` — Deep Server Revision Investigation & Sync Observability (`2027-01-01`, Diagnostics-Only)

- [x] `PREF-01A.5-F01` (`SOURCE_CONFIRMED` + `REPRODUCED`): Verified `userStateRevisions` (`UserController.ts:62`) is a process-local `Map<string, number>` with no durable `state_revision` column in `schema.ts`, causing HTTP `200` `staleIgnored: true` on Vercel cold-vs-warm split-brain (session-only partial writes bypass `!isSessionOnlyPartialWrite`; `userPreferences` lacks OCC/`updatedAt`).
- [x] `PREF-01A.5-F02` (`SOURCE_CONFIRMED` + `REPRODUCED`): Verified `dispatchAutoSync` staleIgnored branch bumps `pendingSyncRevisionRef` then calls `runBoundedSessionRescue` (stripping `prefsDirty: false, skillsDirty: false`), stranding the preference until a later unrelated mutation sends `clientRevision: 33`; verified `flushUserState` gaps (`syncFromServer`, `PARTIAL_ACCEPTED`).
- [x] `PREF-01A.5-F03` (`LOCALLY_VERIFIED`): Added `src/shared/syncDiagnostics.ts` (`MAX_SYNC_DIAGNOSTIC_EVENTS = 60`, `account_instance_local`, fail-closed allowlist), observational `[SYNC_SERVER]` log lines (`UserController.ts`), observational client hooks (`incrementalSyncTracker.ts`, `chatGenerationCoordinator.ts`, `useChatSessions.ts`), and Admin Console `SyncDiagnosticsCard` + `'sync'` filter (`AdminDebugView.tsx`). Zero persistence/API/DB/CI behavioral changes.
- [x] `PREF-01A.5-F04` (`LOCALLY_VERIFIED`): Added `PREF01A5-SR01..14`, `PA01..16`, `OBS01..18` (`test:prc02-reliability` **`480/480 PASS`**) and `PREF01A5-PW01..PW08` (partitioned mocked PW **`202/202 PASS`** `68/68/66`, `group-c` `327.1s` local watch item); isolated `verify:ci` **`PASS`** (`api/index.js` untouched); DB PW discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`).
- [x] `PREF-01A.5-F05` (`PROPOSED — READ_ONLY`): Evaluated hypotheses `H01..H12` and corrective Options `A..F` without implementing any persistence change.
- [ ] **Owner decisions & gates**: Choose corrective architecture (`PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**), independent review & exact-commit hosted CI (incl. `group-c` runtime watch vs `5m` cap & real PG), `PREF-01A..01A.4` acceptance, `PRC-02`/`PROD-05`/`A05` remain **`OPEN`**, `RAG-REC-01` `NOT STARTED`, `OPENROUTER_POLICY_DECISION_REQUIRED`, `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`.

---

## `PREF-01A.5.1` — Diagnostic Correctness & Real Server Qualification (`2027-01-02`, Diagnostics-Only)

- [x] `PREF-01A.5.1-F01` (`A5-F01`, `LOCALLY_VERIFIED`): Eliminated fabricated client `'revision_stale'` / `SYNC_STALE_REVISION_OBSERVED` emissions and cross-epoch leakages; added pure `classifyServerSyncDiagnostic()`, `classifyClientStaleReason()`, `classifyClientStalenessCategory()`, internal `skippedForeignSessionCount`, and updated `AdminDebugView.tsx` `SyncDiagnosticsCard` badges.
- [x] `PREF-01A.5.1-F02` (`A5-F02`, `LOCALLY_VERIFIED`): Added request-local `diagTxPhase` in `UserController.ts` and replaced all 5 unconditional `SYNC_SERVER_TRANSACTION_ROLLED_BACK` catch emissions with `classifyServerTxFailureDiagnostic(diagTxPhase, ...)`.
- [x] `PREF-01A.5.1-F03` (`A5-F03`, `LOCALLY_VERIFIED` + PG `BLOCKED_ENVIRONMENT`): Reclassified `PREF01A5-SR01..05`, updated `SR11`, added `PREF01A51-DG01..24`, real controller `PREF01A51-RC01..14` (`test:prc02-reliability` **`518/518 PASS`**), multi-process PG worker fixture + `PREF01A51-PG01..08` (`BLOCKED_ENVIRONMENT` locally), and `PREF01A51-PW01..08` (partitioned mocked PW **`210/210 PASS`** `70/70/70`, `group-c` `332.0s` local watch item); isolated `verify:ci` **`PASS`** (`api/index.js` untouched during isolated run; regenerated by `compile_applet` `npm run build`: `fa7b71e9... -> 07a5c68d...`).
- [ ] **Owner decisions & gates**: Independent review (`PREF-01A.5.1: CORRECTIVE_REVIEW_PENDING`, `PREF-01A.5: CORRECTIVE_REVIEW_PENDING`), exact-commit hosted CI (`CI #62` `53274362405` **`FAILURE`** — `PG05` & `PG08`), `PRODUCTION_REQUALIFICATION: PENDING`, `OWNER_ACCEPTANCE: PENDING`, `PREF-01B/C/D: HOLD`, `PRC-02`/`PROD-05`/`A05: OPEN`, `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`.

---

## `ENG-04` — Database Integration Testing & CI Failure Prevention Policy (`2027-01-02`, Docs Only)

- [x] Create `docs/engineering/DATABASE_TESTING_RULES.md` (`DB-01` through `DB-15`, incl. proposal-only specialized PG skill note).
- [x] Create `docs/engineering/CI_FAILURE_TRIAGE.md` (`CI-TRIAGE-01` through `CI-TRIAGE-12`, 19-field template, `CASE 01`–`CASE 08`).
- [x] Integrate conditional policy routing into `AGENTS.md`, `docs/engineering/skills/skill-routing.md` (rows `1.`–`9.` intact), `docs/engineering/AI_STUDIO_WORKFLOW.md` (§10 + 10-field reading receipt), and Local Brain / debt / roadmap docs.
- [ ] **Independent review & owner acceptance**: `ENG-04` (`IMPLEMENTED LOCALLY — PENDING INDEPENDENT REVIEW`).
- [ ] **Open `CI #62` defects (NOT authorized / NOT edited in `ENG-04`)**:
  - `PREF01A51-PG05` (`OPEN — RUNTIME CONCURRENCY DEFECT`: first-write `user_preferences_pkey` race).
  - `PREF01A51-PG08` (`OPEN — TEST HARNESS DEFECT`: un-restored fault-injection `Proxy` & missing HTTP status assertion).
  - `PREF-01A.5.2` (`PROPOSED ONLY — NOT AUTHORIZED`).

---

## `PREF-01A.5.2` — Atomic Preference First-Write Correction & Fault Injection Isolation (`2027-01-02`)

- [x] `PREF-01A.5.2-R0` (`LOCALLY_VERIFIED`): Revalidated original `ENG04-V01..V22` matrix without editing ENG-04 policy docs; `ENG04-V15` flagged 2 pre-existing `skill-routing.md:30` broken relative links.
- [x] `PREF-01A.5.2-F01` (`LOCALLY_VERIFIED` on `REAL_CONTROLLER_WITH_CONTROLLED_DB`; real PG `BLOCKED_ENVIRONMENT`): Replaced unprotected missing-row `user_preferences` insert in `UserController.ts` with atomic `onConflictDoUpdate` + `IS DISTINCT FROM` + `returning({ userId })` via private `buildUserPreferencesConflictUpdate`.
- [x] `PREF-01A.5.2-F02` (`LOCALLY_VERIFIED` on controlled/static guards; real PG `BLOCKED_ENVIRONMENT`): Fixed `PREF01A51-PG08` (`withSingleShotTxFault`, `restoreTxDescriptor`, `assertJsonBody`, direct PG readback); preserved unseeded concurrent `PG05`; added `PREF01A52-PG01..12`, `PREF01A52-FI01..08`, `PREF01A52-RC01..12`, `PREF01A52-FIU01..08`.
- [x] **Local Verification**: `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`538/538 PASS`**, 18 unit/security/sandbox/regression/R* suites + `verify-ci-coverage.mjs` + `verify-playwright-ci-partitions.mjs --self-test` **`PASS`**, isolated `/tmp/pref01a52-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), partitioned mocked PW **`210/210 PASS`** (`70/70/70`: `208.8s` / `248.4s` / `293.9s`).
- [ ] **Remaining Gates**: Real PostgreSQL hosted CI verification (`IMPLEMENTED — REAL POSTGRESQL VERIFICATION PENDING`), independent review (`PREF-01A.5.2: PENDING_INDEPENDENT_REVIEW`, `PREF-01A.5.1: CORRECTIVE_REVIEW_PENDING`), Master acceptance (`ENG-04: PENDING_MASTER_ACCEPTANCE`), `PREF-01B/C/D: HOLD`, `PRC-02`/`PROD-05`/`A05: OPEN`, `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`.
