title:: Project State
type:: [[type/project]]
last-updated:: 2026-12-14

- # Project State: DevGenie

- ## Audit Provenance & Environment (`[VERIFIED / BLOCKED: 2026-12-14]`)
  - **Snapshot Classification**: Workspace has no `.git` directory (`git` exits `128`), no `AGENTS.md` / `GEMINI.md`, and `tests/m06-*` files referenced in `docs/releases/v6.0.md` are absent on disk (`tests/` is gitignored). Provenance is **snapshot-based**.
  - **Post-Audit Local Edits (`[Verified]`)**:
    - `import 'dotenv/config'` was added to `src/server/server.ts:1`, `src/server/serverless.ts:1`, and `src/server/services/brain/NotionBrainProvider.ts:1`.
    - `vercel-labs/skills@find-skills` was installed (`.agents/skills/find-skills/`, `.claude/skills/find-skills/`, `agent/skills/find-skills/`, `skills-lock.json`), with `/.claude/` and `/agent/` added to `.gitignore:12-13`.
  - **Environment Flags (`Boolean Only`)**: `GEMINI_API_KEY`: `true`, `NOTION_PAT` (`.env`): `true`, `DATABASE_URL`: `false`, `E2B_API_KEY`: `false`, `APP_URL`: `false`, `JWT_SECRET`: `false`, `ENCRYPTION_MASTER_KEY`: `false`.

- ## Milestone Trajectory
  - **Historical / Implemented Foundation (`[Verified / Historical Codebase Inspection]`)**:
    - **M01**: Core Chat Infrastructure, multi-provider model UI, SSE streaming (`src/client/`, `src/server/controllers/ChatController.ts`).
    - **M02**: Provider-agnostic Agent Core (`src/agent/`), `AgentRuntime`, `ExecutionPipeline`, `ToolRegistry` (`[Verified zero vendor SDKs in src/agent/]`).
    - **M03**: Semantic context retrieval interfaces, `DrizzleKnowledgeStore`, `DrizzleVectorStore` (`[Partially Integrated — update/delete/upsert stubbed; Runtime Memory is InMemoryMemoryProvider only]`).
    - **M04**: `ExecutionPipeline` input/permission validators and hooks (`[Verified]`).
    - **M05**: Directed Task Graph `Planner` (`[Verified]` in core; `PlanExecutionService` uses mock built-in tools and `PlanningPlaygroundView` is client-only `localStorage`).
    - **M06-01 / M06-02 / M06-03**: Shared canonical `AgentSession`, SSE events, `AgentPanel.tsx`, KaTeX default rendering (`[Partially Integrated — in-memory session/execution Maps fail across cold serverless instances; tests/m06-* missing on disk]`).
  - **Active Milestone (`P00 PARTIALLY COMPLETE — HISTORICAL M07–M20 SUBTASKS UNRETRIEVED / AWAITING GATE`)**:
    - **P00 / P00.1 / P00.2 / P00.3**: Product Transition, Audit Corrections, Frontend & Streaming Addendum, Legacy `M01–M20` Reconciliation (`56` items mapped in `docs/LEGACY_ROADMAP_RECONCILIATION.md`; granular `M07–M20` subtasks absent on disk & Notion), & Canonical Master Plan (`/IMPLEMENTATION_PLAN.md`).
  - **Next Milestone (`[Proposed — Awaiting Architecture Approval]`)**:
    - **P01**: Security Remediation & Config Review (`P01-A-01..06`), Reliability Foundation (`P01-B-01..02`), & Frontend Engineering Foundation (`P01-C-01..04`) — **zero large UI redesign** during `P01`.
  - **Superseded Historical Framing (`[Reconciled into P00–P12]`)**:
    - Historical `M07–M20` IDE-workspace progression is reconciled into **`P01–P12`** (preserving M01–M06 `src/agent/` core and restoring `M09` Verification/Critic, `M18` Persistent Workspace, `M17` External Agent Gateway `P09`, `M10` Multi-Agent `P10`, `M19` Agent OS `P11`, and `M20` Research/Fine-Tuning `P12`).

