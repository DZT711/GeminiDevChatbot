title:: DevGenie
alias:: [[DevGenie Brain]], DevGenie Brain
type:: [[type/project]]
status:: #active
source-of-truth:: Source code and tests

- # DevGenie
  - **Current Verified Identity (`[Verified: 2026-12-14]`)**: DevGenie is a React 19 + Express + TypeScript developer-focused AI platform featuring provider-agnostic agent orchestration (`src/agent/`), interactive workspace tooling, live terminal execution streams, Directed Task Graph planning, and `ChangeSet` code modification workflows.
  - **Target Product Vision (`[Proposed: P00, 2026-12-14]`)**: **Universal Personal Cloud AI Agent** — Personal-first, Public-ready; Cloud-first, Chat-first, Model-agnostic; Free-first with BYOK support. Evolves the verified DevGenie Agent Harness into a chat-driven cloud agent where coding, terminal, filesystem, Git, and workspace execution remain **internal agent capabilities** rather than an IDE-first UI.
  - **Knowledge Brain**: [[DevGenie Brain]] (`docs/brain/` + Notion mirror) serves strictly as **Developer Brain** (engineering memory and architecture truth). User-facing **Runtime Memory** is strictly isolated in PostgreSQL/pgvector and must never cross-contaminate Developer Brain or Activity Logs.

- ## Core Principles
  - **Single Execution Authority (`[Verified]`)**: One canonical [[Agent Session]] and [[Agent Runtime]] per interaction thread.
  - **Provider-Agnostic Core (`[Verified]`)**: `src/agent/` contains no vendor SDK imports; all LLM calls are orchestrated via external strategies and controllers.
  - **Observable & Reversible (`[Verified]`)**: File system modifications pass through [[ChangeSet]] review; tool calls pass through [[ExecutionPipeline]].
  - **Resilient Free-First & BYOK Routing (`[Approved Direction / Partially Implemented]`)**: Graceful cascading fallbacks across free-tier and BYOK providers without silent failure or billing abuse.
  - **Brain vs. Runtime Separation (`[Proposed Invariant 17 / Remediation Required in P01-A-05]`)**: Keep Developer Brain (`docs/brain/`, Notion) decoupled from user chat runtime memory and execution reflections (`P00` audit verified active cross-wire in `AgentIntegrationService.ts` and `ExecutionIntegrationService.ts`).

  - **Canonical Master Plan (`[Single Authority]`)**: [`/IMPLEMENTATION_PLAN.md`](../../../IMPLEMENTATION_PLAN.md) (`P00–P12` roadmap, 17 invariants, detailed `P01-A/B/C` tasks).
  - **Primary Architectural Modules**:
    - Orchestration & Core: [[Agent Runtime]], [[Agent Session]], [[SurfaceContextBridge]]
    - Execution & Integration: [[AgentIntegrationService]], [[ToolExecutionAdapter]], [[PlanExecutionService]]
    - Frontend Workspace (`[Verified / Lazy in P01-C -> HIDE behind drawer in P03-A]`): [[Agent Panel]], [[Workspace]], [[Workspace Terminal]], [[ChangeSet]]
    - Reasoning & Memory: [[Planning]], [[Memory]], [[RAG]], [[Chat]]
    - Strategic Transition (`[Proposed: P00]`): [[P00_Product_Transition_Vision]], [[P00_Notion_Reconciliation_Proposal]]

- ## Brain Authority & Maintenance Rules
  - 1. **Source code** is the current implementation truth.
  - 2. **Tests** are behavioral evidence (never fabricate missing test passes).
  - 3. **`docs/brain/`** is durable developer project knowledge and engineering memory.
  - 4. **Status Provenance**: Explicitly tag `Verified`, `Approved`, `Proposed`, `Tentative`, `Historical`, and `Superseded`. Never mark proposed technologies as implemented.
  - 5. **ADRs** store important architectural decisions.
  - 6. **Lessons** store reusable engineering lessons.
  - 7. **Never store** secrets, API keys, passwords, raw terminal logs, full user transcripts, or hidden chain-of-thought in Brain.
