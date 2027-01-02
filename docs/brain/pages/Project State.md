title:: Project State
type:: [[type/project]]
last-updated:: 2026-12-27

- # Project State: DevGenie

- ## Audit Provenance & Environment (`[VERIFIED / BLOCKED: 2026-12-18]`)
  - **Independently Reviewed Canonical Baselines**: `https://github.com/DZT711/GeminiDevChatbot` (`main` @ `7a35938d511ef37a410a8b8bd2724c93c8ce8954` P00 Finalization; **`d0a438743092be044285e7a4cf44dbfbd112279f` `P01-A-01` ACCEPTED** via hosted CI `49842962887`; initial `P01-A-02` commit **`b2893757be793886261ba797ec3138a049026002`** passed hosted CI `50146993739 — SUCCESS`; `R01`–`R04` commit **`e696781eabe4ef7616eafa868d7a20c0820cab01`** passed hosted CI `50151237540 — SUCCESS`; `R05`–`R08` commit **`df0405c64a5a18a9f288adee798faf00087baa6e`** passed hosted CI **`50277920537 — SUCCESS`** with `R05` & `R07` passing static review and targeted `R06.1` & `R08.1` fixes requested).
  - **Snapshot Classification**: Exported workspace without `.git/` (`HAS_DOT_GIT=false`; `/usr/bin/git` present without repo metadata or tokens; Node `v22.24.0`, npm `10.9.9`). Hosted `P01-A-02` GitHub Actions CI verification for the targeted `R06.1`/`R08.1` corrections is **`PENDING PUSH / NOT EXECUTED`**.
  - **P01-A-02 Implementation Summary (`[Third Review Targeted Corrections (R06.1 & R08.1) Implemented Locally: 2026-12-18 — Independent Re-Review & Hosted CI Pending]`)**:
    - **Vendor-Agnostic Contract (`SandboxContract.ts`, `WorkspaceTypes.ts`)**: `src/agent/workspace/` defines abstract `SandboxProvider`, `SandboxHandle`, `SandboxCapabilities`, `CommandTerminationReport`, `CommandCancellationResult`, `BulkCancellationResult`, `TerminationState`, typed `SandboxErrorCode` (incl. `CONFLICT` `409`), and truncation metadata (`truncated`, `stdoutTruncated`, `stderrTruncated`) with `0` vendor SDKs and `0` host `fs`/`child_process` imports.
    - **R01 — Fail-Closed Cloud Sandbox & Ancestor Symlink Policy (`sandboxConfig.ts`, `workspacePolicy.ts`, `E2BWorkspace.ts`, `E2BWorkspaceProvider.ts`, `WorkspaceService.ts`, `ChangeSetService.ts`)**: *(Passed static review `e696781e`.)*
    - **R02 — Execution Ownership & SSE Cleanup (`WorkspaceService.ts`, `PlanExecutionService.ts`, `AgentIntegrationService.ts`, `WorkspaceController.ts`, `ToolExecutionAdapter.ts`)**: *(Passed static review `e696781e`.)*
    - **R03 & R06 / R06.1 — Strict Termination Confirmation & Non-Optimistic Settlement (`activeCommandRegistry.ts`, `E2BWorkspace.ts`, `WorkspaceService.ts`, `AgentIntegrationService.ts`, `WorkspaceController.ts`, `workspaceService.ts`, `WorkspaceTab.tsx`, `WorkspaceTerminal.tsx`)**: `classifyProviderKillResult()` requires strict `=== true` for `handle.kill()` and `commands.kill(pid)` (`Promise<boolean>` in `e2b@2.24.0`), returning `unconfirmed` for `false` and `unknown` (`confirmed: false`) for `undefined`/`null`/malformed values; `didRemoteProcessActuallyExitOnWaitError()` ensures rejected `wait()`/`runCode()` promises never erase unresolved command records unless `CommandExitError` confirms exit; `cleanup()` uses bounded `5000ms` timeout and clears unresolved workspace records across `observedUserIds` only when `sandbox.kill()` (`Promise<void>`) confirms.
    - **R04 & R07 — Unified Per-Command Termination Coordination (`E2BWorkspace.ts`)**: *(Passed static review `df0405c`.)* Single `coordinateTermination()` coordinator and `inFlightTermination` promise; `executeCode()` reports honest `unknown`.
    - **R05 — GitGuardian `43439385` & Credential Hygiene**: *(Passed static review `df0405c`.)* Retained unobfuscated placeholder checks cleanly; CI/test harnesses use runtime `crypto.randomBytes` + `::add-mask::`.
    - **R08 & R08.1 — Complete Streaming Secret Redaction (`sandboxConfig.ts`, `workspacePolicy.ts`, `boundedOutput.ts`, `E2BWorkspace.ts`)**: Shared `collectSandboxSecrets()` (`MIN=8..MAX=1024` streaming / `8192` contiguous) covers both env secrets and explicit secrets; `findTrailingSecretPrefixStart()` checks splits `1..L-1` and all 7 generic token families (`AIza`, `e2b_`, `sk-`, `gh[pousr]_`, `ntn_`, `Bearer `, `postgres(ql)://`); `findProtectedHoldbackIndex()` prevents overlap slicing; >1024-char generic overflow tails engage continuation absorption; large `push()` chunks step in UTF-16-surrogate-safe `32 KiB` slices stopping upon truncation; `pushFallback()` trims split tail prefixes across `inspectBudget`; `.close()` blocks late callbacks cleanly.
    - **Frontend Truthfulness & Build Hardening (`agentErrorDiagnostics.ts`, `workspaceService.ts`, `CodePreview.tsx`, `WorkspaceTerminal.tsx`, `WorkspaceTab.tsx`, `verify-build-security.mjs`)**: Propagates structured sandbox errors honestly, uses Bearer `apiClient.stream()`, surfaces truthful remote termination/truncation states, and bans `E2B_API_KEY`/`SANDBOX_PROVIDER` markers from browser bundles.

- ## Milestone Trajectory
  - **Historical / Implemented Foundation (`[Verified]`)**: **M01–M06** (`tests/m06-*` missing on disk; `agentActivityPersistence.test.ts` preserved 100% untouched, Test 7 fails unmasked without `DATABASE_URL`).
  - **P00 (`[Approved: 2026-12-16]`)**: `ADR-P00-001`..`009`, `P00–P12` roadmap (`P09–P12` tentative), `P01-A/B/C` plan, and reconciliation (`56` items) approved.
  - **P01-A-01 (`[ACCEPTED: 2026-12-17 — Commit d0a43874 / CI Run 49842962887]`)**: Client secret removal, `RC-01..RC-09`, `FINAL-01..08`, and CI baseline accepted.
  - **P01-A-02 (`[THIRD REVIEW TARGETED CORRECTIONS (R06.1 & R08.1) IMPLEMENTED LOCALLY: 2026-12-18 — Independent Re-Review & Hosted CI Pending; P01-A-03+ Paused]`)**: `R06.1` & `R08.1` fixes implemented locally on top of `df0405c`; `P01-A-02` is not yet accepted, and `P01-A-03..06`, `P01-B-01..02`, and `P01-C-01..04` remain paused.

- ## Revalidated Security & Reliability Risks (`[VERIFIED: 2026-12-18]`)
  - **Accepted `P01-A-01` / `TD-07`**: Client secrets/bundle sanitization accepted (`d0a43874`); `npm audit` baseline is `32` advisories (`4` critical, `11` high, `12` moderate, `5` low tracked as non-blocking CI telemetry).
  - **Mitigated Locally `P01-A-02` / `TD-08` (Independent Re-Review & Hosted CI Pending)**: Host RCE / FS / Judge0 fallbacks eliminated and `R01`–`R08` + `R06.1`/`R08.1` hardened; cross-RPC TOCTOU window remains a provider SDK limit, `executeCode()` (`runCode`) reports unknown remote kernel termination state accurately, `WorkspaceService` ownership maps stay in-memory until `P01-B-01`, `E2BWorkspaceProvider` is single initial POC provider behind `SandboxProvider`, and live E2B POC remains unverified while `E2B_API_KEY=false`.
  - **Remaining Open Critical Risks (`[STILL UNRESOLVED — Scheduled in P01-A-03..P01-C]`)**:
    - Centralized JWT/RBAC, open `/api/proxy` SSRF, unauth model/workspace/SSE routes, remaining `?token=` SSE URLs, missing OAuth `state`/PKCE (`P01-A-03`, `P01-C-02`, `TD-09`).
    - Cross-tenant key fallbacks (`utils.ts`, `PlanExecutionService`), CBC encryption, shared guest UUID `'00000000-...'` + `users.limit(1)`, weak RLS (`P01-A-04`, `TD-09`, `TD-18`).
    - Developer Notion Brain active in runtime (`P01-A-05`, `TD-10`).
    - Destructive startup DDL (`db/index.ts`, `run-sql-migration.ts:13`), 8-file `rejectUnauthorized: false` TLS (`P01-A-06`, `TD-17`, `TD-19`).
    - Client XSS (`CodePreview.tsx` SVG `dangerouslySetInnerHTML`, Mermaid non-strict, KaTeX `trust: true`, `allow-same-origin` iframe) (`P01-C-01`, `TD-12`).
    - Process-local `Map` state, `PUT /user/state` wipe, unbounded logs, dual-cursor SSE recovery (`P01-B-01/02`, `TD-01`, `TD-02`, `TD-13`, `TD-20`).

- ## Verification Status (`[VERIFIED: 2026-12-18 — Separated Suites]`)
  - **`npm run typecheck` / `npm run lint` (`tsc --noEmit`)**: **PASS** (`0` errors).
  - **`npm run test:unit` (`src/server/tests/p01a01Unit.test.ts`)**: **PASS (`11/11`)**.
  - **`npm run test:security` (`src/server/tests/p01a01SecretIsolation.test.ts`)**: **PASS (`17/17`)**.
  - **`npm run test:sandbox-security` (`src/server/tests/p01a02SandboxIsolation.test.ts` — `SEC-02`)**: **PASS (`28/28` top-level cases across A1–I2 + J1–J4 + K1–K5 + L1–L2)**, plus **`414` parameterized `R06.1`/`R08.1` regression subcases** reported separately (`USE_EXECUTION_TOOLS=false`, mocked E2B).
  - **`verify:ci` (`build` + `npm run test:build-security -- --require-sentinels` with runtime ephemeral sentinels)**: **PASS** (`123` `dist/` files + `server-build/server.cjs` + `server-build/server.cjs.map` + `api/index.js`: `0` leaks, `0` `E2B_API_KEY`/`SANDBOX_PROVIDER` markers, `0` server bundles/prompts).
  - **`npm run verify:bundle`**: **PASS** — Entry JS `3,272.31 KB` raw / `998.46 KB` gz (unchanged); Transitive Startup JS (`1` file) `3,272.31 KB` raw / `998.46 KB` gz (unchanged); Initial CSS (`1` file) `239.04 KB` raw / `33.40 KB` gz (unchanged); Total Browser JS (`61` files) `6,552.74 KB` raw / `1,894.43 KB` gz (unchanged); `server-build/server.cjs` `950.49 KB` raw / `178.65 KB` gz (`server-build/server.cjs.map` `1,644.95 KB` raw); `api/index.js` `938.90 KB` raw / `177.08 KB` gz. *(Target `<= 400 KB` gz awaits `P01-C-04`.)*
  - **Hosted `P01-A-02` GitHub Actions CI**: **`PENDING PUSH / NOT EXECUTED`** for `R06.1`/`R08.1` corrections (`HAS_DOT_GIT=false`; prior `df0405c` run `50277920537`, `e696781e` run `50151237540`, `b2893757` run `50146993739`, and `P01-A-01` run `49842962887` passed).
  - **`src/server/tests/agentActivityPersistence.test.ts`**: **100% untouched** (`PARTIAL FAIL` — Tests 1–6 pass; Test 7 fails unmasked without `DATABASE_URL`).
  - **Blocked**: Live PostgreSQL verification (`DATABASE_URL` unset) and live E2B sandbox smoke test (`E2B_API_KEY` unset).



---

## Post-P01-A-02 Production Regression Corrections (`R09–R38`) — 2026-12-18

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW AND HOSTED CI PENDING`
- **Accepted Baseline**: `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d`, hosted GitHub Actions `50281544767 — SUCCESS`, owner accepted 2026-12-18)
- **Scope Preserved**: `P01-A-03`–`P12` remain paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `src/server/tests/agentActivityPersistence.test.ts` untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **New Verification Assets**:
  - `src/server/tests/p01PostA02Regressions.test.ts` (`npm run test:regressions`, wired into `scripts/run-ci-verification.mjs` and `.github/workflows/ci.yml`)
  - `playwright.config.ts` & `e2e/postA02Regressions.spec.ts` (mocked network Playwright E2E)
  - `scripts/verify-serverless-smoke.mjs` (`npm run verify:serverless-smoke`)

---

## Independent Review Corrections (`R39–R45`) — 2026-12-18

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND NEW HOSTED CI PENDING`
- **Reviewed Revision**: `6f8d752c3ef23456503bfa77e4b2a3bd4ab0d6ac` (hosted GitHub Actions `50457053497 — FAILED`, job `155687882002` due to missing Playwright lockfile entries)
- **Owner-Accepted Baselines**: `P01-A-01` (`d0a43874` / CI `49842962887`), `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`, owner accepted `2026-12-18`)
- **Scope Preserved**: `P01-A-03`–`P12` remain paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `src/server/tests/agentActivityPersistence.test.ts` untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Key Additions**:
  - `src/server/services/routing/fallbackEligibility.ts` (`R42`)
  - `src/client/services/chatGenerationCoordinator.ts` (`R43`)
  - `src/server/tests/p01ReviewR39R45.test.ts` (`npm run test:review-r39-r45`)
  - Stateful mocked SSE Playwright behavioral suite A–G (`e2e/postA02Regressions.spec.ts`) wired into `.github/workflows/ci.yml` (`R40`, `R41`)
  - Reconciled `package-lock.json` (`R39`), isolated `L2 (R08.1)` hex-prefix test (`R44`), cleaned Playwright artifacts & `.gitignore` (`R45`)
- **Docs-Only Future Planning Sync**: Recorded owner-approved `2026-12-18` `P01-C` (`find-skills` discovery gate) and `P03-A` (design research, owner-reviewed prototype gate, visual regression, accessibility, chat-first redesign requirements) in `IMPLEMENTATION_PLAN.md` and Local Brain.
- **Blocked / Not Executed**: Live PostgreSQL (`DATABASE_URL` unset), live E2B sandbox (`E2B_API_KEY` unset), and hosted GitHub Actions CI run (`HAS_DOT_GIT=false` in exported workspace).

---

## Targeted Corrections (`R46–R47`) & Workflow Hardening (`R48`) — 2026-12-18

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND NEW HOSTED CI PENDING`
- **Reviewed Revision**: `5dc9d15f74542ff0b8e456e5b75c9405526e36d0` (hosted GitHub Actions **`50460252496 — SUCCESS`**, Playwright `11/11` in `18.6s`; prior failed CI `50457053497` resolved)
- **Owner-Accepted Baselines**: `P01-A-01` (`d0a43874` / CI `49842962887`), `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`)
- **Key Additions**:
  - `src/shared/pricingPolicy.ts` (`R47` single source of truth shared by server & client)
  - Explicit `KeyModelAuthorizationMode` + `resolveKeyModelAuthorization()` + deny-wins `OFF:` across `fallbackEligibility.ts`, `ChatController.ts`, `AgentIntegrationService.ts`, and `modelSelectionPolicy.ts` (`R46`)
  - `AGENTS.md`, `.agents/skill-registry.json`, `.agents/skill-routing.md`, 9 reviewed MIT/Apache-2.0 `SKILL.md` files (instruction-only, SHA-256 verified), `docs/engineering/AI_STUDIO_WORKFLOW.md`, `scripts/verify-skill-registry.mjs` (`verify:skills`), `src/server/tests/p01ReviewR46R48.test.ts` (`test:review-r46-r48`) (`R48`)
  - `scripts/verify-build-security.mjs` blocks `.agents/`, `AGENTS.md`, `docs/brain/` in `dist/`
- **Owner Advisory**: ~~`.gitignore` lines 12, 15, 18 ignore `.agents/`, `.gemini/`, `AGENTS.md`~~ *(updated in `R49`: selective allowlist tracks `AGENTS.md` and reviewed `.agents/` files; `.gemini/` stays ignored)*.
- **Unmodified Baseline**: `src/server/tests/agentActivityPersistence.test.ts` (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).

---

## Independent Review Corrections (`R49–R52`) — 2026-12-20

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND NEW HOSTED CI PENDING`
- **Reviewed Revision**: `7d462d105a7530e3eb97aeb76e5e198a9dfbaef2` (hosted GitHub Actions **`50461842616 — FAILED`**, job `155702986451`)
- **Historical CI Lineage**: `50457053497` (`npm ci` lockfile failure) → `50460252496` (`5dc9d15f74542ff0b8e456e5b75c9405526e36d0`, `R39`–`R45` SUCCESS) → `50461842616` (`7d462d105a7530e3eb97aeb76e5e198a9dfbaef2`, `R46`–`R48` FAILED on missing `.agents/skill-registry.json`)
- **Key Additions**:
  - Restored all 9 pinned MIT/Apache-2.0 `SKILL.md` + `LICENSE*` files; selective `.gitignore` allowlist; unconditional `verify:skills` in `.github/workflows/ci.yml` (`R49`)
  - `scripts/verify-portability.mjs` (`npm run verify:portability`) (`R50`)
  - Exact-zero mantissa underflow guard in `src/shared/pricingPolicy.ts` + removed unverified `(request as any).allowedKeyModels` trust path in `AgentIntegrationService.ts` (`R51`)
  - Fixed erroneous SHA and added `src/server/tests/p01ReviewR49R52.test.ts` (`npm run test:review-r49-r52`) (`R52`)
