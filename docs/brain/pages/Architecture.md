title:: Architecture
type:: [[type/knowledge]]

- # DevGenie Architecture Overview

- ## Architectural Topology
  - **Client Surface (`[Verified Current -> Target: P01-C Modular Foundation -> P03-A/B Chat-First + Safe ContentBlock Renderer]`)**:
    - [[Chat]]: Conversational interface (`src/client/components/ChatWindow.tsx`, `1,413` LOC; `ChatMessage.tsx` unmemoized, recomputes markdown AST per chunk) -> Target: primary Chat-First surface with `React Virtuoso` + safe `ContentBlock` renderer (`P03-A/B`).
    - [[Workspace]] (`[Target: LAZY in P01-C -> HIDE behind drawer in P03-A]`): Project workspace view, code editor, and file explorer (`src/client/components/WorkspaceTab.tsx`, `1,022` LOC; imports server types; bundles `@codesandbox/sandpack-react` eagerly).
    - [[Agent Panel]] (`[Target: DECOMPOSE -> Unified Stream Reducer + Activity Drawer]`): Workspace agent chat & execution viewer (`src/client/components/workspace/AgentPanel.tsx`, `3,529` LOC; separate SSE/session subscriber).
    - [[Workspace Terminal]] (`[Target: HIDE/EXTEND as Bounded Sandbox Log Stream]`): Interactive terminal (`src/client/components/workspace/WorkspaceTerminal.tsx`, `1,643` LOC; un-windowed logs + manual `\n\n` SSE parser).
    - **Verified Client Coupling & Security Gaps (`[P00.2]`)**: Client imports `GoalPlanningService` from `src/server/` (`useChatSessions.ts:13`), passes ~100 untyped `props: any` (`DevEngine.tsx:1245`), uses 6+ fragmented stream consumers (2 passing `?token=` in `EventSource` URLs), runs `PUT /api/user/state` debounced on every stream token (`UserController.ts:136` wipe risk), and contains SVG `dangerouslySetInnerHTML` XSS (`CodePreview.tsx:242`) + KaTeX `trust: true` (`:262`).
  - **Context & Session Layer**:
    - [[Agent Session]]: Canonical thread state coordinating status, metadata, and handoffs (`src/agent/session/AgentSession.ts`).
    - [[SurfaceContextBridge]]: Bridges context between Chat and Workspace surfaces (`src/agent/session/SurfaceContextBridge.ts`).
    - [[AgentSessionService]]: Server service dispatching SSE events (`src/server/services/session/AgentSessionService.ts`) — `[Target: REFACTOR to DB-backed durable session + BaseStreamEvent v1 replayable agent_events log]`.
  - **Orchestration & Execution**:
    - [[Agent Runtime]]: Single authoritative execution orchestrator (`src/agent/runtime/AgentRuntime.ts`).
    - [[AgentIntegrationService]]: Server orchestrator running multi-turn LLM loops (`src/server/services/agentIntegration/AgentIntegrationService.ts`).
    - [[ToolExecutionAdapter]]: Adapts workspace tools for runtime execution (`src/server/services/agentIntegration/execution/ToolExecutionAdapter.ts`) — `[Target: REPLACE host fallbacks with strict Cloud Sandbox adapter]`.
    - [[PlanExecutionService]]: Executes validated Directed Task Graphs (`src/server/services/agentIntegration/planning/PlanExecutionService.ts`).
  - **Planning & Cognitive Layer**:
    - [[Planning]]: Directed Task Graph decomposition, validation, and repair (`src/agent/planner/`).
    - [[Memory]]: Contextual memory management (`src/agent/memory/`) — `[Verified: InMemoryMemoryProvider only; Target: Extend with Drizzle/pgvector Runtime Memory]`.
    - [[RAG]]: Semantic vector retrieval and knowledge nodes (`src/agent/retrieval/`, `src/server/controllers/KnowledgeController.ts`).

- ## Non-Negotiable Architecture Invariants
  - 1. **`src/agent/` must remain vendor/provider agnostic**: Zero direct imports of `@google/genai`, `openai`, or any vendor SDK in core. (`[Verified: 0 imports in src/agent/]`)
  - 2. **Planner never executes tools**: Planner only constructs, validates, and repairs task graphs.
  - 3. **Runtime is the execution orchestrator**: All task executions are governed exclusively through `AgentRuntime`.
  - 4. **Tool Registry never executes tools**: Registry only stores descriptors, permissions, and metadata.
  - 5. **ExecutionPipeline is the tool execution boundary**: All invocations must pass through input validation, permissions, hooks, and normalization.
  - 6. **Retriever does not generate embeddings**: Embedding generation is delegated to external providers.
  - 7. **Memory does not perform vector retrieval**: Working memory is segregated from semantic vector indexing.
  - 8. **ContextBuilder does not call the LLM directly**: Context builder constructs structured prompts; model invocation is done externally.
  - 9. **Reflection is a passive observer only**: It inspects telemetry and execution records without mutating active state.
  - 10. **Learning does not directly mutate durable Knowledge or Memory**: Generates proposed candidates requiring review or validation.
  - 11. **Tool Discovery never executes tools**: Discovery identifies available schemas; execution stays in the pipeline.
  - 12. **Execution never performs discovery**: Execution receives concrete tool descriptors.
  - 13. **MCP is only a ToolProvider implementation**: Model Context Protocol serves strictly as a tool adapter.
  - 14. **Checkpoints must be safe before mutation**: State must be captured before destructive operations.
  - 15. **Preserve feature flags and rollback mechanisms**: Legacy execution branches remain accessible for safety.
  - 16. **No second execution authority**: One canonical `AgentSession` and `AgentRuntime` per interaction thread.
  - 17. **Strict Developer Brain vs. User Runtime Memory Boundary (`[Proposed P00 Requirement — Active Violation Verified in Runtime]`)**: Developer Brain (`docs/brain/`, Notion) must never be injected into end-user chat runtime prompts, and end-user conversations/tool runs must never be written to Developer Activity Logs or Notion.
