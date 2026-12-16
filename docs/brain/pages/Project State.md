title:: Project State
type:: [[type/project]]
last-updated:: 2026-12-16

- # Project State: DevGenie

- ## Audit Provenance & Environment (`[VERIFIED / BLOCKED: 2026-12-16]`)
  - **Independently Reviewed Canonical Baselines**: `https://github.com/DZT711/GeminiDevChatbot` (`main` @ `7a35938d511ef37a410a8b8bd2724c93c8ce8954` P00 Finalization; `9fab9828cd01f374df238d14f406caf0d77da870` `P01-A-01` candidate; `7222ea667336c701c3a3e4c81179be2b5b8579ab` CI run [`49836867993`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/49836867993) **FAILED** at `npm ci` due to `package-lock.json` discrepancies). Notion workspace sync (`3e9fb68a9070803cb5a2ebfcf5d67f0d`, `437fb68a907081af990bfc7d50308f96`, `437fb68a9070818b8840c202cbc927d2`, `437fb68a907081f08891cda9b976f4e7`) already completed by ChatGPT.
  - **Snapshot Classification**: Exported workspace without `.git/` (`HAS_DOT_GIT=false`; `/usr/bin/git` present without repo metadata or tokens; Node `v22.24.0`, npm `10.9.9`). Hosted GitHub Actions CI is **`PENDING PUSH / NOT EXECUTED`**.
  - **P01-A-01 Review Corrections (`RC-01..RC-09`) & Final Acceptance Fixes (`FINAL-01..FINAL-08`) (`[Verified Locally: 2026-12-16 — Pending Independent Acceptance & Hosted CI]`)**:
    - **`FINAL-01` (`package-lock.json` & `npm ci`)**: Synchronized `package-lock.json` cleanly via `npm install --package-lock-only` (`@types/katex`, `katex`, `rehype-katex`, `remark-math`, `commander`, math/HTML transitive deps); verified clean `rm -rf node_modules && npm ci` (`624` packages, exit `0`).
    - **`FINAL-02` (Provider Routing Containment)**: `llmService.ts`, `/api/chat`, `utils.ts`, `AgentIntegrationService.ts`, `PlanExecutionService.ts`, and error formatters reject unsupported providers (`nvidia`, `ollama`, unknown) fail-closed (`400 UNSUPPORTED_PROVIDER`) before SDK init or Google credential fallback; generic HTTP `400` no longer maps blindly to invalid Gemini API key. *(Full non-Google adapters deferred to `P02-A`.)*
    - **`FINAL-03` (Deterministic JWT & Role Claims)**: Removed fallback strings and `crypto.randomBytes(32)` runtime secret fallback from `session.ts`, `utils.ts`, and controllers (`503 AUTH_CONFIG_UNAVAILABLE`); `AuthController` issues `role` claims; missing-role JWTs fail closed `403` on shared server keys unless an authoritative resolver confirms `ADMIN`.
    - **`FINAL-04` (Strict Credential Decryption)**: Added `decryptKeyStrict()` + `CredentialDecryptionError` (`422 CREDENTIAL_DECRYPT_FAILED`) in `encryption.ts`; `decryptKey()` returns `''` rather than raw ciphertext; zero upstream/shared-key fallback on decrypt error.
    - **`FINAL-05` (Timeout, Cancellation & POST Retry Safety)**: `KeyAndAiHelperController` + `llmService` propagate real `AbortSignal` into `@google/genai` `models.list`/`countTokens`/`generateContent`, separate `499` vs `504` vs `502`, and hold the concurrency slot until the underlying operation settles; `apiClient.ts` restricts `POST` retries exclusively to `verifiedIdempotent && VERIFIED_IDEMPOTENT_POST_ENDPOINTS` (empty `Set()`).
    - **`FINAL-06`..`FINAL-08` (Complete Secret Scanning, Honest Audit & CI Hardening)**: `verify-build-security.mjs` scans `dist/`, `server-build/server.cjs`, `server-build/server.cjs.map`, and `api/index.js` for `ENCRYPTION_MASTER_KEY` + server secrets + `--require-sentinels`; `scripts/clean.mjs` removes `rm -rf`; `scripts/report-npm-audit.mjs` reports `AUDIT_FOUND_VULNERABILITIES` honestly without zeroing failures; `.github/workflows/ci.yml` binds `${{ github.* }}` via `env:` and enforces sentinel checks.
    - **`FINAL-09` & `FINAL-10` Roadmap Sync**: Adaptive Token Budget Management (`P02-A/C`, `P05`, `P08`) and Provider Reliability & Incremental Refactoring (`P01-B`, `P01-C-02/03`, `P02-A/C/D`, `P03`, `P08`, Sec `14.1`) reconciled into `IMPLEMENTATION_PLAN.md` and Local Brain as `[PROPOSED / NOT IMPLEMENTED]`.