- **Blocked / Not Executed**: Live PostgreSQL (`DATABASE_URL` unset), live E2B sandbox (`E2B_API_KEY` unset), new hosted GitHub Actions CI (`HAS_DOT_GIT=false`).

---

## Deterministic Skill Bootstrap & Portability (`R53`) — 2026-12-20

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND NEW HOSTED CI PENDING`
- **Reviewed Commit**: `f4e76c79a32565451096a65d788d79a6bdc42a2e` (hosted GitHub Actions **`50620144525 — FAILED`**, job `156195711094`)
- **Root Cause**: AI Studio snapshot export dropped all 9 upstream `SKILL.md` and 9 upstream `LICENSE*` files while keeping `AGENTS.md`, `.agents/skill-registry.json`, `.agents/skill-routing.md`, and the 4 `PROJECT_NOTES.md` files.
- **Key Additions**:
  - `scripts/bootstrap-skills.mjs` (`npm run bootstrap:skills`, supports `--offline`, `--repair`, `--json`)
  - `approvedSourceRepositories` + verified `licenseSourcePath` & `licenseSha256` in `.agents/skill-registry.json`
  - Strict license SHA-256 verification in `scripts/verify-skill-registry.mjs` (CLI & `requireLicenseIntegrity: true`)
  - `required-tracked-source` vs `reproducible-reviewed-asset` classification + `--pre-bootstrap` mode in `scripts/verify-portability.mjs`
  - Unconditional CI sequence `npm ci` → `bootstrap:skills` → `verify:skills` → `verify:portability` with bounded timeouts + `src/server/tests/p01ReviewR53.test.ts` (`npm run test:review-r53`)
- **Scope Preserved**: `P01-A-01` & `P01-A-02` OWNER ACCEPTED; `P01-A-03`–`P12` paused; production code & `package-lock.json` untouched; `agentActivityPersistence.test.ts` unchanged (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Blocked / Not Executed**: New hosted GitHub Actions CI run (`HAS_DOT_GIT=false`), live PostgreSQL (`DATABASE_URL` unset), live E2B sandbox (`E2B_API_KEY` unset).

---

## Post-P01-A-02 Batch A — True Streaming, Adaptive Reveal & Conversation Reliability (`R54`, `R55`, `R56`, `R58`) — 2026-12-20

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI AND PRODUCTION STREAMING VERIFICATION PENDING`
- **Verified Baseline**: `34ef19aa156249c92ede3bd0f3c3b44d5b875de7` (hosted GitHub Actions **`50621423227 — SUCCESS`**, R53 verified: 9 skills / 18 assets restored, R53 `7/7`, Playwright `11/11`)
- **TinyFish Observations Targeted**: `DG53-A` (end-dump streaming / Stop missing), `DG53-B` (session-switch state loss), `DG53-C` (HTTP `503` truthful manual Retry), `DG53-E` (stop-before-text message loss), `DG53-F` (edit history & Regenerate loss).
- **Key Additions**:
  - Shared modules: `src/shared/streamingProtocol.ts`, `src/shared/adaptiveReveal.ts`, `src/shared/progressiveMarkdown.ts`.
  - Server SSE & persistence: `genAiStreamPatch.ts`, `AgentAdapter.ts`, `ChatController.ts` (handshake, 15s keepalive, `AbortController` disconnect propagation, cleanup), `AgentIntegrationService.ts` (`externalSignal`), `UserController.ts` (`__dgMeta: 1` envelope in `messages.attachments`, monotonic `clientRevision`, revision-safe session diff/upsert).
  - Client streaming, Stop & UX: `index.css` (opacity-only reveal + reduced motion), `chatSessionManager.ts`, `ChatProvider.tsx`, `chatGenerationCoordinator.ts` (concurrent per-session runs), `geminiService.ts` (`ChatHttpError`, SSE parser, numeric telemetry), `useChatSessions.ts` (single rAF scheduler, exact-visible-text `handleStop`, immediate edit/revert persistence, `handleRegenerateMessage`/`handleRetryMessage`, no cross-session lock), `ChatMessage.tsx` (memoized stable Markdown blocks, badges, accessible Retry/Regenerate/View History), `ChatWindow.tsx` (smart scroll pause + `Jump to latest`), `AgentPanel.tsx`, `DevEngine.tsx`.
  - Verification suites: `src/server/tests/p01ReviewR54BatchA.test.ts` (`npm run test:review-r54-batch-a`, incl. local Express HTTP SSE relay test) and `e2e/batchAStreamingReliability.spec.ts` (scenarios A–L), wired into `scripts/run-ci-verification.mjs` and `.github/workflows/ci.yml`.
- **Scope Preserved**: `P01-A-01` & `P01-A-02` OWNER ACCEPTED; Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` paused; `package-lock.json` untouched; `src/server/tests/agentActivityPersistence.test.ts` unchanged (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Blocked / Pending**: Hosted CI run (`HAS_DOT_GIT=false`), live PostgreSQL (`DATABASE_URL` unset), live E2B sandbox (`E2B_API_KEY` unset), live production streaming verification on deployed revision.

---

## Post-P01-A-02 Batch A — Independent Review Corrections Round 1 (`R54.1–R58.2`) — 2026-12-20

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT SOURCE RE-REVIEW, HOSTED CI, POSTGRESQL VERIFICATION AND PRODUCTION RETEST PENDING`
- **Reviewed Baseline**: `42121eac498eeea5bff8f3a0eb246e2786173910` (hosted CI **`50626960552 — SUCCESS`**, mocked E2E only)
- **Production Incidents Targeted**: `DGA54`, `DGA56`, `DG53-F`, `DG53-B` (external TinyFish sessions preserved untouched)
- **Verified Locally**:
  - `bootstrap:skills` / `verify:skills` / `verify:portability`: **PASS** (`9` skills / `18` assets, `11/11` private exclusions)
  - `typecheck` / `lint`: **PASS** (`0` errors)
  - `test:batch-a-corrections`: **PASS (`18/18`)** | `test:review-r39-r45`: **PASS (`16/16`)** | `test:review-r54-batch-a`: **PASS (`30/30`)**
  - `test:streaming-integration` (real `ChatController` + `AgentIntegrationService`, stub upstream LLM): **PASS (`7/7`)** — caught & fixed `AgentIntegrationService.ts:1095` swallowing mid-stream `503` errors after partial text
  - `verify:ci` (all suites + sentinel `build` + `test:build-security --require-sentinels` + `verify:bundle` + `verify:serverless-smoke`): **PASS**
  - Playwright E2E (synthetic mocked backend): **PASS (`37/37` — `23/23` existing + `14/14` new `PW01–PW14`)**
  - `report-npm-audit`: `32` advisories unchanged (`TD-07`); sentinel `agentActivityPersistence.test.ts` untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`)
- **Blocked / Not Executed**: `test:persistence-integration` (`DB01–DB20`) **BLOCKED locally** (`DATABASE_URL`/`psql`/`docker` absent; wired to CI `postgres:16-alpine` job), hosted CI run (`HAS_DOT_GIT=false`), non-superuser RLS check, live production TinyFish retest.
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` remain paused; `package-lock.json` untouched.

---

## Post-P01-A-02 Batch A — Independent Review Corrections Round 2 (`R2-01`–`R2-12`) — 2026-12-21

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT REVIEW, HOSTED CI, POSTGRESQL VERIFICATION AND PRODUCTION RETEST PENDING`
- **Reviewed Baseline**: `a161eeaa27e2e33b80524ddcfe601a3ae8ce74af` (hosted CI **`50776179583`**: `verify` `156690769963` SUCCESS; `persistence-integration` `156690770244` FAILED at `DB01` `404`)
- **Verified Locally**:
  - `bootstrap:skills` / `verify:skills` / `verify:portability`: **PASS** (`9` skills / `18` assets, `11/11` private exclusions)
  - `typecheck` / `verify:ci`: **PASS** (incl. `test:batch-a-r2` `17/17`, `test:credential-registration` `20/20`, `test:streaming-integration` `7/7`, sentinel `build`, `test:build-security --require-sentinels` `123` files / `0` leaks, `verify:bundle`, `verify:serverless-smoke`)
  - Playwright E2E (mocked backend): **PASS (`45/45` — `8/8` `KEY-PW01–KEY-PW08` + `37/37` existing)**
  - `report-npm-audit`: `32` advisories unchanged (`TD-07`); sentinel `agentActivityPersistence.test.ts` untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`)
- **Blocked / Not Executed**: `test:persistence-integration` (`DB01–DB20`, `EDIT01–03`, `KEY-DB01–10`, `DB-FRESH-PROC`) and `test:persistence-browser` (`LIVE-DB-PW01–10`) **BLOCKED locally** (`DATABASE_URL`/PostgreSQL/Docker absent; wired to CI); hosted CI (`HAS_DOT_GIT=false`); live production retest.
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` paused; `package-lock.json` untouched.

---

## Post-P01-A-02 Batch A — Urgent Production Database Corrections R3 (`R3-01`–`R3-07`) — 2026-12-21

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT REVIEW, HOSTED POSTGRESQL CI AND PRODUCTION CREDENTIAL REGISTRATION RETEST PENDING`
- **Reviewed Baseline**: `d3d3aefdcd69dedade9ca3dc4dfdb7bab4ebf4d8` (hosted CI **`50858922250`** — FAILURE: `30/34` PostgreSQL tests passed; `DB13`, `EDIT01`, `EDIT02`, `KEY-DB10` failed; security CI failed on `public/assets/aistudio/image_*.png`)
- **Key Changes**: `.for('no key update')` on `users` in `PUT /api/user/state`, decoupled `POST /api/user/keys` activation transaction, upsert-only `api_keys`, pre-transaction encryption & unchanged-row diffing (`diffChangedMessageRows`), `DB_LOCK_TIMEOUT`/`DB_CONNECTION_TIMEOUT` separation + `timingsMs`, `authoritativeDelete` + `DELETE /api/user/sessions/:id`, `authoritativeMessages: true` on edits, dedicated encryption key enforcement (read-only legacy JWT decrypt fallback preserved), and removal of unreferenced `public/assets/aistudio/*`.
- **Blocked / Not Executed Locally**: `test:persistence-integration`, `test:persistence-browser`, and `test:pg-locks` (`LOCK01–LOCK08`) require PostgreSQL (`DATABASE_URL`/`psql` absent locally; wired to CI `persistence-integration` job).

---

## Post-P01-A-02 Emergency Corrections R4 (`R4-01`–`R4-11`) — 2026-12-22

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI, POSTGRESQL VERIFICATION AND PRODUCTION PERFORMANCE RETEST PENDING`
- **Independently Observed Baseline**: `d3d3aefdcd69dedade9ca3dc4dfdb7bab4ebf4d8` (preserves local Batch A R3 and masked API key hotfixes)
- **Key Changes**:
  - **Model Fidelity & Header Guard (`R4-01`)**: `normalizeConfigModel` / `sanitizeModel` perform syntactic cleanup only; explicit selected models are preserved unless `hybrid` or `allowFallback === true`; `validateApiKeyHeaderValue()` checks raw API key headers (rejecting empty, masked, control chars, `\r`/`\n`, non-Latin1) before `.trim()`.
  - **Local-First EN+VI Routing & Execution Modes (`R4-02`–`R4-04`)**: Added `src/shared/executionModes.ts` and `src/server/services/routing/intentRouter.ts` (zero remote classifier calls for ordinary chat, Unicode-safe Vietnamese boundaries, bounded `CLASSIFIER_TIMEOUT_MS` default `1200ms` clamped `500–2500ms` only for ambiguous `AUTO`-mode prompts, zero classifier fallback chain); added tool-capable `FAST` (default) / `AUTO` / `DEEP` toggle persisted in user-scoped `localStorage`.
  - **Error Taxonomy & Bounded Retries (`R4-05`–`R4-06`)**: 17-category `ProviderErrorCategory` (`429`/`503`/timeout/model/DB/classifier never invalidate credentials), max `1` pre-token transient retry via abortable `waitWithAbort()`, clamped `Retry-After` (`250–8000ms`), and `abortSignal` forwarded on thought-signature retry.
  - **Dirty-Only Sync & Resource Cleanup (`R4-07`–`R4-08`)**: Fingerprinted incremental `partial: true` sync with `apiKeys` excluded from debounced auto-sync deps, coalescing queue metrics + abort-on-account-switch, `UserController.ts` gating `preferences`/`customSkills`/`preparedSkills` on `!isKeepaliveWrite` (keeping `apiKeys` and destructive-delete guards strict), and `EventSource` cleanup in `useChatSessions.ts`.
  - **Truthful Telemetry & Terminal Diagnostics (`R4-09`–`R4-11`)**: Monotonic timing/routing/fallback/retry metadata emitted on SSE without raw prompts/secrets; idempotent terminal states in `transparencyLogger.ts`, `finally` outcome guards in `useChatSessions.ts`, and `failExecution()` / skipped `completeExecution()` on failed or cancelled runs.
  - **Suites & Docs**: Added `test:r4-routing` (`ROUTE01–ROUTE25`), `test:r4-performance` (`PERF01–PERF10`), `test:r4-sync` (`SYNC01–SYNC10`), wired into `package.json`, `scripts/run-ci-verification.mjs`, and `.github/workflows/ci.yml`; documented in `docs/engineering/BATCH_A_CORRECTIONS_R4.md`.
- **Verified Locally**:
  - `npm run verify:ci` (`bootstrap:skills`, `verify:skills`, `verify:portability`, `typecheck`, all unit/security/regression/R4 suites, sentinel `build`, `test:build-security -- --require-sentinels`, `verify:bundle`, `verify:serverless-smoke`): **PASS (exit 0)**
  - `compile_applet` / `lint_applet` / `restart_dev_server`: **PASS**
  - `node scripts/report-npm-audit.mjs`: **PASS** (`32` historical advisories unchanged, `TD-07`)
  - Transient Playwright/report dirs absent; `HAS_DOT_GIT=false`; sentinel `src/server/tests/agentActivityPersistence.test.ts` untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Blocked / Not Executed Locally**: `test:persistence-integration`, `test:pg-locks`, and `test:persistence-browser` (`DATABASE_URL` unset; wired to CI `persistence-integration` job); independent source review, hosted CI, and live production performance retest remain pending.
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` remain paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `package-lock.json` untouched.

---

## Post-P01-A-02 Emergency Corrections R5 (`R5-01`–`R5-06`) — 2026-12-22

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI AND PRODUCTION PERFORMANCE RETEST PENDING`
- **Reviewed Baseline**: `fa0691c1a951efca17cb0802e7e3f9add86d112e` (hosted CI **`51079976072`**, failed job `157722246084`: `persistence-integration` timed out at `npx playwright install --with-deps chromium`)
- **Key Changes**: `/scripts/install-playwright-ci.mjs` + `ubuntu-24.04` split CI steps (`R5-01`), `RetryBudgetGovernor` max-1 unified retry + disabled SDK silent retries (`R5-02`), hardened URL/header/cause/`AggregateError`/circular error sanitization (`R5-03`), `IncrementalSessionSyncTracker` with `WeakMap` cache & pre-hydration edit preservation (`R5-04`), deterministic `PERF01–PERF12` behavioral tests (`R5-05`), monotonic `requestId` latency observability + `AdminDebugView.tsx` card + concurrent pre-generation persistence awaited before `res.end()` (`R5-06`), and real `handleStop` `MouseEvent` abort bug fix (`ChatWindow.tsx:621` / `useChatSessions.ts:630`).
- **Verified Locally**:
  - `verify:ci` (`bootstrap:skills`, `verify:skills`, `verify:portability`, `typecheck`, all R09–R5 suites, sentinel `build`, `test:build-security -- --require-sentinels`, `verify:bundle`, `verify:serverless-smoke`): **PASS** (re-verified `typecheck`, `test:r4-sync` `10/10`, `test:r5-sync` `12/12`, `test:r5-performance` `12/12`, `npm run build`, and `test:build-security` after `handleStop` fix)
  - Mocked Playwright: `e2e/emergencyCorrectionsR5.spec.ts` **`12/12` PASS** + `postA02Regressions.spec.ts` `Scenario D/E/G` **`3/3` PASS** (post-`handleStop` fix); prior full mocked run **`57/58` PASS** before `handleStop` fix
  - `report-npm-audit`: `32` advisories unchanged (`TD-07`); sentinel `agentActivityPersistence.test.ts` untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`)
- **Blocked / Not Executed**: `test:persistence-integration`, `test:pg-locks`, `test:persistence-browser` (`ECONNREFUSED 127.0.0.1:5432`); hosted CI (`HAS_DOT_GIT=false`); live production latency retest.
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `package-lock.json` untouched.

---

