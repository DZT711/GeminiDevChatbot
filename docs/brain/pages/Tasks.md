title:: Tasks
type:: [[type/task]]

- # Engineering Tasks & Canonical Roadmap

- ## Canonical Source of Truth
  - Detailed tasks, 22-field `P01-A/B/C` specifications, `P02–P03` workstreams, and `P00–P12` acceptance gates live in [`/IMPLEMENTATION_PLAN.md`](../../../IMPLEMENTATION_PLAN.md).
  - Legacy `M01–M20` inventory (`56` items, `0` unmapped), Deferred Backlog (`DEF-01`..`08`), and Research Backlog (`RES-01`..`08`) live in [`/docs/LEGACY_ROADMAP_RECONCILIATION.md`](../../LEGACY_ROADMAP_RECONCILIATION.md).

- ## Historical & Foundation Milestones (`[M01–M06 Preserved Historical Baseline]`)
  - [x] **M01**: Core chat, streaming markdown, and session persistence.
  - [x] **M02**: Architectural separation into provider-agnostic core (`src/agent/`).
  - [x] **M03**: Context building, RAG, and knowledge proposal workflow (`[Partially Integrated in DB]`).
  - [x] **M04**: Tool registry, input validator, and unified `ExecutionPipeline`.
  - [x] **M05**: Directed Task Graph planning engine and replanning heuristics (`[Core verified; PlanExecutionService uses mock tools & cross-user key fallback]`).
  - [x] **M06-01 / M06-02 / M06-03**: Shared canonical `AgentSession`, `AgentPanel.tsx`, React 19 state decoupling, KaTeX default rendering (`[tests/m06-* missing on disk; DB persistence Test 7 blocked without DATABASE_URL]`).

