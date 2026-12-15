# DevGenie — P00 Product Transition, Audit Corrections & Architecture Approval Baseline

**Document Role**: **`[PRESERVED HISTORICAL AUDIT & EVIDENCE REFERENCE]`** *(Canonical Master Implementation Plan lives in [`/IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md); Legacy Roadmap Reconciliation & Traceability Matrix live in [`docs/LEGACY_ROADMAP_RECONCILIATION.md`](./LEGACY_ROADMAP_RECONCILIATION.md))*  
**Status**: `P00 PARTIALLY COMPLETE — SPECIFIC BLOCKERS REMAIN` (Snapshot-based audit; live Postgres persistence verification blocked until `DATABASE_URL` is configured; awaiting user Architecture Approval Gate before `P01` begins)  
**Original Audit Date**: `2026-12-14`  
**P00.1 Review Reconciliation Date**: `2026-12-14`  
**P00.2 Frontend & Streaming Addendum Date**: `2026-12-14`  
**Milestone**: `P00` (Architecture & Planning Milestone — **NOT** an implementation milestone)  
**Target Product Direction**: AI Coding Workspace → **Universal Personal Cloud AI Agent** (Personal-first, Public-ready; Cloud-first, Chat-first, Model-agnostic; Free-first with BYOK support)

---

## Evidence Classification Legend

Every claim in this document is explicitly tagged:
- **`[VERIFIED]`**: Directly observed in workspace files, command output, generated artifacts, or read-only live Notion API responses.
- **`[REPORTED]`**: Claimed in user prompts, historical release docs (`docs/releases/v6.0.md`), or Brain records, without independent runtime reproduction.
- **`[PARTIALLY VERIFIED]`**: Core contract or single-process behavior verified, while live DB/sandbox/multi-instance behavior could not be verified.
- **`[HYPOTHESIS]`**: Plausible engineering explanation inferred from indirect evidence (not yet proven by pipeline telemetry).
- **`[BLOCKED]`**: Verification prevented by missing environment prerequisites (`DATABASE_URL`, `E2B_API_KEY`, or Git metadata).
- **`[PROPOSED]`**: Target architecture, ADR, roadmap, or implementation plan awaiting explicit user/governance approval.
- **`[HISTORICAL]`**: Preserved M01–M06 engineering baseline and prior records retained for audit trail integrity.

---

## 1. Repository Provenance & Baseline Environment (`[VERIFIED / BLOCKED]`)

- **Repository Snapshot Status (`[VERIFIED]` / `[BLOCKED]`)**:
  - `.git` does **not** exist (`git status` / `git rev-parse` exit `128`: `fatal: not a git repository`).
  - `AGENTS.md` and `GEMINI.md` do **not** exist in the workspace (`fs.existsSync` = `false`).
  - **Provenance Conclusion**: This audit is **snapshot-based**. Commit-level history, active branch, `HEAD` SHA, canonical remote access, and pre-audit working-tree diff cannot be verified from Git metadata (`[BLOCKED]`).
- **Missing M06 Test Files (`[VERIFIED]`)**:
  - `tests/m06-*` referenced in `docs/releases/v6.0.md` (`[HISTORICAL]`/`[REPORTED]`) are absent from disk (`[VERIFIED]`), and `tests/` is ignored in `.gitignore:32`. Only `src/server/tests/agentActivityPersistence.test.ts` and root `test_*.cjs/.mjs` Notion Brain scripts exist.
- **Deployment Artifact Notice (`[HYPOTHESIS]`)**:
  - Local `npm run build` (`vite build && esbuild`) succeeds and populates `dist/` (`dist/index.html`, `dist/assets/*`, `dist/server.cjs`) and `api/index.js` (`[VERIFIED]`).
  - However, local build success **does not prove** why the earlier deployment failed with `"Build artifacts are empty"`. That failure remains a **`[HYPOTHESIS]`** (e.g., CI/upload pipeline mismatch or unbuilt `dist/`, which is gitignored) until actual deployment build logs are inspected.
- **Environment Capabilities (`[VERIFIED — Boolean Checks Only]`)**:
  - `GEMINI_API_KEY` (runtime env): `true`
  - `NOTION_PAT` (`.env` file): `true`
  - `DATABASE_URL`: `false` (unset — live PostgreSQL/Supabase schema & persistence verification `[BLOCKED]`)
  - `E2B_API_KEY`: `false` (unset — live E2B sandbox execution check `[BLOCKED]`; does **not** block architecture review)
  - `APP_URL`, `JWT_SECRET`, `ENCRYPTION_MASTER_KEY`, `SUPABASE_URL`: `false` (unset)

---

## 2. Post-Audit Workspace Changes Log (`[VERIFIED]`)

The following modifications occurred after the initial read-only P00 audit pass to support `.env` Notion access, skill discovery, and Brain reconciliation. **None are silently reverted; all are explicitly logged below:**

1. **Production Source Edits (`dotenv` loading added — exceeded original read-only scope)**:
   - `src/server/server.ts:1`: Added `import 'dotenv/config';`
   - `src/server/serverless.ts:1`: Added `import 'dotenv/config';`
   - `src/server/services/brain/NotionBrainProvider.ts:1`: Added `import 'dotenv/config';`
   - *Behavioral Impact*: Enables automatic loading of `.env` variables (including `NOTION_PAT`) in Node/serverless runtimes without changing business logic (`[VERIFIED]` via `npm run lint` & `npm run build`). Note: `NotionBrainProvider` was verified against `.env`, while Vercel production serverless env behavior remains `[UNVERIFIED]`.
2. **Skill Installation & `.gitignore` Updates**:
   - Installed `vercel-labs/skills@find-skills` via `npx skills add vercel-labs/skills@find-skills` → created `.agents/skills/find-skills/`, `.claude/skills/find-skills/`, `agent/skills/find-skills/`, and `skills-lock.json`.
   - Added `/.claude/` and `/agent/` to `.gitignore:12-13` (`.agents/` and `skills-lock.json` were already ignored at lines `11, 16`).
3. **Documentation & Partial Notion Brain Sync**:
   - Created `docs/P00_PRODUCT_TRANSITION_AUDIT.md`, `docs/brain/pages/P00_Product_Transition_Vision.md`, `docs/brain/pages/P00_Notion_Reconciliation_Proposal.md`, `docs/brain/pages/Skills_Auto_Use_Guide.md`, and updated `docs/brain/pages/{DevGenie,Project State,Architecture,Decisions,Knowledge,Memory,Tasks,contents}.md`.
   - Synced P00 strategic records to Notion Brain (6 `Proposed` ADRs, 5 `Knowledge & Concepts` + Skill Guide, 3 `Investigating` audit risk lessons, 5 `P00–P08` tasks, `Project State` update, 2 `Agent Learning Log` entries, 1 `Activity Log` toggle).

---

## 3. Revalidated Security Findings (`[VERIFIED]` Source Line Evidence)

### 3.1 Host RCE & Host Filesystem Fallback (`CRITICAL` — `[VERIFIED]`)
- **`src/server/services/agentIntegration/execution/ToolExecutionAdapter.ts`**:
  - `createExecuteCodeTool` (`:117-212`) writes temp files to host `os.tmpdir()` and executes `python3`/`node`/`bash` via `child_process.exec` **first**, *before* checking Judge0 (`:222`) or `E2B_API_KEY` (`:254-297`).
  - When `E2B_API_KEY` is missing or for Judge0 languages (`:222-251`), it sends user source code over HTTP to public third-party `https://ce.judge0.com/submissions` without explicit disclosure/consent (`ChatController.ts:103-135, 797-835` share the exact same Judge0 fallback).
  - `createViewFileTool` (`:386-411`), `createCreateFileTool` (`:454-488`), `createEditFileTool` (`:549-596`), `createDeleteFileTool` (`:668-703`), `createListDirTool` (`:756-783`), and `createRunCommandTool` (`:857-910+`) all branch on `isLocalPath(wsId)` (`:14-17`) to read/write/delete host files and invoke `spawn('bash', ['-c', command])` on the app server.
- **`src/server/workspace/E2BWorkspace.ts`**:
  - `getSandbox()` (`:161-200`) sets `isRemoteDisabled = true` and returns `null` when `!this.apiKey` or `SandboxClass.create` throws.
  - `runCommand` (`:596-848`) and `executeCode` (`:886-936`) silently downgrade to host `os.tmpdir()` (`devgenie_ws_*` / `devgenie_exec_*`) + `spawn('bash')` / `exec()`.
- **`src/server/services/changes/ChangeSetService.ts`**:
  - `validateChangeSetState` (`:286-302`), `applyChangeSet` (`:419-435`), and `rejectChangeSet` (`:556-578`) execute `fs.readFileSync`/`writeFileSync`/`unlinkSync` on the host whenever `fs.existsSync(changeSet.workspaceId)` is true.
- **Target Policy (`[PROPOSED]`)**: **Fail-closed**. Zero host execution/FS fallback; missing or failing cloud sandbox returns a structured controlled error.

### 3.2 Client-Side Secret Exposure (`CRITICAL` — `[VERIFIED]`)
- **Dangerous Build Configuration (`[VERIFIED]`)**: `vite.config.ts:10-12` injects `'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY)` into the client build; `src/client/services/geminiService.ts:6, 290-305` imports `@google/genai` and instantiates `new GoogleGenAI` in the browser (`checkKey()`), while lines `641-1623` retain unreachable dead SDK code after `if (true)` (`:496`). `src/client/pages/DevEngine.tsx:99` imports `ThinkingLevel` from `@google/genai`.
- **Confirmed Secret in Generated Build Artifact (`[VERIFIED]` via Redacted Scan)**:
  - Redacted check over 61 `dist/assets/*.js` files (`0` `.map` files in `dist/assets/`) found `keyLiteralCount = 1` and `envStringMatches = 1` inside `dist/assets/index-Dh5C2ptq.js`. The 46-char runtime `GEMINI_API_KEY` is literally embedded in the client bundle (`[VERIFIED]`).
- **Prior Public Exposure & Abuse Distinction**:
  - If any Vercel/public build ran with `GEMINI_API_KEY` set in its build environment, that key was served in public JS assets (`[HYPOTHESIS]` / `[UNVERIFIED]`; workspace lacks public deployment logs).
  - Actual unauthorized usage is `[UNVERIFIED]`.
  - **Containment Recommendation (Separate from Source Remediation)**: **Immediately revoke and rotate the current `GEMINI_API_KEY`** if any deployment ever ran with it set.

### 3.3 Authentication, Authorization & SSRF (`CRITICAL` — `[VERIFIED]`)
- **Open Authenticated SSRF (`AdminController.ts:69-134`)**: `POST /api/proxy` validates only that a valid JWT exists (including `/auth/guest` anonymous tokens!) and performs an unrestricted `fetch(url, { method, headers, body })` with redirects enabled and no private-IP/metadata/DNS allowlist, returning raw upstream error text (`:124-127`). `/admin/logs` (`:17-56`) also accepts `?token=` via query string (`:19`).
- **Unauthenticated Model Mutation (`ModelController.ts:192-269`)**: `POST /models/refresh` (`:192`), `POST /models/custom` (`:204`), `POST /models/release-notice` (`:235`), and `POST /models/description` (`:252`) have **zero auth or admin checks**.
- **Spoofable Identity Headers & Unauthed SSE (`WorkspaceController.ts:14-32`, `AgentSessionController.ts:10-38`)**:
  - `resolveUserId()` swallows JWT errors and trusts `x-workspace-user-id` / `x-session-user-id` headers, falling back to `'default_user'`.
  - `WorkspaceController.ts:509, 530, 567, 584, 606` (`/workspace/execution/:id`, `/events/:id`, `/audit`, `/changesets`, `/changeset/:id`) omit even `resolveUserId()`.
  - `GET /api/agent/session/:id/events` (`AgentSessionController.ts:344-378`) sets `Access-Control-Allow-Origin: *` (`:351`) with zero authentication or ownership enforcement, streaming any session's state.
- **OAuth & Token Weaknesses (`AuthController.ts`)**:
  - Zero OAuth CSRF `state` or PKCE on `/auth/github/url` (`:174-185`) and `/auth/google/url` (`:354-361`).
  - Callbacks (`:188-351`, `:364-501`) return HTML injecting JWT tokens via `window.opener.postMessage(..., '*')` (wildcard targetOrigin leaks credentials to arbitrary opener windows).
  - `/auth/me` (`PUT :100`, `GET :166`) returns raw provider `githubToken` (`accessToken`) to the browser.
  - Hardcoded admin email `'nguyensihuynsh711@gmail.com'` auto-promotes in `AuthController.ts:25, 56, 150, 277`, `KnowledgeController.ts:347, 392, 432, 553, 595, 628`, `SettingsModal.tsx:28`, and `KnowledgeView.tsx:155`.
- **Cross-Tenant Message/Knowledge Gaps (`ChatController.ts`, `schema.ts`)**:
  - `PUT /messages/:id/rating` (`ChatController.ts:1254-1280`) updates `messages` by `id` without verifying `sessionId` ownership (and `schema.ts` has no `UPDATE` RLS policy on `messages`).
  - `schema.ts:129-165` gives `knowledgeNodes` & `knowledgeProposals` `using: true` SELECT policies, allowing cross-tenant reads.

### 3.4 Credential Isolation & Encryption (`CRITICAL` — `[VERIFIED]`)
- **Cross-User & Admin Key Substitution (`src/server/controllers/utils.ts:54-107`)**:
  - `resolveGoogleApiKey` (`:54-85`) falls back from the caller's DB key to querying **any ADMIN user's key**, then **any key in `apiKeys` across all users**, then `process.env.GEMINI_API_KEY`. `resolveFallbackGoogleApiKey` (`:91-107`) iterates across **all users' rows** in `apiKeys`.
- **Weak Secrets & Crypto (`utils.ts:181`, `src/server/lib/encryption.ts:3-54`)**:
  - `JWT_SECRET` falls back to `'fallback-secret-for-dev-123456'`; `ENCRYPTION_KEY` (`encryption.ts:6`) derives from `process.env.JWT_SECRET || 'fallback-encryption-key-for-dev-123456'` using unauthenticated `aes-256-cbc`, and `decryptKey` (`:33-53`) returns unencrypted strings or raw ciphertext on error.
- **Target Policy (`[PROPOSED]`)**: Separate **User BYOK credentials** (strictly scoped to owner, zero cross-user fallback), **Application-owned credentials**, and **Explicit shared quotas**. Paid APIs & BYOK **do not** guarantee Zero Data Retention (`ZDR`); privacy eligibility must derive from verified provider terms & account config.

### 3.5 Developer Brain Isolation (`HIGH` — `[VERIFIED VIOLATION]`)
- `src/server/services/agentIntegration/AgentFeatureFlags.ts:10` sets `USE_NOTION_BRAIN_LEARNING: true`.
- **Inbound Contamination**: `AgentIntegrationService.ts:314-321` calls `BrainIntegrationBridge.getBrainContextForPrompt(...)` during **every user chat/agent request**, injecting Notion Developer Brain records into `finalSystemPrompt`.
- **Outbound Contamination**: `ExecutionIntegrationService.ts:43-49, 196-207, 276-295` wires `NotionBrainDestination` into `DefaultPromotionService`; user tool and plan runs promote learnings and rejections (`NotionBrainDestination.ts:15-115`) toward Notion `Knowledge & Concepts`, `Lessons & Bug Memory`, and `Agent Learning Log`.
- **Note on Domain Entities**: `AgentSession.ts` itself has zero Notion imports (`agentActivityPersistence.test.ts` Test 9 passes), proving the core is clean while the **server integration layer** violates Invariant 17 (`[VERIFIED]`).

---

## 4. Persistence & State Classification (`[VERIFIED]` / `[PARTIALLY VERIFIED]`)

| Component | Source Location | Current Classification | Target (`P01-B` / `P04`) & Findings |
|---|---|---|---|
| `AgentSessionService.activeSessions` | `AgentSessionService.ts:36` | **Process-local cache** (becomes **Process-local authoritative** when DB unavailable) | **Durable DB State** (`sessions` + activities/executions). Bug: `findSessionByWorkspace` (`:361-370`) omits `userId`; `persistSession` (`:1031-1049`) assigns fallback sessions to `select().from(users).limit(1)` (**cross-tenant leak!**). |
| `AgentSessionService.eventEmitter` & `executionSubscriptions` | `AgentSessionService.ts:37-38` | **Ephemeral execution state** | Ephemeral fanout + **append-only DB `agent_events` log** (`seq` / `after_seq`) for replayable SSE reconnects (`P01-B`/`P04`), without storing non-essential UI chatter. |
| `ConversationMessageService.inMemoryMessages` | `ConversationMessageService.ts:123` | **Process-local cache** | **Durable DB State** (`messages`). Same `anyUser` `.limit(1)` fallback risk (`:439-458`). Additionally, `UserController.ts:136` (`PUT /user/state`) wipes & reinserts all user sessions, cascading `messages` and dropping `AgentSession` metadata! |
| `AgentIntegrationService.activeExecutions` | `AgentIntegrationService.ts:145` | **Process-local authoritative state** | Split: `AbortController`/`runtime` handles stay **ephemeral process-local**, while `execution_runs` status + `cancel_requested` flag must become **Durable DB State** (`P01-B`) for cross-instance cancellation. |
| `ExecutionIntegrationService.reflectionLogs` / `learningLogs` | `ExecutionIntegrationService.ts:36-37` | **Unbounded process-local debt** | Bounded/removed in `P01-B` (`TECHNICAL_DEBT.md`); `DurableExperienceStore` persists to `experienceRecords`, which requires `userId` + RLS (`schema.ts:219`). |
| `ChangeSetService.changeSets` & indices | `ChangeSetService.ts:36-41` | **Process-local authoritative state** | **Durable DB State** (`change_sets` table or session-scoped DB store in `P01-B`/`P03`); eliminate host `fs.existsSync` checks. |
| `WorkspaceService` maps (`provenanceLogs`, `executionSummaries`, `executionEvents`, `workspaceStatuses`) | `WorkspaceService.ts:71-77` | **Ephemeral / Reconstructable state** | Keep ephemeral during request or reconstruct from sandbox + `executions`/`agent_events`; persist only durable audit/provenance if surfaced to user. |

### `agentActivityPersistence.test.ts` Test 7 Root-Cause Diagnosis (`[VERIFIED]`)
- **Result**: Tests 1–6 **PASS** (in-memory `activeSessions` within one instance); Test 7 **FAILS** (`AssertionError [ERR_ASSERTION]: Session should be loaded from DB / persistence` at `:188`, exit code `1`).
- **Classification**: **Primarily missing environmental prerequisite (`DATABASE_URL` unset → ECONNREFUSED on `localhost:5432`), combined with `loadFromDb` (`AgentSessionService.ts:981-983`) silently returning `null` on DB connection errors and the test script mixing unit assertions (1–6, 8–9) with live DB integration assertions (7, 10–18)**. Live Postgres persistence cannot be claimed working until run against a real test database.

---

## 5. Corrected Claims & Status Table (`P00` → `P00.1`)

| Previous P00 Claim | P00.1 Correction & Classification |
|---|---|
| `"No source code modified during read-only audit"` | `[PARTIALLY VERIFIED / CORRECTED]`: Initial audit was read-only, but `dotenv/config` was subsequently wired into `server.ts`, `serverless.ts`, and `NotionBrainProvider.ts`, and `find-skills` + `.gitignore` entries were added. Logged cleanly in Section 2. |
| `"Local npm run build proves empty deployment artifact cause"` | `[HYPOTHESIS]`: Local build proves `dist/` builds cleanly here, not why the external deploy artifact was empty without CI/deploy logs. |
| `"NOTION_PAT unavailable / Notion sync blocked"` | `[SUPERSEDED -> VERIFIED]`: Live Notion connectivity works with `.env` (`test_validate_brain.cjs` passed all 8 DB checks on 2026-12-14). |
| `"Paid APIs & BYOK safe for confidential data"` | `[CORRECTED]`: Paid tiers & BYOK disable model *training* on supported providers (e.g., Gemini Paid), **not** automatic Zero Data Retention (`ZDR`), which requires verified provider/account policy (e.g., OpenRouter ZDR routing or Groq no-train defaults). |
| `"tests/m06-* complete M06 evidence"` | `[VERIFIED MISSING]`: `tests/m06-*` files do not exist on disk (`[BLOCKED]` for historical M06 suite verification). |
| `"Invariant 17 / Brain isolation enforced"` | `[PROPOSED REQUIREMENT, NOT VERIFIED IMPLEMENTATION]`: Code still has `USE_NOTION_BRAIN_LEARNING = true` active in `AgentIntegrationService.ts:315` and `NotionBrainDestination` active in `ExecutionIntegrationService.ts:43`. |
| `"UI redesign + real web tools deferred to P04"` | `[CORRECTED IN ROADMAP]`: P01 is strictly Security (`P01-A`) & Reliability (`P01-B`) with zero large UI redesign; Model Gateway + MCP + Web Search/Fetch move to `P02`; Chat-first UI + Artifacts move to `P03`. |

---

## 6. Architecture Decision Records (`[PROPOSED]` — Pending User Approval)

All P00 ADRs remain **`Proposed`** until explicitly approved:

1. **ADR-P00-001 (`[Proposed]`) — Chat-First Transition**: Preserve M01–M06 `src/agent/` core; demote IDE-centric primary navigation during `P03` while preserving coding, terminal, filesystem, Git, and workspace execution as internal agent capabilities.
2. **ADR-P00-002 (`[Proposed]`) — Mandatory Developer Brain Isolation (Invariant 17)**: Separate Notion/local `docs/brain/` developer memory from user runtime memory and execution reflections (`USE_NOTION_BRAIN_LEARNING=false` in user runtime; zero user transcripts/tool runs to Notion). Preserve Brain tooling for developer-only workflows.
3. **ADR-P00-003 (`[Proposed]`) — Fail-Closed Cloud Sandbox Isolation (E2B Initial POC)**: Remove all host `child_process`/`os.tmpdir()`/`fs.existsSync` fallbacks. **E2B is an initial candidate requiring a POC** (alongside alternatives such as Daytona or Modal) behind an existing/minimal `SandboxProvider` boundary — no vendor lock-in.
4. **ADR-P00-004 (`[Proposed]`) — Supabase & Vercel Control Plane Consolidation**: Retain React + Vite + Node.js/Express on Vercel control plane for request-bound endpoints; adopt **Supabase PostgreSQL** (`pgvector` + Storage when needed, `pgmq`/durable queue in `P04`). **Evaluate Supabase Auth migration separately** from Supabase DB — preserve and harden existing JWT/OAuth auth if lower risk. Do not promise indefinite execution in serverless functions or introduce paid dedicated workers until duration/reliability requires them.
5. **ADR-P00-005 (`[Proposed]`) — Model Intelligence, Free-First & Privacy Routing**: Provider-agnostic `ModelProvider` + native/OpenAI-compatible tool-calling adapters, capability verification, budget tracking, privacy-aware eligibility (no silent private-data fallback, no blind retries of non-idempotent external actions), and `usageMetadata` logging.
6. **ADR-P00-006 (`[Proposed]`) — Universal MCP Integration**: Official `@modelcontextprotocol/sdk` with `StreamableHTTPClientTransport` + OAuth per spec/capabilities, wired strictly as a `ToolProvider` inside `ExecutionPipeline` (preserving Invariant 13).

---

## 7. Reconciled Technology Stack (`[VERIFIED CURRENT]` vs `[PROPOSED TARGET]`)

*Pricing, quotas, and privacy terms rechecked against official sources on `2026-12-14` (`[Time-sensitive operational knowledge, not permanent architectural guarantees]`):*
- **Verified Current Stack**: React `19.0.1`, TypeScript `~5.8.2` strict, Vite `6.2.3`, Tailwind CSS `v4.1.14`, Express `4.21.2`, Drizzle ORM `0.45.2` + `pg` `8.20.0`, `@google/genai` `1.29.0`, `openai` `6.49.0`, `@e2b/code-interpreter` `2.5.0`, `jose` `6.2.8`, `bcryptjs` `3.0.3`, `vercel.json`.
- **Proposed Target Direction (`P01`–`P08`)**:
  - TypeScript-first SPA + Express control plane on **Vercel** + **Python-assisted isolated sandbox execution** (initial POC: **E2B** `$100` one-time Hobby credit, `$0.000014/vCPU-s + $0.0000045/GiB-s`, 1h Hobby max runtime; alternatives: Daytona/Modal).
  - **Supabase PostgreSQL** (Free plan: 500 MB DB, pauses after 7 days inactivity; Pro $25/mo removes auto-pause; `pgvector` included; Storage + `pgmq`/`pg_cron` when needed in `P03`/`P04`/`P07`).
  - **Existing ORM (`drizzle-orm`) + Existing SSE streaming + Existing test infra (`tsx` / Node `assert`)**.
  - **Inference Privacy/Free-Tier Caveats (`[Verified: 2026-12-14]`)**:
    - *Gemini API*: Free tier may be used for Google product/model training & human review (outside EEA/UK/CH); Paid tier excludes training but retains abuse/debugging logs temporarily (`!= ZDR`).
    - *OpenRouter*: `:free` models capped at 20 RPM / 50 RPD (1,000 RPD after $10 lifetime credits); prompts/completions not logged by default; ZDR/privacy filters block retaining providers; BYOK fee/tier structures subject to current OpenRouter terms.
  - **Dependency Discipline**: **Do NOT install** TanStack Query, Zustand, shadcn/ui, Zod, Vitest, Redis, or PGMQ preemptively; evaluate existing codebase capabilities first and add packages only in the milestone with verified need.
  - **Target New Packages (Deferred until justified milestone)**: `@modelcontextprotocol/sdk` (`P02`), Python document/data packages inside sandbox image (`PyMuPDF`, `openpyxl`, `python-docx`, `python-pptx` in `P03`).

---

## 8. Corrected P00–P08 Roadmap (`[PROPOSED]` — Reconciled with P00.2 Frontend & Streaming Addendum)

| Phase | Scope & Deliverables | Dependency / Guardrail |
|---|---|---|
| **P00** *(Active)* | Product Transition, Audit Corrections, P00.2 Frontend & Streaming Addendum, & Architecture Approval Gate | Stop at gate before coding |
| **P01-A** *(Next — Priority 1)* | **Security Remediation**: Client secret removal + `GEMINI_API_KEY` rotation advisory, credential isolation, JWT/RBAC auth, resource ownership, SSRF guard, fail-closed sandbox isolation, Developer Brain isolation, security regression tests | Highest priority; zero large UI redesign |
| **P01-B** *(Next)* | **Reliability Foundation**: Durable canonical sessions, essential message/activity/execution persistence, safe SSE reconnect & `after_seq` deduplication, cross-instance cancellation, controlled failure handling, minimal checkpoint recovery, execution/resource limits | Verified against real PostgreSQL test DB |
| **P01-C** *(Next)* | **Frontend Engineering Foundation**: Modular boundaries, centralized `apiClient`, shared auth/error handling, canonical frontend session identity, unified SSE ingestion boundary, section error boundaries, subscription lifecycle cleanup, lazy loading heavy legacy IDE features/SDKs, bundle budgets, consolidated `@theme` design tokens, responsive layout foundation, frontend security regression tests (SVG/XSS sanitization) | **Zero visual redesign in P01**; strictly coordinates contracts with `P01-A` & `P01-B` |
| **P02-A / P02-B** | **Model Gateway & Universal Tool Execution**: Repair/extend `llmService.ts` adapters, native & OpenAI-compatible tool calling, model capability registry, basic quota/budget tracking, privacy-aware routing, controlled fallback, official `@modelcontextprotocol/sdk` client + >=1 remote MCP provider, real `web_search`/`web_fetch`, tool permissions/validation, minimal Skills Registry (progressive loading), E2E tool verification | Prerequisite before rich agent workflows |
| **P02-C** | **Advanced Unified Streaming Engine**: End-to-end provider stream adapters (`text.delta`, `tool_call.args_delta`, parallel calls, structured output, usage/finish/cancel, safe reasoning summaries), versioned `BaseStreamEvent v1` protocol (`transient` vs `durable`), React batched stream reducer (`rAF`/32–50ms), UTF-8 SSE decoding, session-switch isolation, reconnect/replay/dedup, backpressure/ring buffers, instrumented TTFT/FPS telemetry, `Streamdown` / `Shiki Worker` POC | Single authoritative `AgentRuntime` — no duplicate event bus |
| **P03-A** | **Chat-First UI/UX Upgrade**: Chat-first shell (`ChatWindow` primary surface), demote `WorkspaceTab`/`CodeEditor`/`WorkspaceTerminal` to lazy inspector drawer, responsive mobile/desktop navigation, WCAG AA keyboard/focus/live-region support | Depends on `P01-C` foundation & `P02-C` stream engine |
| **P03-B** | **Unified Content Renderer**: Typed `ContentBlock` union (`markdown`, `code`, `math`, `table`, `chart`, `mermaid`, `image`, `tool_call`, `tool_result`, `approval`, `activity`, `terminal`, `task_progress`, `artifact`, `doc_preview`, `interactive_widget`), strict HTML/SVG non-execution + DOMPurify + KaTeX `trust: false` + Mermaid `strict` + sandboxed preview iframe, memoized completed blocks + virtualized list (`React Virtuoso`) + Shiki Worker | Zero arbitrary HTML/JS execution in trusted app origin |
| **P03-C** | **Functional Agent MVP & Artifacts**: Inline tool cards, interactive approval flows, file attachments, isolated doc/data processing, artifact generation/preview/download (`Supabase Storage`), research with citations, doc/data analysis, chat coding assistance, basic persistent user/project context | Deliver complete E2E workflows cleanly |
| **P04** | **Durable Background Execution**: Durable job queue (`pgmq` or equivalent), worker execution, persistent task lifecycle, checkpoint & resume, retry policies, leases & recovery, idempotency, replayable execution events, background cancellation, long-running tasks | Extends P01 persistence & cancellation |
| **P05** | **Advanced Memory & Skills Intelligence**: Persistent personal/project memory, hybrid retrieval, `pgvector` HNSW optimization where justified, experience learning, governed knowledge promotion, consolidation/lifecycle, procedural memory, advanced skills reuse, context budgeting/compression, memory inspection/correction | Enforced per-user RLS |
| **P06** | **Browser & External Connectors**: OAuth connectors (GitHub, Google Drive, Notion, Gmail where appropriate), managed browser execution (Playwright), browser permissions & isolation | Prefer APIs & MCP over browser automation |
| **P07** | **Automation & Autonomy**: Scheduled tasks, event-triggered workflows, proactive work, durable autonomous execution, approval policies, failure recovery, user-configurable limits | Requires P04 durability & P06 connectors |
| **P08** | **Public Readiness & Advanced Optimization**: Production hardening, scalability, multi-tenant verification, per-user quotas, billing if required, small-model harness optimization, model evals, multi-agent experiments only when justified | Cross-cutting security starts in P01, never deferred here |

*(Historical `M01`–`M06` baseline is preserved; `M07`–`M20` IDE-centric plan is superseded without discarding `src/agent/`.)*

---

## 9. Detailed `P01-A` & `P01-B` Implementation Plans (`[PROPOSED]`)

### Immediate Public Deployment Containment Recommendations (If Publicly Deployed)
1. **Rotate `GEMINI_API_KEY`** immediately (confirmed literal in generated `dist/assets/index-Dh5C2ptq.js`).
2. **Disable or firewall** `/api/proxy`, `/api/execute`, and local workspace command/file routes (`/api/workspace/*`) until P01-A ships.
3. **Disable `USE_NOTION_BRAIN_LEARNING`** in env/deploy config or revoke `NOTION_PAT` from public web runtime env so user sessions cannot read/write Developer Brain.
*(Do not perform live deployment mutations or credential rotations without explicit user authorization.)*

---

### `P01-A-01`: Client-Side Secret Removal & Build Sanitization
- **Task Identifier**: `P01-A-01`
- **Confirmed Problem**: `GEMINI_API_KEY` literal is embedded into built browser bundle `dist/assets/index-Dh5C2ptq.js`, and client retains `@google/genai` SDK imports (`checkKey()` + dead code).
- **Source Evidence**: `vite.config.ts:10-12`, `src/client/services/geminiService.ts:6, 290-398, 496, 641-1623`, `src/client/pages/DevEngine.tsx:99`, redacted bundle scan (`keyLiteralCount: 1`).
- **Root Cause**: Vite `define` maps `env.GEMINI_API_KEY` into client code referenced by `GeminiService.getAI()`, and client-side `checkKey` instantiates `GoogleGenAI` directly.
- **Proposed Remediation**: Remove `define: { 'process.env.GEMINI_API_KEY': ... }` from `vite.config.ts`; move API key validation to `POST /api/keys/validate` server route; delete dead lines `641-1623` & `@google/genai` imports from `geminiService.ts` and `DevEngine.tsx`.
- **Affected Files & Modules**: `vite.config.ts`, `src/client/services/geminiService.ts`, `src/client/pages/DevEngine.tsx`, `src/server/controllers/UserController.ts` (or `ModelController.ts`).
- **Existing Reusable Capabilities**: `POST /api/chat` proxy + server `LLMService.getClient()`.
- **Dependencies**: None.
- **Database Impact**: None.
- **Migration & Compatibility**: Minimal UI change for `checkKey()` only (preserving existing Settings key validation UX).
- **Feature Flag Strategy**: Not needed (unconditional security fix).
- **Rollback Strategy**: Restore server route fallback only; never restore Vite `define` key injection.
- **Security Regression Tests**: Build `dist/` with dummy `GEMINI_API_KEY=SENTINEL_TEST_KEY` and fail CI if sentinel or `GoogleGenAI` appears in `dist/assets/*.js`.
- **Acceptance Criteria**: Zero occurrences of `GEMINI_API_KEY` or `@google/genai` client bundle code in `dist/assets/*.js`; settings key check works via server endpoint.
- **Definition of Done**: `npm run lint`, `npm run build`, and bundle sentinel test pass; key rotation advisory delivered to owner.
- **Required Credentials / Test Environments**: Local Node + Vite build with dummy env value.
- **Estimated Relative Complexity**: Low.

---

### `P01-A-02`: Fail-Closed Cloud Sandbox Execution & Host FS Isolation
- **Task Identifier**: `P01-A-02`
- **Confirmed Problem**: User-controlled code, commands, and workspace paths execute on the host OS (`os.tmpdir()`, `child_process.exec`, `spawn('bash')`, host `fs.*`) or leak code to unauthenticated `ce.judge0.com`.
- **Source Evidence**: `ToolExecutionAdapter.ts:14-17, 117-297, 386-910+`, `E2BWorkspace.ts:161-200, 596-936`, `ChangeSetService.ts:286-302, 419-435, 556-578`, `ChatController.ts:103-135, 797-835`.
- **Root Cause**: Unconditional host execution paths (`local` first in `execute_code`), `isLocalPath()` branching, silent `isRemoteDisabled` fallback in `E2BWorkspace`, and unconsented Judge0 fallback.
- **Proposed Remediation**: Delete all host `child_process`, `os.tmpdir()`, and host `fs.*` execution fallbacks in `ToolExecutionAdapter`, `E2BWorkspace`, and `ChangeSetService`; disable silent Judge0 redirect; wrap `WorkspaceProvider` / `SandboxProvider` strictly fail-closed (`SANDBOX_UNAVAILABLE` structured error when key missing or sandbox fails). Validate workspace IDs against strict pattern (`/^[a-zA-Z0-9_-]+$/`).
- **Affected Files & Modules**: `ToolExecutionAdapter.ts`, `E2BWorkspace.ts`, `ChangeSetService.ts`, `ChatController.ts`, `src/agent/workspace/` (contracts).
- **Existing Reusable Capabilities**: `WorkspaceProvider` interface in `src/agent/workspace/`, `ExecutionPipeline`, `PermissionValidator`.
- **Dependencies**: None for fail-closed guard; `E2B_API_KEY` only for live E2B POC verification.
- **Database Impact**: None directly (ChangeSet DB storage handled in `P01-B`).
- **Migration & Compatibility**: Local dev shell tools require configuring a sandbox key (`E2B_API_KEY`) or explicit dev-only isolated container; controlled error surfaced to user otherwise.
- **Feature Flag Strategy**: None for fail-closed guard (non-negotiable security boundary); `SANDBOX_PROVIDER` config selects E2B POC vs future provider.
- **Rollback Strategy**: Disable execution tools globally via feature flag (`USE_EXECUTION_TOOLS=false`) rather than restoring host RCE.
- **Security Regression Tests**: Attempt `isLocalPath('/etc/passwd')`, `execute_code('python', ...)` with unset `E2B_API_KEY`, `ChangeSetService` with existing host temp path, and sandbox `create()` failure → all must fail closed with zero host process spawn or FS read/write.
- **Acceptance Criteria**: Zero `child_process` or host FS accesses reachable from user tool/workspace endpoints.
- **Definition of Done**: Unit/negative sandbox isolation tests pass without `E2B_API_KEY`; live E2B smoke test passes when `E2B_API_KEY` provided.
- **Required Credentials / Test Environments**: Local Node mocks for fail-closed suite; `E2B_API_KEY` for integration POC.
- **Estimated Relative Complexity**: High.

---

### `P01-A-03`: Authentication, RBAC, OAuth State/PKCE & SSRF Protection
- **Task Identifier**: `P01-A-03`
- **Confirmed Problem**: Spoofable user headers, `default_user` fallbacks, unauthenticated `/api/models/*` mutations, unauthenticated SSE with `ACAO: *`, open SSRF `/api/proxy`, query-string `?token=`, wildcard `postMessage(..., '*')`, missing OAuth `state`, `githubToken` returned on `/auth/me`, and hardcoded admin email.
- **Source Evidence**: `AdminController.ts:17-56, 69-134`, `AuthController.ts:25, 56, 100, 150, 166, 174-501`, `ModelController.ts:192-269`, `WorkspaceController.ts:14-32, 509, 530, 567, 584, 606`, `AgentSessionController.ts:10-38, 344-378`, `KnowledgeController.ts:347+`, `SettingsModal.tsx:28`, `KnowledgeView.tsx:155`.
- **Root Cause**: Per-controller ad-hoc auth parsing (`resolveUserId`) instead of centralized JWT middleware, permissive dev fallbacks, and unvalidated proxy/OAuth helpers.
- **Proposed Remediation**:
  1. Introduce centralized Express `requireAuth` and `requireAdmin` middleware verifying JWT (`JWT_SECRET` required in production, no fallback literal); reject spoofed `x-workspace-user-id`/`x-session-user-id` and `default_user` bypasses.
  2. Lock down or remove `/api/proxy` (`requireAdmin` + strict HTTPS allowlist + DNS/IP check blocking RFC1918/loopback/link-local/`169.254.169.254` + `redirect: 'manual'`). Remove `?token=` query auth on `/admin/logs`.
  3. Add `requireAuth` + `requireAdmin` to `ModelController` mutating routes (`POST /models/refresh`, `/custom`, `/release-notice`, `/description`).
  4. Require auth + session ownership on `GET /api/agent/session/:id/events` and all `/workspace/*` routes; replace `Access-Control-Allow-Origin: *` with configured origin.
  5. Add HMAC/signed OAuth `state` + PKCE (`S256`) in `AuthController`, use strict `APP_URL` `targetOrigin` in `postMessage`, stop returning raw `githubToken` in `/auth/me`, remove hardcoded `'nguyensihuynsh711@gmail.com'` RBAC checks (seed admin role via DB migration script only).
- **Affected Files & Modules**: New `src/server/middleware/auth.ts`, `AdminController.ts`, `AuthController.ts`, `ModelController.ts`, `WorkspaceController.ts`, `AgentSessionController.ts`, `KnowledgeController.ts`, `SettingsModal.tsx`, `KnowledgeView.tsx`.
- **Existing Reusable Capabilities**: `jose` JWT verification, `users.role` column, existing `AuthController` password/OAuth flows (ADR-P00-004 keeps existing auth if cleanly repairable).
- **Dependencies**: None (`P01-A-04` complements ownership/key isolation).
- **Database Impact**: None for middleware; optional one-time admin seed verification.
- **Migration & Compatibility**: Existing browser clients must send valid Bearer tokens (SSE `EventSource` either uses `fetch`-based SSE with `Authorization` header or short-lived single-use SSE ticket instead of long-lived URL token).
- **Feature Flag Strategy**: None (hard security enforcement).
- **Rollback Strategy**: Route-level revert to `403` maintenance lock if an endpoint regresses (never restore spoofable headers or open proxy).
- **Security Regression Tests**: Test unauthenticated requests to all mutating/SSE/workspace routes (`401`), non-admin to `/models/*` & `/admin/logs` (`403`), cross-user session/workspace/message rating access (`403`/`404`), SSRF to `http://169.254.169.254` & `http://127.0.0.1` & redirect-to-localhost (`400`/`403`), OAuth callback with missing/forged `state` (`400`).
- **Acceptance Criteria**: 100% protected endpoints enforce JWT + RBAC/ownership; zero spoofable headers; `/api/proxy` closed/locked.
- **Definition of Done**: All Auth/RBAC/SSRF negative tests pass; `tsc --noEmit` & `npm run build` pass.
- **Required Credentials / Test Environments**: Local Express test harness (`supertest` or Node `fetch` against test app).
- **Estimated Relative Complexity**: High.

---

### `P01-A-04`: Credential Isolation, Key Encryption & Tenant RLS Ownership
- **Task Identifier**: `P01-A-04`
- **Confirmed Problem**: Cross-user & admin API key fallback; weak AES-256-CBC encryption using `JWT_SECRET` or hardcoded dev string + plaintext fallback; `AgentSessionService`/`ConversationMessageService` assign fallback sessions to `anyUser`; missing `userId`/RLS on `experienceRecords`, `apiKeys`, `customSkills`, `userPreferences`, `knowledgeNodes`, `knowledgeProposals`, and `messages` UPDATE.
- **Source Evidence**: `utils.ts:54-107, 181`, `encryption.ts:3-54`, `AgentSessionService.ts:133, 361-370, 1025-1051`, `ConversationMessageService.ts:438-458`, `ChatController.ts:1254-1280`, `schema.ts:129-227`.
- **Root Cause**: Shared convenience fallback lookups (`select().from(apiKeys)`, `select().from(users).limit(1)`), reused `JWT_SECRET` for key encryption, and incomplete Drizzle RLS migrations.
- **Proposed Remediation**:
  1. Remove cross-user & admin key lookup from `resolveGoogleApiKey` & `resolveFallbackGoogleApiKey` (`utils.ts`); strictly separate User BYOK key lookup (`WHERE userId = caller`) vs explicit App Shared Env fallback (governed by quota policy).
  2. Upgrade `encryption.ts` to **AES-256-GCM** with authenticated tag verification using dedicated required `ENCRYPTION_MASTER_KEY` (versioned prefix `gcm1::`, explicit re-encrypt helper for legacy rows, zero hardcoded dev fallback in production, throw on decrypt error instead of returning raw ciphertext).
  3. Remove `select().from(users).limit(1)` from `AgentSessionService` & `ConversationMessageService`; require authenticated `userId`; enforce `userId` filter in `findSessionByWorkspace` and `PUT /messages/:id/rating`.
  4. Add SQL migration: `experienceRecords.userId` + RLS on `apiKeys`, `customSkills`, `userPreferences`, `experienceRecords`, `messages` (`UPDATE`), and tighten `knowledgeNodes`/`knowledgeProposals` (`userId` ownership or explicit public shared catalog flag).
- **Affected Files & Modules**: `src/server/controllers/utils.ts`, `src/server/lib/encryption.ts`, `AgentSessionService.ts`, `ConversationMessageService.ts`, `ChatController.ts`, `src/server/db/schema.ts`, new `drizzle/0004_*.sql`.
- **Existing Reusable Capabilities**: `txWithUser` helper in `utils.ts`, Drizzle `pgPolicy`, existing `drizzle/` migration runner.
- **Dependencies**: `P01-A-03` (authenticated `userId`), test PostgreSQL (`DATABASE_URL`) for RLS migration verification.
- **Database Impact**: Schema addition (`experienceRecords.user_id`) + RLS policies (`drizzle/0004_*.sql`).
- **Migration & Compatibility**: Legacy `enc::` CBC keys remain readable only during a bounded migration path when legacy secret is explicitly supplied, auto-re-encrypting or prompting re-entry; unauthenticated/corrupt keys fail closed.
- **Feature Flag Strategy**: None (security fix).
- **Rollback Strategy**: Forward-fix migration; keep DB backup snapshot prior to applying RLS migration.
- **Security Regression Tests**: User A with no BYOK key cannot consume User B's or Admin's key; malformed ciphertext throws rather than returning plaintext; RLS SQL test verifies User A `txWithUser` sees 0 rows of User B's `apiKeys`/`experienceRecords`/`sessions`.
- **Acceptance Criteria**: Zero cross-tenant key/session/memory reads or writes; AES-256-GCM authenticated encryption enforced.
- **Definition of Done**: Migration applies cleanly to test Postgres; RLS & credential isolation tests pass.
- **Required Credentials / Test Environments**: Test PostgreSQL (`DATABASE_URL`) for SQL/RLS checks; unit test for crypto/key resolution.
- **Estimated Relative Complexity**: High.

---

### `P01-A-05`: Developer Brain Isolation (Invariant 17 Enforcement)
- **Task Identifier**: `P01-A-05`
- **Confirmed Problem**: End-user chat prompts inject Notion Developer Brain records, and user runs attempt to promote/audit into Notion Developer Brain databases.
- **Source Evidence**: `AgentFeatureFlags.ts:10`, `AgentIntegrationService.ts:314-321`, `ExecutionIntegrationService.ts:43-49, 196-207, 276-295`, `BrainIntegrationBridge.ts`, `NotionBrainDestination.ts`.
- **Root Cause**: Developer-only Brain hooks share the same default feature flags (`USE_NOTION_BRAIN_LEARNING = true`) and `DefaultPromotionService` wiring as user runtime chat requests.
- **Proposed Remediation**:
  1. Set `USE_NOTION_BRAIN_LEARNING: false` default for runtime and enforce hard guard: user-facing chat/agent runtime NEVER calls `BrainIntegrationBridge` or `NotionBrainDestination`.
  2. Route user runtime promotion strictly to per-user PostgreSQL runtime destination (stub/noop in P01 until `P05` Memory Governance), preserving `NotionBrainService`/`NotionBrainProvider`/`docs/brain/` solely for explicit offline developer scripts/CLI.
- **Affected Files & Modules**: `AgentFeatureFlags.ts`, `AgentIntegrationService.ts`, `ExecutionIntegrationService.ts`, `BrainIntegrationBridge.ts`.
- **Existing Reusable Capabilities**: `NotionBrainService` (preserved for dev scripts), `DurableBrainDestination` interface in `src/agent/promotion/PromotionTypes.ts` (swap destination without modifying `src/agent/` core!).
- **Dependencies**: None.
- **Database Impact**: None.
- **Migration & Compatibility**: Dev scripts (`test_*brain*.cjs`) continue working independently.
- **Feature Flag Strategy**: Runtime completely decoupled regardless of env `NOTION_PAT`; explicit `DEV_BRAIN_ONLY` context guard for dev CLI.
- **Rollback Strategy**: Runtime Brain hook remains permanently disabled; developer tools untouched.
- **Security Regression Tests**: Configure mock `NOTION_PAT` + run `AgentIntegrationService` & `ExecutionIntegrationService` with test user prompt → assert 0 calls to Notion API (`readContextForTask`, `writeCandidateLearning`, `recordAuditLog`) and zero Brain text in system prompt.
- **Acceptance Criteria**: Zero runtime reads/writes to Developer Brain during user requests; dev Brain scripts still pass.
- **Definition of Done**: Automated runtime isolation test passes + `test_validate_brain.cjs` continues passing.
- **Required Credentials / Test Environments**: Local Node mock test (`NOTION_PAT` mocked).
- **Estimated Relative Complexity**: Low.

---

### `P01-B-01`: Durable Canonical Sessions, Messages, Activities & Executions
- **Task Identifier**: `P01-B-01`
- **Confirmed Problem**: `AgentSessionService` silently falls back to in-memory `Map` and returns `null` when DB fails; `PUT /user/state` deletes & reinserts sessions (dropping `AgentSession` columns/cascading messages); `ChangeSetService` & `activeExecutions` have no DB backing; `agentActivityPersistence.test.ts` Test 7 fails without DB.
- **Source Evidence**: `AgentSessionService.ts:36, 941-1097`, `ConversationMessageService.ts:123, 284-382`, `UserController.ts:134-164`, `ChangeSetService.ts:36-41`, `AgentIntegrationService.ts:145`, `agentActivityPersistence.test.ts:183-193`.
- **Root Cause**: Serverless-incompatible process-local fallback Maps + destructive bulk replace in `PUT /user/state`.
- **Proposed Remediation**:
  1. Require DB persistence for canonical sessions/messages/executions in production (`fail explicitly` on DB outage in strict mode rather than silently returning `null` or creating orphan in-memory sessions).
  2. Replace destructive `delete(sessions)` in `UserController.ts:136` with idempotent scoped upserts preserving `workspaceId`, `executionId`, `goalId`, `planId`, `activeModel`, `status`, `metadata`.
  3. Persist minimal `execution_runs` (`executionId`, `sessionId`, `userId`, `status`, `cancelRequested`, `checkpoint`, `updatedAt`) and `change_sets` state in Postgres so cross-instance state survives restarts.
- **Affected Files & Modules**: `AgentSessionService.ts`, `ConversationMessageService.ts`, `UserController.ts`, `ChangeSetService.ts`, `AgentIntegrationService.ts`, `schema.ts`, `drizzle/0004_*.sql`.
- **Existing Reusable Capabilities**: `AgentSession`, `sessions` & `messages` tables, `ConversationMessageService.saveMessage` upsert logic.
- **Dependencies**: `P01-A-04` (ownership & RLS), `DATABASE_URL` test DB.
- **Database Impact**: Add `execution_runs` & `change_sets` (or JSONB persisted column) + `agent_events` (`P01-B-02`).
- **Migration & Compatibility**: Additive schema migration; existing `sessions`/`messages` rows preserved.
- **Feature Flag Strategy**: `REQUIRE_DURABLE_PERSISTENCE` (default `true` in production; unit tests can pass explicit in-memory repository injection instead of silent fallback).
- **Rollback Strategy**: Additive tables can be ignored cleanly; keep `UserController` upsert fix.
- **Security/Reliability Regression Tests**: Separate unit tests (mock repo) from DB integration tests (`agentActivityPersistence.test.ts` Test 7–18 passing against real test Postgres); verify `PUT /user/state` does not wipe agent session metadata or messages.
- **Acceptance Criteria**: Cross-instance `new AgentSessionService().loadSession()` restores session, activities, executions, and messages from DB; Test 7–18 pass.
- **Definition of Done**: DB persistence integration suite passes cleanly against test PostgreSQL.
- **Required Credentials / Test Environments**: Dedicated test PostgreSQL (`DATABASE_URL`).
- **Estimated Relative Complexity**: High.

---

### `P01-B-02`: Safe SSE Reconnect, Cancellation, Minimal Checkpoints & Resource Limits
- **Task Identifier**: `P01-B-02`
- **Confirmed Problem**: SSE streams rely on in-memory `EventEmitter` with no sequence cursor (`after_seq`) or DB replay; `stopExecution` checks only process-local `activeExecutions` `Map`; reflection arrays grow unbounded; Vercel timeouts / tool loops lack controlled failure & minimal checkpoint bounds.
- **Source Evidence**: `AgentSessionService.ts:37, 420-460, 529-549`, `AgentIntegrationService.ts:150-202, 571`, `ExecutionIntegrationService.ts:36-37`, `AgentSessionController.ts:344-378`.
- **Root Cause**: Live event stream & cancellation state live only in Node heap memory.
- **Proposed Remediation**:
  1. Persist essential lifecycle/tool/terminal SSE events in `agent_events (session_id, execution_id, seq, type, payload, created_at)` and support `Last-Event-ID` / `?after_seq=` deterministic replay + deduplication.
  2. Check durable `execution_runs.cancel_requested` inside `AgentIntegrationService` loop (`:571`) and `PlanExecutionService` step boundaries so cancellation works across instances; emit terminal `cancelled` event cleanly.
  3. Persist minimal checkpoint snapshot before destructive/multi-step transitions using existing `CheckpointStore`/`Restore` contracts (`src/agent/checkpoint/`); enforce max tool loops (`<=10`), per-request execution timeout budget (fitting Vercel Fluid Compute ceiling), max payload/stdout size caps, and bound/remove static `reflectionLogs`/`learningLogs` arrays.
  4. Return structured user-visible SSE error frames on unhandled exceptions (never hang stream open).
- **Affected Files & Modules**: `AgentSessionService.ts`, `AgentSessionController.ts`, `AgentIntegrationService.ts`, `ExecutionIntegrationService.ts`, `PlanExecutionService.ts`, `src/server/services/` (new DB checkpoint/event store adapters).
- **Existing Reusable Capabilities**: `CheckpointStore`, `Restore`, `AgentSession` stable ID deduplication, `AgentSessionService.cancelSession()`.
- **Dependencies**: `P01-B-01`, `P01-A-03` (authenticated SSE).
- **Database Impact**: `agent_events` & `execution_checkpoints` tables (with TTL retention cleanup policy).
- **Migration & Compatibility**: Clients without `after_seq` receive snapshot + tail cleanly; clients passing `after_seq` deduplicate without duplicate cards.
- **Feature Flag Strategy**: `ENABLE_DB_SSE_REPLAY` flag during rollout.
- **Rollback Strategy**: Toggle replay query off to fall back to snapshot hydration on reconnect while preserving DB cancellation check.
- **Security/Reliability Regression Tests**: Disconnect SSE mid-run and reconnect with `after_seq` → exact missed events delivered once, zero duplicates; trigger `/cancel` against instance B while loop runs on instance A → loop aborts cleanly and persists `PAUSED`/`CANCELLED` checkpoint; simulated model/sandbox error closes SSE with structured error frame.
- **Acceptance Criteria**: Reconnect deduplicates 100% of events; cross-instance cancellation halts within 1 step; unbounded static arrays removed.
- **Definition of Done**: Automated SSE replay, cancellation, timeout/limit, and checkpoint recovery integration tests pass against test DB.
- **Required Credentials / Test Environments**: Dedicated test PostgreSQL (`DATABASE_URL`).
- **Estimated Relative Complexity**: High.

---

### P01 Security & Reliability Regression Test Matrix (`[PROPOSED — Implement in P01, Do Not Execute Pre-Fix]`)

| Test ID | Target Risk / Requirement | Test Scenario & Negative Assertion | Environment Needed | Milestone |
|---|---|---|---|---|
| **SEC-01** | Client Secret Exposure (`P01-A-01`) | Build `dist/` with sentinel `GEMINI_API_KEY`; scan all `dist/assets/*.js` & `.map` → `0` occurrences of sentinel or `@google/genai` | Local Vite build | `P01-A` |
| **SEC-02** | Host RCE / FS Isolation (`P01-A-02`) | Call `execute_code`, `run_command`, `view_file`, `edit_file`, `ChangeSetService.applyChangeSet` with local path (`/etc/passwd`, `./package.json`) and unset/failing `E2B_API_KEY` → fail closed (`SANDBOX_UNAVAILABLE`), `0` host `child_process` or `fs` calls | Node unit + spy mocks | `P01-A` |
| **SEC-03** | Unauth & RBAC Enforcement (`P01-A-03`) | Unauthenticated requests to `/api/models/*`, `/api/workspace/*`, `/api/agent/session/:id/events`, `/api/proxy`, `/api/admin/logs` → `401`; guest/regular user JWT on `/api/admin/*` or `/api/models/*` → `403` | Express HTTP harness | `P01-A` |
| **SEC-04** | Header Spoofing & Ownership (`P01-A-03`) | Request `/api/workspace/*` or `/api/agent/session/:id` or `PUT /api/messages/:id/rating` as User B with User A's ID + spoofed `x-session-user-id: <UserA>` → `403`/`404` | Express + test DB | `P01-A` |
| **SEC-05** | SSRF Blocking (`P01-A-03`) | Attempt outbound proxy/fetch to `http://169.254.169.254/latest/meta-data/`, `http://127.0.0.1:3000`, `http://[::1]`, and HTTP 302 redirect to loopback → rejected (`400`/`403`) | Express + mock target | `P01-A` |
| **SEC-06** | OAuth CSRF & Token Leak (`P01-A-03`) | Hit `/auth/github/callback` & `/auth/google/callback` missing/invalid `state` → `400`; inspect HTML `postMessage` uses exact `APP_URL` origin (not `'*'`); `/auth/me` omits `githubToken` | Express HTTP harness | `P01-A` |
| **SEC-07** | BYOK Isolation & Crypto (`P01-A-04`) | User A (no key) invokes key resolution while Admin & User B have DB keys → User A cannot borrow Admin/User B key; corrupt `gcm1::` ciphertext throws error (no plaintext fallback); RLS blocks cross-tenant reads | Test Postgres (`DATABASE_URL`) | `P01-A` |
| **SEC-08** | Dev Brain Isolation (`P01-A-05`) | Run chat & tool execution with `NOTION_PAT` present → `0` calls to `NotionBrainProvider` & zero Brain text in system prompt | Node unit + mock Notion | `P01-A` |
| **REL-01** | Durable Reload (`P01-B-01`) | Run `agentActivityPersistence.test.ts` (Tests 7–18) against Postgres + `PUT /user/state` sync → session, activities, executions & messages survive reload without metadata wipe | Test Postgres (`DATABASE_URL`) | `P01-B` |
| **REL-02** | SSE Replay & Cancel (`P01-B-02`) | Replay `?after_seq=N` returns only missed events (`0` duplicates); cross-instance cancel flag aborts active loop & restores clean checkpoint | Test Postgres (`DATABASE_URL`) | `P01-B` |

---

## 10. Current Verification Results (`[VERIFIED: 2026-12-14]`)

| Check Command / Target | Category | Outcome | Evidence / Limitations |
|---|---|---|---|
| `npm run lint` (`tsc --noEmit`) | Typecheck | **PASS** | 0 TypeScript errors |
| `npm run build` (`vite build && esbuild`) | Build | **PASS** | Generated `dist/` (`index-Dh5C2ptq.js` 4.32 MB), `dist/server.cjs` (809.7 KB), `api/index.js` (798.1 KB) |
| Redacted `dist/` secret scan | Security Verification | **FAIL (Confirmed Exposure)** | 61 JS assets scanned (`0` `.map`); `GEMINI_API_KEY` literal (`len=46`) & `GoogleGenAI` present in `dist/assets/index-Dh5C2ptq.js` |
| `src/agent/` vendor purity scan | Architecture Boundary | **PASS** | `0` imports of `@google/genai`, `openai`, or Anthropic SDK inside `src/agent/` |
| `npx tsx src/server/tests/agentActivityPersistence.test.ts` | Unit + Live DB Persistence | **PARTIAL FAIL (Exit 1)** | Tests 1–6 pass via in-memory `Map`; **Test 7 fails at `:188`** (`DATABASE_URL` unset → ECONNREFUSED; `loadFromDb` returns `null`) |
| `node test_validate_brain.cjs` | Read-only Notion Verification | **PASS** | All 8 Notion DBs, schemas, relations & seeded records verified via `.env` `NOTION_PAT` |
| `tests/m06-*` | Historical Integration Tests | **MISSING** | Files referenced in `docs/releases/v6.0.md` absent from disk |
| Auth/SSRF/Model/Live E2B Integration Suites | Integration / Sandbox | **NOT PRESENT / BLOCKED** | Auth/SSRF regression suites not yet written (`P01-A`); live E2B blocked (`E2B_API_KEY` unset) |

---

## 11. Notion Synchronization Status & Remaining Reconciliation Manifest

### Current Live Notion State (`[VERIFIED Read-Only: 2026-12-14]`)
- Connectivity works via `.env` `NOTION_PAT` + `db_map.json`.
- **Canonical Governance Rule**: ChatGPT handles canonical Notion governance updates. Local agent must **not** duplicate existing records, delete quarantined records, or mark `Proposed` ADRs as `Approved`.

### Remaining Notion Reconciliation Manifest (For ChatGPT Governance Pass)

| Record Name | Existing Notion URL | Current Inconsistency | Proposed Replacement / Amendment | Evidence | Proposed Status |
|---|---|---|---|---|---|
| **Project Overview** (`📌 Project Overview`) | https://app.notion.com/p/Project-Overview-3e9fb68a9070803a8501ee524cbba1d7 | Stale AI Coding Workspace / IDE positioning | Amend vision section to **Universal Personal Cloud AI Agent** (Personal-first, Public-ready; Cloud-first, Chat-first, Model-agnostic), preserving `M01–M06` baseline note | `docs/P00_PRODUCT_TRANSITION_AUDIT.md`, `P00_Product_Transition_Vision.md` | `Active` (Direction Proposed) |
| **Dashboard** (`📊 Dashboard`) | https://app.notion.com/p/Dashboard-3ebfb68a907081059a2aeb2601a56dc1 | Stale `M06` milestone baseline | Update active milestone to **P00 (Audit & Approval Gate)** and link `P00–P08` roadmap while preserving M01–M06 history | `Project State.md`, live DB query `2026-12-14` | `Active` |
| **Project State** (`🎯 Project State`) | https://app.notion.com/p/Project-State-3ebfb68a9070813fb8c9dc6e3c60d051 | States `P00` audit without snapshot provenance, `dotenv` post-audit edit log, Judge0 leakage, cross-tenant `users.limit(1)` bug, and P00.1 gate status | Append P00.1 Reconciliation Summary noting snapshot-based provenance, `dotenv/config` source edits, confirmed literal `GEMINI_API_KEY` in `dist/`, and P01-A/P01-B gate | Source audit + `npm run build` + redacted scan | `In Progress` (`Awaiting P00 Approval`) |
| **Proposed Roadmap Knowledge** (`[Proposed] P00-P08 Transition Roadmap & Capability Priorities`) | https://app.notion.com/p/Proposed-P00-P08-Transition-Roadmap-Capability-Priorities-437fb68a9070818b8840c202cbc927d2 | Earlier draft put UI redesign/Router in P01 and deferred MCP/Web tools to P04 | Replace with Section 9 roadmap: `P01-A` Security + `P01-B` Reliability (no large UI redesign), `P02` Model Gateway + MCP + Web Search/Fetch, `P03` Chat-first MVP + Artifacts, `P04` Background Execution, `P05–P08` | P00.1 Architecture Review Section 9 | `Tentative` / `Proposed` |
| **Tasks: P01** (`P01: Security Hardening...`) | https://app.notion.com/p/P01-Security-Hardening-E2B-Only-Sandbox-Chat-First-Shell-Brain-Isolation-437fb68a907081f08891cda9b976f4e7 | Includes "Chat-First Shell" in P01 title/scope | Rename/amend scope to `P01: Security Remediation (P01-A) & Reliability Foundation (P01-B)` — remove Chat-First UI shell from P01 | P00.1 Architecture Review Section 9 & 12 | `Todo` |
| **Tasks: P02–P03** (`P02-P03: Durable pgmq Queue...`) | https://app.notion.com/p/P02-P03-Durable-pgmq-Queue-Replayable-SSE-Cloud-Artifacts-Pipeline-437fb68a907081af990bfc7d50308f96 | Combines durable queue (`pgmq`) and Artifacts in P02–P03 while skipping P02 Model Gateway/MCP | Split/amend to match Section 9: `P02` Model Gateway + Universal Tool Execution (MCP + Web Search/Fetch + Minimal Skills), `P03` Functional Agent MVP + Chat-First UI + Artifacts | P00.1 Architecture Review Section 9 | `Backlog` |
| **Tasks: P04–P05** (`P04-P05: Streamable HTTP MCP...`) | https://app.notion.com/p/P04-P05-Streamable-HTTP-MCP-OAuth-2-1-Persistent-pgvector-Runtime-Memory-437fb68a907081e2bbbef71c4dca8b4a | Places MCP in P04 instead of P02, and lacks `P04` Durable Background Execution | Realign to Section 9: `P04` Durable Background Execution (`pgmq`/Workers/Checkpoints), `P05` Advanced Memory & Skills Intelligence (`pgvector` + Promotion) | P00.1 Architecture Review Section 9 | `Backlog` |
| **Tasks: P06–P08** (`P06-P08: Connectors...`) | https://app.notion.com/p/P06-P08-Connectors-pg_cron-Workflows-Multi-Tenant-RLS-Small-Model-Evals-437fb68a907081bfafaed2d4f8d009db | Merges Connectors, `pg_cron`, RLS, and Evals loosely | Align to Section 9: `P06` Browser & External Connectors, `P07` Automation & Autonomy, `P08` Public Readiness & Small-Model Optimization | P00.1 Architecture Review Section 9 | `Backlog` |
| **Tasks: P00** (`P00: Product Transition & Architecture Audit...`) | https://app.notion.com/p/P00-Product-Transition-Architecture-Audit-Notion-Synced-DB-m06-Tests-Blocked-437fb68a9070816db783e0e0fa49360c | Keep current blocker note accurate | Update summary: Notion Sync verified; awaiting Architecture Approval Gate (`DATABASE_URL` blocks live DB persistence verification) | Live Notion & test runs | `In Progress` |
| **ADR-P00-003** (`Mandatory Cloud Sandbox Isolation...`) | https://app.notion.com/p/ADR-P00-003-Mandatory-Cloud-Sandbox-Isolation-Elimination-of-Host-Fallbacks-437fb68a9070814fbfb1fce08f586fe3 | Could read as locking permanently to E2B | Clarify E2B is an **initial POC candidate** behind an abstract provider interface (evaluate Daytona/Modal where relevant) | P00.1 Section 8 (`ADR-P00-003`) | `Proposed` |
| **ADR-P00-004** (`Supabase Stack Consolidation...`) | https://app.notion.com/p/ADR-P00-004-Supabase-Stack-Consolidation-Vercel-Worker-Control-Plane-437fb68a907081e6a17cc4110e78e3ab | Bundles Auth with Supabase and implies immediate `pgmq`/workers | Clarify: keep existing Auth if repairable (evaluate Supabase Auth separately); defer dedicated paid workers/`pgmq` until duration/reliability requires them | P00.1 Section 8 (`ADR-P00-004`) | `Proposed` |
| **ADR-P00-001, 002, 005, 006** | `437fb68a...639e`, `...2af0`, `...8749`, `...2d67` | Draft wording before P00.1 caveats (e.g., ZDR caveat, no blind external retries) | Retain `Proposed`; add P00.1 guardrails (paid/BYOK != ZDR; no retries of non-idempotent actions; MCP subject to server capability) | P00.1 Section 8 | `Proposed` |
| **Tech Stack Knowledge** (`DevGenie Full Tech Stack`) | https://app.notion.com/p/DevGenie-Full-Tech-Stack-3ebfb68a90708124b0fac37f092a048f | Reflects `2026-09-29` baseline without distinguishing current vs proposed stack | Keep verified `package.json` stack intact; link P00.1 target stack proposal (`Tentative`/`Proposed`) + note free-tier limits verified `2026-12-14` | `package.json`, `search_web` `2026-12-14` | `Verified` (current) / `Proposed` (target) |
| **Audit Learning Log Entries** (`[P00 Audit]...` & `[Skill Guide]...`) | `https://app.notion.com/p/P00-Audit-Reconciled-Strategic-Product-Vision-6-Proposed-ADRs-3-Audit-Risks-2026-12-14-437fb68a907081798ca4e7700cae94a1`, `https://app.notion.com/p/Skill-Guide-Installed-find-skills-Documented-Auto-Use-Skill-Routing-2026-12-14-437fb68a907081108adfd97f2d43ec45` | `Target URL` property is `null` (`EMPTY`); `[P00 Audit]` omits snapshot provenance nuance | Populate `Target URL` with canonical Notion page URLs (e.g., Project State / Knowledge entry) and note snapshot-based provenance + P00.1 update | Direct Notion API query `2026-12-14` | `Audited` / `Created` |
| **Risk Records (3 Audit Risk Lessons)** | `437fb68a...41f1` (Brain), `437fb68a...a981` (Vite Key), `437fb68a...601f` (Host RCE) | Preserve unresolved findings; add SSRF/auth/cross-user key findings if tracked under Lessons | Keep `Status = Investigating`; update evidence with confirmed `dist/assets/index-Dh5C2ptq.js` key literal, Judge0 redirect, and `users.limit(1)` cross-tenant risk | Source audit + bundle scan | `Investigating` (Unresolved) |

---

## 12. Remaining Blockers Classified by Milestone

1. **P00 Architecture Approval Blockers**:
   - Explicit user sign-off on `ADR-P00-001` through `ADR-P00-009`, `P01-A`/`P01-B`/`P01-C` scope, `P02-C` streaming architecture, `P03-A/B/C` split, and corrected `P00–P08` roadmap.
   - *(Note: Missing `E2B_API_KEY` and Git metadata do **not** block architecture approval; audit is explicitly classified as snapshot-based.)*
2. **P01 Implementation Blockers**:
   - None for `P01-A` or `P01-C` source remediation (can begin immediately once P00 is approved).
   - Required production/staging env secrets for deployment verification: `ENCRYPTION_MASTER_KEY`, strong `JWT_SECRET`, `APP_URL`, and `DATABASE_URL`.
3. **P01 Integration Verification Blockers**:
   - **`DATABASE_URL` unset** (`[BLOCKED]`): Required to apply `drizzle/0004` RLS/schema migrations and run `agentActivityPersistence.test.ts` (Tests 7–18) + RLS isolation tests against a dedicated test PostgreSQL instance.
   - **`E2B_API_KEY` unset** (`[BLOCKED]`): Required only for live E2B sandbox integration smoke test (fail-closed negative tests run without it).
4. **Later Milestone Prerequisites (`P02`–`P08`)**:
   - External provider API keys (`OpenRouter`/`Groq`/`Cerebras`) & web search provider key (`P02`); Supabase Storage bucket (`P03-C`); durable `pgmq` worker runtime (`P04`); OAuth client apps for GitHub/Google/Notion (`P06`).

---

## 13. P00.2 Frontend & Streaming Architecture Audit (`[VERIFIED]` / `[MEASURED]`)

### 13.1 Oversized Components, Prop Drilling & Coupling (`[VERIFIED]`)
- **Codebase Scale (`[MEASURED]`)**: `33,368` lines across `86` files under `src/client/`. Largest files: `AgentPanel.tsx` (`3,529`), `useChatSessions.ts` (`1,879`), `WorkspaceTerminal.tsx` (`1,643`), `geminiService.ts` (`1,622`), `DevEngine.tsx` (`1,416`), `ChatWindow.tsx` (`1,413`), `SettingsModal.tsx` (`1,267`), `PlanningPlaygroundView.tsx` (`1,202`), `KeysView.tsx` (`1,183`), `WorkspaceTab.tsx` (`1,022`).
- **Untyped Prop Bags**: `DevEngine.tsx:1245-1308` constructs `chatProps: any` (~100+ fields); `ChatWindow.tsx:20` and `Sidebar.tsx:9` take `(props: any)`.
- **Broken Client/Server Boundaries**: `src/client/hooks/useChatSessions.ts:13` directly imports `GoalPlanningService` from `../../server/services/agentIntegration/planning/GoalPlanningService`; `WorkspaceTab.tsx:36` & `AgentPanel.tsx:70` import server types.
- **Uncontrolled Raw `fetch()` Bypasses**: `DevEngine.tsx:489-679`, `CodePreview.tsx:79`, `Login.tsx:90-223`, `SettingsModal.tsx:398`, `ModelDetailModal.tsx:88,114`, `AgentPanel.tsx:2296`, `geminiService.ts:525,1141,1190,1251`, `githubService.ts`, and `providers/*` bypass `src/client/services/apiClient.ts`.

### 13.2 Duplicated State, Sync Loops & Global Event Bus (`[VERIFIED]`)
- State is fragmented across `AuthProvider`, `SettingsProvider`, `ChatProvider`, module singletons (`transparencyLogger` & `thinkingStore` in `transparencyLogger.ts:72,104`), `localStorage` (`devgenie_planning_fixtures`), `sessionStorage` (`devgenie_agent_sess_${workspaceId}`), and 9+ ad-hoc `window.dispatchEvent` channels (`chat:new-session`, `terminal:clear-logs`, `open-workspace`, `open-agent`, `continue-in-chat`, `agent:execution-result`, `workspace:refresh`, `knowledge-interaction`, `app:notify`).
- **Destructive Auto-Save Collision**: `ChatProvider.tsx:57-68` writes sessions to `localStorage` on every update while `useChatSessions.ts:1770-1804` calls `PUT /api/user/state` (300ms debounce) on **every streamed token**, triggering server-side session wiping/cascade deletion (`UserController.ts:136`).
- **Side-Effect Hooks**: `useChatSessions.ts:1654-1706` monkey-patches `console.log/info/warn/error` globally for `ADMIN` users and polls `geminiService.getAllMetrics()` every 2s (`:1827`).

### 13.3 Six+ Fragmented Stream Consumers & Ununified Protocol (`[VERIFIED]`)
1. `geminiService.ts:539-633`: Manual `TextDecoder` + `\n\n` splitting on `POST /api/chat`; fails on CRLF (`\r\n\r\n`), multi-line `data:`, `event:`, or `id:`; propagates full O(N²) `accumulatedText` on every chunk.
2. `workspaceService.ts:261-310`: Second manual `\n\n` SSE parser for `/api/workspace/command/stream`.
3. `agentSessionService.ts:356-410`: `EventSource` passing JWT via query string (`?token=`), infinite exponential backoff up to 10s, no `after_seq`/`Last-Event-ID`.
4. `workspaceService.ts:378-399`: Unauthed `EventSource('/api/workspace/events/...')` (unused `token` var), closes permanently on first error.
5. `useChatSessions.ts:1637`: `EventSource('/api/admin/logs?token=...')` (JWT in URL).
6. Direct browser `getReader()` loops in `OpenAICompatibleProvider.ts:144`, `OllamaProvider.ts:114`, `NvidiaProvider.ts:75`.
- **Server Gaps**: `llmService.ts:51-84` OpenAI/OpenRouter stream omits `tools` and drops `tool_calls` deltas, `usageMetadata`, and `finishReason`. `ChatController.ts` injects raw `\n\n\`\`\`ansi\n` fences inline (`:780`), checks `functionCalls` only on complete chunks, and emits ad-hoc `{ type, data }` frames distinct from `AgentSessionEvent` and `RuntimeEvent`.

### 13.4 Rendering Performance, Critical Client XSS & Styling Conflicts (`[VERIFIED]`)
- **`ChatMessage.tsx` Performance**: Not wrapped in `React.memo`; schedules 15ms `setTimeout` character animation (`:134`) while re-parsing the full Markdown + KaTeX + GFM AST (`:635-641`) per chunk; ignores computed `activeRemarkPlugins`/`activeRehypePlugins` (`:119-120`); omits `isLatest` from `markdownComponents` `useMemo` (`:327`) creating stale closures; operator-precedence bug at `:252`. No virtualization on message list (`ChatWindow.tsx:416`).
- **Client XSS / Untrusted Rendering (`CodePreview.tsx`)**:
  - `:242`: `{isSVG && <div dangerouslySetInnerHTML={{ __html: debouncedCode }} />}` executes unsanitized model-generated `<svg>` (`<script>`/`onload=`) directly in the trusted app origin.
  - `:138`: Writes `mermaid.render()` output to `mermaidRef.current.innerHTML` without `securityLevel: 'strict'` (`:25`).
  - `:262`: `katex.renderToString(..., { trust: true })` permits potentially unsafe LaTeX URL/HTML extensions.
  - `:297`: GitHub StackBlitz iframe uses `sandbox="... allow-same-origin allow-scripts"`.
- **Error Boundaries & Startup**: Single root `ErrorBoundary` (`main.tsx:62`); synchronous `window.global`/`Buffer` polyfills (`main.tsx:9-58`); blocking `WorkspaceLoadingSkeleton` (`DevEngine.tsx:1325`).
- **Conflicting CSS Themes (`src/client/index.css`)**: Two conflicting `@theme` blocks (`:3-11` vs `:39-47`) redefine `--color-accent-blue` (`#3b82f6` vs `#2563eb`), conflicting `Roboto` vs `JetBrains Mono` (`index.html:17`) + body background tokens.
- **Accessibility & Test Coverage**: Minimal ARIA semantics (`aria-hidden="true"` at `ChatWindow.tsx:759`, no live-region announcements); **0 client unit/component/E2E tests** in `src/client/`.

### 13.5 Bundle Composition Baseline (`[MEASURED]` on disk `dist/` + prior P00.1 build)
- *Prior Build (`index-Dh5C2ptq.js`)*: `4.32 MB` (`4,322.71 kB` raw) single initial JS entry.
- *Current `dist/` Snapshot (`121` files in `dist/assets/`)*:
  - **Initial-Load Entry JS (`index-BxksEMan.js`)**: **`3,571.5 KB` (`3.49 MB`) raw / `1,062.7 KB` (`1.04 MB`) gzip** — driven by zero route-level lazy loading (`App.tsx:1-5`, `DevEngine.tsx:1-9`) pulling `@codesandbox/sandpack-react` (`CodePreview.tsx:4`), `react-syntax-highlighter` (`ChatMessage.tsx:7`, `CodePreview.tsx:12`), `@google/genai` (`geminiService.ts:6`, `DevEngine.tsx:99`), `jszip` (`DevEngine.tsx:101`, `useChatSessions.ts:9`), and all 8 admin/workspace views into the critical path.
  - **Initial CSS (`index-H390Zcpb.css`)**: `238.8 KB` raw / `34.4 KB` gzip.
  - **Lazy-Loaded JS Chunks (60 files, dynamically loaded via `import('mermaid')` in `CodePreview.tsx:23`)**: `3,280.5 KB` (`3.20 MB`) raw / `901.2 KB` gzip (`mermaid.core` `596.1 KB` raw / `144.1 KB` gz; `wardley` `483.5 KB`; `cytoscape.esm` `432.2 KB`; `katex` `253.0 KB` / `75.2 KB` gz).
  - **Lazy Font Assets (KaTeX `.woff2/.ttf`)**: `1,047.6 KB` raw.
  - **Total JS Across All 61 Chunks**: `6,852.0 KB` (`6.69 MB`) raw / `1,963.9 KB` (`1.92 MB`) gzip.

---

## 14. Target Frontend Architecture & `P01-C` Engineering Foundation (`[PROPOSED]`)

```text
[AppShell (Route-Split)]
  ├── Providers: AuthSession | ApiClient | Theme/Tokens | ErrorBoundaries (Section-scoped)
  ├── Views (React.lazy): ChatView (Default) | InspectorDrawer (Lazy Workspace/Terminal) | Settings/Keys | Admin
  ├── State Layers:
  │     ├── UI Store (Zustand): active drawer, composer draft, theme, modal state
  │     ├── Server Cache (ApiClient + Typed Hooks; TanStack Query deferred/optional)
  │     ├── Canonical Session Identity: AgentSession.sessionId
  │     └── Stream Engine -> Normalized Event Reducer -> Message/Activity/Artifact/Terminal Slices
  └── Safe Content Renderers (DOMPurify + strict Mermaid/KaTeX + Sandboxed Preview + Lazy Shiki Worker)
```

- **State & Identity Contracts**: Single canonical `sessionId` (`AgentSession`); eliminate `localStorage` vs `PUT /api/user/state` collisions; zero `src/server/` imports in `src/client/`.
- **`P01-C` Scope (Zero Visual Redesign)**:
  1. Migrate all raw `fetch()` calls to `apiClient` with unified auth Bearer header, `?token=` removal from SSE URLs, and typed error normalization.
  2. Replace fragmented SSE/stream parsers with unified `sseTransport` (`fetch` + `ReadableStream` + `AbortController` + `Last-Event-ID`/`after_seq`).
  3. Add route/view `React.lazy` splits (`WorkspaceTab`, `Sandpack`, `CodePreview`, `PlanningPlaygroundView`, `AdminDebugView`, `jszip`), delete `@google/genai` client dead code, remove `Buffer`/`global` startup polyfills; enforce **initial JS budget `<= 400 KB` gzipped** (down from `1,062.7 KB` gz).
  4. Consolidate duplicate `@theme` blocks in `src/client/index.css`; add section-level `ErrorBoundary`s; remediate SVG `dangerouslySetInnerHTML`, Mermaid `securityLevel: 'strict'`, and KaTeX `trust: false` immediately as frontend security regressions.

---

## 15. `P02-C` Advanced Unified Streaming Engine (`[PROPOSED]`)

```text
Model Providers (Gemini / OpenRouter / OpenAI / Ollama)
  -> Provider Stream Adapters (normalized deltas, parallel tool indices, safe summaries, usage/finish)
  -> Agent Runtime (single execution authority, tool arg validation before invoke)
  -> Event Lifecycle & Persistence (coalesced transient deltas vs durable agent_events rows w/ monotonic seq)
  -> SSE Transport (eventId, seq, schemaVersion: '1.0', heartbeat, Last-Event-ID / after_seq replay)
  -> Frontend Stream Engine (single multiplexer, UTF-8 incremental decode, abort/session-switch guard)
  -> Batching Layer (rAF / 32-50ms coalesced commits -> <= 30 React commits/sec)
  -> State Reducers (dedup by eventId/seq, bounded ring buffers for terminal/activity)
  -> Content Renderers (memoized immutable blocks + streaming tail)
```

### Unified Protocol Envelope (`BaseStreamEvent v1`)
- **Fields**: `schemaVersion: '1.0'`, `eventId` (UUID/deterministic), `seq` (monotonic per session), `sessionId`, `executionId`, `turnId`, `messageId`, `correlationId`, `timestamp`, `durability: 'transient' | 'durable'`, `type`, `payload`.
- **P01-B / P01-C Minimum Viable Subset**: `session.status`, `text.delta` (mapped cleanly from legacy `text`), `error`, `cancelled`, `done`, `after_seq` replay.
- **P02-C Full Taxonomy**:
  - *Transient (coalesced; checkpointed into message, NOT 1 DB row/token)*: `message.text.delta`, `reasoning.summary.delta` (safe provider-supported summary only — zero raw hidden CoT), `tool_call.args_delta`, `structured_output.delta`.
  - *Durable (persisted in `agent_events`)*: `message.started`, `message.completed`, `tool_call.ready`, `tool_result`, `activity.summary`, `plan.updated`, `terminal.output` (bounded chunks), `artifact.created` / `artifact.updated`, `approval.requested` / `approval.resolved`, `usage.reported`, `error`, `cancelled`, `done`.
- **Safety & Ordering Rules**: Tools NEVER execute until `tool_call.ready` passes full JSON schema validation; model switching preserves adapter transcripts without fabricating missing provider events; switching sessions aborts/unsubscribes old stream buffers and ignores stale `sessionId` frames.
- **Performance Baseline vs Targets**: Runtime `TTFT`, inter-chunk commit latency, scroll FPS, and heap growth are currently **`[UNMEASURED — INSTRUMENT IN P01-C]`**. Targets by `P02-C`/`P03-B`: `< 16ms` render commit per batched frame, `<= 30` React state updates/sec during peak token bursts, zero main-thread blocking regex tokenization.

---

## 16. `P03-A/B/C` Product Experience & Unified Content Renderer (`[PROPOSED]`)

- **P03-A (Chat-First UI/UX)**: Promote `ChatWindow` + `Sidebar` as primary Chat-First shell; move `WorkspaceTab`, `CodeEditor`, and `WorkspaceTerminal` to lazy-loaded Inspector Drawer (`HIDE` by default); responsive mobile/desktop breakpoints; WCAG AA contrast, focus management, keyboard shortcuts, and `aria-live="polite"` stream completion notices.
- **P03-B (Unified Content Renderer)**: Typed `ContentBlock` union (`markdown`, `code`, `math`, `table`, `chart`, `mermaid`, `image`, `tool_call`, `tool_result`, `approval`, `activity`, `terminal`, `task_progress`, `artifact`, `doc_preview`, `interactive_widget`). Strict **non-execution policy**: zero trusted-origin `dangerouslySetInnerHTML` without DOMPurify sanitization; SVG & HTML previews run inside cross-origin sandboxed `<iframe>` (`sandbox="allow-scripts"`, no `allow-same-origin`); KaTeX `trust: false`; Mermaid `securityLevel: 'strict'`; virtualized timeline (`React Virtuoso`); memoized completed blocks + Shiki Worker syntax highlighting + `Streamdown` POC.
- **P03-C (Agent MVP & Artifacts)**: Inline collapsible tool cards, explicit approval cards, file uploads, sandboxed doc/data outputs, signed-URL downloadable artifacts (`Supabase Storage`), cited research blocks.

---

## 17. Frontend Technology Evaluation Matrix (`[PROPOSED — Verified 2026-12-14]`)

*(No packages installed during P00. All recommendations evaluated for React 19 + Vite 6 + Tailwind v4 compatibility, bundle weight, SSR/SPA fit, streaming safety, and maintenance.)*

| Technology | Decision | Target Phase | Rationale & Constraints |
|---|---|---|---|
| **React `19.0.1`** | **KEEP** | `P00+` | Already installed; `useSyncExternalStore` / native `ref` ready; ecosystem verified. |
| **Vite `6.2.3`** | **KEEP** | `P00+` | Fast ESM bundling, `React.lazy` dynamic chunks, native `?worker` bundling. |
| **Tailwind CSS `v4.1.14`** | **KEEP** | `P00+` | Already installed via `@tailwindcss/vite`; consolidate duplicate `@theme` tokens (`P01-C`). |
| **DOMPurify** (`dompurify`) | **ADOPT** | `P01-C` | Small (~7 KB gz) essential sanitizer for any rendered SVG/HTML/Mermaid output. |
| **Zustand** (`zustand`) | **ADOPT** | `P01-C` | ~1.2 KB gzipped, React 19 ready; replaces bloated `ChatProps` context rerenders via fine-grained selectors. |
| **shadcn/ui + Radix UI** | **ADOPT (Selective)** | `P01-C` / `P03-A` | Copy-owned accessible primitives verified on React 19 (no `forwardRef`) + Tailwind v4 `@theme`. Adopt selectively, never bulk-install unused widgets. |
| **TanStack Query** | **DEFER / POC** | `P03+` | ~12–13 KB gz; evaluate only if `apiClient` + thin cache hooks in `P01-C` prove insufficient for multi-view invalidation in `P03`. |
| **React Virtuoso** | **ADOPT** | `P02-C` / `P03-A` | React 19 compatible (`>= 19` peer dep); handles variable-height markdown/tool blocks + smooth `followOutput` streaming scroll. |
| **react-markdown + remark/rehype** | **KEEP (Short-term)** | `P01`–`P02` | Already installed; fix `activePlugins` & memoize finished blocks while preparing streaming upgrade. |
| **Streamdown** (`streamdown` + plugins) | **POC REQUIRED** | `P02-C` / `P03-B` | Vercel streaming markdown library for React 19 + Tailwind v4 + Shiki/KaTeX; POC must validate custom DevGenie block/citation extensibility & bundle size. |
| **Shiki** (`shiki/core` + JS regex engine) | **ADOPT** | `P03-B` | **Must NOT** use full bundle (~6.4 MB); run `shiki/core` + `createJavaScriptRegexEngine()` + dynamic langs in **Web Worker** to replace `react-syntax-highlighter`. |
| **KaTeX `0.18.9`** | **KEEP** | `P00+` | Already lazy-chunked (`75.2 KB` gz JS + lazy fonts); enforce `{ trust: false }` (`P01-C`). |
| **Mermaid `11.14.0`** | **KEEP (LAZY)** | `P00+` | Already code-split via `import('mermaid')`; enforce `securityLevel: 'strict'` + DOMPurify (`P01-C`). |
| **Motion `12.38.0`** | **KEEP (SCOPED)** | `P00+` | Keep for drawers/modals only; disable layout animations inside high-frequency streamed tokens. |
| **Web Workers** | **ADOPT** | `P02-C` / `P03-B` | Offload Shiki syntax highlighting and heavy diff/markdown work off React main thread. |
| **Playwright** | **ADOPT** | `P03` | Headless E2E suite for streaming recovery, mobile/accessibility, and XSS containment; use lightweight Vitest/RTL/Node harness first in `P01-C`. |

---

## 18. Additional Architecture Decision Records (`ADR-P00-007` .. `ADR-P00-009` — `[PROPOSED]`)

- **ADR-P00-007 (`[Proposed]`) — Modular Frontend Architecture, State Boundaries & Bundle Governance**: Decompose oversized client views into feature boundaries (`AppShell`, `ChatView`, `InspectorDrawer`, `SettingsView`); separate UI state (`Zustand`), server state (`apiClient`), canonical `AgentSession` identity, and streaming state; forbid `src/server/` imports and `Buffer`/SDK leaks in `src/client/`; enforce `<= 400 KB` gzip initial JS budget via route/view `React.lazy`.
- **ADR-P00-008 (`[Proposed]`) — Unified Model-to-UI Streaming Protocol (`BaseStreamEvent v1`)**: Single end-to-end streaming contract from provider adapters through `AgentRuntime` and SSE to one frontend stream multiplexer + batched React reducer (`rAF`/32–50ms); separate transient deltas from durable `agent_events` persistence (`seq` / `after_seq` / `eventId` dedup); block tool invocation on incomplete streamed arguments and never persist raw hidden chain-of-thought.
- **ADR-P00-009 (`[Proposed]`) — Safe Unified Content Renderer & Design System Consolidation**: Standardize output into typed `ContentBlock` primitives; forbid unsanitized `dangerouslySetInnerHTML`, enforce DOMPurify + Mermaid `strict` + KaTeX `trust: false` + cross-origin sandboxed iframes for live HTML/SVG previews; offload syntax highlighting to a lazy `shiki/core` Web Worker; consolidate duplicate Tailwind v4 `@theme` design tokens and WCAG AA primitives.

---

## 19. Frontend, Streaming & XSS Regression Test Matrix (`[PROPOSED — Implement in P01-C / P02-C / P03]`)

| Test ID | Target Risk / Requirement | Assertion & Negative Guarantee | Phase |
|---|---|---|---|
| **FE-SEC-01** | Untrusted SVG/Markdown XSS (`CodePreview.tsx:242`, `Mermaid`, `KaTeX`) | Render `<svg onload="window.__xss=1"><script>window.__xss=2</script></svg>`, malicious Mermaid `javascript:` links, and `\href{javascript:...}` with KaTeX `trust:false` → `__xss` never executes; raw `<script>` stripped or isolated in cross-origin opaque sandbox | `P01-C` |
| **FE-SEC-02** | SSE Auth Hygiene (`agentSessionService.ts`, `useChatSessions.ts`) | Inspect all SSE network calls → `0` JWT tokens in query strings (`?token=`); Bearer header or short-lived single-use ticket used | `P01-C` |
| **FE-STR-01** | SSE Chunk Fragmentation & UTF-8 Boundary | Feed multi-byte UTF-8 emojis split mid-codepoint + CRLF (`\r\n\r\n`) + partial JSON chunks → zero replacement characters (`U+FFFD`) and zero dropped/corrupted frames | `P01-C` / `P02-C` |
| **FE-STR-02** | Reconnect, Replay & Session Switch Isolation | Simulate drop mid-stream + reconnect with `after_seq`; switch from Session A to Session B mid-stream → zero duplicate cards, zero Session A chunks leaking into Session B | `P02-C` |
| **FE-STR-03** | Incomplete Tool-Call Args Safety | Stream partial JSON `{"cmd": "rm` followed by abort → tool `ExecutionPipeline` never invoked | `P02-C` |
| **FE-PERF-01** | Initial Bundle Budget & Lazy Split | Analyze `npm run build` `dist/index.html` entry JS → initial entry `<= 400 KB` gzip; zero `@codesandbox/sandpack-react` / `shiki` / `mermaid` / `@google/genai` in entry chunk | `P01-C` |
| **FE-PERF-02** | Stream Batching & Render Isolation | Stream 500 rapid deltas → React state commits `<= 30/sec`; completed earlier messages (`ChatMessage`) trigger `0` re-renders | `P02-C` |
| **FE-E2E-01** | End-to-End Chat, Cancellation & Accessibility | Playwright E2E flow: login → stream response → trigger Stop/Cancel → verify accessible focus & ARIA live status + artifact preview | `P03-A/B/C` |

---

## 20. P00.2 Notion Reconciliation Manifest Additions (`[PROPOSED]`)

*(Append to the Section 11 manifest for ChatGPT's canonical Notion governance pass — zero broad local Notion writes performed.)*
1. **Decisions DB**: Create `ADR-P00-007`, `ADR-P00-008`, `ADR-P00-009` with `Status = Proposed`.
2. **Knowledge (`DevGenie Full Tech Stack` & Roadmap)**: Add `P01-C`, `P02-C`, `P03-A/B/C` scope and frontend tech classification (`Zustand`, `DOMPurify`, `React Virtuoso`, `shadcn/Radix`, `Shiki Worker` deferred to `P03-B`, `Streamdown` `POC REQUIRED`, `TanStack Query` `DEFER`).
3. **Tasks (`P01`, `P02-P03`)**: Add `P01-C` (Frontend Engineering Foundation, no redesign) to `P01`; split `P02` (`P02-A/B` Gateway/Tools + `P02-C` Streaming Engine) and `P03` (`P03-A` Chat UI + `P03-B` Content Renderer + `P03-C` Agent MVP & Artifacts).
4. **Lessons & Bug Memory**: Log verified frontend findings (SVG `dangerouslySetInnerHTML` XSS in `CodePreview.tsx:242`, `USE_CLIENT_BUFFER` / `3.57–4.32 MB` eager entry bundle, `PUT /api/user/state` stream save loop, client importing server code at `useChatSessions.ts:13`).

