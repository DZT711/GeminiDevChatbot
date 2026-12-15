title:: Memory
type:: [[type/memory]]

- # Durable Project Memory: DevGenie

- ## Core Architectural Axioms
  - **Identity**: Project is named `DevGenie`; Brain is named `DevGenie Brain`.
  - **Truth Hierarchy**: Source code is implementation truth; tests are behavioral evidence; `docs/brain/` is durable project memory.
  - **Vendor Isolation**: `src/agent/` must remain 100% provider-agnostic. No vendor SDK imports permitted in core.
  - **Single Execution Authority**: Exactly one canonical `AgentSession` and one `AgentRuntime` per execution thread.

- ## Non-Negotiable Boundaries
  - `Planner` NEVER executes tools; it produces task graphs.
  - `Runtime` is the SOLE execution orchestrator.
  - `Tool Registry` NEVER executes tools; it stores definitions.
  - `ExecutionPipeline` is the STRICT tool execution boundary.
  - `Retriever` does not generate embeddings; it delegates to external providers.
  - `Memory` does not perform vector retrieval.
  - `ContextBuilder` does not invoke LLMs directly.
  - `Reflection` is a passive telemetry observer.
  - `Learning` never directly mutates durable storage without review.
  - `MCP` serves strictly as a `ToolProvider` implementation.
  - `Developer Brain` (`docs/brain/`, Notion) NEVER reads/writes user runtime chat state or Activity Logs (`[Approved P00]`).

- ## Critical Failure-Avoidance Rules
  - **React 19 Pure State Updaters**: Never trigger cross-component state updates (e.g. `ChatProvider.setState`) inside another component's render phase or `setState` callback. Schedule asynchronously via `setTimeout(..., 0)`.
  - **Unified Plugin Typing**: Type plugin arrays passed to `ReactMarkdown` with `PluggableList` from `unified`.
  - **Server-Side API Proxying (`[Remediation Open in vite.config.ts & geminiService.ts]`)**: Never inject `GEMINI_API_KEY` into Vite `define` or instantiate `GoogleGenAI` in client code. Proxy all LLM calls through `/api/*`.
  - **Zero Host RCE Fallbacks (`[Critical Remediation P01]`)**: Never execute agent commands, Python/JS scripts, or `ChangeSet` mutations on the application host (`child_process`, `os.tmpdir()`). Always route via isolated Cloud Sandboxes.
  - **Always Stream**: Use streaming responses (`generateContentStream` / provider equivalents) for conversational generation and log `usageMetadata`.
  - **Atomic File Changes**: All edits in agent mode must generate reviewable `ChangeSet` diffs before committing to sandbox/ephemeral workspace storage.
  - **No Secrets in Brain**: Never store API keys, passwords, bearer tokens, raw terminal dumps, full user transcripts, or chain-of-thought in `docs/brain/`.
  - **Untrusted Model Output Containment (`[P00.2 / P01-C-01]`)**: Treat all model-generated SVG/HTML/Mermaid/KaTeX as untrusted; use DOMPurify, `trust: false`, `securityLevel: 'strict'`, and cross-origin opaque iframes (`sandbox="allow-scripts"`).
  - **Canonical Plan Authority**: Consult [`/IMPLEMENTATION_PLAN.md`](../../../IMPLEMENTATION_PLAN.md) before modifying code or starting any milestone task.
  - **Auto-Use Verified Skills**: Consult [[Skills_Auto_Use_Guide]] before UI/React (`vercel-react-best-practices`), Supabase/RLS (`supabase-postgres-best-practices`), Security (`security-audit`), MCP (`mcp-builder`), Artifacts (`pdf`/`docx`), or Test (`vitest`/`webapp-testing`) tasks.