- ## Milestone Trajectory
  - **Historical / Implemented Foundation (`[Verified]`)**: **M01–M06** (`tests/m06-*` missing on disk; `agentActivityPersistence.test.ts` preserved 100% untouched, Test 7 blocked without `DATABASE_URL`).
  - **P00 (`[Approved: 2026-12-16]`)**: `ADR-P00-001`..`009`, `P00–P12` roadmap (`P09–P12` tentative), `P01-A/B/C` plan, and reconciliation (`56` items) approved.
  - **P01 (`[Active: P01-A-01 Final Acceptance Fix Implemented Locally — Independent Acceptance & Hosted CI Pending — P01-A-02+ Paused]`)**: `P01-A-02..06`, `P01-B-01..02`, and `P01-C-01..04` remain paused until independent acceptance and explicit user authorization.

- ## Revalidated Security & Reliability Risks (`[VERIFIED: 2026-12-16]`)
  - **Client Secret Exposure & Helper Security (`P01-A-01` / `TD-07`)**: Remediated in source & build (`Pending Independent Acceptance & Hosted CI`); reconciled lockfile `npm audit` baseline is `32` advisories (`3` critical, `12` high, `12` moderate, `5` low; `--omit=dev`: `29`). **Owner rotation advisory remains open** for any previously exposed `GEMINI_API_KEY`.
  - **Remaining Open Critical Risks (`[STILL UNRESOLVED — Scheduled in P01-A-02..P01-C]`)**:
    - Host RCE / FS / Judge0 fallback (`P01-A-02`, `TD-08`).
    - Spoofable headers, open `/api/proxy` SSRF, unauth model/workspace/SSE routes, `?token=` SSE URLs, missing OAuth `state`/PKCE (`P01-A-03`, `P01-C-02`, `TD-09`).
    - Cross-tenant key fallbacks (`utils.ts`, `PlanExecutionService`), CBC encryption, shared guest UUID `'00000000-...'` + `users.limit(1)`, weak RLS (`P01-A-04`, `TD-09`, `TD-18`).
    - Developer Notion Brain active in runtime (`P01-A-05`, `TD-10`).
    - Destructive startup DDL (`db/index.ts`, `run-sql-migration.ts:13`), 8-file `rejectUnauthorized: false` TLS (`P01-A-06`, `TD-17`, `TD-19`).
    - Client XSS (`CodePreview.tsx` SVG `dangerouslySetInnerHTML`, Mermaid non-strict, KaTeX `trust: true`, `allow-same-origin` iframe) (`P01-C-01`, `TD-12`).
    - Process-local `Map` state, `PUT /user/state` wipe, unbounded logs, dual-cursor SSE recovery (`P01-B-01/02`, `TD-01`, `TD-02`, `TD-13`, `TD-20`).

- ## Verification Status (`[VERIFIED: 2026-12-16]`)
  - **`rm -rf node_modules && npm ci`**: **PASS** (`624` packages, exit `0`).
  - **`npm run typecheck` / `npm run lint` (`tsc --noEmit`)**: **PASS** (`0` errors).
  - **`npm run test:unit` (`src/server/tests/p01a01Unit.test.ts`)**: **PASS** (`11/11` cases).
  - **`npm run test:security` (`src/server/tests/p01a01SecretIsolation.test.ts`)**: **PASS** (`17/17` cases).
  - **`npm run clean && npm run build` (synthetic sentinel `GEMINI_API_KEY`) + `npm run test:build-security -- --require-sentinels`**: **PASS** (`123` `dist/` files + `server-build/server.cjs` + `server-build/server.cjs.map` + `api/index.js`: `0` leaks/server bundles/prompts).
  - **`npm run verify:bundle`**: **PASS** — Entry JS `3,267.78 KB` raw / `997.10 KB` gz; Transitive Startup JS (`1` file) `3,267.78 KB` raw / `997.10 KB` gz; Initial CSS (`1` file) `238.61 KB` raw / `33.36 KB` gz; Total Browser JS (`61` files) `6,550.42 KB` raw / `1,893.59 KB` gz; `server-build/server.cjs` `866.49 KB` raw / `163.04 KB` gz (`server-build/server.cjs.map` `1,504.73 KB` raw); `api/index.js` `854.53 KB` raw / `161.45 KB` gz. *(Target `<= 400 KB` gz awaits `P01-C-04`.)*
  - **`npm run verify:ci`**: **PASS** (full cross-platform equivalent of GitHub Actions verification).
  - **Hosted GitHub Actions CI**: **`PENDING PUSH / NOT EXECUTED`** (`HAS_DOT_GIT=false`; prior run `49836867993` failed on `npm ci`).
  - **`src/server/tests/agentActivityPersistence.test.ts`**: **100% untouched** (`PARTIAL FAIL` — Tests 1–6 pass; Test 7 blocked without `DATABASE_URL`).
  - **Blocked**: Live PostgreSQL verification (`DATABASE_URL` unset) and E2B sandbox smoke test (`E2B_API_KEY` unset).

