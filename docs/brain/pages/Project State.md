title:: Project State
type:: [[type/project]]
last-updated:: 2026-12-17

- # Project State: DevGenie

- ## Audit Provenance & Environment (`[VERIFIED / BLOCKED: 2026-12-17]`)
  - **Independently Reviewed Canonical Baselines**: `https://github.com/DZT711/GeminiDevChatbot` (`main` @ `7a35938d511ef37a410a8b8bd2724c93c8ce8954` P00 Finalization; **`d0a438743092be044285e7a4cf44dbfbd112279f` `P01-A-01` ACCEPTED** via hosted CI run `49842962887`).
  - **Snapshot Classification**: Exported workspace without `.git/` (`HAS_DOT_GIT=false`; `/usr/bin/git` present without repo metadata or tokens; Node `v22.24.0`, npm `10.9.9`). Hosted `P01-A-02` GitHub Actions CI verification is **`PENDING PUSH / NOT EXECUTED`**.
  - **P01-A-02 Implementation Summary (`[Verified Locally: 2026-12-17 — Pending Independent Source Review & Hosted CI]`)**:
    - **Vendor-Agnostic Contract (`SandboxContract.ts`)**: `src/agent/workspace/` defines abstract `SandboxProvider`, `SandboxHandle`, `SandboxCapabilities`, and `SandboxError` with `0` vendor SDKs and `0` host `fs`/`child_process` imports.
    - **Fail-Closed Cloud Sandbox & Policy (`sandboxConfig.ts`, `workspacePolicy.ts`, `activeCommandRegistry.ts`, `E2BWorkspace.ts`, `E2BWorkspaceProvider.ts`, `WorkspaceService.ts`, `ChangeSetService.ts`)**: Removed all host `os.tmpdir()`, `child_process`, `isLocalPath()`, and host `fs.*` fallback paths; fails closed with `EXECUTION_DISABLED` / `SANDBOX_UNAVAILABLE` when `USE_EXECUTION_TOOLS=false` or `E2B_API_KEY` is unset; validates `workspaceId`, root-bounds/symlink checks, and output/secret redaction (`[REDACTED_SECRET]`).
    - **Controllers, Bridges & Header Spoofing Cleanup (`WorkspaceController.ts`, `ChatController.ts`, `AgentSessionController.ts`, `ToolExecutionAdapter.ts`, `ExecutionIntegrationService.ts`, `AgentIntegrationService.ts`, `PlanExecutionService.ts`)**: Eliminated `ce.judge0.com` RCE fallbacks and spoofable `x-workspace-user-id`/`x-session-user-id` fallback headers in `WorkspaceController` and `AgentSessionController`; `ToolExecutionAdapter` routes exclusively via `WorkspaceService`.
    - **Frontend Truthfulness & Build Hardening (`agentErrorDiagnostics.ts`, `workspaceService.ts`, `CodePreview.tsx`, `WorkspaceTerminal.tsx`, `WorkspaceTab.tsx`, `verify-build-security.mjs`)**: Propagates structured sandbox errors honestly (no fake `'READY'`/`'Default Workspace'` fallbacks), replaces `?token=` `EventSource` in `workspaceService.ts` with Bearer `apiClient.stream()`, and bans `E2B_API_KEY`/`SANDBOX_PROVIDER` markers from browser bundles.
    - **Owner-Approved Future Roadmap Amendments Reconciled (NOT Implemented in P01-A-02)**: CAG & KAG (`P05`), Advanced Agent Security (`P01-A`/`P06`/`P08`), Dynamic Tool Intelligence (`P02-B`/`P04`), Context Engineering (`P05`), Durable Execution & Side-Effect Reconciliation (`P04`), Agent Evaluation & Observability (`P08`), and Fast Mode & Adaptive Latency Optimization (`P02-A`/`P02-C`/`P08`).

- ## Milestone Trajectory
  - **Historical / Implemented Foundation (`[Verified]`)**: **M01–M06** (`tests/m06-*` missing on disk; `agentActivityPersistence.test.ts` preserved 100% untouched, Test 7 fails unmasked without `DATABASE_URL`).
  - **P00 (`[Approved: 2026-12-16]`)**: `ADR-P00-001`..`009`, `P00–P12` roadmap (`P09–P12` tentative), `P01-A/B/C` plan, and reconciliation (`56` items) approved.
  - **P01-A-01 (`[ACCEPTED: 2026-12-17 — Commit d0a43874 / CI Run 49842962887]`)**: Client secret removal, `RC-01..RC-09`, `FINAL-01..08`, and CI baseline accepted.
  - **P01-A-02 (`[IMPLEMENTED LOCALLY: 2026-12-17 — Pending Independent Source Review & Hosted CI; P01-A-03+ Paused]`)**: Fail-closed cloud sandbox execution & host FS isolation implemented; `P01-A-03..06`, `P01-B-01..02`, and `P01-C-01..04` remain paused until independent review & explicit user authorization.