- ## Major Implemented Systems (`[Codebase Audit: 2026-12-14]`)
  - **Orchestration**: `AgentRuntime` (`[Verified Core]` / `[Partially Integrated]` in `AgentIntegrationService.ts` via process-local `activeExecutions`).
  - **Session & Message Management**: `AgentSession` + `AgentSessionService` + `ConversationMessageService` (`[Partial]` — falls back to in-memory `Map` and returns `null` when DB fails; `PUT /user/state` deletes & reinserts user sessions in `UserController.ts:136`).
  - **Interactive Workspace**: `WorkspaceTab.tsx` (`1,022` LOC) + `CodeEditor.tsx` + `AgentPanel.tsx` (`3,529` LOC) + `WorkspaceTerminal.tsx` (`1,643` LOC) (`[Implemented / Target: LAZY in P01-C -> HIDE in P03-A behind Chat-First Drawer]`).
  - **Terminal & Execution**: `ToolExecutionAdapter.ts` + `E2BWorkspace.ts` (`[Critical Risk]` — runs host `os.tmpdir()`/`child_process.exec`/`spawn('bash')` or unconsented `ce.judge0.com` redirect when sandbox is missing or local path given).
  - **Diff Review Engine**: `ChangeSetService.ts` (`[Partial]` — process-local `Map` + host `fs.*` fallback checks).
  - **Model Routing & Planning Exec**: `llmService.ts` (`[Partial]` — OpenAI/OpenRouter stream omits tool calling & `usageMetadata`); `PlanExecutionService.ts` (`[Partial / Security Risk]` — mocks `compile_applet`/`lint_applet`/`search_web`, uses non-streaming `generateContent`, and calls `'default'`/`resolveFallbackGoogleApiKey` at `:161,211`).
  - **MCP, RAG & Memory**: `MCPToolProvider.ts` (`[Incomplete]` — `MockMCPConnection` only); `DrizzleVectorStore.ts`/`DrizzleKnowledgeStore.ts` (`[Partial]` — `upsert`/`update`/`delete` throw `Not implemented`); `InMemoryMemoryProvider.ts` (`[Implemented / Non-durable]`).
  - **Frontend & Streaming Baseline (`[P00.2 Audit: 33,368 LOC across 86 files]`)**: Oversized components (`AgentPanel.tsx` `3,529`, `useChatSessions.ts` `1,879`), `DevEngine.tsx:1245` ~100-field `props: any`, client importing server `GoalPlanningService` (`useChatSessions.ts:13`), 6+ fragmented stream consumers (2 with `?token=` URLs), `PUT /api/user/state` debounced on every token, duplicate Tailwind `@theme` blocks (`src/client/index.css`), SVG `dangerouslySetInnerHTML` XSS (`CodePreview.tsx:242`) & KaTeX `trust: true` (`:262`), `ChatMessage.tsx` unmemoized full AST re-parse per chunk, and `0` frontend tests.