## Post-P01-A-02 Emergency Corrections R6 (`R6-01`–`R6-05`) — 2026-12-23

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI, REAL POSTGRESQL BROWSER VERIFICATION AND PRODUCTION RETEST PENDING`
- **Reviewed Baseline**: `9d0a4d4536ced08a2760871c6561441d25001aab` (hosted CI **`51092797617`**, job `157766973485` passed, job `157766975544` failed `LIVE-DB-PW01–10` 5/10)
- **Key Changes**: Per-test DB fixture isolation in `e2e/liveDbPersistence.spec.ts` (`R6-01`), production React `markLocalMutation` / `removeSession` wiring & pre-hydration mutation preservation (`R6-02`), monotonic per-resource ACK tokens, delete tombstones & strict `appliedSessionIds: []` (`R6-03`), separated browser/server latency diagnostics, DOM commit tracking & ~5s `"Initializing"` label fix (`R6-04`), truthful `Tools (N)` counting, removal of fabricated `"Internal Monologue"` / analyzing copy & Stop cancellation audit (`R6-05`).
- **Verified Locally**:
  - `npm run verify:ci`: **PASS (exit 0)** — incl. `test:r6-hydration` `8/8`, `test:r6-sync` `12/12`, `test:r6-performance` `10/10`, `test:r6-activity` `12/12`, `test:r4-sync` `10/10`, sentinel build, build-security (`123` files, `0` leaks), serverless smoke
  - Mocked Playwright (`npx playwright test --reporter=list`): **`63/63` PASS** (3.0m, incl. `PW-R6-01`–`PW-R6-05` & `PW12`)
  - `report-npm-audit`: `32` advisories unchanged (`TD-07`); sentinel SHA-256 unchanged (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`)
- **Blocked / Not Executed**: `test:persistence-integration`, `test:pg-locks`, `test:persistence-browser` (`LIVE-DB-PW01–10` — missing local PostgreSQL binaries/container runtime); hosted CI (`HAS_DOT_GIT=false`); live production retest.
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `package-lock.json` untouched.

---

## Post-P01-A-02 Emergency Corrections R7 (`R7-01`–`R7-09`) — 2026-12-23

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI, REAL POSTGRESQL CONCURRENCY VERIFICATION AND PRODUCTION RETEST PENDING`
- **Reviewed Baseline**: `d384b0fa7e0b4b0cd773b448b3bb0319b9ddba04` (hosted CI **`51301431403`**, status `SUCCESS`)
- **Incidents Targeted**: `A` (`DB_LOCK_TIMEOUT` `55P03` on `users`), `B` (edit failure `13+9 -> 13+10`), `C` (regenerate premature clear), `D` (stop divergence 300 vs ~140 sentences), `E` (oversized immediate persistence).
- **Key Changes**: Narrowed `PUT /api/user/state` locks (`'none'` / `'session_rows'` / `'user_row'`) + batched message reads; durable `stopped` finality guard + `attachments` preservation in `ConversationMessageService.ts` + post-cancel abort re-check in `AgentIntegrationService.ts`; server-ack-before-commit Edit/Revert/Regenerate with `editingSessionsRef`/`regeneratingSessionsRef`, recoverable edit draft, and deduplicated `operationId` notifications; minimal incremental payloads across `persistSessionSnapshot`, `handleSubmit`, `flushUserState`, `session_delete`, and `buildKeepaliveSessionsPayload`; privacy-safe `persistenceDiagnostics.ts`, `GET /api/user/state/diagnostics`, and `AdminDebugView.tsx` card.
- **Docs Sync**: Created `docs/engineering/BATCH_A_CORRECTIONS_R7.md`; added owner-approved API key testing policy to `docs/engineering/AI_STUDIO_WORKFLOW.md`; documented `P01-B-01` future architecture (Sections A–I, docs only) in `IMPLEMENTATION_PLAN.md` Section 38.
- **Blocked / Not Executed**: `test:persistence-integration`, `test:pg-locks`, `test:r7-pg` (`DBR7-01–10`), and `test:persistence-browser` (`LIVE-DB-PW01–10`, `LIVE-R7-PW01–10`) **BLOCKED locally** (no local PostgreSQL/Docker); hosted CI (`HAS_DOT_GIT=false`); live production retest.
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, and `P01-B-01` implementation paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `package-lock.json` untouched; external Notion untouched.

---

## Post-P01-A-02 Targeted Corrections `R7.1` (`R7.1-01`–`R7.1-06`) — 2026-12-23

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT REVIEW, HOSTED CI, POSTGRESQL VERIFICATION AND PRODUCTION STOP CONSISTENCY RETEST PENDING`
- **Reviewed Commit**: `9990cbe966111f04d6ef830679b2ba11532ccc22` (hosted CI **`51316891054`**: verification job `158529931649` SUCCESS; PostgreSQL integration job `158529932216` FAILURE at `DBR7-03`: `Expected: Same B / Received: Same A`; real PG browser suite skipped)
- **Key Changes**: Atomic `sessions` `setWhere` + `.returning({ id })` (`R7.1-01`); `'user_after_provider_complete'`, `mergePreservingModelAlias()` + SQL `modelUsedUpdateSql`, `COALESCE(..., false)`-guarded `messageFinalityGuardSql`, versioned post-sync recovery clearing, `stop-save` banner clear on ack (`R7.1-02`); HMAC-scoped per-account diagnostics (`account_instance_local`) cleared on switch/logout (`R7.1-03`); 10 independent `LIVE-R7-PW01–10` tests (`R7.1-04`); `deriveActiveModelDisplayState()`, unrestricted-key fix & `currentModelRef` (`R7.1-05`); Feature-Impact Review Rule, `LFR-01`–`LFR-10` planning checkpoint (docs only), 5 new suites & CI wiring (`R7.1-06`).
- **Docs Sync**: Created `docs/engineering/BATCH_A_CORRECTIONS_R7_1.md`; updated `AGENTS.md`, `IMPLEMENTATION_PLAN.md` Section 39, `docs/TECHNICAL_DEBT.md`, `docs/engineering/AI_STUDIO_WORKFLOW.md`, and Local Brain docs.
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, `P01-B-01` implementation, and legacy recovery implementation paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `package-lock.json` untouched; external Notion untouched (`437fb68a9070818b8840c202cbc927d2`, `3ebfb68a9070813fb8c9dc6e3c60d051`).

---

## Post-P01-A-02 Final CI & Real E2E Corrections `R7.2` (`R7.2-01`–`R7.2-04`) — 2026-12-24

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND HOSTED POSTGRESQL BROWSER VERIFICATION PENDING`
- **Reviewed Baseline**: `5b684c437b04bded488fe0144032b5e76ccc9d0e` (hosted CI **`51324560575`**: job `158556016773` SUCCESS incl. `DBR7-03` `25/25`; job `158556017311` FAILURE at `17/20`: `LIVE-R7-PW01`, `PW02`, `PW08`).
- **Key Changes**: Test-only `e2e/helpers/controlledChatStream.ts` (`R7.2-03`); migrated `e2e/liveDbRecoveryR7.spec.ts` from `'token'` to `'text'` + strict `PW08` `503` scoping & `stop-generation-btn` clicks (`R7.2-01`); 8 independent real-DB scenarios `LIVE-R72-PW01`–`PW08` in `e2e/liveDbRecoveryR72.spec.ts` (`R7.2-02`); `<ol start>` fix in `src/client/components/ChatMessage.tsx` (`R7.2-04`); `r72ProtocolContract.test.ts` (`PROTO01–10`) & `r72MarkdownLists.test.ts` (`MD-R72-01–08`); CI wiring & timeouts (`22`→`25`, `test_pw_db` `5`→`8`).
- **Production Observation**: R7.1 Stop consistency verified working (single Google key, Gemini 3.1 Flash Lite, `5,107` chars, `STOPPED` badge/F5/History Archive, `"She went"`, model/composer restoration). Minor ~69 vs 68 observation recorded as unconfirmed.
- **Docs Sync**: Created `docs/engineering/BATCH_A_CORRECTIONS_R7_2.md`; updated `IMPLEMENTATION_PLAN.md` Section 40, `docs/TECHNICAL_DEBT.md`, and Local Brain docs.
- **Next Checkpoint**: `LEGACY FEATURE AUDIT AND RECOVERY PLANNING` (`LFR-01`–`LFR-10`, paused pending owner authorization).
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, `P01-B-01` implementation, and legacy recovery implementation paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `package-lock.json` untouched; external Notion untouched.

---

## Post-P01-A-02 Targeted Persistence & Test Contract Fix `R7.3` (`R7.3-01`–`R7.3-04`) — 2026-12-24

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND HOSTED POSTGRESQL VERIFICATION PENDING`
- **Reviewed Baseline**: `17cade0496ffd67e3f9ebd703cf0f03868ef60d6` (hosted CI **`51552922218`**: job `159329093137` PASS incl. mocked Playwright `67/67` & `DBR7-03` `25/25`; job `159329092753` FAILURE at `24/28`: `LIVE-R7-PW01`, `LIVE-R7-PW02`, `LIVE-R72-PW01`, `LIVE-R72-PW08`).
- **Key Changes**: Shared `VALID_STOPPED_REASONS` + `isStoppedReason()` across decode/encode/`mergePersistedMessageMeta` fixing `'user_after_provider_complete'` drop + `FINAL17`–`FINAL21` (`R7.3-01`); scoped `<ol><li>` + `STOPPED` badge + raw SQL assertion in `LIVE-R7-PW02` (`R7.3-03`); deterministic `gotoHydratedApp` waits & sanitized `[LIVE-DB-R73-DIAG]` stdout diagnostics helper `e2e/helpers/liveDbDiagnostics.ts` + `__prefixStats()` (`R7.3-02`, `R7.3-04`).
- **Docs Sync**: Created `docs/engineering/BATCH_A_CORRECTIONS_R7_3.md`; updated `IMPLEMENTATION_PLAN.md` Section 41, `docs/TECHNICAL_DEBT.md`, and Local Brain docs.
- **Next Checkpoint**: `LEGACY FEATURE AUDIT AND RECOVERY PLANNING` (`LFR-01`–`LFR-10`, paused pending owner authorization).
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, `P01-B-01` implementation, and legacy recovery implementation paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `package-lock.json` untouched; external Notion untouched.

---

## Post-P01-A-02 Emergency Corrections `R7.4` (`R7.4-01`–`R7.4-04`) — 2026-12-24

- **Status**: `IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW AND HOSTED POSTGRESQL VERIFICATION PENDING`
- **Reviewed Baseline**: `ed742e6ed2d007ba2ccecbd750947d82266120f7` (hosted CI **`51561184816`**: job `159356539788` FAILURE at mocked Playwright `66/67` Scenario A; job `159356539293` FAILURE at real PG Playwright `25/28`: `LIVE-R7-PW01`, `LIVE-R72-PW01`, `LIVE-R72-PW05`).
- **Key Changes**: Worker-scoped `e2e/fixtures/liveDbWorkerFixture.ts` owning singleton app pool teardown across all 3 real-DB specs (`R7.4-01`); `incrementalSyncTracker.ts` desired-hash / monotonic version / in-flight conflict tracking + `useChatSessions.ts` live-diff & bounded post-ACK reconcile + deterministic Scenario A ordering (`R7.4-02`); per-session Stop abort scoping, same-ms session ID guard, `__prefixCleanupAll()`, `runSafeCleanup()`, and `gotoHydratedApp` in `LIVE-R72-PW05` (`R7.4-03`); `[LIVE-DB-R74-DIAG]` sanitized lifecycle diagnostics (`R7.4-04`); `r74Corrections.test.ts` (`POOL01–06`, `PREF01–10`, `CONC01–04`) wired into `package.json` and `scripts/run-ci-verification.mjs`.
- **Docs Sync**: Created `docs/engineering/BATCH_A_CORRECTIONS_R7_4.md`; updated `IMPLEMENTATION_PLAN.md` Section 42, `docs/TECHNICAL_DEBT.md`, and Local Brain docs.
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, `P01-B-01` implementation, `LFR-01`–`LFR-10` execution, and legacy recovery implementation paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `package-lock.json` untouched; external Notion untouched.




---

## Post-P01-A-02 `R7.5` Targeted Corrections — 2026-12-24

- **Independently Verified Baseline**: Commit `32d317c5fee196f6da33b2bed3d75e1b97ca1cbb` / CI `51568356752` (`verify` `159380608106` `SUCCESS`, `67/67` mocked PW; `persistence-integration` `159380608553` `SUCCESS`, `28/28` real PG PW, `DBR7-03` 25/25). Discrepancy recorded: `ci.yml` summary echoed `test:r7-4` without executing it in `verify`.
- **Key Changes**: `GenerationCancellationRegistry` + `resolveStopSessionId()` in `chatGenerationCoordinator.ts` wired into `useChatSessions.ts` and `ChatWindow.tsx:628` (`R7.5-01`); unconditional `test:batch-a-r7-4` and `test:batch-a-r7-5` in `.github/workflows/ci.yml`, `package.json`, `scripts/run-ci-verification.mjs`, plus `scripts/verify-ci-coverage.mjs` (`R7.5-02`); `r75Corrections.test.ts` (`CANCEL01–10`, `CI-DRIFT01–06`, `RACE01–08`) and `e2e/r75Corrections.spec.ts` (`R75-PW01–04`, mocked PW total `67` → `71`) (`R7.5-03`).
- **Docs Sync**: Created `docs/engineering/BATCH_A_CORRECTIONS_R7_5.md`; updated `IMPLEMENTATION_PLAN.md` Section 43, `docs/TECHNICAL_DEBT.md`, and Local Brain docs.
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, `P01-B-01`, `LFR-01`–`LFR-10` audit execution, and legacy recovery remain paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `package-lock.json` and external Notion untouched.

---

## In-Place Context Refresh & `LFR-01`–`LFR-10` Legacy Feature Audit — 2026-12-24

- **Compact First-Read Anchor**: [`docs/brain/CURRENT_CONTEXT.md`](../CURRENT_CONTEXT.md).
- **Verified Hosted Baseline**: Commit `5366320fee0b88c815f66166d6fcd07a0171c8b7` (`2026-12-24T11:39:06Z`, confirmed latest on `main`) / CI run [`51577176699`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51577176699) **`SUCCESS`** (`verify` `159409967541`: `71/71` mocked PW, `R7.4`/`R7.5` executed; `persistence-integration` `159409967995`: `28/28` real PG PW, `DBR7-03` `25/25`).
- **Local Unpushed Delta**: `src/client/components/ChatWindow.tsx:1277-1416` composer label rename (`DEEP`→`MAX` / `Deep`→`Think`, internal IDs unchanged; no hosted CI on this edit).
- **Status**: **`LFR-01`–`LFR-10` AUDIT & RECOVERY DOCUMENTATION COMPLETE — INDEPENDENT REVIEW & OWNER APPROVAL PENDING** (zero production code/schema/CI/test/manifest edits).
- **Owner Decision (`2026-12-24`)**: DevGenie and Ollama-Ngrok are completely independent projects; generic Ollama belongs solely under `P02-A`.
- **External Notion**: **`NOTION_READ_BLOCKED`** (`HAS_NOTION_PAT=false`); zero external writes executed.
- **Paused**: Recovery implementation, Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, and `P01-B-01` code/schema changes.

---

## `LFR-R1` — CI Export Hygiene & Feature Traceability (`ACCEPTED / CLOSED`) — 2026-12-25

- **Formal Closure Status**:
  - **`LFR-R1` (`LFR-R1-01`–`04`)**: **`ACCEPTED / CLOSED`**
  - **`LFR-R1.1` (`9168505cdf36185edd03f0fcbc77b01ec06c2dda`)**: **`ACCEPTED AS SUPERSEDED CORRECTIVE ITERATION`**
  - **`LFR-R1.2` (`a71dfab20efd2dc7e24a7debc6e392f411bfc026`)**: **`ACCEPTED / CLOSED`**
- **Authoritative Acceptance Evidence *(owner-supplied independent verification; `HAS_DOT_GIT=false` locally)***:
  - **Accepted Implementation**: `a71dfab20efd2dc7e24a7debc6e392f411bfc026`
  - **Hosted CI (`DevGenie Security & Build CI`, Run `#27`, ID [`51833560829`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51833560829))**: **`SUCCESS`** (Job `160247710096` `SUCCESS`, Job `160247710463` `SUCCESS`; mocked PW, real-PG PW, client build, bundle report, and Vercel commit status `SUCCESS`).
  - **Independent Scanner Verification**: Original matrix **`16/16 PASS`**, extended matrix **`20/20 PASS`** (`LFR-R1-F01` `RESOLVED`, `LFR-R1.1-F01` `RESOLVED`).
  - **Historical Failure Preserved**: Run [`51770274248`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51770274248) (`b213c51d4e57bfa8ab777eb1850ce683a8124d8c`) remains historical evidence only (`160045718433` **`FAILURE`**, `160045718807` **`SUCCESS`**, `28/28` real-PG Playwright).
- **Continuing Operational Requirement**: Run `npm run verify:portability` after edits, builds, and test cleanup.

---

## Production Smoke Test Baseline (`a71dfab2` — `12/13 PASS — PASS WITH MINOR FINDINGS`) — 2026-12-25

- **Deployed SHA**: `a71dfab20efd2dc7e24a7debc6e392f411bfc026` (`READY`, `https://gemini-dev-chatbot.vercel.app`) *(owner-supplied evidence; zero application console errors observed)*.
- **Overall Result**: **`12/13 PASS — PASS WITH MINOR FINDINGS`** — no blocking `LFR-R1` production regression identified.

