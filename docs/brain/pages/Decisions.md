title:: Decisions
type:: [[type/adr]]

- # Architectural Decision Records (ADRs)

- ## Catalog of Verified Decisions (`[Verified / Accepted]`)
  - [[ADR/001-Provider-Agnostic-Agent-Core]] — Core agent directory `src/agent/` contains no vendor SDK dependencies.
  - [[ADR/002-Shared-Canonical-AgentSession]] — Single authoritative `AgentSession` across Normal Chat, Workspace, and Terminal.
  - [[ADR/003-Runtime-As-Execution-Authority]] — `AgentRuntime` is the exclusive orchestrator of execution state cycles.
  - [[ADR/004-ExecutionPipeline-Tool-Boundary]] — All tool executions must be routed through `ExecutionPipeline` checks and hooks.
  - [[ADR/005-M05-Planning-Authority]] — Planner strictly produces validated Directed Task Graphs; it never executes tools directly.

- ## Catalog of P00/P01 Transition Decisions (`[Approved: 2026-12-16 — Including Independent Review Amendments]`)
  - **ADR-P00-001 (`[Approved 2026-12-16]`) — Chat-First Transition**: Preserve the M01–M06 `src/agent/` core while transitioning from the IDE-centric UI to a chat-first product experience (`P03`), retaining coding, terminal, editor, filesystem, Git, and workspace capabilities when task context requires them.
  - **ADR-P00-002 (`[Approved 2026-12-16]`) — Mandatory Developer Brain Isolation (Invariant 17)**: Strictly separate Notion / `docs/brain/` developer project knowledge from user-facing runtime memory and execution reflections (`USE_NOTION_BRAIN_LEARNING = false` in runtime). Preserve developer Brain tooling for authorized developer workflows.
  - **ADR-P00-003 (`[Approved 2026-12-16]`) — Fail-Closed Cloud Sandbox Isolation (E2B Initial POC)**: Eliminate all host `child_process`/`os.tmpdir()`/`fs.existsSync` execution and Judge0 fallbacks. Require fail-closed cloud sandboxes behind an abstract provider interface. **E2B is an initial candidate requiring a POC** (alongside alternatives such as Daytona or Modal) — no permanent vendor lock-in.
  - **ADR-P00-004 (`[Approved 2026-12-16]`) — Supabase & Vercel Control Plane Consolidation**: Retain React + Vite + Node.js/Express on Vercel control plane for request-bound endpoints; adopt **Supabase PostgreSQL** (`pgvector` + Storage when needed, durable queue like `pgmq` in `P04`). **Evaluate Supabase Auth migration separately** from Supabase DB (preserve and harden existing JWT/OAuth auth if lower risk). Do not promise indefinite execution in serverless functions or introduce paid dedicated workers until task duration/reliability justifies them.
  - **ADR-P00-005 (`[Approved 2026-12-16]`) — Model Intelligence, Free-First & Privacy Routing**: Provider-agnostic `ModelProvider` + native/OpenAI-compatible tool-calling adapters, capability verification, budget tracking, privacy-aware routing, controlled fallback, and `usageMetadata` logging. Paid APIs & BYOK **do not** guarantee Zero Data Retention (`ZDR`); never silently send private data to unauthorized providers or retry non-idempotent external actions merely because inference failed.
  - **ADR-P00-006 (`[Approved 2026-12-16]`) — Universal MCP Integration**: Use the official `@modelcontextprotocol/sdk` with Streamable HTTP for remote MCP servers and OAuth per MCP specs/server capabilities. Treat MCP strictly as an implementation of `ToolProvider` routed through `ExecutionPipeline`.
  - **ADR-P00-007 (`[Approved 2026-12-16]`) — Modular Frontend Architecture, State Boundaries & Bundle Governance**: Decompose oversized client views into feature boundaries (`AppShell`, `ChatView`, `InspectorDrawer`, `SettingsView`); separate UI state (`Zustand`), server cache (`apiClient`), canonical `AgentSession` identity, and streaming reducer state; forbid `src/server/` imports and `Buffer`/SDK leaks in `src/client/`; enforce `<= 400 KB` gzip initial JS budget via `React.lazy`.
  - **ADR-P00-008 (`[Approved 2026-12-16]`) — Unified Model-to-UI Streaming Protocol (`BaseStreamEvent v1`)**: Single end-to-end streaming contract from provider adapters through `AgentRuntime` and SSE to one frontend stream multiplexer + batched React reducer (`rAF`/32–50ms); separate transient text watermark (`textSnapshotSeq`) from authoritative durable cursor (`lastDurableSeq` on `agent_events`) so text snapshots NEVER drop durable tool/execution/activity/approval/artifact events (`eventId`/`seq` dedup); block tool invocation on incomplete streamed arguments and never persist raw hidden chain-of-thought.
  - **ADR-P00-009 (`[Approved 2026-12-16]`) — Safe Unified Content Renderer & Design System Consolidation**: Standardize output into typed `ContentBlock` primitives; forbid unsanitized `dangerouslySetInnerHTML`, enforce DOMPurify + Mermaid `strict` + KaTeX `trust: false` + cross-origin sandboxed iframes for live HTML/SVG previews; offload syntax highlighting to a lazy `shiki/core` Web Worker; consolidate duplicate Tailwind v4 `@theme` design tokens and WCAG AA primitives.

- ## P01-A-01 Enforcement Notes (`[Implemented Pending Re-Review — 2026-12-16]`)
  - **Fail-Closed Helper Routes & Governance**: `/api/keys/validate` and `/api/ai/*` reject missing/insecure `JWT_SECRET` (`503`), invalid/expired/query `?token=` auth (`401`), guest tokens (`403`), untrusted Google `baseUrl` (`400`, official HTTPS origin only), cross-tenant `keyId` (`404`), and implicit shared `GEMINI_API_KEY` use unless `ALLOW_SHARED_SERVER_GEMINI_KEY=true` + `role === 'ADMIN'` + DB lookup absent.
  - **Artifact & Build Boundary**: Vite browser output builds to `dist/`, private Node server bundle builds to `server-build/server.cjs` (+ `.map`), `server.ts` returns `404` on `/server.cjs*`, `/server-build/*`, and `/.env*`, and `/.github/workflows/ci.yml` gates security/build verification on Node.js 22 LTS.

- ## Decision Criteria
  - Architectural decisions require:
    - Clear problem statement and context.
    - Verified code and behavioral test evidence (never confuse `Proposed` with `Verified`).
    - Explicit module boundary definitions.
    - Conformance to non-negotiable architecture invariants.
