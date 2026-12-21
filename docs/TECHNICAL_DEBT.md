# Technical Debt Registry (Reconciled with Canonical P00–P12 Roadmap)

**Canonical Authority**: [`/IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md)  
**Last Reconciled**: `2026-12-18`

This document preserves all historical M04 technical debt items alongside P00.1 / P00.2 audited technical debt, distinguishing **critical security blockers** from **reliability bugs** and **optional optimizations**, and binding every item to a responsible milestone. Items are marked resolved only after verified source remediation and passing tests.

---

## 1. Preserved Historical M04 Technical Debt (`docs/TECHNICAL_DEBT.md`)

### TD-01: In-Memory Reflection Logs *(Security / Memory Leak Reliability)*
- **Original Source**: M04 (`docs/TECHNICAL_DEBT.md`), `ExecutionIntegrationService.ts:36` (`public static reflectionLogs: ReflectionRecord[] = []`).
- **Original Problem**: Unbounded static in-memory array accumulates `ReflectionRecord` objects over server process lifetime.
- **Still Applicable**: **Yes (`[VERIFIED]` in source)**.
- **Classification**: Reliability / Memory Leak Blocker *(not optional)*.
- **Responsible Milestone**: **`P01-B-02`** (bound/remove static array) → **`P05`** (durable scoped reflection records under RLS).
- **Dependencies**: `P01-B-01`, `P01-A-04`.
- **Status**: Open (`[UNRESOLVED]`).

### TD-02: In-Memory Learning Queue *(Reliability & Governance)*
- **Original Source**: M04 (`docs/TECHNICAL_DEBT.md`), Notion Task `Asynchronous Learning Queue Promotion`, `ExecutionIntegrationService.ts:37` (`public static learningLogs: LearningResult[] = []`).
- **Original Problem**: Unbounded static array holds learning decisions/candidates instead of durable asynchronous processing; currently paired with runtime `NotionBrainDestination` cross-wiring (`Invariant 17` violation).
- **Still Applicable**: **Yes (`[VERIFIED]` in source)**.
- **Classification**: High-Priority Isolation & Reliability Blocker (`P01-A-05` / `P01-B-02`) → Asynchronous Queue (`P04` / `P05`).
- **Responsible Milestone**: **`P01-A-05`** (sever runtime Notion destination) + **`P01-B-02`** (remove unbounded array) → **`P04` / `P05`** (durable Memory Inbox promotion queue).
- **Dependencies**: `P01-A-05`, `P01-B-01`, `P04`.
- **Status**: Open (`[UNRESOLVED]`).

### TD-03: N+1 Hydration in Retriever / `DrizzleVectorStore` *(Optional Optimization)*
- **Original Source**: M04 (`docs/TECHNICAL_DEBT.md`), `SimpleRetriever.ts`, `DrizzleVectorStore.ts`.
- **Original Problem**: Potential N+1 query pattern hydrating vector matches (`DrizzleVectorStore.upsert/delete` also throw `Not implemented`).
- **Still Applicable**: **Yes (`[VERIFIED]` — `DrizzleVectorStore.ts:16-44`)**.
- **Classification**: **Performance / Scalability Optimization** *(not a P01 security blocker; see `DEF-08`)*.
- **Responsible Milestone**: **`P05`** (Hybrid RAG & `pgvector` HNSW optimization).
- **Dependencies**: `P01-A-04` (`knowledge_nodes` RLS), `P05`.
- **Status**: Open — Scheduled (`P05`).

### TD-04: Character-Count Token Estimator Heuristic (`chars / 4`) *(Quality / Cost / Affordability Blocker)*
- **Original Source**: M04 (`docs/TECHNICAL_DEBT.md`), Notion Task `Character Heuristic Token Estimation Replacement`, `SimpleContextBuilder.ts`.
- **Original Problem**: Context builder estimates token budget with `chars / 4` heuristic instead of accurate full-request model-aware tokenization & adaptive budget clamping, risking truncation errors or HTTP `402` affordability failures (e.g., greeting requesting `65,536` output tokens vs `10,665` affordable max on OpenRouter).
- **Still Applicable**: **Yes (`[VERIFIED]`)**.
- **Classification**: Quality, Resource & Cost Optimization (`M12` / `FINAL-09` Notion `437fb68a...08f96` & `...c927d2`).
- **Responsible Milestone**: **`P02-A`** (Model Capability Registry + Full Request Token Estimation + Adaptive Output Budget + Presets + 402/429 Recovery) → **`P02-C`** (actual usage/finish reason/truncation) → **`P05`** (advanced context compression & memory/RAG selection) → **`P08`** (token efficiency evals).
- **Dependencies**: `P02-A`.
- **Status**: Open (`[UNRESOLVED — Reconciled in P02-A..P08 Planning]`).

### TD-05: Ad-Hoc `ExecutionIntegrationService` Lifecycle & DI *(Code Quality / Architecture)*
- **Original Source**: M04 (`docs/TECHNICAL_DEBT.md`).
- **Original Problem**: Ad-hoc controller instantiation of `ExecutionIntegrationService` instead of consistent scoped DI container lifecycle.
- **Still Applicable**: **Yes (`[VERIFIED]`)**.
- **Classification**: Maintainability Refactor *(non-blocker)*.
- **Responsible Milestone**: **`P01-B-01` / `P02-B`** (alongside durable DB repository injection & Model/Tool Gateway consolidation).
- **Dependencies**: `P01-B-01`.
- **Status**: Open (`[UNRESOLVED]`).

### TD-06: Legacy Monolithic Branches Behind `AgentFeatureFlags` in `ChatController.ts` *(Maintainability Refactor)*
- **Original Source**: M04 (`docs/TECHNICAL_DEBT.md`), `ChatController.ts`, `AgentFeatureFlags.ts`.
- **Original Problem**: Large legacy execution paths stay behind feature flags (`ChatController.ts` >1,300 LOC), raising cognitive load and bug surface (e.g., duplicated Judge0 fallback at `:103-135, 797-835`).
- **Still Applicable**: **Yes — with P01 Security Caveat**: dangerous Judge0/host paths must be removed immediately in `P01-A-02`; safe rollback flags remain until `P02-C` unified streaming passes gate (Invariant 15).
- **Classification**: Security Removal (`P01-A-02` for Judge0) + Cleanup Refactor (`P02-C` / `P03-C`).
- **Responsible Milestone**: **`P01-A-02`** (strip Judge0/RCE immediately) → **`P02-C` / `P03-C`** (retire obsolete monolithic chat paths once unified stream gate passes).
- **Dependencies**: `P01-A-02`, `P02-C`.
- **Status**: Open (`[UNRESOLVED]`).

---

## 2. Newly Audited Technical Debt (`P00.1` & `P00.2` Findings)

| Debt ID | Description & Evidence | Classification | Responsible Milestone | Dependencies |
|---|---|---|---|---|
| **TD-07** | **Vite Client Secret, Helper Route Security & CI Dependency Governance**: Remediated Vite `define` `GEMINI_API_KEY` embed, client `@google/genai` SDK code, `RC-01..RC-09`, and `FINAL-01..FINAL-08`. Reconciled `npm audit --json` lockfile baseline records **`32` advisories** (`4` critical, `11` high, `12` moderate, `5` low tracked as non-blocking CI telemetry pending `P01-A` dependency governance). Remaining containment limits: non-Google server adapters deferred to `P02-A`, cooperative remote `AbortSignal` limit, empty idempotent `POST` registry until `P01-B`/`P06`. *Owner rotation of previously exposed `GEMINI_API_KEY` remains required.* | **CRITICAL Security Blocker** | **`P01-A-01`** *(**ACCEPTED 2026-12-17** — Commit `d0a43874` / CI Run `49842962887`; `11/11` unit + `17/17` security + clean `npm ci` + `verify:ci` PASS)* | Rotation (if ever deployed) |
| **TD-08** | **Host RCE / FS Fallback & Judge0 Leak**: Stripped all host `child_process`, `os.tmpdir()`, `isLocalPath()`, host `fs.*`, and `ce.judge0.com` RCE fallbacks across `ToolExecutionAdapter`, `E2BWorkspace`, `ChangeSetService`, `WorkspaceController`, and `ChatController`; introduced vendor-agnostic `SandboxContract`, `sandboxConfig`, `workspacePolicy`, `activeCommandRegistry`, `boundedOutput`, `WorkspaceService`, and removed spoofable `x-workspace-user-id`/`x-session-user-id` fallback headers in `WorkspaceController` and `AgentSessionController`; added browser `E2B_API_KEY`/`SANDBOX_PROVIDER` build checks & truthful unavailable UI states (`CodePreview`, `WorkspaceTab`, `WorkspaceTerminal`). Review 1 (`R01`–`R04` on `b2893757` / CI `50146993739`) added fail-closed `files.getInfo` + ancestor/target symlink checks (`R01`), fail-closed `assertExecutionOwnership` + synchronous registration + SSE cleanup (`R02`), scoped registry + idempotent abort (`R03`), and truthful `confirmed`/`unconfirmed`/`unknown` states (`R04`). Review 2 (`R05`–`R08` on `e696781e` / CI `50151237540`) added runtime `crypto.randomBytes` + `::add-mask::` CI/test credential hygiene & documented GitGuardian `43439385` placeholder false positive (`R05`), truthful `'terminated'`/`'unconfirmed'`/`'unknown'`/`'failed'`/`'already_completed'`/`'not_found'` cancellation + bounded unresolved tracking (`R06`), single per-command `coordinateTermination()` coordinator + hung `handle.wait()` interrupt (`R07`), and independent per-stream `MAX_OUTPUT_BYTES` UTF-8 safe bounded accumulators (`R08`). Review 3 targeted corrections (`R06.1` & `R08.1` on `df0405c` / CI `50277920537`) enforced strict `handle.kill()`/`commands.kill()` `=== true` confirmation vs `undefined`/`null`/malformed -> `'unknown'`, non-optimistic `CommandExitError`-only wait settlement reconciliation, and bounded `sandbox.kill()` cleanup verification (`R06.1`), plus shared env+explicit secret collection (`MIN=8..MAX=1024` streaming / `8192` contiguous), `1..L-1` split prefix detection across all 7 generic token families, overlap protection, continuation overflow absorption, surrogate-safe `32 KiB` push chunking, and fallback tail trimming (`R08.1`). Remaining limits: cross-RPC TOCTOU window in E2B, `runCode()` reporting `'unknown'`, `E2BWorkspaceProvider` initial POC (`P02+`), process-local `WorkspaceService` ownership until `P01-B-01`, and live E2B POC awaiting `E2B_API_KEY`. | **CRITICAL Security Blocker** | **`P01-A-02`** *(Third Review Targeted Corrections `R06.1` & `R08.1` Implemented Locally `2026-12-18` — Independent Re-Review & Hosted CI Pending; `SEC-02` `28/28` + `414` parameterized subcases PASS with mocked E2B / `USE_EXECUTION_TOOLS=false`)* | Live E2B POC (`E2B_API_KEY`), `P01-B-01` DB tables |
| **TD-09** | **Auth, Spoofable Headers, Open SSRF, OAuth State/PKCE & Cross-Tenant Keys/Crypto**: `AdminController`, `AuthController`, `ModelController`, `WorkspaceController`, `AgentSessionController`, `utils.ts`, `PlanExecutionService.ts`, `encryption.ts`, `schema.ts`. *(Note: spoofable `x-workspace-user-id`/`x-session-user-id` removed from `AgentSessionController` & `WorkspaceController` in `P01-A-02`; centralized JWT middleware, OAuth PKCE/origin, SSRF guard, and Advanced Agent Security prompt/egress hardening span `P01-A-03` / `P01-A-04` / `P06` / `P08`.)* | **CRITICAL Security Blocker** | **`P01-A-03` / `P01-A-04`** *(Open)* | `DATABASE_URL` (for RLS SQL verify) |
| **TD-10** | **Developer Notion Brain Active in Runtime**: `AgentFeatureFlags.USE_NOTION_BRAIN_LEARNING=true` + `NotionBrainDestination` in `ExecutionIntegrationService.ts:43`. | **HIGH Isolation Blocker** | **`P01-A-05`** *(Open)* | None |
| **TD-11** | **Config, Env, `public/` Artifact & Repo Provenance Gaps**: Unvalidated production startup secrets, mixed `dotenv/config` entries, missing `tests/m06-*` & `.git` (`.gitignore` narrowed + `d0a43874` remote baseline verified; `public/assets/aistudio/Paste_*` relocated to `docs/archive/aistudio/` in `P01-A-01`). | **Security / Provenance Blocker** | **`P01-A-06`** *(Open — `P01-A-01` public prompt cleanup done)* | None |
| **TD-12** | **Client XSS Vectors**: SVG `dangerouslySetInnerHTML` (`CodePreview.tsx:242`), Mermaid `innerHTML` without `strict` (`:138`), KaTeX `trust: true` (`:262`), `allow-same-origin allow-scripts` iframe (`:297`). | **CRITICAL Client Security Blocker** | **`P01-C-01`** *(coord. w/ `P01-A`)* | `dompurify` install upon P01 start |
| **TD-13** | **Process-Local Authoritative State & `PUT /user/state` Wipe**: `AgentSessionService`, `ConversationMessageService`, `ChangeSetService`, `WorkspaceService` (`workspaceOwners`/`executionOwners` in-memory metadata), `activeExecutions`, `UserController.ts:136`. Durable execution + side-effect reconciliation extends in `P04`. | **Reliability Blocker** | **`P01-B-01` / `P01-B-02` -> `P04`** | `P01-A-04`, `DATABASE_URL` |
| **TD-14** | **Client/Server Coupling, `props: any` & Fragmented State/Transport**: `useChatSessions.ts:13` server import, `DevEngine:1245` ~100-field `any` bag, raw `fetch()` bypasses, `console.*` monkey-patch, 300ms `PUT /user/state` storm, duplicate `@theme` blocks, duplicated provider/model config across components (`FINAL-10` `P01-C-02`/`03`). *(Note: `workspaceService.ts` SSE `EventSource` `?token=` removed in `P01-A-02`; full transport consolidation remains in `P01-C-02`.)* | **Architecture / Reliability Debt** | **`P01-C-02` / `P01-C-03`** | `P01-A-03`, `P01-B-01` |
| **TD-15** | **~3.3 MB Eager Initial Bundle & Unvirtualized AST Parsing**: Eager Sandpack/syntax-highlighter/`jszip`, `main.tsx` `Buffer` polyfill, unmemoized `ChatMessage`, synchronous highlighting, 0 client tests. | **Performance / Quality Debt** | **`P01-C-04` -> `P02-C` -> `P03-B`** | `P01-A-01`, `RES-01..03` POCs |
| **TD-16** | **Incomplete Model Adapters, Missing Unified Gateway/Error Contract & Mocked Tools**: `llmService.ts` lacks unified capability/budget/ZDR/Fast-Mode/error contract (`P02-A`/`C`) & non-Google adapters (`nvidia`/`ollama` contained fail-closed in `P01-A-01`); `PlanExecutionService` uses `generateContent` + mocked `compile_applet`/`lint_applet`/`search_web`; `MCPToolProvider` uses `MockMCPConnection`; lacks Dynamic Tool Intelligence (`P02-B`), CAG/KAG & Context Engineering (`P05`), and reusable provider contract/observability suites (`P02-D` / `P08`). | **Core Capability Debt** | **`P02-A`..`D` / `P05` / `P08`** | `P01` Completion Gate |
| **TD-17** | **Destructive Startup DB Migration**: `src/server/db/index.ts:55-59` auto-runs `runDatabaseMigrations(pool)` on boot; `run-sql-migration.ts:13-18` executes `ALTER TABLE knowledge_nodes DROP COLUMN IF EXISTS user_id CASCADE` & weakens RLS, bypassing migration/runtime privilege separation. | **CRITICAL Data/RLS Blocker** | **`P01-A-06` / `P01-A-04` / `P01-B-01`** | `DATABASE_URL` (verify) |
| **TD-18** | **Hardcoded Shared Guest Identity (`00000000-...`)**: `'00000000-0000-0000-0000-000000000000'` (`system_guest@devgenie.local`) + `users.limit(1)` fallback in `AgentSessionService.ts:1005-1051`, `ConversationMessageService.ts:298,388-475`, `run-sql-migration.ts:61-65`. | **CRITICAL Tenant Isolation Blocker** | **`P01-A-04`** | `P01-A-03` |
| **TD-19** | **Unverified Postgres TLS (`rejectUnauthorized: false`)**: Hardcoded insecure SSL across **8** `src/server/db/*.ts` files (`index.ts:44`, `run-sql-migration.ts:82`, `run-add-*-column.ts`, `run-upgrade-admin.ts`, `debug-proposals.ts`, `add-missing-columns.ts`). | **HIGH Transport Security Debt** | **`P01-A-06`** | `DATABASE_SSL_CA` / CA cert |
| **TD-20** | **Single-Watermark Streaming Replay Risk**: Replaying durable `agent_events` solely after `snapshotSeq` risks dropping concurrent durable tool/execution/activity/approval/artifact events (`seq <= textSnapshotSeq`). Requires dual `textSnapshotSeq` + `lastDurableSeq` cursors. | **Reliability / Data-Loss Risk** | **`P01-B-02` / `P02-C`** | `P01-B-01` |
| **TD-21** | **Regression Suite Weaknesses (`agentActivityPersistence.test.ts`)**: Test 3 checks property names only (not serialized `details`); Tests 7/11/15 pass/mask via in-memory `Map` & `globalConversationMessageService`; Test 9 checks `AgentSession.toString()` only; Test 18 relies on `setTimeout(200)` (`:523`); missing cross-user negative auth & SSE/Playwright coverage. | **Quality / Verification Debt** | **`P01-A-04` / `P01-B-01` / `P01-C` (`Sec 17`)** | `DATABASE_URL`, `P01` Approval |


---

## Post-P01-A-02 Production Regression Tracking (R09–R38, 2026-12-18)

- **Resolved Locally (Pending Independent Review & Hosted CI)**:
  - **Group A (`R09–R14`)**: Composite `(userId, provider, keyId)` model preference persistence with one-time safe `devengine_last_model` migration; strict provider/model filtering; neutral `unknown` pricing classification (`free < unknown < paid`); immutable `RequestExecutionSnapshot`; eliminated cross-provider fallback & `/` OpenRouter hijacking; forwarded `keyId` across chat and `AgentPanel`.
  - **Group B (`R15–R21`)**: Explicit credential lifecycle states; awaited `PUT /api/user/state` before `verifyKeyById`; duplicate-submit guards; `AbortController` + monotonic sequence + 1 bounded retry; `activeKeyId`-scoped warnings; scrubbed plaintext `devengine_api_keys` from `localStorage`.
  - **Group C (`R22–R33`, `R37`)**: Authoritative `useSandboxCapabilities` hook (`GET /api/workspace/capabilities`); gated sandbox/fs tools & prompt claims on `resolveSandboxConfig().enabled`; halted tool loops on non-retryable config/disabled errors; deduplicated toasts; removed hardcoded `Ubuntu 24.04` / `Bash 5.2` / `x86_64-linux-gnu` / `dev@sandbox` specs and fake client shell emulation (`whoami`/`uname`/`date`/`help`/`history`/`pwd`); disabled unavailable Workspace/Explorer/Editor/Run actions while preserving local previews.
  - **Group D (`R34`, `R35`, `R38`)**: Shared `errorSanitizer.ts` + server `publicError.ts` stripping stack traces, host paths, SQL dumps, and credentials while preserving `code` + opaque `correlationId`; added offline `verify-serverless-smoke.mjs` verifying `api/index.js` and E2B module loading (fixed to read nested `health.enabled` / `health.code`).
  - **Group E (`R36`)**: Passed `AbortSignal` & `keyId` into `fetch('/api/chat')`; exported `ChatAbortedError` preserving `partialText`; preserved partial text/thinking with `stopped: true` (`message-stopped-badge`) across submit, edit/retry, and `AgentPanel` without `prev.slice(0, -1)` wipe or noisy cancellation placeholders; flushed user/stopped/final turns immediately and added `pagehide`/`beforeunload` `keepalive: true` flush.
- **Reproduced & Resolved in Test Harness (`R44`, 2026-12-18)**:
  - **TD-SEC02-HEX-FLAKINESS**: Reproduced deterministically — `BoundedStreamAccumulator` intentionally holds back trailing `'d'` in `'hello end'` when `process.env.JWT_SECRET` or `ENCRYPTION_MASTER_KEY` starts with `'d'` to preserve 1-char split-boundary redaction (`12.11%` chance with 2 random hex secrets). Fixed by isolating/restoring all 12 `SERVER_SECRET_ENV_NAMES` inside `p01a02SandboxIsolation.test.ts` Category `L2 (R08.1)` and adding deterministic checks across all 16 hex prefixes (`0..f`), without weakening production redaction (`boundedOutput.ts` / `workspacePolicy.ts`) or filtering CI secrets.
- **Independent Review Corrections (`R39–R45`, 2026-12-18 — Implemented Locally, Review & Hosted CI Pending)**:
  - **`R39`**: Reconciled `package-lock.json` (`@playwright/test@1.66.1`, `playwright@1.66.1`, `playwright-core@1.66.1` only; zero unrelated upgrades).
  - **`R40`**: Replaced conditional Playwright checks with stateful mocked backend + controlled SSE behavioral suite A–G (separated from fixture hydration checks).
  - **`R41`**: Integrated locked Playwright Chromium + bounded timeouts + sanitized failure-only artifact uploads into `.github/workflows/ci.yml`.
  - **`R42`**: Enforced strict server-side fallback eligibility (`fallbackEligibility.ts`) across `ChatController.ts` and `AgentIntegrationService.ts` with `NO_ELIGIBLE_FALLBACK` (`503`).
  - **`R43`**: Implemented immutable `ChatGenerationCoordinator`, removed `setTimeout(..., 0)` persistence from React state updaters, enforced cross-session safety, monotonic unload revision guard, and non-truncating sessions-only keepalive payload.
  - **`R45`**: Expanded `.gitignore` for Playwright outputs/traces/auth state and removed `test-results/.last-run.json`.
- **Build Scanner Precision Improvement**:
  - Updated `scripts/verify-build-security.mjs` so `ENV_REF:*` markers match on identifier boundaries (`(?<![A-Za-z0-9_])...(?![A-Za-z0-9_])`), preventing the distinct API error code `'SANDBOX_PROVIDER_UNSUPPORTED'` from triggering a false positive against `ENV_REF:SANDBOX_PROVIDER` while still failing closed on actual env var references.
- **Targeted Corrections & Workflow Hardening (`R46–R48`, 2026-12-18 — Implemented Locally, Review & New Hosted CI Pending)**:
  - **`R46`**: Fixed disabled-model fallback bypass (`['OFF:gemini-3.8-flash']` becoming unrestricted) and `ChatController` empty-array collapse via explicit `KeyModelAuthorizationMode` (`'unrestricted' | 'allowlist' | 'unavailable'`), case-insensitive `OFF:`, deny-wins contradiction resolution, and fail-closed `REJECTED_AUTH_METADATA_UNAVAILABLE` across `fallbackEligibility.ts`, `ChatController.ts`, `AgentIntegrationService.ts`, and `modelSelectionPolicy.ts`.
  - **`R47`**: Fixed invalid pricing coerced to `'free'` (`request: 'invalid'` or `request: -1`) by extracting pure shared `src/shared/pricingPolicy.ts` used by both server and client, enforcing operation-scoped dimensions and strict non-negative finite validation.
  - **`R48`**: Added `AGENTS.md`, `.agents/skill-registry.json`, `.agents/skill-routing.md`, 9 reviewed MIT/Apache-2.0 vendored `SKILL.md` files (instruction-only, SHA-256 verified, zero unreviewed scripts), `docs/engineering/AI_STUDIO_WORKFLOW.md`, `scripts/verify-skill-registry.mjs` (`verify:skills`), and `dist/` exclusions for `.agents/`, `AGENTS.md`, and `docs/brain/` in `verify-build-security.mjs`.
  - **Open Owner Governance Decisions**: (1) ~~Root `.gitignore` currently ignores `.agents/`, `.gemini/`, and `AGENTS.md`~~ *(resolved in `R49`: selective allowlist tracks `AGENTS.md` and reviewed `.agents/` files while keeping `.gemini/` ignored)*; (2) coverage gaps remain documented for `P01-C` / `P03-A` (npm deps skill, TypeScript/React skills, Node/TS `@playwright/test` skill, web perf, WCAG AA accessibility, design tokens, visual regression, app security audit).
- **Independent Review Corrections (`R49–R52`, 2026-12-20 — Implemented Locally, Review & New Hosted CI Pending)**:
  - **`R49`**: Resolved hosted CI failure `50461842616` (`7d462d105a7530e3eb97aeb76e5e198a9dfbaef2`, job `155702986451`) by restoring all 9 pinned MIT/Apache-2.0 `SKILL.md` and `LICENSE*` files, narrowly allowlisting `AGENTS.md` and reviewed `.agents/` assets in `.gitignore` (keeping `.gemini/`, `/.claude/`, `.env*`, caches, and unreviewed files ignored), and making `npm run verify:skills` unconditional in `.github/workflows/ci.yml`.
  - **`R50`**: Added `scripts/verify-portability.mjs` (`npm run verify:portability`) supporting Git-authoritative and snapshot `.gitignore` evaluation modes, validating mandatory CI inputs, skill assets, private exclusions, and unconditional CI steps; wired into `run-ci-verification.mjs` and `.github/workflows/ci.yml`.
  - **`R51`**: Fixed numeric underflow coercion in `src/shared/pricingPolicy.ts` (`"1e-400"`, `"1e-9999"`, 401-digit nonzero decimals -> `'unknown'`, never `'free'`; genuine zero mantissas `"0"`, `"0e-400"`, `"0.000e+10"` preserved as `'free'`; `"5e-324"` -> `'paid'`). Removed unverified `(request as any).allowedKeyModels` trust path in `AgentIntegrationService.ts` (`AgentAdapter` already omits `reqBody.allowedKeyModels`).
  - **`R52`**: Corrected the prior mistyped `5dc9d15f…e2d8` SHA to verified `5dc9d15f74542ff0b8e456e5b75c9405526e36d0` and recorded full CI lineage (`50457053497`, `50460252496`, `50461842616`). Added `src/server/tests/p01ReviewR49R52.test.ts` (`npm run test:review-r49-r52`).
- **Deterministic Engineering Skill Bootstrap (`R53`, 2026-12-20 — Implemented Locally, Review & New Hosted CI Pending)**:
  - Resolved hosted CI run `50620144525` (`f4e76c79a32565451096a65d788d79a6bdc42a2e`, job `156195711094`): AI Studio snapshot exports dropped the 9 upstream `SKILL.md` and 9 upstream `LICENSE*` files created via shell commands while retaining `AGENTS.md`, `.agents/skill-registry.json`, `.agents/skill-routing.md`, and the 4 `PROJECT_NOTES.md` files.
  - Added `scripts/bootstrap-skills.mjs` (`npm run bootstrap:skills`), explicit `approvedSourceRepositories` + `licenseSourcePath` + `licenseSha256` checksums in `.agents/skill-registry.json`, license hash verification in `scripts/verify-skill-registry.mjs`, `required-tracked-source` vs `reproducible-reviewed-asset` classification (`--pre-bootstrap`) in `scripts/verify-portability.mjs`, unconditional `npm ci` → `bootstrap:skills` → `verify:skills` → `verify:portability` CI ordering with bounded timeouts, and `src/server/tests/p01ReviewR53.test.ts` (`npm run test:review-r53`).
- **Post-P01-A-02 Batch A Streaming & Conversation Reliability (`R54`, `R55`, `R56`, `R58`, 2026-12-20 — Implemented Locally, Independent Review, Hosted CI & Production Streaming Verification Pending)**:
  - **Mitigated Locally**:
    - **`R54`**: Streaming UTF-8/CRLF/heartbeat/`[DONE]` SSE parser (`src/shared/streamingProtocol.ts`), EOF decoder flush (`genAiStreamPatch.ts`), SSE headers + immediate handshake + 15s keepalive + `AbortController` disconnect propagation (`ChatController.ts`, `AgentAdapter.ts`, `AgentIntegrationService.ts`).
    - **`R55`**: Single-rAF grapheme-safe adaptive reveal (`src/shared/adaptiveReveal.ts`), progressive memoized Markdown (`src/shared/progressiveMarkdown.ts`, `ChatMessage.tsx`), reduced-motion & hidden-tab reconcile, smart scroll pause + `Jump to latest` (`ChatWindow.tsx`).
    - **`R56`**: Concurrent per-session `ChatGenerationCoordinator`, exact-visible-text `stop()`, honest `STOPPED_BEFORE_TEXT_MESSAGE` persistence (`useChatSessions.ts`, `AgentPanel.tsx`), session-switch live state continuity without global lock.
    - **`R58`**: Backward-compatible `__dgMeta: 1` envelope in `messages.attachments` JSONB (`editHistory`, `activeVersionIndex`, `stopped`, `stoppedReason`, `error`, `errorStatus`, `thinkingContent`, `thoughtDurationSeconds`, `isFallback`, `generationId`, `generationPhase`), monotonic `clientRevision` + revision-safe diff/upsert (`UserController.ts`), immediate edit/revert persistence, manual-only `Retry` & `Regenerate` (zero paid auto-retry on HTTP `503`).
  - **Remaining Caveats / Open Follow-Ups**:
    - **Multi-Instance Serverless Revision Map (`UserController.ts`)**: `userStateRevisions` is an in-memory per-process `Map`, backed by transactional `SELECT ... FOR UPDATE` row locking and monotonic per-session DB `updatedAt` comparisons. Durable `users.state_revision` and additive `messages.metadata jsonb` columns remain proposed (NOT executed) for **`P01-B-01`** (`TD-13`).
    - **Deferred Batch B**: `R57`, `R59`, and `R60` remain explicitly deferred and unstarted.
- **Post-P01-A-02 Batch A Independent Review Corrections — Round 1 (`R54.1–R54.4`, `R55.1`, `R56.1–R56.3`, `R58.1–R58.2`, 2026-12-20 — Implemented Locally, Re-Review, Hosted CI & Production Retest Pending)**:
  - Fixed real production bug uncovered by `SSE-05`: `AgentIntegrationService.ts:1095` silently swallowed mid-stream upstream errors after partial output; now propagates errors honestly instead of emitting false `event: end`.
  - Fixed EOF false-success (`consumeChatSseStream` -> `ChatStreamInterruptedError`), transport-complete `flushAll()` snap (`draining` phase + bounded incremental fade), unserialized `PUT /api/user/state` races (`createSerializedStateSyncQueue` + `staleIgnored` handling + `FOR UPDATE` lock + `partial: true, keepalive: true` + `409 MESSAGE_ID_CONFLICT`), and raw `thinkingContent` persistence leak (stripped on encode/decode/DB/API while preserving numeric `thoughtDurationSeconds`).
  - Added real `ChatController` SSE integration suite (`batchAStreamingIntegration.test.ts`, `7/7`), real PostgreSQL persistence suite (`batchAPersistenceIntegration.test.ts`, `DB01–DB20`, `BLOCKED` locally / wired in CI `postgres:16-alpine`), and Playwright `PW01–PW14` (`batchACorrectionsR1.spec.ts`).
  - Remaining gaps: non-superuser PostgreSQL RLS verification separate from `DB01–DB20`, durable `users.state_revision`/`messages.metadata` migration (proposal only), and `find-skills` coverage gaps documented in `docs/engineering/BATCH_A_CORRECTIONS_R1.md`.