| Check | Production Smoke Scenario | Result |
|---|---|---|
| `PS01` | Landing page load | **`PASS`** |
| `PS02` | Navigation anchors | **`PASS`** |
| `PS03` | Website reload | **`PASS`** |
| `PS04` | Login page navigation | **`PASS`** |
| `PS05` | OAuth controls rendering | **`PASS`** |
| `PS06` | Anonymous guest auth | **`PASS`** |
| `PS07` | Workspace init | **`PASS`** |
| `PS08` | DevGenie app rendering | **`PASS`** |
| `PS09` | `FAST`/`AUTO` mode switching | **`PASS`** |
| `PS10` | Model Catalog rendering | **`PASS`** |
| `PS11` | Guest session persistence after reload | **`PASS`** |
| `PS12` | Guest logout | **`PASS`** |
| **`PS13`** | **Landing page image integrity** | **`FAIL`** *(non-blocking: broken Gemini API Wikimedia logo, `naturalWidth = 0`, `complete = true` — tracked as `PROD-01`)* |

- **Non-Blocking Findings (`docs/TECHNICAL_DEBT.md`, unattributed to `LFR-R1`)**: `PROD-01` (`LOW`, broken Gemini API logo), `PROD-02` (`LOW`, mixed `DevEngine`/`GeminiDevChatbot`/`DevGenie AI` branding), `PROD-03` (`LOW`, `"#"` Twitter/LinkedIn links), `PROD-04` (`LOW / PRODUCT ALIGNMENT`, Python library examples on landing page).
- **Unverified Production Scenarios**: Real GitHub/Google OAuth, live model inference, real agent execution, cross-session authenticated conversation persistence, personal API credential handling, and external service operations.

---

## Capability Status Summary (`2026-12-26` — Strictly Separated)

- **Accepted / Closed**: `P00` (`ADR-P00-001`–`009`), `P01-A-01` (`d0a43874` / CI `49842962887`), `P01-A-02` (`0a7d1686` / CI `50281544767`), `LFR-R1` & `LFR-R1.2` (`a71dfab2` / CI `51833560829`; closure docs `c4ed090f`; `LFR-R1.1` accepted as superseded corrective iteration), `LFR-01`–`LFR-10` audit documentation.
- **Pending Independent Source Review & Hosted CI**: Provider Recovery (`ee6ac9a65547ecbb2b051bfed2f681c351584902`, prod `READY` at `https://gemini-dev-chatbot.vercel.app`) and `PRC-01` artifact cleanup / evidence sync (local security & regression verification only; awaiting independent source review, protected test baseline acceptance for `p01a01SecretIsolation.test.ts`, and exact-commit hosted CI).
- **Incomplete / Open Defects**: `TD-12` client XSS (`P01-C-01`), `TD-10` runtime Notion Brain + synthetic `DurableExperienceStore` (`P01-A-05`), `TD-17`/`TD-19` startup DDL & 8-file TLS (`P01-A-06`), `TD-09`/`TD-18` `ProtectedRoute`/OAuth/SSRF/guest UUID/RLS (`P01-A-03`/`04`), `TD-11` startup secrets/provenance (`P01-A-06`), `TD-14`/`TD-15` bundle & prop-bag disconnects, `TD-16` 16 UI vs 4 server providers (`google`, `openai`, `openrouter`, `nvidia` — 12 unsupported) & stub tools, `TD-07` `32` `npm audit` advisories, `PROD-01`–`04` (`LOW`, preserved), plus `PRC-01` reconciled production findings (`SEC-01`, `PERF-01`–`03`, `OBS-01`, `UI-01`, `PROD-05`–`10` — see [`docs/TECHNICAL_DEBT.md`](../../TECHNICAL_DEBT.md)).
- **Proposed *(Pending Owner Approval — [`docs/PRODUCT_ROADMAP.md`](../../PRODUCT_ROADMAP.md))***: Workspace Option B, Hybrid Multi-Provider Gateway, MVP Candidate C (Cited Web Research & Structured Report), `DEC-PROP-01`–`05`, and `REC-01`–`16`.
- **Deferred / Paused**: `P01-A-03`–`P12`, `P01-B-01/02`, `P01-C-01..04`, Batch B (`R57`, `R59`, `R60`), `/video` (`501`), Full Computer Use (`DEF-01`), tentative `P09`–`P12`.
- **Unverified Locally / In Prod**: Live PostgreSQL RLS (non-superuser role), live E2B sandbox (`E2B_API_KEY` absent), real GitHub/Google OAuth, OpenAI live production inference, 12 unsupported UI provider adapters, cross-session authenticated prod persistence outside `ee6ac9a6` owner-supplied provider recovery checks, external Notion (`NOTION_READ_BLOCKED`).

---

## Provider Recovery Production Evidence & PRC-01 Cleanup (`2026-12-26`)

- **Baseline & Deployment**:
  - Implementation commit: `ee6ac9a65547ecbb2b051bfed2f681c351584902` (production `https://gemini-dev-chatbot.vercel.app`, status `READY`, Vercel SHA association confirmed by independent reviewer).
  - Prior accepted `LFR-R1` / `LFR-R1.2`: `a71dfab20efd2dc7e24a7debc6e392f411bfc026` (hosted CI `51833560829` `SUCCESS`; closure docs `c4ed090ffea673bc3fd103392af5e6da1d233f11`).
  - Workspace mode: `HAS_DOT_GIT=false` (source inspection & local verification only; no Git metadata fabricated).
- **PRC-01 Cleanup Summary**:
  - Removed 3 unintended AI Studio screenshot artifacts from `public/assets/aistudio/` (`image_096d4d1c.png`, `image_5d0dfa25.png`, `image_7fcc8b44.png`), matching stale `dist/assets/aistudio/` copies, and empty parent directories (`public/assets/aistudio/`, `public/assets/`, `dist/assets/aistudio/`).
  - Confirmed `0` runtime references to the 3 filenames; `public/` now contains only `favicon.svg`.
  - Restored passing local `npm run test:security` (`17/17 PASS`).
- **Pre-Existing Protected Test Baseline Note**:
  - `src/server/tests/p01a01SecretIsolation.test.ts` differs from prior accepted hash `b391db6f32c239ae6d61399324ca0e88b062f8b22a26e0510f843bb2a4b7c451`; current SHA-256 `7013446d6482a38d1d512095fd3d1d23564157d14fc7fbc3cad334c31396d160` originated in `ee6ac9a6` to validate fail-closed rejection of `ollama` (`400 UNSUPPORTED_PROVIDER`) and untrusted `nvidia` endpoints (`400 UNTRUSTED_ENDPOINT`). Unchanged during `PRC-01`; pending explicit owner baseline acceptance.
- **Full Evidence & Debt Record**: See [`docs/TECHNICAL_DEBT.md`](../../TECHNICAL_DEBT.md) for `PR-01`–`PR-07`, non-benchmark Measurements A & B, `SEC-01`, `PERF-01`–`03`, `OBS-01`, `UI-01`, and `PROD-05`–`10` reconciliation (`PROD-01`–`04` preserved).

### Provider Verification Matrix (`ee6ac9a6` / `PRC-01`)

| Provider | Server Support | Source Inspected | Local Unit/Regression | Production Evidence (`OWNER_SUPPLIED_INDEPENDENT_PRODUCTION_EVIDENCE`) | Status & Scope Caveats |
|---|---|---|---|---|---|
| **Google Gemini** (`google`) | Supported (`llmService.ts:17`) | `SOURCE_CONFIRMED` (`attempts: 1`, endpoint guard) | `LOCAL_TEST_VERIFIED` | `HISTORICAL_ONLY` (not part of `PR-01`–`PR-07` live re-run; `PS13` logo broken tracked as `PROD-01`) | Primary adapter; full native SDK features intact |
| **NVIDIA NIM** (`nvidia`) | Supported (`llmService.ts:17`, added in `ee6ac9a6`) | `SOURCE_CONFIRMED` (text/streaming only, `maxRetries: 0`, endpoint guard) | `LOCAL_TEST_VERIFIED` (`UNTRUSTED_ENDPOINT` rejected fail-closed; key validation & credential registration pass) | `PRODUCTION_OBSERVED` (`PR-01`–`PR-07`: validation, streaming, cancellation, retry observed) | OpenAI-compatible text/streaming only; no tools/reasoning/`usageMetadata` |
| **OpenRouter** (`openrouter`) | Supported (`llmService.ts:17`) | `SOURCE_CONFIRMED` (text/streaming only, `maxRetries: 0`, masked-key & provider-mismatch guards) | `LOCAL_TEST_VERIFIED` | `PRODUCTION_OBSERVED` (`PR-01`–`PR-07`: validation, streaming, cancellation, retry, `429` error truthfulness observed) | OpenAI-compatible text/streaming only; no tools/reasoning/`usageMetadata` |
| **OpenAI** (`openai`) | Supported (`llmService.ts:17`) | `SOURCE_CONFIRMED` (text/streaming only, `maxRetries: 0`) | `LOCAL_TEST_VERIFIED` | `NOT_VERIFIED` in production (`ee6ac9a6` tests covered NVIDIA NIM & OpenRouter) | OpenAI-compatible text/streaming only; no tools/reasoning/`usageMetadata` |
| **12 Other UI Provider Configs** (incl. `ollama`) | Unsupported (`llmService.ts:17`) | `SOURCE_CONFIRMED` (`400 UNSUPPORTED_PROVIDER`) | `LOCAL_TEST_VERIFIED` (`FINAL-02` rejects `ollama` fail-closed) | `NOT_VERIFIED` | `UNSUPPORTED` — tracked under `TD-16` / `P02-A` |

---

## `PRC-01.1` — Targeted Corrections & Self-Learning Hardening (`2026-12-26`)

- **Reviewed `PRC-01` Baseline**: `ca4fb679f3430cea4576774a3b1a91159d30b434` (actual changed-file scope was **`20` paths**, including `AGENTS.md`, `.agents/skill-routing.md`, generated `api/index.js`, `Decisions.md`, `Lessons.md`, `SELF_LEARNING_SKILL.md`, `sync-lessons-to-notion.ts`, `BrainGovernance.ts` — not docs-only).
- **Owner-Supplied Hosted CI Run `30` (`51938789863`)**: **`FAILURE`** — Job 1 (`160584340616`, mocked Playwright) **`69 passed, 2 failed, 71 total`** (`PW06`, `PW08`); Job 2 (`160584340378`, PostgreSQL Persistence Integration) **`SUCCESS`**. Preserved historically without overwrite.
- **Targeted Fixes Implemented Locally (Pending Independent Review & Hosted CI)**:
  - `PRC-F01`: Fixed stale header `message-retry-btn` locators in `e2e/batchACorrectionsR1.spec.ts` (`PW06`, `PW08`) to error-card-scoped `message-inline-retry-btn` (`ChatMessage.tsx` and `useChatSessions.ts` untouched). Local browser execution `BLOCKED` (Chromium binary absent); discovery passes (`71/71`).
  - `PRC-F02`: Centralized redaction-before-truncation across `BrainGovernance.ts`, `NotionBrainService.ts`, and `sync-lessons-to-notion.ts` (titles, audit entries, IDs, diagnostics, empty-after-redaction rejection).
  - `PRC-F03`: Implemented full Notion cursor pagination (`startCursor`/`start_cursor`, fail-closed on missing/repeated cursor or query failure) and shared safe canonical identity in `src/server/services/brain/lessonSyncHelper.ts`.
  - `PRC-F04`: Integrated `test:provider-key-validation` (`9/9`) and `test:brain-learning-sync` (`31/31`) into `package.json`, `scripts/run-ci-verification.mjs`, `.github/workflows/ci.yml`, and `scripts/verify-ci-coverage.mjs`.
  - `PRC-F05`: Recorded 6 reusable lessons in `docs/brain/pages/Lessons.md` and reconciled Local Brain / `docs/TECHNICAL_DEBT.md` / `IMPLEMENTATION_PLAN.md` Section 47.
- **Status**: **`IMPLEMENTED LOCALLY — PENDING INDEPENDENT REVIEW AND EXACT-COMMIT HOSTED CI`** (`LFR-R1` remains `ACCEPTED / CLOSED`; no new product milestone started).

---

## `PRC-01.2` — Notion Sync Final Corrections (`2026-12-26`)