- ## Revalidated Security & Reliability Risks (`[VERIFIED: 2026-12-17]`)
  - **Accepted `P01-A-01` / `TD-07`**: Client secrets/bundle sanitization accepted (`d0a43874`); `npm audit` baseline is `32` advisories (`4` critical, `11` high, `12` moderate, `5` low tracked as non-blocking CI telemetry).
  - **Mitigated Locally `P01-A-02` / `TD-08` (Pending Review & Hosted CI)**: Host RCE / FS / Judge0 fallbacks eliminated; `WorkspaceService` ownership maps stay in-memory until `P01-B-01`, `E2BWorkspaceProvider` is single initial POC provider behind `SandboxProvider`, and live E2B POC remains unverified while `E2B_API_KEY=false`.
  - **Remaining Open Critical Risks (`[STILL UNRESOLVED — Scheduled in P01-A-03..P01-C]`)**:
    - Centralized JWT/RBAC, open `/api/proxy` SSRF, unauth model/workspace/SSE routes, remaining `?token=` SSE URLs, missing OAuth `state`/PKCE (`P01-A-03`, `P01-C-02`, `TD-09`).
    - Cross-tenant key fallbacks (`utils.ts`, `PlanExecutionService`), CBC encryption, shared guest UUID `'00000000-...'` + `users.limit(1)`, weak RLS (`P01-A-04`, `TD-09`, `TD-18`).
    - Developer Notion Brain active in runtime (`P01-A-05`, `TD-10`).
    - Destructive startup DDL (`db/index.ts`, `run-sql-migration.ts:13`), 8-file `rejectUnauthorized: false` TLS (`P01-A-06`, `TD-17`, `TD-19`).
    - Client XSS (`CodePreview.tsx` SVG `dangerouslySetInnerHTML`, Mermaid non-strict, KaTeX `trust: true`, `allow-same-origin` iframe) (`P01-C-01`, `TD-12`).
    - Process-local `Map` state, `PUT /user/state` wipe, unbounded logs, dual-cursor SSE recovery (`P01-B-01/02`, `TD-01`, `TD-02`, `TD-13`, `TD-20`).

- ## Verification Status (`[VERIFIED: 2026-12-17 — Separated Suites]`)
  - **`npm run typecheck` / `npm run lint` (`tsc --noEmit`)**: **PASS** (`0` errors).
  - **`npm run test:unit` (`src/server/tests/p01a01Unit.test.ts`)**: **PASS (`11/11`)**.
  - **`npm run test:security` (`src/server/tests/p01a01SecretIsolation.test.ts`)**: **PASS (`17/17`)**.
  - **`npm run test:sandbox-security` (`src/server/tests/p01a02SandboxIsolation.test.ts` — `SEC-02`)**: **PASS (`17/17` across Categories A–I; `USE_EXECUTION_TOOLS=false`, mocked E2B)**.
  - **`npm run clean && npm run build` (synthetic sentinel `GEMINI_API_KEY`) + `npm run test:build-security -- --require-sentinels`**: **PASS** (`123` `dist/` files + `server-build/server.cjs` + `server-build/server.cjs.map` + `api/index.js`: `0` leaks, `0` `E2B_API_KEY`/`SANDBOX_PROVIDER` markers, `0` server bundles/prompts).
  - **`npm run verify:bundle`**: **PASS** — Entry JS `3,269.82 KB` raw / `997.58 KB` gz; Transitive Startup JS (`1` file) `3,269.82 KB` raw / `997.58 KB` gz; Initial CSS (`1` file) `239.04 KB` raw / `33.40 KB` gz; Total Browser JS (`61` files) `6,550.25 KB` raw / `1,893.54 KB` gz; `server-build/server.cjs` `870.10 KB` raw / `164.52 KB` gz (`server-build/server.cjs.map` `1,509.17 KB` raw); `api/index.js` `858.61 KB` raw / `162.96 KB` gz. *(Target `<= 400 KB` gz awaits `P01-C-04`.)*
  - **`npm run verify:ci`**: **PASS** (full cross-platform equivalent of GitHub Actions verification).
  - **Hosted `P01-A-02` GitHub Actions CI**: **`PENDING PUSH / NOT EXECUTED`** (`HAS_DOT_GIT=false`; prior `P01-A-01` run `49842962887` passed on `d0a43874`).
  - **`src/server/tests/agentActivityPersistence.test.ts`**: **100% untouched** (`PARTIAL FAIL` — Tests 1–6 pass; Test 7 fails unmasked without `DATABASE_URL`).
  - **Blocked**: Live PostgreSQL verification (`DATABASE_URL` unset) and live E2B sandbox smoke test (`E2B_API_KEY` unset).

