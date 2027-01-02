# DevGenie — Canonical Master Implementation Plan

**Authority Status**: **`[SINGLE CANONICAL IMPLEMENTATION AUTHORITY]`** *(Supersedes the pre-P00 44-line "Refactor God Objects" draft and historical `M07–M20` IDE-centric framing)*  
**Current Milestone**: `P00 Approved (2026-12-16)` → `P01-A-01` Accepted (`d0a43874` / CI `49842962887`) → `P01-A-02` Accepted (`0a7d1686` / CI `50281544767`) → **`LFR-R1` / `LFR-R1.2` `ACCEPTED / CLOSED` (`2026-12-25` @ `a71dfab2` / CI `51833560829`)** *(Strategic Roadmap Reconciliation: [`docs/PRODUCT_ROADMAP.md`](./docs/PRODUCT_ROADMAP.md) — `PROPOSED / PENDING OWNER APPROVAL`; `P01-A-03+`, Batch B & recovery implementation remain Paused)*  
**Last Updated**: `2026-12-25`  
**Preserved Historical Audit & Evidence Reference**: [`docs/P00_PRODUCT_TRANSITION_AUDIT.md`](./docs/P00_PRODUCT_TRANSITION_AUDIT.md)  
**Legacy Inventory, Traceability Matrix & Backlogs**: [`docs/LEGACY_ROADMAP_RECONCILIATION.md`](./docs/LEGACY_ROADMAP_RECONCILIATION.md)

> **Knowledge & Evidence Classification Legend**  
> Every claim in this plan distinguishes: **`[REQUIREMENT]`**, **`[EXISTING IMPLEMENTATION]`**, **`[PROPOSED IMPLEMENTATION]`**, **`[APPROVED FUTURE ROADMAP REQUIREMENT — NOT YET IMPLEMENTED]`**, **`[OPTIONAL ENHANCEMENT]`**, **`[DEFERRED RESEARCH]`**, **`[BLOCKED VERIFICATION]`**, and **`[HISTORICAL]`**.  
> **Gate Rule**: User approved `P00` (`2026-12-16`), accepted `P01-A-01` (`d0a43874` / CI `49842962887`), and authorized **`P01-A-02` only**. Do **not** begin `P01-A-03` or later tasks until `P01-A-02` passes independent source review, hosted CI, and receives explicit user authorization.

---

## 1. Product Vision & Product Principles (`[PROPOSED DIRECTION]`)

DevGenie is transitioning from an IDE-centric AI Coding Workspace into a **Universal Personal Cloud AI Agent** guided by five principles (`docs/brain/pages/P00_Product_Transition_Vision.md`):
1. **Personal-First, Public-Ready**: Deliver immediate daily-driver utility on personal BYOK/free-tier resources while enforcing multi-tenant isolation (`userId` + PostgreSQL RLS), credential security, and fail-closed sandboxing from `P01-A`.
2. **Cloud-First, Chat-First (`ADR-P00-001`)**: `ChatWindow` becomes the primary universal interaction surface (`P03-A`); coding, terminal, filesystem, Git, and workspace tools (`WorkspaceTab`, `CodeEditor`, `WorkspaceTerminal`) become **internal agent capabilities** tucked cleanly inside a lazy-loaded Inspector Drawer (`HIDE` by default).
3. **Model-Agnostic & Free-First with BYOK (`ADR-P00-005`)**: Preserve `0` vendor SDK coupling inside `src/agent/`; optimize tool schemas, fallbacks, and harness structure for free/smaller models while strictly honoring verified privacy/ZDR terms (*Paid/BYOK disables training where supported, never automatically equals Zero Data Retention*).
4. **Preserve Proven Engineering (`ADR-001`..`005`)**: Evolve the verified `M01–M06` Agent Harness (`AgentRuntime`, `AgentSession`, `ExecutionPipeline`, `Planner`, `PromotionService`, `ChangeSetTypes`) rather than rewriting core abstractions.
5. **Security, Verification & Developer Brain Isolation (`ADR-P00-002`, `ADR-P00-003`)**: Zero client secrets, zero host RCE fallbacks, untrusted model output containment, strict separation of Developer Brain (`docs/brain/` + Notion) from user Runtime Memory, and anti-fabricated-success verification (`M09` → `P02-D`/`P05`).

---

## 2. Current Verified Implementation Baseline (`[VERIFIED / BLOCKED]`)

- **Repository & Snapshot Provenance (`[VERIFIED]`)**:
  - **Latest Independently Verified Canonical Baselines**: `https://github.com/DZT711/GeminiDevChatbot`, branch `main`:
    - `7a35938d511ef37a410a8b8bd2724c93c8ce8954` (`P00` Finalization baseline).
    - `d0a438743092be044285e7a4cf44dbfbd112279f` (`P01-A-01` **ACCEPTED**, hosted GitHub Actions CI run `49842962887`).
    - `b2893757be793886261ba797ec3138a049026002` (initial `P01-A-02`, hosted CI `50146993739 — SUCCESS`, required `R01`–`R04`).
    - **`e696781eabe4ef7616eafa868d7a20c0820cab01`** (`P01-A-02` `R01`–`R04` revision, hosted CI `50151237540 — SUCCESS`, `R01` & `R02` passed static review).
    - **`df0405c64a5a18a9f288adee798faf00087baa6e`** (`P01-A-02` `R05`–`R08` revision, hosted CI **`50277920537 — SUCCESS`**, `R05` & `R07` passed static review; targeted `R06.1` and `R08.1` corrections requested).
  - **Current Workspace Execution Context**: Exported **snapshot** without `.git/` (`HAS_DOT_GIT=false`; `/usr/bin/git` present without repo metadata or `GITHUB_TOKEN`/`GH_TOKEN`; Node `v22.24.0`, npm `10.9.9`; `AGENTS.md` & `GEMINI.md` absent; `tests/m06-*` absent on disk). Locally implemented `P01-A-02` targeted `R06.1` & `R08.1` corrections remain **`PENDING INDEPENDENT RE-REVIEW & HOSTED CI`**.
  - **Official Test Tracking**: `.gitignore` tracks official suites (`src/server/tests/**`, `tests/**`, `*.test.*`), `package-lock.json`, `.github/workflows/ci.yml`, and `api/index.js`, while ignoring `server-build/` (`server-build/server.cjs`, `server-build/server.cjs.map`) and root temporary scripts (`/test_*.{ts,cjs,mjs,json,js}`). `src/server/tests/agentActivityPersistence.test.ts` (18 cases) remains **100% untouched**. Separated automated suites pass locally (`USE_EXECUTION_TOOLS=false`, zero live E2B/DB):
    - `npm run test:unit` (`src/server/tests/p01a01Unit.test.ts`): **PASS (`11/11`)**
    - `npm run test:security` (`src/server/tests/p01a01SecretIsolation.test.ts`): **PASS (`17/17`)**
    - `npm run test:sandbox-security` (`src/server/tests/p01a02SandboxIsolation.test.ts` — `SEC-02`): **PASS (`28/28` top-level cases across Categories A1–I2 + J1–J4 + K1–K5 + L1–L2)**, plus **`414` parameterized `R06.1`/`R08.1` regression matrix subcases** reported separately.
- **Build & Typecheck (`2026-12-18` post-`R06.1`/`R08.1`)**: `npm run typecheck` & `npm run lint` (`tsc --noEmit`) **PASS** (`0` errors); `npm run build` **PASS** (`dist/index.html`, `dist/assets/*`, private Node `server-build/server.cjs` + `.map`, and `api/index.js`). Production `express.static` explicitly blocks `/server.cjs*`, `/server-build/*`, and `/.env*` (`404`, `dotfiles: 'deny'`).
- **Bundle & Asset Findings (`dist/`, `server-build/`, & `public/` via `npm run verify:bundle`)**:
  - **Entry JS (`dist/assets/index-BdLfZaN7.js`)**: **`3,272.31 KB` raw / `998.46 KB` gz** *(unchanged from `df0405c`)*.
  - **Transitive Initial Startup JS (`1` file)**: **`3,272.31 KB` raw / `998.46 KB` gz** *(unchanged)*.
  - **Initial CSS (`1` file)**: **`239.04 KB` raw / `33.40 KB` gz** *(unchanged)*.
  - **Total Browser JS Chunks (`61` files)**: **`6,552.74 KB` raw / `1,894.43 KB` gz** *(unchanged)*.
  - **Private Node Server (`server-build/server.cjs`)**: **`950.49 KB` raw / `178.65 KB` gz** *(+`1.99 KB` gz vs `df0405c` `176.66 KB` gz)* (`server-build/server.cjs.map`: **`1,644.95 KB` raw**); **Vercel Serverless Entry (`api/index.js`)**: **`938.90 KB` raw / `177.08 KB` gz** *(+`1.98 KB` gz vs `df0405c` `175.10 KB` gz)*. *(Note: `<= 400 KB` gz entry budget remains open for `P01-C-04` lazy splitting.)*
  - **`SEC-01` Sentinel Scan (`npm run test:build-security -- --require-sentinels`) PASS**: Controlled runtime ephemeral sentinel build (`verify:ci`) scanned `123` files in `dist/`, `server-build/server.cjs`, `server-build/server.cjs.map`, and `api/index.js` against `CI_SENTINEL_SECRET`, `GEMINI_API_KEY`, `JWT_SECRET`, `ENCRYPTION_MASTER_KEY`, `E2B_API_KEY`, and `SANDBOX_PROVIDER` markers with **`0`** sentinel/secret findings, **`0`** credential patterns, **`0`** `@google/genai`/`GoogleGenAI`/`GEMINI_API_KEY` markers, and **`0`** server bundles or `Paste_*` artifacts in `dist/`.
  - **Dependency Vulnerability Baseline (`node scripts/report-npm-audit.mjs`)**: `AUDIT_FOUND_VULNERABILITIES` — **`32` advisories total** (`4` critical, `11` high, `12` moderate, `5` low; `--omit=dev` tracked in `TD-07` alongside `e2b`/`express`/`vite`/`drizzle-kit`/`katex` family debt).
  - **`public/` Cleanup**: `public/assets/aistudio/Paste_*` remains relocated out of `public/` in `docs/archive/aistudio/` (`public/` holds `public/favicon.svg` only).
- **Database Startup, Guest Fallback & TLS Findings (`[VERIFIED — STILL OPEN FOR P01-A-04 / P01-A-06 / P01-B]`)**:
  - `src/server/db/index.ts:55-59` invokes `runDatabaseMigrations(pool)` automatically on server boot whenever `DATABASE_URL` is set; `src/server/db/run-sql-migration.ts:13,16-18,61-65` destructively runs `ALTER TABLE knowledge_nodes DROP COLUMN IF EXISTS user_id CASCADE;`, weakens RLS, and seeds shared guest `'00000000-0000-0000-0000-000000000000'`.
  - `'00000000-0000-0000-0000-000000000000'` (`system_guest@devgenie.local`) + `users.limit(1)` fallbacks are active in `AgentSessionService.ts:1005-1051` and `ConversationMessageService.ts:298,388-475`. *(Note: `AgentSessionController.ts` spoofable `x-workspace-user-id`/`x-session-user-id` fallback was removed in `P01-A-02`; full JWT/RBAC/OAuth/SSRF hardening remains in `P01-A-03`.)*
  - `ssl: { rejectUnauthorized: false }` appears in **8** `src/server/db/*.ts` files (`index.ts`, `run-sql-migration.ts`, `run-add-model-column.ts`, `run-add-pinned-column.ts`, `run-upgrade-admin.ts`, `run-add-rating-column.ts`, `debug-proposals.ts`, `add-missing-columns.ts`).
- **Core Purity (`[VERIFIED]`)**: `0` vendor SDK imports or host `fs`/`child_process` references across `src/agent/` (`29` subdirectories; `src/agent/workspace/SandboxContract.ts` defines abstract provider-agnostic sandbox contracts only).
- **Test & Env Status (`[VERIFIED / BLOCKED]`)**:
  - `npm run test:unit`: **PASS (`11/11`)**; `npm run test:security`: **PASS (`17/17`)**; `npm run test:sandbox-security`: **PASS (`28/28` + `414` parameterized `R06.1`/`R08.1` regression subcases)**.
  - `npx tsx src/server/tests/agentActivityPersistence.test.ts`: **PARTIAL FAIL (`exit 1`, unmodified baseline)** — Tests 1–6 pass via in-memory `Map`; **Test 7 FAILS at `:188`** (`DATABASE_URL` unset → DB query fails, `loadSession` falls back / returns `null`).
  - Live external prerequisites (`Boolean only`): `DATABASE_URL=false`, `POSTGRES_URL=false`, `E2B_API_KEY=false`, `GITHUB_TOKEN=false`, `GH_TOKEN=false`, `JWT_SECRET=false`, `ENCRYPTION_MASTER_KEY=false`, `APP_URL=false`, `NOTION_PAT=false`.

---

## 3. Architecture Invariants (1–17 Non-Negotiable Rules)

*(Retained verbatim from `docs/brain/pages/Architecture.md` & `P00_PRODUCT_TRANSITION_AUDIT.md`:)*
1. **`src/agent/` vendor purity (`ADR-001`)**: Zero `@google/genai`, `openai`, Anthropic, or LangChain SDK imports inside `src/agent/`.
2. **Planner never executes tools (`ADR-005`)**: Produces/validates/repairs `DirectedTaskGraph` only.
3. **`AgentRuntime` is sole execution orchestrator (`ADR-003`)**: Exclusive authority over `ExecutionState` transitions.
4. **Tool Registry never executes tools**: Discovery/metadata/schema index only.
5. **`ExecutionPipeline` is strict tool execution boundary (`ADR-004`)**: Every tool call passes input validation, permission checks, hooks, and normalization.
6. **`Retriever` does not generate embeddings**: Delegates to `EmbeddingProvider`.
7. **`MemoryProvider` does not perform vector retrieval**: Working/episodic memory segregated from `VectorStore`.
8. **`ContextBuilder` does not invoke LLMs or storage directly**.
9. **`Reflection` is a passive telemetry observer only**.
10. **`Learning` / `PromotionService` never bypasses evidence validation**; a single successful tool call alone cannot create durable knowledge.
11. **Tool Discovery never executes tools**.
12. **Execution never performs discovery**.
13. **MCP is strictly a `ToolProvider` implementation routed through `ExecutionPipeline`**.
14. **Checkpoints captured safely before destructive/multi-step mutations**.
15. **Rollback feature flags (`AgentFeatureFlags`) preserved safely during transitions**.
16. **Single authoritative `AgentSession` & `AgentRuntime` per thread (`ADR-002`)**.
17. **Developer Brain vs. Runtime Memory Isolation (`ADR-P00-002` — `[PROPOSED / REMEDIATION IN P01-A-05]`)**: Developer Brain (`docs/brain/` + Notion) must NEVER be injected into user chat runtime prompts or receive user chat transcripts, tool logs, or reflections (`USE_NOTION_BRAIN_LEARNING=false` in runtime).

---

## 4. Approved & Proposed ADRs

### 4.1 Verified Accepted Historical ADRs (`M01–M06`)
- **`ADR-001` (`Accepted`)**: Provider-Agnostic Agent Core (`src/agent/`).
- **`ADR-002` (`Accepted`)**: Shared Canonical `AgentSession` Across Surfaces.
- **`ADR-003` (`Accepted`)**: `AgentRuntime` as Sole Execution Authority.
- **`ADR-004` (`Accepted`)**: `ExecutionPipeline` as Strict Tool Execution Boundary.
- **`ADR-005` (`Accepted`)**: Planning Engine Produces Directed Task Graphs Without Tool Execution.

### 4.2 Approved P00 Transition ADRs (`[APPROVED 2026-12-16 — Including Independent Review Amendments]`)
- **`ADR-P00-001` (`[Approved 2026-12-16]`)**: Chat-First Product Transition (demote IDE primary nav to lazy drawer in `P03-A`; keep coding/FS/Git internal).
- **`ADR-P00-002` (`[Approved 2026-12-16]`)**: Mandatory Developer Brain Isolation (Invariant 17; preserve Dev Brain tooling strictly for developer/coding-agent use).
- **`ADR-P00-003` (`[Approved 2026-12-16]`)**: Fail-Closed Cloud Sandbox Isolation (eliminate all host RCE/FS & Judge0 fallbacks; `E2B` is initial POC candidate behind `SandboxProvider` interface alongside alternatives like Daytona/Modal — no vendor lock-in).
- **`ADR-P00-004` (`[Approved 2026-12-16]`)**: Supabase & Vercel Control Plane Consolidation (Express on Vercel for request-bound endpoints; Supabase Postgres + `pgvector` + Storage/`pgmq` when needed; evaluate Supabase Auth migration separately while hardening existing JWT/OAuth in `P01-A`; defer dedicated paid workers until `P04`).
- **`ADR-P00-005` (`[Approved 2026-12-16]`)**: Model Intelligence, Free-First & Privacy Routing (unified adapters, capability probes, `usageMetadata`, verified privacy/ZDR checks where Paid/BYOK != ZDR, zero non-idempotent retries on LLM errors).
- **`ADR-P00-006` (`[Approved 2026-12-16]`)**: Universal MCP Integration (official `@modelcontextprotocol/sdk` + `StreamableHTTPClientTransport` + OAuth PKCE per MCP capability, wired strictly via `ExecutionPipeline`).
- **`ADR-P00-007` (`[Approved 2026-12-16]`)**: Modular Frontend Architecture, State Boundaries & `<= 400 KB` gz Entry Bundle Governance (Zustand UI state, `apiClient`, canonical `sessionId`, zero `src/server/` or `Buffer` leaks).
- **`ADR-P00-008` (`[Approved 2026-12-16]`)**: Unified Model-to-UI Streaming Protocol (`BaseStreamEvent v1`, `rAF`/32–50ms batched reducer, transient snapshot/watermark vs durable `agent_events`, validated tool-call args before execution, zero raw hidden CoT persistence).
- **`ADR-P00-009` (`[Approved 2026-12-16]`)**: Safe Unified Content Renderer & Design System Consolidation (typed `ContentBlock` primitives, DOMPurify, Mermaid `strict`, KaTeX `trust: false`, cross-origin sandboxed preview iframes, lazy `shiki/core` Web Worker, unified `@theme` tokens, WCAG AA).

---

## 5. Final Target Architecture (`[PROPOSED]`)

```text
+----------------------------------------------------------------------------------+
| Client SPA (React 19, Vite 6, Tailwind v4 — <= 400 KB gz Initial Entry)          |
|  AppShell (Lazy Routes) -> ChatView (Primary) | InspectorDrawer (Lazy IDE)       |
|  Unified Stream Engine (rAF Batcher) -> Typed ContentBlock Renderer (Sandboxed)  |
+-----------------------------------------+----------------------------------------+
                                          | HTTPS (Bearer Auth / BaseStreamEvent v1 SSE)
+-----------------------------------------v----------------------------------------+
| Express Control Plane (Vercel Serverless / Node)                                 |
|  Auth/RBAC/RLS Middleware -> AgentSessionService -> AgentRuntime (src/agent/)    |
|  Model Gateway (P02-A: Free/BYOK/ZDR Routing) -> ExecutionPipeline (Tools/MCP)   |
+---------------------+-------------------------------+----------------------------+
                      | Fail-Closed Sandbox API       | txWithUser (RLS Enforced)
+---------------------v------------+   +--------------v----------------------------+
| Isolated Cloud Sandbox Provider  |   | Supabase Control Plane & Storage          |
|  (E2B POC / Swappable Interface) |   |  Postgres + pgvector + RLS                |
|  Code/FS/Git/Shell/Python Docs   |   |  Sessions, Messages, agent_events,        |
|  (+ P04 Persistent Workspace FS) |   |  execution_runs, Knowledge/Experience,    |
+----------------------------------+   |  Storage (P03-C), pgmq Workers (P04+)     |
                                       +-------------------------------------------+
```
*(Developer Brain `docs/brain/` + Notion remains strictly air-gapped offline tooling — never queried or written by user runtime paths.)*

---

## 6. Technology Selection (`[VERIFIED CURRENT]` vs `[PROPOSED TARGET]`)

*(No new npm dependencies are installed during `P00`. Time-sensitive pricing/free-tier notes remain verified as of `2026-12-14` without acting as permanent guarantees.)*
- **Keep (`package.json`)**: React `19.0.1`, TypeScript `~5.8.2` strict, Vite `6.2.3`, Tailwind CSS `v4.1.14`, Express `4.21.2`, Drizzle ORM `0.45.2` + `pg` `8.20.0`, `@google/genai` `1.29.0` *(server-only after `P01-A-01`)*, `openai` `6.49.0` *(server-only)*, `jose` `6.2.8`, `bcryptjs` `3.0.3`, KaTeX `0.18.9` *(`trust: false`)*, Mermaid `11.14.0` *(`securityLevel: 'strict'` lazy)*, Motion `12.38.0` *(non-stream UI only)*, `react-markdown` *(memoized P01–P02)*, `vercel.json`.
- **Phased Adoptions (Only in Justified Milestone + Pending POC)**:
  - `P01-C`: `dompurify` (`~7 KB` gz) + `zustand` (`~1.2 KB` gz) + selective `shadcn/ui`/`Radix` copy-owned primitives; lightweight test runner via `tsx`/Vitest as needed.
  - `P02-B`: `@modelcontextprotocol/sdk` (Streamable HTTP + OAuth client).
  - `P02-C / P03-A / P03-B`: `react-virtuoso` *(POC gated)*, `streamdown` *(POC gated — fallback: memoized `react-markdown`)*, `shiki/core` + `createJavaScriptRegexEngine()` in **Web Worker** *(POC gated, replacing `react-syntax-highlighter`)*, `Playwright` (E2E/browser verify).
  - `P03-C`: Python sandbox libs (`PyMuPDF`, `openpyxl`, `python-docx`, `python-pptx` inside cloud sandbox container image, not Node bundle), `@supabase/supabase-js` Storage signed URLs.
  - **Deferred**: `TanStack Query` (`P03+` only if `apiClient` proves insufficient), `pgmq`/`pg_cron` (`P04`/`P07`), `pgvector` HNSW tuning (`P05`).

---

## 7. Current Implementation Inventory Summary (`[VERIFIED]`)

- **Core Agent (`src/agent/`, `29` subdirs, 0 SDKs)**: `AgentRuntime`, `AgentSession`, `SurfaceContextBridge`, `ExecutionPipeline`, `ToolRegistry`, `PermissionValidator`, `InputValidator`, `ResultNormalizer`, `Planner`, `TaskGraph`, `PlanningValidator`, `LocalizedPlanRepairer`, `ReplanningEngine`, `FailureClassifier`, `PromotionService`, `RuleBasedReflection`, `RuleBasedLearningEngine`, `SimpleRetriever`, `InMemoryVectorStore`, `InMemoryMemoryProvider`, `InMemoryCheckpointStore`, `ChangeSetTypes`, `MCPToolProvider` (`MockMCPConnection` only).
- **Server (`src/server/`)**: `ChatController` (`1,300+` LOC monolithic + Agent paths), `AuthController` (missing OAuth state/PKCE, hardcoded admin email, returns `githubToken`), `AdminController` (open SSRF `/api/proxy`, `?token=` logs), `ModelController` (unauth mutations), `WorkspaceController` (spoofable headers, unauth subroutes), `AgentSessionController` (unauth `ACAO: *` SSE), `UserController` (`PUT /user/state` wipe), `AgentSessionService`/`ConversationMessageService` (`Map` + `users.limit(1)` fallback), `ToolExecutionAdapter`/`E2BWorkspace`/`ChangeSetService` (host RCE/FS + Judge0), `AgentIntegrationService` + `ExecutionIntegrationService` (Notion Brain active in runtime), `llmService` (OpenAI adapter incomplete), `PlanExecutionService` (mocked tools, non-streaming LLM, cross-user key fallback), `DrizzleVectorStore`/`DrizzleKnowledgeStore` (partial stubs).
- **Client (`src/client/`, `33,368` LOC / 86 files)**: `AgentPanel` (`3,529`), `useChatSessions` (`1,879`, imports server `GoalPlanningService`, `console.*` hijack, debounced `PUT /user/state`), `WorkspaceTerminal` (`1,643`), `geminiService` (`1,622`, dead `@google/genai` code), `DevEngine` (`1,416`, ~100-field `chatProps: any`), `ChatWindow` (`1,413`), `CodePreview` (SVG XSS, KaTeX `trust: true`, unsafe iframe sandbox, eager Sandpack), `ChatMessage` (unmemoized AST per token), `index.css` (duplicate `@theme` blocks), `0` client tests.

---

## 8. Legacy Capability Reconciliation Summary

All **56 recovered items** from `M01–M20`, `TECHNICAL_DEBT.md`, `FEATURE_INVENTORY.md`, `featureCheckList.md`, pre-P00 `/IMPLEMENTATION_PLAN.md`, live Notion `Tasks`/`Experiments`/`Lessons`, and `P00/P00.1/P00.2` reviews are completely mapped in [`docs/LEGACY_ROADMAP_RECONCILIATION.md`](./docs/LEGACY_ROADMAP_RECONCILIATION.md) with **`0` silently discarded ideas**:
- **Dispositions**: `2` `IMPLEMENTED`, `10` `PARTIAL`, `6` `KEEP`, `5` `MERGE`, `17` `EXTEND`, `4` `REWORK`, `9` `DEFER`, `1` `SUPERSEDED`, `1` `REJECT`, `1` `UNVERIFIED` (`LEG-M07M20-SUBTASKS` unavailable on disk/Notion).
- **Key Restorations vs Earlier P00–P08 Draft**:
  - `M09` Critic/Verifier/Self-Correction restored via **`P02-D`** (basic deterministic verification & anti-fabricated-success) + **`P05`** (Critic/Verifier & bounded repair loops).
  - `M13` Evaluation/Observability pulled forward foundationally into **`P01–P03`** + full platform in **`P08`**.
  - `M18` Persistent Workspace restored distinctly into **`P04`** (durable project FS/snapshots/Git surviving sandbox termination).
  - `M17` External Agent Gateway (`External Clients -> DevGenie`) restored cleanly as tentative **`P09`** (distinct from internal Model Gateway `P02-A`).
  - `M10` Multi-Agent, `M19` Agent OS, and `M20` Research/Fine-Tuning POCs restored as tentative **`P10`**, **`P11`**, **`P12`**.

---

## 9. Canonical Consolidated Roadmap (`P00–P12`) & Milestone Acceptance Gates

*(Rolling-Wave Depth: `P01` is implementation-ready; `P02/P03` are workstream-level specs; `P04–P08` are gated objectives; `P09–P12` are tentative long-term platform/research horizons.)*

### `P00` — Architecture, Legacy Reconciliation & Approval Gate *(`[APPROVED & COMPLETE — 2026-12-16]`)*
- **User Value**: Prevents wasted rewrites, eliminates security blind spots, and preserves `M01–M06` work inside a unified plan.
- **Deliverables**: `docs/P00_PRODUCT_TRANSITION_AUDIT.md`, `IMPLEMENTATION_PLAN.md`, `docs/LEGACY_ROADMAP_RECONCILIATION.md`, `docs/TECHNICAL_DEBT.md`, reconciled local Brain + consolidated Notion manifest.
- **Predecessors**: None. | **Non-Goals**: Any `src/` feature/security edits, package installs, or DB mutations.
- **Verification & Acceptance**: 22/22 completeness checks & 8/8 anti-defect checks pass; GitHub baseline `main @ 7a35938` verified; `npm run lint` & `npm run build` pass cleanly.
- **Gate / Approval**: **`[APPROVED 2026-12-16]`** — User formally approved `ADR-P00-001..009`, `P00–P12` roadmap (`P09–P12` tentative long-term milestones), `P01-A/B/C` plan, legacy reconciliation, and security remediation scope, authorizing `P01-A-01` only.

### `P01` — Engineering Foundation (`P01-A` Security, `P01-B` Reliability, `P01-C` Frontend Foundation) *(`[ACTIVE — P01-A-01 Accepted (d0a43874 / CI 49842962887); P01-A-02 Implemented Locally Pending Source Review & Hosted CI; P01-A-03+ Paused]`)*
- **User Value**: Safe multi-tenant foundation — zero leaked keys, zero host RCE, zero client XSS, zero session wipes on reload, canonical frontend state/API transport, and `< 400 KB` gz fast startup.
- **Deliverables**: `P01-A-01` (`ACCEPTED`), `P01-A-02` (`ACCEPTED` 2026-12-18 @ `0a7d1686` / CI `50281544767`), `P01-A-03..06`, `P01-B-01..02` *(expanded for deterministic persistence, explicit states, cancellation & interruption recovery)*, `P01-C-01..04` *(unified API transport & canonical frontend provider/model/session state; **mandatory `find-skills` / equivalent discovery check before frontend foundation starts** `[APPROVED 2026-12-18 — DOCS-ONLY PLANNING]`)* (see Section 12). Future **Advanced Agent Security** controls (prompt injection defenses, tool-output sanitization, egress/sandbox security policy hardening) extend `P01-A` through `P06` and `P08` `[APPROVED FUTURE ROADMAP REQUIREMENT — NOT YET IMPLEMENTED]`.
- **Predecessors**: `P00` Approval Gate.
- **Non-Goals**: Visual redesign (`P03-A`), Streamdown/Shiki Worker swap (`P03-B`), or `pgmq` worker fleet (`P04`).
- **Security & Perf**: Zero secrets in `dist/`, zero host `child_process`/`os.tmpdir()`, strict RLS (`txWithUser`), fail-closed CSP/DOMPurify/KaTeX/Mermaid, initial entry JS `<= 400 KB` gz.
- **Verification & Measurable Criteria**: All `SEC-01..08`, `REL-01..02`, `FE-SEC-01..02`, `FE-STR-01`, `FE-PERF-01` pass against real test Postgres (`DATABASE_URL`); `agentActivityPersistence.test.ts` Tests 7–18 pass.
- **Rollback**: Feature flags (`REQUIRE_DURABLE_PERSISTENCE`, `ENABLE_DB_SSE_REPLAY`, `USE_EXECUTION_TOOLS=false`); never roll back secret/XSS/RCE closures.

### `P02` — Agent Intelligence, Execution, Streaming & Basic Verification (`P02-A/B/C/D`)
- **User Value**: Reliable tool-calling free-first/BYOK models with Adaptive Token Budget Management, **Fast Mode & Adaptive Latency Optimization**, **Dynamic Tool Intelligence**, live web search/fetch & remote MCP tools, unified error normalization, smooth flicker-free streaming with reconnect recovery, and verified execution results.
- **Predecessors**: `P01` Completion Gate.
- **Deliverables**: `P02-A` (Unified Model Gateway + Model Capability & Provider Registries + **Adaptive Token Budget Management** + **Fast Mode & Adaptive Latency Optimization** `[APPROVED FUTURE ROADMAP REQUIREMENT]` + Credit/Quota-Aware Recovery + Privacy/ZDR Routing + Unified Error Contract), `P02-B` (Official MCP Client + Web Search/Fetch + **Dynamic Tool Intelligence / Progressive Tool Discovery & Programmatic Tool Calling Prep** `[APPROVED FUTURE ROADMAP REQUIREMENT]` + Tool Permissions + Minimal Skills Registry), `P02-C` (`BaseStreamEvent v1` End-to-End Streaming Engine + Actual Usage/Finish Reason + Transient/Durable Replay + 8-State Cancel + Unified Error Normalization + **Adaptive Latency Streaming Optimizations** + `Streamdown`/`Virtuoso` POCs), `P02-D` (Basic Deterministic Result Verification + Reusable Provider Contract & Reliability Test Suite).
- **Non-Goals**: Major Chat-First UI redesign (`P03-A`), autonomous cron (`P07`), multi-agent (`P10`).
- **Acceptance**: `FE-STR-02`, `FE-STR-03`, `FE-PERF-02` (`<= 30` React commits/sec, `< 16ms` render frame), `>= 1` live remote MCP tool + web tool + OpenAI-compat tool stream E2E pass, provider contract suite + adaptive token budget acceptance suite (`Sec 13.1`) pass, `0` silent fake-success tool completions or silent unsupported-provider Gemini fallbacks.

### `P03` — Functional Agent MVP & Chat-First Product Experience (`P03-A/B/C`)
- **User Value**: Daily-driver Universal Personal Cloud AI Agent in a responsive Chat-First UI with rich safe blocks, file uploads, inline approvals, and downloadable artifacts.
- **Predecessors**: `P02` Completion Gate.
- **Deliverables**: `P03-A` (Chat-First Shell + Lazy Inspector Drawer hiding `WorkspaceTab`/`WorkspaceTerminal` by default + **mandatory design research, owner-reviewed interactive prototype gate prior to broad redesign, visual regression checks, and WCAG AA accessibility** `[APPROVED 2026-12-18 — DOCS-ONLY PLANNING]`), `P03-B` (Typed `ContentBlock` Unified Renderer + Shiki Worker + Virtualized Timeline + Isolated Artifact Preview Sandbox Origin), `P03-C` (Inline Approvals, Attachments, Python Sandbox Document/Data Processing, `Supabase Storage` Signed Artifacts, Cited Research, Chat Coding, Basic Persistent Context).
- **Acceptance**: Playwright E2E `FE-E2E-01` passes across desktop/mobile; sandboxed HTML/SVG preview passes cross-origin XSS penetration checks; E2E cited research & file/artifact workflow passes cleanly.

### `P04` — Durable Background Execution & Persistent Workspace Foundation (`M16` + `M18`)
- **User Value**: Agent continues long-running multi-step work when browser closes/device sleeps, with **Durable Execution & Side-Effect Reconciliation**, **Dynamic Tool Intelligence**, and durable project files, snapshots, and Git continuity across sandboxes/sessions.
- **Predecessors**: `P03` Completion Gate.
- **Deliverables**: Durable job queue (`pgmq` or justified equivalent), worker execution w/ leases & idempotency, persistent task checkpoint/resume, **Durable Execution & Side-Effect Reconciliation** (idempotency keys, outbox/ledger reconciliation for external mutations) `[APPROVED FUTURE ROADMAP REQUIREMENT]`, **Dynamic Tool Intelligence & Programmatic Tool Calling Sandbox Execution** `[APPROVED FUTURE ROADMAP REQUIREMENT]`, background cancellation distinct from SSE disconnect, bounded parallel DAG steps in single `AgentRuntime`, and **Persistent Workspace Layer** (durable project FS/snapshots/Git state decoupled from ephemeral sandbox compute lifecycle).
- **Acceptance**: Kill worker & close browser mid-task → job resumes idempotently from checkpoint with zero duplicate side effects; terminate ephemeral sandbox → workspace files/Git diff restore intact into new sandbox.

### `P05` — Advanced Cognitive Intelligence: Hybrid RAG, Memory & Critic/Verifier (`M07` + `M08` + `M09`)
- **User Value**: Agent accurately recalls personal/project history, searches documents deeply via **CAG and KAG Integration** + hybrid retrieval, manages long contexts via **Context Engineering**, learns safely from experience, and self-critiques/repairs errors before reporting completion.
- **Predecessors**: `P04` Completion Gate.
- **Deliverables**: Hybrid lexical + `pgvector` HNSW search + **CAG (Cache-Augmented Generation) & KAG (Knowledge-Augmented Generation / Knowledge Graph)** integration `[APPROVED FUTURE ROADMAP REQUIREMENT]` + N+1 batching + reranking + incremental project indexing; Multi-tier Memory (`Personal/Project/Episodic/Semantic/Procedural`) + Memory Inbox + User Correction/Expiration UI + Governed `PromotionService` under RLS; **Context Engineering** (dynamic context selection, compaction, tokenizer accuracy `LEG-TD-04`, token-budget-aware assembly) `[APPROVED FUTURE ROADMAP REQUIREMENT]`; **M09 Critic & Verifier Engine** (`Verify -> Critique -> Bounded Repair/Replan`).
- **Acceptance**: Hybrid + CAG/KAG retrieval beats vector-only baseline; zero cross-tenant memory/knowledge leaks; Critic catches intentional seeded failures cleanly within bounded retry cap (`<= 3` repairs).