- **Reviewed `PRC-01.1` Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEW_EVIDENCE`)**: `157757fd590b1051fb8175cb0e303561ef878a69` (`READY` on Vercel). Hosted CI run `31` / ID [`51941866909`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51941866909) **`SUCCESS`** (`71/71` mocked PW, `28/28` real PG PW, `PW06`/`PW08` `PASS`, `9/9` provider validation, `31/31` brain learning sync, 6 lessons + 6 audits confirmed in Notion).
- **Targeted Fixes Implemented Locally (Pending Final Independent Review, Exact-Commit Hosted CI & Owner Acceptance)**:
  - **`PRC-01.1-F01` (`MEDIUM`)**: Durable sanitized `[id:<12hex>]` tag persisted inside `Evidence` for unambiguous >120-char titles (short titles untouched, zero schema change), cross-run serialization idempotency, and conservative `REVIEW_REQUIRED` / `LESSON_IDENTITY_AMBIGUOUS` handling for legacy truncated or redaction-colliding records.
  - **`PRC-01.1-F02` (`MEDIUM`)**: Strict fail-closed pagination validation (`validatePaginationPageResponse` + record structure/title validation in `fetchExistingLessonRecords`) rejecting non-object/error payloads, non-array `results`, non-boolean `has_more`, missing/whitespace/repeated/contradictory cursors, and unidentifiable records with zero lesson/audit writes.
  - **Regression Coverage (`src/server/tests/brainLearningSync.test.ts`)**: Preserved all `31` existing tests and added `N21`–`N25` (`36/36` passing).
- **Status**: **`IMPLEMENTED LOCALLY — PENDING FINAL INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI AND OWNER ACCEPTANCE`** (`LFR-R1` remains `ACCEPTED / CLOSED`; no new product milestone started).

---

## `PRC-02` — Production Reliability & Targeted Corrections (`2026-12-26`)

- **Baseline (`OWNER_SUPPLIED` / `INDEPENDENT_REVIEWER_SUPPLIED`)**: `7adad70860e3f85f733eef9af31f3a84a6813996` / Hosted CI [`51944225570`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51944225570) **`SUCCESS`**.
- **Targeted Fixes Implemented Locally (Pending Independent Source Review, Exact-Commit Hosted CI, Production Requalification & Owner Acceptance)**:
  - **`PRC-02-01` (`HIGH` — Stop → Retry → Reload Duplicate Responses)**: `ChatController.ts` listens to `req.on('aborted')` + `res.on('close')`; `AgentIntegrationService.ts` guards assistant/error persistence, `message_saved`, and `IDLE` status against `externalSignal?.aborted || res?.destroyed || res?.writableEnded` and passes `preventDuplicateChatFinalForParent`; `ConversationMessageService.ts` blocks duplicate non-stopped `CHAT_FINAL` siblings per `(sessionId, parentMessageId)` in memory and atomically in PG (`pg_advisory_xact_lock`); `UserController.ts` + `useChatSessions.ts` track and prune explicit `supersededMessageIds` scoped strictly to `sessionId` on retry completion.
  - **`PRC-02-02` (`MEDIUM` — Autocomplete HTTP 504)**: `KeyAndAiHelperController.ts` introduces `autocompleteTimeoutMs` (default `Math.min(upstreamTimeoutMs, 8_000)`); `geminiService.ts` forwards `AbortSignal`; `useChatSessions.ts` aborts stale requests and skips Google autocomplete for short/slash prompts or non-Google active keys.
  - **`PRC-02-03` (`MEDIUM` — Streaming Reliability & Reasoning Chunks)**: `llmService.ts` surfaces OpenAI-compatible `delta.reasoning_content` / `delta.reasoning` as ephemeral `{ thought: true }` parts (never persisted), guards `choices?.[0]?.delta`, and checks `abortSignal?.aborted` inside the stream loop.
  - **`PRC-02-04` (`MEDIUM` — Desktop `1363×936` Header Clipping)**: `DevEngine.tsx` adds `min-h-0` on root and `min-h-0 h-full overflow-hidden` on `<main>`; `Sidebar.tsx` adds `h-full min-h-0 overflow-hidden` on `<aside>`, scrollable `flex-1 min-h-0 overflow-y-auto` nav wrapper, `shrink-0` footer, and `max-h-40` model list (`ChatWindow.tsx` protected and untouched).
- **Local Verification**: `npx tsx src/server/tests/prc02Reliability.test.ts` **`13/13 PASS`**, `npm run typecheck` **`PASS`**, `npm run verify:ci` **`PASS`**, `node scripts/verify-ci-coverage.mjs` **`PASS`**, `npx playwright test --list` **`71 tests in 8 files`**. Real PG & Playwright browser execution **`BLOCKED`** locally (`DATABASE_URL` & Chromium absent).
- **PRC-02 Note (Superseded by `PRC-02.1` below)**: Earlier `PRC-02` wording stating OpenAI-compatible raw reasoning was verified safe/ephemeral was corrected in `PRC-02.1` (`F04`), and `prc02Reliability.test.ts` CI wiring was completed under explicit `PRC-02.1` authorization (`F03`).

---

## `PRC-02.1` — Independent Review Corrections (`2026-12-26`)

- **Baseline (`OWNER_SUPPLIED` / `INDEPENDENT_REVIEWER_SUPPLIED`)**: `PRC-02` `96ddf2ae7c5be6a0c577f317841c0125000bf748` / Hosted CI run `33` (`51963460420`, **`SUCCESS`** — did not execute previously unregistered `prc02Reliability.test.ts`).
- **Authorized Corrections Implemented Locally (`PRC-02` remains `OPEN`)**:
  - **`F01` (HIGH — Supersession Safety)**: `RunScopedSupersessionTracker` (`persistenceDiagnostics.ts`, `useChatSessions.ts`) replaces session-wide `Map`; `selectValidatedSupersededIds` (`UserController.ts`) rejects bare `supersededMessageIds`, enforces non-keepalive `chat_completion`, DB role/session/parent/generation checks, and reads finality-preserved attachment metadata.
  - **`F02` (HIGH — Persistence Finality & Cache Integrity)**: `evaluateChatFinalSiblingWrite` replaces naive first-writer-wins with semantic retry ordering backed by bounded `retryOfMessageId`/`retryAttemptAt` in `__dgMeta` JSONB (zero schema migration); `ConversationMessageService.ts` updates cache only after DB commit, treats successful DB reads as authoritative, and locks `sessions FOR NO KEY UPDATE` before `pg_advisory_xact_lock`. *Remaining boundary*: Case E-cancelled requires schema-level durable turn fencing (`BLOCKED_PENDING_OWNER_APPROVAL`).
  - **`F03` (HIGH — Behavioral Tests & CI Registration)**: Rewrote `src/server/tests/prc02Reliability.test.ts` (`22/22 PASS`, incl. `CI-PRC02-01`–`08`), created `src/server/tests/prc02Postgres.test.ts` (`PRC02-PG-01`–`08`) and `e2e/prc02Reliability.spec.ts` (`PRC02-PW01`–`PW03`), and registered them in `package.json`, `scripts/run-ci-verification.mjs`, `scripts/verify-ci-coverage.mjs`, and `.github/workflows/ci.yml`.
  - **`F04` (MEDIUM — Streaming & Reasoning Safety)**: Reverted unverified `delta.reasoning_content` / `delta.reasoning` synthetic `{ thought: true }` emission in `llmService.ts`; verified zero sentinel leakage across `LLMService` → `AgentIntegrationService` → `createSseStreamParser` → `thinkingStore`/persistence/logs and incremental content delivery via deferred `ReadableStream` barrier.
- **Local Verification**: `test:prc02-reliability` **`22/22 PASS`**, `verify-ci-coverage.mjs` **`PASS`** (46 verify steps), `typecheck`/`lint` **`PASS`**, `verify:ci` **`PASS`**, `compile_applet`/`lint_applet` **`PASS`**, Playwright discovery **`74 tests in 9 files`** + DB config **`28 tests in 3 files`**. Real PG (`test:prc02-pg`) & Chromium execution **`BLOCKED`** locally (`DATABASE_URL` & Chromium absent).
- **Status**: **`IMPLEMENTED LOCALLY — PRC-02 REMAINS OPEN PENDING INDEPENDENT SOURCE REVIEW, EXACT-COMMIT HOSTED CI, PRODUCTION REQUALIFICATION & OWNER ACCEPTANCE`**.

---

## `PRC-02.3` — Terminal State Safety, History Interaction, Transaction Rollback Verification & Option A Assessment (`2026-12-27`)

- **Baseline (`INDEPENDENT_REVIEWER_SUPPLIED`)**: `PRC-02.2` `88ad65a689cd61c7f33d99a6b5cda3d01145fbab` / Hosted CI run `35` (`52105076675`: verify job `161114843401` `SUCCESS`, PG job `161114843714` `FAILURE` on `LIVE-R72-PW05`).
- **Authorized Scope Implemented Locally (`PRC-02` remains `OPEN`)**:
  - **`PRC-02.3-01` (`PRC-02.2-F01` — HIGH)**: Added `isSuccessfulCompletedTerminalReplacement` (`src/shared/persistenceDiagnostics.ts`) requiring explicit `generationPhase === 'done'`, `stopped !== true`, no `stoppedReason`/`error`/`errorStatus`, `messageKind === 'CHAT_RESPONSE'`, `responseCode === 'CHAT_FINAL'`; enforced across `selectValidatedSupersededIds`, `RunScopedSupersessionTracker.consumeForTerminal`, `evaluateChatFinalSiblingWrite`, `UserController.ts`, and both offline/DB paths of `ConversationMessageService.ts`. Added `T01`–`T25` (`test:prc02-reliability` `25/25 PASS`) and `PRC02-PG-12` (real PG `BLOCKED` locally).
  - **`PRC-02.3-02` (`PRC-02.2-F02` — HIGH)**: Added `aria-expanded`, `aria-controls="sidebar-history-archive"`, `id="sidebar-history-archive"`, `data-state`, and `data-testid="history-archive-list"` to `Sidebar.tsx` (preserving all `PRC02-04A` layout class strings verbatim); hardened `openHistorySession` in `e2e/liveDbRecoveryR72.spec.ts` (`LIVE-R72-PW03` untouched) and `openSessionFromHistory` in `e2e/prc02Reliability.spec.ts` with `aria-expanded` check, `#sidebar-history-archive` scoping, and `scrollIntoViewIfNeeded()`. Added `H01`–`H14` (`1280×720`, `1363×936`, `1366×768`): `3` consecutive repeat passes **`7/7, 7/7, 7/7`**, full mocked PW **`78/78 PASS`**.
  - **`PRC-02.3-03` (`PRC-02.2-F03` — HIGH test integrity)**: Replaced unpinned `poolA.query('BEGIN')` snippet in `PRC02-PG-08` with pinned-client SQL check and added `PRC02-PG-11` (`PG-RB01`–`PG-RB10`) exercising real `ConversationMessageService.saveMessage` `db.transaction` rollback via test-side failure injection restored in `finally` (real PG `BLOCKED` locally: `DATABASE_URL` unset).
  - **`PRC-02.3-04` (READ-ONLY)**: Completed Option A feasibility assessment (zero Option A code, zero schema/migration changes, `R7-05`/`REGEN04`/`LIVE-R72-PW03` preserved byte-for-byte).
- **Pre-existing Snapshot Deviation**: `.agents/skill-registry.json`, `.agents/skill-routing.md`, and `PROJECT_NOTES.md` were absent externally (`bootstrap:skills`, `verify:skills`, `verify:ci`, and `verify:portability` exit `1` at the missing registry file). `NOTION_READ_BLOCKED` / `NOTION_SYNC_SKIPPED`.
- **Status**: **`IMPLEMENTED LOCALLY — PRC-02 REMAINS OPEN PENDING INDEPENDENT SOURCE REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), PRODUCTION REQUALIFICATION & OWNER ACCEPTANCE`**.

---

## `PRC-02.4` — Engineering Asset Recovery & Persistence Acknowledgement Integrity (`2026-12-27`)

- **Baseline (`INDEPENDENT_REVIEWER_SUPPLIED`)**: `PRC-02.3` `81e57c679a49ef43e08092a5f8e690a41d8802ee` / Hosted CI run `36` (`52140067165`: verify job `161226698802` `FAILURE` on missing `.agents/skill-registry.json`; PG job `161226698660` `SUCCESS` — `PRC-02` PG `12/12`, DB PW `28/28`, `LIVE-R72-PW05`, `PRC02-PG-11`, `PRC02-PG-12`).
- **Authorized Scope Implemented Locally (`PRC-02` remains `OPEN`)**:
  - **`PRC-02.4-01` (`PRC-02.3-F01` — CRITICAL CI BLOCKER)**: Exact byte-for-byte recovery of the 6 missing `.agents/*` files (`.agents/skill-registry.json`, `.agents/skill-routing.md`, and 4 `PROJECT_NOTES.md` files) from pinned commit `88ad65a689cd61c7f33d99a6b5cda3d01145fbab`; SHA-256 verified; `npm run bootstrap:skills` (`9` skills / `18` assets), `npm run verify:skills`, and `npm run verify:portability` PASS. Flags: `LOCAL_FILES_VERIFIED`, `EXPORT_PERSISTENCE_UNCONFIRMED`, `REMOTE_GIT_CONFIRMATION_PENDING`.
  - **`PRC-02.4-02` (HIGH — Read-Only Investigation + Prevention Doc)**: Documented observed facts vs. hypotheses, recovery steps, and preflight checks in `docs/engineering/AI_STUDIO_WORKFLOW.md` (Section 9) only (`AGENTS.md`, scripts, CI YAML, `.gitignore` untouched).
  - **`PRC-02.4-03` (`PRC-02.3-F02` — HIGH — Reproduced RED & Fixed GREEN)**: Added `MessagePersistenceStatus`, `MessagePersistenceResult`, and `saveMessageWithOutcome()` using `.returning({ id: messages.id })` on all 3 upserts (sibling tx, non-sibling, FK retry) in `ConversationMessageService.ts` (backward-compatible `saveMessage()` wrapper preserved, `R7P05` preserved verbatim, `RETRY_UPSERT_BLOCKED_BY_FINALITY` rolls back delete safely); added fail-closed `persistMessageWithOutcome()` & `shouldEmitMessageSavedAck()` gating `message_saved` on both completion and error paths in `AgentIntegrationService.ts` (`R7P06` preserved verbatim, legacy own-property `saveMessage` overrides treated as `unverified_override`, sanitized suppression warnings). Zero client or SSE protocol changes. Added `ACK01`–`ACK24` (`test:prc02-reliability` `49/49 PASS`) and guarded real-PG `PRC02-PG-13` (`BLOCKED` locally: `DATABASE_URL` unset).
- **External Notion**: `NOTION_READ_BLOCKED` / `NOTION_SYNC_SKIPPED`.
- **Status**: **`IMPLEMENTED LOCALLY — PRC-02 REMAINS OPEN PENDING INDEPENDENT SOURCE REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG PRC02-PG-13), PRODUCTION REQUALIFICATION & OWNER ACCEPTANCE`**.

---

## `PRC-02.5` — Final Persistence & Logging Hardening (`2026-12-28`, Post-`ENG-01`)

- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `9e056c18edb6e9e58d2ecb1a270d431995b8e62d` (`main` after `ENG-01` PR #2) / hosted CI **`#42`** (`52181089596`: **`SUCCESS`**, jobs `161358486508` & `161358486255`; reliability `49/49`, PRC-02 PG `13/13`, mocked PW `78/78`, DB PW `28/28`). Earlier production smoke on `9e9babc6` observed stale warnings at server revisions `1` and `9` with no visible data loss (`REVIEWER_SUPPLIED`).
- **Authorized Scope Implemented Locally (`PRC-02` remains `OPEN`)**:
  - **`F01` (HIGH — Persistence Diagnostics)**: Pure exported allowlisted diagnostic helpers added to `ConversationMessageService.ts`; all 6 raw `console.warn`/`errorMessage` sinks in `ConversationMessageService.ts` and 5 persistence warning sites in `AgentIntegrationService.ts` (incl. `user_message_persist`) sanitized (`log=[]` across all 11 sinks after RED reproduction on 10 original sinks). Added `LOG01`–`LOG10`.
  - **`F02` / `PROD-05` (MEDIUM — Stale State Sync)**: Fixed `pendingSyncRevisionRef` lag in `useChatSessions.ts` (`flushUserState` & `dispatchAutoSync` `if (result.accepted)` branches) to stay in lockstep with `syncedRevisionRef` (matching hydration). Deliberately avoided blind auto-retry on `staleIgnored` preference/skill writes due to missing `updatedAt`/OCC columns (`UserController.ts:1233–1244`). Added `SYNC01`–`SYNC14`.
  - **`F03` / `A05` (READ-ONLY — Cancelled Retry & Option A Qualification)**: Single primary conclusion **`B REQUIRES_ADDITIONAL_DURABLE_STATE`** (additional durable state: `YES`; physical migration: `NO` if `sessions.metadata` JSONB authorized / `YES` if normalized column/table required; `R7-05` change: `YES` for Option A). Zero migration, zero `R7-05` change, zero hidden JSONB markers. Added characterization tests `A05-01`–`A05-14`.
- **Fresh Local Verification**: `test:prc02-reliability` **`87/87 PASS`**, `verify:ci` **`PASS`**, mocked Chromium Playwright **`78 passed (4.0m)`**, real PG suites **`BLOCKED_ENVIRONMENT`**, `NOTION_SYNC_SKIPPED`.
- **Status**: **`IMPLEMENTED LOCALLY — PRC-02 REMAINS OPEN PENDING INDEPENDENT SOURCE REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), PRODUCTION REQUALIFICATION & OWNER ACCEPTANCE`**.

---

## `PRC-02.6` — Queued Sync, Real PostgreSQL Qualification & Safe Diagnostics (`2026-12-28`)

- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `a6bf7c39e50e6cca29145dc7d2064391d036027d` (`main`) / hosted push CI **`#43`** (`52269022119`: job `161641081316` `SUCCESS` — reliability `87/87`, mocked PW `78/78`; job `161641081774` `SUCCESS` — PRC-02 PG `13/13`, DB PW `28/28`).
- **`F01` (`PARTIAL` — Queued Stale Sync)**: In `useChatSessions.ts`, added a single bounded, epoch-guarded session-only rescue (`coalesceKey: 'debounced-session-rescue'`) for still-dirty sessions after a mixed batch hits `staleIgnored`, and moved `getPendingLocalMutationIds()` ahead of `if (rev <= syncedRevisionRef.current) return;` in `flushWithKeepalive`. Pure preference/skill writes queued behind a jumped server revision remain un-retried (no blind `clientRevision` bump) because `user_preferences` / `custom_skills` lack OCC. Tests: `PRC026-Q01`–`Q10`, `PRC026-PW01`.
- **`F02` (Tests Only — `A05` `KNOWN_GAP / UNRESOLVED`)**: Zero runtime edits, zero migrations, zero JSONB fencing, zero `R7-05` changes. Added `PRC02-PG-14`–`25` in `src/server/tests/prc02Postgres.test.ts` (typecheck PASS; real PG execution `BLOCKED_ENVIRONMENT`).
- **`F03` (`LOCALLY_VERIFIED` — SQLSTATE Allowlist)**: Replaced open `SQL_STATE_PATTERN` regex in `ConversationMessageService.ts` with explicit finite `REVIEWED_PG_SQLSTATES` allowlist; Node transport codes (`EPIPE`) and arbitrary 5-char codes (`X9Q7Z`) are omitted from `sqlState` while transport classification remains intact. Tests: `DIAG26-01`–`06`.
- **Fresh Local Verification**: `test:prc02-reliability` **`103/103 PASS`**, `typecheck`/`lint` **`PASS`**, `verify:ci` **`PASS`** (regenerated `api/index.js`), PG discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`), `NOTION_SYNC_SKIPPED`. **`PRC-02` remains `OPEN`**.

---

## `PRC-02.8` & `PRC-02.8-R0` — Preference Persistence & Keepalive Isolation (`2026-12-28` / `2026-12-29`)

- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `dd885262232f3cfece8ea7d0c3d171eaf1c6bdea` (`main`), hosted CI **`#45`** (`SUCCESS`), Vercel `https://gemini-dev-chatbot.vercel.app` (`READY`). Subsequent `main` commit `4cd3a286a73c8a1cd16469efee48ebe7c4686492` removed the 6 tracked `agents/` files (`REVIEWER_SUPPLIED`). `HAS_DOT_GIT=false` locally.
- **`PRC-02.8-R0` (Pinned Engineering Asset Recovery — `PASS`)**: Restored all 6 tracked `agents/*` files byte-for-byte exclusively from pinned commit `dd885262232f3cfece8ea7d0c3d171eaf1c6bdea` (`SHA-256` verified `6/6`). Note: restored twice (`2026-12-28` and again `2026-12-29` after AI Studio session restart deleted `agents/`). `npm run bootstrap:skills` (`18/18` assets) and `npm run verify:skills` **`PASS`**. Flags: `LOCAL_FILES_VERIFIED`, `EXPORT_PERSISTENCE_UNCONFIRMED`.
- **`F01` (`LOCALLY_VERIFIED` — Preference Persistence During Rapid Reload/Navigation)**:
  - Added `shouldDispatchPreferenceSyncImmediately(diff)` (`chatGenerationCoordinator.ts`) and a **`50ms`** preference-only coalesce timer in `useChatSessions.ts` (6× faster than 300ms session debounce; lets chained `useModelSettings.ts:196` `activeKeyId -> currentModel` effects settle into 1 atomic PUT so `R75-PW04` stays green while `PRC028-PW01` fires `<150ms`). Preserves literal `coalesceKey` strings `'immediate-preference-sync'` and `'debounced-auto-sync'` (`r4Sync.test.ts:33`).
  - Added `syncQueueRef.current.resetForAccountSwitch()` in `useChatSessions.ts` unmount cleanup to close a real cross-account queued `autosave` leak caught by `PRC027-PW04`.
  - Remaining durability limit: unacknowledged normal PUTs remain best-effort if navigation/abort occurs before ACK; `R7-02` keepalive channel remains strictly dirty-session-only (no new browser storage, `sendBeacon`, sync XHR, or unload delays).
- **`F02` (`LOCALLY_VERIFIED` — Preference-Only Keepalive Isolation)**:
  - Hardened `buildKeepaliveSessionsPayload` (`chatGenerationCoordinator.ts`) to fail closed (`return null`) on explicit empty `[]` or zero valid dirty IDs (omitted/`undefined` retained only for legacy test-caller compatibility).
  - Added `resolveKeepaliveFlushPlan` enforcing `!isStateLoaded`, `!hasToken`, non-empty dirty array, and identical-body deduplication (`lastKeepaliveSnapshotRef`) without suppressing new dirty mutations at the same revision.
  - Hardened `flushWithKeepalive` (`useChatSessions.ts`) with unconditional `if (dirtyIds.length === 0) return;` and zero `undefined` fallback.
- **`F03` (`LOCALLY_VERIFIED` — Behavioral Regression Coverage)**:
  - Added `PRC028-P01`–`P12`, `PRC028-K01`–`K14` (`test:prc02-reliability` **`136/136 PASS`**), and `PRC028-PW01`–`PW06`; updated 3 superseded F02 characterization assertions (`SYNC14`, `PRC026-Q09`, `PRC027-B05`) and `PRC027-PW02`/`PW03`/`PW05` fixtures. Authentic RED-before-GREEN reproduced for `PW01`, `PW02`, `PW03`, `PW06`, and empty `dirtyIds=[]`.
- **Fresh Local Verification**: `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`136/136 PASS`**, isolated `npm run verify:ci` (in `/tmp/prc028-ci-verify`, `api/index.js` untouched) **`PASS`**, `npx playwright test -c playwright.db.config.ts --list` `28 tests in 3 files` (execution **`BLOCKED_ENVIRONMENT`**). Mocked PW: 7 core specs **`67/67`**, `r75Corrections` **`4/4`**, `prc02Reliability` `19/20` then `PW04` `--repeat-each=3` **`3/3`**, final post-`coalesceKey`-edit targeted check (`R75-|PRC027-PW02|PRC027-PW04|PRC028-`) **`12/12`**.
- **Boundaries & Open Items**: Server-side non-OCC/`PROD-05`/`A05` remain **`OPEN`**, `NOTION_SYNC_SKIPPED`, **`PRC-02` remains `OPEN`**.

---

## `PRC-02.9` — Preference Durability, Keepalive Failure Recovery & Post-`ENG-02B` Hygiene (`2026-12-29`)

- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `e68c970e85f9dc77d1f5ff826b5970108fa2c9c9` (`main`, `ENG-02B` PR #3 merged — **`OWNER ACCEPTED` by Master**), reviewed PR head `102460b1e6c00d2f17cb911498b463d77c115ef2`, PR CI `#49` **`SUCCESS`**, post-merge CI `#50` (run `52492804052`) **`SUCCESS`** (job `162394926936` `SUCCESS`, job `162394927310` PG `SUCCESS`; mocked PW `91/91`, real PG PW `28/28`, R53 `12/12`, 9 skills / 18 assets). `HAS_DOT_GIT=false` locally.
- **`PRC-02.9-R0` (Exact 8-File Obsolete Local Cleanup — `PASS`)**: Removed exactly 8 obsolete files (`agents/skill-registry.json`, `agents/skill-routing.md`, `agents/skills/{find-skills,github-actions-efficiency,requesting-code-review,webapp-testing}/PROJECT_NOTES.md`, `agents/ENG02A_EDITOR_PROBE.{md,json}`). Verified `8/8` absent via shell and native `list_dir`, `AGENTS_TOTAL_FILES=18`, `AGENTS_NON_CACHE_COUNT=0`, `6/6` canonical `docs/engineering/skills/*` SHA-256 unchanged, `bootstrap:skills` (`downloaded=0, repaired=0, preserved=18`), `verify:skills` **`PASS`**, `verify:portability` **`PASS`**. Flags: `EXPORT_PERSISTENCE_UNCONFIRMED`, `REMOTE_ROUND_TRIP_PENDING`.
- **`PRC-02.9-F01` (`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS` — Preference Durability)**: Retained the `50ms` coalesce window and `shouldDispatchPreferenceSyncImmediately` to preserve atomic `activeKeyId -> currentModel` pairing (`R75-PW04`). Real mounted-browser reload while a PUT is received but uncommitted (`PRC029-PW01`) still loses unacknowledged changes because eliminating the pre-ACK window requires prohibited browser storage, `keepalive`/`sendBeacon`, or server changes (`PRC029-P01`–`P08` baseline characterization).
- **`PRC-02.9-F02` (`LOCALLY_VERIFIED` — Keepalive Failure Recovery & Snapshot Deduplication)**: Replaced pre-fetch `lastKeepaliveSnapshotRef` poisoning with `createKeepaliveDeduplicationTracker()`, `classifyKeepaliveResponse()`, and dual-32-bit FNV-1a `fingerprintKeepaliveToken()` (never retains raw bearer tokens) in `chatGenerationCoordinator.ts`, wired into `useChatSessions.ts` (`flushWithKeepalive`, account reset, and unmount cleanup). Releases identical snapshots on sync throw, async rejection (zero `unhandledrejection`), abort, HTTP `500`/`503`/`429`, or non-accepted HTTP `200`/`204` contract; suppresses uncontrolled `401`/`403` retries for the same token fingerprint+body; guards late callbacks by monotonic `attemptId`+`epoch`; advances `lastKeepaliveRevisionRef` only on accepted response; preserves `R7-02` dirty-session-only isolation.
- **`PRC-02.9-F03` (`LOCALLY_VERIFIED` — Mounted-Browser Reload Qualification)**: Added `PRC029-P01`–`P08`, `PRC029-K01`–`K14`, and `PRC029-PW01`–`PW08` (no `route.abort()` or synthetic `pagehide` on Cases A/B/C). Authentic RED-before-GREEN reproduced against unchanged runtime (`PRC029-PW04` HTTP 503 poisoned dedup, `PW05` `unhandledrejection: ["Failed to fetch"]`, `PW06` non-accepted HTTP 200 poisoned dedup).
- **Fresh Local Verification**: `test:prc02-reliability` **`158/158 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, isolated `/tmp/prc029-ci-verify` `npm run verify:ci` **`49/49 PASS`** (`api/index.js` untouched), `PRC029-PW01..PW08` `--repeat-each=3` **`24/24 PASS`**, full mocked PW **`97/99 PASS`** (`PRC027-PW05` passed `5.8s` on isolated rerun; pre-existing `PRC02-PW03:569` race confirmed unrelated to F01/F02 via trace and left untouched), PG discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Boundaries & Open Items**: `PRC-02`, `PROD-05`, and `A05` remain **`OPEN`**; `ENG-02B` reverse GitHub round-trip and genuine workspace recreation remain **`PENDING`**; `NOTION_SYNC_SKIPPED`.

---

## `PRC-02.10` — Provider/Model Preference Persistence & Stale Revision Investigation (`2026-12-29`)

- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `0f1f865f844f3f29c9925aca44a0c3d03b56b966` (`main`), Vercel deployment `dpl_2Sh6zUamJA6Sr8qV9oyAqFMGUWKy` (`READY`); `ENG-02B` `e68c970e85f9dc77d1f5ff826b5970108fa2c9c9` / CI `#50` (`52492804052` `SUCCESS`). `HAS_DOT_GIT=false` locally.
- **`PRC-02.10-F01` (`LOCALLY_VERIFIED`, Client Hydration Fix + Out-of-Scope Finding)**: Added `wasStateLoadedRef` + `isHydrationTransition` in `src/client/hooks/useModelSettings.ts` so initial `isStateLoaded` `false -> true` transitions prefer authoritative server-hydrated `liveCurrentModel` when `localStorage` is stale/empty/blocked (`PRC0210-P01`, `PRC0210-PW-O` RED→GREEN); post-hydration user key switching remains unchanged (`PRC0210-P02`). Out-of-scope **`SOURCE_CONFIRMED`** finding (`ModelController.ts:107` / `modelSelectionPolicy.ts:165–167`, **`subsequently fixed in PRC-02.11-F03`**).
- **`PRC-02.10-F02` (`LOCALLY_VERIFIED` Client Diagnostics; Server `PROD-05` Remains `OPEN`)**: *Historical framing corrected in `PRC-02.11`*: `UserController.ts:62` process-local `userStateRevisions` `Map` is a **`SOURCE_CONFIRMED` architectural risk & `LOCALLY_REPRODUCED` modeled failure** (cold-vs-warm HTTP `200 staleIgnored: true`), **NOT** independently proven to have caused the `75cc65cf` ~343 ms rapid-reload rollback (no stale warning appeared in that sample); `debounced-session-rescue` intentionally drops `preferences` on mixed batches without blind overwrite (`SYNC03`, `PRC026-Q01/Q04/Q06/Q07/Q10`). Added sanitized `console.warn("State sync ignored as stale by server; server revision:", result.revision)` matching `flushUserState:2692` and omitted/non-finite revision safety in `useChatSessions.ts` `dispatchAutoSync` (`PRC0210-R03/R04`, `PRC0210-PW-H/J` RED→GREEN).
- **`PRC-02.10-F03` (`LOCALLY_VERIFIED`)**: Added `PRC0210-P01..P16`, `R01..R16`, `K01..K06`, and mounted Playwright `PRC0210-PW-A..O` (flat `/api/auth/me` matching `AuthController.ts:163`). Fresh verification: `test:prc02-reliability` **`196/196 PASS`**, `typecheck`/`lint`/`vite build` + 16 unit/security/regression suites + `verify-ci-coverage.mjs` **`PASS`**, isolated `/tmp/prc0210-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), `PRC0210-PW-A..O` `--repeat-each=3` **`45/45 PASS`**, full mocked PW **`114/114 PASS`** (`58/58` + `56/56`, `--workers=1 --retries=0`), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Boundaries & Open Items**: `PRC-02`, `PROD-05` (server durable `users.state_revision` + `user_preferences.updated_at` OCC assessment), and `A05` remain **`OPEN`**; `NOTION_SYNC_SKIPPED`.

---

## `PRC-02.11` — Model Selection Durability, Reload Regression & Catalog Compatibility (`2026-12-30`)

- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `75cc65cf6689894263822481283080dd18c248f7` (`main`), hosted CI `#52` run `52709102191` (`SUCCESS`, verify `163126661850`, PG `163126661205`), Vercel `dpl_9vEHXWAo4tU442Gj5sgbDv95TwFY` (`READY`). `HAS_DOT_GIT=false` locally.
- **`PRC-02.11-F01` (`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS` — Rapid Reload Loss)**: Added pure `isModelOnlyPreferenceChange` (`chatGenerationCoordinator.ts`) and `lastDispatchedPrefsSnapshotRef` (`useChatSessions.ts`) so explicit model-only switches on the same `activeKeyId`/`theme`/`showSkillSuggestions`/`enabledModels` dispatch at **`0ms`** instead of waiting **`50ms`** (keeping `50ms` coalescing for provider/key/theme switches so `R75-PW04` stays atomic). Eliminates `50ms` client timer lag, while honest pre-commit reload loss remains if navigation completes before server commit (`PRC0211-PW01`/`PW02`/`PW05`: stale server wins over `localStorage` and overwrites it across 2 reloads; post-commit pre-ACK `PW03` and post-ACK `PW04` keep the new model).
- **`PRC-02.11-F02` (`LOCALLY_VERIFIED` — Test Audit & Transaction-Aware Fixture)**: Classified `PRC0210` tests (`SOURCE_STRUCTURE_GUARD`, `MOCK_SERVER_CHARACTERIZATION`, `REAL_PRODUCTION_HELPER_BEHAVIOR`, `INSUFFICIENT_COVERAGE`, noting `PRC0210-PW-C` waited for mock `acceptedWrite` before reload). Built `setupPrc0211Backend` separating receipt, `commitGate`, `responseGate`, `catalogGate`, and `olderAckGate`, adding `PRC0211-PW01`–`PW20` and `PRC0211-P01`–`P05`.
- **`PRC-02.11-F03` (`LOCALLY_VERIFIED` — Publisher-Prefix Catalog Compatibility)**: Updated `src/client/services/modelSelectionPolicy.ts` to allow publisher-prefix catalog mismatch ONLY for explicitly authorized (`Array.isArray(allowedKeyModels)` after deny-wins `OFF:`), properly namespaced, non-proprietary-Google models on multi-publisher hosts (`nvidia`, `together`, `groq`, `cerebras`, `huggingface`, `github`, `custom`, `mistral`, `perplexity`, plus matching `deepseek`/`anthropic` families). Preserved strict `google`/`openrouter` isolation and fail-closed checks (`PRC0211-C01`–`C20`, `PRC0210-P10` updated).
- **Fresh Local Verification**: RED pre-fix (`8` F03 unit failures + `8` PW failures) → GREEN: `test:prc02-reliability` **`221/221 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, isolated `/tmp/prc0211-ci-verify` `verify:ci` + `verify-ci-coverage.mjs` **`PASS`** (`api/index.js` untouched), `test:r7-1-model` `8/8`, `test:r4-sync` `10/10`, `test:r5-sync` `12/12`, `test:r6-hydration` `8/8`, `test:r6-sync` `12/12`, `PRC0211-PW01..PW20` `--repeat-each=3` **`60/60 PASS`**, `r75Corrections.spec.ts` **`4/4 PASS`**, full mocked PW 3 sequential shards **`134/134 PASS`** (`47 + 74 + 13`, `--workers=1 --retries=0`), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Boundaries & Open Items**: `PRC-02`, `PROD-05`, and `A05` remain **`OPEN`**; `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`.

---

## `PRC-02.12` — Explicit Model Selection, Dispatch Qualification, Compatibility Containment & Read-Only Pending Preference Assessment (`2026-12-30`)

- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `42fabbc2ad0c7a22a536e02a467256e98afc8cf6` (`main`), hosted CI `#53` run `52719119070` (`SUCCESS`, verify `163160139923`, PG `163160139345`), Vercel `dpl_Bdm2PvqStmxHBt1wEP3r4zwXJToJ` (`READY`). Reviewer-supplied prod observations noted OpenRouter `qwen/qwen4-35b-a3b -> recursive/flint-v1.1:free` ~468 ms rapid-reload failure (2nd reload failed, waited reload passed) without sufficient correlation to prove a single cause. `HAS_DOT_GIT=false` locally.
- **`PRC-02.12-F01` (`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS` — Dispatch Qualification)**: Reclassified misleading `PRC0211-PW01` as received HTTP `503` rejection (removed unused `skipDefaultCommit: true`) and qualified lifecycle boundaries `D0–D11` via `PRC0212-R01..R12` (`--repeat-each=3` **`36/36 PASS`**). No preventable client mutation-loss bug found in `dispatchAutoSync` / `syncQueue` / `tracker`; pre-commit reload loss remains the contract boundary assessed read-only in `A01`.
- **`PRC-02.12-F02` (`LOCALLY_VERIFIED` — Explicit User-Intent Tracking)**: Exported `ExplicitModelIntentRecord`, `ExplicitModelIntentQuery`, `ExplicitModelIntentTracker`, `createExplicitModelIntentTracker()`, and `shouldDispatchModelSyncImmediately()` from `chatGenerationCoordinator.ts`. Wired `handleExplicitModelSelect` in `DevEngine.tsx` (passing to `ModelSelector`, `ChatWindow` skill button, and `ModelsView` Set Primary; **`ChatWindow.tsx` & `ModelsView.tsx` byte-for-byte untouched**), kept automatic callers (`useModelSettings`, `useChatSessions`) raw, cleared intent on account reset & unmount, and gated `0ms` dispatch in `useChatSessions.ts` on BOTH `isModelOnlyPreferenceChange` AND matching `(userId, activeKeyId, exactModel, epoch)` intent (`PRC0212-I01..I18`, `PRC0211-P05` updated).
- **`PRC-02.12-F03` (`LOCALLY_VERIFIED` — Compatibility Containment)**: Restricted `MULTI_PUBLISHER_CATALOG_PROVIDERS` strictly to `new Set(['nvidia'])` (matching `SUPPORTED_SERVER_PROVIDERS`), removed `deepseek`/`anthropic` substring exceptions, and hardened `isNamespacedThirdPartyModel()` with `NAMESPACE_SEGMENT_RE` (`PRC0212-C01..C24`, `PRC0211-C13/C14/C18` updated). Pre-existing OpenRouter `undefined` allowlist behavior preserved under **`OPENROUTER_POLICY_DECISION_REQUIRED`**.
- **`PRC-02.12-A01` (`PROPOSED — READ_ONLY_ASSESSMENT — PENDING_OWNER_APPROVAL`)**: Full architecture assessment (Options A–H, criteria matrix, lifecycle states, conflict scenarios `A01–A18`, security/XSS/data-minimization, 14 explicit conclusions) recorded in `IMPLEMENTATION_PLAN.md` §54. **Zero implementation, zero new browser storage, zero ADR.**
- **Fresh Local Verification**: RED pre-fix (`239 passed, 24 failed`: `C16..C21` + `I01..I18`) → GREEN: `test:prc02-reliability` **`263/263 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, 16+ unit/security/regression suites + `verify-ci-coverage.mjs` **`PASS`**, isolated `/tmp/prc0212-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), `PRC0212-R01..R12` `--repeat-each=3` **`36/36 PASS`**, `prc02Reliability.spec.ts` + `r75Corrections.spec.ts` **`79/79 PASS`**, remaining 7 mocked PW specs **`35/35 + 32/32`** (**`146/146 PASS`** total across all 9 files, `--workers=1 --retries=0`), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Boundaries & Open Items**: `PRC-02`, `PROD-05`, and `A05` remain **`OPEN`**; `OPENROUTER_POLICY_DECISION_REQUIRED`; `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`.

