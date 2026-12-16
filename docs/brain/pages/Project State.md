title:: Project State
type:: [[type/project]]
last-updated:: 2026-12-16

- # Project State: DevGenie

- ## Audit Provenance & Environment (`[VERIFIED / BLOCKED: 2026-12-16]`)
  - **Independently Reviewed Canonical Baselines**: `https://github.com/DZT711/GeminiDevChatbot` (`main` @ `7a35938d511ef37a410a8b8bd2724c93c8ce8954` P00 Finalization; `9fab9828cd01f374df238d14f406caf0d77da870` `P01-A-01` candidate reviewed with `RC-01..RC-09`). Notion workspace sync (`3e9fb68a9070803cb5a2ebfcf5d67f0d`, `P01-A-01` task `438fb68a907081e9b4fbcab94d955655`) already completed by ChatGPT.
  - **Snapshot Classification**: Exported workspace without `.git/` (`HAS_DOT_GIT=false`; `/usr/bin/git` present without repo metadata or tokens). Hosted GitHub Actions CI is **`PENDING PUSH / NOT EXECUTED`**.
  - **P01-A-01 Review Corrections (`RC-01`..`RC-09`) & CI Bootstrap (`[Verified: 2026-12-16 — Pending Independent Re-Review]`)**:
    - **`RC-01` (SSRF & Reference Isolation)**: Exact origin check `https://generativelanguage.googleapis.com` in `googleEndpointGuard.ts` + `LLMService.getClient` + `KeyAndAiHelperController`; rejects cross-tenant `keyId` (`404`), provider mismatch (`400`), stored untrusted `baseUrl` (`400`), & ambiguous `key`+`keyId` (`400`); client prefers `keyId`.
    - **`RC-02` (Fail-Closed Auth)**: `jwtConfig.ts` enforces strict HS256 JWT secret (`503` if missing/insecure), rejects bad/expired/query `?token=` (`401`) and `GUEST` tokens (`403`); hardened `utils.ts` production fallback.
    - **`RC-03` (Shared Key Governance & Caps)**: `ALLOW_SHARED_SERVER_GEMINI_KEY === 'true'` + `role === 'ADMIN'` + `!isGuest`; zero fallback on `db_error` (`503`) / `decrypt_error` (`422`); per-user concurrency limiter (`429`) & `30s` timeout (`504`).
    - **`RC-04` (Validation Classification)**: `/api/keys/validate` returns `status: 'VALID' | 'INVALID' | 'UNVERIFIED'` + `reasonCode`; HTTP `500`/timeout/network/rate-limit/empty map to `UNVERIFIED` (`valid: false`); `PROBE_VERIFIED` separates `discoveredModels: []` from `suggestedModels`.
    - **`RC-05` & Sec 14.3 (Honest Media & Redaction)**: `/api/ai/generate-image` validates `image/png|jpeg|webp`, base64, and `1..10MB` size (`502` otherwise); `/api/ai/generate-video` returns `501 DEFERRED` (`supported: false`); removed `ElephantsDream.mp4` fallback & fake progress loop in `useChatSessions.ts`/`ChatWindow.tsx`; bounded secret/Bearer/query redaction.
    - **`RC-06` (Safe Retries)**: `apiClient.ts` restricts auto-retry to `GET`/`HEAD`/`OPTIONS` or explicit `{ retry: true, idempotencyKey }`.
    - **`RC-07` & `RC-08` (Build Separation & Boot Purity)**: Server bundle built to `server-build/server.cjs` (+ `.map`); `start` runs `node server-build/server.cjs`; `server.ts` blocks `/server.cjs*`, `/server-build/*`, `/.env*` (`404`, `dotfiles: 'deny'`); controller avoids eager `db/index.ts`/`di.ts` imports.
    - **`RC-09` (CI Bootstrap)**: Added `/.github/workflows/ci.yml` (Node 22 LTS, SHA-pinned Checkout/Setup-Node, `permissions: contents: read`, `npm ci`, `typecheck`, `test:unit`, `test:security`, sentinel `build`, `test:build-security`, `verify:bundle`, non-blocking `npm audit --json` baseline).