### `P06` — Managed Browser, Connectors & Safe External Integrations (`M15` + Connectors)
- **User Value**: Secure OAuth integrations (GitHub, Google Drive, Notion, Gmail) and managed Playwright browser research when structured APIs/MCP cannot reach a site, guarded by **Advanced Agent Security** policies.
- **Predecessors**: `P05` Completion Gate (or `P04` if connector scope requires only core auth/queue).
- **Deliverables**: Encrypted OAuth connector vault, scoped external-action consent policies, isolated managed Playwright browser runner (strict API/MCP preference policy), **Advanced Agent Security** (indirect prompt-injection defenses, connector egress/domain policy, tool/content isolation) `[APPROVED FUTURE ROADMAP REQUIREMENT]`. Full OS Computer Use remains `DEFER`red until explicit `P06` isolation gate passes.
- **Acceptance**: Connector token scoping & external-write confirmation tests pass; Playwright egress/sandbox SSRF & prompt-injection containment tests pass.

### `P07` — Automation & Autonomous Agents (`M16` Scheduled/Proactive)
- **User Value**: Recurring scheduled briefings, event/webhook-triggered workflows, proactive alerts, and escalation approvals with hard spend/action guardrails.
- **Predecessors**: `P04` + `P06`.
- **Deliverables**: `pg_cron`/scheduler triggers, durable autonomous goals, approval escalation policies, user notification channels, hard budget/rate caps & emergency pause switch.
- **Acceptance**: Scheduled trigger executes unattended under user budget caps; sensitive actions pause cleanly awaiting approval.

### `P08` — Evaluation Platform, Small-Model Optimization & Public Readiness (`M13` + Public Scale)
- **User Value**: Verified production reliability, **Agent Evaluation & Observability**, **Advanced Agent Security** verification, **Fast Mode & Adaptive Latency Optimization**, multi-tenant quota fairness, billing readiness if enabled, and boosted task reliability on free/small models.
- **Predecessors**: `P05` + `P07` (foundational evals run continuously from `P01`).
- **Deliverables**: **Agent Evaluation & Observability Platform** (`M13` automated golden benchmark suite, regression dashboards, OpenTelemetry/structured trace analytics, token/latency scorecards) `[APPROVED FUTURE ROADMAP REQUIREMENT]`, small-model harness optimization, **Fast Mode latency SLAs**, **Advanced Agent Security** adversarial/red-team evaluation gates `[APPROVED FUTURE ROADMAP REQUIREMENT]`, per-user quotas/rate limiting, billing hooks if desired, load & multi-tenant verification.
- **Acceptance**: Multi-tenant load test passes with zero cross-tenant leaks; golden benchmark meets target pass thresholds before public onboarding.

### `P09–P12` — Tentative Long-Term Platform & Research Milestones *(`[APPROVED STRICTLY AS TENTATIVE LONG-TERM MILESTONES — NOT IMMEDIATE COMMITMENTS]`)*
- **`P09` — External Agent Gateway & API Platform (`M17`)**: Distinct `External Clients -> DevGenie` APIs (OpenAI-compat Chat/Responses, Native Session/Task/Stream/Tool/Memory/Artifact APIs, scoped developer API keys, Kilo/Cline/Roo/Claude Code adapters, external MCP endpoints). *Gate: `P08` quotas & stable contracts.*
- **`P10` — Advanced Multi-Agent Intelligence (`M10`)**: Specialist agents (Planner/Executor/Verifier), supervisor delegation, shared TaskGraphs/context, scoped agent memory, conflict resolution — reusing single authoritative `AgentRuntime` & permission boundaries. *Gate: `P08` single-runtime benchmarks.*
- **`P11` — Agent OS & Platform Ecosystem (`M19`)**: Unified lifecycle across runtime, gateways, skills marketplace, persistent workspaces, user-defined profiles, and reusable workflows. *Gate: `P09` + `P10` stability.*
- **`P12` — Advanced AI Research & Technology Integration (`M20`)**: Controlled POC experiments (`RES-06..08`: GraphRAG, test-time compute optimization, narrow module-specific fine-tuning/distillation ONLY if memory/retrieval/verification/eval datasets prove positive ROI). *Gate: Strict measurable benchmark lift.*

---

## 10. Milestone Dependency Graph (`[ACYCLIC DAG]`)

```text
P00 (Audit & Approval Gate)
 ├──> P01-A (Security & Provenance) ──> P01-B (DB Reliability & Replay/Cancel)
 │         │                                 │
 │         └───────> P01-C (FE XSS & Modular Foundation) <───┘
 │                                 │
 │                         [P01 Completion Gate]
 │                                 │
 ├──> P02-A (Model Gateway) ───┬──> P02-B (MCP / Web / Skills) ──> P02-D (Basic Verification)
 │                             └──> P02-C (Unified Streaming Engine) ─────────┘
 │                                                                            │
 │                                                                    [P02 Completion Gate]
 │                                                                            │
 └──> P03-A (Chat-First UI) + P03-B (Content Renderer) ──> P03-C (Agent MVP & Artifacts)
                                                                              │
                                                                      [P03 Completion Gate]
                                                                              │
                                                           P04 (Durable Queue + Persistent Workspace)
                                                                              │
                                                 ┌────────────────────────────┴──────────────────────────┐
                                                 v                                                       v
                                     P05 (Hybrid RAG, Memory & Critic/Verifier)             P06 (Browser & OAuth Connectors)
                                                 │                                                       │
                                                 └────────────────────────────┬──────────────────────────┘
                                                                              v
                                                                 P07 (Automation & Autonomous Workflows)
                                                                              │
                                                                              v
                                                                 P08 (Eval Platform & Public Readiness)
                                                                              │
                                          ┌───────────────────────────────────┼───────────────────────────────────┐
                                          v                                   v                                   v
                            P09 (External Agent Gateway)       P10 (Multi-Agent Intelligence)      P12 (AI Research / Fine-Tuning POC)
                                          └───────────────────┬───────────────┘
                                                              v
                                                 P11 (Agent OS & Platform Ecosystem)
```

---

## 11. Implementation Sequence (`P01` Strict Order)

1. **Immediate Containment *(Deployment Hygiene — Owner Action Before Code Changes)***: Rotate exposed `GEMINI_API_KEY` if ever deployed publicly; lock `/api/proxy`, `/api/execute`, `/api/workspace/*`; disable `USE_NOTION_BRAIN_LEARNING` in web deploy env; configure dedicated test `DATABASE_URL` + `JWT_SECRET`/`ENCRYPTION_MASTER_KEY`/`APP_URL`.
2. **Highest-Priority `P01-A` & `P01-C` Containment *(Sequential Priority Order)***:
   1. `P01-A-01` (client-side secret exposure removal, bundle sanitization & public asset hygiene)
   2. `P01-A-02` (fail-closed sandbox isolation & host RCE/FS/Judge0 removal)
   3. `P01-C-01` (immediate frontend SVG/Mermaid/KaTeX/iframe XSS remediation)
   4. `P01-A-05` (Developer Brain runtime isolation — Invariant 17)
   5. `P01-A-06` (config, TLS `rejectUnauthorized`, non-destructive migration lifecycle, `public/assets/aistudio/` cleanup & provenance)
3. **Authentication, Ownership & Tenant Isolation**:
   6. `P01-A-03` (JWT/RBAC/OAuth state/PKCE & SSRF protection)
   7. `P01-A-04` (BYOK isolation, AES-256-GCM, shared guest UUID `'00000000-...'` & `users.limit(1)` removal, `knowledge_nodes.user_id` + tenant RLS migration `drizzle/0004`)
4. **Coordinated `P01-B` / `P01-C` Foundation**: `P01-B-01` + `P01-B-02` (read-only startup schema readiness check, durable DB sessions/events/cancel/checkpoints with dual `textSnapshotSeq`/`lastDurableSeq` cursors) coordinated with `P01-C-02` (`apiClient` + unified SSE), `P01-C-03` (modular boundaries + tokens), `P01-C-04` (`<= 400 KB` gz lazy splits + perf instrumentation).
5. **Integration & Strengthened Test Verification**: Run separated `unit`, `db-integration`, `auth-security`, and `sse-reconnect` suites against real test `DATABASE_URL` (`SEC-01..08`, `REL-01..02`, `FE-SEC-01..02`, `FE-STR-01`, `FE-PERF-01`, strengthened `agentActivityPersistence` Tests 1–18).
6. **`P01` Completion Gate**: Zero critical vulns open; test DB integration suite green; bundle `<= 400 KB` gz.
7. **`P02` Implementation Planning Confirmation**: Confirm `P02-A/B/C/D` adapter & dual-cursor streaming contracts before coding `P02`.

---

## 12. Detailed `P01-A`, `P01-B`, and `P01-C` Task Plans (`[PROPOSED — IMPLEMENTATION-READY]`)

### 12.1 Strict Non-Overlapping Ownership Matrix Across `P01-A / P01-B / P01-C`

| Shared Boundary | Authoritative Owner | Coordinated Collaborator(s) | Forbidden Duplicate Work |
|---|---|---|---|
| **Client XSS / Sanitization / Preview Sandbox** | **`P01-A`** *(security policy)* + **`P01-C-01`** *(React/DOMPurify/Mermaid/KaTeX implementation)* | None | Do NOT fix XSS again in `P03-B`; `P03-B` builds atop `P01-C-01` wrappers. |
| **SSE Auth Hygiene (`?token=` removal)** | **`P01-A-03`** *(rejects URL tokens server-side & adds ticket/header auth)* | **`P01-C-02`** *(removes `?token=` from `agentSessionService.ts` / `useChatSessions.ts`)* | Do NOT build separate custom auth fetchers per view. |
| **Session & Event Persistence vs Stream UI** | **`P01-B-01 / P01-B-02`** *(DB schema, `execution_runs`, `agent_events`, `after_seq`/watermark API)* | **`P01-C-02 / P01-C-03`** *(single frontend `sseTransport` + canonical `sessionId`)* | Frontend must NEVER create secondary `PUT /user/state` session overwrite loops. |
| **Client Build Secrets & Env Boundaries** | **`P01-A-01`** *(removes Vite `define` + client `@google/genai`)* + **`P01-A-06`** *(reviews `VITE_*`, `dotenv/config`, `vercel.json`)* | **`P01-C-04`** *(verifies `dist/` entry size & chunks)* | Zero direct `GoogleGenAI` or secret literals in `src/client/`. |

---

### 12.2 `P01-A`: Security Remediation & Configuration Provenance (6 Tasks)

#### Task `P01-A-01`: Client-Side Secret Removal, Build Sanitization, Review Corrections (`RC-01..RC-09`) & Final Acceptance Fixes (`FINAL-01..FINAL-08`) *(`[ACCEPTED 2026-12-17 — Commit d0a438743092be044285e7a4cf44dbfbd112279f / CI Run 49842962887]`)*
1. **Stable Task ID**: `P01-A-01`
2. **Objective**: Eliminate `GEMINI_API_KEY`, `@google/genai` SDK exposure, and unreviewed internal prompt artifacts from browser assets; remediate `RC-01..RC-09` from `9fab982` and `FINAL-01..FINAL-08` from `7222ea6` / CI run `49836867993`; separate public/server build outputs; and establish reproducible cross-platform CI verification.
3. **Problem Statement**: Prior code exposed `GEMINI_API_KEY` in client Vite assets; `9fab982` left SSRF, weak JWT/guest fallback, shared-key governance, validation/media honesty, retry, bundle-separation, boot-import, and CI gaps (`RC-01..RC-09`); and `7222ea6` failed hosted CI run [`49836867993`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/49836867993) on `npm ci` lockfile drift (`FINAL-01`) alongside unsupported provider fallthrough to Gemini (`FINAL-02`), ephemeral `crypto.randomBytes` JWT fallback + missing role-claim shared-key bypass (`FINAL-03`), `decryptKey()` returning ciphertext on failure (`FINAL-04`), `Promise.race` upstream timeout & arbitrary-key POST retry (`FINAL-05`), incomplete `ENCRYPTION_MASTER_KEY`/sourcemap/sentinel verification (`FINAL-06`), silent audit zeroing (`FINAL-07`), and shell interpolation/CI parity gaps (`FINAL-08`).
4. **Source Evidence (Pre-Fix → Hardened State)**: Fixed `package.json`, `package-lock.json`, `vite.config.ts`, `.gitignore`, `tsconfig.json`, `.github/workflows/ci.yml`, `src/server/{server.ts,lib/{jwtConfig,googleEndpointGuard,session,encryption}.ts,services/{llmService.ts,agentIntegration/{AgentIntegrationService,planning/PlanExecutionService}.ts},controllers/{utils,KeyAndAiHelperController,AuthController,ChatController,AdminController,UserController,WorkspaceController,AgentSessionController,KnowledgeController,ModelController}.ts,utils/agentErrorFormatter.ts}`, `src/client/{services/{apiClient,geminiService,types}.ts,hooks/{useValidation,useChatSessions}.ts,components/{views/KeysView,ChatWindow}.tsx,pages/DevEngine.tsx,utils/agentErrorDiagnostics.ts}`; added `scripts/{clean,report-npm-audit,run-ci-verification}.mjs`; updated `scripts/verify-build-security.mjs` and `src/server/tests/{p01a01Unit,p01a01SecretIsolation}.test.ts`.
5. **Existing Reusable Modules**: Server `/api/chat` proxy (`ChatController.ts`), `apiClient`, Drizzle `txWithUser` (`utils.ts`), `jose` HS256 JWT verification, `decrypt`/`encrypt` (`encryption.ts`).
6. **Implemented Changes (`2026-12-16`)**:
   - **`RC-01..RC-09` Baseline**: Removed Vite `define` secret injection & client `@google/genai`, relocated `public/assets/aistudio/Paste_*`, enforced strict Google HTTPS origin guard, explicit `VALID`/`INVALID`/`UNVERIFIED` key validation, strict image bounds/`501` deferred video + secret redaction, `dist/` vs `server-build/server.cjs` separation (`404` on `/server.cjs*`, `/server-build/*`, `/.env*`), and zero eager `db/index.ts`/`di.ts` controller imports.
   - **`FINAL-01` (Lockfile Synchronization)**: Reconciled `package-lock.json` cleanly via `npm install --package-lock-only` (without `--force`/`--legacy-peer-deps`) adding `@types/katex`, `katex`, `rehype-katex`, `remark-math`, `commander`, and transitive math/HTML deps; verified clean `rm -rf node_modules && npm ci` (`exit 0`, `624` packages).
   - **`FINAL-02` (Provider Routing Containment)**: `llmService.ts` enforces `SUPPORTED_SERVER_PROVIDERS = ['google', 'openai', 'openrouter']`, throws `UnsupportedProviderError` (`400 UNSUPPORTED_PROVIDER`) before `GoogleGenAI` or Google origin checks; `/api/chat`, `utils.ts` (`resolveGoogleApiKey` / `determineRoutingStrategy`), `AgentIntegrationService`, and `PlanExecutionService` reject unsupported providers (e.g., `nvidia`, `ollama`) fail-closed before credential fallback or Gemini retry cascades; error formatters classify `UNSUPPORTED_PROVIDER`/`CREDENTIAL_DECRYPT_FAILED`/generic `400` as `BAD_REQUEST` without unconditional Gemini advice.
   - **`FINAL-03` (Deterministic Fail-Closed JWT & Role Claims)**: Removed hardcoded fallback strings and `crypto.randomBytes(32)` runtime secret generation from `session.ts`, `utils.ts`, and controllers; missing/weak `JWT_SECRET` fails closed with `503 AUTH_CONFIG_UNAVAILABLE`; `AuthController` emits explicit `role` claims; `KeyAndAiHelperController` rejects tokens missing `role` (`403`) for shared server keys unless an authoritative resolver verifies `ADMIN`.
   - **`FINAL-04` (Strict Credential Decryption)**: Added `CredentialDecryptionError` and `decryptKeyStrict()` in `encryption.ts` (`decryptKey()` now returns `''` rather than raw ciphertext); `/api/chat`, `PlanExecutionService`, and `KeyAndAiHelperController` propagate `422 CREDENTIAL_DECRYPT_FAILED` without calling providers or falling back to shared keys.
   - **`FINAL-05` (Real Cancellation, Slot Accounting & POST Retry Safety)**: `KeyAndAiHelperController` + `llmService` propagate real `AbortSignal` into `@google/genai` `models.list`, `countTokens`, and `generateContent` (`fetch` RequestInit), distinguish `499 REQUEST_CANCELLED` vs `504 UPSTREAM_TIMEOUT` vs `502`, and hold the per-user concurrency slot until the upstream promise actually settles; `apiClient.ts` restricts `POST` retries exclusively to `verifiedIdempotent === true` AND inclusion in `VERIFIED_IDEMPOTENT_POST_ENDPOINTS` (currently empty `Set()`).
   - **`FINAL-06` (Complete Secret Scanning & Cross-Platform Clean/CI)**: `scripts/verify-build-security.mjs` scans full contents of browser `dist/`, `server-build/server.cjs`, `server-build/server.cjs.map`, and `api/index.js` for `ENCRYPTION_MASTER_KEY`, `ENCRYPTION_KEY`, `SESSION_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `JWT_SECRET`, `DATABASE_URL`, `NOTION_PAT`, `E2B_API_KEY`, OAuth secrets, OpenAI/OpenRouter keys, and `CI_SENTINEL_SECRET`; `--require-sentinels`/`CI_REQUIRE_SENTINELS=true` fails closed; replaced `rm -rf` with Node `scripts/clean.mjs` and added `scripts/run-ci-verification.mjs`.
   - **`FINAL-07` & `FINAL-08` (Honest Audit & CI Hardening)**: Created `scripts/report-npm-audit.mjs` distinguishing `AUDIT_COMPLETED`, `AUDIT_FOUND_VULNERABILITIES`, `AUDIT_UNAVAILABLE`, and `AUDIT_FAILED` without defaulting failures to zero; updated `.github/workflows/ci.yml` to assign `${{ github.* }}` expressions via `env:`, enforce `ENCRYPTION_MASTER_KEY` + `--require-sentinels`, preserve `npm ci` + Node 22 LTS, and summarize exact non-DB CI boundaries honestly.
7. **Affected Files**: `package.json`, `package-lock.json`, `vite.config.ts`, `.gitignore`, `.github/workflows/ci.yml`, `scripts/{clean,report-npm-audit,run-ci-verification,verify-build-security,verify-bundle-size}.mjs`, `src/server/{server.ts,lib/{jwtConfig,googleEndpointGuard,session,encryption}.ts,services/{llmService.ts,agentIntegration/{AgentIntegrationService,planning/PlanExecutionService}.ts},controllers/{utils,KeyAndAiHelperController,AuthController,ChatController,AdminController,UserController,WorkspaceController,AgentSessionController,KnowledgeController,ModelController}.ts,utils/agentErrorFormatter.ts,tests/{p01a01Unit,p01a01SecretIsolation}.test.ts}`, `src/client/{services/{apiClient,geminiService,types}.ts,hooks/{useValidation,useChatSessions}.ts,components/{views/KeysView,ChatWindow}.tsx,pages/DevEngine.tsx,utils/agentErrorDiagnostics.ts}`, `docs/archive/aistudio/Paste_*`.
8. **Dependencies**: None (`P00` approved & `P01-A-01` authorized `2026-12-16`).
9. **Security Implications & Remaining Scope Limitations**:
   - Full non-Google server adapters (`nvidia`, `ollama`, etc.) stay unimplemented until `P02-A`; `/api/chat` fails closed (`400 UNSUPPORTED_PROVIDER`).
   - Authoritative RBAC/OAuth PKCE/SSRF routes (`AdminController`, `ModelController`, `WorkspaceController`, `AgentSessionController`) and AES-256-GCM/RLS (`txWithUser`, `keyId` across chat) remain scheduled for `P01-A-03` & `P01-A-04`.
   - If a remote network stream/mock ignores `AbortSignal` until completion, the controller prevents concurrency exhaustion conservatively by retaining the user slot until settlement (`P01-B`/`P04` provides durable job lifecycle).
   - `apiClient.ts` `VERIFIED_IDEMPOTENT_POST_ENDPOINTS` stays empty until backend idempotency deduplication lands in `P01-B`/`P06`.
   - **Owner rotation of any previously exposed `GEMINI_API_KEY` remains required.**
10. **Database Impact**: None.
11. **Migration Considerations**: Video generation returns `501 DEFERRED`; shared server key requires `ALLOW_SHARED_SERVER_GEMINI_KEY=true` + verified `ADMIN` role; unsupported non-Google providers return `400 UNSUPPORTED_PROVIDER`.
12. **Feature Flags**: `ALLOW_SHARED_SERVER_GEMINI_KEY` (default `'false'`).
13. **Rollback Strategy**: Keep security fail-closed; never re-enable `define` secret injection, `dist/server.cjs`, ephemeral production JWT fallback, or silent Google routing.
14. **Required Test Environments**: Local Node 22.24.0 / npm 10.9.9 / TypeScript / Vite / Express harness (no live DB or paid upstream needed).
15. **Unit & Endpoint Tests**: `npm run test:unit` (`11/11` PASS) & `npm run test:security` (`17/17` PASS).
16. **Integration Tests**: Ephemeral Express HTTP route tests inside `p01a01SecretIsolation.test.ts` (including `/api/chat` provider containment, helper timeout/AbortSignal slot retention, missing-role shared-key rejection, and static `404` checks).
17. **Regression Tests (`SEC-01` PASS)**: Clean `npm ci` + `npm run verify:ci` + hosted GitHub Actions CI run `49842962887` (`d0a43874`).
18. **Acceptance Criteria**: **ACCEPTED** (`d0a438743092be044285e7a4cf44dbfbd112279f` / CI run `49842962887`).
19. **Definition of Done**: Satisfied and independently accepted.
20. **Relative Complexity**: Medium.
21. **Blockers**: None (accepted).
22. **Explicit Non-Goals**: Implementing `P01-A-02..06`, `P01-B`, `P01-C`, Adaptive Token Budget Manager (`P02-A`), Unified Model Gateway (`P02-A`), Notion mutations, or `git init`/`git push`.

#### Task `P01-A-02`: Fail-Closed Cloud Sandbox Execution & Host FS Isolation *(`[THIRD REVIEW TARGETED CORRECTIONS (R06.1 & R08.1) IMPLEMENTED LOCALLY 2026-12-18 — INDEPENDENT RE-REVIEW AND HOSTED CI PENDING; PRIOR REVISIONS b2893757, e696781e, df0405c REQUIRE RE-REVIEW]`)*
1. **Stable Task ID**: `P01-A-02`
2. **Objective**: Eliminate all host OS command execution, host filesystem reads/writes, and unconsented `ce.judge0.com` redirects in favor of strict fail-closed cloud sandboxing behind an abstract provider-agnostic contract.
3. **Problem Statement**: Legacy code executed host `os.tmpdir()`, `child_process.exec`/`spawn('bash')`, host `fs.*`, and public `https://ce.judge0.com/submissions` whenever `E2B_API_KEY` was absent or local workspace paths were passed, while `AgentSessionController` still accepted spoofable `x-workspace-user-id`/`x-session-user-id` headers and frontend tabs masked sandbox errors with fake `'READY'` / `'Default Workspace'` fallbacks. Independent review 1 (`b2893757`, CI `50146993739`) identified `R01`–`R04`; independent review 2 (`e696781e`, CI `50151237540`) passed `R01` and `R02` statically and identified `R05`–`R08`; independent review 3 (`df0405c`, CI `50277920537`) passed `R05` and `R07` statically and requested targeted fixes **`R06.1`** (strict termination confirmation vs `null`/`undefined`/malformed kill responses & non-optimistic `wait()`/`cleanup()` reconciliation) and **`R08.1`** (complete streaming secret redaction across split positions `1..L-1`, env-derived secrets, generic patterns `gh[pousr]_`/`ntn_`/`postgres(ql)://`, overlapping secrets, push chunking, and fallback tail truncation).
4. **Source Evidence (Pre-Fix → Hardened State)**: Remediated `src/agent/{workspace/{SandboxContract.ts,WorkspaceTypes.ts,index.ts},session/AgentSessionEvents.ts,changes/ChangeSetTypes.ts}`, `.env.example`, `src/server/config/sandboxConfig.ts`, `src/server/services/agentIntegration/AgentFeatureFlags.ts`, `src/server/workspace/{workspacePolicy,activeCommandRegistry,boundedOutput,E2BWorkspace,E2BWorkspaceProvider}.ts`, `src/server/services/{workspace/WorkspaceService.ts,changes/ChangeSetService.ts,session/AgentSessionService.ts,agentIntegration/{AgentIntegrationService,execution/{ToolExecutionAdapter,ExecutionIntegrationService},planning/PlanExecutionService}.ts}`, `src/server/controllers/{WorkspaceController,ChatController,AgentSessionController}.ts`, `src/server/utils/agentErrorFormatter.ts`, `src/client/{utils/agentErrorDiagnostics.ts,services/workspaceService.ts,components/{CodePreview,WorkspaceTab,workspace/WorkspaceTerminal}.tsx}`, `package.json`, `.github/workflows/ci.yml`, `scripts/{run-ci-verification,verify-build-security}.mjs`, and `src/server/tests/{p01a01Unit,p01a01SecretIsolation,p01a02SandboxIsolation}.test.ts`.
5. **Existing Reusable Modules**: `WorkspaceProvider` (`src/agent/workspace/`), `ExecutionPipeline`, `PermissionValidator`, `ResultNormalizer`, `AgentSession`.
6. **Implemented Changes (`2026-12-17..2026-12-18`, incl. `R01`–`R08` & Targeted `R06.1` / `R08.1`)**:
   - **Abstract Vendor-Agnostic Contract (`src/agent/workspace/SandboxContract.ts`, `WorkspaceTypes.ts`)**: Defined `SandboxProvider`, `SandboxHandle`, `SandboxCapabilities`, `CommandTerminationReport`, `CommandCancellationResult`, `BulkCancellationResult`, `TerminationState`, typed `SandboxErrorCode` (incl. `CONFLICT` `409`) / `SandboxError`, and bounded truncation fields (`truncated`, `stdoutTruncated`, `stderrTruncated`), keeping `0` vendor SDKs and `0` host `fs`/`child_process` imports in `src/agent/`.
   - **R01 — Fail-Closed Filesystem & Ancestor Validation (`workspacePolicy.ts`, `E2BWorkspace.ts`)**: *(Passed static review `e696781e`.)*
   - **R02 — Execution Ownership & SSE Isolation (`WorkspaceService.ts`, `PlanExecutionService.ts`, `AgentIntegrationService.ts`, `WorkspaceController.ts`, `ToolExecutionAdapter.ts`)**: *(Passed static review `e696781e`.)*
   - **R03 & R06 / R06.1 — Strict Termination Confirmation & Non-Optimistic Settlement (`activeCommandRegistry.ts`, `E2BWorkspace.ts`, `WorkspaceService.ts`, `AgentIntegrationService.ts`, `WorkspaceController.ts`, `workspaceService.ts`, `WorkspaceTab.tsx`, `WorkspaceTerminal.tsx`)**: Verified installed E2B SDK contracts (`@e2b/code-interpreter@2.5.0` / `e2b@2.24.0`: `CommandHandle.kill(): Promise<boolean>`, `Commands.kill(pid): Promise<boolean>`, `Sandbox.kill(): Promise<void>`); added `classifyProviderKillResult()` so `handle.kill()` and `commands.kill(pid)` confirm termination ONLY on strict `=== true` (returning `unconfirmed` for `false` and `unknown` with `confirmed: false` for `undefined`, `null`, strings, numbers, objects, or missing methods); added `didRemoteProcessActuallyExitOnWaitError()` so `runCommand()` (`waitPromise` and `lateHandle.wait()`) and `executeCode()` only reconcile unresolved records on actual settlement or `CommandExitError` (never deleting unresolved state on transport/timeout failures); added bounded `5000ms` timeout and strict `sandbox.kill()` contract check + multi-user `observedUserIds` cleanup in `E2BWorkspace.cleanup()` so unresolved records are cleared only on confirmed sandbox death.
   - **R04 & R07 — Unified Per-Command Termination Coordination (`E2BWorkspace.ts`)**: *(Passed static review `df0405c`.)* Single `coordinateTermination()` coordinator + `inFlightTermination` promise; `executeCode()` honestly reports `unknown` / `providerCancellationSupported: false`.
   - **R05 — GitGuardian Incident `43439385` & CI/Test Credential Hygiene**: *(Passed static review `df0405c`.)* Unobfuscated placeholder negative test preserved with inline documentation; CI/test harnesses use runtime `crypto.randomBytes` + `::add-mask::`.
   - **R08 & R08.1 — Complete Streaming Secret Redaction (`workspacePolicy.ts`, `boundedOutput.ts`, `E2BWorkspace.ts`)**: Extracted shared `collectSandboxSecrets()` with explicit bounds (`MIN_TRACKED_SECRET_LENGTH = 8`, `MAX_TRACKED_SECRET_LENGTH = 1024`, `MAX_CONTIGUOUS_SECRET_LENGTH = 8192`) so `BoundedStreamAccumulator` tracks both `SERVER_SECRET_ENV_NAMES` (`process.env.*`) and explicit secrets identically; fixed `findTrailingSecretPrefixStart()` to match every prefix length `1 .. L - 1` (eliminating `split < 3` leaks) and all 7 generic token families (`AIza`, `e2b_`, `sk-`, `gh[pousr]_`, `ntn_`, `Bearer `, `postgres(ql)://`); added `findProtectedHoldbackIndex()` preventing overlapping secrets/tokens from slicing complete secrets before redaction; bounded `> MAX_TAIL_HOLDBACK_CHARS` generic overflow tails with token-continuation absorption without leaking split chunks; chunked large `push()` payloads in UTF-16-surrogate-safe `32 KiB` slices stopping immediately upon truncation; trimmed incomplete trailing secrets in `pushFallback()` across `inspectBudget`; preserved ordinary text streaming without indefinite stalls and post-`close()` gating.
   - **Frontend Truthfulness & Build Security (`agentErrorDiagnostics.ts`, `workspaceService.ts`, `CodePreview.tsx`, `WorkspaceTerminal.tsx`, `WorkspaceTab.tsx`, `verify-build-security.mjs`)**: Propagates structured diagnostics, uses Bearer `apiClient.stream()`, surfaces truthful remote termination/truncation states, and bans `E2B_API_KEY`/`SANDBOX_PROVIDER` markers in browser builds.
7. **Affected Files**: Listed in item 4 above.
8. **Dependencies**: `P01-A-01` accepted (`d0a43874`); `E2B_API_KEY` required only for live E2B POC smoke verification (`RES-04`), not for local fail-closed security gates.
9. **Security Implications & Remaining Scope Limitations**:
   - Eliminates host RCE, server secret reading via filesystem tools, ancestor/target symlink exposure, unauthenticated execution/SSE access, registry collisions, false `undefined`/`null` remote termination claims, optimistic wait-rejection cleanup, duplicate `handle.kill()` races, unbounded command output, split-secret leaks at `1..L-1` or fallback cut points, late post-settlement stream mutations, and spoofable workspace ownership headers.
   - **Documented Streaming Tracked Bounds (`R08.1`)**: Streaming cross-chunk tail tracking covers secrets of length `8..1024` chars (`MIN_TRACKED_SECRET_LENGTH`..`MAX_TRACKED_SECRET_LENGTH`), avoiding corruption of short English substrings and bounding tail lookback memory to `1024` chars; contiguous single-chunk matching covers explicit secrets up to `8192` chars (`MAX_CONTIGUOUS_SECRET_LENGTH`), and URL pattern `[^\s'"]+` intentionally treats semicolons inside connection strings as URL content.
   - **Provider RPC TOCTOU Limitation**: Separate RPCs (`getInfo` + `read`/`write`) mitigate symlinks while concurrent cross-RPC TOCTOU races remain an upstream provider SDK limit.
   - **`runCode` Cancellation Limitation**: `@e2b/code-interpreter` `runCode()` aborts client HTTP streams without confirming remote Jupyter kernel termination; `executeCode()` exposes `terminationState: 'unknown'` accurately until provider SDKs support confirmed interrupt/kill RPCs.
   - `E2BWorkspaceProvider` is the initial POC sandbox adapter behind `SandboxProvider` (alternative providers like Daytona/Modal remain `P02+`).
   - `WorkspaceService` workspace/execution ownership tracking remains process-local in-memory until `P01-B-01` adds `execution_runs` and `change_sets` DB tables.
   - Full centralized JWT middleware, RBAC, OAuth PKCE, and `/api/proxy` SSRF hardening remain scoped to `P01-A-03`.
10. **Database Impact**: None (durable `execution_runs` & `change_sets` land in `P01-B-01`).
11. **Migration Considerations**: Local and deployed environments running terminal/file/code execution tools fail closed with structured `EXECUTION_DISABLED` / `SANDBOX_UNAVAILABLE` errors unless `USE_EXECUTION_TOOLS=true` and valid cloud sandbox credentials (`E2B_API_KEY`) are configured.
12. **Feature Flags**: `USE_EXECUTION_TOOLS` (emergency global kill-switch, default `'false'`) & `SANDBOX_PROVIDER` selector (`'e2b'`); fail-closed host isolation is never toggleable off.
13. **Rollback Strategy**: Set `USE_EXECUTION_TOOLS=false` to freeze execution tools; never restore host `child_process`, host `fs.*`, or Judge0 fallbacks.
14. **Required Test Environments**: Local Node `22.24.0` / npm `10.9.9` + mocked `E2B` SDK harness (`SEC-02`); `E2B_API_KEY` unset locally (optional live `RES-04` POC).
15. **Unit & Endpoint Tests**: `npm run test:unit` (`11/11` PASS) & `npm run test:security` (`17/17` PASS).
16. **Integration Tests**: Mocked E2B lifecycle, strict kill contract (`handle.kill` & `commands.kill(pid)` & `sandbox.kill`), non-optimistic `CommandExitError` vs transport wait reconciliation, ancestor/target symlink escape, `ActiveCommandRegistry`, unified kill/wait race coordination, complete `1..L-1` streaming secret redaction across env + explicit + all generic patterns, `ChangeSetService`, `ToolExecutionAdapter`, and `ExecutionPipeline` integration tests in `p01a02SandboxIsolation.test.ts` (live E2B POC `RES-04` not executed locally while `E2B_API_KEY=false`).
17. **Regression Tests (`SEC-02` PASS — `28/28` top-level cases + `414` parameterized `R06.1`/`R08.1` regression subcases)**: `npm run test:sandbox-security` verifies Categories `A1–I2` + `J1–J4` + `K1–K5` + **`L1` (`R06.1`)** + **`L2` (`R08.1`)**, alongside `123`-file sentinel build clean against `E2B_API_KEY` & `SANDBOX_PROVIDER`.
18. **Acceptance Criteria**: `0` reachable host `child_process`, `os.tmpdir()`, host `fs.*`, or unconsented `judge0.com` calls; `SEC-02` (`28/28` + `414` parameterized subcases), `typecheck`, `build`, `test:build-security -- --require-sentinels`, and `verify:ci` pass cleanly.
19. **Definition of Done**: Third review targeted corrections (`R06.1` & `R08.1`) implemented locally (`2026-12-18`); **`INDEPENDENT RE-REVIEW AND NEW HOSTED CI VERIFICATION PENDING`**.
20. **Relative Complexity**: High.
21. **Blockers**: Hosted CI verification for the corrected revision blocked in exported snapshot (`HAS_DOT_GIT=false`); live E2B POC check blocked locally while `E2B_API_KEY=false` (does not block `P01-A-02` gate).
22. **Explicit Non-Goals**: Implementing `P01-A-03..06`, `P01-B-01..02`, `P01-C-01..04`, durable project FS snapshots (`P04`), or Daytona/Modal production adapters (`P02+`).

