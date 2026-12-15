title:: P00_Product_Transition_Vision
type:: [[type/knowledge]]
status:: #proposed
verified-date:: 2026-12-14
supersedes:: IDE-first workspace framing (historical M06-M20 vision)

- # P00 Product Transition Vision & Strategy

- ## 1. Universal Personal Cloud AI Agent Vision (`[Proposed Direction]`)
  - Transition DevGenie from an IDE-centric AI Coding Workspace into a **Universal Personal Cloud AI Agent** capable of completing real-world knowledge, automation, data, document, and software tasks in a chat-driven experience.
  - Coding, terminal execution, filesystem manipulation, Git operations, and ephemeral workspaces remain **preserved internal agent capabilities** invoked when task context requires them rather than dominating the primary UI.

- ## 2. Personal-First, Public-Ready Strategy (`[Proposed Direction]`)
  - **Personal-First**: Deliver immediate daily-driver utility using free-tier cloud resources and personal BYOK keys without premature infrastructure overhead.
  - **Public-Ready**: Enforce multi-tenant database ownership (`userId` + PostgreSQL RLS), per-user encrypted BYOK isolation, fail-closed sandbox isolation, SSRF protection, and zero cross-user data leakage starting in `P01-A`.

- ## 3. Cloud-First & Chat-First Architecture (`[Proposed]`)
  - **P01 Focus (Zero Large UI Redesign)**: Prioritize Security Remediation (`P01-A`) and Reliability Foundation (`P01-B`) before UI restructuring, introducing only minimal UI edits required for security/reliability.
  - **P03 Chat-First Shell**: `ChatWindow.tsx` becomes the universal entry surface with inline task inspection, tool results, approval requests, and artifact previews/downloads, demoting `WorkspaceTab.tsx`, `CodeEditor.tsx`, and `WorkspaceTerminal.tsx` to `HIDE` behind a drawer/inspector toggle.
  - **Cloud-First Execution**: Durable state lives in Supabase PostgreSQL (and Storage when needed in `P03+`); untrusted code/command execution runs fail-closed inside isolated external cloud sandboxes (initial POC: `E2B`, evaluating alternatives behind a clean sandbox abstraction), never on the host container.

- ## 4. Model-Agnostic & Free-First Principles (`[Proposed]`)
  - Preserve `src/agent/` vendor-agnostic contract (`[Verified: 0 vendor imports]`).
  - Deliver unified native & OpenAI-compatible tool-calling, capability registry, budget tracking, controlled fallback, and `usageMetadata` logging in `P02` across free-first and BYOK providers.
  - **Privacy & ZDR Honesty**: Paid APIs and BYOK disable training on eligible providers (e.g., Gemini Paid excludes training), **but do not automatically guarantee Zero Data Retention (`ZDR`)**. Privacy-aware routing must check verified provider policies and account configuration (e.g., OpenRouter ZDR routing) and never silently leak private data or retry non-idempotent external actions on LLM error.
  - **Honest Capability Boundary**: Harness engineering improves task reliability on smaller/free models, but cannot guarantee full compensation for fundamental model reasoning limits.

- ## 5. Existing Agent Harness Preservation Strategy (`[Proposed]`)
  - Preserve and reuse M01–M06 core: `AgentRuntime`, `AgentSession`, `SurfaceContextBridge`, `ExecutionPipeline`, `ToolRegistry`, `PermissionValidator`, `InputValidator`, `ResultNormalizer`, `Planner` (Directed Task Graphs), and `ChangeSetTypes`.
  - Remediate surrounding server adapters (`AgentSessionService`, `ToolExecutionAdapter`, `ChangeSetService`, `PlanExecutionService`) without rewriting `src/agent/`.

- ## 6. Coding Workspace Transition Strategy (`[Proposed]`)
  - `WorkspaceTab.tsx`, `CodeEditor.tsx`, and `WorkspaceTerminal.tsx` remain accessible during `P01`–`P02` and transition to `HIDE` behind the Chat-First inspector drawer in `P03`.
  - Internal workspace filesystem/Git/terminal tools must run fail-closed inside ephemeral isolated cloud sandboxes rather than host `os.tmpdir()` or `child_process`.

- ## 7. Separation Between Developer Brain and Runtime Memory (`[Proposed Mandatory Invariant 17]`)
  - **Developer Brain (`docs/brain/` + Notion DevGenie Brain)**: Strictly for DevGenie developers & coding agents working on the repository.
  - **User Runtime Memory (Supabase Postgres + `pgvector`)**: Strictly for end-user preferences, semantic knowledge, summaries, and execution experiences scoped by `userId` + RLS.
  - **Note (`[Verified Violation]`)**: `AgentFeatureFlags.USE_NOTION_BRAIN_LEARNING` is still `true` in current source (`AgentIntegrationService.ts:314-321`, `ExecutionIntegrationService.ts:43-49`) and will be strictly isolated in `P01-A-05`.

- ## 8. Product Capability Priorities (`[Proposed — Canonical P00–P12 Master Plan Order]`)
  - **P01 (`P01-A` / `P01-B` / `P01-C`)**: Security Remediation (incl. Config/Provenance Review), Reliability Foundation & Frontend Engineering Foundation (no visual redesign in P01).
  - **P02 (`P02-A/B/C/D`)**: Model Gateway, Universal Tools (MCP + Web + Minimal Skills), **Advanced Unified Streaming Engine** (`BaseStreamEvent v1`), and Basic Result Verification (`M09` deterministic anti-fabricated-success).
  - **P03 (`P03-A/B/C`)**: **Chat-First UI/UX Upgrade**, **Safe Unified Content Renderer**, and **Functional Agent MVP & Artifacts**.
  - **P04–P08**: Durable Background Execution & Persistent Workspace (`P04`, `M16`+`M18`), Hybrid RAG / Memory / Critic & Verifier (`P05`, `M07`+`M08`+`M09`), Browser & OAuth Connectors (`P06`), Automation & Autonomy (`P07`), Eval Platform & Small-Model Public Readiness (`P08`).
  - **P09–P12 *(Tentative Long-Term Horizon)***: External Agent Gateway (`P09`, `M17`), Multi-Agent Intelligence (`P10`, `M10`), Agent OS Platform (`P11`, `M19`), & Research / Fine-Tuning POCs (`P12`, `M20`).

- ## 9. Canonical Master Implementation Plan (`[Active Approval Gate]`)
  - Single canonical authority: [`/IMPLEMENTATION_PLAN.md`](../../../IMPLEMENTATION_PLAN.md).
  - Legacy `M01–M20` traceability & backlogs: [`/docs/LEGACY_ROADMAP_RECONCILIATION.md`](../../LEGACY_ROADMAP_RECONCILIATION.md) (`56` items, `0` unmapped).
