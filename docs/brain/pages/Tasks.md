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

- ## Canonical P00–P12 Transition Roadmap (`[Proposed: 2026-12-14 — Master Implementation Plan]`)
  - [-] **P00 — Architecture, Legacy Reconciliation & Approval Gate**: Product transition, security & frontend/streaming audits (`P00.1`/`P00.2`), `M01–M20` legacy reconciliation (`P00.3`), P00 Finalization amendments (destructive startup DDL, `00000000-...` guest fallback, DB TLS, `public/assets/aistudio/`, dual-cursor streaming, test strengthening plan), `.gitignore` test preservation, canonical `/IMPLEMENTATION_PLAN.md`, and Notion manifest (`[Awaiting User Approval Gate]`).
  - [ ] **P01-A — Security Remediation & Config Provenance (`P01-A-01..06`)**: Client secret removal + `GEMINI_API_KEY` rotation advisory + `public/` asset scan (`A-01`), fail-closed cloud sandbox isolation (`A-02`), JWT/RBAC/OAuth/SSRF (`A-03`), BYOK/AES-256-GCM/RLS + guest UUID `'00000000-...'`/`users.limit(1)` removal (`A-04`), Developer Brain isolation Invariant 17 (`A-05`), and config/`dotenv/config`/DB TLS (`rejectUnauthorized: false` in 8 files)/non-destructive DB lifecycle/`public/assets/aistudio/` cleanup/test tracking review (`A-06`).
  - [ ] **P01-B — Reliability & Persistence Foundation (`P01-B-01..02`)**: Durable canonical sessions/messages/executions/changesets + read-only boot schema readiness check + `PUT /user/state` upsert fix (`B-01`); durable `agent_events` + separate dual-cursor (`textSnapshotSeq` + `lastDurableSeq`) recovery, cross-instance cancellation vs SSE close, minimal checkpoints, bounded loops, and static log removal (`B-02`).
  - [ ] **P01-C — Frontend Engineering Foundation (`P01-C-01..04` — Zero Large UI Redesign)**: Immediate SVG/Mermaid/KaTeX/iframe XSS containment (`C-01`), centralized `apiClient` + server-import removal + unified SSE transport (`C-02`), modular state slices/canonical `sessionId`/terminal clear on switch/`@theme` consolidation (`C-03`), lazy route splits `<= 400 KB` gz budget & perf instrumentation (`C-04`).
  - [ ] **P02 — Agent Intelligence, Universal Tools, Streaming & Basic Verification (`P02-A/B/C/D`)**: Unified Model Gateway + capability/ZDR/budget routing (`P02-A`), official `@modelcontextprotocol/sdk` + real `web_search`/`web_fetch` + minimal Skills Registry (`P02-B`), `BaseStreamEvent v1` Streaming Engine w/ `rAF` batcher, dual-cursor `textSnapshotSeq`/`lastDurableSeq` replay & 8-state cancellation (`P02-C`), and `M09` basic deterministic result verification (`P02-D`).
  - [ ] **P03 — Functional Agent MVP & Chat-First UI/UX (`P03-A/B/C`)**: Chat-First shell + lazy IDE Inspector Drawer (`P03-A`), typed `ContentBlock` Unified Renderer + Shiki Worker + Virtuoso + opaque preview sandbox (`P03-B`), inline tool/approval cards, Python doc/data sandbox, signed Storage artifacts & cited research (`P03-C`).
  - [ ] **P04 — Durable Background Execution & Persistent Workspace (`M16` + `M18`)**: Durable job queue (`pgmq`), workers with leases/idempotency, bounded parallel DAG concurrency, and persistent project workspace FS/snapshots/Git surviving sandbox termination.
  - [ ] **P05 — Advanced Cognitive Intelligence (`M07` + `M08` + `M09`)**: Hybrid lexical + `pgvector` HNSW RAG, N+1 batching, multi-tier Runtime Memory + Memory Inbox + governed `PromotionService` under RLS, accurate tokenizer/compression, and `M09` Critic/Verifier + bounded self-correction.
  - [ ] **P06 — Browser & External Connectors (`M15`)**: Encrypted OAuth connectors (GitHub, Drive, Notion, Gmail) + isolated Playwright browser (strictly API/MCP-first; Full Computer Use stays deferred `DEF-01`).
  - [ ] **P07 — Automation & Autonomous Agents (`M16`)**: Scheduled `pg_cron` workflows, event triggers, proactive tasks, approval escalation, and budget limits.
  - [ ] **P08 — Evaluation Platform & Public Readiness (`M13`)**: Automated golden benchmark platform, small-model harness optimization, multi-tenant quota/billing verification.
  - [ ] **P09–P12 *(Tentative Long-Term Milestones)***: `P09` External Agent Gateway (`M17` `External -> DevGenie`), `P10` Multi-Agent Intelligence (`M10`), `P11` Agent OS Platform (`M19`), `P12` Advanced AI Research & Narrow Fine-Tuning POCs (`M20`).

- ## Immediate Pre-P01 Gate Queue
  - [x] Consolidate P00.1–P00.3 + P00 Finalization amendments (3.1–3.6 & Sec 5 test strengthening) into `/IMPLEMENTATION_PLAN.md`, `docs/LEGACY_ROADMAP_RECONCILIATION.md`, `docs/TECHNICAL_DEBT.md`, & [[P00_Notion_Reconciliation_Proposal]].
  - [x] Narrow `.gitignore` and preserve `src/server/tests/agentActivityPersistence.test.ts` (18 cases) locally *(manual `git push` to `main` after `a91c225` required from user's `.git` clone)*.
  - [ ] Obtain explicit user approval at Section 25 Approval Gate (`ADR-P00-001`..`009`, `P01-A/B/C`, `P00–P12`, `LEG-USR-09` rejections) before starting `P01`.
  - [ ] Apply final canonical Notion governance updates via ChatGPT using [[P00_Notion_Reconciliation_Proposal]].
  - [ ] Configure dedicated test PostgreSQL `DATABASE_URL` (+ `JWT_SECRET`/`ENCRYPTION_MASTER_KEY`/`APP_URL`) before `P01-A-04`/`P01-B` live integration verification.