#### Task `P01-A-03`: Authentication, RBAC, OAuth State/PKCE & SSRF Protection
1. **Stable Task ID**: `P01-A-03`
2. **Objective**: Enforce centralized JWT authentication, strict role/ownership checks, OAuth CSRF/origin security, and SSRF protection across all backend routes.
3. **Problem Statement**: Spoofable `x-workspace-user-id`/`x-session-user-id` & `default_user` fallbacks, unauthenticated `/api/models/*` mutations & `/workspace/*` routes, unauthed SSE with `ACAO: *`, open SSRF `/api/proxy`, `?token=` query auth, missing OAuth `state`, wildcard `postMessage('*', ...)`, raw `githubToken` returned on `/auth/me`, and hardcoded admin email auto-promotion.
4. **Source Evidence**: `AdminController.ts:17-56, 69-134`, `AuthController.ts:25, 56, 100, 150, 166, 174-501`, `ModelController.ts:192-269`, `WorkspaceController.ts:14-32, 509-606`, `AgentSessionController.ts:10-38, 344-378`, `KnowledgeController.ts:347+`, `SettingsModal.tsx:28`, `KnowledgeView.tsx:155`.
5. **Existing Reusable Modules**: `jose` JWT verification, `users.role`, `AuthController` password & OAuth handlers (`ADR-P00-004` keeps existing auth instead of bundled Supabase Auth migration).
6. **Proposed Changes**:
   - Create centralized `src/server/middleware/auth.ts` (`requireAuth`, `requireAdmin`) failing closed if `JWT_SECRET` is unset in non-test production mode; purge `resolveUserId()` header-spoof & `default_user` bypasses.
   - Remove or restrict `POST /api/proxy` (`requireAdmin` + HTTPS allowlist + private/loopback/link-local/`169.254.169.254` DNS/IP block + `redirect: 'manual'`); remove `?token=` auth on `/admin/logs`.
   - Protect `/api/models/*` mutating routes (`requireAuth` + `requireAdmin`) and all `/workspace/*` & SSE `/api/agent/session/:id/events` routes (auth + ownership + strict `APP_URL` CORS).
   - Add signed HMAC OAuth `state` + PKCE (`S256`) in `AuthController`; lock `postMessage` `targetOrigin` to verified `APP_URL`; omit raw `githubToken` from `/auth/me`; delete hardcoded `'nguyensihuynsh711@gmail.com'` RBAC checks across server & client.
7. **Affected Files**: New `src/server/middleware/auth.ts`, `AdminController.ts`, `AuthController.ts`, `ModelController.ts`, `WorkspaceController.ts`, `AgentSessionController.ts`, `KnowledgeController.ts`, `SettingsModal.tsx`, `KnowledgeView.tsx`.
8. **Dependencies**: Coordinates with `P01-C-02` for frontend SSE Bearer header / single-use ticket support.
9. **Security Implications**: Closes authentication bypass, privilege escalation, SSRF metadata theft, and OAuth token interception.
10. **Database Impact**: Optional one-time SQL admin role seed replacing hardcoded email.
11. **Migration Considerations**: Any legacy frontend call without Bearer token or sending raw `?token=` fails cleanly with `401` (coordinated with `P01-C-02`).
12. **Feature Flags**: None (hard security enforcement).
13. **Rollback Strategy**: Route-level `403` maintenance disable on regression; never re-enable header spoofing, `*` `postMessage`, or open proxy.
14. **Required Test Environments**: Local Express HTTP test harness.
15. **Unit Tests**: JWT validation, SSRF IP/CIDR/redirect validator tests, OAuth `state`/PKCE tests.
16. **Integration Tests**: Express route RBAC & OAuth callback flows.
17. **Regression Tests**: **`SEC-03`**, **`SEC-04`**, **`SEC-05`**, **`SEC-06`** (`401`/`403` unauth/non-admin/cross-tenant spoofed header, `169.254.169.254`/`127.0.0.1`/302-redirect SSRF rejected, forged OAuth state rejected, `/auth/me` omits `githubToken`).
18. **Acceptance Criteria**: 100% protected endpoints require verified JWT + ownership/RBAC; `0` hardcoded admin emails; `/api/proxy` locked; OAuth enforces `state` + PKCE + exact origin.
19. **Definition of Done**: `SEC-03`..`SEC-06`, `npm run lint`, and `npm run build` pass.
20. **Relative Complexity**: High.
21. **Blockers**: Production deploy requires `JWT_SECRET` & `APP_URL` set.
22. **Explicit Non-Goals**: Replacing JWT/OAuth with Supabase Auth (`DEF-05` deferred evaluation).

#### Task `P01-A-04`: Credential Isolation, AES-256-GCM Encryption, Guest Identity Removal & Tenant RLS Ownership
1. **Stable Task ID**: `P01-A-04`
2. **Objective**: Eliminate cross-tenant API key substitution, weak CBC crypto, shared system guest identity (`00000000-...`) & `users.limit(1)` session hijacks, and missing/dropped RLS ownership policies.
3. **Problem Statement**: `utils.ts` and `PlanExecutionService.ts` fall back across Admin and other users' DB keys (`resolveFallbackGoogleApiKey` + `'default'`); `encryption.ts` uses CBC with `JWT_SECRET`/dev literal and returns plaintext on decrypt failure; `AgentSessionService`, `ConversationMessageService`, and `run-sql-migration.ts` hardcode shared guest UUID `'00000000-0000-0000-0000-000000000000'` (`system_guest@devgenie.local`) and fall back to `users.limit(1)`; `run-sql-migration.ts:13` drops `knowledge_nodes.user_id` & weakens RLS; `ChatController` rating lacks ownership; `schema.ts` omits `userId`/RLS on `experience_records` and uses `using: true` on `knowledge_*`.
4. **Source Evidence**: `utils.ts:54-107, 181`, `PlanExecutionService.ts:161, 211`, `encryption.ts:3-54`, `AgentSessionService.ts:133, 361-370, 1005-1051`, `ConversationMessageService.ts:298, 388-475`, `run-sql-migration.ts:13-18, 61-65`, `ChatController.ts:1254-1280`, `schema.ts:129-227`.
5. **Existing Reusable Modules**: `txWithUser` (`utils.ts`), Drizzle `pgPolicy`, `drizzle/` SQL migration pipeline.
6. **Proposed Changes**:
   - Remove cross-user & Admin key lookups (`resolveFallbackGoogleApiKey`, `'default'`) from `utils.ts` and `PlanExecutionService.ts`; strictly isolate User BYOK (`WHERE userId = caller`) vs explicit governed App Shared Key fallback.
   - Upgrade `encryption.ts` to authenticated **AES-256-GCM** (`gcm1::` prefix) backed by required `ENCRYPTION_MASTER_KEY`; fail closed by throwing on decrypt errors; support bounded legacy `enc::` re-encryption migration helper.
   - Eliminate hardcoded shared guest identity `'00000000-0000-0000-0000-000000000000'` and ALL `select().from(users).limit(1)` fallbacks in `AgentSessionService`, `ConversationMessageService`, and `run-sql-migration.ts`. Enforce authenticated caller ownership on session, message, execution, activity, workspace, artifact, `findSessionByWorkspace`, and `PUT /messages/:id/rating`; disable anonymous guest execution/persistence by default (fail closed `401`) unless an explicitly scoped, time-bounded ephemeral guest policy is approved later.
   - Remove destructive `ALTER TABLE knowledge_nodes DROP COLUMN IF EXISTS user_id CASCADE` & permissive RLS override; author controlled SQL migration `drizzle/0004_tenant_rls_isolation.sql` preserving `knowledge_nodes.user_id`, adding `experience_records.user_id` + RLS (`api_keys`, `custom_skills`, `user_preferences`, `experience_records`, `messages` `UPDATE`), and tightening `knowledge_nodes`/`knowledge_proposals` (`userId` ownership or explicit `is_public` flag) across restarts.
7. **Affected Files**: `utils.ts`, `PlanExecutionService.ts`, `encryption.ts`, `AgentSessionService.ts`, `ConversationMessageService.ts`, `run-sql-migration.ts`, `ChatController.ts`, `DurableExperienceStore.ts`, `schema.ts`, new `drizzle/0004_tenant_rls_isolation.sql`.
8. **Dependencies**: `P01-A-03` (verified caller `userId`), `P01-A-06` (non-destructive migration lifecycle), `DATABASE_URL` test DB for live RLS verification.
9. **Security Implications**: Prevents cross-user credential theft, silent wrong-tenant DB attachment, shared guest collision, RLS erosion on boot, and ciphertext tampering.
10. **Database Impact**: Schema change (`experience_records.user_id`, preserved `knowledge_nodes.user_id`/`is_public`) + Postgres RLS policies + retirement of shared guest row `'00000000-...'`.
11. **Migration Considerations**: Audit/quarantine or explicitly reassign any legacy rows owned by `'00000000-...'`; preserve `knowledge_nodes.user_id` across restarts; legacy `enc::` rows prompt re-entry or auto-upgrade on read when legacy secret explicitly provided.
12. **Feature Flags**: None.
13. **Rollback Strategy**: Forward-fix migration + pre-migration SQL snapshot backup.
14. **Required Test Environments**: Local Node crypto unit harness + dedicated Test PostgreSQL (`DATABASE_URL`).
15. **Unit Tests**: AES-256-GCM round-trip, tamper/corrupt ciphertext throws, User A never gets User B/Admin keys, unauthenticated/guest session ownership rejects `401`/`403` without `00000000-...` or `limit(1)` fallback.
16. **Integration Tests**: Live `txWithUser` RLS verification across 2 test users (`User A` queries `0` rows of `User B`), negative cross-user session/activity/execution/SSE/cancel/workspace/artifact checks, plus app restart verifying `knowledge_nodes.user_id` & RLS remain intact.
17. **Regression Tests**: **`SEC-07`** (cross-user key/session/execution/workspace isolation, no guest `00000000-...` fallback, invalid ciphertext failure, multi-tenant RLS & restart survival checks).
18. **Acceptance Criteria**: `0` cross-tenant key/session/memory/knowledge queries, `0` hardcoded `00000000-...` / `users.limit(1)` fallbacks, `knowledge_nodes.user_id` + RLS preserved across restarts, authenticated GCM encryption active.
19. **Definition of Done**: Migration `0004` applies cleanly on test Postgres; `SEC-07`, `npm run lint`, and `npm run build` pass.
20. **Relative Complexity**: High.
21. **Blockers**: Live SQL/RLS test execution blocked locally until `DATABASE_URL` test instance is configured.
22. **Explicit Non-Goals**: Per-user token billing/quotas (`P02-A` / `P08`).

#### Task `P01-A-05`: Developer Brain Isolation (Invariant 17 Enforcement)
1. **Stable Task ID**: `P01-A-05`
2. **Objective**: Strictly isolate Notion & `docs/brain/` Developer Brain from end-user chat prompts, tool runs, and learning promotions (resolving Notion Brain governance tasks cleanly).
3. **Problem Statement**: `USE_NOTION_BRAIN_LEARNING = true` currently injects Notion Developer Brain records into user chat prompts (`AgentIntegrationService.ts:314-321`) and pushes user tool/plan learning/rejections to `NotionBrainDestination` (`ExecutionIntegrationService.ts:43-49`).
4. **Source Evidence**: `AgentFeatureFlags.ts:10`, `AgentIntegrationService.ts:314-321`, `ExecutionIntegrationService.ts:43-49, 196-207, 276-295`, `BrainIntegrationBridge.ts`, `NotionBrainDestination.ts`, Notion governance tasks (`3f7fb68a...a08b` & `...1b0d`).
5. **Existing Reusable Modules**: `DurableBrainDestination` interface (`src/agent/promotion/`), `NotionBrainService` (kept strictly for offline developer CLI tools).
6. **Proposed Changes**: Set `USE_NOTION_BRAIN_LEARNING: false` default; add explicit runtime guard blocking `BrainIntegrationBridge` & `NotionBrainDestination` from user-facing HTTP/SSE/agent execution contexts regardless of `NOTION_PAT` env presence; route user runtime learning promotions to per-user Postgres/noop runtime sink (`P05` expands governed user memory). Preserve `test_*brain*.cjs` & Notion Brain CLI scripts strictly under explicit `DEV_BRAIN_CLI` context.
7. **Affected Files**: `AgentFeatureFlags.ts`, `AgentIntegrationService.ts`, `ExecutionIntegrationService.ts`, `BrainIntegrationBridge.ts`, `NotionBrainDestination.ts`.
8. **Dependencies**: None.
9. **Security Implications**: Eliminates user-prompt cross-contamination with internal engineering architecture and stops user PII/chat runs from leaking into developer Notion DBs.
10. **Database Impact**: None.
11. **Migration Considerations**: Developer Brain CLI scripts (`test_validate_brain.cjs`) continue functioning independently.
12. **Feature Flags**: Runtime Brain bridge disabled unconditionally in user web runtime; `DEV_BRAIN_CLI` explicit opt-in for dev tooling only.
13. **Rollback Strategy**: Keep runtime Notion hooks permanently severed.
14. **Required Test Environments**: Local Node test harness with mock `NOTION_PAT`.
15. **Unit Tests**: Assert runtime fails/skips Notion Brain injection even if env sets `NOTION_PAT` + `USE_NOTION_BRAIN_LEARNING`.
16. **Integration Tests**: Full `AgentIntegrationService` + `ExecutionIntegrationService` turn assertion.
17. **Regression Tests**: **`SEC-08`** — mock `NOTION_PAT` & run chat/plan execution → assert `0` calls to Notion API (`readContextForTask`, `writeCandidateLearning`, `recordAuditLog`) and `0` Brain strings in system prompt.
18. **Acceptance Criteria**: Complete Invariant 17 isolation in runtime + verified `test_validate_brain.cjs` passing.
19. **Definition of Done**: `SEC-08` & `test_validate_brain.cjs` pass; clears preconditions to update both open Notion Brain Governance Tasks once executed.
20. **Relative Complexity**: Low.
21. **Blockers**: `P00` Approval Gate.
22. **Explicit Non-Goals**: User Runtime Memory UI (`P03-C` / `P05`) or Notion MCP user connector (`P06`).

#### Task `P01-A-06`: Configuration, DB Lifecycle & TLS, Public Assets, Skill Scope & Repo Provenance Review *(Section 7.2 Mandatory Task)*
1. **Stable Task ID**: `P01-A-06`
2. **Objective**: Eliminate destructive startup DB DDL and unverified DB TLS, clean unreviewed `public/assets/aistudio/` artifacts, formalize `dotenv/config` & env validation, verify Vite/Vercel build provenance, and secure test tracking via `.gitignore`.
3. **Problem Statement**: `src/server/db/index.ts:55-59` auto-runs `runDatabaseMigrations(pool)` on startup, which executes `ALTER TABLE knowledge_nodes DROP COLUMN IF EXISTS user_id CASCADE` & weakens RLS (`run-sql-migration.ts:13-18`); **8** files under `src/server/db/*.ts` set `ssl: { rejectUnauthorized: false }`; `public/assets/aistudio/Paste_*` leaks internal prompts into `dist/`; `dotenv/config` & `find-skills` sit in `.gitignore`/repo; and `.git/` + `tests/m06-*` are absent in this snapshot (`P00` `.gitignore` narrowed to unblock official test tracking).
4. **Source Evidence**: `src/server/db/index.ts:44,55-59`, `src/server/db/run-sql-migration.ts:13-82`, `run-add-{model,pinned,rating}-column.ts:14`, `run-upgrade-admin.ts:14`, `debug-proposals.ts:14`, `add-missing-columns.ts:13`, `public/assets/aistudio/Paste_*`, `src/server/{server,serverless}.ts:1`, `NotionBrainProvider.ts:1`, `.gitignore`, `skills-lock.json`, `vercel.json`, `package.json`.
5. **Existing Reusable Modules**: `.env.example`, `vercel.json`, `NotionBrainProvider.ts`, `drizzle/` SQL migration pipeline.
6. **Proposed Changes**:
   - **Remove destructive startup migrations**: Remove `runDatabaseMigrations(pool)` invocation from `src/server/db/index.ts` server boot and remove destructive `DROP COLUMN IF EXISTS user_id CASCADE` + guest seed SQL from `run-sql-migration.ts`. Move schema management strictly into controlled, versioned transactional Drizzle migrations (`drizzle/0004_*.sql`) run via explicit pre-deploy CLI step with DB backup, rollback SQL, and before/after integrity checks. Enforce separation of **migration DB role** (DDL privileges only during controlled migrations) from **runtime DB role** (least-privilege app role that cannot alter schema or bypass RLS).
   - **Verify DB TLS**: Audit and replace `ssl: { rejectUnauthorized: false }` across all **8** `src/server/db/*.ts` files with verified TLS (`rejectUnauthorized: true` + `DATABASE_SSL_CA` / `PGSSLROOTCERT` for production Supabase/Postgres; explicit localhost-only dev exemption).
   - **Remove unreviewed public assets**: Audit and remove/relocate `public/assets/aistudio/Paste_*` out of `public/` so Vite `dist/` never copies internal AI Studio prompts into served assets.
   - **Evaluate `dotenv/config` & startup env**: Retain `dotenv/config` in local `server.ts` & dev CLI `NotionBrainProvider.ts`, make safe/no-op in `serverless.ts`, add `src/server/config/env.ts` failing fast in `production` on missing secrets (`JWT_SECRET`, `ENCRYPTION_MASTER_KEY`, `DATABASE_URL`), verify strict `VITE_*` prefixing, audit `.agents/`/`.claude/`/`agent/` exclusions from Vercel bundles, verify non-empty `dist/` + `api/index.js`, and retain narrowed `.gitignore` tracking official tests (`src/server/tests/**`, `tests/**`) while ignoring root `/test_*.{ts,cjs,mjs,json,js}` scripts.
7. **Affected Files**: `src/server/db/index.ts`, `src/server/db/run-sql-migration.ts`, all `src/server/db/{run-*,debug-proposals,add-missing-columns}.ts`, `src/server/server.ts`, `src/server/serverless.ts`, `src/server/services/brain/NotionBrainProvider.ts`, `public/assets/aistudio/*`, `.env.example`, `.gitignore`, `vercel.json`, new `src/server/config/env.ts`.
8. **Dependencies**: Coordinates with `P01-A-01`, `P01-A-03`, `P01-A-04`, and `P01-B-01`.
9. **Security Implications**: Eliminates automatic startup data/RLS destruction, MITM risk on Postgres TLS, public prompt artifact leaks, missing-secret insecure defaults, and accidental bundling of `.env`/dev skills.
10. **Database Impact**: Separates migration-time DDL from runtime DML/RLS pool and preserves `knowledge_nodes.user_id`.
11. **Migration Considerations**: Document explicit `npm run db:migrate` CLI runbook and `DATABASE_SSL_CA` / least-privilege runtime DB role setup in `.env.example` & deploy docs.
12. **Feature Flags**: None.
13. **Rollback Strategy**: Keep startup env/TLS warnings only in explicit `NODE_ENV=development` localhost mode; never re-enable automatic startup DDL or `rejectUnauthorized: false` in production.
14. **Required Test Environments**: Local Node + Vite build + mocked `NODE_ENV=production` boot test + test Postgres TLS check.
15. **Unit Tests**: Env validator tests (`NODE_ENV=production` missing `JWT_SECRET`/`ENCRYPTION_MASTER_KEY` throws), DB TLS config unit test (`rejectUnauthorized !== false` for non-local hosts), startup boot test confirming `0` DDL statements executed on import/boot.
16. **Integration Tests**: Verify `serverless.ts` imports cleanly without `.env` on disk; verify `dist/` & `api/index.js` non-empty and free of dev tooling/prompts.
17. **Regression Tests**: Assert `dist/`, `api/index.js`, and `public/` contain `0` `.env`, `.claude/`, `NOTION_PAT`, or `Paste_*` artifacts; verify runtime DB user cannot alter tables or bypass RLS.
18. **Acceptance Criteria**: `0` startup DDL runs in `db/index.ts`, `0` `rejectUnauthorized: false` in production DB paths, `0` `Paste_*` files in `public/`/`dist/`, `npm run build` outputs verified, `.gitignore` tracks official suites cleanly.
19. **Definition of Done**: Env/TLS/no-DDL unit tests + build artifact & redacted scans pass; provenance checklist updated.
20. **Relative Complexity**: Medium.
21. **Blockers**: Vercel production CI logs needed only if external platform upload step fails outside local build.
22. **Explicit Non-Goals**: Rebuilding git history from non-existent `.git` metadata.

---

### 12.3 `P01-B`: Reliability & Persistence Foundation (2 Tasks)

#### Task `P01-B-01`: Durable Canonical Sessions, Messages, Activities, Executions & ChangeSets
1. **Stable Task ID**: `P01-B-01`
2. **Objective**: Replace serverless-unsafe in-memory authoritative `Map`s and destructive `PUT /user/state` wipes with durable PostgreSQL persistence and non-destructive startup readiness verification.
3. **Problem Statement**: `AgentSessionService` falls back to heap `Map` / silent `null`; `UserController.ts:136` deletes & reinserts all user sessions wiping messages & `AgentSession` metadata; `ChangeSetService` & `activeExecutions` lack DB tables; `DurableExperienceStore` silently returns fake success IDs on DB failure; `db/index.ts` silently alters schema on boot (`run-sql-migration.ts:13`); `agentActivityPersistence.test.ts` Test 7 fails without DB.
4. **Source Evidence**: `AgentSessionService.ts:36, 941-1097`, `ConversationMessageService.ts:123, 284-382`, `UserController.ts:134-164`, `ChangeSetService.ts:36-41`, `AgentIntegrationService.ts:145`, `DurableExperienceStore.ts:31-39`, `src/server/db/index.ts:55-59`, `agentActivityPersistence.test.ts:183-193`.
5. **Existing Reusable Modules**: `AgentSession`, `sessions` & `messages` tables, `ConversationMessageService.saveMessage` upsert logic.
6. **Proposed Changes**:
   - Remove silent in-memory production fallback in `AgentSessionService`/`ConversationMessageService` (`fail explicitly` when DB unreachable; unit tests use explicit injected mock repo).
   - Add read-only **startup readiness verification** checking required tables, migration version, and active RLS policies on boot WITHOUT modifying production schema (`P01-A-06`).
   - Replace destructive `delete(sessions)` in `UserController.ts:136` with scoped idempotent upserts preserving `workspaceId`, `executionId`, `goalId`, `planId`, `activeModel`, `status`, `metadata`.
   - Add Postgres tables (`execution_runs`, `change_sets`) with `userId` + RLS so executions and diffs survive cold starts/restarts.
   - Fix `DurableExperienceStore` silent error return and split/strengthen `agentActivityPersistence.test.ts` into clean unit tests (mock repo) vs real-Postgres DB integration tests (Tests 7–18 without cache masking).
   - **Runtime Reliability Expansion (`FINAL-10` — `[PROPOSED]`)**: Enforce explicit, persisted execution state machines, deterministic interruption/cancellation outcomes, prevention of lost or duplicate records, and independent restoration of messages, activities, and execution results across cold starts.
7. **Affected Files**: `AgentSessionService.ts`, `ConversationMessageService.ts`, `UserController.ts`, `ChangeSetService.ts`, `AgentIntegrationService.ts`, `DurableExperienceStore.ts`, `src/server/db/index.ts`, `schema.ts`, `drizzle/0004_*.sql`, `src/server/tests/*`.
8. **Dependencies**: `P01-A-04` (ownership & RLS), `P01-A-06` (non-destructive migration pipeline), `DATABASE_URL` test PostgreSQL.
9. **Security Implications**: Eliminates cross-tenant leakage during session persistence, preserves `knowledge_nodes.user_id` & RLS across restarts, & maintains message/execution audit integrity.
10. **Database Impact**: New `execution_runs` & `change_sets` tables + RLS policies + read-only boot verification.
11. **Migration Considerations**: Additive transactional migration with backup/rollback & integrity verification; existing `sessions`/`messages`/`knowledge_nodes` rows preserved intact across restarts.
12. **Feature Flags**: `REQUIRE_DURABLE_PERSISTENCE` (`true` in production; injected repository for isolated unit tests).
13. **Rollback Strategy**: Additive tables remain backward compatible; preserve `UserController` upsert fix and non-destructive boot permanently.
14. **Required Test Environments**: Dedicated Test PostgreSQL (`DATABASE_URL`) + Node unit mocks.
15. **Unit Tests**: Injected-repo unit tests (`AgentSession`, `UserController` upsert logic, readiness probe check).
16. **Integration Tests**: Cold-start/new-process `agentActivityPersistence` Tests 7–18 against real PostgreSQL (no global service cache masking) + migration data-preservation & RLS-survival test across simulated restart.
17. **Regression Tests**: **`REL-01`** — multi-instance reload of session/activities/executions/changesets + concurrent `PUT /user/state` verifying 0 dropped messages/metadata + `knowledge_nodes.user_id` & RLS intact post-restart.
18. **Acceptance Criteria**: Cross-instance `loadSession()` restores full session, messages, execution status, and changesets from DB; startup runs `0` destructive DDL; Tests 7–18 pass against Postgres.
19. **Definition of Done**: `REL-01`, `npm run lint`, & `npm run build` pass against real Postgres.
20. **Relative Complexity**: High.
21. **Blockers**: `DATABASE_URL` unset in local workspace (blocks integration test execution until configured).
22. **Explicit Non-Goals**: `pgmq` asynchronous background worker queue (`P04`).

#### Task `P01-B-02`: Safe SSE Reconnect, Cross-Instance Cancellation, Minimal Checkpoints & Resource Bounds
1. **Stable Task ID**: `P01-B-02`
2. **Objective**: Guarantee lossless SSE reconnect recovery without dropping durable tool/execution events, cross-instance server cancellation, minimal crash checkpoints, and bounded execution/memory limits.
3. **Problem Statement**: SSE events live only in process-local `EventEmitter` with no sequence cursor; `stopExecution` checks heap `activeExecutions` only; `reflectionLogs`/`learningLogs` grow unbounded; loops/payloads/timeouts lack hard limits; unhandled errors hang streams; naive single-watermark replay risks dropping durable tool/execution events whose `seq <= snapshotSeq`.
4. **Source Evidence**: `AgentSessionService.ts:37, 420-460, 529-549`, `AgentIntegrationService.ts:150-202, 571`, `ExecutionIntegrationService.ts:36-37`, `AgentSessionController.ts:344-378`.
5. **Existing Reusable Modules**: `CheckpointStore`, `Restore`, `AgentSession` stable IDs, `AgentSessionService.cancelSession()`.
6. **Proposed Changes**:
   - Add append-only `agent_events (id, event_id, session_id, execution_id, seq, type, durability, payload, created_at)` with RLS & unique `(session_id, event_id)` / `(execution_id, seq)` for **durable lifecycle/tool/execution/activity/approval/artifact events**.
   - Define **Separate Dual Recovery Cursors** (*Critical Recovery Invariant*): **`textSnapshotSeq`** (monotonic watermark for transient assistant `messages.content` checkpoints) MUST be kept distinct from **`lastDurableSeq`** (authoritative durable cursor against `agent_events`). A canonical text snapshot MUST NEVER cause durable tool, execution, activity, approval, or artifact events with `seq <= textSnapshotSeq` to be dropped during recovery! Hydrate committed/durable records up to `lastDurableSeq`, hydrate assistant text snapshot at `textSnapshotSeq`, replay durable events from `lastDurableSeq` forward (and transient text deltas from `textSnapshotSeq` forward if in active buffer), and deduplicate deterministically by `eventId`/`seq` in strict per-execution `seq` order.
   - Implement durable cross-instance cancellation (`execution_runs.cancel_requested` checked inside `AgentIntegrationService` loop & `PlanExecutionService` step boundaries), explicitly separating browser SSE close/tab-switch from explicit `POST .../cancel` (`Sec 7.4`).
   - Persist minimal `execution_checkpoints` using `CheckpointStore`/`Restore` before multi-step/destructive actions; enforce `maxToolLoops <= 10`, request timeout ceiling matching Vercel Fluid Compute, stdout byte caps, bounded/removed `static reflectionLogs/learningLogs` (`TECHNICAL_DEBT #1, #2`), and structured SSE error/terminal frames.
7. **Affected Files**: `AgentSessionService.ts`, `AgentSessionController.ts`, `AgentIntegrationService.ts`, `ExecutionIntegrationService.ts`, `PlanExecutionService.ts`, `schema.ts`, `drizzle/0004_*.sql`, new DB checkpoint/event store adapters.
8. **Dependencies**: `P01-B-01`, `P01-A-03`, `DATABASE_URL`.
9. **Security Implications**: Prevents infinite cost/token loops, memory DoS leaks, and cross-session event leaks during reconnect.
10. **Database Impact**: `agent_events` & `execution_checkpoints` tables (with retention/TTL cleanup index).
11. **Migration Considerations**: Additive tables; initial `P01-C` SSE transport consumes canonical `session.status`, `text.delta`, `error`, `cancelled`, `done`, & dual-cursor (`textSnapshotSeq` + `lastDurableSeq`) recovery cleanly.
12. **Feature Flags**: `ENABLE_DB_SSE_REPLAY` rollout toggle.
13. **Rollback Strategy**: Toggle replay off to use full DB durable hydration + text snapshot while keeping DB `cancel_requested` guard active.
14. **Required Test Environments**: Test PostgreSQL (`DATABASE_URL`) + Express SSE integration harness.
15. **Unit Tests**: Dual-cursor (`textSnapshotSeq` vs `lastDurableSeq`) reconciliation unit tests (proving async tool/activity events with `seq <= textSnapshotSeq` are NEVER dropped), dedup/ordering tests, tool-loop cap tests, bounded ring-buffer tests.
16. **Integration Tests**: Cross-instance cancel (Instance B flags `cancel_requested` while Instance A executes → aborts within 1 step).
17. **Regression Tests**: **`REL-02`** — disconnect SSE mid-stream while concurrent tool/activity & text events emit → reconnect with `textSnapshotSeq` + `lastDurableSeq` → zero dropped durable tool/activity/approval/artifact events, zero duplicates, and closing SSE without `/cancel` leaves server execution running until terminal state.
18. **Acceptance Criteria**: `100%` reconnect deduplication & zero lost durable events across interleaved text/tool runs, cross-instance cancel works, static unbounded arrays removed, structured SSE error closure on failure.
19. **Definition of Done**: `REL-02`, `npm run lint`, & `npm run build` pass against test DB.
20. **Relative Complexity**: High.
21. **Blockers**: `DATABASE_URL` test instance required for DB replay/cancel verification.
22. **Explicit Non-Goals**: Full `BaseStreamEvent v1` tool-arg delta streaming & provider adapters (`P02-C`), background worker execution after HTTP response ends (`P04`).

---

### 12.4 `P01-C`: Frontend Engineering Foundation — Zero Large UI Redesign (4 Tasks)

#### Task `P01-C-01`: Immediate Frontend XSS Containment *(Coordinated `P01-A` Security Task)*
1. **Stable Task ID**: `P01-C-01`
2. **Objective**: Remediate confirmed client-side XSS vectors in untrusted SVG, Mermaid, KaTeX, and iframe preview rendering immediately during `P01` (never deferred to `P03`).
3. **Problem Statement**: `CodePreview.tsx` injects raw model `<svg>` via `dangerouslySetInnerHTML`, writes unconfigured Mermaid SVG via `innerHTML` without `securityLevel: 'strict'`, sets KaTeX `{ trust: true }`, and renders iframes with `allow-same-origin allow-scripts`.
4. **Source Evidence**: `CodePreview.tsx:25, 138, 242, 262, 297`, `P00.2 Sec 13.4`.
5. **Existing Reusable Modules**: `CodePreview.tsx`, `ChatMessage.tsx`, `mathUtils.ts`.
6. **Proposed Changes**: Adopt `dompurify` (`~7 KB` gz) to sanitize any rendered SVG/HTML fragments (stripping scripts, event handlers, foreignObjects/unsafe URIs); enforce `mermaid.initialize({ securityLevel: 'strict', ... })` + DOMPurify post-render; set KaTeX `{ trust: false, strict: 'warn' }` globally across `CodePreview` & `ChatMessage`; remove `allow-same-origin` from untrusted HTML/SVG sandbox iframes (`sandbox="allow-scripts"` opaque origin only).
7. **Affected Files**: `CodePreview.tsx`, `ChatMessage.tsx`, `src/client/utils/sanitize.ts` (new), `package.json` (`dompurify` + `@types/dompurify` upon P01 execution).
8. **Dependencies**: Coordinates strictly with `P01-A` (`Sec 7.1` & `7.7`); `P00` approval needed before installing `dompurify`.
9. **Security Implications**: Closes critical stored/reflected XSS via model output in trusted app origin.
10. **Database Impact**: None.
11. **Migration Considerations**: Valid SVG/math/Mermaid diagrams continue rendering normally; malicious `<script>`/`onload=`/`javascript:` links are stripped or sandboxed.
12. **Feature Flags**: None (mandatory security fix).
13. **Rollback Strategy**: Render raw source text fallback instead of HTML/SVG if sanitizer flags unexpected syntax; never restore `trust: true` or unsanitized `dangerouslySetInnerHTML`.
14. **Required Test Environments**: Node DOM/jsdom unit harness (and `Playwright` once added or headless browser test).
15. **Unit Tests**: `sanitize.ts` negative payload suite (SVG `onload`, `<script>`, `javascript:` links, Mermaid click injection).
16. **Integration Tests**: Component render verification of `CodePreview` & `ChatMessage`.
17. **Regression Tests**: **`FE-SEC-01`** — render `<svg onload="window.__xss=1"><script>window.__xss=2</script></svg>`, malicious Mermaid `javascript:` links, and `\href{javascript:...}` KaTeX → `__xss` never executes.
18. **Acceptance Criteria**: `0` unguarded `dangerouslySetInnerHTML` in `src/client/`, Mermaid `securityLevel: 'strict'`, KaTeX `trust: false`, zero `allow-same-origin allow-scripts` on untrusted previews.
19. **Definition of Done**: `FE-SEC-01`, `npm run lint`, & `npm run build` pass.
20. **Relative Complexity**: Medium.
21. **Blockers**: `P00` approval gate (for adding `dompurify`).
22. **Explicit Non-Goals**: Full `ContentBlock` visual redesign (`P03-B`).

#### Task `P01-C-02`: Centralized `apiClient`, Auth Hygiene & Unified SSE Ingestion Boundary
1. **Stable Task ID**: `P01-C-02`
2. **Objective**: Eliminate all raw `fetch()` bypasses, server imports in client code, `?token=` SSE URL leaks, and 6+ fragmented SSE parsers.
3. **Problem Statement**: `useChatSessions.ts:13` imports server `GoalPlanningService`; 10+ client files bypass `apiClient`; 6 stream consumers duplicate fragile `\n\n` splitting (`O(N²)` string copying, broken multi-byte UTF-8 chunks) and leak JWTs via `?token=` in `EventSource` URLs.
4. **Source Evidence**: `useChatSessions.ts:13, 1637`, `geminiService.ts:525-633, 1141-1251`, `agentSessionService.ts:356-410`, `workspaceService.ts:261-310, 378-399`, `OpenAICompatibleProvider.ts`, `OllamaProvider.ts`, `NvidiaProvider.ts`.
5. **Existing Reusable Modules**: `src/client/services/apiClient.ts`, `P01-B-02` `after_seq`/snapshot endpoint, `P01-A-03` auth middleware.
6. **Proposed Changes**:
   - Remove `src/server/` imports from `useChatSessions.ts`, `WorkspaceTab.tsx`, `AgentPanel.tsx` (extract pure shared DTOs to `src/shared/`).
   - Route every HTTP call (`DevEngine`, `Login`, `SettingsModal`, `CodePreview`, `AgentPanel`, `githubService`) through centralized `apiClient` with shared Bearer auth header, `401` handling, and typed errors.
   - Replace direct-from-browser provider stream loops (`OpenAICompatibleProvider`, `OllamaProvider`, `NvidiaProvider` per `LEG-USR-09`) cleanly with `/api/chat` proxy routing.
   - **Unified API Transport Consolidation (`FINAL-10` — `[PROPOSED]`)**: Standardize centralized authenticated transport with typed error envelopes, common request configuration, explicit timeout and safe retry policies, single `src/client/services/sseTransport.ts` (`fetch` + `ReadableStream` + `TextDecoder({ stream: true })` + CRLF/multi-line `data:` parser + `AbortController` + `Last-Event-ID`/`after_seq`) eliminating `?token=` URL leaks (`FE-SEC-02`), removing duplicate client request helpers where practical, and providing thin compatibility adapters without a full UI redesign.
