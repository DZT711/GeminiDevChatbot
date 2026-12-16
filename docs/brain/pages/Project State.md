title:: Project State
type:: [[type/project]]
last-updated:: 2026-12-16

- # Project State: DevGenie

- ## Audit Provenance & Environment (`[VERIFIED / BLOCKED: 2026-12-16]`)
  - **Independently Reviewed Canonical Baseline**: `https://github.com/DZT711/GeminiDevChatbot` (`main` @ `7a35938d511ef37a410a8b8bd2724c93c8ce8954`, `chore: update gitignore and documentation for project baseline`, advancing from `a91c225918c3c0e2d694398a0f098caa4d0f0a6c`). ChatGPT independently verified that final P00 docs, `.gitignore`, and all 18 cases of `src/server/tests/agentActivityPersistence.test.ts` are preserved on GitHub.
  - **Snapshot Classification**: Workspace remains an exported snapshot without `.git/` (`HAS_DOT_GIT=false`; `/usr/bin/git` exists without repo metadata or `GITHUB_TOKEN`/`GH_TOKEN`), `AGENTS.md` / `GEMINI.md`, and `tests/m06-*`.
  - **P01-A-01 Local Implementation Edits (`[Verified: 2026-12-16 — Pending Independent Review]`)**:
    - Removed `GEMINI_API_KEY` Vite `define` injection (`vite.config.ts`).
    - Removed all browser `@google/genai` imports, `getAI()`, `aiInstance`, `process.env.GEMINI_API_KEY` reads, and dead SDK blocks (`src/client/services/geminiService.ts`, `src/client/pages/DevEngine.tsx`, `src/client/services/types.ts`).
    - Added authenticated server endpoints `POST /api/keys/validate` and `/api/ai/{enhance-prompt,autocomplete,create-skill,generate-image,generate-video}` enforcing Bearer JWT + caller ownership (`src/server/controllers/KeyAndAiHelperController.ts`, mounted in `src/server/api.ts`).
    - Relocated `public/assets/aistudio/Paste_*` prompt artifacts out of `public/` into `docs/archive/aistudio/` so Vite `dist/` contains zero internal prompt dumps (`public/` holds `favicon.svg` only).
    - Added focused `P01-A-01` regression suite (`src/server/tests/p01a01SecretIsolation.test.ts`).

- ## Milestone Trajectory
  - **Historical / Implemented Foundation (`[Verified / Historical Codebase Inspection]`)**:
    - **M01–M06**: Core chat, provider-agnostic `src/agent/` core (`0` vendor SDKs), RAG/knowledge stubs, `ExecutionPipeline`, DAG `Planner`, and canonical `AgentSession` / `AgentPanel` (`tests/m06-*` missing on disk; `agentActivityPersistence.test.ts` preserved verbatim, Test 7 blocked without `DATABASE_URL`).
  - **P00 — Architecture, Legacy Reconciliation & Finalization (`[Approved: 2026-12-16]`)**:
    - User formally approved `ADR-P00-001`..`ADR-P00-009` (with review amendments), `P00–P12` roadmap (`P09–P12` strictly tentative long-term milestones), `P01-A/B/C` plan, legacy reconciliation (`56` items), and security remediation scope.
  - **P01 (`[Active: P01-A-01 Implemented Pending Review — P01-A-02+ Not Yet Authorized]`)**:
    - **`P01-A-01`**: Implemented & verified locally; awaiting independent review gate.
    - **`P01-A-02`..`P01-A-06`**, **`P01-B-01..02`**, **`P01-C-01..04`**: Approved in roadmap, **not started / not authorized for code edits yet**.

- ## Revalidated Security & Reliability Risks (`[VERIFIED: 2026-12-16]`)
  - **Client Secret Exposure (`P01-A-01` / `TD-07`)**: **Remediated in current source/build (`[Pending Review]`)** — `0` `@google/genai`, `0` `GEMINI_API_KEY`, `0` sentinel secret hits, `0` `Paste_*` artifacts across `dist/`, `api/index.js`, and `public/`. **Rotation advisory remains open** for any `GEMINI_API_KEY` exposed in prior public deployments.
  - **Remaining Open Critical Risks (`[STILL UNRESOLVED — Scheduled in P01-A-02..P01-C]`)**:
    - Host RCE / FS / Judge0 fallback (`P01-A-02`, `TD-08`).
    - Spoofable headers, open `/api/proxy` SSRF, unauth model/workspace/SSE routes, `?token=` SSE URLs, missing OAuth `state`/PKCE (`P01-A-03`, `P01-C-02`, `TD-09`).
    - Cross-tenant key fallbacks (`utils.ts`, `PlanExecutionService`), CBC encryption, shared guest UUID `'00000000-...'` + `users.limit(1)`, weak RLS (`P01-A-04`, `TD-09`, `TD-18`).
    - Developer Notion Brain active in runtime (`P01-A-05`, `TD-10`).
    - Destructive startup DDL (`db/index.ts`, `run-sql-migration.ts:13`), 8-file `rejectUnauthorized: false` TLS (`P01-A-06`, `TD-17`, `TD-19`).
    - Client XSS (`CodePreview.tsx` SVG `dangerouslySetInnerHTML`, Mermaid non-strict, KaTeX `trust: true`, `allow-same-origin` iframe) (`P01-C-01`, `TD-12`).
    - Process-local `Map` state, `PUT /user/state` wipe, unbounded logs, unguarded SSE replay cursors (`P01-B-01/02`, `TD-01`, `TD-02`, `TD-13`, `TD-20`).

- ## Verification Status (`[VERIFIED: 2026-12-16]`)
  - **`npm run lint` (`tsc --noEmit`)**: **PASS** (0 errors).
  - **`npm run build` (`vite build && esbuild`)**: **PASS** (`dist/index.html`, initial JS entry `index-wDD3RW0X.js` **`3,339.3 KB` raw / `1,022.1 KB` gz** — down from `3,571.5 KB` raw / `1,062.7 KB` gz; initial CSS `244.5 KB` raw / `35.3 KB` gz; total `dist/assets/` JS `6,698.5 KB` raw / `1,944.3 KB` gz across 121 assets; `dist/server.cjs`; `api/index.js` `835,622` bytes). *Target `<= 400 KB` gz entry awaits `P01-C-04` lazy splitting.*
  - **Sentinel Build & Bundle Scan (`SEC-01`)**: **PASS** (`GEMINI_API_KEY="SENTINEL_..." npx vite build`: `0` sentinel hits, `0` `@google/genai`, `0` `GEMINI_API_KEY`, `0` `Paste_*`, `0` key pattern matches across `dist/` [125 files], sentinel output [123 files], `api/index.js`, and `public/` [`public/favicon.svg` only]).
  - **`npx tsx src/server/tests/p01a01SecretIsolation.test.ts`**: **PASS** (all 8 test groups passed).
  - **`npx tsx src/server/tests/agentActivityPersistence.test.ts`**: **PARTIAL FAIL (exit 1, unmodified baseline)** — Tests 1–6 pass via in-memory fallback; **Test 7 FAILS at `:188`** (`DATABASE_URL` unset).
  - **Blocked**: Live PostgreSQL verification (`DATABASE_URL` unset) and E2B sandbox smoke test (`E2B_API_KEY` unset).