- ## Revalidated Security & Reliability Risks (`[VERIFIED: 2026-12-14]`)
  - **Host RCE, FS Exposure & Unconsented Judge0**: `ToolExecutionAdapter.ts:14-17, 117-297, 386-910+`, `E2BWorkspace.ts:161-200, 596-936`, `ChangeSetService.ts:286-578`, `ChatController.ts:103-135, 797-835`.
  - **Confirmed Client Bundle Secret Exposure**: `vite.config.ts:10-12` + `geminiService.ts:6, 290-305, 641-1623`; redacted scan confirmed **`keyLiteralCount: 1`** (`GEMINI_API_KEY` len=46) in `dist/assets/index-Dh5C2ptq.js`. **Rotation recommended if deployed**.
  - **Client XSS & Streaming Auth Leaks (`[P00.2]`)**: SVG `dangerouslySetInnerHTML` (`CodePreview.tsx:242`), Mermaid `innerHTML` without `securityLevel: 'strict'` (`:138`), KaTeX `trust: true` (`:262`), and JWT `?token=` in SSE URLs (`agentSessionService.ts:360`, `useChatSessions.ts:1637`).
  - **Auth, RBAC, OAuth, SSRF & Cross-Tenant Gaps**:
    - Open authenticated SSRF at `POST /api/proxy` (`AdminController.ts:69-134`); `?token=` query auth (`/admin/logs`).
    - Unauthenticated mutating model routes (`ModelController.ts:192-269`).
    - Spoofable `x-workspace-user-id`/`x-session-user-id` & `default_user` fallbacks (`WorkspaceController.ts:14-32`, `AgentSessionController.ts:10-38`), missing auth on `/workspace/*` (`:509-606`), unauthed SSE with `ACAO: *` (`AgentSessionController.ts:344-378`).
    - Missing OAuth `state`/PKCE, `postMessage(..., '*')`, raw `githubToken` in `/auth/me`, hardcoded admin email (`AuthController.ts`, `KnowledgeController.ts`, `SettingsModal.tsx`, `KnowledgeView.tsx`).
    - Missing ownership checks on `PUT /messages/:id/rating` (`ChatController.ts:1254-1280`), `findSessionByWorkspace` (`AgentSessionService.ts:361-370`), and permissive `using: true` RLS on `knowledgeNodes`/`knowledgeProposals` (`schema.ts:129-165`).
  - **Credential Isolation & Wrong-Tenant Assignment**:
    - `utils.ts:54-107` & `PlanExecutionService.ts:161,211` fall back to `'default'`, Admin keys, and any user's `apiKeys` row; `encryption.ts:3-54` uses CBC with `JWT_SECRET` fallback & plaintext fallback.
    - `AgentSessionService.ts:1025-1051` & `ConversationMessageService.ts:438-458` attach fallback sessions/messages to `select().from(users).limit(1)`.
  - **Developer Brain Contamination**: `USE_NOTION_BRAIN_LEARNING = true` (`AgentFeatureFlags.ts:10`) actively injects Notion Brain into prompts (`AgentIntegrationService.ts:314-321`) and routes user execution learning/rejections to `NotionBrainDestination` (`ExecutionIntegrationService.ts:43-49, 196-207, 276-295`).

- ## Verification Status (`[VERIFIED: 2026-12-14]`)
  - **`npm run lint` (`tsc --noEmit`)**: **PASS** (0 errors).
  - **`npm run build` (`vite build && esbuild`)**: **PASS** (`dist/index.html`, prior build `index-Dh5C2ptq.js` `4.32 MB`; current `dist/assets/` on disk: initial JS `index-BxksEMan.js` **`3,571.5 KB` raw / `1,062.7 KB` gz**, initial CSS `238.8 KB` raw / `34.4 KB` gz, 60 lazy JS chunks `3,280.5 KB` raw / `901.2 KB` gz, lazy KaTeX fonts `1,047.6 KB`, total JS `6,852.0 KB` raw / `1,963.9 KB` gz; `dist/server.cjs`, `api/index.js`).
  - **Redacted `dist/` scan**: **FAIL** (1 `GEMINI_API_KEY` literal + `GoogleGenAI` found in client bundle).
  - **`src/agent/` vendor purity**: **PASS** (0 vendor SDK imports).
  - **`npx tsx src/server/tests/agentActivityPersistence.test.ts`**: **PARTIAL FAIL (exit 1)** — Tests 1–6 pass via in-memory fallback; **Test 7 FAILS at `:188`** due to `DATABASE_URL` unset (ECONNREFUSED), `loadFromDb` silently returning `null`, and mixed unit/DB test structure.
  - **`node test_validate_brain.cjs`**: **PASS** (all 8 Notion DB checks verified read-only via `.env` `NOTION_PAT`).
  - **Blocked**: Live PostgreSQL verification (`DATABASE_URL` unset) and live E2B sandbox smoke test (`E2B_API_KEY` unset — does not block P00 review).