7. **Affected Files**: `apiClient.ts`, new `sseTransport.ts`, new `src/shared/types/*`, `useChatSessions.ts`, `geminiService.ts`, `agentSessionService.ts`, `workspaceService.ts`, `DevEngine.tsx`, `SettingsModal.tsx`, `AgentPanel.tsx`, `WorkspaceTab.tsx`, `providers/*`.
8. **Dependencies**: Coordinates directly with `P01-A-03` & `P01-B-02`.
9. **Security Implications**: Removes JWTs from server access/browser logs (`?token=`), blocks client-side browser credential calls, enforces clean server/client build isolation.
10. **Database Impact**: None.
11. **Migration Considerations**: Existing chat/workspace/admin views keep identical UX while sharing one transport.
12. **Feature Flags**: None.
13. **Rollback Strategy**: Keep existing endpoint routes until `sseTransport` integration tests pass cleanly.
14. **Required Test Environments**: Node / browser-like `ReadableStream` unit harness + Express SSE test.
15. **Unit Tests**: `sseTransport` parser tests (CRLF `\r\n\r\n`, split UTF-8 surrogate pairs, partial JSON lines, abort cleanup).
16. **Integration Tests**: Live authenticated SSE stream + session switch + explicit cancel call vs closing stream (`Sec 7.4`).
17. **Regression Tests**: **`FE-SEC-02`** (`0` `?token=` URLs) & **`FE-STR-01`** (`0` `U+FFFD` corruption or dropped frames across fragmented UTF-8/CRLF streams).
18. **Acceptance Criteria**: `0` `src/server/` imports in `src/client/`, `0` `?token=` query URLs, `1` authoritative SSE transport.
19. **Definition of Done**: `FE-SEC-02`, `FE-STR-01`, `npm run lint`, & `npm run build` pass.
20. **Relative Complexity**: High.
21. **Blockers**: Coordinates with `P01-A-03` & `P01-B-02` backend routes.
22. **Explicit Non-Goals**: `rAF` 32ms batcher & full `BaseStreamEvent v1` tool-arg delta engine (`P02-C`).

#### Task `P01-C-03`: Modular Boundaries, Canonical Session Identity, State Separation & Design Tokens
1. **Stable Task ID**: `P01-C-03`
2. **Objective**: Untangle oversized client state (`DevEngine`, `useChatSessions`, `AgentPanel`), enforce single canonical `sessionId` and atomic provider/model/credential configuration, eliminate destructive `PUT /user/state` streaming collisions, add section error boundaries, and unify CSS design tokens.
3. **Problem Statement**: `DevEngine.tsx:1245` passes ~100 untyped `props: any`; `ChatProvider` & `useChatSessions.ts:1770` fire `PUT /api/user/state` every 300ms during token streaming; provider/model settings risk drift across components; `console.*` is globally monkey-patched; 9 `window.dispatchEvent` globals scatter state (incl. fragile `terminal:clear-logs`); `index.css` defines duplicate conflicting `@theme` blocks; single root `ErrorBoundary` risks whole-app crashes.
4. **Source Evidence**: `DevEngine.tsx:1245-1308`, `ChatWindow.tsx:20`, `Sidebar.tsx:9`, `useChatSessions.ts:1654-1827`, `ChatProvider.tsx:57-68`, `src/client/index.css:3-47`, `main.tsx:62`.
5. **Existing Reusable Modules**: `AuthProvider`, `SettingsProvider`, `ChatProvider`, `AgentSession` canonical `sessionId`.
6. **Proposed Changes**:
   - Split state cleanly: UI store (`zustand` slice for modal/drawer/composer draft — adopted strictly for clean selector ownership, NOT claimed as magic rerender cure without profiling), **single canonical frontend state** (`FINAL-10` — single source of truth for atomic provider/model/credential selection, consistent `sessionId` synced across Chat & Workspace without `sessionStorage` drift, runtime config validation, protection against stale async state updates and cross-session contamination, explicit `loading | empty | error | cancelled | completed` states — never duplicating authoritative model settings across unrelated components), and server state via `apiClient` hooks.
   - Replace ~100-field `chatProps: any` with strict TypeScript props (`no any`); fix `ChatMessage.tsx:119, 252, 327` bugs (`activeRemarkPlugins` wiring, operator precedence, `useMemo` deps) & wrap completed `ChatMessage` in `React.memo`.
   - Delete `PUT /api/user/state` streaming debounce loop (`useChatSessions.ts:1770`) — messages persist cleanly via message/session endpoints (`P01-B-01`); delete global `console.*` monkey-patch; replace fragile `window.dispatchEvent` channels (incl. `terminal:clear-logs` on new session `LEG-USR-06`) with deterministic canonical `sessionId` state subscriptions & cleanup on unmount.
   - Add section-level `ErrorBoundary` around Chat, Workspace Inspector, Terminal, and Settings; merge duplicate `@theme` blocks in `src/client/index.css` (`--color-accent-blue`, font tokens) + establish baseline mobile/desktop responsive grid without changing visual aesthetics.
7. **Affected Files**: `DevEngine.tsx`, `ChatWindow.tsx`, `ChatMessage.tsx`, `Sidebar.tsx`, `useChatSessions.ts`, `ChatProvider.tsx`, `WorkspaceTerminal.tsx`, `AgentPanel.tsx`, `src/client/index.css`, `src/client/stores/*` (new), `src/client/components/SectionErrorBoundary.tsx` (new).
8. **Dependencies**: `P01-B-01`, `P01-C-02` (`P00` approval for `zustand`).
9. **Security Implications**: Eliminates global `console.*` capture of sensitive tokens/errors and removes cross-surface state race conditions.
10. **Database Impact**: None (reduces redundant DB writes by killing 300ms `PUT /user/state` storm).
11. **Migration Considerations**: Preserves current user-facing layout (`Zero large UI redesign in P01`); fixes `terminal` reset on new session cleanly (`LEG-USR-06`).
12. **Feature Flags**: None.
13. **Rollback Strategy**: Incremental extraction per slice (`Settings`/`UI` → `Chat` → `Inspector`), keeping each `npm run build` green.
14. **Required Test Environments**: Node/RTL unit + jsdom harness.
15. **Unit Tests**: Canonical `sessionId` switch resets terminal slice & aborts prior subscriptions cleanly; `SectionErrorBoundary` isolates thrown child component without unmounting shell.
16. **Integration Tests**: Multi-message stream test confirming `0` `PUT /api/user/state` calls during token streaming.
17. **Regression Tests**: `MANUAL_TEST_PLAN.md` Sections 1–7 + new-session terminal clear verification.
18. **Acceptance Criteria**: `0` `props: any` bags on `ChatWindow`/`Sidebar`/`DevEngine`, `0` `console.*` overrides, `0` `PUT /user/state` calls per token, `1` canonical `@theme` block, section `ErrorBoundary`s active.
19. **Definition of Done**: Client unit tests, `npm run lint` (`0` errors, `no any`), & `npm run build` pass.
20. **Relative Complexity**: High.
21. **Blockers**: Coordinates with `P01-B-01` session upsert endpoints.
22. **Explicit Non-Goals**: Visual Chat-First layout redesign (`P03-A`), `Streamdown`/`Shiki` swap (`P03-B`).

#### Task `P01-C-04`: Lazy Loading, Startup Bundle Budget (`<= 400 KB` gz) & Baseline Perf Telemetry
1. **Stable Task ID**: `P01-C-04`
2. **Objective**: Reduce initial Chat entry JavaScript from `1,062.7 KB` gz (`3,571.5 KB` raw) to **`<= 400 KB` gzipped** (including transitive startup chunks!) and instrument real runtime TTI/TTFT/CPU/memory metrics.
3. **Problem Statement**: Zero route/feature splitting pulls Sandpack, `react-syntax-highlighter`, `@google/genai`, `jszip`, and 8 Workspace/Admin views into eager initial load; `main.tsx` injects synchronous `Buffer`/`global` polyfills; runtime TTFT/FPS/TTI are currently unmeasured.
4. **Source Evidence**: `App.tsx:1-5`, `DevEngine.tsx:1-101`, `CodePreview.tsx:4, 12`, `main.tsx:9-58`, `dist/assets/` inventory (`P00.2 Sec 13.5`).
5. **Existing Reusable Modules**: Vite 6 dynamic `import()` chunking + `React.lazy` / `Suspense`.
6. **Proposed Changes**:
   - Split `WorkspaceTab`, `Sandpack`, `CodePreview`, `PlanningPlaygroundView`, `AdminDebugView`, `TransparencyDashboard`, `KeysView`, `KnowledgeView`, `SettingsModal`, & `jszip` behind `React.lazy` + clean non-blocking suspense fallbacks (deleting blocking startup `WorkspaceLoadingSkeleton` on default chat route).
   - Remove synchronous `window.global`/`Buffer` polyfills from `main.tsx:9-58` (refactor `jszip`/binary helpers cleanly to standard Web `Uint8Array`/`TextEncoder` or lazy-only polyfill if strictly needed inside lazy chunk).
   - Implement build verification script measuring **total JavaScript & CSS transferred to render interactive default Chat route** (entry chunk + ALL statically imported/transitive chunks — enforcing Section 7.5 anti-cheat rule!) against the `<= 400 KB` gz measurable target.
   - Instrument client telemetry hooks measuring **TTI**, **Time-to-First-Visible-Content**, **streaming commit latency**, **heap usage**, and long-conversation DOM node count (`Sec 7.5`) locally without external telemetry bloat.
7. **Affected Files**: `App.tsx`, `DevEngine.tsx`, `main.tsx`, `CodePreview.tsx`, `vite.config.ts`, new `scripts/verify-bundle-budget.mjs`, new `src/client/utils/perfMetrics.ts`.
8. **Dependencies**: `P01-A-01` (removes `@google/genai` from client), `P01-C-03` (modular boundaries).
9. **Security Implications**: Smaller initial attack surface; legacy Sandpack/IDE code not even fetched on Chat-only load.
10. **Database Impact**: None.
11. **Migration Considerations**: Opening Workspace/Settings/Playground loads lazy chunk on demand cleanly; preloading on hover optional enhancement.
12. **Feature Flags**: None.
13. **Rollback Strategy**: Adjust lazy suspense fallback cleanly; never re-bundle Sandpack or `@google/genai` into initial entry.
14. **Required Test Environments**: Local Vite production build (`npm run build`) + Node build analyzer + browser devtools/headless check.
15. **Unit Tests**: Build-script test verifying transitive startup JS computation from `dist/index.html` + `dist/.vite/manifest.json` (`rollupOptions` manifest enabled if helpful).
16. **Integration Tests**: Load default `/chat` route & lazy `/workspace` route checking chunks download only on demand.
17. **Regression Tests**: **`FE-PERF-01`** — parse `dist/index.html` script/modulepreload graph → total initial startup JS `<= 400 KB` gz; `0` bytes of `@codesandbox/sandpack-react`, `mermaid`, `@google/genai`, or `jszip` loaded on initial Chat view.
18. **Acceptance Criteria**: Initial transitive Chat JS `<= 400 KB` gz (or documented measured gap if `react-syntax-highlighter` awaits `P03-B` Shiki swap, with lazy grammar loading keeping initial JS `<= 400 KB`); startup TTI & TTFT baselines recorded.
19. **Definition of Done**: `FE-PERF-01`, `npm run lint`, & `npm run build` pass cleanly.
20. **Relative Complexity**: Medium.
21. **Blockers**: `P01-A-01` & `P01-C-03`.
22. **Explicit Non-Goals**: Replacing `react-syntax-highlighter` with `shiki/core` Web Worker (`P03-B`), `React Virtuoso` rollout (`P02-C`/`P03-A`).

---

## 13. `P02` & `P03` Workstream Specifications (`[PROPOSED — NOT YET IMPLEMENTED]`)

### 13.1 `P02`: Agent Intelligence, Universal Tools, Streaming & Basic Verification
- **`P02-A` — Unified Model Gateway, Adaptive Token Budget Management & Error Normalization (`ADR-P00-005`, `FINAL-09`, `FINAL-10` — Notion `437fb68a...08f96`)**:
  - **Unified Policy Boundary (`FINAL-10`)**: Route every model invocation (`chat`, `planning`, `classification`, `coding`, `tool loops`, `reflection`, `AI helpers`, `research`) through one validated policy boundary (`Provider Registry`, `Model Capability Registry`, `Credential Resolver`, `Adaptive Token Budget Manager`, `Explicit Routing Policy`, `Provider Adapters`, `Error Normalization`, `Retry/Fallback Policy`, `Usage/Cost Accounting`). Use a validated per-invocation execution context (`requestedProvider`, `requestedModel`, `effectiveProvider`, `effectiveModel`, `taskStage`, `callerIdentity`, `credentialRef`, `capabilityRequirements`, `tokenBudget`, `privacyAndResourcePolicy`).
  - **Strict Non-Substitution Rules**: Never silently route unsupported providers to Gemini, never silently substitute another user's credentials, never disclose raw secrets in execution metadata, and only permit internal effective-model routing under explicit, authorized, observable policy (`nvidia`/other adapters belong cleanly here, NOT `P01-A-01`).
  - **Adaptive Token Budget Management (`FINAL-09` — Observed OpenRouter HTTP `402` Incident: requested `65,536` max output vs `10,665` affordable tokens on a simple greeting)**:
    - *Model Capability Registry (`12.1`)*: Track normalized metadata (`provider`, `model`, `effectiveContextWindow`, `maxInputTokens`, `maxOutputTokens`, supported reasoning/generation parameters, tool/structured-output support, pricing, available quota metadata, `metadataSource`, `verifiedAt`, and conservative fallback when unknown — never hardcode one global limit or assume identical limits across routes).
    - *Full Request Token Estimation (`12.2`)*: Account for system instructions, history, current request, memory, retrieved docs, tool schemas/results, attachments, multimodal/serialization overhead, and reasoning budgets; prefer provider-native token counting or matching tokenizers while clearly separating estimates from provider-reported usage.
    - *Adaptive Output Budget (`12.3`)*: Calculate pre-call `effectiveOutputBudget = min(known & applicable constraints: taskRequestedOutput, userConfiguredCap, applicationPolicyCap, modelOutputLimit, remainingContextCapacity, knownAffordableOutputBudget, remainingExecutionBudget)` — never treat unknown affordability as `0` or unlimited; map strictly to supported provider fields (`max_tokens`, `max_completion_tokens`, `maxOutputTokens`) without sending unsupported parameters.
    - *Adaptive Presets (`12.4`)*: Support configurable policies (`Auto` default task-aware, `Economy`, `Balanced`, `Coding`, `Deep Research`, `Maximum`, `Custom user cap` — greetings must never default to `65,536` output tokens); recalculate whenever model, provider, stage, context size, tool output, eligible fallback, or remaining budget changes.
    - *Credit/Quota-Aware Recovery (`12.5`)*: Normalize HTTP `402` (affordability/credits), `429` (rate limit), context overflow, completion limit violations, and unsupported generation parameters; allow at most one bounded recalculation/retry on pre-execution affordability rejection; never auto-upgrade to paid providers, switch user credentials, invent quota, or mark truncated output as complete.
  - **Verified Privacy/ZDR Routing**: Enforce `Paid/BYOK != ZDR` and zero blind retries on non-idempotent external actions. Address `LEG-TD-04` (`Chars/4`) across `P02-A` -> `P05`.
  - **Fast Mode & Adaptive Latency Optimization (`P02-A` / `P02-C` / `P08` `[APPROVED FUTURE ROADMAP REQUIREMENT — NOT YET IMPLEMENTED]`)**: Introduce an explicit latency tier (`fast` vs `balanced` vs `thorough`) inside the Model Gateway + Streaming Engine supporting pre-warmed connections, fast-tier model routing, bounded reasoning effort (`thinking_budget` / `reasoning_effort` profiles), optimistic local UI echo without bypassing validation, and telemetry-driven adaptive latency controls (`P08` latency SLAs).
- **`P02-A/C` — Unified Error Contract (`FINAL-10` Sec 13.5)**:
  - Shared normalized contract across backend, SSE streams, and frontend (`code`, `origin`, `stage`, `provider`, `requestedModel`, `effectiveModel`, `upstreamStatus`, `safeMessage`, `retryable`, `retryAfter`, `traceId`) covering distinct categories (`APP_AUTH_REQUIRED`, `APP_SESSION_EXPIRED`, `PROVIDER_CREDENTIAL_INVALID`, `PROVIDER_PERMISSION_DENIED`, `INVALID_REQUEST`, `UNSUPPORTED_PROVIDER`, `UNSUPPORTED_CAPABILITY`, `MODEL_NOT_FOUND`, `INSUFFICIENT_CREDITS`, `QUOTA_EXCEEDED`, `RATE_LIMITED`, `CONTEXT_OVERFLOW`, `OUTPUT_LIMIT_EXCEEDED`, `UPSTREAM_TIMEOUT`, `PROVIDER_UNAVAILABLE`, `STREAM_INTERRUPTED`, `TOOL_EXECUTION_FAILED`, `CANCELLED`, `PARTIAL_OUTPUT`, `UNKNOWN_ERROR`).
  - Guarantees: HTTP `400` never defaults to invalid API key; HTTP `402` != generic failure; app auth != provider auth; provider advice reflects the actual failing provider; upstream errors are sanitized; frontend does NOT reinterpret normalized backend diagnoses into contradictory messages; zero fabricated retries or progress.
- **`P02-B` — Universal Tools, Official MCP, Dynamic Tool Intelligence & Minimal Skills (`ADR-P00-006`)**:
  - Install `@modelcontextprotocol/sdk` and replace `MockMCPConnection` with real `StreamableHTTPClientTransport` + OAuth PKCE (`ADR-P00-006`), mounted strictly inside `ExecutionPipeline` (Invariant 13).
  - Implement real `web_search` & `web_fetch` (with `P01-A-03` SSRF IP/CIDR guard!) replacing mocked search in `PlanExecutionService`; deliver >= 1 verified remote MCP server E2E; establish minimal Skills Registry with progressive metadata loading.
  - **Dynamic Tool Intelligence (`P02-B` / `P04` `[APPROVED FUTURE ROADMAP REQUIREMENT — NOT YET IMPLEMENTED]`)**: Support progressive on-demand tool schema loading (keeping context compact instead of binding dozens of unused tool schemas), semantic/intent tool discovery inside `ToolRegistry` (preserving Invariant 11 — discovery never executes tools), dependency-aware tool selection, and future Programmatic Tool Calling inside isolated sandboxes (`P04`) without breaking `ExecutionPipeline` invariants.
- **`P02-C` — Advanced Unified Streaming Engine (`ADR-P00-008`, Review Corrections `7.3`, `7.4` & `3.5`, `FINAL-09`/`FINAL-10`)**:
  - **Single Authoritative Path**: Provider Stream Adapters → `AgentRuntime` → Event Persistence (`agent_events`) → SSE Transport → Frontend Stream Multiplexer → `rAF`/32–50ms Batched Reducer → Content Renderers. Zero second event bus!
  - **Protocol (`BaseStreamEvent v1`)**: `schemaVersion: '1.0'`, `eventId`, `seq`, `sessionId`, `executionId`, `turnId`, `messageId`, `correlationId`, `timestamp`, `durability: 'transient' | 'durable'`, `type`, `payload` — including actual `usageMetadata`, effective vs requested output budget, normalized `finishReason`, explicit truncation state (`PARTIAL_OUTPUT`), and streaming usage metadata (`FINAL-09` `12.6`).
  - **Dual-Cursor Recovery & Snapshot Semantics (`Sec 7.3` + `3.5` Fix)**:
    - *Transient events (`message.text.delta`, `reasoning.summary.delta`, `tool_call.args_delta`, `structured_output.delta`)* are **NOT** written row-by-row to Postgres; the server checkpoints accumulated assistant text in `messages.content` with a consistent boundary watermark **`textSnapshotSeq`**.
    - *Durable events (`message.started/completed`, `tool_call.ready`, `tool_result`, `activity.summary`, `execution_run.*`, `plan.updated`, `terminal.output` bounded chunks, `artifact.*`, `approval.*`, `usage.reported`, `error`, `cancelled`, `done`)* persist atomically in `agent_events` tracked via a **separate durable cursor `lastDurableSeq`**.
    - **Mandatory Invariant**: A canonical text snapshot (`textSnapshotSeq`) MUST NEVER cause durable tool, execution, activity, approval, or artifact events with `seq <= textSnapshotSeq` to be dropped! On reconnect, the client/server reconcile committed durable state + `agent_events` from `lastDurableSeq` separately from transient text state at `textSnapshotSeq`, deduplicating strictly by `(eventId, seq)` and enforcing monotonic `(sessionId, executionId, seq)` ordering so execution activities recover completely even when interleaved with text checkpoints.
  - **8-State Cancellation & Lifecycle Matrix (`Sec 7.4` Fix)**:
    1. *Close browser stream / tab / disconnect network*: Aborts client `ReadableStream`; **does NOT cancel** server execution.
    2. *Switch conversation*: Aborts old SSE viewer, freezes/isolates UI buffer by `sessionId`, drops late stale frames.
    3. *Cancel model inference (`AbortController`)* vs *Cancel agent execution (`POST /api/agent/execution/:id/cancel` setting `execution_runs.cancel_requested`)* vs *Cancel queued job (`P04`)* vs *Interrupt sandbox command (`sandbox.kill`/SIGINT)* vs *Normal completion* — each has explicit state transitions (`RUNNING -> CANCELLING -> CANCELLED | COMPLETED | FAILED`) and durable terminal event.
  - **Safety**: NEVER execute tools on incomplete/unvalidated `tool_call.args_delta` JSON (`FE-STR-03`); NEVER store or emit raw hidden chain-of-thought (`provider-supported safe reasoning summaries` only); bounded ring buffers for terminal/activity; `React Virtuoso` & `Streamdown` gated by POC (`RES-01`, `RES-03`).
- **`P02-D` — Basic Result Verification, Provider Contract & Reliability Testing (`M09` + `FINAL-10` Sec 13.6)**:
  - Replace mocked `compile_applet`/`lint_applet` in `PlanExecutionService` with real sandboxed deterministic validators; verify tool outputs, exit codes, schema invariants, and artifact existence before marking tasks `COMPLETED` — eliminating fabricated success prior to `P03-C` MVP.
  - Establish a reusable **Provider Contract & Reliability Test Suite** requiring every adapter to pass mocked CI coverage across authentication, correct destination, model selection, request serialization, generation parameter mapping, text generation, streaming, usage reporting, tool calls, structured output, error normalization, timeout, cancellation, rate limits, context limits, and unsupported capabilities (live provider smoke tests stay optional & owner-authorized; valid key check alone never proves full provider support).

### 13.2 `P03`: Functional Agent MVP & Chat-First Product Experience
- **`P03-A` — Major Chat-First UI/UX Upgrade (`ADR-P00-001`)**:
  - Transform `AppShell` so `ChatWindow` is the primary canvas; relegate `WorkspaceTab`, `CodeEditor`, and `WorkspaceTerminal` to a lazy-loaded Inspector Drawer (`HIDE` by default, auto-openable on code/file inspection); implement responsive mobile/desktop breakpoints & full WCAG AA keyboard/focus/`aria-live="polite"` support; gate `React Virtuoso` on `RES-03` POC + `Playwright` smoke verification (`FE-E2E-01`).
- **`P03-B` — Unified Content Renderer (`ADR-P00-009`, Review Corrections `7.6` & `7.7`)**:
  - Typed `ContentBlock` union (`markdown`, `code`, `math`, `table`, `chart`, `mermaid`, `image`, `tool_call`, `tool_result`, `approval`, `activity`, `terminal`, `task_progress`, `artifact`, `doc_preview`, `interactive_widget`).
  - **Strict Untrusted Content Policy (`Sec 7.7`)**: Treat 100% of model output as untrusted; enforce DOMPurify + safe URL link allowlist (`http:`/`https:`/`mailto:`, block `javascript:`/`data:text/html`) + KaTeX `trust: false` + Mermaid `securityLevel: 'strict'`; run any interactive HTML/SVG/widget preview strictly inside an opaque cross-origin sandboxed `<iframe>` (`sandbox="allow-scripts"`, NO `allow-same-origin`, strict CSP `default-src 'none'; script-src 'unsafe-inline'`, credential-isolated, schemas/rate-limited `postMessage` bridge, resource time/memory limits).
  - **POC-Gated Performance Upgrades (`Sec 7.6`)**: Evaluate `Streamdown` (`RES-01`) vs memoized `react-markdown`, and swap `react-syntax-highlighter` with lazy `shiki/core` Web Worker (`RES-02`) upon passing `< 16ms` render budget.
- **`P03-C` — Functional Agent MVP & User-Facing Diagnostics (`FINAL-10` Sec 13.7)**:
  - End-to-end daily-driver workflows: inline collapsible tool cards & interactive approval prompts, file/repo attachments, Python isolated sandbox document/data processing (`PyMuPDF`, `openpyxl`, `python-docx`, `python-pptx` in cloud sandbox), artifact generation/preview/signed-URL download (`Supabase Storage`), cited web/MCP research, chat coding assistance, and basic persistent user/project context.
  - **User-Facing Diagnostics (`FINAL-10`)**: Requested vs effective provider/model display, actionable error explanations, safe request `traceId`, token budget vs actual usage display, safe retry actions, explicit unavailable capability notices, consistent loading/execution states, and Task Inspector diagnostic details (never exposing raw secrets, private data, or hidden reasoning).

---

## 14. `P04+` Milestone Objectives & Acceptance Gates

*(Full rolling-wave gate specs for `P04–P12` are summarized in Section 9 above and traced to legacy items in `docs/LEGACY_ROADMAP_RECONCILIATION.md`.)*
- **`P04` (Durable Jobs, Side-Effect Reconciliation, Dynamic Tool Execution & Persistent Workspace)**: Must cleanly decouple ephemeral sandbox compute (`P01-A-02`) from durable workspace FS/snapshots/Git state (`M18`), and support worker leases/checkpoints (`M16`) + bounded parallel DAG concurrency (`LEG-EXP-01`). Incorporates **`[APPROVED FUTURE ROADMAP REQUIREMENT — NOT YET IMPLEMENTED]`**:
  - **Durable Execution & Side-Effect Reconciliation**: Persistent idempotency keys, transactional outbox / side-effect ledgers, and compensation/reconciliation steps so crashing mid-tool-call or retrying workers never duplicate external writes, API mutations, or billing actions.
  - **Dynamic Tool Intelligence (`P02-B` / `P04`)**: Programmatic multi-tool orchestration scripts executing safely inside cloud sandboxes with structured `ExecutionPipeline` permission/policy enforcement.
- **`P05` (Hybrid RAG + CAG/KAG + Context Engineering + Memory + M09 Critic/Verifier)**: Must preserve all `Retrieval`/`Memory`/`PromotionService`/`Invariant 17` boundaries and bound self-correction loops cleanly (`M07`, `M08`, `M09`). Incorporates **`[APPROVED FUTURE ROADMAP REQUIREMENT — NOT YET IMPLEMENTED]`**:
  - **CAG and KAG Integration**: Cache-Augmented Generation (preloaded tenant-scoped context/prefix caches for fast high-hit recall) paired with Knowledge-Augmented Generation (structured entity/relation graph traversal atop `knowledge_nodes` & `knowledge_edges` under PostgreSQL RLS) combined with `pgvector` HNSW hybrid retrieval.
  - **Context Engineering**: Principled dynamic context budgeting, relevance-ranked window packing, deterministic semantic compression/compaction, tokenizer accuracy (`LEG-TD-04`), and long-running multi-step context hygiene (`FINAL-09` `12.6`).
- **`P06` (Browser, Connectors & Advanced Agent Security)**: APIs/MCP strongly preferred; Playwright browser egress/isolation strictly verified; Full Computer Use stays deferred (`DEF-01`). Incorporates **`[APPROVED FUTURE ROADMAP REQUIREMENT — NOT YET IMPLEMENTED]`**:
  - **Advanced Agent Security (`P01-A` / `P06` / `P08`)**: Multi-layer prompt-injection & indirect web/document injection containment, untrusted tool-output tagging, strict domain egress allowlists, connector data-exfiltration DLP filters, and consent elevation policies.
- **`P07` (Automation)** & **`P08` (Eval Platform, Observability, Latency & Adversarial Security Gates)**: Automated `M13` golden benchmark + small-model harness verification + multi-tenant quota enforcement before public launch. Incorporates **`[APPROVED FUTURE ROADMAP REQUIREMENT — NOT YET IMPLEMENTED]`**:
  - **Agent Evaluation & Observability (`M13` + `FINAL-09` `12.6` + `FINAL-10` `13.8`)**: Distributed trace correlation (`traceId` / OpenTelemetry spans), live latency/token/cost dashboards, automated task-completion, provider-routing, error-classification, regression recurrence, recovery-success, and duplicate-execution scorecards.
  - **Fast Mode & Adaptive Latency Optimization**: P50/P95 TTFT & end-to-end SLA enforcement across fast vs deep tiers.
  - **Advanced Agent Security Verification**: Automated adversarial prompt-injection, SSRF, sandbox breakout, and tenant-isolation red-team gates prior to public onboarding.
- **`P09–P12` (Tentative)**: `P09` External Agent Gateway (`M17`), `P10` Multi-Agent (`M10`), `P11` Agent OS (`M19`), `P12` Advanced AI Research & Narrow Fine-Tuning POCs (`M20`).

### 14.1 Cross-Cutting Engineering & Reliability Principles (`FINAL-10` Sec 13.9 — Mandatory Across All Milestones)
- Enforce **incremental refactoring** (no big-bang rewrites; preserve verified `M01–M06` core), **single source of truth**, **clear module boundaries**, **strong TypeScript contracts**, **runtime validation at external boundaries**, **provider-agnostic architecture**, **testable dependency injection**, **regression-driven bug fixes**, **deterministic verification**, **fail-closed security**, **observable & truthful execution**, **backward compatibility where safe**, and **feature flags/rollback where justified**.
- Every reproducible defect must yield an automated regression test; a passing build alone never proves a defect fixed; avoid speculative abstractions unless removing real duplication, enforcing a boundary, or improving verified reliability.

---

## 15. Security & Reliability Requirements (Summary Reference)

- **Source Evidence**: Revalidated across [`docs/P00_PRODUCT_TRANSITION_AUDIT.md`](./docs/P00_PRODUCT_TRANSITION_AUDIT.md) Sections 3, 4, 9, 13, 19.
- **Cross-Cutting Guarantees**: Security and reliability are NOT deferred to `P08`:
  1. Zero secrets in Vite client bundles (`SEC-01`) or browser direct provider keys (`P01-A-01`).
  2. Fail-closed cloud sandbox execution (`SEC-02`) — zero host `child_process`/`fs` or silent external services.
  3. Strict JWT + RBAC + RLS + SSRF + OAuth CSRF/PKCE (`SEC-03..07`).
  4. Zero Developer Brain runtime contamination (`SEC-08` — Invariant 17).
  5. Zero unguarded DOM HTML/SVG injection & cross-origin sandboxed preview iframes (`FE-SEC-01`, `FE-SEC-02`, `Sec 7.7`).
  6. Durable execution/session/event states (`REL-01`, `REL-02`) & bounded tool loops/timeouts.

---

## 16. Frontend & Streaming Architecture Requirements (`P01-C` / `P02-C` / `P03-A/B`)

- **Measurable Bundle & Performance Discipline (`Sec 7.5`)**:
  - Track **total initial startup JS** (entry + transitive imports for `/chat` default route), initial CSS, raw & gzip sizes, lazy chunk sizes, TTI, TTFT, streaming render commit latency (`< 16ms` budget, `<= 30` commits/sec), long-conversation FPS, and heap growth.
  - Never mask startup bloat by splitting eager chunks that still load synchronously on `/chat`.
- **Technology Discipline (`Sec 7.6`)**: Adopt `dompurify`, `zustand`, selective `shadcn/Radix`; POC-gate `React Virtuoso`, `Streamdown`, and `Shiki Worker`; defer `TanStack Query` (`DEF-06`); locked `Playwright` behavioral regression suite integrated into CI ahead of `P03`.
- **Owner-Approved Future Frontend Gates (`2026-12-18` — Docs-Only Planning, Not Implemented)**:
  - **`P01-C` Skill Discovery Gate**: Before starting `P01-C` frontend foundation work, run mandatory `find-skills` / equivalent discovery check to evaluate relevant frontend, security, performance, and accessibility skills.
  - **`P03-A` Design & Prototype Gate**: Before executing broad chat-first UI redesign, complete design research, deliver an owner-reviewed prototype for explicit approval, define visual regression baselines, and verify WCAG AA accessibility across desktop/mobile chat-first flows.

---

## 17. Verification & Evaluation Strategy (`M13` Early-to-Late Progression)

- **Regression Suites**: `SEC-01..08`, `REL-01..02`, `FE-SEC-01..02`, `FE-STR-01..03`, `FE-PERF-01..02`, `FE-E2E-01` + live `agentActivityPersistence.test.ts` (preserved verbatim in `P00`; expanded cleanly in `P01`).
- **Test Architecture (`node:assert/strict` + `tsx` Separation)**: Retain lightweight `node:assert/strict` + `tsx` execution without unnecessary framework bloat, cleanly separated into isolated suites (`unit` with injected mocks, `db-integration` with `REQUIRE_DURABLE_PERSISTENCE=true`, `auth-security`, `sse-reconnect`, and `e2e-playwright` starting in `P03`).
- **Cross-Cutting Continuous Integration (CI) Bootstrap & Growth Plan *(No Automatic CD / Production Deploy)***:
  - **CI Baseline (`P01-A-01` Accepted -> `P01-A-02` `R06.1`/`R08.1` Corrections Pending CI — `/.github/workflows/ci.yml` + `package.json` `verify:ci`)**: Runs on `push`/`pull_request` to `main` + `workflow_dispatch` using Node.js 22 LTS (`v22.24.0` / `npm 10.9.9`), SHA-pinned actions (`checkout`, `setup-node`), `permissions: contents: read`, ephemeral runtime `crypto.randomBytes` + `::add-mask::` secrets, clean `npm ci`, `npm run typecheck`, `npm run test:unit` (`11/11`), `npm run test:security` (`17/17`), `npm run test:sandbox-security` (`28/28` + `414` parameterized `R06.1`/`R08.1` regression subcases; `USE_EXECUTION_TOOLS=false`, mocked E2B), clean ephemeral-sentinel `npm run build` (`scripts/clean.mjs`), fail-closed `npm run test:build-security -- --require-sentinels` (scanning `dist/`, `server-build/server.cjs`, `server-build/server.cjs.map`, `api/index.js` including `E2B_API_KEY` & `SANDBOX_PROVIDER` markers), transitive `npm run verify:bundle` metrics, and honest `scripts/report-npm-audit.mjs` baseline (`AUDIT_FOUND_VULNERABILITIES` — `32` advisories: `4` critical, `11` high, `12` moderate, `5` low tracked under `TD-07`).
  - **Planned Phased Expansion Across Existing Milestones**:
    - **`P01-A`**: Auth/RBAC regression tests, SSRF policy tests, credential isolation tests, sandbox contract tests (`SEC-02` `28/28` + `414` parameterized subcases implemented locally; independent re-review & hosted CI pending), dependency vulnerability governance (`TD-07`+ lockfile triage).
    - **`P01-B`**: Dedicated PostgreSQL service container / isolated test DB, versioned test migrations, runtime-vs-migration role checks, RLS enforcement, cross-process persistence, SSE replay/cancellation integration, deterministic recovery tests, and strengthened `agentActivityPersistence.test.ts` 18-case baseline.
    - **`P01-C`**: Client/server dependency-boundary checks, frontend XSS/stream/state regression tests (`P01-C-02/03`), enforceable `<= 400 KB` gzip transitive usable-chat JS budget (`FE-PERF-01`), accessibility checks, and lightweight browser integration tests.
    - **`P02` / `P03`**: Reusable **Provider Contract & Reliability Suite (`P02-D`)**, **Adaptive Token Budget Acceptance Tests (`P02-A/C`, covering small greeting on large-context model, mixed model output limits, unknown metadata, nearly exhausted context, HTTP `402` affordability rejection, exhausted credits, free-model pricing, HTTP `429`, reasoning token accounting, unsupported token params, multi-step execution budgets, concurrent reservations, user caps, model switching, and output truncation)**, mock MCP integration, **Dynamic Tool Intelligence** & **Fast Mode** routing/latency evals, `BaseStreamEvent v1` protocol & deterministic verifier tests (`P02`), followed by Playwright E2E chat/workspace/streaming/artifact/diagnostic/approval/recovery flows (`P03`).
    - **`P04` / `P05` / `P08`**: Queue/worker lease, checkpoint, cancellation & **side-effect reconciliation** tests (`P04`); RAG, **CAG/KAG**, **Context Engineering**, Memory, Critic/Verifier, self-correction budget & privacy isolation evals (`P05`); load/performance, **Agent Evaluation & Observability** scorecards, **Fast Mode SLA**, & **Advanced Agent Security** adversarial red-team gates (`P08`), release automation & deploy gates (`P08`).