## `PREF-01A` — Explicit Preference Intent Lifecycle, ACK Semantics & Behavioral Regression Hardening (`2026-12-30`)
- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `d2255118d43fc74ed232a9abb8ded581150d8d9e` (`main`), CI `#54` run `52750614033` (`SUCCESS`), Mocked PW `146/146 PASS`, DB PW `28/28 PASS`, Vercel `dpl_7iCTDQhgqoBefHSMWJWmvBvJUTGT` (`READY`). `HAS_DOT_GIT=false` locally.
- **`PREF-01A-F01` (`LOCALLY_VERIFIED` — Explicit Intent Lifecycle)**: Added causal `seq` validation (rejecting non-positive/non-finite `seq`), `getMatching()`, `invalidateMatching()`, and `invalidateIfMismatch()` to `createExplicitModelIntentTracker()` (`chatGenerationCoordinator.ts`). Updated `DevEngine.tsx` `handleExplicitModelSelect` to avoid recording reusable intent on explicit no-op selections and to clear obsolete intent on invalid/incompatible selections. Updated `useChatSessions.ts` to retire obsolete intent on no-diff and tuple mismatch transitions (`lastObservedPrefsTupleRef`) and pin `consumeMatching()` strictly to captured `scheduledIntentSeq` (`0ms` fast path & `50ms` atomic key+model coalesce preserved).
- **`PREF-01A-F02` (`LOCALLY_VERIFIED` — Client ACK Semantics & Correlation)**: Exported pure `classifyStateSyncResponse()` (`ACCEPTED`, `STALE_IGNORED`, `REJECTED`, `NO_OP`, `AMBIGUOUS`, `TRANSPORT_FAILURE`, `OBSOLETE_RESPONSE`) in `chatGenerationCoordinator.ts`. Fails closed on `{}`, `null`, arrays, primitives, non-boolean flags, malformed revisions, and contradictory `acceptedWrite` combinations; treats server `{ success: true, acceptedWrite: false, noOp: true }` as `NO_OP`; preserves legacy `{ success: true, revision: N }` and `R56.2-b` `{ success: true, staleIgnored: true, revision: 99 }`; stops fabricating `clientRevision` when `revision` is omitted. Tightened `IncrementalSessionSyncTracker.acknowledge()` to reject duplicate/replayed/mismatched batches with `reason: 'unknown_batch'`. Gated `serverSyncedRev` advancement in `useChatSessions.ts` (`flushUserState` + `dispatchAutoSync`) on finite `result.revision` and discarded `OBSOLETE_RESPONSE` before baseline updates while preserving `SYNC01` exact 2 lockstep occurrences and `PRC0210-R03/R04/R05`.
- **`PREF-01A-F03` (`LOCALLY_VERIFIED` — Behavioral Regressions)**: Added `PREF01A-I01..I14`, `PREF01A-A01..A18`, and mounted Playwright `PREF01A-PW01..PW12`. RED pre-fix (`268 passed, 27 failed`) → GREEN: `test:prc02-reliability` **`295/295 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, 16+ unit/security/regression suites + `verify-ci-coverage.mjs` **`PASS`**, isolated `/tmp/pref01a-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), `PREF01A-PW01..PW12` `--repeat-each=3` **`36/36 PASS`** (`PW02..PW12` `33/33` + `PW01` mock shape fix `3/3`), full mocked PW all 9 files **`158/158 PASS`** (`71 + 28 + 59`, `--workers=1 --retries=0`), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Boundaries & Open Items**: `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `PRC-02`, `PROD-05`, and `A05` remain **`OPEN`**; `OPENROUTER_POLICY_DECISION_REQUIRED`; `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`.

## `PREF-01A.1` — Mixed-Domain ACK Correctness, Immutable Batch Integrity & Production-Derived Regression Hardening (`2026-12-31`)
- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `df106d341deadc911b9f4a807245520c1022e045` (`main`), CI `#55` run `52760250406` (`SUCCESS`), Vercel `dpl_w3qmpJ3xm8cEHYPbvvXTCN7RXvcB` (`READY`). `HAS_DOT_GIT=false` locally.
- **`R01` (`LOCALLY_VERIFIED`)**: Strengthened `PREF01A-PW11` with distinct committed `B` and actual `staleIgnored: true` response; added `evaluateR01PostBCommitOracle` negative control (`PREF01A1-PW01`) and `A -> B -> C` convergence (`PREF01A1-PW02`).
- **`R02` (`LOCALLY_VERIFIED`)**: Relabeled `PREF01A-PW03` accurately as dispatched-uncommitted (`R02-C`), added `PREF01A1-R02-PREDISP` unit proof, and added `PREF01A1-PW03..PW10` covering natural rapid reload, committed ACK-pending, confirmed ACK (2 reloads), NVIDIA/OpenRouter/cross-provider sequences, and account switch during in-flight PUT.
- **`R03` (`LOCALLY_VERIFIED` — zero `UserController.ts` edits)**: Added `PARTIAL_ACCEPTED`, `DomainAckStatus`, `SubmittedSyncDomains`, `globalAcceptedWrite`, `prefsAck`, and `skillsAck` to `classifyStateSyncResponse()` (`chatGenerationCoordinator.ts`). Preserved legacy omitted `targetSessionIds` compatibility, `ACK-01` fail-closed sibling-applied exception, `R56.2-b`, `SYNC01` (exact 2 lockstep occurrences), and `PRC0210-R03/R04/R05`. Extracted single `runBoundedSessionRescue` helper (`useChatSessions.ts`) and settled prefs/skills strictly on `'confirmed'`. Updated `PREF01A-A14` and `SYNC05` to match R03 contract.
- **`R04` (`LOCALLY_VERIFIED`)**: Enforced module-scope `mapsExactlyEqual` (`Object.is`) + private cloned `Map` snapshots in `IncrementalSessionSyncTracker` (`beginDispatch` / `acknowledge`), validating `sessionFingerprints` and `sessionMutationVersions` before `inFlightBatches.delete()` and settling strictly from internal `tracked` state.
- **Fresh Local Verification**: RED pre-fix (`311 passed, 44 failed`) → GREEN: `test:prc02-reliability` **`355/355 PASS`**, `test:batch-a-r2` **`17/17 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, isolated `/tmp/pref01a1-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), targeted repeated PW `--repeat-each=3` **`216/216 PASS`**, full mocked PW all 9 files **`170/170 PASS`** (`58 + 28 + 47 + 24 + 13`, `--workers=1 --retries=0`), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**). `PREF01A1-PW12` relabeled honestly to fast-path zero-session verification.
- **Boundaries & Open Items**: `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `PRC-02`, `PROD-05`, and `A05` remain **`OPEN`**; `OPENROUTER_POLICY_DECISION_REQUIRED`; `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`.

---

## `PREF-01A.2` — CI `#56` Corrective Iteration: Deterministic Preference Convergence & A1/B/A2 Regression Reliability (`2026-12-31`)

- **Status**: `TESTS-ONLY LOCALLY VERIFIED — PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), AND OWNER ACCEPTANCE` (`RUNTIME_GATE: NOT_ELIGIBLE`, `RUNTIME_FILES_CHANGED = 0`)
- **Historical Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `1eb5ac51c0bb3c9602f28b302a3f7d0fa79c95b7` (`main`), CI `#56` run `52956245902` (`FAILURE`), failed job `163957847166` (mocked PW `169 passed, 1 failed`: `PRC028-PW05:2643:74` `Expected "light", Received "midnight"`; PG job `163957846787` `SUCCESS`; reliability `355/355`). **CI `#56` is NOT declared repaired until a new exact-commit hosted CI run passes.**
- **Root Cause (`H1` Confirmed)**: Unmodified `PRC028-PW05` reproduced naturally at `3/20` failures (`17 passed, 3 failed`, repeats `#1`, `#3`, `#14`) with `trace.zip` proving `evaluate` read `window.__prc028Fetches` mid-flight **`1.2–3.3 ms` BEFORE `PUT #2` (`B=midnight`) ended and `2.3–31.8 ms` BEFORE `PUT #3` (`A2=light`) started**. Zero client runtime defect demonstrated.
- **Changes (2 test files only)**: Hardened `PRC028-PW05` (`window.__prc028PendingFetchCount`, `txLog`, `inFlightCount`, `evaluatePrc028ThemeConvergenceOracle`), hardened `PREF01A-PW11` (post-`A1` delivery settlement before read), classified read-only `R75-PW04` and remaining convergence tests `CORRECT_AS_IS`, and added `PREF01A2-PW01..PW08` (`e2e/prc02Reliability.spec.ts`) plus `PREF01A2-01..10` (`src/server/tests/prc02Reliability.test.ts`). Zero sleeps, zero timeout bumps, zero retries.
- **Fresh Local Verification**: `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`365/365 PASS`**, `PRC028-PW05` `--repeat-each=20` **`20/20 PASS`**, related repeat-3 **`69/69 PASS`** (`33 + 36`), full mocked PW all 9 files **`178/178 PASS`** (`35 + 36 + 28 + 47 + 32`, `--workers=1 --retries=0`), `verify-ci-coverage.mjs` **`PASS`** (`46` steps), isolated `/tmp/pref01a2-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Boundaries & Open Items**: `PREF-01A` / `PREF-01A.1` / `PREF-01A.2` pending acceptance; `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `PRC-02`, `PROD-05`, and `A05` remain **`OPEN`**; `OPENROUTER_POLICY_DECISION_REQUIRED`; `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`.

---

## `PREF-01A.3` — Duplicate Preference PUT Investigation: Deterministic Dispatch Ownership & CI `#57` Correction (`2026-12-31`)

- **Status**: `LOCALLY_VERIFIED — PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), AND OWNER ACCEPTANCE` (`RUNTIME_GATE: ELIGIBLE`, `RUNTIME_FILES_CHANGED = 2`)
- **Historical Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `559702568659dd6d5b8c83da545c0e05ec2b8622` (`main`), CI `#57` run `52963044186` (`FAILURE`), failed job `163980332889` (mocked PW `177 passed, 1 failed`: `PREF01A2-PW01:6598:39` Received `['light', 'midnight', 'midnight', 'light']`; PG job `163980333242` `SUCCESS`; hosted reliability `365/365`). **CI `#57` is NOT declared repaired until a new exact-commit hosted CI run passes.**
- **Root Cause (`H1`/`H2`/`H5` Confirmed RED)**: When `A1` (`light`) completed before `B`'s (`midnight`) real `50ms` `prefTimer` fired, post-ACK `dispatchAutoSync(true)` dispatched `B` (`token=2`, held at `bGate`); when `B`'s stale timer fired before React committed `A2` and ran cleanup, `computeDiff()` returned `prefsDirty: true` (`hash(B) !== lastSyncedPrefsHash`), dispatching duplicate `B` (`token=3`). Reproduced RED deterministically in tracker+queue (`['light','midnight','midnight','light']`), unit tests (`366 passed, 11 failed`), and mounted browser `PREF01A3-PW01` (`['light','midnight','midnight','light','light']` — also exposing symmetric duplicate `A2`).
- **Minimal Runtime & Test Changes (4 files)**: Added `hasLatestInFlightPrefsMatching(prefsHash)` in `src/client/services/incrementalSyncTracker.ts` (checks only the highest-token active `prefsDirty` batch in the current epoch); filtered redundant `prefsDirty` onto `liveDiff` in `src/client/hooks/useChatSessions.ts` `dispatchAutoSync` (preserving mixed `skillsDirty`/`dirtySessions`, `r4Sync`, `r7Incremental`, `PREF07`, and `SYNC01` exact 2 lockstep occurrences) and switched post-ACK reconcile to `!tracker.hasLatestInFlightPrefsMatching(postPrefsHash)`. Added `PREF01A3-01..12` and `PREF01A3-PW01..PW06` (`PREF01A2-PW01` strict `txLog` equality unrelaxed). `chatGenerationCoordinator.ts` and `UserController.ts` untouched.
- **Fresh Local Verification**: `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`377/377 PASS`**, `verify-ci-coverage.mjs` **`PASS`** (`46` steps), isolated `/tmp/pref01a3-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), `PREF01A2-PW01` repeat 30 **`30/30 PASS`**, `PRC028-PW05` repeat 20 **`20/20 PASS`**, related repeat-3 **`87/87 PASS`** (`18 + 42 + 27`), full mocked PW all 9 files **`184/184 PASS`** (`71 + 40 + 3 + 32 + 38`, `overlap_or_missing = 0`, `--workers=1 --retries=0`), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Boundaries & Open Items**: `PREF-01A` / `PREF-01A.1` / `PREF-01A.2` / `PREF-01A.3` pending acceptance; `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `PRC-02`, `PROD-05`, and `A05` remain **`OPEN`**; `RAG-REC-01` `SEPARATE BACKLOG — NOT STARTED`; `OPENROUTER_POLICY_DECISION_REQUIRED`; `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`.

---

## `PREF-01A.4` — Preference Ownership Preservation During Queue Replacement & Duplicate Dispatch Protection (`2027-01-01`)

- **Status**: `LOCALLY_VERIFIED — PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), AND OWNER ACCEPTANCE` (`RUNTIME_FILES_CHANGED = 3`)
- **Historical Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `d4b1b88ac67ed1753f14fd30bd74624c1f92affd` (`main`), CI `#58` run `53004814644` (`SUCCESS`, Reliability `377/377`, Mocked PW `184/184`, PG PW `28/28`), Vercel `dpl_DK4UdP79tuFMp2p2tHhRUFr6x1qY` (`READY`). Historical CI `#56` (`52956245902` `FAILURE`) and `#57` (`52963044186` `FAILURE`) preserved.
- **Root Cause (`PREF-01A.3-R01`, `SOURCE_CONFIRMED` + `HELPER_LEVEL_REPRODUCED`)**: `tracker.beginDispatch()` added batches to `inFlightBatches` before `syncQueue.enqueue()` executed `sender()`. When mixed batch `B+K1` (or `B+S1`) queued under `'debounced-auto-sync'` behind an active request, `B+K2` (or `B+S2`) saw `hasLatestInFlightPrefsMatching(B) === true`, stripped `prefsDirty: false`, superseded `B+K1` into `NO_OP`, and stranded `B` dirty with zero owners.
- **Minimal Runtime & Test Changes (5 files)**:
  - `src/client/services/incrementalSyncTracker.ts`: added private `batchMeta` (`coalesceKey`, `dispatchPhase: 'queued' | 'dispatched'`), shared `matchesTrackedBatch()`, optional 4th `options` param on `beginDispatch()`, `markBatchDispatched()`, and `hasSurvivingPrefsOwnerForCoalesceKey()` (public `DispatchedSyncBatch` shape unchanged).
  - `src/client/services/chatGenerationCoordinator.ts`: added `onBeforeDispatch` callback immediately before `Promise.race(...)` and moved `enqueuedEpoch !== epoch` before `latestByCoalesceKey` check so account-switch cancellations resolve as `'OBSOLETE_RESPONSE'`.
  - `src/client/hooks/useChatSessions.ts`: used `hasSurvivingPrefsOwnerForCoalesceKey(livePrefsHash, 'debounced-auto-sync')` for mixed dispatches while retaining `hasLatestInFlightPrefsMatching(livePrefsHash)` for prefs-only dispatches; passed `initialDispatchPhase: 'queued'` and `onBeforeDispatch: () => tracker.markBatchDispatched(batch)` (`PREF01A3-12`, `liveDiff`, literal `coalesceKey`s, exact 2 `SYNC01` lockstep occurrences intact).
  - `src/server/tests/prc02Reliability.test.ts`: added 55 tests (`PREF01A4-A01..F05`, RED `398/34` → GREEN `432/432`) and widened `dispatchAutoSyncSlice` to `+ 7500`.
  - `e2e/prc02Reliability.spec.ts`: added `PREF01A4-PW01..PW10` (mounted `POST /api/ai/create-skill`, `Terminals`→`System Settings` navigation, `autosave` wire check in `PW02`, and `serverCustomSkills` state in `setupPrc0211Backend` for `PW10`).
- **Fresh Local Verification**: `typecheck`/`lint`/`vite build` **`PASS`**, `30/30` unit/contract/security/sync suites + `verify-ci-coverage.mjs` **`PASS`** (`test:prc02-reliability` **`432/432`**), isolated `/tmp/pref01a4-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), `PREF01A2-PW01` repeat 30 **`30/30 PASS`**, `PRC028-PW05` repeat 20 **`20/20 PASS`**, `PREF01A4-` repeat 5 **`50/50 PASS`**, related repeat-3 **`81/81 PASS`**, full mocked PW all 9 files **`194/194 PASS`** (`71 + 48 + 75`, `overlap_or_missing = 0`, `--workers=1 --retries=0`), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Boundaries & Open Items**: `PREF-01A` / `PREF-01A.1` / `PREF-01A.2` / `PREF-01A.3` / `PREF-01A.4` pending acceptance; `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `PRC-02`, `PROD-05`, and `A05` remain **`OPEN`**; `RAG-REC-01` `NOT STARTED`; `OPENROUTER_POLICY_DECISION_REQUIRED`; `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`.

---

## `ENG-03` — CI Scalability, Deterministic Playwright Partitioning & Exact Regression Coverage Enforcement (`2027-01-01`)

