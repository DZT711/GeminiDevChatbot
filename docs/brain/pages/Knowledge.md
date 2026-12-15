title:: Knowledge
type:: [[type/knowledge]]

- # DevGenie Knowledge Vault

- ## Verified Domain Knowledge (`[Verified: 2026-12-14]`)
  - **Tool Protocol**: Tools declare a `ToolDescriptor` with input schemas, permissions, and lifecycle hooks (`src/agent/tools/`). Note: Built-in `PlanExecutionService` tools (`compile_applet`, `lint_applet`, `search_web`) are currently mocked (`[Audited: 2026-12-14]`).
  - **ChangeSet Protocol**: File edits in agent mode are modeled as atomic `ChangeSet` records (`src/agent/changes/ChangeSetTypes.ts`), though server persistence currently relies on an in-memory `Map` and contains host-FS fallback risk (`ChangeSetService.ts`).
  - **Terminal Bridge**: Interactive commands stream stdout/stderr chunks through `ToolExecutionAdapter.ts` (`[Critical Risk: currently executes host processes when E2B_API_KEY is absent or local path given]`).
  - **Math Formatting**: LaTeX mathematical notation is preprocessed by `mathUtils.ts` and typeset via KaTeX (`remark-math` and `rehype-katex`), enabled by default across all views.
  - **Planning Graph**: `src/agent/planner/` decomposes tasks into Directed Task Graphs with cycle/topology validation and heuristic repair (`[Verified Core]`; `PlanningPlaygroundView.tsx` is client-only `localStorage`).

- ## Strategic Transition Knowledge (`[Proposed: P00.3, 2026-12-14 — Pending Approval Gate]`)
  - Canonical Master Implementation Plan: [`/IMPLEMENTATION_PLAN.md`](../../../IMPLEMENTATION_PLAN.md) (`P00–P12`, detailed `P01-A/B/C` tasks).
  - Legacy `M01–M20` Reconciliation, Traceability (`56` items), & Backlogs: [`/docs/LEGACY_ROADMAP_RECONCILIATION.md`](../../LEGACY_ROADMAP_RECONCILIATION.md).
  - See [[P00_Product_Transition_Vision]] and preserved historical audit `docs/P00_PRODUCT_TRANSITION_AUDIT.md`.