- **`P01` Mandatory Test Strengthening Plan *(Upgrading `agentActivityPersistence.test.ts` Baseline Upon P01 Approval)***:
  1. *Test 3 (No Raw CoT)*: Scan serialized `details` payloads and raw DB row representations for forbidden internal reasoning/CoT tokens—not only checking `undefined` keys (`thinkingContent`, `rawReasoning`, `privateReasoningTokens`).
  2. *Tests 6 & 13 (Cross-User Authorization)*: Add negative cross-tenant tests across session reads, activity reads, execution reads, SSE streams, execution cancellation, workspace access, and artifacts (`401`/`403`/`0` rows).
  3. *Tests 7 & 11 (True Cold-Start DB Persistence)*: Enforce fresh-process / cleared-cache DB queries with in-memory fallback disabled (`REQUIRE_DURABLE_PERSISTENCE=true`) so tests never pass via silent `Map` fallbacks.
  4. *Test 9 (Runtime Notion Independence)*: Upgrade from `AgentSession.toString()` substring check to full runtime integration tests across `AgentIntegrationService` + `ExecutionIntegrationService` with `NOTION_PAT` set (`SEC-08`).
  5. *Test 15 (4-Layer Persistence Across Restarts)*: Verify all 4 persistence layers across isolated service/process instances **without** shared `globalConversationMessageService` in-memory cache masking.
  6. *Tests 16 & 17 (Real Transport & UI Dedup)*: Add real HTTP SSE reconnect replay + Playwright browser reload/activity-drawer/session-switch deduplication tests.
  7. *Test 18 (Projection Boundary & Deterministic Await)*: Separate authoritative execution record assertions, canonical conversation tool-attachment projection, and derived UI projection; replace `setTimeout(..., 200)` (`line 523`) with deterministic await/completion synchronization.
- **Early Observability (`P01–P03`)**: Structured request/execution traces, `usageMetadata` token/cost logging, tool pass/fail telemetry, TTFT & render-commit counters — **strictly forbidding storage of raw hidden chain-of-thought**.
- **Full Evaluation Platform (`P08`)**: Golden task benchmarks, RAG precision/recall evals, planning & verification accuracy, reliability/token efficiency metrics (`FINAL-09`/`FINAL-10`), and free/small-model harness scorecards.

---

## 18. Migration & Rollback Strategy

- **Database Migrations**: Additive Drizzle SQL migrations (`drizzle/0004_*.sql` onward) adding `user_id`, RLS policies, `execution_runs`, `change_sets`, `agent_events`, and `execution_checkpoints`; snapshot DB prior to migration; zero destructive session wipes (`PUT /user/state` replaced by scoped upserts).
- **Safe Rollbacks**: Preserve feature flags (`REQUIRE_DURABLE_PERSISTENCE`, `ENABLE_DB_SSE_REPLAY`, `USE_EXECUTION_TOOLS`, `AgentFeatureFlags` during transition); **never** roll back secret removal, SSRF closures, RLS isolation, XSS sanitizers, or fail-closed sandbox guards.

---

## 19. Technical Debt References

All 6 original M04 technical debt items plus audited P00.1/P00.2 technical debt items are tracked, prioritized, and mapped cleanly to responsible milestones (`P01-A/B/C`, `P02-A/C`, `P05`, `P08`) inside [`docs/TECHNICAL_DEBT.md`](./docs/TECHNICAL_DEBT.md). Security blockers are strictly separated from optional optimizations (`LEG-TD-03` N+1 Retriever hydration, `LEG-TD-06` legacy branch cleanup).

---

## 20. Deferred Capability Backlog

Preserved intentionally with explicit reasons and reconsideration triggers inside [`docs/LEGACY_ROADMAP_RECONCILIATION.md`](./docs/LEGACY_ROADMAP_RECONCILIATION.md) Section 4 (`DEF-01` Full Computer Use, `DEF-02` External Agent Gateway `P09`, `DEF-03` Multi-Agent `P10`, `DEF-04` Agent OS `P11`, `DEF-05` Supabase Auth eval, `DEF-06` TanStack Query, `DEF-07` Dedicated Worker Fleet, `DEF-08` Retriever N+1 batching).

---

## 21. Research & Experiment Backlog

Controlled hypotheses, metrics, and mandatory POC gates (`RES-01`..`RES-08` covering `Streamdown`, `Shiki Worker`, `React Virtuoso`, `E2B/Daytona/Modal`, parallel DAG concurrency, small-model test-time compute, GraphRAG, and deferred narrow fine-tuning) live in [`docs/LEGACY_ROADMAP_RECONCILIATION.md`](./docs/LEGACY_ROADMAP_RECONCILIATION.md) Section 5.

---

## 22. Cost & Infrastructure Constraints (`[TIME-SENSITIVE — VERIFIED 2026-12-14]`)

- **Personal-First Free/Low-Cost Ceiling**:
  - **Vercel Hobby/Fluid Compute**: Request-bound Express endpoints only; never hold multi-minute jobs inside open HTTP requests beyond `P04`.
  - **Supabase Free (`500 MB` DB, pauses after 7d inactivity; Pro `$25/mo`)**: Single consolidated database + `pgvector` + Storage (`P03-C`) + `pgmq`/`pg_cron` (`P04`/`P07`), avoiding separate vector DBs or Redis servers before scale demands them.
  - **Cloud Sandbox (`E2B` POC `$100` credit / pay-per-second; alternatives Daytona/Modal)**: Ephemeral compute only, tight idle timeouts, `<= 10` tool loop limits.
  - **Free Inference Providers (`Gemini Free/Paid`, `OpenRouter :free` 20 RPM / 50 RPD)**: Governed by budget caps and honest privacy classification (`Paid/BYOK != ZDR`).

---

## 23. Environment Prerequisites (Classified by Gate)

| Variable | Current Status | Blocks | Target Milestone |
|---|---|---|---|
| `GEMINI_API_KEY` | Present (`true`) — *rotation advised if exposed* | Live Gemini `/api/chat` smoke | `P01-A-01` (remove from Vite client) |
| `NOTION_PAT` | Present in `.env` (`true`) | Dev-only Brain CLI (`test_validate_brain.cjs`) | `P01-A-05` (isolate from runtime!) |
| **`DATABASE_URL`** | **`false` (UNSET)** | **Live DB/RLS migration & `REL-01`/`REL-02`/`SEC-07` checks** | **`P01-A-04` / `P01-B` Gate** |
| **`JWT_SECRET`** | **`false` (UNSET)** | Production JWT enforcement | **`P01-A-03` / `P01-A-06`** |
| **`ENCRYPTION_MASTER_KEY`** | **`false` (UNSET)** | AES-256-GCM BYOK vault | **`P01-A-04` / `P01-A-06`** |
| **`APP_URL`** | **`false` (UNSET)** | Strict CORS & OAuth `postMessage` origin | **`P01-A-03` / `P01-A-06`** |
| **`E2B_API_KEY`** | **`false` (UNSET)** | Live E2B POC verification (`RES-04`) only | **`P01-A-02` live POC** *(not unit gate)* |
| Provider / Search / Supabase Storage Keys | Unset | `P02` Model/Web Gateway, `P03-C` Artifacts, `P06` OAuth | `P02`–`P06` |

---

## 24. Documentation & Memory Synchronization Rules

1. **Single Authority**: `/IMPLEMENTATION_PLAN.md` is the **sole authoritative implementation plan**. Old pre-P00 God-Object notes are archived in `LEG-M01-04`. [`docs/P00_PRODUCT_TRANSITION_AUDIT.md`](./docs/P00_PRODUCT_TRANSITION_AUDIT.md) is preserved strictly as historical audit evidence.
2. **Developer Brain Hygiene (`docs/brain/` + Notion)**: Never store secrets, PII, raw terminal logs, full user chat transcripts, or hidden chain-of-thought. Tag every claim `[Verified]`, `[Approved]`, `[Proposed]`, `[Tentative]`, `[Historical]`, `[Superseded]`, or `[Blocked]`.
3. **Notion Governance Protocol**: Consolidated Notion updates across `P00.1 + P00.2 + P00.3` live in [`docs/brain/pages/P00_Notion_Reconciliation_Proposal.md`](./docs/brain/pages/P00_Notion_Reconciliation_Proposal.md) for ChatGPT's canonical Notion pass — zero duplicate ADRs, zero deletion of `[QUARANTINED]` records, zero unauthorized `Approved` flips.
4. **Update Protocol**: After every completed task (`P01-A-01` onward), verify `npm run lint` & `npm run build`, run task regression tests, and update `Project State.md`, `Tasks.md`, and milestone status truthfully.

---

## 25. Architecture Approval Gate (`[APPROVED 2026-12-16]`)

On **`2026-12-16`**, the user formally **approved**:
1. **`ADR-P00-001` through `ADR-P00-009`**, including all independent review amendments.
2. **Canonical `P00–P12` roadmap** (`P09–P12` strictly as tentative long-term milestones, not immediate implementation commitments).
3. **`P01-A / P01-B / P01-C` implementation plan** (no large UI redesign during `P01`, immediate FE XSS fix in `P01-C-01`, config/provenance review in `P01-A-06`).
4. **Legacy capability reconciliation (`56` items), deferred/research backlogs, and security remediation scope**.
5. **Implementation Authorization**: Authorized **`P01-A-01` only**; `P01-A-02` and subsequent tasks remain paused pending `P01-A-01` independent review and explicit authorization.
6. **Remaining Operational Actions**: Rotate exposed `GEMINI_API_KEY` (if publicly deployed prior to `P01-A-01`) & provision dedicated test PostgreSQL `DATABASE_URL` + `JWT_SECRET`/`ENCRYPTION_MASTER_KEY`/`APP_URL` secrets before `P01-A-04`/`P01-B` verification.

---

## 26. Implementation Checkpoint & Next Actionable Task

- **Current Checkpoint**: `P00` Approved (`2026-12-16`, `main @ 7a35938d511ef37a410a8b8bd2724c93c8ce8954`); **`P01-A-01` ACCEPTED (`d0a438743092be044285e7a4cf44dbfbd112279f` / CI Run `49842962887`)**; **`P01-A-02` Third Independent Review Targeted Corrections (`R06.1` & `R08.1` on top of reviewed `df0405c64a5a18a9f288adee798faf00087baa6e` / CI `50277920537`; prior `e696781e` / CI `50151237540`, `b2893757` / CI `50146993739`) Implemented Locally (`2026-12-18`) — Independent Re-Review & Hosted CI Pending**:
  - `npm run typecheck` **PASS** (`0` errors);
  - Separated suites **PASS** locally: `test:unit` (`11/11`), `test:security` (`17/17`), `test:sandbox-security` (`28/28` `SEC-02` Categories A1–I2 + J1–J4 + K1–K5 + L1–L2, plus `414` parameterized `R06.1`/`R08.1` subcases reported separately, mocked E2B / `USE_EXECUTION_TOOLS=false`);
  - Sentinel `build` + `test:build-security -- --require-sentinels` **PASS** (scanning `123` `dist/` files, `server-build/server.cjs`, `.map`, `api/index.js` including `E2B_API_KEY` & `SANDBOX_PROVIDER` markers) + `verify:bundle` (`998.46 KB` gz startup / `1,894.43 KB` gz total JS; server `950.49 KB` raw / `178.65 KB` gz; `api/index.js` `938.90 KB` raw / `177.08 KB` gz);
  - `src/server/tests/agentActivityPersistence.test.ts` preserved 100% untouched (Tests 1–6 pass / Test 7 fails unmasked without `DATABASE_URL`);
  - Exported snapshot lacks Git metadata (`HAS_DOT_GIT=false` → corrected `P01-A-02` hosted CI **`PENDING PUSH / NOT EXECUTED`**);
  - Zero local Notion mutations performed.
- **Next Gated Action (Awaiting Push, Hosted CI Evidence, `P01-A-02` Re-Review & Explicit Authorization)**: Push targeted `P01-A-02` (`R06.1` & `R08.1`) corrections for independent re-review & new hosted CI verification; do **NOT** start **`P01-A-03`**, JWT/RBAC/SSRF refactors, or future roadmap amendments (`P02–P08`) until authorized.

---

## 27. Post-P01-A-02 Independent Review Corrections (`R39–R45`, `2026-12-18`)

- **Owner-Accepted Baselines**: `P01-A-01` (`d0a438743092be044285e7a4cf44dbfbd112279f` / CI `49842962887`) and `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`, owner accepted `2026-12-18`).
- **Reviewed Baseline for `R39–R45`**: `6f8d752c3ef23456503bfa77e4b2a3bd4ab0d6ac` (hosted GitHub Actions `50457053497 — FAILED`, job `155687882002`).
- **Scope Preserved**: `P01-A-03`–`P12` remain paused; `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; `src/server/tests/agentActivityPersistence.test.ts` preserved untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Implemented Corrections (`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND NEW HOSTED CI PENDING`)**:
  - **`R39` (Lockfile & Reproducible CI)**: Reconciled `package-lock.json` via `npm install --package-lock-only --no-audit --no-fund` adding only `@playwright/test@1.66.1`, `playwright@1.66.1`, and `playwright-core@1.66.1` with zero unrelated upgrades; validated clean isolated `npm ci`.
  - **`R40` (Mandatory Behavioral Playwright Suite)**: Rewrote `e2e/postA02Regressions.spec.ts` with stateful mocked backend and incremental SSE stream controller covering Scenarios A–G separately from legacy fixture hydration checks.
  - **`R41` (Hosted CI Playwright Integration)**: Updated `.github/workflows/ci.yml` and `playwright.config.ts` to run locked Playwright Chromium against built `vite preview` with bounded timeouts (`5m` install, `5m` run, `20m` job), sanitized `if: failure()` artifact uploads, and separated CI summary lines.
  - **`R42` (Strict Server-Side Fallback Eligibility)**: Added `src/server/services/routing/fallbackEligibility.ts`; wired into `ChatController.ts` and `AgentIntegrationService.ts` removing hardcoded paid OpenRouter cascades and `:free`-suffix guesses, enforcing strict free-only fail-closed defaults, provider/key allowlist scope, Hybrid opt-in, structured `NO_ELIGIBLE_FALLBACK` (`503`), and safe `model_switch` reason/policy metadata.
  - **`R43` (Session-Safe Stop & Unload Persistence)**: Added `src/client/services/chatGenerationCoordinator.ts`; refactored `src/client/hooks/useChatSessions.ts` to bind every generation immutably, finalize idempotently without `setTimeout(..., 0)` inside React state updaters, gate late cross-session events, guard unload flushes with monotonic revision, and send bounded sessions-only keepalive payloads (refusing truncated replacements against full-replace `PUT /api/user/state`).
  - **`R44` (Deterministic Secret Redaction Tests)**: Reproduced `TD-SEC02-HEX-FLAKINESS` (ambient `JWT_SECRET`/`ENCRYPTION_MASTER_KEY` starting with `'d'` legitimately holds trailing `'d'` of `'hello end'` during 1-char split-boundary redaction). Isolated ambient secret env vars in `p01a02SandboxIsolation.test.ts` Category `L2 (R08.1)` and added deterministic checks across all 16 hex prefixes (`0..f`) without weakening `boundedOutput.ts` or `workspacePolicy.ts`.
  - **`R45` (Repository Hygiene)**: Excluded `test-results/`, `playwright-report/`, `blob-report/`, local auth state, traces, and temp screenshots in `.gitignore`; deleted `test-results/.last-run.json`; retained tracked `package-lock.json`. *(Since `HAS_DOT_GIT=false` in this exported workspace, confirm git index exclusion with `git rm --cached test-results/.last-run.json` when committing.)*

---

## 28. Targeted Corrections (`R46–R47`) & Engineering Workflow Hardening (`R48`, `2026-12-18`)

- **Reviewed Revision**: `5dc9d15f74542ff0b8e456e5b75c9405526e36d0` (hosted GitHub Actions **`50460252496 — SUCCESS`**, hosted Playwright `11/11` passed in `18.6s`; previous failed CI **`50457053497`** resolved by `R39` lockfile fix).
- **Owner-Accepted Baselines (Unchanged)**: `P01-A-01` (`d0a43874` / CI `49842962887`), `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`, owner accepted `2026-12-18`).
- **Scope Preserved**: Post-P01-A-02 regression corrections remain under independent review; `P01-A-03`–`P12`, the 7 approved future roadmap amendments, `P01-C` (`find-skills` discovery gate), and `P03-A` (design research & owner-reviewed prototype gate) remain unchanged and paused. `src/server/tests/agentActivityPersistence.test.ts` remains untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Implemented Changes (`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND NEW HOSTED CI PENDING`)**:
  - **`R46` (Disabled-Model Fallback & Auth Scope Fail-Closed)**: Updated `src/server/services/routing/fallbackEligibility.ts`, `src/server/controllers/ChatController.ts`, `src/server/services/agentIntegration/AgentIntegrationService.ts`, and `src/client/services/modelSelectionPolicy.ts` to introduce explicit `KeyModelAuthorizationMode` (`'unrestricted' | 'allowlist' | 'unavailable'`) via `resolveKeyModelAuthorization()`, treat any explicit array (including `[]` and all-`OFF:`) as an allowlist restriction (never unrestricted), enforce deterministic **deny-wins** normalization (`OFF:<id>` case-insensitive), and fail closed with `REJECTED_AUTH_METADATA_UNAVAILABLE` when key metadata is unavailable (missing DB, DB error, missing/non-owned key).
  - **`R47` (Strict Shared Pricing Classification)**: Created `src/shared/pricingPolicy.ts` as single source of truth shared by `fallbackEligibility.ts` and `modelSelectionPolicy.ts`. Distinguishes `'absent'` vs `'invalid'` vs `'valid'`, evaluates only operation-relevant dimensions (`'text' | 'image' | 'video' | 'audio'`), and rejects negative, malformed, empty/whitespace, `null`, boolean, `NaN`, `Infinity`, and object/array values as `'unknown'` (never `'free'`).
  - **`R48` (Engineering Workflow Hardening & Auto Skill Routing)**: Added `AGENTS.md` (12-point verification policy, historical CI refs `50457053497` & `50460252496`, auto skill routing procedure), `.agents/skill-registry.json`, `.agents/skill-routing.md`, `docs/engineering/AI_STUDIO_WORKFLOW.md`, `scripts/verify-skill-registry.mjs` (`npm run verify:skills`), and `src/server/tests/p01ReviewR46R48.test.ts` (`npm run test:review-r46-r48`). Reviewed and vendored all 9 pinned MIT/Apache-2.0 instruction-only `SKILL.md` files (with license texts and SHA-256 checksums; zero unreviewed executable scripts; Python `webapp-testing` scripts excluded; `find-skills` auto-install disabled). Updated `scripts/verify-build-security.mjs` to block `.agents/`, `AGENTS.md`, and `docs/brain/` from `dist/`.
  - **`.gitignore` Advisory *(Superseded by `R49` Selective Allowlist)***: Root `.gitignore` previously ignored `.agents/`, `.gemini/`, and `AGENTS.md`; `R49` selectively allowlists reviewed skill assets and `AGENTS.md` while keeping `.gemini/` ignored (`.gemini/settings.json` holds Notion MCP config referencing `$NOTION_PAT`).

---

## 29. Post-P01-A-02 Independent Review Corrections (`R49–R52`, `2026-12-20`)

- **Reviewed Revision**: `7d462d105a7530e3eb97aeb76e5e198a9dfbaef2` (hosted GitHub Actions **`50461842616 — FAILED`**, job `155702986451`: `Missing skill registry file: .agents/skill-registry.json` at `p01ReviewR46R48.test.ts:463`).
- **Historical CI Lineage**:
  - `50457053497` (`6f8d752c3ef23456503bfa77e4b2a3bd4ab0d6ac`): **`FAILED`** at `npm ci` (`@playwright/test@1.66.1` lockfile mismatch).
  - `50460252496` (`5dc9d15f74542ff0b8e456e5b75c9405526e36d0`): **`SUCCESS`** (`R39`–`R45` hosted verification; Playwright `11/11` in `18.6s`).
  - `50461842616` (`7d462d105a7530e3eb97aeb76e5e198a9dfbaef2`, job `155702986451`): **`FAILED`** (`R46`–`R48` hosted verification; `.gitignore` excluded `.agents/`).
- **Owner-Accepted Baselines (Unchanged)**: `P01-A-01` (`d0a43874` / CI `49842962887`), `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`, owner accepted `2026-12-18`).
- **Scope Preserved**: All 9 accepted `ADR-P00-001`..`009`, `ADR-001`..`005`, 56 legacy reconciliation entries, `P00–P12` roadmap, 7 approved future amendments, `P01-C` skill discovery gate, and `P03-A` prototype gate remain intact and paused (`P01-A-03` NOT started). `src/server/tests/agentActivityPersistence.test.ts` remains untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Implemented Changes (`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND NEW HOSTED CI PENDING`)**:
  - **`R49` (Portable Skill Registry & Unconditional CI)**: Restored all 9 pinned MIT/Apache-2.0 upstream `SKILL.md` and `LICENSE*` files (checksums verified byte-exact via `npm run verify:skills`); updated `.gitignore` with narrow selective allowlisting for `AGENTS.md`, `.agents/skill-registry.json`, `.agents/skill-routing.md`, and reviewed files for all 9 skills while keeping `.gemini/`, `/.claude/`, `/agent/`, `.env*`, caches, and unreviewed files excluded; made `npm run verify:skills` unconditional in `.github/workflows/ci.yml` (removed conditional skip).
  - **`R50` (Portability & CI Reproducibility Verifier)**: Added zero-dependency `scripts/verify-portability.mjs` (`npm run verify:portability`) supporting both authoritative Git mode and snapshot `.gitignore` evaluation mode (honestly reporting `unverified-no-git-metadata` when `.git/` is absent), verifying mandatory CI inputs, skill assets, private exclusions, and absence of conditional `verify:skills` skips; wired into `scripts/run-ci-verification.mjs` and `.github/workflows/ci.yml`.
  - **`R51` (Strict Pricing Underflow & Caller Provenance)**: Updated `src/shared/pricingPolicy.ts` to verify an exact-zero mantissa (`/^[+]?0*(?:\.0*)?$/`) whenever `Number(trimmed) === 0`, rejecting underflowed positive strings (`"1e-400"`, `"1e-9999"`, `"1e-324"`, 401-digit nonzero decimals) as `'unknown'` while preserving genuine zeros (`0`, `"0"`, `"0.0"`, `"0e-400"`, `"0.000e+10"`) and representable tiny positives (`"5e-324"` -> `'paid'`). Traced `allowedKeyModels`: `AgentAdapter.toAgentRequest()` never forwards `reqBody.allowedKeyModels`, and removed the unverified `(request as any).allowedKeyModels` trust path from `AgentIntegrationService.ts` so `keyId`-scoped calls always fail closed via `resolveKeyModelAuthorization()`.
  - **`R52` (Documentation Provenance & SHA Validation)**: Corrected the prior mistyped `5dc9d15f…e2d8` SHA to verified `5dc9d15f74542ff0b8e456e5b75c9405526e36d0` across docs and recorded runs `50457053497`, `50460252496`, and `50461842616`. Added `src/server/tests/p01ReviewR49R52.test.ts` (`npm run test:review-r49-r52`).

---

## 30. Deterministic Engineering Skill Bootstrap & Workspace Portability (`R53`, `2026-12-20`)

- **Reviewed Commit**: `f4e76c79a32565451096a65d788d79a6bdc42a2e` (hosted GitHub Actions **`50620144525 — FAILED`**, job `156195711094`).
- **Root Cause Confirmed**: Independent GitHub tree inspection (and direct AI Studio snapshot check) confirmed `AGENTS.md`, `.agents/skill-registry.json`, `.agents/skill-routing.md`, and the 4 `PROJECT_NOTES.md` files were present, while all 9 upstream `SKILL.md` and all 9 upstream `LICENSE*` files were dropped by the AI Studio export mechanism even with selective `.gitignore` allowlisting in place.
- **Historical CI Lineage**: `50457053497` (`FAILED`, lockfile) → `50460252496` (`5dc9d15f74542ff0b8e456e5b75c9405526e36d0`, `SUCCESS`) → `50461842616` (`7d462d105a7530e3eb97aeb76e5e198a9dfbaef2`, `FAILED`, missing `.agents/`) → `50620144525` (`f4e76c79a32565451096a65d788d79a6bdc42a2e`, `FAILED`, missing 18 upstream skill/license assets).
- **Owner-Accepted Baselines (Unchanged)**: `P01-A-01` (`d0a43874` / CI `49842962887`), `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`). `P01-A-03`–`P12` remain paused. `src/server/tests/agentActivityPersistence.test.ts` remains untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Implemented Changes (`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND NEW HOSTED CI PENDING`)**:
  - **`R53.1` (`scripts/bootstrap-skills.mjs` & Registry License Checksums)**: Added zero-dependency Node.js bootstrapper enforcing hardcoded approved GitHub repositories (`vercel-labs/skills`, `obra/superpowers`, `anthropics/skills`, `github/awesome-copilot`), full 40-char commit SHAs, explicit `licenseSourcePath` + independently verified `licenseSha256` checksums for all 9 skills, missing-only downloads, hash verification before atomic temp-file writes, `--repair` gate for corrupted existing files, `--offline` mode with actionable diagnostics, redirect/host/symlink/traversal/oversized rejections, bounded retries & timeouts, zero credentials, and zero execution of downloaded content.
  - **`R53.2` (CI Sequence & Bounded Timeouts)**: Updated `.github/workflows/ci.yml` and `scripts/run-ci-verification.mjs` to run unconditionally: `npm ci` → `npm run bootstrap:skills` → `npm run verify:skills` → `npm run verify:portability` → existing suites + `npm run test:review-r53` (no new third-party actions; bounded timeouts on bootstrap/verify steps).
  - **`R53.3` (Portability Semantics)**: Updated `scripts/verify-portability.mjs` to separate `required-tracked-source` files from `reproducible-reviewed-asset` files (the 9 `SKILL.md` + 9 `LICENSE*` files), adding `--pre-bootstrap` mode while requiring full post-bootstrap verification and continuing to support offline fully vendored workspaces.
  - **`R53.4` (Exact Failure Reproduction & Regressions)**: Added `src/server/tests/p01ReviewR53.test.ts` (`npm run test:review-r53`) covering simulated checkout missing all 18 files, restoration, zero-download idempotency, offline cache/failure diagnostics, repair mode, invalid checksums/licenses/repos/SHAs/redirects/sizes/paths/symlinks, retries, CI ordering, and doc provenance.
  - **`R53.5` / `R53.6` (Routing & Docs Sync)**: Updated `AGENTS.md`, `docs/engineering/AI_STUDIO_WORKFLOW.md`, `IMPLEMENTATION_PLAN.md`, `docs/TECHNICAL_DEBT.md`, and `docs/brain/pages/{Project State,Tasks,Decisions}.md` with the 8-step instruction-based skill bootstrap workflow (no native AI Studio auto-loading claim). Production runtime code, `package-lock.json`, and external Notion records were NOT modified.

---

## 31. Post-P01-A-02 Production Corrections — Batch A (`R54`, `R55`, `R56`, `R58`, `2026-12-20`)

- **Verified Baseline**: `34ef19aa156249c92ede3bd0f3c3b44d5b875de7` (hosted GitHub Actions **`50621423227 — SUCCESS`**, `R53` verified: 9 skills / 18 assets restored, `test:review-r53` `7/7`, Playwright `11/11`).
- **Owner-Accepted Baselines (Unchanged)**: `P01-A-01` (`d0a438743092be044285e7a4cf44dbfbd112279f` / CI `49842962887`), `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`). `P01-A-03`–`P12` remain paused. `src/server/tests/agentActivityPersistence.test.ts` remains untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Production Observations Addressed (`TinyFish` regression evidence; external Notion untouched)**:
  - `DG53-A` (Session `67840287`): ~35s Thinking, no progressive text, end-dump of 100 items, Stop missing during visible text.
  - `DG53-B` (Session `68030755`): Switching sessions during generation dropped assistant/pending/stopped/error state on return.
  - `DG53-C` (Session `68049859`): HTTP `503` `HIGH DEMAND` — truthful status/error UI with manual-only Retry (zero paid auto-retry).
  - `DG53-E` (Session `68249731`): Stop before first visible text erased the assistant message instead of keeping an honest Stopped indicator + Retry across reloads.
  - `DG53-F` (Session `68441212`): Edit (`2+3`→`2+4`) & View History badge disappeared after reload; no Regenerate action visible.
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI AND PRODUCTION STREAMING VERIFICATION PENDING`** (not self-accepted).
- **Implemented Batch A Scope**:
  - **`R54` (True End-to-End SSE Streaming & Abort Propagation)**: Pure streaming SSE parser (`src/shared/streamingProtocol.ts` — UTF-8 multi-byte streaming `TextDecoder` + EOF flush, CRLF/LF/split CR, split `[DONE]`, SSE `:` heartbeats, multi-line `data:`, malformed JSON resilience, `event: end`); `genAiStreamPatch.ts` EOF flush + rolling 16-char tail; `AgentAdapter.ts` flush/writable guards; `ChatController.ts` SSE headers (`no-cache, no-transform`, `X-Accel-Buffering: no`), `flushHeaders()`, immediate `: sse connected\n\n` handshake, 15s `: keepalive\n\n` (`unref()`), `req/res` close `AbortController` propagation to both `generateContentStream` and `AgentIntegrationService.handleRequest()`, and unified `cleanupStreamLifecycle()` in normal/error/`finally` paths.
  - **`R55` (Adaptive Text Reveal & Progressive Markdown)**: `src/shared/adaptiveReveal.ts` (`Intl.Segmenter` grapheme splitting with Vietnamese/emoji ZWJ fallback, 80–150 cps prose, 150–300 cps fenced code, instant first text, backlog catch-up, `<1s` post-transport drain, `prefers-reduced-motion`, hidden-tab fast-forward + visibility reconcile, privacy-safe numeric-only telemetry); `src/shared/progressiveMarkdown.ts` isolating finalized `stableBlocks` from active `tailBlock` (keeping unclosed fences and `$$` display math in `tailBlock`); `ChatMessage.tsx` `React.memo` `StableMarkdownBlock` + 140ms opacity-only `.stream-reveal-tail` (removed conflicting `setTimeout(15)`); smart scroll pause (>80px from bottom) + floating `Jump to latest` button (`ChatWindow.tsx`).
  - **`R56` (Deterministic Exact-Visible-Text Stop & Multi-Session Continuity)**: Concurrent per-session `ChatGenerationCoordinator` (`activeRunBySession: Map<string, number>`, immutable `GenerationBinding`, phase/displayed-text/thinking-duration tracking); synchronous `handleStop(targetSessionId?)` cancels rAF, freezes exact rendered text via `revealCtrl.stop()` (never draining buffered tail), aborts transport, and preserves `STOPPED_BEFORE_TEXT_MESSAGE` (`stoppedReason: 'user_before_text'`) when stopped before first text; `AgentPanel.tsx` matches honest stop-before-text preservation; session-switch restores live/stopped/error state without global `isLoading` lock across unrelated sessions.
  - **`R58` (Revision-Aware Persistence, Edit History, Regenerate & Honest Error Recovery)**: Backward-compatible `{ __dgMeta: 1, ... }` envelope inside `messages.attachments` JSONB (`encodeMessageMetaIntoAttachments` / `decodeMessageMetaFromAttachments` / `stripInternalMetaAttachments`, supporting both `string[]` `editHistory` and object entries, stripped from UI & LLM parts); monotonic per-user `clientRevision` check + revision-safe session diff/upsert in `UserController.ts` (never deleting newer DB sessions via stale `PUT`); immediate persistence on edit/revert; added `handleRegenerateMessage` and `handleRetryMessage` (no duplicate user prompt); preserved `ChatHttpError` (`503` manual Retry only, zero auto-retry).
- **Additive Future Schema Proposal (Not Executed — Zero Destructive Migrations)**: Add nullable `messages.metadata jsonb` column (and durable `users.state_revision bigint` column) in **`P01-B-01`** to supersede the transitional `__dgMeta: 1` envelope inside `messages.attachments` and in-memory `userStateRevisions` map on multi-instance serverless deployments.
- **Future `P03-A` Streaming UI Alignment**: Preserve progressive block memoization, `Jump to latest`, accessible `Retry`/`Regenerate`/`View History` actions, and reduced-motion guarantees during the owner-reviewed `P03-A` chat-first redesign prototype gate.
- **Deferred Batch B (Not Started)**: `R57`, `R59`, `R60` remain explicitly deferred out of Batch A.
- **New Verification Suites**: `src/server/tests/p01ReviewR54BatchA.test.ts` (`npm run test:review-r54-batch-a`, including live local ephemeral Express SSE relay integration test) and `e2e/batchAStreamingReliability.spec.ts` (scenarios A–L), wired into `scripts/run-ci-verification.mjs` and `.github/workflows/ci.yml`.

---

## 32. Post-P01-A-02 Batch A — Independent Review Corrections Round 1 (`R54.1–R54.4`, `R55.1`, `R56.1–R56.3`, `R58.1–R58.2`, `2026-12-20`)

