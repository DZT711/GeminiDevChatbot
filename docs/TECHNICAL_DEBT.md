# Technical Debt Registry (Reconciled with Canonical P00–P12 Roadmap)

**Canonical Authority**: [`/IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md)  
**Last Reconciled**: `2026-12-25` (`LFR-R1` / `LFR-R1.2` `ACCEPTED / CLOSED` @ `a71dfab2`; `PROD-01`–`PROD-04` recorded)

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
- **Post-P01-A-02 Batch A Independent Review Corrections — Round 2 (`R2-01`–`R2-12`, 2026-12-21 — Implemented Locally, Review, Hosted CI, PostgreSQL & Production Retest Pending)**:
  - Fixed hosted CI `50776179583` `DB01` `404` router mount defect (`mountUserController(app)`), test-only migration race (`DEVGENIE_SKIP_AUTO_MIGRATIONS=true`), hardcoded `/18 suites` reporting, unacknowledged edit submissions (`messagesRef` + strict ack check + superseded-run guard), optimistic pre-commit `userStateRevisions.set()`, partial metadata wipes (`mergePersistedMessageMeta`), nondeterministic equal-timestamp ordering, and stuck `"SAVING GOOGLE CREDENTIAL..."` (`createCredentialRegistrationController` + dedicated idempotent `/api/user/keys` + masked-only credential hydration + fail-closed `503 ENCRYPTION_UNAVAILABLE`).
  - Added `batchAR2.test.ts` (`17/17`), `credentialRegistrationR2.test.ts` (`20/20`), `e2e/credentialRegistration.spec.ts` (`KEY-PW01–08`, `8/8`), `playwright.db.config.ts` + `e2e/liveDbPersistence.spec.ts` (`LIVE-DB-PW01–10`), and expanded `batchAPersistenceIntegration.test.ts` (`DB01–DB20`, `EDIT01–03`, `KEY-DB01–10`, `DB-FRESH-PROC`).
  - Open items remaining: live hosted CI execution of `persistence-integration` (including `LIVE-DB-PW01–10`), non-superuser PostgreSQL RLS verification, durable `users.state_revision`/`messages.metadata` migration (proposal only for `P01-B-01`), `TD-07` lockfile advisories (`32` unchanged), and live production `R1-F`/`DGA56` retest.
- **Post-P01-A-02 Batch A Corrections R3 (`R3-01`–`R3-07`, 2026-12-21 — Implemented Locally, Review, Hosted PostgreSQL CI & Production Credential Retest Pending)**:
  - Fixed `PUT /api/user/state` `users` lock contention (`FOR UPDATE` → `FOR NO KEY UPDATE`), decoupled `POST /api/user/keys` `user_preferences` activation into a short separate post-commit transaction (`activationSucceeded`/`activationWarning`), replaced legacy `apiKeys` delete+reinsert with targeted upsert-only, moved `encryptKey` pre-transaction and added preference/skill/session/message diffs + batched ownership check, separated `DB_LOCK_TIMEOUT`/`DB_CONNECTION_TIMEOUT`/`DB_TIMEOUT` + privacy-safe `timingsMs`, added `authoritativeDelete` + `DELETE /api/user/sessions/:id` (`DB13`), forwarded `authoritativeMessages: true` (`EDIT01`/`EDIT02`), removed `JWT_SECRET` fallback for new `encryptKey()` writes (`KEY-DB10`, read-only legacy decryption preserved), and removed unreferenced `public/assets/aistudio/*` files.
  - Added `postgresLockContention.test.ts` (`LOCK01–LOCK08`, `BLOCKED` locally / wired in CI) and `batchAR3.test.ts` (`test:batch-a-r3`).
- **Post-P01-A-02 Emergency Corrections R5 (`R5-01`–`R5-06`, 2026-12-22 — Implemented Locally, Review, Hosted CI & Production Latency Retest Pending)**:
  - Fixed Playwright CI provisioning timeout (`51079976072` / job `157722246084`) via `/scripts/install-playwright-ci.mjs` (`ubuntu-24.04`, separated OS deps vs browser install, bounded retries/timeouts, sanitized `$GITHUB_STEP_SUMMARY`).
  - Eliminated silent SDK retry multiplication (`openai`: `maxRetries: 0`, `GoogleGenAI`: `attempts: 1`) and unified transient + thought-signature retries under `RetryBudgetGovernor` (max `1` automatic retry per request).
  - Hardened URL/header/nested-cause/`AggregateError`/circular error sanitization across `AgentIntegrationService.ts` and `ChatController.ts`.
  - Replaced ad-hoc dirty checks with `IncrementalSessionSyncTracker` (`WeakMap` digest caching, full content/attachment/metadata hashing, account-epoch & in-flight ack safety, pre-hydration mutation preservation).
  - Added monotonic privacy-safe end-to-end latency observability (`X-DevGenie-Request-Id`, `ClientLatencyTracker`, `AdminDebugView.tsx` card) and concurrent pre-generation persistence awaited before `res.end()`.
  - Fixed real `handleStop` `MouseEvent` abort bug caught by `PW-R5-05` (`ChatWindow.tsx:621` & `useChatSessions.ts:630`).
  - Remaining open: hosted CI execution (incl. `persistence-integration` & `LIVE-DB-PW01–10`), non-superuser PostgreSQL RLS verification, `TD-07` lockfile advisories (`32` unchanged), and live production latency verification.
- **Post-P01-A-02 Emergency Corrections R6 (`R6-01`–`R6-05`, 2026-12-23 — Implemented Locally, Review, Hosted CI, Real PostgreSQL Browser Verification & Production Retest Pending)**:
  - Isolated `LIVE-DB-PW01–10` in `e2e/liveDbPersistence.spec.ts` with per-test fixtures (`R6-01`), wired `markLocalMutation` / `removeSession` and pre-hydration mutation survival in `useChatSessions.ts` (`R6-02`, `test:r6-hydration` `8/8`), added monotonic per-resource tokens, delete tombstones, and exact empty `appliedSessionIds: []` handling (`R6-03`, `test:r6-sync` `12/12`), fixed the ~5s `"Initializing neural generation process for model"` label + separated browser/server latency diagnostics (`R6-04`, `test:r6-performance` `10/10`), and removed fabricated `"Internal Monologue"` / inflated `Tools (N)` counts (`R6-05`, `test:r6-activity` `12/12`).
  - Verified `npm run verify:ci` **PASS (exit 0)** and mocked Playwright **`63/63` PASS**.
  - Remaining open: hosted CI execution (incl. `LIVE-DB-PW01–10`), non-superuser PostgreSQL RLS verification, `TD-07` lockfile advisories (`32` unchanged), and live production retest.
- **Post-P01-A-02 Emergency Corrections R7 (`R7-01`–`R7-09`, 2026-12-23 — Implemented Locally, Review, Hosted CI, Real PostgreSQL Concurrency Verification & Production Retest Pending)**:
  - **Mitigated Locally**:
    - Narrowed `PUT /api/user/state` lock scope (`'none'` for preference-only partial writes, `'session_rows'` with sorted row locking for session-only partial writes, `'user_row'` retained only for full/delete/credential/mixed writes) and batched session/message lookups (`Incident A`).
    - Hardened `ConversationMessageService.saveMessage()` and `AgentIntegrationService.ts` against late-write overwrites of durable `stopped` turns and empty-`attachments` metadata wipes (`Incident D`).
    - Guarded Edit/Revert/Regenerate with per-session in-flight locks, recoverable edit drafts (`devgenie_edit_draft_v1`), server-ack-before-commit UI preservation, and single deduplicated `operationId` errors (`Incidents B & C`).
    - Narrowed `persistSessionSnapshot`, `handleSubmit`, `flushUserState`, `session_delete`, and `buildKeepaliveSessionsPayload` to minimal incremental payloads (`Incident E`).
    - Added privacy-safe `persistenceDiagnostics` shared module, `GET /api/user/state/diagnostics`, and `AdminDebugView.tsx` read-only card.
  - **Remaining Open Gates**: Independent source review, hosted CI (`verify` + `persistence-integration` incl. `test:r7-pg` & `LIVE-R7-PW01–10`), real PostgreSQL concurrency/lock verification (`LOCK01–08`, `DBR7-01–10`), non-superuser RLS verification, production incident A–E retest (with live `pg_stat_activity` evidence for Incident A if timeouts recur), `TD-07` lockfile advisories (`32` unchanged), and durable `P01-B-01` architecture migration (docs only in `IMPLEMENTATION_PLAN.md` Section 38).
- **Post-P01-A-02 Targeted Corrections `R7.1` (`R7.1-01`–`R7.1-06`, 2026-12-23 — Implemented Locally, Independent Review, Hosted CI, PostgreSQL Verification & Production Stop Retest Pending)**:
  - **Root Causes & Mitigations**:
    - Atomic `sessions` `setWhere` (`user_id` + `updated_at IS NULL OR excluded.updated_at >= sessions.updated_at`) + `.returning({ id })` eliminating `DBR7-03` stale overwrite race from CI `51316891054` job `158529932216` (`R7.1-01`).
    - Distinct `'user_after_provider_complete'` stopped reason, `mergePreservingModelAlias()` + SQL `modelUsedUpdateSql`, `COALESCE(..., false)`-guarded SQL `messageFinalityGuardSql`, versioned recovery clearing strictly after `markSessionSynced(...)`, and `stop-save` banner clearing on ack (`R7.1-02`).
    - Process-local HMAC-scoped per-account diagnostics (`account_instance_local`, bounded LRU/FIFO buckets, JWT-only reads) cleared on account switch/auth failure/logout (`R7.1-03`).
    - 10 independent `LIVE-R7-PW01`–`PW10` tests in `e2e/liveDbRecoveryR7.spec.ts` with fail-closed `requireDisposableDbUrl()` inside `test.beforeAll` (`R7.1-04`).
    - Single-source `deriveActiveModelDisplayState()` across `ModelSelector`, `ChatWindow`, and `DevEngine`, unrestricted-key fix in `pickBestModelForContext()`, and `currentModelRef` guard in `useModelSettings.ts` (`R7.1-05`).
    - Feature-Impact Review Rule in `AGENTS.md` + approved `LFR-01`–`LFR-10` planning checkpoint (docs/inventory only; zero legacy recovery code or populated `docs/LEGACY_FEATURE_AUDIT.md`) (`R7.1-06`).
  - **Remaining Open Gates**: Independent source review, hosted CI (`verify` + `persistence-integration` incl. `test:r7-1-pg` 25x `DBR7-03` barrier race & `LIVE-R7-PW01–10`), non-superuser PostgreSQL RLS verification, production Stop consistency retest, `TD-07` lockfile advisories (`32` unchanged), and owner-gated `P01-B-01` / `LFR-01`–`LFR-10` execution.
- **Post-P01-A-02 Final CI & Real E2E Corrections `R7.2` (`R7.2-01`–`R7.2-04`, 2026-12-24 — Implemented Locally, Independent Review & Hosted PostgreSQL Browser Verification Pending)**:
  - **Root Causes & Mitigations**:
    - Fixed incompatible `'token'` SSE fixture events in `e2e/liveDbRecoveryR7.spec.ts` (`LIVE-R7-PW01`, `PW02`, `PW08` failures in CI `51324560575` job `158556017311`) via reusable test-only typed helper `e2e/helpers/controlledChatStream.ts` emitting `'text'` (no `'token'` alias in production parser) (`R7.2-01`, `R7.2-03`).
    - Added 8 independent real-DB browser scenarios (`LIVE-R72-PW01`–`PW08`) in `e2e/liveDbRecoveryR72.spec.ts` wired into `playwright.db.config.ts` (`28` total real-DB browser tests) and updated `.github/workflows/ci.yml` timeouts (`22`→`25`, `test_pw_db` `5`→`8`) (`R7.2-02`).
    - Fixed `<ol>` dropping `start` attribute in `src/client/components/ChatMessage.tsx` without modifying raw stored text; added `r72ProtocolContract.test.ts` (`PROTO01–10`) and `r72MarkdownLists.test.ts` (`MD-R72-01–08`) (`R7.2-04`).
  - **Remaining Open Gates**: Independent source review, hosted CI (`verify` + `persistence-integration` incl. `LIVE-DB-PW01–10`, `LIVE-R7-PW01–10`, `LIVE-R72-PW01–08`), minor unconfirmed production Stop ~69 vs 68 observation, non-superuser PostgreSQL RLS verification, `TD-07` lockfile advisories (`32` unchanged), and owner-gated `P01-B-01` / `LFR-01`–`LFR-10` execution.
- **Post-P01-A-02 Targeted Persistence & Test Contract Fix `R7.3` (`R7.3-01`–`R7.3-04`, 2026-12-24 — Implemented Locally, Independent Review & Hosted PostgreSQL Verification Pending)**:
  - **Root Causes & Mitigations**:
    - Fixed confirmed P0 `stoppedReason: 'user_after_provider_complete'` drop in `mergePersistedMessageMeta()` (`src/shared/streamingProtocol.ts`) via shared `VALID_STOPPED_REASONS` + `isStoppedReason()` reused across decode, encode, and merge; added table-driven checks `FINAL17`–`FINAL21` in `src/server/tests/r71StopFinality.test.ts` (`R7.3-01`).
    - Fixed confirmed P1 `LIVE-R7-PW02` Context B test contract mismatch (`getByText('1. ...')` vs `<ol><li>` CSS `::marker`) with scoped semantic `<ol><li>` + `STOPPED` badge + exact SQL assertions (`R7.3-03`); production Markdown rendering left untouched.
    - Added deterministic `gotoHydratedApp` (`GET /api/auth/me` + `GET /api/user/state` `200`) and sanitized test-only failure diagnostics `e2e/helpers/liveDbDiagnostics.ts` + read-only `__prefixStats()` (`[LIVE-DB-R73-DIAG]` stdout JSON, zero secret/content leaks) for `LIVE-R7-PW01`, `LIVE-R7-PW02`, `LIVE-R72-PW01`, and `LIVE-R72-PW08` (`R7.3-02`, `R7.3-04`).
  - **Remaining Open Gates**: Independent source review, hosted CI (`verify` `67/67` + `persistence-integration` `28/28` real PG Playwright), unresolved `LIVE-R7-PW01`/`LIVE-R72-PW01` root cause confirmation if still failing in hosted CI, non-superuser PostgreSQL RLS verification, `TD-07` lockfile advisories (`32` unchanged), and owner-gated `P01-B-01` / `LFR-01`–`LFR-10` execution.
- **Post-P01-A-02 Emergency Corrections `R7.4` (`R7.4-01`–`R7.4-04`, 2026-12-24 — Implemented Locally, Independent Review & Hosted PostgreSQL Verification Pending)**:
  - **Root Causes & Mitigations**:
    - Fixed confirmed P0 worker-shared singleton pool premature teardown (`LIVE-R7-PW01`, `LIVE-R72-PW01` in CI `51561184816` job `159356539293`) via worker-scoped `e2e/fixtures/liveDbWorkerFixture.ts` and removed spec-level `appPool.end()` across all 3 real-DB specs (`R7.4-01`).
    - Fixed confirmed P0 `A -> B (in-flight) -> A` preference sync drop & unrelated revision debounce bailout (`postA02Regressions.spec.ts` Scenario A in CI `51561184816` job `159356539788`) via desired-hash / monotonic version / in-flight conflict tracking in `incrementalSyncTracker.ts` and live-diff + bounded post-ACK reconcile in `useChatSessions.ts` (`R7.4-02`).
    - Hardened concurrent conversation Stop abort scoping, same-ms session ID collision guard, `LIVE-R72-PW05` hydration/cleanup (`__prefixCleanupAll()`, `runSafeCleanup()`), and `[LIVE-DB-R74-DIAG]` sanitized failure diagnostics (`R7.4-03`, `R7.4-04`).
    - Added `src/server/tests/r74Corrections.test.ts` (`POOL01–06`, `PREF01–10`, `CONC01–04`) wired into `package.json` and `scripts/run-ci-verification.mjs`.
  - **Remaining Open Gates**: Independent source review, hosted CI (`verify` `67/67` + `persistence-integration` `28/28` real PG Playwright incl. `LIVE-R72-PW05`), non-superuser PostgreSQL RLS verification, `TD-07` lockfile advisories (`32` unchanged), and owner-gated `P01-B-01` / `LFR-01`–`LFR-10` execution.




---

## R7.5 Technical Debt & Verification Notes (2026-12-24)

- **Resolved Locally (`R7.5-01`)**: Cross-session cancellation via global `abortControllerRef.current` / `activeStreamRunIdRef.current` fallback in `handleStop` and unkeyed `abortControllersBySessionRef.delete()` in `finalizeGenerationRun` replaced with identity-checked `GenerationCancellationRegistry` (`{ sessionId, runId, controller }`).
- **Resolved Locally (`R7.5-02`)**: Hosted CI coverage discrepancy where `ci.yml` summary echoed `test:r7-4` without executing it. Fixed with unconditional `test:batch-a-r7-4` and `test:batch-a-r7-5` steps and enforced via dependency-free `scripts/verify-ci-coverage.mjs` (`CI-DRIFT01`–`CI-DRIFT06`).
- **Resolved Locally (`R7.5-03`)**: Behavioral preference race verification gap strengthened with deferred-promise races (`RACE01`–`RACE08`) and controlled-barrier browser E2E (`R75-PW01`–`R75-PW04`).
- **Unchanged Debt**: Historical dependency audit baseline (`Critical: 4 | High: 11 | Moderate: 12 | Low: 5 | Total: 32`) remains tracked under `TD-07`; `npm audit fix --force` is never run automatically.
- **Pending Hosted Verification**: Local snapshot lacks `.git/` and PostgreSQL (`HAS_DOT_GIT=false`, `DATABASE_URL` unset); hosted CI must re-run after Git sync.

---

## `LFR-01`–`LFR-10` Source Audit Confirmations & `5366320` Baseline (2026-12-24)

- **Verified Hosted Baseline**: Commit `5366320fee0b88c815f66166d6fcd07a0171c8b7` / GitHub Actions run [`51577176699`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51577176699) (`SUCCESS`: job `159409967541` `71/71` mocked PW; job `159409967995` `28/28` real PG PW + `DBR7-03` `25/25`).
- **Local Delta Disclosed**: `src/client/components/ChatWindow.tsx:1277-1416` composer label rename (`DEEP`→`MAX` / `Deep`→`Think`, internal IDs unchanged) is unpushed vs `5366320`.
- **Newly Confirmed Source Defects / Disconnects (`DOCS ONLY — NO CODE FIXES APPLIED`)**:
  - **`DevEngine.tsx` Prop-Bag Disconnects (origin `7b580688`)**: Skills Lab `handleUploadSkillFile` / `handleCreateCustomSkillManual` / `handleGithubImport` / `removeCustomSkill` (`:1341,1345`), Skill Edit (`:1267-1269`), **Knowledge Node Edit/Delete** (`:1261-1266,1273`), Attach Files `onDrop: () => {}` (`:1287`), and `handleKeyDown: () => {}` (`:1288`).
  - **Ignored Server Flags**: `activeSkillIds` (`AgentAdapter.ts:45`) and `useSearch` (`:46`) have **zero reads** in `AgentIntegrationService.ts`.
  - **Deceptive Error / Persistence Paths**: `DurableExperienceStore.ts:31-39` returns synthetic `{ id, timestamp, ...event }` on PG insert errors; `AgentIntegrationService.ts:1331-1350` unconditionally logs `AGENT_TOOL_SUCCESS` / `workspace_file_changed` / `success: true` when tools return error objects without throwing.
  - **Placeholder Tools (`TD-16`)**: `PlanExecutionService.ts:682-703` stubs `compile_applet`, `lint_applet`, `search_web` returning `{ status: 'success' }`.
  - **Auth / Settings / Navigation / Input Gaps**: `ProtectedRoute.tsx:21-28` fails open (`setStatus('ok')`) on non-`ApiError`; `SettingsModal.tsx:410-428` has no `else` branch for `!res.ok` on `PUT /api/auth/me`; `Sidebar.tsx` has zero session search input; `useChatSessions.ts:1659` blocks attachment-only submissions.
  - **Memory / Context / Aux Calls (`TD-04`)**: `manageSessionMemory()` (`memoryManager.ts:12-40`) has zero callers and splices messages before unawaited `setTimeout` summarize call; `ContextBuilderAdapter.ts:25-28` hardcodes `1048576`/`8192`; `request.history` bypasses budget truncation; `800ms` autocomplete hardcodes `gemini-3.8-flash` and `AUTO` classifier/auto-RAG force Google key lookup.
  - **Provider Adapter Gap**: `16` UI configs (`providerConfigs.ts:10-25`) vs `3` server allowlisted adapters (`llmService.ts:11`); OpenAI/OpenRouter strip non-text parts and drop tools/reasoning/`usageMetadata`.
  - **Owner Decision (`2026-12-24`)**: Generic Ollama belongs strictly under `P02-A`; Ollama-Ngrok coupling/9Router/ngrok hardcoding rejected.
  - **Open Baselines Unchanged**: `TD-07` (`32` advisories: `4C / 11H / 12M / 5L`), `TD-12` (`CodePreview.tsx:262,275-282,317`, `mathUtils.ts:10`), `TD-15` (`3399.12 KB` raw / `1035.67 KB` gz), `TD-17` / `TD-18` / `TD-19`. Full plan: [`docs/FEATURE_RECOVERY_PLAN.md`](./FEATURE_RECOVERY_PLAN.md).

---

## `LFR-R1` — CI Export Hygiene & Feature Traceability (`ACCEPTED / CLOSED`) — 2026-12-25

- **Closure Evidence *(owner-supplied independent verification; `HAS_DOT_GIT=false` locally)***: Accepted commit **`a71dfab20efd2dc7e24a7debc6e392f411bfc026`** — Hosted CI **`51833560829` (`SUCCESS`)** (`160247710096` `SUCCESS`, `160247710463` `SUCCESS`); independent scanner matrix **`16/16 PASS`** and extended matrix **`20/20 PASS`**.
- **Historical Failure Preserved**: Run `51770274248` (`b213c51d4e57bfa8ab777eb1850ce683a8124d8c`) remains historical evidence only (`160045718433` **`FAILURE`** on `public/assets/aistudio/image_9c563855.png`; `160045718807` **`SUCCESS`**, `28/28` real-PG Playwright).
- **Resolved Findings**:
  - **`LFR-R1-F01` — `RESOLVED`**: Missed `public/storageState.json`, `dist/playwright-state.json`, `src/trace.zip`, and nested report/auth dirs. Fixed in `LFR-R1.1` (`9168505cdf36185edd03f0fcbc77b01ec06c2dda`, accepted as superseded corrective iteration) via unified symlink-safe deduplicated `scanExportHygiene()` + shared `isTransientReportDir()` / `isTransientArtifactFile()` + `/(?:^|\.)trace\.zip$/i` (`R53.8`–`R53.10`).
  - **`LFR-R1.1-F01` — `RESOLVED`**: Overly broad `node_modules`/`.git` directory exclusions inside `public/` and `dist/` export boundaries. Fixed in `LFR-R1.2` (`a71dfab20efd2dc7e24a7debc6e392f411bfc026`) by renaming to `WORKSPACE_SKIP_DIR_NAMES` scoped strictly to `scanZone === 'workspace'` (`R53.11` Matrices A–G: `37` rejections, `22` allowed paths).
- **Parent Item `TD-11` Status**: **`OPEN / PARTIALLY MITIGATED`** — `LFR-R1` export hygiene gaps are closed, while remaining `TD-11` scope (unvalidated production startup secrets, mixed `dotenv/config` entries, missing `tests/m06-*` & `.git` provenance) remains scheduled under **`P01-A-06`**.
- **Continuing Operational Requirement**: Re-run **`npm run verify:portability`** after edits, builds, and test cleanup to prevent recurrence of forbidden `public/`/`dist/` or transient artifacts.

---

## Production Smoke Test Findings (`a71dfab2` — Non-Blocking, Unattributed to `LFR-R1`) — 2026-12-25

Recorded from owner-supplied production smoke test on deployed SHA `a71dfab20efd2dc7e24a7debc6e392f411bfc026` (`READY`, `https://gemini-dev-chatbot.vercel.app`): **`12/13 PASS — PASS WITH MINOR FINDINGS`**, zero application console errors. **None are blocking `LFR-R1` regressions, none are attributed to `LFR-R1` without evidence, and none were modified during this closure task.**

| Finding ID | Severity | Area / Source Reference | Observation | Status | Proposed Follow-Up |
|---|---|---|---|---|---|
| **`PROD-01`** | **LOW** | Landing page image integrity (`src/client/pages/Landing.tsx:86,242`) | Broken **Gemini API** logo (`naturalWidth = 0`, `complete = true`; external Wikimedia URL `upload.wikimedia.org/.../Google_Gemini_Logo.svg/200px-Google_Gemini_Logo.svg.png` failed in production browser check; `PS13` `FAIL`). | Open (`[UNRESOLVED]`) | Replace with reliable local/bundled asset during approved polish or `P03-A`. |
| **`PROD-02`** | **LOW** | Public product branding (`src/client/pages/Landing.tsx:59,100,164,285,286,299,317`) | Inconsistent product names across landing page, title, and app (`DevEngine`, `GeminiDevChatbot`, `DevGenie AI`). | Open (`[UNRESOLVED]`) | Standardize after owner confirms canonical public brand (`DEC-PROP-04` in [`PRODUCT_ROADMAP.md`](./PRODUCT_ROADMAP.md)). |
| **`PROD-03`** | **LOW** | Footer social links (`src/client/pages/Landing.tsx:303-304`) | Placeholder `Twitter` and `LinkedIn` links point to `"#"`. | Open (`[UNRESOLVED]`) | Supply real URLs or remove placeholders during approved landing polish. |
| **`PROD-04`** | **LOW / PRODUCT ALIGNMENT** | Landing page code snippet (`src/client/pages/Landing.tsx:92-93`) | Existing Python library usage examples (`pip install geminidevchatbot`, `import GeminiDevChatbot`) should be reviewed against the Multi-Provider Cloud Agent direction. | Open (`[UNRESOLVED]`) | Align snippet with actual web/API/agent product surface during approved landing polish. |

*(Unverified production scenarios preserved in [`brain/pages/Project State.md`](./brain/pages/Project%20State.md): real GitHub/Google OAuth, live model inference, real agent execution, cross-session authenticated conversation persistence, personal API credential handling, and external service operations.)*

---

## Provider Recovery Production Evidence & `PRC-01` Debt Reconciliation — 2026-12-26

> **Evidence Classification**: **`OWNER_SUPPLIED_INDEPENDENT_PRODUCTION_EVIDENCE`** — supplied by the project owner via an external independent reviewer against production **`https://gemini-dev-chatbot.vercel.app`** (`READY`, exact deployment SHA **`ee6ac9a65547ecbb2b051bfed2f681c351584902`**, Vercel SHA association confirmed independently). The local AI Studio snapshot (`HAS_DOT_GIT=false`) did **not** personally execute these production calls.  
> **Prior Accepted Baseline Preserved**: `LFR-R1` / `LFR-R1.2` (`a71dfab20efd2dc7e24a7debc6e392f411bfc026`, CI [`51833560829`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51833560829) `SUCCESS`; closure docs commit `c4ed090ffea673bc3fd103392af5e6da1d233f11`). `PROD-01`–`PROD-04` above remain preserved unchanged.

### 1. Independent Production Test Outcomes (`PR-01`–`PR-07`)

| Test ID | Scenario | Provider / Model (Mode) | Outcome | Key Observations & Boundaries |
|---|---|---|---|---|
| **`PR-01`** | NVIDIA NIM inference | `nvidia` / `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` (`FAST`) | **`PASS`** | Real model response via server adapter; prior `UNSUPPORTED_PROVIDER` not reproduced for tested model only. |
| **`PR-02`** | Stop before first response (`N73`) | `nvidia` (32-line synthetic prompt) | **`PASS`** | Entered waiting state; single `"Stopped before a response was generated."` notice; exactly 1 Retry button; duplicate stopped UI not reproduced; Admin Console recorded stopped outcome. |
| **`PR-03`** | Retry after stop (`N73 Retry`) | `nvidia` | **`PASS`** | Manual Retry produced complete response (`N73-BEGIN` & `N73-END`); Admin Console recorded completed retry. *(Note: diagnostics `Retries: 0` counts automatic provider retries, not manual user-triggered Retry.)* |
| **`PR-04`** | OpenRouter inference (`O84`) | `openrouter` / `~recursive/flint-latest:free` | **`PASS`** | Complete output (`O84-BEGIN` & `O84-END`), Admin Console `Outcome: completed`; prior `API KEY INVALID` not reproduced for tested credential. Does **not** prove all saved OpenRouter keys/models are valid. **OpenRouter mid-generation cancellation remains `NOT_VERIFIED`** (response finished before Stop took effect). |
| **`PR-05`** | NVIDIA partial stream cancel (`N74`) | `nvidia` / `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` (75-line prompt) | **`PASS`** *(client-side)* | Multiple incremental updates observed; Stop preserved partial content without `DONE74`; 1 Retry button; Admin Console `Outcome: stopped`; browser cancel latency `4 ms`. *(Does **not** prove upstream provider compute/billing stopped in 4 ms; upstream cancellation propagation remains `NOT_VERIFIED`.)* |
| **`PR-06`** | Provider switching | `NVIDIA NIM → OpenRouter → NVIDIA NIM` | **`PASS`** | Original provider/model restored; not proof of every provider pair. |
| **`PR-07`** | Admin Console diagnostics | Authenticated Admin Console | **`PASS`** *(success/stop)* | Logged start, stop, retry completion, OpenRouter completion, browser timings, persistence acks. **Error-path diagnostic completeness remains `NOT_VERIFIED`**. |

### 2. Observed Individual Production Browser Measurements *(Non-Benchmark)*

Single-sample observations (not averages, SLOs, or percentiles). Browser performance clocks and server high-resolution clocks remain separate domains and must not be summed directly:

| Metric | Measurement A — NVIDIA `N74` (Stopped partial) | Measurement B — OpenRouter `O84` (Completed) |
|---|---|---|
| Submit to Dispatch | `0 ms` | `1 ms` |
| Client Headers | `2308 ms` | `2164 ms` |
| First SSE Event | `2410 ms` | `3931 ms` |
| First Public Text | `178845 ms` | `59672 ms` |
| First DOM Commit | `86 ms` | `1452 ms` |
| Submit to DOM Commit | `178931 ms` | `61125 ms` |
| Estimated Post-Commit Frame | `0 ms` | `1597 ms` |
| Total Visible | `180880 ms` | `72303 ms` |
| Persistence Ack | `3245 ms` | `5094 ms` |
| Cancel Latency | `4 ms` | `Unavailable` |
| Server Timing | `Unavailable` *(stopped request)* | Not reported here |

*Interpretation*: Early SSE events do not guarantee immediate public text. The gap between first SSE event and first public text requires separate investigation (provider queueing, reasoning vs. public output, upstream TTFT, server forwarding, event handling, client rendering) — do not attribute the full delay solely to the provider without further evidence.

### 3. `PRC-01` Technical Debt Entries

| ID | Priority | Status | Evidence & Summary | Next Step |
|---|---|---|---|---|
| **`SEC-01`** | **HIGH** | **`RESOLVED LOCALLY — HOSTED CONFIRMATION PENDING`** | Three unreferenced AI Studio screenshot artifacts (`image_096d4d1c.png`, `image_5d0dfa25.png`, `image_7fcc8b44.png`) committed under `public/assets/aistudio/` (plus stale `dist/` copies) violated `LFR-R1` policy. Removed in `PRC-01`; local `test:security` and `verify:portability` pass. *(No evidence asserts screenshots contained exposed credentials.)* | Hosted CI verification & redeploy confirmation on corrected commit. |
| **`PERF-01`** | **HIGH / INVESTIGATION** | **Open (`[UNRESOLVED]`)** | High observed time to first public text: NVIDIA `N74` `178845 ms`, OpenRouter `O84` `59672 ms` (vs. early SSE headers/events). | Later authorized investigation: queueing, reasoning vs. public output, upstream TTFT, forwarding, buffering, rendering. |
| **`PERF-02`** | **MEDIUM-HIGH / INVESTIGATION** | **Open (`[UNRESOLVED]`)** | OpenRouter catalog showed `458` mapped models; multiple browser interaction timeouts during provider/model navigation. Root cause unconfirmed (list render, re-renders, computation, automation overhead, or network). | Later authorized investigation (reconciles/merges `PROD-09`). |
| **`PERF-03`** | **MEDIUM / INVESTIGATION** | **Open (`[UNRESOLVED]`)** | Elevated persistence acknowledgement latency: NVIDIA `N74` `3245 ms`, OpenRouter `O84` `5094 ms`. | Investigate separately from inference/rendering latency in a later task. |
| **`OBS-01`** | **MEDIUM** | **Open (`[UNRESOLVED]`)** | Server timing was unavailable in Admin Console diagnostics for observed stopped NVIDIA request `N74`. *(Does not prove upstream cancellation failed.)* | Assess stopped-request server timing emission later. |
| **`UI-01`** | **LOW** | **Open (`[UNRESOLVED]`)** | Transient `Stop Generation` control briefly appeared after message entered stopped state before disappearing. Distinct from fixed duplicate `Retry` button issue. | Investigate transient lifecycle/UI transition later. |

### 4. Historical Production Findings Reconciliation (`PROD-05`–`PROD-10`)

| ID | Description | Reconciled Status | Evidence Basis |
|---|---|---|---|
| **`PROD-05`** | State synchronization stale warning | **Open** | Not separately re-verified in `PR-01`–`PR-07`. |
| **`PROD-06`** | NVIDIA server adapter unavailable (`UNSUPPORTED_PROVIDER`) | **Resolved for tested NVIDIA configuration** | `PR-01`/`PR-02`/`PR-03`/`PR-05` succeeded on `ee6ac9a65547ecbb2b051bfed2f681c351584902`. |
| **`PROD-07`** | Masked API key validation failure | **Corrected in implementation; not reproduced in tested flow** | Covered by `providerKeyValidation.test.ts` (`9/9`) & `KeyAndAiHelperController.ts:795-802`; universal credential lifecycle qualification still unverified. |
| **`PROD-08`** | OpenRouter inference failure (`API KEY INVALID`) | **Resolved for tested OpenRouter configuration** | `PR-04` (`~recursive/flint-latest:free`) completed; not proof for all saved keys/models. |
| **`PROD-09`** | OpenRouter UI responsiveness | **Open / linked with `PERF-02`** | `458` mapped models and navigation timeouts observed in testing. |
| **`PROD-10`** | Admin Debug error information loss | **Open** | Error-path diagnostic completeness remains unverified post-recovery (`PR-07`). |

### 5. Protected Test Baseline Discrepancy (`p01a01SecretIsolation.test.ts`)

- **Previous accepted SHA-256**: `b391db6f32c239ae6d61399324ca0e88b062f8b22a26e0510f843bb2a4b7c451`
- **Current SHA-256 (pre- and post-`PRC-01`, preserved byte-for-byte)**: `7013446d6482a38d1d512095fd3d1d23564157d14fc7fbc3cad334c31396d160`
- **Reason (pre-existing in provider recovery commit `ee6ac9a65547ecbb2b051bfed2f681c351584902`)**: `FINAL-02` updated from rejecting `nvidia` as `UNSUPPORTED_PROVIDER` to rejecting `ollama` as `400 UNSUPPORTED_PROVIDER` and untrusted `nvidia` `customBaseUrl` as `400 UNTRUSTED_ENDPOINT`.
- **Governance Status**: **`PENDING INDEPENDENT REVIEW & PROTECTED BASELINE ACCEPTANCE`** (not reverted and not self-accepted in `PRC-01`).

### 6. `PRC-01.1` Independent Review Findings Reconciliation (`2026-12-26`)

- **Hosted CI Run `30` / ID [`51938789863`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51938789863) (`ca4fb679f3430cea4576774a3b1a91159d30b434`, `OWNER_SUPPLIED_CI`)**: **`FAILURE`** — Job 1 (`160584340616`, mocked Playwright) **`69 passed, 2 failed, 71 total`** (`PW06`, `PW08`); Job 2 (`160584340378`, PostgreSQL Persistence Integration) **`SUCCESS`**. Preserved historically without overwrite.
- **Finding Closure Status (Local — Pending Independent Review & Exact-Commit Hosted CI)**:
  - **`PRC-F01` (`HIGH / BLOCKING`)**: Fixed stale header `message-retry-btn` locators in `e2e/batchACorrectionsR1.spec.ts` (`PW06`, `PW08`) to error-card-scoped `message-inline-retry-btn`. Local browser execution `BLOCKED` (Chromium absent); discovery `PASS` (`71/71`).
  - **`PRC-F02` (`HIGH`)**: Fixed unsanitized `title.slice(0, 120)` and raw error/audit logging via centralized `BrainGovernance` sanitization-before-truncation + independent `NotionBrainService` write/audit boundary (`SAN01`–`SAN09` `PASS`).
  - **`PRC-F03` (`MEDIUM`)**: Implemented full Notion cursor pagination (fail-closed) and shared safe canonical identity in `src/server/services/brain/lessonSyncHelper.ts` (`N01`–`N20` `PASS`).
  - **`PRC-F04` (`MEDIUM`)**: Wired `test:provider-key-validation` (`9/9`) and `test:brain-learning-sync` (`31/31`) into `package.json`, `scripts/run-ci-verification.mjs`, `.github/workflows/ci.yml`, and `scripts/verify-ci-coverage.mjs` drift guard.
  - **`PRC-F05`**: Reconciled `ca4fb679` actual changed-file scope (**`20` paths**, not docs-only — included `AGENTS.md`, `.agents/skill-routing.md`, generated `api/index.js`, `Decisions.md`, `Lessons.md`, `SELF_LEARNING_SKILL.md`, `sync-lessons-to-notion.ts`, `BrainGovernance.ts`) and added 6 reusable lessons to `docs/brain/pages/Lessons.md`.
- **Unchanged Open Debt**: `PERF-01`–`03`, `OBS-01`, `UI-01`, `PROD-01`–`05`, `PROD-09`–`10`, `TD-07`–`TD-20`, and `p01a01SecretIsolation.test.ts` baseline discrepancy remain open/preserved unchanged.
- **Notion Brain Evidence URLs (preserved, not duplicated)**: `https://app.notion.com/p/442fb68a907081f5bbc3e533c4c43ad8`, `https://app.notion.com/p/442fb68a9070818f8b4dfbb69b391da5`.

### 7. `PRC-01.2` Notion Sync Final Corrections (`2026-12-26`)

- **Hosted CI Run `31` / ID [`51941866909`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51941866909) (`157757fd590b1051fb8175cb0e303561ef878a69`, `OWNER_SUPPLIED_INDEPENDENT_REVIEW_EVIDENCE`)**: **`SUCCESS`** (`71/71` mocked PW, `28/28` real PG PW, `PW06`/`PW08` `PASS`, `9/9` provider validation, `31/31` brain learning sync, 6 lessons + 6 audits confirmed in Notion).
- **Finding Closure Status (Locally Corrected — Pending Final Independent Review, Exact-Commit Hosted CI & Owner Acceptance)**:
  - **`PRC-01.1-F01` (`MEDIUM`)**: Historical collision between distinct >120-char titles sharing prefix and reusable rule (reproduced pre-fix: `created: 1, skipped: 1`). Locally resolved via durable sanitized `[id:<12hex>]` tag persisted inside `Evidence` for unambiguous >120-char titles (short titles unchanged, zero schema change), cross-run idempotency, and conservative `REVIEW_REQUIRED` / `LESSON_IDENTITY_AMBIGUOUS` classification for legacy truncated or redaction-colliding records (`N21`, `N22`, `N25` `PASS`).
  - **`PRC-01.1-F02` (`MEDIUM`)**: Historical fail-open pagination treating `{}`, `{ results: null, has_more: false }`, missing `has_more`, or malformed page 2 as empty success (reproduced pre-fix: `status: OK, writes: 1`). Locally resolved via strict per-page and per-record validation aborting atomically with `QUERY_FAILED` and zero external writes (`N23`, `N24`, `N25` `PASS`).
- **Unchanged Open Debt**: `PERF-01`–`03`, `OBS-01`, `UI-01`, `PROD-01`–`05`, `PROD-09`–`10`, `TD-07`–`TD-20`, and `p01a01SecretIsolation.test.ts` baseline discrepancy remain open/preserved unchanged.
- **Additional Change-Control Reference**: `https://app.notion.com/p/442fb68a90708182b924c46ce4f58a11`.

### 8. `PRC-02` Production Reliability & Targeted Corrections (`2026-12-26`)

- **Baseline (`OWNER_SUPPLIED` / `INDEPENDENT_REVIEWER_SUPPLIED`)**: `7adad70860e3f85f733eef9af31f3a84a6813996` / Hosted CI [`51944225570`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51944225570) **`SUCCESS`** (`READY` at `https://gemini-dev-chatbot.vercel.app`).
- **Authorized Workstreams (Locally Corrected — Pending Independent Source Review, Exact-Commit Hosted CI, Production Requalification & Owner Acceptance)**:
  - **`PRC-02-01` (`HIGH` — Stop → Retry → Reload Duplicate Responses)**: Root causes confirmed across (1) `ChatController.ts` listening to `req.on('close')` post-`express.json()` instead of `req.on('aborted')` + `res.on('close')`; (2) `AgentIntegrationService.ts` omitting `externalSignal?.aborted` / `res?.destroyed` / `res?.writableEnded` guards on assistant/error persistence, `message_saved`, and `IDLE`; (3) `ConversationMessageService.ts` `ON CONFLICT (id)` unable to stop re-insertion of a deleted `asst-1` row after `regenerate` truncation; and (4) `chat_completion` not pruning an explicitly superseded retry target. All four guarded without weakening partial-write safety or changing DB schema.
  - **`PRC-02-02` (`MEDIUM` — Autocomplete HTTP 504 at `~31,094 ms`)**: Root causes confirmed: server autocomplete shared `upstreamTimeoutMs: 30_000` (30s + ~1s overhead), client omitted `AbortController`, and client forwarded non-Google active keys to hardcoded Gemini autocomplete. Fixed via `autocompleteTimeoutMs` (default `<= 8s`), `AbortSignal` forwarding/abort on cleanup, and slash/min-length/Google-provider gating.
  - **`PRC-02-03` (`MEDIUM` — Streaming Reliability & Reasoning Models)**: Earlier `PRC-02` emitted `delta.reasoning_content` / `delta.reasoning` as synthetic `{ thought: true }` parts; **`PRC-02.1` (`F04`) reverted that unverified propagation** while keeping `abortSignal?.aborted` and safe `choices?.[0]?.delta?.content`.
  - **`PRC-02-04` (`MEDIUM` — Desktop `1363×936` Header Clipping)**: Confirmed `Sidebar.tsx` lacked `h-full min-h-0 overflow-hidden` (`scrollHeight: 1026` vs `clientHeight: 936`) and `DevEngine.tsx` `<main>` lacked `min-h-0 h-full overflow-hidden`, enabling outer `scrollTop` shifts (`90` / `251`) that clipped the header. Fixed via flex/scroll containment in `DevEngine.tsx` and `Sidebar.tsx` (`ChatWindow.tsx` protected and untouched; note read-only `ChatWindow.tsx:257` `scrollIntoView`).
- **`PRC-02.1` Corrections (`2026-12-26`, baseline `96ddf2ae` / CI `51963460420`)**:
  - Resolved `PRC-02-F01` (run-scoped `RunScopedSupersessionTracker` + fail-closed `selectValidatedSupersededIds` using finality-preserved attachment metadata), `PRC-02-F02` (semantic `evaluateChatFinalSiblingWrite` + `__dgMeta` retry lineage + DB-first cache writes + DB-authoritative `getSessionMessages` + session-row-first lock order), `PRC-02-F03` (behavioral `prc02Reliability.test.ts` `22/22 PASS` incl. `CI-PRC02-01`–`08`, `prc02Postgres.test.ts`, `e2e/prc02Reliability.spec.ts`, registered in the 4 authorized CI files), and `PRC-02-F04` (reverted unverified raw reasoning propagation; zero sentinel leakage & incremental streaming barrier verified).
  - **Open Schema Boundary (`BLOCKED_PENDING_OWNER_APPROVAL`)**: Case E-cancelled (late Run 1 landing in empty gap after delete before a cancelled/failed Retry Run 2) requires a DB-level durable turn tombstone / monotonic attempt-sequence schema migration.
- **Verification Caveats**: `test:prc02-reliability` **`22/22 PASS`**, `verify-ci-coverage.mjs` **`PASS`** (46 verify steps), `typecheck`/`lint` **`PASS`**, `verify:ci` **`PASS`**, `compile_applet`/`lint_applet` **`PASS`**. Real PG (`test:prc02-pg`) & Chromium Playwright execution **`BLOCKED`** locally (`DATABASE_URL` & Chromium absent). **`PRC-02` remains `OPEN`**.

---

## `PRC-02.3` Corrections & Option A Assessment (`2026-12-27`)

- **Baseline (`INDEPENDENT_REVIEWER_SUPPLIED`)**: `88ad65a689cd61c7f33d99a6b5cda3d01145fbab` / Hosted CI run `35` (`52105076675`: verify `161114843401` `SUCCESS`, PG `161114843714` `FAILURE` on `LIVE-R72-PW05`).
- **`PRC-02.3-01` (`PRC-02.2-F01` — HIGH)**: Enforced explicit terminal completion (`generationPhase === 'done'`, `messageKind === 'CHAT_RESPONSE'`, `responseCode === 'CHAT_FINAL'`, `stopped !== true`, no `stoppedReason`/`error`/`errorStatus`) across all supersession paths (`T01`–`T25` `25/25 PASS`; `PRC02-PG-12` `BLOCKED` locally).
- **`PRC-02.3-02` (`PRC-02.2-F02` — HIGH)**: Semantic History Archive `aria-expanded` / `#sidebar-history-archive` / `history-archive-list` hooks in `Sidebar.tsx` + hardened `openHistorySession` (`LIVE-R72-PW03` untouched; `H01`–`H14` `7/7` × 3 passes, full mocked PW `78/78 PASS`).
- **`PRC-02.3-03` (`PRC-02.2-F03` — HIGH test integrity)**: Replaced unpinned rollback SQL snippet in `PRC02-PG-08` with pinned client; added `PRC02-PG-11` (`PG-RB01`–`10`) real `ConversationMessageService.saveMessage` `db.transaction` rollback test (`BLOCKED` locally: `DATABASE_URL` unset).
- **`PRC-02.3-04` (READ-ONLY)**: Option A feasibility assessment complete; zero schema/migration/Option A code changes.
- **Open Deviations**: Pre-existing missing `.agents/skill-registry.json` & `.agents/skill-routing.md` (`bootstrap:skills`, `verify:skills`, `verify:ci`, `verify:portability` exit `1`); `NOTION_READ_BLOCKED` / `NOTION_SYNC_SKIPPED`; `TD-07` lockfile audit baseline unchanged (`32` advisories: `4` critical, `11` high, `12` moderate, `5` low). **`PRC-02` remains `OPEN`**.

---

## `PRC-02.4` Engineering Asset Recovery & Persistence Acknowledgement Integrity (`2026-12-27`)

- **Baseline (`INDEPENDENT_REVIEWER_SUPPLIED`)**: `81e57c679a49ef43e08092a5f8e690a41d8802ee` / Hosted CI run `36` (`52140067165`: verify `161226698802` `FAILURE` on missing `.agents/skill-registry.json`, PG `161226698660` `SUCCESS` — `PRC-02` PG `12/12`, DB PW `28/28`, `LIVE-R72-PW05`, `PRC02-PG-11`, `PRC02-PG-12`).
- **`PRC-02.4-01` (`PRC-02.3-F01` — CRITICAL)**: Restored all 6 missing `.agents/*` files byte-for-byte from `88ad65a689cd61c7f33d99a6b5cda3d01145fbab`; verified exact SHA-256 hashes; `bootstrap:skills` (`9` skills / `18` assets), `verify:skills`, and `verify:portability` PASS (`LOCAL_FILES_VERIFIED`, `EXPORT_PERSISTENCE_UNCONFIRMED`, `REMOTE_GIT_CONFIRMATION_PENDING`).
- **`PRC-02.4-02` (HIGH)**: Asset-loss investigation & preflight recovery procedure documented in `docs/engineering/AI_STUDIO_WORKFLOW.md` Section 9.
- **`PRC-02.4-03` (`PRC-02.3-F02` — HIGH)**: Eliminated false-positive `message_saved` SSE ACKs on DB failure, FK retry failure, offline circuit-breaker, `rejected_sibling`, `rejected_finality` (`.returning({ id: messages.id })` on all 3 upserts), missing row readback, and post-await abort/destroy/end across both completion and error paths (`ConversationMessageService.ts`, `AgentIntegrationService.ts`). Zero client/SSE protocol changes. Added `ACK01`–`ACK24` (`test:prc02-reliability` `49/49 PASS`) and guarded real-PG `PRC02-PG-13` (`BLOCKED` locally: `DATABASE_URL` unset).
- **Remaining Open Items**: `NOTION_READ_BLOCKED` / `NOTION_SYNC_SKIPPED`; `TD-07` (`32` advisories unchanged); `p01a01SecretIsolation.test.ts` baseline discrepancy unchanged; schema-level Case E-cancelled turn fencing (`BLOCKED_PENDING_OWNER_APPROVAL`). **`PRC-02` remains `OPEN`**.

---

## `PRC-02.5` Final Persistence & Logging Hardening (`2026-12-28`, Post-`ENG-01`)

- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `9e056c18edb6e9e58d2ecb1a270d431995b8e62d` (`main` after `ENG-01` PR #2) / hosted CI **`#42`** (`52181089596` `SUCCESS`; jobs `161358486508` & `161358486255`; reliability `49/49`, PRC-02 PG `13/13`, mocked PW `78/78`, DB PW `28/28`). Earlier production smoke on `9e9babc6` observed stale warnings at server revisions `1` and `9` with no visible data loss (`REVIEWER_SUPPLIED`).
- **`F01` (HIGH — Persistence Diagnostics Hardening)**: Replaced all 6 raw `console.warn` / `errorMessage` sinks in `ConversationMessageService.ts` and 5 persistence warning sites in `AgentIntegrationService.ts` (incl. `user_message_persist`) with flat allowlisted diagnostic helpers (`extractSafeSqlState`, `classifyPersistenceFailure`, `sanitizePersistenceErrorCode`, `formatSafePersistenceErrorCode`, `buildSafePersistenceDiagnostic`), keeping internal FK `23503` classification, `RETRY_UPSERT_BLOCKED_BY_FINALITY`, `ACK21`/`ACK24` categories, and `R7P05`/`R7P06` guards verbatim. Pre-fix RED canary probe reproduced leaks across 10 original sinks; post-fix GREEN canary probe showed `log=[]` across all 11 sinks. Added `LOG01`–`LOG10`.
- **`F02` / `PROD-05` (MEDIUM — Stale State Sync Revision Lag)**:
  - **Fixed locally**: In `useChatSessions.ts` (`flushUserState` & `dispatchAutoSync` `if (result.accepted)` branches), advanced `pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, serverSyncedRev)` alongside `syncedRevisionRef.current` (matching hydration). Eliminates guaranteed stale `clientRevision < serverRev` on subsequent non-session writes and prevents `flushWithKeepalive` suppression.
  - **Remaining open boundaries**: `UserController.ts:62` `userStateRevisions` remains a process-local in-memory `Map` (resets on serverless cold start / differs across instances), and `userPreferences` / `customSkills` lack `updatedAt`/OCC columns (`UserController.ts:1233–1244`), so blind auto-retry on `staleIgnored` preference/skill writes was intentionally avoided to prevent cross-tab clobbering. Added `SYNC01`–`SYNC14`.
- **`F03` / `A05` (READ-ONLY — Cancelled Retry & Option A Qualification)**: Single primary conclusion **`B REQUIRES_ADDITIONAL_DURABLE_STATE`**. Additional durable state required: **`YES`**; physical schema migration strictly required: **`NO`** *(if Master authorizes bounded fencing in existing `sessions.metadata` JSONB; `YES` if dedicated normalized column/table/index required)*; `R7-05` contract change required: **`YES`** *(for Option A)*. Zero migration, zero `R7-05` change, and zero hidden JSONB markers added. Characterization tests `A05-01`–`A05-14` added (clearly labeled `KNOWN GAP`).
- **Local Verification (`2026-12-28`)**: `test:prc02-reliability` **`87/87 PASS`**, `verify:ci` **`PASS`**, mocked Chromium Playwright **`78 passed (4.0m)`**. Real PG suites (`test:prc02-pg`, `28` DB PW tests) **`BLOCKED_ENVIRONMENT`** (`DATABASE_URL` unset). `NOTION_SYNC_SKIPPED`. **`PRC-02` remains `OPEN`**.

---

## `PRC-02.6` Queued Sync, Real PostgreSQL Qualification & Safe Diagnostics (`2026-12-28`)

- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `a6bf7c39e50e6cca29145dc7d2064391d036027d` (`main`) / hosted push CI **`#43`** (`52269022119`: job `161641081316` `SUCCESS`, job `161641081774` `SUCCESS`).
- **`F01` (`PARTIAL` — Queued Stale Sync)**: Fixed keepalive dirty-session drop (`dirtyIds` checked before `rev <= syncedRevisionRef.current` in `flushWithKeepalive`) and added single bounded epoch-guarded session-only rescue (`debounced-session-rescue`) when a mixed batch hits `staleIgnored` (`useChatSessions.ts`; `PRC026-Q01`–`Q10`, `PRC026-PW01`). Pure queued preference/skill writes behind a jumped server revision remain un-retried (no blind `clientRevision` bump) pending server-side preference OCC.
- **`F02` (Tests Only — `A05` `KNOWN_GAP / UNRESOLVED`)**: Zero runtime edits, zero migrations, zero JSONB fencing, zero `R7-05` change. Added `PRC02-PG-14`–`25` in `src/server/tests/prc02Postgres.test.ts` (typecheck PASS; real PG execution `BLOCKED_ENVIRONMENT`).
- **`F03` (`LOCALLY_VERIFIED` — SQLSTATE Allowlist)**: Replaced open `SQL_STATE_PATTERN` regex in `ConversationMessageService.ts` with finite `REVIEWED_PG_SQLSTATES` allowlist (`X9Q7Z`/`EPIPE` rejected; transport classification preserved; `DIAG26-01`–`06`).
- **Local Verification (`2026-12-28`)**: `test:prc02-reliability` **`103/103 PASS`**, `verify:ci` **`PASS`** (regenerated `api/index.js`), mocked Chromium Playwright **`79 passed (4.1m)`**. Real PG suites (`test:prc02-pg`, `28` DB PW tests) **`BLOCKED_ENVIRONMENT`**. `NOTION_SYNC_SKIPPED`. **`PRC-02` remains `OPEN`**.

---

## `PRC-02.8` Preference Persistence & Keepalive Isolation (`2026-12-28` / `2026-12-29`)

- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `dd885262232f3cfece8ea7d0c3d171eaf1c6bdea` / hosted CI **`#45`** (`SUCCESS`) / Vercel `READY`. Subsequent `main` commit `4cd3a286a73c8a1cd16469efee48ebe7c4686492` removed the 6 tracked `agents/` files.
- **`PRC-02.8-R0` (`PASS`, `EXPORT_PERSISTENCE_UNCONFIRMED`)**: All 6 tracked `agents/*` files restored byte-for-byte from pinned commit `dd885262232f3cfece8ea7d0c3d171eaf1c6bdea` (`6/6` SHA-256 verified) twice (`2026-12-28` and `2026-12-29` after AI Studio session restart deleted `agents/`). `bootstrap:skills` (`18/18` assets) and `verify:skills` `PASS`. Proposed `ENG-02` guard pending owner authorization.
- **`F01` (`LOCALLY_VERIFIED` — Preference Persistence & Unmount Drain Fix)**: Preference-only changes coalesce at **`50ms`** (vs. 300ms session debounce) via `shouldDispatchPreferenceSyncImmediately` (`chatGenerationCoordinator.ts`, `useChatSessions.ts`), preserving atomic `activeKeyId -> currentModel` updates (`R75-PW04`) and literal `coalesceKey` strings (`r4Sync.test.ts:33`). Added `syncQueueRef.current.resetForAccountSwitch()` on `useChatSessions` unmount to fix real cross-account queued `autosave` leak caught by `PRC027-PW04`. Unacknowledged navigation durability remains best-effort; `R7-02` keepalive remains dirty-session-only.
- **`F02` (`LOCALLY_VERIFIED` — Fail-Closed Keepalive Isolation)**: `buildKeepaliveSessionsPayload` fails closed (`return null`) on explicit `[]` or zero valid IDs (omitted/`undefined` preserved for legacy test callers); `resolveKeepaliveFlushPlan` enforces `!isStateLoaded`, `!hasToken`, non-empty dirty array, and identical-body dedup (`lastKeepaliveSnapshotRef`) without suppressing new mutations at the same revision; `flushWithKeepalive` removes the `undefined` fallback.
- **`F03` (`LOCALLY_VERIFIED`)**: Added `PRC028-P01`–`P12`, `PRC028-K01`–`K14` (`136/136 PASS`), `PRC028-PW01`–`PW06`; updated superseded `SYNC14`/`PRC026-Q09`/`PRC027-B05` and `PRC027-PW02`/`PW03`/`PW05` fixtures. RED-before-GREEN reproduced for `PW01`, `PW02`, `PW03`, `PW06`, and `dirtyIds=[]`.
- **Remaining Open Debt**: `PROD-05` (server-side non-OCC `userStateRevisions` `Map` / missing preference `updatedAt`), `A05` (Option A durable fencing decision), `ENG-02` (asset-loss prevention), real PG execution (`BLOCKED_ENVIRONMENT`), `TD-07`, `NOTION_SYNC_SKIPPED`. **`PRC-02` remains `OPEN`**.

---

## `PRC-02.9` Preference Durability, Keepalive Failure Recovery & Post-`ENG-02B` Hygiene (`2026-12-29`)

- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `e68c970e85f9dc77d1f5ff826b5970108fa2c9c9` (`main`, `ENG-02B` PR #3 merged — **`OWNER ACCEPTED`**), post-merge CI `#50` (run `52492804052`) **`SUCCESS`**.
- **`PRC-02.9-R0` (`PASS`, `EXPORT_PERSISTENCE_UNCONFIRMED`, `REMOTE_ROUND_TRIP_PENDING`)**: Deleted exactly 8 obsolete local files under `agents/`; `AGENTS_TOTAL_FILES=18`, `AGENTS_NON_CACHE_COUNT=0`, `6/6` canonical `docs/engineering/skills/*` SHA-256 unchanged, `bootstrap:skills` (`0/0/18`), `verify:skills` **`PASS`**.
- **`F01` (`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS`)**: Retained `50ms` coalesce window + `shouldDispatchPreferenceSyncImmediately` for atomic `activeKeyId -> currentModel` pairing (`R75-PW04`). Real reload before server commit (`PRC029-PW01`) still loses unacknowledged preference changes; eliminating this pre-ACK window requires prohibited storage, `keepalive`/`sendBeacon`, or server changes (`PRC029-P01`–`P08`).
- **`F02` (`LOCALLY_VERIFIED`)**: Replaced pre-fetch `lastKeepaliveSnapshotRef` poisoning with `createKeepaliveDeduplicationTracker()`, `classifyKeepaliveResponse()`, and dual-32-bit FNV-1a `fingerprintKeepaliveToken()` in `chatGenerationCoordinator.ts` + `useChatSessions.ts`. Releases identical snapshots after sync throw, async rejection (zero `unhandledrejection`), abort, HTTP `500`/`503`/`429`, or non-accepted `200`/`204`; suppresses uncontrolled `401`/`403` retries per token fingerprint+body; guards late callbacks by monotonic `attemptId`+`epoch`; advances `lastKeepaliveRevisionRef` only on accepted response. Minor noted edge: if background `autosave` bumps `pendingSyncRevisionRef` while dirty content is unchanged, serialized `clientRevision` changes inside the body (at most 1 extra send per revision bump, no loop).
- **`F03` (`LOCALLY_VERIFIED`)**: Added `PRC029-P01`–`P08`, `PRC029-K01`–`K14`, `PRC029-PW01`–`PW08`. RED-before-GREEN reproduced on unchanged runtime (`PW04`, `PW05`, `PW06`). Verified: `test:prc02-reliability` **`158/158 PASS`**, isolated `verify:ci` **`49/49 PASS`** (`api/index.js` untouched), `PRC029-PW01..PW08` `--repeat-each=3` **`24/24 PASS`**, full mocked PW **`97/99 PASS`** (`PRC027-PW05` passed `5.8s` on rerun; pre-existing unrelated `PRC02-PW03:569` race confirmed via trace and left untouched).
- **Remaining Open Debt**: `PRC-02.9-F01` pre-ACK preference boundary (requires owner-authorized architectural decision), pre-existing `PRC02-PW03:569` test race (`putLog` matches initial prompt `chat_completion` before Retry's `chat_completion`), `PROD-05` (server-side non-OCC `userStateRevisions` `Map` / missing preference `updatedAt`), `A05` (Option A durable fencing), `ENG-02B` reverse GitHub round-trip & workspace recreation, real PG execution (`BLOCKED_ENVIRONMENT`), `TD-07`, `NOTION_SYNC_SKIPPED`. **`PRC-02` remains `OPEN`**.

---

## `PRC-02.10` Provider/Model Preference Persistence & Stale Revision Investigation (`2026-12-29`)

- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `0f1f865f844f3f29c9925aca44a0c3d03b56b966` (`main`), Vercel deployment `dpl_2Sh6zUamJA6Sr8qV9oyAqFMGUWKy` (`READY`).
- **`F01` (`LOCALLY_VERIFIED` client fix + out-of-scope `SOURCE_CONFIRMED` finding)**:
  - Fixed `src/client/hooks/useModelSettings.ts` (`wasStateLoadedRef` + `isHydrationTransition`) so initial `isStateLoaded` `false -> true` transitions keep authoritative server-hydrated `liveCurrentModel` when scoped `localStorage` is stale/blocked (`PRC0210-P01`, `PRC0210-PW-O` RED→GREEN); post-hydration key switching still restores `scopedSavedModel` (`PRC0210-P02`).
  - Out-of-scope finding (`ModelController.ts:107` + `modelSelectionPolicy.ts:165–167`): `ModelController.ts:107` assigns `provider = m.id.split('/')[0] || 'unknown'` (e.g., `meta`), causing `modelSelectionPolicy.ts:165–167` to reject valid NVIDIA-key models once `/api/models/info` loads (`PRC0210-P10`; **`subsequently fixed in PRC-02.11-F03`**).
  - Minor read-only note: `useChatSessions.ts:2824` calls `/api/models/info` without sharing `useModelSettings.ts`'s `catalogSeqRef` (`PRC0210-P09`).
- **`F02` (`LOCALLY_VERIFIED` client diagnostics; `PROD-05` server root cause `OPEN`)**:
  - *Historical framing corrected in `PRC-02.11`*: `UserController.ts:62` keeps `userStateRevisions` in a process-local in-memory `Map`, which is a **`SOURCE_CONFIRMED` architectural risk & `LOCALLY_REPRODUCED` modeled failure** (cold serverless instances return `revision: 0`; warm instances return HTTP `200 staleIgnored: true` on non-session-only writes), **NOT** independently proven to have caused the `75cc65cf` ~343 ms rapid-reload rollback (no stale warning appeared in that sample). `debounced-session-rescue` intentionally drops `preferences` on mixed batches without blind overwrite (`SYNC03`, `PRC026-Q01/Q04/Q06/Q07/Q10`).
  - Fixed silent drop in `useChatSessions.ts` `dispatchAutoSync` by emitting sanitized `console.warn("State sync ignored as stale by server; server revision:", result.revision)` matching `flushUserState:2692` and handling omitted/non-finite `result.revision` cleanly (`PRC0210-R03/R04`, `PRC0210-PW-H/J` RED→GREEN).
  - Read-only `PROD-05` assessment: `users.state_revision` durable DB column + `user_preferences.updated_at` OCC (server-side; out of scope here) is the clean long-term fix for multi-instance revision divergence and cross-tab preference clobbering (`diagLockScope = 'none'` on `isPreferenceOnlyPartialWrite`).
- **`F03` (`LOCALLY_VERIFIED`)**: Added `PRC0210-P01..P16`, `R01..R16`, `K01..K06`, and `PRC0210-PW-A..O` (flat `/api/auth/me` matching `AuthController.ts:163`). Verified: `test:prc02-reliability` **`196/196 PASS`**, `typecheck`/`lint`/`vite build` + 16 suites + `verify-ci-coverage.mjs` **`PASS`**, isolated `/tmp/prc0210-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), `PRC0210-PW-A..O` `--repeat-each=3` **`45/45 PASS`**, full mocked PW **`114/114 PASS`** (`58/58` + `56/56`, `--workers=1 --retries=0`), DB PW discovery `28 tests in 3 files` (`BLOCKED_ENVIRONMENT`), `NOTION_SYNC_SKIPPED`. **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**.

---

## `PRC-02.11` Model Selection Durability, Reload Regression & Catalog Compatibility (`2026-12-30`)

- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `75cc65cf6689894263822481283080dd18c248f7` (`main`), CI `#52` run `52709102191` (`SUCCESS`), Vercel `dpl_9vEHXWAo4tU442Gj5sgbDv95TwFY` (`READY`).
- **`F01` (`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS`)**: Added pure `isModelOnlyPreferenceChange` (`chatGenerationCoordinator.ts`) + `lastDispatchedPrefsSnapshotRef` (`useChatSessions.ts`) to dispatch explicit model-only switches at `0ms` while retaining `50ms` coalescing for provider/key/theme/allowlist changes (`R75-PW04`). Pre-commit reload loss remains honest (`PRC0211-PW01`/`PW02`/`PW05`: stale server wins over `localStorage` and overwrites back across 2 reloads; post-commit pre-ACK `PW03` and post-ACK `PW04` retain new model).
- **`F02` (`LOCALLY_VERIFIED`)**: Audited `PRC0210` tests (`PRC0210-PW-C` waited for mock `acceptedWrite` before reload, so not pre-dispatch). Built `setupPrc0211Backend` separating receipt, `commitGate`, `responseGate`, `catalogGate`, and `olderAckGate`, adding `PRC0211-PW01`–`PW20` + `PRC0211-P01`–`P05`.
- **`F03` (`LOCALLY_VERIFIED`)**: Fixed `modelSelectionPolicy.ts` publisher-prefix catalog compatibility for explicitly authorized namespaced non-proprietary-Google models on multi-publisher hosts (`nvidia`, `together`, `groq`, `cerebras`, `huggingface`, `github`, `custom`, `mistral`, `perplexity`, plus matching `deepseek`/`anthropic` families) while keeping `google`/`openrouter`/deny-wins/`undefined`/`[]`/bare/malformed guards fail-closed (`PRC0211-C01`–`C20`, `PRC0210-P10` updated).
- **Remaining Open Debt**: `PRC-02.11-F01` pre-commit durability boundary (Options A–E require owner decision), `PROD-05` (`users.state_revision` + `user_preferences.updated_at` OCC), `A05` durable fencing, `useChatSessions.ts:2824` shared `catalogSeqRef` note, real PG execution (`BLOCKED_ENVIRONMENT`), `TD-07`, `NOTION_SYNC_SKIPPED`, `EXPORT_PERSISTENCE_UNCONFIRMED`. **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**.

---

## `PRC-02.12` Explicit Model Selection, Dispatch Qualification, Compatibility Containment & Pending Preference Assessment (`2026-12-30`)

- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `42fabbc2ad0c7a22a536e02a467256e98afc8cf6` (`main`), CI `#53` run `52719119070` (`SUCCESS`), Vercel `dpl_Bdm2PvqStmxHBt1wEP3r4zwXJToJ` (`READY`). Reviewer-supplied `468 ms` rapid-reload observation (`qwen/qwen4-35b-a3b -> recursive/flint-v1.1:free`) lacks sufficient correlation to attribute a single cause.
- **`F01` (`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS`)**: Reclassified `PRC0211-PW01` (received HTTP `503` rejection, not pre-dispatch) and qualified `D0–D11` via `PRC0212-R01..R12` (`--repeat-each=3` `36/36 PASS`). Zero preventable client mutation-loss bug found in `dispatchAutoSync` / `syncQueue` / `tracker`.
- **`F02` (`LOCALLY_VERIFIED`)**: Added `createExplicitModelIntentTracker()` + `shouldDispatchModelSyncImmediately()` (`chatGenerationCoordinator.ts`), wired `handleExplicitModelSelect` in `DevEngine.tsx` (`ChatWindow.tsx` & `ModelsView.tsx` byte-for-byte untouched), and gated `0ms` fast path in `useChatSessions.ts` on explicit `(userId, activeKeyId, exactModel, epoch)` intent (`PRC0212-I01..I18`, `PRC0211-P05` updated).
- **`F03` (`LOCALLY_VERIFIED`)**: Restricted `MULTI_PUBLISHER_CATALOG_PROVIDERS` strictly to `new Set(['nvidia'])`, removed `deepseek`/`anthropic` substring exceptions, and hardened `isNamespacedThirdPartyModel()` (`PRC0212-C01..C24`, `PRC0211-C13/C14/C18` updated). Pre-existing OpenRouter `undefined` allowlist behavior remains flagged **`OPENROUTER_POLICY_DECISION_REQUIRED`**.
- **`A01` (`PROPOSED — READ_ONLY_ASSESSMENT — PENDING_OWNER_APPROVAL`)**: Options A–H, criteria matrix, lifecycle states, conflict scenarios `A01–A18`, security/XSS/data-minimization, and 14 architecture conclusions documented in `IMPLEMENTATION_PLAN.md` §54 (**zero implementation, zero new browser storage, zero ADR**).
- **Remaining Open Debt**: `PRC-02.12-A01` pending-preference durability option approval, `OPENROUTER_POLICY_DECISION_REQUIRED`, `PROD-05` (`users.state_revision` + `user_preferences.updated_at` OCC), `A05` durable fencing, `useChatSessions.ts:2824` shared `catalogSeqRef` note, real PG execution (`BLOCKED_ENVIRONMENT`), `TD-07`, `NOTION_SYNC_SKIPPED`, `EXPORT_PERSISTENCE_UNCONFIRMED`. **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**.

---

## `PREF-01A` Explicit Preference Intent Lifecycle, ACK Semantics & Regression Hardening (`2026-12-30`)
- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `d2255118d43fc74ed232a9abb8ded581150d8d9e` (`main`), CI `#54` run `52750614033` (`SUCCESS`), Vercel `dpl_7iCTDQhgqoBefHSMWJWmvBvJUTGT` (`READY`).
- **`PREF-01A-F01` (`LOCALLY_VERIFIED`)**: Added causal `seq` checking + invalidation methods (`getMatching`, `invalidateMatching`, `invalidateIfMismatch`) to `createExplicitModelIntentTracker()`; guarded `DevEngine.tsx` `handleExplicitModelSelect` against no-op intent creation and invalid/incompatible stale intent retention; wired `lastObservedPrefsTupleRef`, no-diff retirement, and `scheduledIntentSeq`-pinned `consumeMatching()` in `useChatSessions.ts`.
- **`PREF-01A-F02` (`LOCALLY_VERIFIED`)**: Added pure fail-closed `classifyStateSyncResponse()` (`ACCEPTED`, `STALE_IGNORED`, `REJECTED`, `NO_OP`, `AMBIGUOUS`, `TRANSPORT_FAILURE`, `OBSOLETE_RESPONSE`), eliminated `clientRevision` fabrication when server omits `revision`, preserved legacy `{ success: true, revision: N }` and `R56.2-b` `{ success: true, staleIgnored: true, revision: 99 }`, rejected duplicate/replayed `tracker.acknowledge(batch)` calls as `unknown_batch`, and gated `serverSyncedRev` advancement behind finite `result.revision` while keeping `SYNC01` and `PRC0210-R03/R04/R05` intact.
- **Remaining Open Debt**: `PREF-01B/C/D` remain `HOLD / NOT AUTHORIZED` (pending-preference durability, `PROD-05` durable `users.state_revision` + `user_preferences.updated_at` OCC), `OPENROUTER_POLICY_DECISION_REQUIRED`, `A05` durable fencing, real PG execution (`BLOCKED_ENVIRONMENT`), `TD-07`, `NOTION_SYNC_SKIPPED`, `EXPORT_PERSISTENCE_UNCONFIRMED`. **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**.

---

## `PREF-01A.1` Mixed-Domain ACK Correctness, Immutable Batch Integrity & Regression Hardening (`2026-12-31`)
- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `df106d341deadc911b9f4a807245520c1022e045` (`main`), CI `#55` run `52760250406` (`SUCCESS`), Vercel `dpl_w3qmpJ3xm8cEHYPbvvXTCN7RXvcB` (`READY`).
- **`R01`–`R04` (`LOCALLY_VERIFIED` — zero `UserController.ts` / `DevEngine.tsx` edits)**: Strengthened `PREF01A-PW11` + `PREF01A1-PW01/02` (`R01`); relabeled `PREF01A-PW03` (`R02-C`) + `PREF01A1-R02-PREDISP` + `PREF01A1-PW03..PW10` (`R02`); implemented `PARTIAL_ACCEPTED`, `prefsAck`/`skillsAck`, `globalAcceptedWrite`, `ACK-01` fail-closed sibling-applied exception, and single `runBoundedSessionRescue` helper (`R03`; `PREF01A-A14` & `SYNC05` updated); enforced cloned `Map` snapshots and `mapsExactlyEqual` (`Object.is`) before `inFlightBatches.delete()` (`R04`). `PREF01A1-PW12` relabeled honestly to fast-path zero-session verification.
- **Remaining Open Debt**: Blind prefs-only reconcile after mixed writes cannot confirm already-committed values (`CONTRACT_BOUNDARY`: server `NO_OP`); `PREF-01B/C/D` remain `HOLD / NOT AUTHORIZED`; `OPENROUTER_POLICY_DECISION_REQUIRED`; `PROD-05`; `A05`; real PG execution (`BLOCKED_ENVIRONMENT`); `TD-07`; `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`. **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**.

---

## `PREF-01A.2` CI `#56` Corrective Iteration — Deterministic Preference Convergence (`2026-12-31`)

- **Historical Failure Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `1eb5ac51c0bb3c9602f28b302a3f7d0fa79c95b7` (`main`), CI `#56` run `52956245902` (`FAILURE`), job `163957847166` (`PRC028-PW05:2643:74` `Expected "light", Received "midnight"`, `169/170`; PG job `163957846787` `SUCCESS`).
- **Root Cause & Fix (`F01`–`F03`, Tests-Only, `RUNTIME_GATE: NOT_ELIGIBLE`, `RUNTIME_FILES_CHANGED = 0`)**: Reproduced `PRC028-PW05` naturally (`3/20` FAIL) with `trace.zip` proof of `1.2–3.3 ms` mid-flight test reads before `PUT #2` ended / `PUT #3` started (`H1`). Hardened `PRC028-PW05` and `PREF01A-PW11`, added `PREF01A2-PW01..PW08` and `PREF01A2-01..10`, verified `20/20` repeat, `69/69` related repeat-3, `178/178` full mocked PW, `365/365` reliability, and isolated `verify:ci` `PASS`.
- **Remaining Open Debt**: Exact-commit hosted CI confirmation required before CI `#56` is considered repaired; `PREF-01A` / `PREF-01A.1` / `PREF-01A.2` pending acceptance; `PREF-01B/C/D` remain `HOLD / NOT AUTHORIZED`; `OPENROUTER_POLICY_DECISION_REQUIRED`; `PROD-05`; `A05`; real PG execution (`BLOCKED_ENVIRONMENT`); `TD-07`; `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`. **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**.

---

## `ENG-03` CI Scalability, Deterministic Playwright Partitioning & Exact Coverage Enforcement (`2027-01-01`)

- **Historical Failure Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `a4aadc046a3da294955ba13606da284cda469e7a` (`main`), CI `#59` run `53125057693` (`FAILURE`, job `164508723540` Step 44 timed out at 5m: `194` discovered, `165` passing recorded, `29` unconfirmed, `0` assertion failures; Reliability `432/432`; PG job `164508723287` `SUCCESS`, PG PW `28/28`).
- **CI-Only Mitigation (`F01`–`F04`, `RUNTIME_FILES_CHANGED = 0`, `PRODUCT_TEST_FILES_CHANGED = 0`)**: Partitioned the mocked Playwright suite inside the existing `verify` job (`persistence-integration` untouched; zero timeout/retry increases) into deterministic sequential `group-a/b/c` (`65/65/64`, `5 min` cap each) via `scripts/playwright-ci-partitions.mjs`, enforced exact coverage with `scripts/verify-playwright-ci-partitions.mjs` (`ENG03-C01..C26` **`26/26 PASS`**) and `scripts/verify-ci-coverage.mjs` drift guards (**`8/8 PASS`**), and preserved group-isolated failure artifacts + secret/path-redacted `GITHUB_STEP_SUMMARY`. Local sequential runs finished inside each 5m cap (`194.4s / 222.7s / 265.8s`, `194/194 PASS`, est. hosted ~`1.7m / 1.9m / 2.3m`).
- **Remaining Open Debt**: Hosted CI confirmation on the exact commit is required before CI `#59` is considered resolved; `PYYAML_AVAILABLE=false` locally (no external YAML linter); `PREF-01A`..`PREF-01A.4` pending acceptance; `PREF-01B/C/D` remain `HOLD / NOT AUTHORIZED`; `OPENROUTER_POLICY_DECISION_REQUIRED`; `PROD-05`; `A05`; real PG execution (`BLOCKED_ENVIRONMENT`); `TD-07`; `NOTION_SYNC_SKIPPED`; `EXPORT_PERSISTENCE_UNCONFIRMED`. **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**.

---

## `PREF-01A.5` Deep Server Revision Investigation & Sync Observability (`2027-01-01`)

- **Accepted Baseline (`ENG-03` `OWNER ACCEPTED / CLOSED`)**: `c35c4a5898ed672152f93b926b4a1f4e01910cbc` (`main`), CI `#60` run `53129539664` (`SUCCESS`, Verify `164522672915`, Persistence integration `164522673255`, Reliability `432/432`, Mocked PW `194/194`, PG PW `28/28`), Vercel `dpl_APevt4WmN55oPFApcwRjLxXCcmKg` (`READY`).
- **Root Causes Confirmed (Read-Only Investigation + Bounded Diagnostics; Zero Behavior Change)**:
  - **Primary (`PROD-05`, `SOURCE_CONFIRMED` + `REPRODUCED`)**: `userStateRevisions` (`UserController.ts:62`) is a process-local in-memory `Map<string, number>` with no durable `state_revision` column in `schema.ts`. Serverless cold-vs-warm split-brain causes HTTP `200` `staleIgnored: true` on preference writes (session-only partial writes bypass `!isSessionOnlyPartialWrite`; `userPreferences` lacks OCC/`updatedAt`).
  - **Secondary (`SOURCE_CONFIRMED` + `REPRODUCED`)**: `dispatchAutoSync` staleIgnored branch bumps `pendingSyncRevisionRef` then calls `runBoundedSessionRescue` (stripping `prefsDirty: false, skillsDirty: false`), leaving preferences stranded until a later unrelated mutation sends `clientRevision: 33`; `flushUserState` lacks `syncFromServer` on `staleIgnored` and `PARTIAL_ACCEPTED` handling.
- **Pre-Existing Admin Console Security Debt (Disclosed Untouched)**: `useChatSessions.ts:2979` passes `?token=` in `EventSource('/api/admin/logs?token=...')` (`AdminController.ts:17`); `AdminController.ts:71` logs raw `url` & `data` on `POST /proxy`.
- **CI Capacity Watch Item**: Adding `PREF01A5-PW01..PW08` brought local `group-c` runtime to `327.1s` (`5.45m`) vs hosted `timeout-minutes: 5` (hosted runners are faster, but watch exact-commit CI runtime).
- **Remaining Open Debt**: Owner decision on corrective persistence option (`A..F`; **`PREF-01B/C/D` remain `HOLD / NOT AUTHORIZED`**), `PREF-01A..01A.4` acceptance, `OPENROUTER_POLICY_DECISION_REQUIRED`, `PROD-05`, `A05`, real PG execution (`BLOCKED_ENVIRONMENT`), `TD-07`, `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`, `EXPORT_PERSISTENCE_UNCONFIRMED`. **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**.

---

## `PREF-01A.5.1` Diagnostic Correctness & Real Server Qualification (`2027-01-02`)

- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE`)**: `6852727aedfda5f4f7eb7c9f156d444745ba59d3` (`PREF-01A.5`), CI `#61` run `53136289288` (`SUCCESS`, Verify `164543769841`, Persistence integration `164543769669`, Reliability `480/480`, Mocked PW `202/202`, PG PW `28/28`).
- **Independent Review Findings Addressed Locally (Zero Persistence/API/DB/CI Behavior Changes)**:
  - **`A5-F01` (HIGH — fixed locally, pending review)**: Eliminated fabricated client `'revision_stale'` / `SYNC_STALE_REVISION_OBSERVED` emissions and cross-epoch diagnostic pollution; added pure `classifyServerSyncDiagnostic()`, `classifyClientStaleReason()`, `classifyClientStalenessCategory()`, internal `skippedForeignSessionCount`, and updated `AdminDebugView.tsx` `SyncDiagnosticsCard` badges.
  - **`A5-F02` (MEDIUM — fixed locally, pending review)**: Added request-local `diagTxPhase` in `UserController.ts` and replaced all 5 unconditional `SYNC_SERVER_TRANSACTION_ROLLED_BACK` catch emissions with `classifyServerTxFailureDiagnostic(diagTxPhase, ...)`.
  - **`A5-F03` (HIGH — fixed locally, pending review + PG `BLOCKED_ENVIRONMENT`)**: Reclassified `PREF01A5-SR01..05`, updated `SR11`, added `PREF01A51-DG01..24`, real controller `PREF01A51-RC01..14`, multi-process PG worker fixture + `PREF01A51-PG01..08`, and `PREF01A51-PW01..08`.
- **CI Capacity Watch Item**: Adding `PREF01A51-PW01..08` brought local `group-c` runtime to `332.0s` (`5.5m`) vs hosted `timeout-minutes: 5` (hosted CI `#61` was `~2.4m`; watch exact-commit CI runtime without changing workflow caps).
- **Remaining Open Debt**: `PREF-01A.5` (`CORRECTIVE_REVIEW_PENDING`), `PREF-01A.5.1` (`CORRECTIVE_REVIEW_PENDING`), `PREF-01B/C/D` (`HOLD`), `PRC-02`, `PROD-05`, `A05` (`OPEN`), `SEC-CTX-01/02` (disclosed untouched: `?token=` SSE URL & raw `POST /proxy` logging), `OPENROUTER_POLICY_DECISION_REQUIRED`, real PG execution (`BLOCKED_ENVIRONMENT`), `TD-07`, `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`, `EXPORT_PERSISTENCE_UNCONFIRMED`.

---

## `ENG-04` / `CI #62` Findings & Policy Baseline (`2027-01-02`)

- **Hosted CI Reference (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE`)**: **`CI #62`** (run `53274362405`, commit `737061114d86cd748df67c607f8fe93f883078d0`) **`FAILURE`** — Verify job `164982206133` **`SUCCESS`** (`70/70/70 = 210/210`); Persistence integration job `164982206338` **`FAILURE`** (PG PRC-02 `31 passed, 2 failed`; PG PW **`NOT_REACHED`**).
- **Open Defects Observed in `CI #62` (`NOT AUTHORIZED` to edit under `ENG-04`)**:
  - **`PREF01A51-PG05`**: **`OPEN — RUNTIME CONCURRENCY DEFECT`** (`APPLICATION_RUNTIME_DEFECT`, `DATABASE_CONCURRENCY_DEFECT`) — concurrent preference-only PUTs for an unseeded user bypass `needsUserRowLock` (`UserController.ts:1229,1274-1284`) and collide on `SELECT → INSERT` (`user_preferences_pkey` / `23505` / HTTP `500`).
  - **`PREF01A51-PG08`**: **`OPEN — TEST HARNESS DEFECT`** (`TEST_HARNESS_DEFECT`, `FAULT_INJECTION_SCOPE_CONTAMINATION`) — `fetchStateAt(baseUrl, u.token)` runs inside `try` before `finally` restores the fault-injecting `db.transaction` `Proxy` (`prc02Postgres.test.ts:1823-1854`) and asserts `getAfter.body.revision === 5` without asserting `getAfter.status === 200` (`undefined !== 5`).
  - **`PREF-01A.5.2`**: **`PROPOSED ONLY — NOT AUTHORIZED`**.
- **Governance Prevention Baseline**: Canonical policies created in [`docs/engineering/DATABASE_TESTING_RULES.md`](./engineering/DATABASE_TESTING_RULES.md) (`DB-01`–`DB-15`) and [`docs/engineering/CI_FAILURE_TRIAGE.md`](./engineering/CI_FAILURE_TRIAGE.md) (`CI-TRIAGE-01`–`CI-TRIAGE-12`, `CASE 01`–`CASE 08`). `ENG-04` status: **`IMPLEMENTED LOCALLY — PENDING INDEPENDENT REVIEW`**. (`PROD-05` remains tracked above without duplication.)

---

## `PREF-01A.5.2` — Atomic Preference First-Write Correction & Fault Injection Isolation (`2027-01-02`)

- **Hosted CI Reference (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE`)**: **`CI #63`** (run `53276839834`, commit `014eaaed27c6c748207e1d21434581e2e79de932`, `ENG-04`) **`FAILURE`** — Verify `164990165601` **`SUCCESS`** (`518/518`, `210/210`); Persistence integration `164990165400` **`FAILURE`** (`31 passed, 2 failed`: `PG05`/`PG08`; DB PW `NOT_REACHED`).
- **Issue Separation (A / B / C Distinct)**:
  - **Issue A (`PREF01A51-PG05`)**: **`IMPLEMENTED — REAL POSTGRESQL VERIFICATION PENDING`** — atomic `onConflictDoUpdate` + `IS DISTINCT FROM` + `returning({ userId })` in `UserController.ts` (`buildUserPreferencesConflictUpdate`).
  - **Issue B (`PREF01A51-PG08`)**: **`IMPLEMENTED — REAL POSTGRESQL VERIFICATION PENDING`** — single-shot `DB-03` `withSingleShotTxFault` / `restoreTxDescriptor` / `assertJsonBody` restoring `db.transaction` strictly before independent `GET` and direct PG readback.
  - **Issue C (`PROD-05`)**: **`OPEN`** — process-local `userStateRevisions` `Map` remains untouched (`PREF-01B/C/D: HOLD`).
- **Pre-Existing Link Debt Disclosed (`ENG04-V15`, Untouched Out-of-Allowlist)**: `docs/engineering/skills/skill-routing.md:30` contains 2 pre-existing `ENG-02B` broken relative links (`../docs/engineering/SELF_LEARNING_SKILL.md`, `../docs/brain/pages/Lessons.md`).
- **Remaining Open Debt**: `PREF-01A.5.2` (`PENDING_INDEPENDENT_REVIEW`, real PG `BLOCKED_ENVIRONMENT`), `PREF-01A.5.1` (`CORRECTIVE_REVIEW_PENDING`), `ENG-04` (`PENDING_MASTER_ACCEPTANCE`), `PREF-01B/C/D` (`HOLD`), `PRC-02`/`PROD-05`/`A05` (`OPEN`), `SEC-CTX-01/02`, `OPENROUTER_POLICY_DECISION_REQUIRED`, `TD-07`, `NOTION_READ_UNAVAILABLE` / `NOTION_SYNC_SKIPPED`, `EXPORT_PERSISTENCE_UNCONFIRMED`.