- ## Canonical P00–P12 Transition Roadmap (`[Approved: 2026-12-16 — Master Implementation Plan]`)
  - [x] **P00 — Architecture, Legacy Reconciliation & Approval Gate**: Product transition, security & frontend/streaming audits (`P00.1`/`P00.2`), `M01–M20` legacy reconciliation (`P00.3`), P00 Finalization amendments, `.gitignore` + `agentActivityPersistence.test.ts` (18 cases) verified on GitHub `main@7a35938`, canonical `/IMPLEMENTATION_PLAN.md`, and Notion manifest (`[Approved 2026-12-16]`).
  - [-] **P01-A — Security Remediation & Config Provenance (`P01-A-01..06`)**:
    - `P01-A-01` (**Client Secret Removal, Authenticated Validation & Helper Routes & `public/` Prompt Cleanup**): **`[Implemented 2026-12-16 — Pending Independent Review]`** (`SEC-01` sentinel scan + `p01a01SecretIsolation.test.ts` + lint + build pass; owner `GEMINI_API_KEY` rotation advisory retained).
    - `P01-A-02` (`Fail-closed cloud sandbox`), `P01-A-03` (`JWT/RBAC/OAuth/SSRF`), `P01-A-04` (`BYOK/AES-256-GCM/RLS/guest removal`), `P01-A-05` (`Dev Brain Invariant 17`), `P01-A-06` (`non-destructive DB/TLS/config/provenance`): **`[Pending — Awaiting Authorization After P01-A-01 Review]`**.
  - [ ] **P01-B — Reliability & Persistence Foundation (`P01-B-01..02`)**: Durable canonical sessions/messages/executions/changesets + read-only boot schema readiness check + `PUT /user/state` upsert fix (`B-01`); durable `agent_events` + separate dual-cursor (`textSnapshotSeq` + `lastDurableSeq`) recovery, cross-instance cancellation vs SSE close, minimal checkpoints, bounded loops, and static log removal (`B-02`).
  - [ ] **P01-C — Frontend Engineering Foundation (`P01-C-01..04` — Zero Large UI Redesign)**: Immediate SVG/Mermaid/KaTeX/iframe XSS containment (`C-01`), centralized `apiClient` + server-import removal + unified SSE transport (`C-02`), modular state slices/canonical `sessionId`/terminal clear on switch/`@theme` consolidation (`C-03`), lazy route splits `<= 400 KB` gz budget & perf instrumentation (`C-04`).
  - [ ] **P02 — Agent Intelligence, Universal Tools, Streaming & Basic Verification (`P02-A/B/C/D`)**: Unified Model Gateway + capability/ZDR/budget routing (`P02-A`), official `@modelcontextprotocol/sdk` + real `web_search`/`web_fetch` + minimal Skills Registry (`P02-B`), `BaseStreamEvent v1` Streaming Engine w/ `rAF` batcher, dual-cursor `textSnapshotSeq`/`lastDurableSeq` replay & 8-state cancellation (`P02-C`), and `M09` basic deterministic result verification (`P02-D`).
  - [ ] **P03 — Functional Agent MVP & Chat-First UI/UX (`P03-A/B/C`)**: Chat-First shell + lazy IDE Inspector Drawer (`P03-A`), typed `ContentBlock` Unified Renderer + Shiki Worker + Virtuoso + opaque preview sandbox (`P03-B`), inline tool/approval cards, Python doc/data sandbox, signed Storage artifacts & cited research (`P03-C`).
  - [ ] **P04 — Durable Background Execution & Persistent Workspace (`M16` + `M18`)**: Durable job queue (`pgmq`), workers with leases/idempotency, bounded parallel DAG concurrency, and persistent project workspace FS/snapshots/Git surviving sandbox termination.
  - [ ] **P05 — Advanced Cognitive Intelligence (`M07` + `M08` + `M09`)**: Hybrid lexical + `pgvector` HNSW RAG, N+1 batching, multi-tier Runtime Memory + Memory Inbox + governed `PromotionService` under RLS, accurate tokenizer/compression, and `M09` Critic/Verifier + bounded self-correction.
  - [ ] **P06 — Browser & External Connectors (`M15`)**: Encrypted OAuth connectors (GitHub, Drive, Notion, Gmail) + isolated Playwright browser (strictly API/MCP-first; Full Computer Use stays deferred `DEF-01`).
  - [ ] **P07 — Automation & Autonomous Agents (`M16`)**: Scheduled `pg_cron` workflows, event triggers, proactive tasks, approval escalation, and budget limits.
  - [ ] **P08 — Evaluation Platform & Public Readiness (`M13`)**: Automated golden benchmark platform, small-model harness optimization, multi-tenant quota/billing verification.
  - [ ] **P09–P12 *(Approved Strictly as Tentative Long-Term Milestones — Not Immediate Commitments)***: `P09` External Agent Gateway (`M17` `External -> DevGenie`), `P10` Multi-Agent Intelligence (`M10`), `P11` Agent OS Platform (`M19`), `P12` Advanced AI Research & Narrow Fine-Tuning POCs (`M20`).

- ## Immediate Pre-P01-A-02 Gate Queue
  - [x] Consolidate P00.1–P00.3 + P00 Finalization amendments into `/IMPLEMENTATION_PLAN.md`, `docs/LEGACY_ROADMAP_RECONCILIATION.md`, `docs/TECHNICAL_DEBT.md`, & [[P00_Notion_Reconciliation_Proposal]].
  - [x] Verify `src/server/tests/agentActivityPersistence.test.ts` (18 cases) & `.gitignore` preserved on GitHub (`main@7a35938`).
  - [x] Obtain explicit user approval (`2026-12-16`) of `ADR-P00-001`..`009`, `P00–P12` (`P09–P12` tentative), and `P01-A/B/C`.
  - [x] Implement `P01-A-01` & add `src/server/tests/p01a01SecretIsolation.test.ts` *(awaiting independent review before `P01-A-02` authorization)*.
  - [ ] Apply final canonical Notion governance updates via ChatGPT using [[P00_Notion_Reconciliation_Proposal]].
  - [ ] Configure dedicated test PostgreSQL `DATABASE_URL` (+ `JWT_SECRET`/`ENCRYPTION_MASTER_KEY`/`APP_URL`) before `P01-A-04`/`P01-B` live integration verification.