- **Reviewed Baseline**: `42121eac498eeea5bff8f3a0eb246e2786173910` (hosted GitHub Actions **`50626960552 — SUCCESS`**, Batch A `30/30`, Playwright `23/23` mocked E2E).
- **Independent Production Incidents Targeted (`TinyFish` — preserved untouched)**: `DGA54` (80-item stop at 34 / lost assistant response after reload), `DGA56` (failed edit `2+3`→`2+4` reverted on reload and duplicated `5` + failed response), `DG53-F` (edited version lost on reload), `DG53-B` (active generating session switch re-verification).
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT SOURCE RE-REVIEW, HOSTED CI, POSTGRESQL VERIFICATION AND PRODUCTION RETEST PENDING`** (not self-accepted; Batch B `R57`/`R59`/`R60` and `P01-A-03`–`P12` remain paused).
- **Implemented Round 1 Corrections** (full matrix in [`docs/engineering/BATCH_A_CORRECTIONS_R1.md`](./docs/engineering/BATCH_A_CORRECTIONS_R1.md)):
  - **`R54.1` / `R54.2`**: Removed transport-complete `flushAll()` snap; added `transport_complete` / `draining` phases with ~1000ms safety drain timer; switched `adaptiveReveal.ts` to O(delta) append, bounded tail re-segmentation, and incremental `FenceState`; added bounded O(1) `.stream-reveal-delta` / `.stream-reveal-structured` opacity-only fade in `ChatMessage.tsx` and `index.css` (disabled under `prefers-reduced-motion`).
  - **`R54.3` & Bug Found**: Added real `ChatController` SSE integration suite (`src/server/tests/batchAStreamingIntegration.test.ts`, `7/7` PASS using barrier-synchronized stub via `di.llmService.getClient`). **`SSE-05` uncovered and fixed a real production bug**: `AgentIntegrationService.ts:1095` previously swallowed mid-stream upstream `503`/provider errors when partial output existed, emitting a false `event: end`.
  - **`R54.4`**: Enforced explicit `event: end` / `data: [DONE]` terminal event tracking in `consumeChatSseStream` (`ChatStreamInterruptedError` for `unexpected_eof` and `invalid_terminal`), truthful `INTERRUPTED` badge and `'Connection closed before response completed.'` notice with manual `Retry`.
  - **`R55.1` / `R56.1` / `R56.2` / `R58.1`**: Guarded `sessionsRef.current` against stale React renders and `AgentPanel.tsx` `abortControllerRef.current` cleanup; awaited edit persistence before `handleSubmit`; implemented strict FIFO `createSerializedStateSyncQueue` refusing to advance `syncedRevision` on `staleIgnored: true`; added explicit `partial: true, keepalive: true` flags and `deletedSessionIds`; added transactional `SELECT ... FOR UPDATE` row lock, ownership predicates, monotonic `updatedAt` guard, cross-session message ID `409 MESSAGE_ID_CONFLICT`, and partial-write preservation of omitted `attachments`/`imageUrl`/`videoUrl`/`rating` in `UserController.ts`; added secret/thinking-free `sessionStorage` recovery (`devgenie_recovery_v1:*`) cleared on acknowledged DB save and logout (`storageService.ts`).
  - **`R56.3`**: Completely removed raw `thinkingContent` from `PersistedMessageMeta`, `encodeMessageMetaIntoAttachments`, `decodeMessageMetaFromAttachments` (scrubs legacy rows on read), `UserController.ts`, `chatGenerationCoordinator.ts`, and `useChatSessions.ts`, while keeping numeric `thoughtDurationSeconds` visible on historical turns.
  - **`R58.2`**: Added `src/server/tests/batchAPersistenceIntegration.test.ts` (`DB01–DB20`, fail-closed host/URL guard; API/SQL semantics — non-superuser RLS verification remains separate) and dedicated `persistence-integration` GitHub Actions job (`postgres:16-alpine`).
- **Existing Test Adjustments**: `p01ReviewR39R45.test.ts` (`R43.2` `thinkingContent === undefined`, `R43.5` `['keepalive', 'partial', 'sessions']`), `p01ReviewR54BatchA.test.ts` (#21 `thinkingContent === undefined`), `e2e/postA02Regressions.spec.ts` (emit `event: end\ndata: {}\n\n` in mocked SSE helper).
- **Additive Schema Migration Proposal (NOT EXECUTED)**: `ALTER TABLE users ADD COLUMN IF NOT EXISTS state_revision bigint NOT NULL DEFAULT 0;` and `ALTER TABLE messages ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;` (rollout & rollback plan in `BATCH_A_CORRECTIONS_R1.md`).
- **Deferred Batch B (`R57`, `R59`, `R60` — Docs-Only, Not Started)**: Remains paused until owner authorization.
- **Owner-Provided Gemini Free Test Model Priority (Historical Observation Only — NOT Permanent Pricing/Quota Policy)**:
  1. Gemini 3.8 Flash (`5` RPM / `20` RPD)
  2. Gemini 3.1 Flash Lite (`15` RPM / `500` RPD)
  3. Gemini 3.5 Flash Lite (`15` RPM / `500` RPD)
  4. Gemini 3.6 Flash (`5` RPM / `20` RPD)
  5. Gemini 3 Flash (`5` RPM / `20` RPD)
  6. Gemini 4 Hydrogen (`5` RPM / `20` RPD)
  7. Gemini Helium (`5` RPM / `20` RPD)
  8. Gemini 2.5 Flash Lite (`10` RPM / `20` RPD)
- **Verification**: `verify:ci` PASS (incl. `test:batch-a-corrections` `18/18`, `test:streaming-integration` `7/7`, `test:review-r39-r45` `16/16`, `test:review-r54-batch-a` `30/30`), Playwright `37/37` PASS (`23/23` existing + `14/14` new `PW01–PW14`, mocked backend), `npm audit` `32` advisories unchanged (`TD-07`), sentinel untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`). `DB01–DB20` is `BLOCKED` locally (`DATABASE_URL` absent) and wired into CI.

---

## 33. Post-P01-A-02 Batch A — Independent Review Corrections Round 2 (`R2-01`–`R2-12`, 2026-12-21)

- **Reviewed Baseline**: `a161eeaa27e2e33b80524ddcfe601a3ae8ce74af` (hosted GitHub Actions **`50776179583`** — main `verify` job `156690769963` **SUCCESS**, `persistence-integration` job `156690770244` **FAILED** at `DB01` `404 !== 200`).
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW, HOSTED CI, POSTGRESQL VERIFICATION AND PRODUCTION RETEST PENDING`** (not self-accepted; Batch B `R57`/`R59`/`R60` and `P01-A-03`–`P12` remain paused).
- **Summary of Round 2 Corrections** (full matrix in [`docs/engineering/BATCH_A_CORRECTIONS_R2.md`](./docs/engineering/BATCH_A_CORRECTIONS_R2.md)):
  - **`R2-01` / `R2-02` / `R2-03`**: Fixed double `/api/user/user/state` mount via shared `mountUserController(app)`, gated startup auto-migrations with test-only `DEVGENIE_SKIP_AUTO_MIGRATIONS=true`, added `chk_interaction_response_compatibility` parity and `sortMessagesDeterministically`, and replaced hardcoded `/18 suites` with exact dynamic counts across 20 independent `DB01–DB20` cases, `EDIT01–EDIT03`, `KEY-DB01–KEY-DB10`, and `DB-FRESH-PROC`.
  - **`R2-04` / `R2-05` / `R2-06` / `R2-07` / `R2-08` / `R2-09`**: Synchronous `messagesRef` + strict edit persistence ack checking before `handleSubmit`; superseded-run rejection in `ChatGenerationCoordinator.finalize`; truthful `PUT /api/user/state` acks (`acceptedWrite`, `staleIgnored`, `noOp`, `partial`, `appliedSessionIds`, `staleSessionIds`) with post-commit `userStateRevisions.set()`; explicit field-presence `mergePersistedMessageMeta` (no truthiness bugs, honors clears, strips `thinkingContent`, single `__dgMeta: 1`); late-hydration guards; `STOP01–STOP05`.
  - **`R2-10`**: Added separate real-backend Playwright suite (`playwright.db.config.ts`, `e2e/liveDbPersistence.spec.ts`, `LIVE-DB-PW01–LIVE-DB-PW10`) hitting real Express + `UserController` + disposable PostgreSQL (wired into CI `persistence-integration` job).
  - **`R2-11` / `R2-12` (Urgent Amendment)**: Fixed stuck `"SAVING GOOGLE CREDENTIAL..."` via bounded `createCredentialRegistrationController` (`15s` persist, `10s` verify, `15s` discovery, `Cancel Save`, save-before-verify decoupling, lost-ack reconciliation, zero duplicate submissions) backed by dedicated idempotent `GET/POST/PATCH/DELETE /api/user/keys` endpoints returning masked metadata only (fail-closed `503 ENCRYPTION_UNAVAILABLE`, `409 KEY_ID_CONFLICT`, zero plaintext in responses/storage/logs, routine state PUTs omit `apiKeys`).
- **Verification**: `verify:ci` **PASS** (incl. `test:batch-a-r2` `17/17`, `test:credential-registration` `20/20`, `test:streaming-integration` `7/7`), mocked Playwright **`45/45` PASS** (`8/8` `KEY-PW01–KEY-PW08` + `37/37` existing), `verify:portability` **PASS**, `npm audit` `32` advisories unchanged (`TD-07`), sentinel untouched (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`). `test:persistence-integration` and `test:persistence-browser` are **BLOCKED locally** (`DATABASE_URL` absent) and wired into CI.
- **Deferred Batch B (`R57`, `R59`, `R60`) & Owner Gemini Free-Model Priority**: Unchanged; Batch B remains deferred until explicit owner authorization.

---

## 34. Post-P01-A-02 Batch A — Urgent Production Database Corrections R3 (`R3-01`–`R3-07`, 2026-12-21)

