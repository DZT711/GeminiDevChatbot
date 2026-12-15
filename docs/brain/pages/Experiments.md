title:: Experiments
type:: [[type/experiment]]

- # Engineering Experiments, Research & POC Backlog

- ## Canonical Reference
  - Full research backlog, hypotheses, and mandatory POC pass criteria (`RES-01`..`RES-08`) live in [`/docs/LEGACY_ROADMAP_RECONCILIATION.md`](../../LEGACY_ROADMAP_RECONCILIATION.md) Section 5 and [`/IMPLEMENTATION_PLAN.md`](../../../IMPLEMENTATION_PLAN.md) Section 21.

- ## Existing Playground Experiments (`[Verified Baseline]`)
  - **Planning Playground View**: Interactive simulation interface (`src/client/components/views/PlanningPlaygroundView.tsx` & `src/agent/playground/`) for testing graph decomposition, validation, step execution, and heuristic plan repair (`localStorage` fixtures; target `P01-C` lazy split).
  - **Cognitive Demo**: In-memory demonstration harness (`src/agent/cognitive-demo/playground.ts`, `docs/demo/COGNITIVE_PLAYGROUND.md`) testing `Reflection` -> `Learning` -> `PromotionService` -> `ContextBuilder`.
  - **Tool Provider Discovery**: Automated reflection harness for native & MCP tool descriptors (`src/agent/tool-discovery/`).

- ## Active & Proposed Research / POC Gates (`RES-01`..`RES-08`)
  - **`RES-01` (`P02-C`/`P03-B` POC Gate)**: `Streamdown` vs memoized `react-markdown` streaming benchmark (`< 16ms` render budget, custom citation/tool block extensibility).
  - **`RES-02` (`P03-B` POC Gate)**: `shiki/core` + `createJavaScriptRegexEngine()` inside lazy Vite Web Worker vs `react-syntax-highlighter`.
  - **`RES-03` (`P02-C`/`P03-A` POC Gate)**: `React Virtuoso` variable-height conversation windowing & auto-follow focus safety.
  - **`RES-04` (`P01-A-02`/`P02-B` POC Gate — `[Blocked: E2B_API_KEY unset]`)**: Cloud Sandbox provider benchmark (`E2B` vs `Daytona` vs `Modal`) behind `SandboxProvider`.
  - **`RES-05` (`P04`/`P10` — Notion Active Experiment)**: `Sub-agent Parallel Task Execution` — hypothesis that concurrent `TaskGraph` DAG step execution cuts completion latency by `> 40%` (bounded single runtime `P04`; multi-agent `P10`).
  - **`RES-06` (`P08`/`P12` Deferred)**: Small-model harness & test-time compute optimization on Golden Task Suite.
  - **`RES-07` (`P12` Deferred)**: GraphRAG / adaptive retrieval leveraging `KnowledgeTypes.relationships`.
  - **`RES-08` (`P12` Explicitly Deferred)**: Narrow module-specific fine-tuning/distillation (blocked until `P05` memory/retrieval/critic and `P08` labeled eval datasets prove net ROI).