- **Status**: `CI-ONLY LOCALLY_VERIFIED — PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI, AND OWNER ACCEPTANCE` (`RUNTIME_FILES_CHANGED = 0`, `PRODUCT_TEST_FILES_CHANGED = 0`, `PLAYWRIGHT_CONFIG_CHANGED = 0`, `DEPENDENCIES_CHANGED = 0`)
- **Historical Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `a4aadc046a3da294955ba13606da284cda469e7a` (`main`), CI `#59` run `53125057693` (`FAILURE`, job `164508723540` Step 44 timed out at 5m: `194` discovered, `165` passing recorded, `29` unconfirmed, `0` assertion failures before timeout; `PRC028-PW05` & `PREF01A2-PW01` PASS; Reliability `432/432`; PG job `164508723287` `SUCCESS`, PG PW `28/28`). **CI `#59` is NOT declared resolved until a new exact-commit hosted CI run passes.**
- **CI-Only Changes (4 files; `persistence-integration` untouched)**:
  - `scripts/playwright-ci-partitions.mjs` (created): unfiltered canonical discovery via local `@playwright/test/cli.js`, `U+203A` (`›`) delimiter for `--test-list`, serial/hook indivisibility detection, balanced deterministic `group-a/b/c` (`65/65/64`), SHA-256 plan/list verification, DB test exclusion (`liveDb*.spec.*` + live `playwright.db.config.ts` discovery), stale artifact purge before run, group-isolated `test-results/<group>` & `playwright-report/<group>`.
  - `scripts/verify-playwright-ci-partitions.mjs` (created): fail-closed exact-coverage verifier (`verify [--write-step-summary]`, `--self-test` covering `ENG03-C01..C26`), secret/path redaction.
  - `scripts/verify-ci-coverage.mjs` (modified): added `verifyMockedPlaywrightPartitioning()` enforcing step order, `<= 5 min` caps, zero `continue-on-error`/`|| true`/`--pass-with-no-tests`, zero raw `npx playwright test` in `verify`, `retries: 0`, and `workers: 1`.
  - `.github/workflows/ci.yml` (modified, `verify` job only): added `ENG03_SELF_TEST`, `plan_pw_mock`, sequential `test_pw_mock_a/b/c` (`5 min` each), and aggregate `test_pw_mock` (`1 min`) inside unchanged `25 min` `verify` cap; expanded failure-only artifact upload (`retention-days: 7`, pinned SHA) and `GITHUB_STEP_SUMMARY` (`if: ${{ !cancelled() }}`).
- **Fresh Local Verification**: `ENG03-C01..C26` self-test **`26/26 PASS`**, `verify-ci-coverage.mjs` **`PASS`** (`51` steps), drift negative controls **`8/8 PASS`**, sequential mocked Playwright `group-a` **`65/65 PASS`** (`194.4s` / `3.2m`), `group-b` **`65/65 PASS`** (`222.7s` / `3.7m`), `group-c` **`64/64 PASS`** (`265.8s` / `4.4m`), exact-coverage verifier **`PASS`** (`194/194`, `0` failed/skipped/interrupted/retried, total `682.8s` / `11.4m` local), failure-path `OUTCOME_GROUP_B=failure` exit `1` (`INCOMPLETE_EXECUTION_COVERAGE`), `test:r5-ci` **`10/10`**, `test:r7-5` **`24/24`**, `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`432/432`**, `test:provider-key-validation` **`9/9`**, `test:brain-learning-sync` **`36/36`**, `test:unit`/`security`/`sandbox-security`/`regressions`/`r39-r45`/`r46-r48`/`r49-r52`/`r53` **`PASS`**, isolated `/tmp/eng03-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**), `PYYAML_AVAILABLE=false` (external YAML linter unavailable).
- **Boundaries & Open Items**: `PREF-01A`..`PREF-01A.4` pending acceptance; `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `PRC-02`, `PROD-05`, and `A05` remain **`OPEN`**; `RAG-REC-01` `NOT STARTED`; `OPENROUTER_POLICY_DECISION_REQUIRED`; `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`.

---

## `PREF-01A.5` — Deep Server Revision Investigation & Sync Observability (`2027-01-01`)

- **Status**: `INVESTIGATION + BOUNDED DIAGNOSTICS LOCALLY_VERIFIED — PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), AND OWNER DECISION` (**zero persistence/revision/ACK/queue/retry/DB/API/CI behavior changes**)
- **Accepted Baseline (`ENG-03` `OWNER ACCEPTED / CLOSED`)**: `c35c4a5898ed672152f93b926b4a1f4e01910cbc` (`main`), CI `#60` run `53129539664` (`SUCCESS`: Verify `164522672915`, Persistence integration `164522673255`, Reliability `432/432`, Mocked PW `194/194`, PG PW `28/28`, `PREF-01A.4` mocked PW `10/10`), Vercel `dpl_APevt4WmN55oPFApcwRjLxXCcmKg` (`READY`).
- **Root Causes Verified**:
  - **Primary (`SOURCE_CONFIRMED` + `REPRODUCED`)**: `userStateRevisions` (`UserController.ts:62`) is a process-local in-memory `Map<string, number>` with no durable `state_revision` column in `schema.ts`. Serverless cold-vs-warm split-brain returns `0` on GET, client sends `1`, warm instance (`32`) rejects preference write with HTTP `200` `staleIgnored: true` (session-only partial writes bypass `!isSessionOnlyPartialWrite`; `userPreferences` lacks OCC/`updatedAt`).
  - **Secondary (`SOURCE_CONFIRMED` + `REPRODUCED`)**: `dispatchAutoSync` staleIgnored branch bumps `pendingSyncRevisionRef` then calls `runBoundedSessionRescue` (which strips `prefsDirty: false, skillsDirty: false`), stranding the preference until a later unrelated mutation sends `clientRevision: 33`. `flushUserState` lacks `syncFromServer` on `staleIgnored` and `PARTIAL_ACCEPTED` handling; post-ACK reconcile skips `STALE_IGNORED`.
- **Bounded Diagnostics Added**: `src/shared/syncDiagnostics.ts` (`MAX_SYNC_DIAGNOSTIC_EVENTS = 60`, `account_instance_local`, strict allowlist, deep-frozen events, zero storage/fetch/beacon), observational `[SYNC_SERVER]` log lines (`proc-<hex>` log-only tag in `UserController.ts`), observational client hooks (`incrementalSyncTracker.ts`, `chatGenerationCoordinator.ts`, `useChatSessions.ts`), and Admin Console `SyncDiagnosticsCard` + `'sync'` filter (`AdminDebugView.tsx`).
- **Fresh Local Verification**: `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`480/480 PASS`** (incl. `PREF01A5-SR01..14`, `PA01..16`, `OBS01..18`), unit/security/sandbox/regression/provider/brain/R7*/CI-coverage/partition self-tests **`PASS`**, isolated `/tmp/pref01a5-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), partitioned mocked PW **`202/202 PASS`** (`group-a` `68/68` `238.3s`, `group-b` `68/68` `292.8s`, `group-c` `66/66` `327.1s` — **local `group-c` `5.45m` watch item** vs hosted `5m` cap), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Boundaries & Open Items**: Pre-existing Admin Console `?token=` SSE URL (`useChatSessions.ts:2979` / `AdminController.ts:17`) and raw proxy logging (`AdminController.ts:71`) disclosed untouched; `PREF-01A..01A.4` pending; `PREF-01B/C/D` remain **`HOLD / NOT AUTHORIZED`**; `PRC-02`, `PROD-05`, and `A05` remain **`OPEN`**; `RAG-REC-01` `NOT STARTED`; `OPENROUTER_POLICY_DECISION_REQUIRED`; `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`.

---

## `PREF-01A.5.1` — Diagnostic Correctness & Real Server Qualification (`2027-01-02`)

- **Status**: **`PENDING_INDEPENDENT_REVIEW`** (`PREF-01A.5`: `CORRECTIVE_REVIEW_PENDING`; **zero persistence/revision/ACK/queue/retry/DB/API/CI behavior changes**)
- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE`)**: `6852727aedfda5f4f7eb7c9f156d444745ba59d3` (`PREF-01A.5`), CI `#61` run `53136289288` (`SUCCESS`: Verify `164543769841`, Persistence integration `164543769669`, Reliability `480/480`, Mocked PW `202/202`, PG PW `28/28`). `ENG-03` (`c35c4a58`) **`ACCEPTED_CLOSED`**.
- **Three Findings Fixed Locally**:
  - **`A5-F01` (HIGH)**: Replaced misleading client `'revision_stale'` / `SYNC_STALE_REVISION_OBSERVED` emissions with `SYNC_STALE_OBSERVED` / `'stale_unspecified'` / `evidenceLevel: 'client_observed'` guarded by active account epoch (`chatGenerationCoordinator.ts`, `useChatSessions.ts`); split server post-tx diagnostics via pure `classifyServerSyncDiagnostic()` (`UserController.ts`, internal `skippedForeignSessionCount` outside HTTP body); updated `AdminDebugView.tsx` `SyncDiagnosticsCard` badges (`cat=`, `ev=`, `tx=`, `acc=`, `skills=`).
  - **`A5-F02` (MEDIUM)**: Added request-local `diagTxPhase` in `UserController.ts` and replaced all 5 unconditional `SYNC_SERVER_TRANSACTION_ROLLED_BACK` catch emissions with `classifyServerTxFailureDiagnostic(diagTxPhase, ...)`.
  - **`A5-F03` (HIGH)**: Reclassified `PREF01A5-SR01..04` (`[STATIC_ARCHITECTURE_GUARD]`) & `SR05` (`[CLIENT_WITH_MOCK_SERVER]`), updated `SR11`, added `PREF01A51-DG01..24`, real production-controller `PREF01A51-RC01..14` (`REAL_CONTROLLER_WITH_CONTROLLED_DB`), multi-process PG worker fixture + `PREF01A51-PG01..08` (`BLOCKED_ENVIRONMENT` locally), and `PREF01A51-PW01..08` (`PREF01A5-PW03` updated).
- **Fresh Local Verification**: `typecheck`/`lint`/`vite build`/`compile_applet` **`PASS`**, `test:prc02-reliability` **`518/518 PASS`**, unit/security/sandbox/regression/provider/streaming/brain/R7*/CI-coverage/partition self-tests **`PASS`**, isolated `/tmp/pref01a51-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched during isolated run; regenerated by `compile_applet` `npm run build`: `fa7b71e9... -> 07a5c68d...`), partitioned mocked PW **`210/210 PASS`** (`70/70/70`: `256.1s` / `282.9s` / `332.0s` — **local `group-c` `5.5m` watch item** vs hosted `timeout-minutes: 5`), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Boundaries & Open Items**: `PREF-01B/C/D`: **`HOLD`**; `PRC-02`, `PROD-05`, `A05`: **`OPEN`**; `HOSTED_EXACT_COMMIT_CI: PENDING`; `PRODUCTION_REQUALIFICATION: PENDING`; `OWNER_ACCEPTANCE: PENDING`; `SEC-CTX-01/02` disclosed untouched; `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`.

---

## `ENG-04` — Database Integration Testing & CI Failure Prevention Policy (`2027-01-02`)

- **Status**: **`IMPLEMENTED LOCALLY — PENDING INDEPENDENT REVIEW`** (**documentation & instructions only**; zero runtime, test, schema, CI, or skill-registry edits; `api/index.js` untouched).
- **Verified Hosted CI Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE`)**: **`CI #62`** (run `53274362405`, commit `737061114d86cd748df67c607f8fe93f883078d0`, `PREF-01A.5.1`) **`FAILURE`** — Verify job `164982206133` **`SUCCESS`** (Mocked PW `70/70/70 = 210/210`); Persistence integration job `164982206338` **`FAILURE`** (PG PRC-02 `31 passed, 2 failed`: `PREF01A51-PG05` & `PREF01A51-PG08`; PG PW **`NOT_REACHED`**). Previous green baseline: `6852727aedfda5f4f7eb7c9f156d444745ba59d3` (`CI #61`, run `53136289288` **`SUCCESS`**).
- **Artifacts Created & Integrated**:
  - Created [`docs/engineering/DATABASE_TESTING_RULES.md`](../../engineering/DATABASE_TESTING_RULES.md) (`DB-01`–`DB-15`, proposal-only note for future specialized PG skill).
  - Created [`docs/engineering/CI_FAILURE_TRIAGE.md`](../../engineering/CI_FAILURE_TRIAGE.md) (`CI-TRIAGE-01`–`CI-TRIAGE-12`, 19-field template, `CASE 01`–`CASE 08`).
  - Integrated cross-references into `AGENTS.md`, `docs/engineering/skills/skill-routing.md` (rows `1.`–`9.` preserved; scenarios `A–G` added), `docs/engineering/AI_STUDIO_WORKFLOW.md` (§10 + 10-field reading receipt), and Local Brain / planning / debt docs.
- **Open Items Preserved**: `PREF-01A.5.1` (`CORRECTIVE_REVIEW_PENDING`), `PREF01A51-PG05` (`OPEN — RUNTIME CONCURRENCY DEFECT`), `PREF01A51-PG08` (`OPEN — TEST HARNESS DEFECT`), `PREF-01A.5.2` (`PROPOSED ONLY — NOT AUTHORIZED`), `ENG-02B`/`ENG-03` (`OWNER ACCEPTED / CLOSED`), `PREF-01B/C/D` (`HOLD`), `PRC-02`/`PROD-05`/`A05` (`OPEN`), `RAG-REC-01` (`NOT STARTED`), `OPENROUTER_POLICY_DECISION_REQUIRED`, `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`.

---

## `PREF-01A.5.2` — Atomic Preference First-Write Correction & Fault Injection Isolation (`2027-01-02`)

- **Status**: **`IMPLEMENTED — REAL POSTGRESQL VERIFICATION PENDING`** / **`PENDING_INDEPENDENT_REVIEW`** (Issues A/B/C kept distinct: `A` = `PREF01A51-PG05` first-write concurrency fixed locally; `B` = `PREF01A51-PG08` fault-injection lifecycle fixed locally; `C` = `PROD-05` process-local `userStateRevisions` `Map` remains **`OPEN`** / untouched).
- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE`)**: `014eaaed27c6c748207e1d21434581e2e79de932` (`ENG-04`, `main`), **`CI #63`** run `53276839834` **`FAILURE`** (Verify `164990165601` `SUCCESS`, Reliability `518/518`, Mocked PW `210/210`; Persistence integration `164990165400` **`FAILURE`**, PG PRC-02 `31 passed, 2 failed`: `PG05`/`PG08`, DB PW `NOT_REACHED`). Prior: `CI #62` `53274362405` on `737061114d86cd748df67c607f8fe93f883078d0` (`FAILURE`).
- **Authorized Workstreams Implemented**:
  - **`PREF-01A.5.2-R0`**: Revalidated exact original `ENG04-V01..V22` scenarios without editing ENG-04 policy docs; `ENG04-V15` honestly disclosed 2 pre-existing `ENG-02B` broken relative links at `docs/engineering/skills/skill-routing.md:30`. `ENG-04` remains `PENDING_MASTER_ACCEPTANCE`.
  - **`PREF-01A.5.2-F01` (`UserController.ts`)**: Added private `buildUserPreferencesConflictUpdate` helper and replaced unprotected missing-row `INSERT` with atomic `INSERT ... ON CONFLICT (user_id) DO UPDATE SET <only supplied cols> WHERE <IS DISTINCT FROM on supplied cols> RETURNING user_id`, setting `nonSessionMutated = true` iff `upserted.length > 0` (preserving existing-row `SELECT -> stableJsonEqual -> UPDATE`, `PREF01A5-SR07`, partial patches, unchanged suppression, `updatedAt`, and ACK/revision contract).
  - **`PREF-01A.5.2-F02` (`prc02Postgres.test.ts`)**: Added strict `DB-03` `withSingleShotTxFault` / `restoreTxDescriptor` / `assertJsonBody` helpers restoring `db.transaction` strictly in `finally` before independent `GET` (status `200` before `revision === 5`) and direct PG readback; preserved unseeded concurrent `PG05`; added `PREF01A52-PG01..12` and `PREF01A52-FI01..08`.
  - **Controlled-DB double & regressions (`prc02Reliability.test.ts`)**: Upgraded `userPreferences` fake insert (`23505` on unprotected conflict + faithful `onConflictDoUpdate` partial/`IS DISTINCT FROM` merge), fixed bare string literal capture in `extractEqLiterals` and where-clause `uid` resolution in `update`, and added `PREF01A52-RC01..12` + `PREF01A52-FIU01..08`.
- **Fresh Local Verification**: `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`538/538 PASS`** (`518 + 20`), 18 unit/security/sandbox/regression/R* suites + `verify-ci-coverage.mjs` + `verify-playwright-ci-partitions.mjs --self-test` **`PASS`**, isolated `/tmp/pref01a52-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched byte-for-byte), partitioned mocked PW **`210/210 PASS`** (`70/70/70`: `208.8s` / `248.4s` / `293.9s`, `0` failed/skipped/retried), `test:prc02-pg` fail-closed & DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Boundaries & Open Items**: `ENG-02B`/`ENG-03`: `ACCEPTED_CLOSED`; `ENG-04`: `PENDING_MASTER_ACCEPTANCE`; `PREF-01A.5.1`: `CORRECTIVE_REVIEW_PENDING`; `PREF-01B/C/D`: `HOLD`; `PRC-02`/`PROD-05`/`A05`: `OPEN`; `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`.