- ## Milestone Trajectory
  - **Historical / Implemented Foundation (`[Verified]`)**: **M01–M06** (`tests/m06-*` missing on disk; `agentActivityPersistence.test.ts` preserved 100% untouched, Test 7 blocked without `DATABASE_URL`).
  - **P00 (`[Approved: 2026-12-16]`)**: `ADR-P00-001`..`009`, `P00–P12` roadmap (`P09–P12` tentative), `P01-A/B/C` plan, and reconciliation (`56` items) approved.
  - **P01 (`[Active: P01-A-01 Review Corrections Implemented — Independent Re-Review & Hosted CI Pending — P01-A-02+ Paused]`)**: `P01-A-02..06`, `P01-B-01..02`, and `P01-C-01..04` remain paused until independent re-review and explicit user authorization.

- ## Revalidated Security & Reliability Risks (`[VERIFIED: 2026-12-16]`)
  - **Client Secret Exposure & Helper Security (`P01-A-01` / `TD-07`)**: Remediated in source & build (`Pending Independent Re-Review`); historical lockfile `npm audit` baseline is `29` advisories (`3` critical, `12` high, `12` moderate, `2` low). **Owner rotation advisory remains open** for any previously exposed `GEMINI_API_KEY`.
  - **Remaining Open Critical Risks (`[STILL UNRESOLVED — Scheduled in P01-A-02..P01-C]`)**:
    - Host RCE / FS / Judge0 fallback (`P01-A-02`, `TD-08`).
    - Spoofable headers, open `/api/proxy` SSRF, unauth model/workspace/SSE routes, `?token=` SSE URLs, missing OAuth `state`/PKCE (`P01-A-03`, `P01-C-02`, `TD-09`).
    - Cross-tenant key fallbacks (`utils.ts`, `PlanExecutionService`), CBC encryption, shared guest UUID `'00000000-...'` + `users.limit(1)`, weak RLS (`P01-A-04`, `TD-09`, `TD-18`).
    - Developer Notion Brain active in runtime (`P01-A-05`, `TD-10`).
    - Destructive startup DDL (`db/index.ts`, `run-sql-migration.ts:13`), 8-file `rejectUnauthorized: false` TLS (`P01-A-06`, `TD-17`, `TD-19`).
    - Client XSS (`CodePreview.tsx` SVG `dangerouslySetInnerHTML`, Mermaid non-strict, KaTeX `trust: true`, `allow-same-origin` iframe) (`P01-C-01`, `TD-12`).
    - Process-local `Map` state, `PUT /user/state` wipe, unbounded logs, dual-cursor SSE recovery (`P01-B-01/02`, `TD-01`, `TD-02`, `TD-13`, `TD-20`).

- ## Verification Status (`[VERIFIED: 2026-12-16]`)
  - **`npm run typecheck` / `npm run lint` (`tsc --noEmit`)**: **PASS** (`0` errors).
  - **`npm run test:unit` (`src/server/tests/p01a01Unit.test.ts`)**: **PASS** (`7/7` cases).
  - **`npm run test:security` (`src/server/tests/p01a01SecretIsolation.test.ts`)**: **PASS** (`13/13` cases).
  - **`npm run clean && npm run build` (synthetic sentinel `GEMINI_API_KEY`) + `npm run test:build-security`**: **PASS** (`123` `dist/` files scanned: `0` leaks/server bundles/prompts; `server-build/server.cjs` & `api/index.js` verified).
  - **`npm run verify:bundle`**: **PASS** — Entry JS `3,263.95 KB` raw / `996.03 KB` gz; Transitive Startup JS (`1` file) `3,263.95 KB` raw / `996.03 KB` gz; Initial CSS (`1` file) `238.60 KB` raw / `33.35 KB` gz; Total Browser JS (`61` files) `6,544.37 KB` raw / `1,892.03 KB` gz; `server-build/server.cjs` `849.16 KB` raw / `159.45 KB` gz; `api/index.js` `837.12 KB` raw / `157.92 KB` gz. *(Target `<= 400 KB` gz awaits `P01-C-04`.)*
  - **Hosted GitHub Actions CI**: **`PENDING PUSH / NOT EXECUTED`** (`HAS_DOT_GIT=false`).
  - **`src/server/tests/agentActivityPersistence.test.ts`**: **100% untouched** (`PARTIAL FAIL` — Tests 1–6 pass; Test 7 blocked without `DATABASE_URL`).
  - **Blocked**: Live PostgreSQL verification (`DATABASE_URL` unset) and E2B sandbox smoke test (`E2B_API_KEY` unset).