- **Reviewed Baseline**: `d3d3aefdcd69dedade9ca3dc4dfdb7bab4ebf4d8` (hosted GitHub Actions **`50858922250`** — FAILURE: `30/34` PostgreSQL tests passed; `DB13`, `EDIT01`, `EDIT02`, `KEY-DB10` failed; security CI failed on `public/assets/aistudio/image_*.png`).
- **Production DB Evidence**: Supabase PostgreSQL 17 lock wait on `api_keys` insert (`SQLSTATE 55P03`, `users / FOR KEY SHARE`, PID `829768` blocked by PID `829746`). Blocking SQL finished before live inspection; `PUT /api/user/state` `.for('update')` is a strong candidate root cause (not independently proven as PID `829746`).
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW, HOSTED POSTGRESQL CI AND PRODUCTION CREDENTIAL REGISTRATION RETEST PENDING`** (not self-accepted; Batch B and `P01-A-03`–`P12` remain paused).
- **Summary** (full report in [`docs/engineering/BATCH_A_CORRECTIONS_R3.md`](./docs/engineering/BATCH_A_CORRECTIONS_R3.md)):
  - **`R3-01`**: Switched `PUT /api/user/state` `users` lock from `.for('update')` to `.for('no key update')`; decoupled `POST /api/user/keys` `user_preferences` activation into a short separate post-commit transaction (`activationSucceeded`/`activationWarning`).
  - **`R3-03` / `R3-04`**: Replaced legacy `tx.delete(apiKeys)` + reinsert with targeted upsert-only; moved `encryptKey` and payload normalization pre-transaction; skipped unchanged `userPreferences`, `customSkills`, `sessions`, and `messages` rows (`diffChangedMessageRows`); batched session ownership lookups.
  - **`R3-05`**: Separated `DB_LOCK_TIMEOUT` (`55P03`), `DB_TIMEOUT` (`57014`), and `DB_CONNECTION_TIMEOUT` server/client classifications; added privacy-safe `timingsMs`.
  - **`R3-06` / `R3-07`**: Added `authoritativeDelete` guard + `DELETE /api/user/sessions/:id` (`DB13`), forwarded `authoritativeMessages: true` on edit/revert/truncate snapshots (`EDIT01`/`EDIT02`), removed `JWT_SECRET` fallback from `encryptKey()` while preserving read-only legacy decryption (`KEY-DB10`), and deleted unreferenced `public/assets/aistudio/*` files.
- **New Suites & CI Wiring**: `src/server/tests/postgresLockContention.test.ts` (`LOCK01–LOCK08`, `test:pg-locks` in CI `persistence-integration`) and `src/server/tests/batchAR3.test.ts` (`test:batch-a-r3` in `verify:ci` and CI `verify`).

---

## 35. Post-P01-A-02 Emergency Corrections R5 (`R5-01`–`R5-06`, 2026-12-22)

- **Reviewed Baseline**: `fa0691c1a951efca17cb0802e7e3f9add86d112e` (hosted GitHub Actions **`51079976072`**, failed job `157722246084`: `verify`, PG persistence, and PG locks passed; `persistence-integration` timed out at `npx playwright install --with-deps chromium` so `LIVE-DB-PW01–10` never ran).
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI AND PRODUCTION PERFORMANCE RETEST PENDING`** (not self-accepted; Batch B `R57`/`R59`/`R60` and `P01-A-03`–`P12` remain paused).
- **Summary** (full report in [`docs/engineering/BATCH_A_CORRECTIONS_R5.md`](./docs/engineering/BATCH_A_CORRECTIONS_R5.md)):
  - **`R5-01`**: Added `/scripts/install-playwright-ci.mjs` (exact locked Playwright CLI, separated `install-deps chromium` vs `install chromium`, bounded max 3 retries, 180s per-attempt timeouts, sanitized `$GITHUB_STEP_SUMMARY`) and pinned `ubuntu-24.04` in `/.github/workflows/ci.yml` (`test:r5-ci` `10/10`).
  - **`R5-02`**: Added unified `RetryBudgetGovernor` (`MAX_AUTOMATIC_RETRIES_PER_REQUEST = 1` across transient + thought-signature recovery combined), disabled silent SDK retries (`openai`: `maxRetries: 0`, `GoogleGenAI`: `attempts: 1`), and blocked retries after public text, cancellation, or side-effecting tool execution.
  - **`R5-03`**: Hardened error sanitization for URL userinfo/query secrets, HTTP headers, nested `.cause`, `AggregateError`, and circular objects; sanitized raw `console.warn`/`console.error` calls in `AgentIntegrationService.ts` and `ChatController.ts` (`test:r5-retry` `18/18` covering `RETRY01–RETRY12`, `LOG01–LOG06`).
  - **`R5-04`**: Added pure `IncrementalSessionSyncTracker` (shared singleton across `useChatInteractions` and `useDevEngineEffects`) with `WeakMap` O(changed) digest caching, full message/attachment/metadata hashing, account-epoch reset, stale-ack rejection, pre-hydration edit preservation (`SYNC11`), and `markSessionSynced` deduplication (`test:r5-sync` `12/12`).
  - **`R5-05` / `R5-06`**: Added deterministic behavioral performance tests (`test:r5-performance` `12/12`, `PERF01–PERF12`), monotonic end-to-end latency observability (`X-DevGenie-Request-Id`, `ClientLatencyTracker`, compact `AdminDebugView.tsx` diagnostics card showing `'unavailable'` for missing metrics), and concurrent pre-generation persistence awaited before `res.end()`.
  - **Real Defect Caught by `PW-R5-05`**: Fixed `ChatWindow.tsx:621` passing `onClick={handleStop}` directly (forwarding a `MouseEvent` object as `targetSessionId`, leaving the active SSE `AbortController` unaborted while showing `STOPPED`); guarded `handleStop` in `useChatSessions.ts` and wrapped `onClick={() => handleStop()}` (`PW-R5-01`–`PW-R5-12` `12/12` PASS; `Scenario D/E/G` `3/3` PASS).
- **Blocked / Not Executed**: `test:persistence-integration`, `test:pg-locks`, and `test:persistence-browser` (`LIVE-DB-PW01–10`) **BLOCKED locally** (`ECONNREFUSED 127.0.0.1:5432`; wired into CI); hosted CI (`HAS_DOT_GIT=false`) and live production latency retest remain pending.

---

## 36. Post-P01-A-02 Emergency Corrections R6 (`R6-01`–`R6-05`, 2026-12-23)

- **Reviewed Baseline**: `9d0a4d4536ced08a2760871c6561441d25001aab` (hosted GitHub Actions **`51092797617`**, job `157766973485` passed, PostgreSQL browser job `157766975544` failed 5/10: `PW05`, `PW06`, `PW08`, `PW09`, `PW10`).
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI, REAL POSTGRESQL BROWSER VERIFICATION AND PRODUCTION RETEST PENDING`** (not self-accepted; Batch B `R57`/`R59`/`R60` and `P01-A-03`–`P12` remain paused).
- **Summary** (full report in [`docs/engineering/BATCH_A_CORRECTIONS_R6.md`](./docs/engineering/BATCH_A_CORRECTIONS_R6.md)):
  - **`R6-01`**: Isolated every `LIVE-DB-PW01`–`PW10` test in `/e2e/liveDbPersistence.spec.ts` with per-test synthetic users/JWTs/keys/sessions, explicit SQL prerequisites, History Archive reload contract, and `try/finally` cleanup.
  - **`R6-02`**: Wired `markLocalMutation` / `removeSession` into production React handlers in `useChatSessions.ts`, preserved pre-hydration mutations across `seedBaseline`, guarded `ensureUser`/`reset` with `tracker.isSeeded()`, and isolated account switch/logout (`test:r6-hydration` `8/8`).
  - **`R6-03`**: Added monotonic per-resource ACK tokens, delete tombstones, `sessionMutationVersions`, and strict `Array.isArray(result.appliedSessionIds)` (`[]` acknowledges zero sessions vs `undefined` legacy fallback) (`test:r6-sync` `12/12`).
  - **`R6-04`**: Added generation-bound DOM commit & separated browser/server latency diagnostics (`AdminDebugView.tsx`), stale-generation overwrite guard, and fixed the ~5s `"Initializing neural generation process for model"` label (`test:r6-performance` `10/10`).
  - **`R6-05`**: Classified `lifecycle`/`routing`/`status`/`tool` logs, removed fabricated `"Internal Monologue"` / analyzing copy, counted `Tools (N)` strictly from executed tools, returned `null` for trivial FAST/AUTO chat, restored `Thought for Ns` strictly for real thinking metadata (`PW12`), and audited Stop cancellation (`test:r6-activity` `12/12`).
- **Verified Locally**: `npm run verify:ci` **PASS (exit 0)**, mocked Playwright **`63/63` PASS** (incl. `PW-R6-01`–`PW-R6-05` & `PW12`), `report-npm-audit` `32` advisories unchanged (`TD-07`), sentinel SHA-256 unchanged (`f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Blocked / Not Executed**: `test:persistence-integration`, `test:pg-locks`, and `test:persistence-browser` (`LIVE-DB-PW01–10`) **BLOCKED locally** (missing PostgreSQL binaries and container runtime); hosted CI and production retest pending.

---

## 37. Post-P01-A-02 Emergency Corrections R7 (`R7-01`–`R7-09`, 2026-12-23)

- **Reviewed Baseline**: `d384b0fa7e0b4b0cd773b448b3bb0319b9ddba04` (hosted GitHub Actions **`51301431403`**, baseline status `SUCCESS`).
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI, REAL POSTGRESQL CONCURRENCY VERIFICATION AND PRODUCTION RETEST PENDING`** (not self-accepted; Batch B `R57`/`R59`/`R60`, `P01-A-03`–`P12`, and `P01-B-01` implementation remain paused).
- **Five Confirmed Production Incidents Targeted**:
  - **Incident A (`DB_LOCK_TIMEOUT` `SQLSTATE 55P03`)**: `PUT /api/user/state` contended on `SELECT ... FROM users WHERE id = $1 FOR NO KEY UPDATE`. Narrowed lock scope in `UserController.ts`: preference-only partial writes use `lockScope: 'none'`; session-only partial writes use `lockScope: 'session_rows'` (deterministic sorted `sessions` row locks via `.orderBy(sessions.id).for('no key update')` without locking `users`, and skip global stale `clientRevision` rejection across distinct sessions); full-sync / delete / credential / mixed writes retain `users FOR NO KEY UPDATE`. *(Note: the specific external blocking PID/transaction in production Supabase PG logs was not directly captured; do not assume a single blocking query without live `pg_stat_activity` evidence.)*
  - **Incident B (Edit persistence failure `13+9 -> 13+10`)**: `handleEditMessage` / `handleRevertMessage` now persist under per-session lock (`editingSessionsRef`), store a recoverable edit draft (`devgenie_edit_draft_v1:<uid>:<sessionId>`), wait for server ack before committing UI state (`skipUiStateUpdate: true`), restore `prevCommittedMessages` on failure, and emit **one** deduplicated error (`operationId`).
  - **Incident C (Regenerate failure)**: `handleRegenerateMessage` keeps the previous assistant answer visible under `regeneratingSessionsRef` until `persistSessionSnapshot` succeeds; on failure restores `prevCommittedMessages` and emits **one** deduplicated error.
  - **Incident D (Stop persistence divergence)**: `ConversationMessageService.saveMessage()` enforces `evaluateGenerationFinality()` in memory and SQL (`ON CONFLICT (id) DO UPDATE ... SET ... WHERE messages.session_id = excluded.session_id AND NOT EXISTS (... __dgMeta='1' AND (stopped='true' OR generationPhase='stopped'))`) while preserving non-empty `messages.attachments` when incoming `attachments` is `[]`. `AgentIntegrationService.ts` re-checks `!activeExecution.cancelled && !abortController.signal.aborted` before saving and emitting `message_saved`.
  - **Incident E (Over-sized immediate persistence)**: `persistSessionSnapshot`, `handleSubmit`, `flushUserState`, `devgenie:session-deleted`, and `buildKeepaliveSessionsPayload` send strictly targeted minimal payloads (`partial: true`, single session or explicit `deletedSessionIds`, omitting unrelated `sessions`/`preferences`/`customSkills`).
- **Diagnostics & Observability (`R7-08`)**: Added pure shared `src/shared/persistenceDiagnostics.ts`, authenticated privacy-safe `GET /api/user/state/diagnostics`, response `timingsMs` forwarding in `chatGenerationCoordinator.ts` + `useChatSessions.ts`, and read-only `PersistenceDiagnosticsCard` in `AdminDebugView.tsx` (distinguishing `measured` vs `estimated` vs `unavailable`).
- **New Verification Assets (`R7-09`)**: `r7Persistence.test.ts` (`test:r7-persistence`), `r7Incremental.test.ts` (`test:r7-incremental` + `R7-07` synthetic fixture benchmark), `r7StopAndFinality.test.ts` (`test:r7-stop`), `r7EditRegenerate.test.ts` (`test:r7-edit-regenerate`), `r7PostgresConcurrency.test.ts` (`test:r7-pg`, real PG multi-connection), `e2e/emergencyCorrectionsR7.spec.ts` (`PW-R7-01`–`04`), and `e2e/liveDbRecoveryR7.spec.ts` (`LIVE-R7-PW01`–`10` in `playwright.db.config.ts`). Full report: [`docs/engineering/BATCH_A_CORRECTIONS_R7.md`](./docs/engineering/BATCH_A_CORRECTIONS_R7.md).

---

## 38. `P01-B-01` Future Persistence Architecture Plan *(Docs Only — Not Authorized for Implementation)*

This design blueprint captures the target durable architecture for `P01-B-01` so R7 emergency mitigations evolve cleanly without architectural rework. **No DB schema changes or `P01-B-01` code changes are authorized in R7.**

- **A. Resource-Scoped REST APIs**: Replace monolithic `PUT /api/user/state` for normal mutations with narrowly scoped endpoints: `PUT /api/user/preferences`, `PUT /api/user/skills`, `POST/PATCH/DELETE /api/user/sessions/:id`, `PUT /api/user/sessions/:id/messages/:messageId`, `POST /api/user/sessions/:id/truncate`, and `POST /api/user/sessions/:id/runs/:runId/stop`. Retain `GET /api/user/state` as a read/bootstrap projection (paginated summary + active session) and deprecate full-state PUT after client cutover.
- **B. Durable Optimistic Concurrency Control (OCC)**: Replace process-local `userStateRevisions` `Map` with durable columns (`sessions.revision bigint`, `messages.revision bigint`, `user_preferences.revision bigint`, `users.state_revision bigint` only if cross-entity snapshots remain). Enforce atomic `UPDATE ... WHERE id = $1 AND revision = $expected` returning HTTP `409` with the authoritative row version for deterministic client reconciliation.
- **C. Idempotency & Deduplication**: Add client-generated `Idempotency-Key` headers / durable `mutation_receipts (user_id, idempotency_key, target_type, target_id, response_code, response_body, created_at)` with TTL cleanup so network retries, unload keepalives, and double-clicks never duplicate messages, edits, truncations, or key activations.
- **D. Scalable PostgreSQL Access & Contention Elimination**: Eliminate cross-session `users` row locks entirely for chat/message writes; lock strictly the target row/partition in deterministic ascending ID order; use covering composite indexes `(session_id, sequence_num)` and `(user_id, updated_at DESC)`; cap transaction scope to DB-only work (no encryption, validation, or upstream RPCs inside transactions); tune statement/lock timeouts and connection pooling for Supabase PgBouncer transaction mode.
- **E. Durable Chat Generation Lifecycle**: Persist canonical `chat_runs` (`id, session_id, user_id, assistant_message_id, status, started_at, terminal_at, stop_requested_at, stopped_reason, model, provider, request_id`) and explicit `messages.metadata jsonb` + `messages.generation_phase` columns replacing the transitional `__dgMeta: 1` envelope in `messages.attachments`. Enforce monotonic server-side state transitions (`streaming -> stopped | completed | failed | interrupted`) so late chunks or stream teardown cannot overwrite terminal `stopped` turns.
- **F. Offline, Recovery & Multi-Device Sync**: Persist bounded unsynced mutation drafts (IndexedDB / scoped `localStorage`) keyed by `(userId, sessionId, operationId)` with explicit conflict UX (`keep local` / `load server` / `merge`); sync incremental deltas via cursor (`updated_after` + `revision`) and optional lightweight Supabase Realtime / SSE change invalidation across tabs and devices.
- **G. Security & Row-Level Security (RLS)**: Enable strict Postgres RLS policies scoped to `auth.uid()` / verified tenant context on `sessions`, `messages`, `chat_runs`, `user_preferences`, `custom_skills`, `api_keys`, and `mutation_receipts`; remove service-role bypasses from user-facing request paths; enforce non-superuser RLS integration tests in CI separately from owner-role persistence tests.
- **H. Pagination & Data Scalability**: Paginate session lists (keyset cursor on `(updated_at, id)`), paginate message history per session (tail-first window with lazy scrollback), avoid returning full attachment blobs or metadata histories on sidebar list endpoints, and introduce retention/archival policies for deleted sessions and `mutation_receipts`.
- **I. Future Agent & Durable Execution Compatibility**: Align `chat_runs` and `messages.revision` with `P01-B-02` (`agent_events` dual-cursor `textSnapshotSeq` + `lastDurableSeq` replay) and `P04` durable background workers (`pgmq` job leases, side-effect idempotency receipts, resumable checkpoints) so chat, edit, stop, tool execution, and workspace snapshots share one authoritative persistence model.

---

## 39. Post-P01-A-02 Targeted Corrections `R7.1` (`R7.1-01`–`R7.1-06`) & Legacy Feature Audit Plan (`LFR-01`–`LFR-10`, Docs Only, 2026-12-23)

- **Reviewed Baseline**: `9990cbe966111f04d6ef830679b2ba11532ccc22` (hosted GitHub Actions **`51316891054`**: verification job `158529931649` SUCCESS; PostgreSQL integration job `158529932216` FAILURE at `DBR7-03`: `Expected: Same B / Received: Same A`; real PG browser suite skipped).
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW, HOSTED CI, POSTGRESQL VERIFICATION AND PRODUCTION STOP CONSISTENCY RETEST PENDING`** (not self-accepted; Batch B `R57`/`R59`/`R60`, `P01-A-03`–`P12`, `P01-B-01` implementation, and legacy feature recovery implementation remain paused).
- **External Notion References (DO NOT mutate externally)**:
  - Master Roadmap: `https://www.notion.so/437fb68a9070818b8840c202cbc927d2`
  - Project State: `https://www.notion.so/3ebfb68a9070813fb8c9dc6e3c60d051`
- **Summary** (full report in [`docs/engineering/BATCH_A_CORRECTIONS_R7_1.md`](./docs/engineering/BATCH_A_CORRECTIONS_R7_1.md)):
  - **`R7.1-01` (Atomic Session Write Ordering)**: Replaced `sessions` upsert in `UserController.ts` with atomic `setWhere` checking `user_id` ownership and `updated_at IS NULL OR excluded.updated_at >= sessions.updated_at` + `.returning({ id })`, skipping message writes/pruning/`appliedSessionIds` on stale or foreign rows while retaining `lockScope: 'session_rows'`.
  - **`R7.1-02` (Stop Finality, Key Alias & Recovery Ordering)**: Added `'user_after_provider_complete'` stopped reason, `mergePreservingModelAlias()` + SQL `modelUsedUpdateSql`, SQL `messageFinalityGuardSql` with `COALESCE(..., false)` guards, `recoveryVersionBySessionRef`, `markSessionSynced(...)` strictly before recovery clearing, and `stop-save` banner clearing on `chat_stop` ack.
  - **`R7.1-03` (Per-Account Diagnostics Isolation)**: Scoped server diagnostics via process-local HMAC (`diagHmacSalt` + verified JWT `userId`, `scope: 'account_instance_local'`), bounded per-account LRU/FIFO buckets, and cleared client diagnostics on account switch, auth failure, and logout.
  - **`R7.1-04` (Real PG Browser Suite)**: Rewrote `e2e/liveDbRecoveryR7.spec.ts` with 10 independent `LIVE-R7-PW01`–`PW10` tests and fail-closed `requireDisposableDbUrl()` inside `test.beforeAll`.
  - **`R7.1-05` (Model Selection UI Consistency)**: Unified `ModelSelector.tsx`, `ChatWindow.tsx`, and `DevEngine.tsx` on `deriveActiveModelDisplayState()`, fixed `pickBestModelForContext()` for unrestricted keys (`rawKeyModels === undefined`), and added `currentModelRef` in `useModelSettings.ts`.
  - **`R7.1-06` (Docs, CI Wiring & Legacy Feature Audit Checkpoint)**: Added `test:r7-1-ordering` (`ATOM01–10`), `test:r7-1-finality` (`FINAL01–16`), `test:r7-1-diagnostics` (`DIAG01–10`), `test:r7-1-model` (`MODEL-R7-01–08`), and `test:r7-1-pg` (`PG-R71-01–05`, incl. 25x `DBR7-03` barrier race) to `package.json`, `scripts/run-ci-verification.mjs`, and `.github/workflows/ci.yml`.
- **Approved `LFR-01`–`LFR-10` Legacy Feature Audit & Recovery Planning Checkpoint *(Docs / Inventory Only — Zero Recovery Implementation Code)***:
  - Preserves existing `ADR-001`..`005`, `ADR-P00-001`..`009`, all 56 legacy roadmap reconciliation entries, `P01-B-01` blueprint (Section 38), and `P01-A-01` / `P01-A-02` owner-accepted baselines.
  - Records planning-only scope (`LFR-01` inventory baseline through `LFR-10` owner-gated recovery authorization): audit key-alias badges, model/composer/context parity, Stop/edit/regenerate metadata, History Archive hydration, and legacy UX controls before authorizing any future recovery code. Populated `docs/LEGACY_FEATURE_AUDIT.md` is intentionally deferred until the owner authorizes the audit phase.

---

## 40. Post-P01-A-02 Final CI & Real E2E Corrections `R7.2` (`R7.2-01`–`R7.2-04`, 2026-12-24)

- **Reviewed Baseline**: `5b684c437b04bded488fe0144032b5e76ccc9d0e` (hosted GitHub Actions **`51324560575`**: verification job `158556016773` **SUCCESS**, incl. `DBR7-03` `25/25` and R7.1 PG `5/5`; PostgreSQL integration job `158556017311` **FAILURE**, real PG browser suite `17/20`: `LIVE-R7-PW01`, `LIVE-R7-PW02`, `LIVE-R7-PW08`).
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND HOSTED POSTGRESQL BROWSER VERIFICATION PENDING`** (not self-accepted; Batch B `R57`/`R59`/`R60`, `P01-A-03`–`P12`, `P01-B-01` implementation, `LFR-01`–`LFR-10` audit execution, and legacy recovery implementation remain paused).
- **Summary** (full report in [`docs/engineering/BATCH_A_CORRECTIONS_R7_2.md`](./docs/engineering/BATCH_A_CORRECTIONS_R7_2.md)):
  - **`R7.2-01`**: Fixed confirmed P0 mismatch where `e2e/liveDbRecoveryR7.spec.ts` emitted unsupported SSE event `'token'` instead of `'text'` (`geminiService.ts:799-889`); scoped `PW08` simulated HTTP `503` strictly to `operationType === 'chat_stop'` and clicked `getByTestId('stop-generation-btn')`. No `'token'` alias added to production parser.
  - **`R7.2-02`**: Added 8 independent real-DB browser scenarios `LIVE-R72-PW01`–`PW08` in `e2e/liveDbRecoveryR72.spec.ts` (edit, regenerate, failed regenerate `503`, lost HTTP ack post-commit, concurrent conversations A/B, 100 seeded historical sessions incremental write, stop then follow-up, stop after provider transport complete during `adaptiveReveal` drain) — total `28` real-DB browser tests in `playwright.db.config.ts`.
  - **`R7.2-03`**: Added test-only reusable typed SSE fixture helper `e2e/helpers/controlledChatStream.ts` and `src/server/tests/r72ProtocolContract.test.ts` (`PROTO01`–`PROTO10`).
  - **`R7.2-04`**: Fixed confirmed `<ol>` renderer dropping `start` attribute in `src/client/components/ChatMessage.tsx` (preserving CommonMark numbering across split/continued ordered lists without mutating raw stored text) and added `src/server/tests/r72MarkdownLists.test.ts` (`MD-R72-01`–`MD-R72-08`). Recorded production Stop ~69 vs 68 observation as minor/unconfirmed pending live retest.
- **Preserved**: `ADR-001`..`005`, `ADR-P00-001`..`009`, all 56 legacy reconciliation entries, `P01-A-01`/`P01-A-02` accepted baselines, `P01-B-01` blueprint (Section 38), `LFR-01`–`LFR-10` checkpoint (next milestone once authorized), and external Notion records untouched.

---

## 41. Post-P01-A-02 Targeted Persistence & Test Contract Fix `R7.3` (`R7.3-01`–`R7.3-04`, 2026-12-24)

- **Reviewed Baseline**: `17cade0496ffd67e3f9ebd703cf0f03868ef60d6` (hosted GitHub Actions **`51552922218`**: verification job `159329093137` **PASS** incl. mocked Playwright `67/67` and `DBR7-03` `25/25`; PostgreSQL integration job `159329092753` **FAILURE**, real PG Playwright `24/28`: `LIVE-R7-PW01`, `LIVE-R7-PW02`, `LIVE-R72-PW01`, `LIVE-R72-PW08`).
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT REVIEW AND HOSTED POSTGRESQL VERIFICATION PENDING`** (not self-accepted; Batch B `R57`/`R59`/`R60`, `P01-A-03`–`P12`, `P01-B-01` implementation, `LFR-01`–`LFR-10` audit execution, and legacy recovery implementation remain paused).
- **Summary** (full report in [`docs/engineering/BATCH_A_CORRECTIONS_R7_3.md`](./docs/engineering/BATCH_A_CORRECTIONS_R7_3.md)):
  - **`R7.3-01` (Confirmed P0)**: `mergePersistedMessageMeta()` in `src/shared/streamingProtocol.ts` silently dropped `'user_after_provider_complete'`. Replaced all 3 inline checks with one authoritative `VALID_STOPPED_REASONS` + `isStoppedReason()` guard (preserving clearing/omission semantics) and added table-driven regressions `FINAL17`–`FINAL21` in `src/server/tests/r71StopFinality.test.ts`.
  - **`R7.3-03` (Confirmed P1)**: Updated `LIVE-R7-PW02` Context B assertion to scope strictly to the stopped assistant message card (`div.rounded-2xl` with `data-testid="message-stopped-badge"`) verifying semantic `<ol><li>` structure + ordered visible text + `STOPPED` badge + exact raw SQL content (production Markdown rendering unchanged; plain-to-list streaming transition noted honestly).
  - **`R7.3-02` & `R7.3-04` (Unconfirmed Locally + Sanitized CI Diagnostics)**: Both `LIVE-R7-PW01` and `LIVE-R72-PW01` were first tests in their spec files and succeeded in local headless Chromium client probing (3 `PUT /api/user/state` requests dispatched). Added deterministic `gotoHydratedApp` (`GET /api/auth/me` + `GET /api/user/state` HTTP `200`) and test-only sanitized stdout diagnostics helper `e2e/helpers/liveDbDiagnostics.ts` + read-only `__prefixStats()` in `e2e/helpers/controlledChatStream.ts` emitting `[LIVE-DB-R73-DIAG]` on failure without leaking secrets or raw content.
- **Preserved**: `ADR-001`..`005`, `ADR-P00-001`..`009`, all 56 legacy reconciliation entries, `P01-A-01`/`P01-A-02` accepted baselines, `P01-B-01` blueprint (Section 38), single-credential policy, `AGENTS.md` rules, `LFR-01`–`LFR-10` checkpoint (`LEGACY FEATURE AUDIT AND RECOVERY PLANNING`), `67` mocked Playwright tests, `28` mandatory real-DB Playwright tests, and external Notion records untouched.

---

## 42. Post-P01-A-02 Emergency Corrections `R7.4` (`R7.4-01`–`R7.4-04`, 2026-12-24)

- **Reviewed Baseline**: `ed742e6ed2d007ba2ccecbd750947d82266120f7` (hosted GitHub Actions **`51561184816`**: verification job `159356539788` **FAILURE** at mocked Playwright `66/67` Scenario A; PostgreSQL integration job `159356539293` **FAILURE** at real PG Playwright `25/28`: `LIVE-R7-PW01`, `LIVE-R72-PW01`, `LIVE-R72-PW05`; PG backend integration, `DBR7-03` 25x, R7.3 `stoppedReason`, and R7.3 semantic Markdown assertion passed).
- **Status**: **`IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW AND HOSTED POSTGRESQL VERIFICATION PENDING`** (not self-accepted; Batch B `R57`/`R59`/`R60`, `P01-A-03`–`P12`, `P01-B-01` implementation, `LFR-01`–`LFR-10` audit execution, and legacy recovery implementation remain paused).
- **Summary** (full report in [`docs/engineering/BATCH_A_CORRECTIONS_R7_4.md`](./docs/engineering/BATCH_A_CORRECTIONS_R7_4.md)):
  - **`R7.4-01` (Confirmed P0)**: Added worker-scoped Playwright fixture `e2e/fixtures/liveDbWorkerFixture.ts` owning the shared `src/server/db/index.js` singleton pool (init once per worker, single idempotent teardown at worker end, opaque metadata only) and removed premature spec-level `appPool.end()` from `liveDbPersistence.spec.ts`, `liveDbRecoveryR7.spec.ts`, and `liveDbRecoveryR72.spec.ts`. Production pooling unchanged.
  - **`R7.4-02` (Confirmed P0)**: Extended `IncrementalSessionSyncTracker` with desired prefs hash, monotonic `latestPrefsMutationVersion`/`lastAckedPrefsVersion`, in-flight prefs conflict detection (`A -> B in-flight -> A`), and `needsPrefsReconcile()`. Updated `useChatSessions.ts` debounced auto-sync to recompute live diffs instead of bailing on unrelated `pendingSyncRevisionRef` bumps and to run one bounded post-ACK reconcile when needed. Strengthened `postA02Regressions.spec.ts` Scenario A to assert deterministic backend ordering (`key-or-b` observed before switching back to `key-google-a`).
  - **`R7.4-03`**: Isolated `abortControllerRef` on Stop and guarded same-ms session ID collisions in `useChatSessions.ts`; added `__prefixCleanupAll()` and stream lifecycle counters in `controlledChatStream.ts`; hardened `LIVE-R72-PW05` with `gotoHydratedApp`, stage diagnostics, and `runSafeCleanup()` preserving primary test failures.
  - **`R7.4-04`**: Extended `e2e/helpers/liveDbDiagnostics.ts` to emit redacted `[LIVE-DB-R74-DIAG]` with pool, hydration, stream, PUT, preference version, and primary/secondary failure category fields.
  - **Regression Suite**: Added `src/server/tests/r74Corrections.test.ts` (`POOL01–06`, `PREF01–10`, `CONC01–04`), wired into `package.json` (`test:r7-4`, `test:batch-a-r7-4`) and `scripts/run-ci-verification.mjs`.
- **Preserved**: `ADR-001`..`005`, `ADR-P00-001`..`009`, all 56 legacy reconciliation entries, `P01-A-01`/`P01-A-02` accepted baselines, `P01-B-01` blueprint (Section 38), single-credential policy, `AGENTS.md` Feature-Impact Review Rule, `LFR-01`–`LFR-10` checkpoint, `67` mocked Playwright tests, `28` mandatory real-DB Playwright tests, and external Notion records untouched.




---

## 43. Post-P01-A-02 `R7.5` Targeted Corrections (2026-12-24)

- **Independently Verified Hosted Baseline**: Commit `32d317c5fee196f6da33b2bed3d75e1b97ca1cbb` / CI run `51568356752` (`verify` `159380608106` `SUCCESS` `67/67`; `persistence-integration` `159380608553` `SUCCESS` `28/28` + `DBR7-03` 25/25).
- **Discrepancy Recorded Honestly**: In run `51568356752`, `.github/workflows/ci.yml` listed `test:r7-4` in the summary echo without an execution step inside the `verify` job (`R7.5-02`).
- **Scope (`R7.5-01`–`R7.5-03` only)**:
  - `R7.5-01`: Authoritative `{ sessionId, runId, controller }` ownership via `GenerationCancellationRegistry` and `resolveStopSessionId()` in `src/client/services/chatGenerationCoordinator.ts`, wired across `src/client/hooks/useChatSessions.ts` and explicit `handleStop(currentSessionId)` in `src/client/components/ChatWindow.tsx:628`.
  - `R7.5-02`: Unconditional `npm run test:batch-a-r7-4` and `npm run test:batch-a-r7-5` steps added to `.github/workflows/ci.yml` (before sentinel build); `test:r7-5` / `test:batch-a-r7-5` added to `package.json` and `scripts/run-ci-verification.mjs`; dependency-free drift guard added at `scripts/verify-ci-coverage.mjs`.
  - `R7.5-03`: Behavioral preference race tests (`RACE01`–`RACE08`) added in `src/server/tests/r75Corrections.test.ts` and controlled-barrier browser tests (`R75-PW01`–`R75-PW04`) added in `e2e/r75Corrections.spec.ts` (mocked browser suite increased from `67` to `71`, zero existing assertions weakened).
- **Status**: Local implementation complete; independent source review and hosted GitHub Actions CI pending. `P01-A-01`, `P01-A-02`, Batch B, `P01-A-03`–`P12`, `P01-B-01`, `LFR-01`–`LFR-10` planning checkpoint, and all prior ADRs/reconciliation entries preserved.

---

## 44. In-Place Context Refresh, Legacy Feature Audit (`LFR-01`–`LFR-10`) & Ollama-Ngrok Independence Decision (2026-12-24)

- **Last Independently Verified GitHub Baseline**: Commit `5366320fee0b88c815f66166d6fcd07a0171c8b7` (`2026-12-24T11:39:06Z`, latest on `main`), hosted GitHub Actions run [`51577176699`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51577176699) (**`SUCCESS`**):
  - Job `159409967541` (`Typecheck, Security Tests & Sentinel Build`): `success` (`71/71` mocked Playwright; `R7.4` & `R7.5` executed).
  - Job `159409967995` (`PostgreSQL Persistence Integration (DB01–DB20 + Live Browser)`): `success` (`28/28` real PG Playwright; `DBR7-03` `25/25`).
- **Local Unpushed Delta Disclosed**: `src/client/components/ChatWindow.tsx:1277-1416` composer label rename (`FAST | AUTO | MAX`, `Think` / `Thinking Level` popover; internal IDs unchanged) is present locally without hosted CI coverage yet.
- **Owner Architecture Decision — Ollama-Ngrok Independence (`2026-12-24`)**: DevGenie and Ollama-Ngrok are completely independent projects. **No** dedicated Ollama-Ngrok milestone, **no** 9Router requirement, **no** shared DB/memory/lifecycle, and **no** ngrok-specific hardcoding. Generic Ollama provider support belongs strictly under **`P02-A`** ordinary provider architecture.
- **Audit Deliverables (`DOCS ONLY — ZERO PRODUCTION CODE/SCHEMA/CI/TEST CHANGES`)**:
  - [`docs/LEGACY_FEATURE_AUDIT.md`](./docs/LEGACY_FEATURE_AUDIT.md) — line-verified findings across all 10 domains & 6 historical commits (`6d176f3b`, `7b580688`, `81b71def`, `7a35938d`, `9fab9828`, `5366320f`).
  - [`docs/TOOL_CAPABILITY_MATRIX.md`](./docs/TOOL_CAPABILITY_MATRIX.md) — 16 UI vs 3 server providers, auxiliary LLM calls, agent tools (`compile_applet`/`lint_applet`/`search_web`/`MCP` explicitly marked `PLACEHOLDER`).
  - [`FEATURE_INVENTORY.md`](./FEATURE_INVENTORY.md) — expanded canonical root inventory (`FI-*`) reconciling all `100` `featureCheckList.md` items (`98` `☑`, `1` `◐`, `1` `☐`).
  - [`docs/FEATURE_RECOVERY_PLAN.md`](./docs/FEATURE_RECOVERY_PLAN.md) — **`PROPOSED`** `REC-01`–`REC-16` recovery plan, governed auxiliary LLM policy, and model-aware context budget design.
  - [`docs/FEATURE_REGRESSION_MATRIX.md`](./docs/FEATURE_REGRESSION_MATRIX.md) — test-layer coverage & gap matrix.
  - [`docs/brain/CURRENT_CONTEXT.md`](./docs/brain/CURRENT_CONTEXT.md) — compact 15-section single-chat anchor + Section 5 In-Place Context Refresh policy in [`AGENTS.md`](./AGENTS.md).
- **Strict Containment Order & Gates Preserved (`PROPOSED` Recovery Sequencing)**:
  - **`P01-C-01`** → **`P01-A-05`** → **`P01-A-06`** → **`P01-A-03`** → **`P01-A-04`** → coordinated **`P01-B`/`P01-C`** → **`P02`** → **`P03`–`P12`**.
  - Mandatory `find-skills` discovery check before `P01-C`; design research + owner-reviewed interactive prototype gate + visual/WCAG AA checks before broad `P03-A` redesign.
  - Preserved untouched: `ADR-001`–`005`, `ADR-P00-001`–`009`, all `56` `LEG-*` IDs, `P01-A-01`/`P01-A-02` accepted baselines, `P01-B-01` blueprint (Section 38), sentinel `agentActivityPersistence.test.ts`, and `186` historical production `experience_records` (`HISTORICAL_ONLY`).
- **Status**: **`LFR-01`–`LFR-10` AUDIT & DOCUMENTATION COMPLETE — INDEPENDENT REVIEW & OWNER APPROVAL PENDING**. External Notion was **`NOTION_READ_BLOCKED`** (`HAS_NOTION_PAT=false`); zero external writes attempted.

---

## 45. `LFR-R1` — CI Export Hygiene & Feature Traceability (`ACCEPTED / CLOSED` — 2026-12-25)

- **Formal Closure Status**:
  - **`LFR-R1` (`LFR-R1-01`–`LFR-R1-04`)**: **`ACCEPTED / CLOSED`**
  - **`LFR-R1.1`**: **`ACCEPTED AS SUPERSEDED CORRECTIVE ITERATION`** *(resolved `LFR-R1-F01`; superseded by `LFR-R1.2` after `LFR-R1.1-F01`)*
  - **`LFR-R1.2`**: **`ACCEPTED / CLOSED`**
- **Authoritative Acceptance Evidence *(owner-supplied independent verification; local snapshot has `HAS_DOT_GIT=false`)***:
  - **Accepted Implementation Commit**: `a71dfab20efd2dc7e24a7debc6e392f411bfc026` (`https://github.com/DZT711/GeminiDevChatbot/commit/a71dfab20efd2dc7e24a7debc6e392f411bfc026`)
  - **Hosted CI (`DevGenie Security & Build CI`, Run `#27`, ID [`51833560829`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51833560829))**: **`SUCCESS`** (exact commit SHA confirmed):
    - Job `160247710096` (`Typecheck, Security Tests & Sentinel Build`): **`SUCCESS`** (`https://github.com/DZT711/GeminiDevChatbot/actions/runs/51833560829/job/160247710096`)
    - Job `160247710463` (`PostgreSQL Persistence Integration (DB01–DB20 + Live Browser)`): **`SUCCESS`** (`https://github.com/DZT711/GeminiDevChatbot/actions/runs/51833560829/job/160247710463`)
    - Mocked Playwright `SUCCESS`, real-backend PostgreSQL browser suite `SUCCESS`, production client build `SUCCESS`, browser & server bundle measurement `SUCCESS`, Vercel commit status `SUCCESS`.
  - **Independent Scanner Verification**: Original reviewer matrix **`16/16 PASS`**, extended scanner matrix **`20/20 PASS`** (`LFR-R1-F01` `RESOLVED`, `LFR-R1.1-F01` `RESOLVED`; zero remaining findings in reviewed scanner scope).
  - **Production Smoke Test (`a71dfab2`, `READY`, `https://gemini-dev-chatbot.vercel.app`)**: **`12/13 PASS — PASS WITH MINOR FINDINGS`**, zero application console errors (`PS01`–`PS12` `PASS`, `PS13` `FAIL` — non-blocking findings `PROD-01`–`PROD-04` recorded in [`docs/TECHNICAL_DEBT.md`](./docs/TECHNICAL_DEBT.md), unattributed to `LFR-R1`). Full table and unverified prod scenarios in [`docs/brain/pages/Project State.md`](./docs/brain/pages/Project%20State.md).
- **Preserved Historical Lineage**:
  1. Historical reviewed baseline `b213c51d4e57bfa8ab777eb1850ce683a8124d8c` → Run [`51770274248`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51770274248) (**HISTORICAL ONLY**: job `160045718433` **`FAILURE`** on `public/assets/aistudio/image_9c563855.png`; job `160045718807` **`SUCCESS`**, `28/28` real-PG Playwright).
  2. `LFR-R1` initial implementation (`ba3bf28731a8e5a70c636c7204d7bc42457ac86c`): removed `public/assets/aistudio/image_9c563855.png` & empty dirs (`LFR-R1-01`), shared `FORBIDDEN_PUBLIC_BOUNDARY_RULES` (`LFR-R1-02`), 100-row `CL-001`–`CL-100` cross-reference (`LFR-R1-03`), doc sync (`LFR-R1-04`).
  3. Independent review finding **`LFR-R1-F01`** identified boundary scan gaps (`public/storageState.json`, `dist/playwright-state.json`, `src/trace.zip`, nested report/auth dirs).
  4. `LFR-R1.1` (`9168505cdf36185edd03f0fcbc77b01ec06c2dda`): unified symlink-safe deduplicated `scanExportHygiene()` + `R53.9`–`R53.10`, resolving `LFR-R1-F01`.
  5. Independent differential review finding **`LFR-R1.1-F01`** identified overly broad `node_modules`/`.git` skips inside `public/` and `dist/`.
  6. `LFR-R1.2` (`a71dfab20efd2dc7e24a7debc6e392f411bfc026`): scoped `WORKSPACE_SKIP_DIR_NAMES` strictly to `scanZone === 'workspace'` + `R53.11` Matrices A–G (`37` rejections, `22` allowed paths), resolving `LFR-R1.1-F01`.
  7. Hosted CI `51833560829` (`SUCCESS`) + independent scanner matrix (`16/16` + `20/20`) + production smoke test (`12/13` — minor findings).
  8. Formal owner-authorized closure & strategic roadmap reconciliation (`2026-12-25`).
- **Strategic Roadmap Reconciliation (`PROPOSED — PENDING OWNER APPROVAL`)**: See single canonical document [`docs/PRODUCT_ROADMAP.md`](./docs/PRODUCT_ROADMAP.md) covering architecture assessment (`C05`), milestone reconciliation (`C06`), workspace strategy (`C07`), hybrid multi-provider strategy (`C08`), cloud agent execution (`C09`), MVP vertical slice comparison (`C10`), horizon roadmap (`C11`), and top 5 owner decisions (`C12`).
- **Continuing Scope Boundary**: Operational requirement to run `npm run verify:portability` remains active. `P01-A-03`–`P12`, `P01-B-01/02`, `P01-C-01..04`, Batch B (`R57`, `R59`, `R60`), and legacy recovery implementation remain **paused** until explicit owner authorization.

---

## 46. Bounded Maintenance: Provider Recovery & `PRC-01` Cleanup / Production Evidence Sync (2026-12-26)

- **Classification**: **Bounded Maintenance Work** (does **not** create a new approved product milestone, does **not** activate `P01-C-01`–`P12`, and keeps `LFR-R1` / `LFR-R1.2` **`ACCEPTED / CLOSED`** at `a71dfab20efd2dc7e24a7debc6e392f411bfc026` / closure docs `c4ed090ffea673bc3fd103392af5e6da1d233f11`).
- **Provider Recovery Implementation (`ee6ac9a65547ecbb2b051bfed2f681c351584902`)**:
  - Deployed `READY` on `https://gemini-dev-chatbot.vercel.app` (exact SHA confirmed independently via Vercel).
  - Source-confirmed additions: server-side key validation for `openrouter`, `openai`, and `nvidia` (`POST /api/keys/validate`, masked placeholder rejection, `PROVIDER_MISMATCH`, official HTTPS endpoint guards); `nvidia` added to `SUPPORTED_SERVER_PROVIDERS` (`['google', 'openai', 'openrouter', 'nvidia']`) with fail-closed `UNTRUSTED_ENDPOINT`; duplicate stopped UI & Retry suppression in `ChatMessage.tsx`.
  - Protected test discrepancy preserved byte-for-byte: `src/server/tests/p01a01SecretIsolation.test.ts` (`b391db6f...c451` → `7013446d...d160`), pending independent review & baseline acceptance.
- **Independent Production Evidence (`OWNER_SUPPLIED_INDEPENDENT_PRODUCTION_EVIDENCE`)**: Full `PR-01`–`PR-07` outcomes, individual browser timing observations, `SEC-01`, `PERF-01`–`03`, `OBS-01`, `UI-01`, and `PROD-05`–`10` reconciliation live canonically in [`docs/TECHNICAL_DEBT.md`](./docs/TECHNICAL_DEBT.md).
- **`PRC-01` Cleanup Scope**: Removed three unreferenced AI Studio screenshot artifacts (`public/assets/aistudio/image_{096d4d1c,5d0dfa25,7fcc8b44}.png`), matching stale `dist/` copies, and empty parent directories; preserved `public/favicon.svg`, all runtime code, and all tests; added minimal screenshot/handoff clarification to [`docs/engineering/AI_STUDIO_WORKFLOW.md`](./docs/engineering/AI_STUDIO_WORKFLOW.md).
- **Status**: **`LOCAL CLEANUP & EVIDENCE SYNC COMPLETE — PENDING INDEPENDENT SOURCE REVIEW, PROTECTED TEST BASELINE ACCEPTANCE, AND EXACT-COMMIT HOSTED CI`**.

---

## 47. Bounded Maintenance: `PRC-01.1` Targeted Corrections & Self-Learning Hardening (2026-12-26)

- **Classification**: **Bounded Maintenance / Independent Review Finding Resolution** (does **not** advance the product roadmap, does **not** start `P01-C-01`–`P12`, and preserves `LFR-R1` / `LFR-R1.2` as **`ACCEPTED / CLOSED`**).
- **Reviewed Baseline & Preserved CI Failure**: `ca4fb679f3430cea4576774a3b1a91159d30b434` (`20` actual paths — not docs-only). Hosted CI run `30` / ID [`51938789863`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51938789863) (`OWNER_SUPPLIED_CI`): Job 1 `160584340616` **`FAILURE`** (`69/71` mocked Playwright: `PW06`, `PW08`); Job 2 `160584340378` PG integration **`SUCCESS`**.
- **Workstreams Resolved Locally**:
  - `PRC-F01`: Error-card-scoped `message-inline-retry-btn` locators in `e2e/batchACorrectionsR1.spec.ts` (`PW06`, `PW08`).
  - `PRC-F02`: Centralized redaction-before-truncation across `BrainGovernance.ts`, `NotionBrainService.ts`, and `sync-lessons-to-notion.ts`.
  - `PRC-F03`: Full Notion cursor pagination (fail-closed) and shared safe canonical identity in `src/server/services/brain/lessonSyncHelper.ts`.
  - `PRC-F04`: `test:provider-key-validation` and `test:brain-learning-sync` wired into `package.json`, `scripts/run-ci-verification.mjs`, `.github/workflows/ci.yml`, and `scripts/verify-ci-coverage.mjs`.
  - `PRC-F05`: Recorded 6 reusable lessons in `docs/brain/pages/Lessons.md` and reconciled Local Brain / `docs/TECHNICAL_DEBT.md`.
- **Status**: **`IMPLEMENTED LOCALLY — PENDING INDEPENDENT REVIEW AND EXACT-COMMIT HOSTED CI`**.

---

## 48. Bounded Maintenance: `PRC-01.2` Notion Sync Final Corrections (2026-12-26)

- **Classification**: **Bounded Maintenance / Corrective Patch** (does **not** advance the product roadmap, does **not** start `P01-C-01`–`P12`, and preserves `LFR-R1` / `LFR-R1.2` as **`ACCEPTED / CLOSED`**).
- **Reviewed Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEW_EVIDENCE`)**: `157757fd590b1051fb8175cb0e303561ef878a69` / Hosted CI run `31` (`51941866909`) **`SUCCESS`** (`71/71` mocked PW, `28/28` real PG PW, `9/9` provider validation, `31/31` brain learning sync).
- **Authorized Findings Locally Resolved**:
  - `PRC-01.1-F01`: Durable sanitized `[id:<12hex>]` tag persisted inside `Evidence` for unambiguous >120-char titles (short titles untouched, zero schema change), cross-run idempotency, and `REVIEW_REQUIRED` / `LESSON_IDENTITY_AMBIGUOUS` handling.
  - `PRC-01.1-F02`: Strict fail-closed pagination validation (`validatePaginationPageResponse` + record validation in `fetchExistingLessonRecords`) with atomic zero-write abort on any failure.
  - Added `N21`–`N25` regression suites in `src/server/tests/brainLearningSync.test.ts` (`36/36` passing).
- **Status**: **`IMPLEMENTED LOCALLY — PENDING FINAL INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI AND OWNER ACCEPTANCE`**.

---

## 49. Bounded Maintenance: `PRC-02` Production Reliability & Targeted Corrections (2026-12-26)

- **Classification**: **Bounded Maintenance / Production Reliability Correction** (does **not** authorize `P01-B`, `P01-C`, `P02`, `P03`, or any subsequent milestone; preserves `LFR-R1` / `LFR-R1.2` as **`ACCEPTED / CLOSED`**).
- **Authoritative Baseline (`OWNER_SUPPLIED` / `INDEPENDENT_REVIEWER_SUPPLIED`)**: `7adad70860e3f85f733eef9af31f3a84a6813996` / Hosted CI [`51944225570`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51944225570) **`SUCCESS`**.
- **Authorized Workstreams Locally Corrected**:
  - `PRC-02-01` (`HIGH`): Stop → Retry → Reload duplicate assistant response guards across `ChatController.ts`, `AgentIntegrationService.ts`, `ConversationMessageService.ts`, `UserController.ts`, and `useChatSessions.ts` (zero schema changes; existing `authoritativeMessages` safety preserved).
  - `PRC-02-02` (`MEDIUM`): Autocomplete bounded timeout (`autocompleteTimeoutMs <= 8s`), client `AbortController`, and slash/min-length/Google-provider gating across `KeyAndAiHelperController.ts`, `geminiService.ts`, and `useChatSessions.ts`.
  - `PRC-02-03` (`MEDIUM`): Mid-stream `abortSignal` check retained; unverified synthetic `{ thought: true }` emission for raw OpenAI-compatible reasoning deltas reverted in **`PRC-02.1` (`F04`)**.
  - `PRC-02-04` (`MEDIUM`): Flex/scroll containment on `DevEngine.tsx` and `Sidebar.tsx` preventing outer shell `scrollTop` header clipping at `1363×936` (`ChatWindow.tsx` protected and untouched).
- **`PRC-02.1` Independent Review Corrections (2026-12-26, baseline `96ddf2ae` / CI `51963460420`)**:
  - `F01`: `RunScopedSupersessionTracker` + fail-closed `selectValidatedSupersededIds` using finality-preserved attachment metadata.
  - `F02`: Semantic `evaluateChatFinalSiblingWrite` + `__dgMeta` retry lineage + DB-first cache writes + DB-authoritative `getSessionMessages` + session-row-first lock order (`Case E-cancelled` schema fencing `BLOCKED_PENDING_OWNER_APPROVAL`).
  - `F03`: Behavioral `src/server/tests/prc02Reliability.test.ts` (`22/22 PASS`, incl. `CI-PRC02-01`–`08`), `src/server/tests/prc02Postgres.test.ts` (`PRC02-PG-01`–`08`), `e2e/prc02Reliability.spec.ts` (`PRC02-PW01`–`PW03`), registered in `package.json`, `scripts/run-ci-verification.mjs`, `scripts/verify-ci-coverage.mjs`, and `.github/workflows/ci.yml`.
  - `F04`: Reverted unverified raw reasoning propagation; verified zero sentinel leakage & incremental content delivery barrier.
- **`PRC-02.5` Final Persistence & Logging Hardening (2026-12-28, post-`ENG-01` baseline `9e056c18edb6e9e58d2ecb1a270d431995b8e62d` / CI `#42` `52181089596` [`REVIEWER_SUPPLIED`, baseline-only])**:
  - `F01`: Allowlisted persistence diagnostic helpers across `ConversationMessageService.ts` (6 sinks) and `AgentIntegrationService.ts` (5 sinks, incl. `user_message_persist`); RED→GREEN canary probes passed; `LOG01`–`LOG10`.
  - `F02` (`PROD-05`): Fixed `pendingSyncRevisionRef` lag in `useChatSessions.ts` (`flushUserState` & `dispatchAutoSync` accepted branches); no blind auto-retry on non-OCC preference/skill writes; `SYNC01`–`SYNC14`.
  - `F03` (`A05` / Option A — READ-ONLY): Primary conclusion **`B REQUIRES_ADDITIONAL_DURABLE_STATE`** (additional durable state: `YES`; physical migration: `NO` if `sessions.metadata` JSONB authorized / `YES` if normalized column/table required; `R7-05` change: `YES` for Option A); zero migration/hidden markers; characterization `A05-01`–`A05-14`.
  - Local checks: `test:prc02-reliability` `87/87 PASS`, `verify:ci` `PASS`, mocked Chromium PW `78/78 PASS`, real PG suites `BLOCKED_ENVIRONMENT`, `NOTION_SYNC_SKIPPED`.
- **Status**: **`IMPLEMENTED LOCALLY — PRC-02 REMAINS OPEN PENDING INDEPENDENT SOURCE REVIEW, EXACT-COMMIT HOSTED CI, PRODUCTION REQUALIFICATION AND OWNER ACCEPTANCE`**.

---

## 50. Bounded Maintenance: `PRC-02.8` & `PRC-02.8-R0` (2026-12-28 / 2026-12-29)

- **Classification**: **Bounded Maintenance / Corrective Patch** (does **not** advance product milestones, does **not** alter `R7-05`, schema, JSONB fencing, or server contracts; **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**).
- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `dd885262232f3cfece8ea7d0c3d171eaf1c6bdea` / hosted CI **`#45`** (`SUCCESS`) / Vercel `READY`. Commit `4cd3a286a73c8a1cd16469efee48ebe7c4686492` removed the 6 tracked `agents/` files (`REVIEWER_SUPPLIED`).
- **`PRC-02.8-R0` (`PASS`, `EXPORT_PERSISTENCE_UNCONFIRMED`)**: Byte-for-byte pinned recovery of all 6 tracked `agents/*` files from `dd885262232f3cfece8ea7d0c3d171eaf1c6bdea` (`6/6` SHA-256 verified; restored twice: `2026-12-28` and `2026-12-29` after AI Studio session restart deleted `agents/`). `bootstrap:skills` (`18/18` assets) & `verify:skills` **`PASS`**.
- **Authorized Workstreams Implemented Locally**:
  - `F01`: `shouldDispatchPreferenceSyncImmediately` (`chatGenerationCoordinator.ts`) + `50ms` preference-only coalesce timer (`useChatSessions.ts`, preserving atomic `activeKeyId -> currentModel` pair for `R75-PW04` and literal `coalesceKey` strings for `r4Sync.test.ts:33`); added `syncQueueRef.current.resetForAccountSwitch()` on unmount (fixes real cross-account queued `autosave` leak caught by `PRC027-PW04`). Unacknowledged navigation durability remains best-effort; `R7-02` keepalive remains dirty-session-only.
  - `F02`: Fail-closed explicit `[]` handling in `buildKeepaliveSessionsPayload` (`chatGenerationCoordinator.ts`), `resolveKeepaliveFlushPlan` with identical-body dedup (`lastKeepaliveSnapshotRef`), and unconditional empty-dirty return without `undefined` fallback in `flushWithKeepalive` (`useChatSessions.ts`).
  - `F03`: Added `PRC028-P01`–`P12`, `PRC028-K01`–`K14` (`136/136 PASS`), `PRC028-PW01`–`PW06`; updated superseded `SYNC14`/`PRC026-Q09`/`PRC027-B05` & `PRC027-PW02`/`PW03`/`PW05` fixtures; authentic RED-before-GREEN reproduced for `PW01`, `PW02`, `PW03`, `PW06`, and empty `dirtyIds=[]`.
- **Fresh Local Verification**: `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`136/136 PASS`**, isolated `verify:ci` **`PASS`** (`api/index.js` untouched), 7 core PW specs **`67/67`**, `r75Corrections` **`4/4`**, `prc02Reliability` `19/20` + `PW04` `3/3`, final post-`coalesceKey`-edit targeted PW **`12/12`**, PG discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**), `NOTION_SYNC_SKIPPED`.
- **Status**: **`IMPLEMENTED LOCALLY — PRC-02, PROD-05, AND A05 REMAIN OPEN PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), PRODUCTION REQUALIFICATION AND OWNER ACCEPTANCE`**.

---

## 51. Bounded Maintenance: `PRC-02.9` Preference Durability, Keepalive Failure Recovery & Post-`ENG-02B` Hygiene (2026-12-29)

- **Classification**: **Bounded Maintenance / Targeted Client-Side Reliability Correction** (does **not** advance product milestones, does **not** alter `R7-05`, schema, JSONB fencing, or server contracts; **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**).
- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `ENG-02B` **`OWNER ACCEPTED` by Master** (`main`: `e68c970e85f9dc77d1f5ff826b5970108fa2c9c9`, PR #3 merged; reviewed PR head `102460b1e6c00d2f17cb911498b463d77c115ef2`; PR CI `#49` `SUCCESS`, post-merge CI `#50` / run `52492804052` `SUCCESS`). Reverse GitHub round-trip and genuine workspace recreation remain **`PENDING`**.
- **Authorized Workstreams**:
  - `PRC-02.9-R0` (**`PASS`**): Removed exactly 8 obsolete local files under `agents/`; post-cleanup `AGENTS_TOTAL_FILES=18`, `AGENTS_NON_CACHE_COUNT=0`, `6/6` canonical `docs/engineering/skills/*` hashes unchanged, `bootstrap:skills` (`0/0/18`), `verify:skills` **`PASS`**.
  - `F01` (**`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS`**): Kept `50ms` preference coalesce (`R75-PW04` intact); pre-ACK navigation loss window (`PRC029-PW01`) cannot be closed without prohibited storage, transport, or server changes (`PRC029-P01`–`P08`).
  - `F02` (**`LOCALLY_VERIFIED`**): Implemented `createKeepaliveDeduplicationTracker()`, `classifyKeepaliveResponse()`, and dual-FNV-1a `fingerprintKeepaliveToken()` (`chatGenerationCoordinator.ts`), wired into `useChatSessions.ts` `flushWithKeepalive`, account reset, and unmount cleanup (`PRC029-K01`–`K14`, `PRC029-PW04`–`PW08`).
  - `F03` (**`LOCALLY_VERIFIED`**): Added genuine mounted-browser reload-during-pending-PUT tests `PRC029-PW01`–`PW03` (no `route.abort()` or synthetic `pagehide`) + RED-before-GREEN proof on `PW04`–`PW06`.
- **Fresh Local Verification**: `test:prc02-reliability` **`158/158 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, isolated `/tmp/prc029-ci-verify` `verify:ci` **`49/49 PASS`** (`api/index.js` untouched), `PRC029-PW*` `--repeat-each=3` **`24/24 PASS`**, full mocked PW **`97/99 PASS`** (`PRC027-PW05` `5.8s` rerun PASS; pre-existing `PRC02-PW03:569` race documented), PG discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**), `NOTION_SYNC_SKIPPED`.
- **Status**: **`IMPLEMENTED LOCALLY — PRC-02, PROD-05, AND A05 REMAIN OPEN PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), PRODUCTION REQUALIFICATION AND OWNER ACCEPTANCE`**.

---

## 52. Bounded Maintenance: `PRC-02.10` Provider/Model Preference Persistence & Stale Revision Investigation (2026-12-29)

- **Classification**: **Bounded Maintenance / Evidence-Driven Client Correction & Read-Only Server Investigation** (does **not** advance product milestones, does **not** alter `R7-05`, schema, JSONB fencing, or server contracts; **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**).
- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `0f1f865f844f3f29c9925aca44a0c3d03b56b966` (`main`), Vercel deployment `dpl_2Sh6zUamJA6Sr8qV9oyAqFMGUWKy` (`READY`); `ENG-02B` `e68c970e85f9dc77d1f5ff826b5970108fa2c9c9` / CI `#50` (`52492804052` `SUCCESS`).
- **Authorized Workstreams**:
  - `PRC-02.10-F01` (**`LOCALLY_VERIFIED`** client fix + out-of-scope finding): Added `wasStateLoadedRef` + `isHydrationTransition` in `src/client/hooks/useModelSettings.ts` preserving authoritative server-hydrated `liveCurrentModel` when scoped `localStorage` is stale/blocked (`PRC0210-P01`, `PRC0210-PW-O` RED→GREEN). Documented out-of-scope `ModelController.ts:107` / `modelSelectionPolicy.ts:165–167` compatibility mismatch (`PRC0210-P10`).
  - `PRC-02.10-F02` (**`LOCALLY_VERIFIED`** client diagnostics; server `PROD-05` remains **`OPEN`**): *Historical framing corrected in `PRC-02.11`*: `UserController.ts:62` process-local `userStateRevisions` `Map` is a **`SOURCE_CONFIRMED` architectural risk & `LOCALLY_REPRODUCED` modeled failure** (NOT independently proven to have caused the `75cc65cf` ~343 ms rollback). Fixed silent drop in `useChatSessions.ts` `dispatchAutoSync` with sanitized `console.warn` matching `flushUserState:2692` and finite-revision guard (`PRC0210-R03/R04`, `PRC0210-PW-H/J` RED→GREEN); preserved non-blind-retry (`SYNC03`, `PRC026-Q01/Q04/Q06/Q07/Q10`).
  - `PRC-02.10-F03` (**`LOCALLY_VERIFIED`**): Added `PRC0210-P01..P16`, `R01..R16`, `K01..K06`, and `PRC0210-PW-A..O` (flat `/api/auth/me`).
- **Fresh Local Verification**: `test:prc02-reliability` **`196/196 PASS`**, `typecheck`/`lint`/`vite build` + 16 unit/security/regression suites + `verify-ci-coverage.mjs` **`PASS`**, isolated `/tmp/prc0210-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), `PRC0210-PW-A..O` `--repeat-each=3` **`45/45 PASS`**, full mocked PW **`114/114 PASS`** (`58/58` + `56/56`, `--workers=1 --retries=0`), PG discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**), `NOTION_SYNC_SKIPPED`.
- **Status**: **`IMPLEMENTED LOCALLY — PRC-02, PROD-05, AND A05 REMAIN OPEN PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), PRODUCTION REQUALIFICATION AND OWNER ACCEPTANCE`**.

---

## 53. Bounded Maintenance: `PRC-02.11` Model Selection Durability, Reload Regression & Catalog Compatibility (2026-12-30)

- **Classification**: **Bounded Maintenance / Independent-Review Correction** (does **not** advance product milestones, does **not** alter `R7-05`, schema, JSONB fencing, or server contracts; **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**).
- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `75cc65cf6689894263822481283080dd18c248f7` (`main`), CI `#52` run `52709102191` (`SUCCESS`, verify `163126661850`, PG `163126661205`), Vercel `dpl_9vEHXWAo4tU442Gj5sgbDv95TwFY` (`READY`).
- **Authorized Workstreams**:
  - `PRC-02.11-F01` (**`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS`**): Added pure `isModelOnlyPreferenceChange` (`chatGenerationCoordinator.ts`) + `lastDispatchedPrefsSnapshotRef` (`useChatSessions.ts`) dispatching explicit model-only switches at `0ms` instead of `50ms`, while retaining `50ms` coalescing for provider/key/theme/allowlist changes (`R75-PW04`). Honest pre-commit reload loss boundary remains (`PRC0211-PW01`/`PW02`/`PW05`).
  - `PRC-02.11-F02` (**`LOCALLY_VERIFIED`**): Audited `PRC0210` tests (`PRC0210-PW-C` waited for mock `acceptedWrite` before reload); built transaction-aware `setupPrc0211Backend` (separate receipt, `commitGate`, `responseGate`, `catalogGate`, `olderAckGate`) and added `PRC0211-PW01`–`PW20` + `PRC0211-P01`–`P05`.
  - `PRC-02.11-F03` (**`LOCALLY_VERIFIED`**): Fixed `modelSelectionPolicy.ts` publisher-prefix catalog compatibility for explicitly authorized namespaced non-proprietary-Google models on multi-publisher hosts (`nvidia`, `together`, `groq`, `cerebras`, `huggingface`, `github`, `custom`, `mistral`, `perplexity`, plus matching `deepseek`/`anthropic` families) while preserving strict fail-closed, deny-wins, `google`, and `openrouter` isolation (`PRC0211-C01`–`C20`, `PRC0210-P10` updated).
- **Fresh Local Verification**: RED (`8` F03 unit + `8` PW) → GREEN: `test:prc02-reliability` **`221/221 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, isolated `/tmp/prc0211-ci-verify` `verify:ci` + `verify-ci-coverage.mjs` **`PASS`** (`api/index.js` untouched), `PRC0211-PW01..PW20` `--repeat-each=3` **`60/60 PASS`**, `r75Corrections.spec.ts` **`4/4 PASS`**, full mocked PW 3 sequential shards **`134/134 PASS`** (`47 + 74 + 13`, `--workers=1 --retries=0`), PG discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**), `NOTION_SYNC_SKIPPED`.
- **Status**: **`IMPLEMENTED LOCALLY — PRC-02, PROD-05, AND A05 REMAIN OPEN PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), PRODUCTION REQUALIFICATION AND OWNER ACCEPTANCE`**.

---

## 54. Bounded Maintenance: `PRC-02.12` Explicit Model Selection, Dispatch Qualification, Compatibility Containment & Read-Only Pending Preference Assessment (`PRC-02.12-A01`) (2026-12-30)

- **Classification**: **Bounded Maintenance / Corrective Patch + Read-Only Architectural Assessment** (does **not** advance product milestones, does **not** alter `R7-05`, `R7-02`, DB schema, server runtime, JSONB fencing, or browser storage; **NO new ADR**; **`PRC-02`, `PROD-05`, and `A05` remain `OPEN`**).
- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` — Baseline Only)**: `42fabbc2ad0c7a22a536e02a467256e98afc8cf6` (`main`), CI `#53` run `52719119070` (`SUCCESS`, verify `163160139923`, PG `163160139345`), Vercel `dpl_Bdm2PvqStmxHBt1wEP3r4zwXJToJ` (`READY`). Reviewer-supplied prod observations noted OpenRouter `qwen/qwen4-35b-a3b -> recursive/flint-v1.1:free` ~468 ms rapid-reload failure (2nd reload failed, waited reload passed) without sufficient correlation to prove a single cause.
- **Authorized Workstreams Implemented Locally**:
  - `PRC-02.12-F01` (**`PARTIALLY_MITIGATED — CONTRACT_BOUNDARY_REMAINS`**): Reclassified `PRC0211-PW01` honestly as received HTTP `503` rejection (removed unused `skipDefaultCommit: true`) and qualified lifecycle boundaries `D0–D11` via `PRC0212-R01..R12` (`--repeat-each=3` **`36/36 PASS`**). No preventable client mutation-loss bug found inside `dispatchAutoSync` / `syncQueue` / `tracker`; pre-commit reload loss remains an architectural boundary assessed read-only below.
  - `PRC-02.12-F02` (**`LOCALLY_VERIFIED`**): Added `ExplicitModelIntentRecord`, `ExplicitModelIntentQuery`, `ExplicitModelIntentTracker`, `createExplicitModelIntentTracker()`, and `shouldDispatchModelSyncImmediately()` in `chatGenerationCoordinator.ts`; wired `handleExplicitModelSelect` in `DevEngine.tsx` (passing to `ModelSelector`, `ChatWindow` skill button, and `ModelsView` Set Primary; **`ChatWindow.tsx` & `ModelsView.tsx` byte-for-byte untouched**); kept automatic callers (`useModelSettings`, `useChatSessions`) raw; cleared intent on account reset and unmount; gated `0ms` dispatch in `useChatSessions.ts` on BOTH `isModelOnlyPreferenceChange` AND matching `(userId, activeKeyId, exactModel, epoch)` intent (`PRC0212-I01..I18`, `PRC0211-P05` updated).
  - `PRC-02.12-F03` (**`LOCALLY_VERIFIED`**): Restricted `MULTI_PUBLISHER_CATALOG_PROVIDERS` strictly to `new Set(['nvidia'])` (matching `SUPPORTED_SERVER_PROVIDERS`), removed `deepseek`/`anthropic` substring exceptions, and hardened `isNamespacedThirdPartyModel()` with `NAMESPACE_SEGMENT_RE` (`PRC0212-C01..C24`, `PRC0211-C13/C14/C18` updated). Pre-existing OpenRouter `undefined` allowlist behavior preserved and flagged **`OPENROUTER_POLICY_DECISION_REQUIRED`**.
- **Fresh Local Verification**: RED (`239 passed, 24 failed`: `C16..C21` + `I01..I18`) → GREEN: `test:prc02-reliability` **`263/263 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, 16+ unit/security/regression suites + `verify-ci-coverage.mjs` **`PASS`**, isolated `/tmp/prc0212-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), `PRC0212-R01..R12` `--repeat-each=3` **`36/36 PASS`**, `prc02Reliability.spec.ts` + `r75Corrections.spec.ts` **`79/79 PASS`**, remaining 7 mocked PW specs **`35/35 + 32/32`** (**`146/146 PASS`** total across all 9 files, `--workers=1 --retries=0`), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**), `NOTION_SYNC_SKIPPED`.

### 54.1 `PRC-02.12-A01` — Pending Preference Recovery Assessment (`PROPOSED — READ_ONLY_ASSESSMENT — PENDING_OWNER_APPROVAL`)

> **NO IMPLEMENTATION AUTHORIZED.** Zero new storage keys, `sendBeacon`, sync XHR, unload delays, IndexedDB, cookies, service workers, or server OCC changes were added in `PRC-02.12`.

#### Evaluated Options (`A–H`) & Comparison Criteria Matrix

| Option | Summary | Closes Pre-Commit Reload Loss? | Cross-Tab / Multi-Device | Security / XSS Surface | `R7-02` Impact | Server/DB Changes | Complexity | Verdict |
|---|---|---|---|---|---|---|---|---|
| **A. Status Quo (`0ms` explicit-intent PUT)** | Keep server-authoritative hydration + current `0ms` explicit PUT | **No** (loses uncommitted switches) | Server only (non-OCC) | Lowest (no client pending record) | None | None | Very Low | Baseline |
| **B. Scoped `sessionStorage` pending intent** | Tab-scoped minimal pending `(userId, activeKeyId, model, ts, baseRev)` cleared on ACK/conflict/logout | **Yes (same-tab reload)** | Single tab only | Low (same-origin XSS readable; no secrets) | None | None (optional OCC later) | Low–Medium | Strongest minimal client step |
| **C. Scoped `localStorage` pending intent** | Origin-scoped pending record across reload/tab close | Yes (same browser profile) | Leaks across tabs without tabId + locking | Low–Medium (persists until cleared) | None | Needs cross-tab conflict rules | Medium | Risky without OCC |
| **D. `fetch(..., { keepalive: true })` pref flush** | Extend `pagehide`/`beforeunload` keepalive to preferences | Partial (browser size/termination limits) | Server-authoritative if committed | Low | **Conflicts with `R7-02` session-only boundary** | Should have OCC | Medium | Requires explicit `R7-02` change |
| **E. `navigator.sendBeacon` preference flush** | Fire-and-forget beacon on unload | Partial (no Bearer auth header support!) | Server-authoritative if committed | **Poor** (forces cookie/query auth or unauth) | Conflicts with `R7-02` | Auth change required | High | **Reject** |
| **F. Durable Server Revision + Prefs OCC (`PROD-05`)** | `users.state_revision` DB column + `user_preferences.updated_at`/version OCC | **No** (alone, pre-dispatch still lost) | **Strong** (eliminates cold/warm `Map` drift) | Lowest | None | **Yes (migration + controller)** | Medium–High | **Required foundation** |
| **G. Hybrid (`F` + `B` — Server OCC + `sessionStorage` pending)** | Durable server revision/OCC + minimal same-tab pending marker replayed on reload | **Yes (same-tab reload)** + safe multi-tab convergence | **Strong** | Low (no credentials, bounded TTL, logout purge) | None | Yes (for `F`) | Medium | **Recommended long-term** |
| **H. IndexedDB / Service Worker outbox** | Durable browser DB/SW retry queue | Yes (even offline) | High conflict complexity | Higher (persistent origin state, logout wipe burden) | None | Yes (OCC mandatory) | High | Overkill for 1 preference field |

#### Lifecycle States & Explicit Conflict Scenarios (`A01–A18`)

- **Lifecycle States**: `idle` → `pending_local` (explicit user action recorded) → `in_flight` (PUT sent, `attemptId` assigned) → `server_committed_unacked` | `server_accepted_acked` (marker cleared) | `rejected_fatal` (400/401/403/incompatible → cleared) | `stale_conflict` (server newer/different → reconcile, never blind overwrite) | `expired_ttl` (bounded TTL, cleared).
- **Conflict Scenarios (`A01–A18`)**:
  - `A01`: Same-tab reload during `pending_local` → Option B/G replays safely against base revision.
  - `A02`: Same-tab reload during `in_flight` uncommitted → server returns old rev; B/G re-applies pending once if still authorized.
  - `A03`: Same-tab reload after server commit before ACK → server already matches pending; marker clears cleanly (no redundant PUT).
  - `A04`: Same-tab reload after ACK → no marker exists.
  - `A05`: Second device/tab changed model while Tab 1 pending → Option F/G detects revision bump and refuses blind overwrite (`stale_conflict`).
  - `A06`: Logout before ACK → marker MUST be purged synchronously on logout.
  - `A07`: Account switch A → B → strict `userId` scoping prevents Account A replay into Account B.
  - `A08`: Active key deleted/revoked before reload replay → fail-closed compatibility check discards marker.
  - `A09`: Model removed from key allowlist / marked `OFF:` → fail-closed compatibility check discards marker.
  - `A10`: Same provider, different `activeKeyId` → `activeKeyId` mismatch discards/isolates marker.
  - `A11`: Cross-provider switch `activeKeyId` + `currentModel` → atomic pair required; partial model-only replay forbidden.
  - `A12`: Browser storage disabled / quota error → degrade gracefully to Option A (never crash or block UI).
  - `A13`: Corrupted/tampered JSON in storage → strict schema/type/length validation discards silently.
  - `A14`: XSS attempting to poison pending model ID → allowlist + `isModelCompatibleWithProvider` + `NAMESPACE_SEGMENT_RE` blocks arbitrary strings/URLs.
  - `A15`: Stale pending record older than TTL (e.g. >5 min) → expire and trust server hydration.
  - `A16`: Cold serverless instance returning `revision: 0` → without Option F, client cannot distinguish fresh DB from cold `Map`; Option F fixes this permanently.
  - `A17`: Repeated reload loop while server returns HTTP `503` → bounded retry cap (e.g. 1 attempt per load + clear on fatal error) prevents retry storms.
  - `A18`: Rapid A → B → C before reload → single latest-slot overwrite keeps only C (never replays stale A or B).

#### Security, XSS & Data Minimization
- **Never store**: bearer tokens, API keys, prompts, chat messages, emails, or arbitrary free-text metadata.
- **Minimal schema (if later authorized)**: `{ v: 1, userId, activeKeyId, provider, currentModel, baseRevision, createdAt, epoch }` (~200 bytes max).
- **Mandatory guards**: strict runtime validation, `isModelCompatibleWithProvider` re-check against authoritative server key allowlist on replay, synchronous clear on logout/account switch/expiry/ACK, and `sessionStorage` isolation (no cross-tab leakage).

#### 14 Explicit Architecture Conclusions
1. Pure client-side timing tweaks (`0ms` fast path) cannot eliminate pre-commit reload loss over the network.
2. `PRC-02.12-F01` confirmed zero client mutation-loss bug inside `dispatchAutoSync`, `syncQueue`, or `tracker`.
3. `PRC-02.12-F02` explicit-intent gating prevents automatic fallbacks/hydration/catalog refreshes from masquerading as manual user choices.
4. `PRC-02.12-F03` contained unsupported multi-publisher exceptions while preserving `OPENROUTER_POLICY_DECISION_REQUIRED`.
5. `navigator.sendBeacon` (Option E) is rejected due to lack of Bearer `Authorization` header support.
6. Keepalive preference flushing (Option D) requires an explicit owner amendment to `R7-02` and still cannot guarantee 100% delivery on hard reload/kill.
7. `localStorage` (Option C) introduces multi-tab overwrite hazards unless paired with cross-tab coordination and server OCC.
8. IndexedDB / Service Worker outbox (Option H) is disproportionate complexity for a single preference tuple.
9. Durable server revision + preference OCC (Option F / `PROD-05`) is the highest-value backend prerequisite to eliminate process-local `userStateRevisions` `Map` divergence.
10. Scoped `sessionStorage` pending intent (Option B) is the lowest-risk client mechanism to close same-tab rapid-reload loss if owner authorizes browser pending state.
11. The recommended long-term design is **Option G (Option F + Option B)** implemented behind strict owner approval and tests for `A01–A18`.
12. `sessionStorage` pending state must remain strictly non-sensitive, validated fail-closed on replay, TTL-bounded, and purged on logout/account change/ACK.
13. No change should alter `R7-02` dirty-session-only keepalive isolation or `R7-05` without separate explicit authorization.
14. **Decision status**: `PROPOSED — READ_ONLY_ASSESSMENT — PENDING_OWNER_APPROVAL` (no ADR created; no implementation performed).

- **Status**: **`IMPLEMENTED LOCALLY (F01–F03) + READ-ONLY ASSESSMENT (A01) — PRC-02, PROD-05, AND A05 REMAIN OPEN PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), OWNER DECISIONS, PRODUCTION REQUALIFICATION AND OWNER ACCEPTANCE`**.

---

## 55. `PREF-01A` — Explicit Preference Intent Lifecycle, ACK Semantics & Behavioral Regression Hardening (`2026-12-30`)

- **Authorization**: Master authorized **`PREF-01A` ONLY** (`F01`, `F02`, `F03`). **`PREF-01B`, `PREF-01C`, and `PREF-01D` remain `HOLD / NOT AUTHORIZED`**. Zero DB/server/schema/wire-protocol/storage/dependency changes.
- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `d2255118d43fc74ed232a9abb8ded581150d8d9e` (`main`), CI `#54` run `52750614033` (`SUCCESS`), Vercel `dpl_7iCTDQhgqoBefHSMWJWmvBvJUTGT` (`READY`).
- **`F01` (`LOCALLY_VERIFIED`)**: Causal `seq` checking & invalidation helpers (`getMatching`, `invalidateMatching`, `invalidateIfMismatch`) added to `ExplicitModelIntentTracker`; no-op & incompatible selection guard in `DevEngine.tsx`; `lastObservedPrefsTupleRef` mismatch retirement, no-diff retirement, and `scheduledIntentSeq`-pinned `consumeMatching()` in `useChatSessions.ts` (`0ms` fast path and `50ms` atomic key+model coalesce preserved).
- **`F02` (`LOCALLY_VERIFIED`)**: Pure fail-closed `classifyStateSyncResponse()` exported from `chatGenerationCoordinator.ts` (`ACCEPTED`, `STALE_IGNORED`, `REJECTED`, `NO_OP`, `AMBIGUOUS`, `TRANSPORT_FAILURE`, `OBSOLETE_RESPONSE`), eliminating `clientRevision` fabrication on omitted `revision` and preserving legacy `{ success: true, revision: N }` and `R56.2-b` `{ success: true, staleIgnored: true, revision: 99 }`. Duplicate/replayed `tracker.acknowledge(batch)` rejected as `unknown_batch`. `useChatSessions.ts` gates `serverSyncedRev` advancement behind finite `result.revision` while keeping `SYNC01` and `PRC0210-R03/R04/R05` intact.
- **`F03` (`LOCALLY_VERIFIED`)**: `PREF01A-I01..I14`, `PREF01A-A01..A18`, and `PREF01A-PW01..PW12` added to existing suites (`test:prc02-reliability` `295/295 PASS`, `verify:ci` isolated `PASS`, `PREF01A-PW01..PW12` `--repeat-each=3` `36/36 PASS`, full mocked PW `158/158 PASS`, PG discovery `28 tests in 3 files` `BLOCKED_ENVIRONMENT`).
- **Status**: **`IMPLEMENTED LOCALLY (PREF-01A ONLY) — PREF-01B/C/D HOLD — PRC-02, PROD-05, AND A05 REMAIN OPEN PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), OWNER DECISIONS, PRODUCTION REQUALIFICATION, AND OWNER ACCEPTANCE`**.

---

## 56. `PREF-01A.1` — Mixed-Domain ACK Correctness, Immutable Batch Integrity & Production-Derived Regression Hardening (`2026-12-31`)

- **Authorization**: Master authorized **`PREF-01A.1` ONLY** (`R01`, `R02`, `R03`, `R04`). **`PREF-01B`, `PREF-01C`, and `PREF-01D` remain `HOLD / NOT AUTHORIZED`**. Zero DB/server/schema/`UserController.ts`/`DevEngine.tsx`/dependency changes.
- **Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `df106d341deadc911b9f4a807245520c1022e045` (`main`), CI `#55` run `52760250406` (`SUCCESS`), Vercel `dpl_w3qmpJ3xm8cEHYPbvvXTCN7RXvcB` (`READY`).
- **`R01` (`LOCALLY_VERIFIED`)**: Strengthened `PREF01A-PW11` (distinct committed `B` + actual `staleIgnored: true`), added `evaluateR01PostBCommitOracle` negative control (`PREF01A1-PW01`), and added `A -> B -> C` convergence (`PREF01A1-PW02`).
- **`R02` (`LOCALLY_VERIFIED`)**: Relabeled `PREF01A-PW03` accurately as dispatched-uncommitted (`R02-C`), added unit pre-dispatch proof (`PREF01A1-R02-PREDISP`), and added `PREF01A1-PW03..PW10` reload/provider/account matrix.
- **`R03` (`LOCALLY_VERIFIED`)**: Mixed-domain client ACK settlement (`PARTIAL_ACCEPTED`, `DomainAckStatus`, `SubmittedSyncDomains`, `globalAcceptedWrite`, `prefsAck`, `skillsAck`, `ACK-01` fail-closed sibling-applied exception, single `runBoundedSessionRescue` helper) without changing server contract (`PREF01A-A14` & `SYNC05` updated for R03; `PREF01A1-PW12` relabeled honestly to fast-path zero-session verification; blind prefs-only reconcile after mixed writes remains `CONTRACT_BOUNDARY` due to server `NO_OP`).
- **`R04` (`LOCALLY_VERIFIED`)**: Module-scope `mapsExactlyEqual` (`Object.is`) + private cloned `Map` snapshots in `IncrementalSessionSyncTracker` (`beginDispatch` / `acknowledge`) validated before `inFlightBatches.delete()`.
- **Verification**: `test:prc02-reliability` **`355/355 PASS`** (RED `311/44`), `test:batch-a-r2` **`17/17 PASS`**, `typecheck`/`lint`/`vite build` **`PASS`**, isolated `/tmp/pref01a1-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), targeted repeated PW `--repeat-each=3` **`216/216 PASS`**, full mocked PW all 9 files **`170/170 PASS`** (`58 + 28 + 47 + 24 + 13`, `--workers=1 --retries=0`), PG discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Status**: **`IMPLEMENTED LOCALLY (PREF-01A.1 ONLY) — PREF-01B/C/D HOLD — PRC-02, PROD-05, AND A05 REMAIN OPEN PENDING INDEPENDENT REVIEW, EXACT-COMMIT HOSTED CI (INCL. REAL PG), OWNER DECISIONS, PRODUCTION REQUALIFICATION, AND OWNER ACCEPTANCE`**.

---

## 57. `PREF-01A.2` — CI `#56` Corrective Iteration: Deterministic Preference Convergence & A1/B/A2 Regression Reliability (`2026-12-31`)

- **Authorization**: Master authorized **`PREF-01A.2` ONLY** (tests-first, conditional minimal client runtime fix). **`RUNTIME_GATE: NOT_ELIGIBLE`** — proven 100% test-synchronization race (`H1`), **`RUNTIME_FILES_CHANGED = 0`**. **`PREF-01B`, `PREF-01C`, and `PREF-01D` remain `HOLD / NOT AUTHORIZED`**.
- **Historical Failure Baseline (`REVIEWER_SUPPLIED` — Baseline Only)**: `1eb5ac51c0bb3c9602f28b302a3f7d0fa79c95b7` (`main`), CI `#56` run `52956245902` (`FAILURE`), failed job `163957847166` (mocked PW `169/170`, `PRC028-PW05:2643:74` `Expected "light", Received "midnight"`; PG job `163957846787` `SUCCESS`; reliability `355/355`).
- **`F01`–`F03` (`LOCALLY_VERIFIED`, 2 test files only)**: Reproduced `PRC028-PW05` naturally (`3/20` FAIL, `trace.zip` proved `1.2–3.3 ms` mid-flight read before `PUT #2` ended / `PUT #3` started). Hardened `PRC028-PW05` (`evaluatePrc028ThemeConvergenceOracle`, `window.__prc028PendingFetchCount`, `txLog`, `inFlightCount`) and `PREF01A-PW11` (post-`A1` delivery settlement); classified read-only `R75-PW04` and remaining convergence tests `CORRECT_AS_IS`; added `PREF01A2-PW01..PW08` and `PREF01A2-01..10`.
- **Verification**: `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`365/365 PASS`**, `PRC028-PW05` `--repeat-each=20` **`20/20 PASS`**, related repeat-3 **`69/69 PASS`** (`33 + 36`), full mocked PW all 9 files **`178/178 PASS`** (`35 + 36 + 28 + 47 + 32`, `--workers=1 --retries=0`), `verify-ci-coverage.mjs` **`PASS`** (`46` steps), isolated `/tmp/pref01a2-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), PG discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Status**: **`TESTS-ONLY LOCALLY VERIFIED (PREF-01A.2) — CI #56 NOT DECLARED REPAIRED UNTIL NEW EXACT-COMMIT HOSTED CI PASSES — PREF-01A/01A.1/01A.2 PENDING ACCEPTANCE — PREF-01B/C/D HOLD — PRC-02, PROD-05, AND A05 REMAIN OPEN`**.

---

## 58. `PREF-01A.5` — Deep Server Revision Investigation & Sync Observability (`2027-01-01`)

- **Authorization**: Master authorized **`PREF-01A.5` ONLY** (deep read-only investigation + bounded, security-safe sync diagnostics & characterization tests). **ZERO persistence/revision/ACK/queue/retry/DB/API/header/CI/dependency behavior changes.** **`PREF-01B`, `PREF-01C`, and `PREF-01D` remain `HOLD / NOT AUTHORIZED`**.
- **Accepted Baseline (`ENG-03` `OWNER ACCEPTED / CLOSED`)**: `c35c4a5898ed672152f93b926b4a1f4e01910cbc` (`main`), CI `#60` run `53129539664` (`SUCCESS`, Verify `164522672915`, Persistence integration `164522673255`, Reliability `432/432`, Mocked PW `194/194`, PG PW `28/28`, `PREF-01A.4` mocked PW `10/10`), Vercel `dpl_APevt4WmN55oPFApcwRjLxXCcmKg` (`READY`).
- **Findings (`F01`–`F05`)**:
  - **Primary Root Cause (`PROD-05`)**: `userStateRevisions` (`UserController.ts:62`) is a process-local `Map<string, number>` with no durable `state_revision` column in `schema.ts`, causing HTTP `200` `staleIgnored: true` on Vercel cold-vs-warm split-brain (session-only partial writes bypass `!isSessionOnlyPartialWrite`; `userPreferences` lacks OCC/`updatedAt`).
  - **Secondary Root Cause**: `dispatchAutoSync` staleIgnored branch bumps `pendingSyncRevisionRef` then calls `runBoundedSessionRescue` (stripping `prefsDirty: false, skillsDirty: false`), leaving preferences stranded until a later unrelated mutation sends `clientRevision: 33`; `flushUserState` lacks `syncFromServer` on `staleIgnored` and `PARTIAL_ACCEPTED` handling.
  - **Bounded Diagnostics Implemented**: `src/shared/syncDiagnostics.ts` (`MAX_SYNC_DIAGNOSTIC_EVENTS = 60`, `account_instance_local`, strict allowlist, deep-frozen events, zero storage/fetch/beacon), observational `[SYNC_SERVER]` log lines (`UserController.ts`, ephemeral log-only `proc-<hex>` tag), observational client hooks (`incrementalSyncTracker.ts`, `chatGenerationCoordinator.ts`, `useChatSessions.ts`), and Admin Console `SyncDiagnosticsCard` + `'sync'` filter (`AdminDebugView.tsx`).
- **Verification**: `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`480/480 PASS`** (incl. `PREF01A5-SR01..14`, `PA01..16`, `OBS01..18`), unit/security/sandbox/regression/provider/brain/R7*/CI-coverage/partition self-tests **`PASS`**, isolated `/tmp/pref01a5-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), partitioned mocked PW **`202/202 PASS`** (`68/68/66`, `group-c` `327.1s` local watch item vs hosted `5m` cap), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Status**: **`INVESTIGATION + BOUNDED DIAGNOSTICS LOCALLY_VERIFIED (PREF-01A.5) — ENG-03 ACCEPTED_CLOSED — PREF-01A..01A.4 PENDING — PREF-01B/C/D HOLD — PRC-02, PROD-05, AND A05 REMAIN OPEN — RAG-REC-01 NOT_STARTED — OPENROUTER_POLICY_DECISION_REQUIRED`**.

---

## 59. `PREF-01A.5.1` — Diagnostic Correctness & Real Server Qualification (`2027-01-02`)

- **Authorization**: Master authorized **`PREF-01A.5.1` ONLY** (strict targeted corrections for independent review findings `A5-F01`, `A5-F02`, `A5-F03`). **ZERO persistence/revision/ACK/queue/retry/DB/API/header/schema/JSONB/`R7-05`/CI/dependency behavior changes.** **`PREF-01B/C/D`: `HOLD`**.
- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE`)**: `6852727aedfda5f4f7eb7c9f156d444745ba59d3` (`PREF-01A.5`), CI `#61` run `53136289288` (`SUCCESS`: Verify `164543769841`, Persistence integration `164543769669`, Reliability `480/480`, Mocked PW `202/202`, PG PW `28/28`). `ENG-03` (`c35c4a58`) **`ACCEPTED_CLOSED`**.
- **Findings Corrected Locally**:
  - **`A5-F01` (HIGH)**: Eliminated fabricated client `'revision_stale'` / `SYNC_STALE_REVISION_OBSERVED` emissions and cross-epoch diagnostic pollution (`chatGenerationCoordinator.ts`, `useChatSessions.ts`); introduced pure `classifyServerSyncDiagnostic()`, `classifyClientStaleReason()`, `classifyClientStalenessCategory()`, internal `skippedForeignSessionCount` (outside HTTP body), and updated `AdminDebugView.tsx` `SyncDiagnosticsCard` badges (`cat=`, `ev=`, `tx=`, `acc=`, `skills=`).
  - **`A5-F02` (MEDIUM)**: Added request-local `diagTxPhase` (`BEFORE_TRANSACTION`, `TRANSACTION_CALLBACK_ENTERED`, `TRANSACTION_CALLBACK_COMPLETED`, `COMMIT_CONFIRMED`, `RESPONSE_ATTEMPTED`) in `UserController.ts` and replaced all 5 unconditional `SYNC_SERVER_TRANSACTION_ROLLED_BACK` catch emissions with `classifyServerTxFailureDiagnostic(diagTxPhase, ...)`.
  - **`A5-F03` (HIGH)**: Reclassified `PREF01A5-SR01..04` (`[STATIC_ARCHITECTURE_GUARD]`) and `SR05` (`[CLIENT_WITH_MOCK_SERVER]`), updated `SR11`, added `PREF01A51-DG01..24`, real production-controller Express suite `PREF01A51-RC01..14` (`REAL_CONTROLLER_WITH_CONTROLLED_DB`), multi-process PG worker fixture `src/server/tests/fixtures/pref01a51RevisionWorker.ts` + `PREF01A51-PG01..08` (`BLOCKED_ENVIRONMENT` locally), and `PREF01A51-PW01..08` (`PREF01A5-PW03` updated).
- **Verification**: `typecheck`/`lint`/`vite build`/`compile_applet` **`PASS`**, `test:prc02-reliability` **`518/518 PASS`**, unit/security/sandbox/regression/provider/streaming/brain/R7*/CI-coverage/partition self-tests **`PASS`**, isolated `/tmp/pref01a51-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched during isolated run; regenerated by `compile_applet` `npm run build`: `fa7b71e9... -> 07a5c68d...`), partitioned mocked PW **`210/210 PASS`** (`70/70/70`, `group-a` `256.1s`, `group-b` `282.9s`, `group-c` `332.0s` — local `group-c` `5.5m` watch item vs hosted `5m` cap), DB PW discovery `28 tests in 3 files` (**`BLOCKED_ENVIRONMENT`**).
- **Status**: **`ENG_03: ACCEPTED_CLOSED` — `PREF_01A_5: CORRECTIVE_REVIEW_PENDING` — `PREF_01A_5_1: CORRECTIVE_REVIEW_PENDING` — `PREF_01B_C_D: HOLD` — `PRC_02: OPEN` — `PROD_05: OPEN` — `A05: OPEN` — `CI_62: HISTORICAL_FAILURE` (`53274362405`) — `PRODUCTION_REQUALIFICATION: PENDING` — `OWNER_ACCEPTANCE: PENDING`**.

---

## 60. `ENG-04` — Database Integration Testing & CI Failure Prevention Policy (`2027-01-02`)

- **Authorization**: Master authorized **`ENG-04` — DOCUMENTATION AND ENGINEERING INSTRUCTIONS ONLY**. **ZERO runtime, product test, schema, migration, JSONB, `R7-05`, CI workflow, config, script, skill-registry, `PROJECT_NOTES.md`, or dependency changes.** `PREF-01A.5.2` remains **`PROPOSED ONLY — NOT AUTHORIZED`**.
- **Verified Hosted CI Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE`)**: **`CI #62`** (run `53274362405`, commit `737061114d86cd748df67c607f8fe93f883078d0`, `PREF-01A.5.1`) **`FAILURE`** — Verify job `164982206133` **`SUCCESS`** (`70+70+70 = 210/210`); Persistence integration job `164982206338` **`FAILURE`** (`31 passed, 2 failed`: `PREF01A51-PG05` `OPEN — RUNTIME CONCURRENCY DEFECT`, `PREF01A51-PG08` `OPEN — TEST HARNESS DEFECT`; PG PW **`NOT_REACHED`**). Previous baseline: `6852727aedfda5f4f7eb7c9f156d444745ba59d3` (`CI #61`, run `53136289288` **`SUCCESS`**).
- **Deliverables (Strict Allowlist — 2 New Canonical Policies + 10 Targeted Cross-Ref Updates)**:
  - **Created**: [`docs/engineering/DATABASE_TESTING_RULES.md`](./docs/engineering/DATABASE_TESTING_RULES.md) (`DB-01` through `DB-15`, proposal-only note for future specialized PG skill) and [`docs/engineering/CI_FAILURE_TRIAGE.md`](./docs/engineering/CI_FAILURE_TRIAGE.md) (`CI-TRIAGE-01` through `CI-TRIAGE-12`, 19-field template, `CASE 01`–`CASE 08`).
  - **Updated**: `AGENTS.md`, `docs/engineering/skills/skill-routing.md` (numbered rows `1.`–`9.` preserved; scenarios `A–G` added), `docs/engineering/AI_STUDIO_WORKFLOW.md` (§10 + 10-field reading receipt), `docs/brain/CURRENT_CONTEXT.md`, `docs/brain/pages/Project State.md`, `docs/brain/pages/Tasks.md`, `docs/brain/pages/Lessons.md`, `docs/brain/pages/Skills_Auto_Use_Guide.md`, `docs/TECHNICAL_DEBT.md`, and this section.
- **Status**: **`ENG_04: IMPLEMENTED LOCALLY — PENDING_INDEPENDENT_REVIEW` — `ENG_02B/ENG_03: OWNER_ACCEPTED_CLOSED` — `CI_62: HISTORICAL_FAILURE` — `PREF01A51-PG05: OPEN` — `PREF01A51-PG08: OPEN` — `PREF_01A_5_2: NOT_AUTHORIZED` — `PREF_01B_C_D: HOLD` — `PRC_02/PROD_05/A05: OPEN`**.

---

## 61. `PREF-01A.5.2` — Atomic Preference First-Write Correction & Fault Injection Isolation (`2027-01-02`)

- **Authorization**: Master authorized **`PREF-01A.5.2`** (`R0` exact `ENG04-V01..V22` revalidation, `F01` `PREF01A51-PG05` atomic first-write upsert, `F02` `PREF01A51-PG08` fault-injection restoration). **NO schema/migration/JSONB/OCC/`R7-05`/API/CI/dependency/ENG-04-policy edits.**
- **Baseline (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE`)**: `014eaaed27c6c748207e1d21434581e2e79de932` (`ENG-04`, `main`), **`CI #63`** run `53276839834` **`FAILURE`** (Verify `164990165601` `SUCCESS`, Reliability `518/518`, Mocked PW `210/210`; Persistence integration `164990165400` **`FAILURE`**: PG PRC-02 `31 passed, 2 failed` — `PG05`/`PG08`, DB PW `NOT_REACHED`).
- **Deliverables (Strictly Within 11-File Allowlist; 0 New Tracked Files)**:
  - **`R0`**: Revalidated original `ENG04-V01..V22` matrix (disclosed 2 pre-existing `skill-routing.md:30` broken relative links under `ENG04-V15`).
  - **`F01` (`src/server/controllers/UserController.ts`)**: Added private `buildUserPreferencesConflictUpdate` and replaced missing-row `tx.insert(userPreferences)` with atomic `onConflictDoUpdate` (`target: userPreferences.userId`, column-scoped `set`, `IS DISTINCT FROM` `setWhere`, `returning({ userId })`), preserving existing-row fast path, `PREF01A5-SR07`, partial patches, unchanged suppression, `updatedAt`, and `nonSessionMutated` semantics.
  - **`F02` (`src/server/tests/prc02Postgres.test.ts` + `src/server/tests/prc02Reliability.test.ts`)**: Fixed `PREF01A51-PG08` with `withSingleShotTxFault` / `restoreTxDescriptor` / `assertJsonBody` (strict `finally` restoration before independent `GET` & direct PG readback); preserved unseeded concurrent `PG05`; added `PREF01A52-PG01..12`, `PREF01A52-FI01..08`, `PREF01A52-RC01..12`, and `PREF01A52-FIU01..08`; upgraded fake Drizzle `userPreferences` insert double (`23505` + faithful conflict merge) and bare string extraction.
- **Verification**: `typecheck`/`lint` **`PASS`**, `test:prc02-reliability` **`538/538 PASS`**, 18 unit/security/sandbox/regression/R* suites + `verify-ci-coverage.mjs` + `verify-playwright-ci-partitions.mjs --self-test` **`PASS`**, isolated `/tmp/pref01a52-ci-verify` `verify:ci` **`PASS`** (`api/index.js` untouched), partitioned mocked PW **`210/210 PASS`** (`70/70/70`: `208.8s` / `248.4s` / `293.9s`), real PG (`test:prc02-pg` + DB PW `28 tests in 3 files`) **`BLOCKED_ENVIRONMENT`**.
- **Status**: **`IMPLEMENTED — REAL POSTGRESQL VERIFICATION PENDING` — `PREF_01A_5_2: PENDING_INDEPENDENT_REVIEW` — `PREF_01A_5_1: CORRECTIVE_REVIEW_PENDING` — `ENG_04: PENDING_MASTER_ACCEPTANCE` — `ENG_02B/ENG_03: ACCEPTED_CLOSED` — `PREF_01B_C_D: HOLD` — `PRC_02/PROD_05/A05: OPEN`**.
