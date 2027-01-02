# DevGenie — Feature Regression & Verification Matrix (`LFR-08`–`LFR-10`)

> **Status**: `PLANNING MATRIX — DOCUMENTATION ONLY (EXCEPT LFR-R1-02 EXPORT HYGIENE FIXTURE TEST R53.8)`  
> **Date**: `2026-12-25` (`LFR-R1`)  
> **Legend**: `COVERED` (verified in existing suite) · `PARTIAL` (indirect or subset coverage) · `GAP` (missing test — required upon recovery/milestone) · `BLOCKED` (needs live DB/LLM/E2B) · `N/A`  
> **Rule**: Never merge mocked Playwright, unit tests, and real PostgreSQL integration counts into one headline number. Distinguish source inspection, mocked CI, real PG CI, historical observation, and prod verification.

---

## 1. Current Verified CI Baselines

- **Accepted `LFR-R1` / `LFR-R1.2` Baseline `a71dfab20efd2dc7e24a7debc6e392f411bfc026` / Run [`51833560829`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51833560829)** *(owner-supplied independent verification; `HAS_DOT_GIT=false` locally)*: **`SUCCESS`** — Job `160247710096` `SUCCESS`, Job `160247710463` `SUCCESS`; independent scanner matrix **`16/16` + `20/20 PASS`**; production smoke test **`12/13 PASS — PASS WITH MINOR FINDINGS`** (`PROD-01`–`04` recorded in `docs/TECHNICAL_DEBT.md`).
- **Historical Run [`51770274248`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51770274248) (`b213c51d4e57bfa8ab777eb1850ce683a8124d8c` — `HISTORICAL_ONLY`)**: Verification job `160045718433` **`FAILED`** (`public/assets/aistudio/image_9c563855.png`); PostgreSQL integration job `160045718807` **`PASSED`** (`28/28` real PostgreSQL Playwright).
- **Prior Full-Green Code Baseline `5366320fee0b88c815f66166d6fcd07a0171c8b7` / Run [`51577176699`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51577176699)**:

| Layer | Suite / Job | Last Verified Status | Scope |
|---|---|---|---|
| **Skill, Portability & Export Hygiene** | `verify:skills`, `verify:portability` (incl. `LFR-R1.2` `scanExportHygiene`), `verify-ci-coverage.mjs` | `PASS` (hosted `51833560829`; scanner `20/20 PASS`) | 9 skills / 18 assets, private exclusions, `public/`/`dist/`/`Paste_*`/`.env*`/transient hygiene, CI execution drift |
| **Typecheck & Sentinel Build** | `tsc --noEmit`, `build`, `test:build-security --require-sentinels` | `PASS` (hosted `51833560829` & `51577176699`) | Zero browser secret/dev-artifact leaks |
| **Unit & Security Suites** | `test:unit`, `test:security`, `test:sandbox-security`, `test:regressions`, `R39`–`R7.5` (incl. `R53.8`–`R53.11`) | `PASS` (hosted `51833560829` & `51577176699`) | Secret isolation, mocked E2B `SEC-02`, pricing, authz, cancellation, pref races, export hygiene |
| **Mocked Browser E2E** | `playwright.config.ts` (`71` tests) | `PASS` (hosted `51833560829` & `159409967541`) | Intercepted API/SSE UI behavior incl. `R75-PW01–04` |
| **Real PG Backend + Concurrency** | `DB01–20`, `EDIT01–03`, `KEY-DB01–10`, `LOCK01–08`, `DBR7-03` 25x | `PASS` (hosted `51833560829` & `159409967995`) | Owner-role PostgreSQL `16-alpine` (non-superuser RLS still **GAP**) |
| **Real PG Browser E2E** | `playwright.db.config.ts` (`28` tests) | `PASS` (hosted `51833560829`, `160045718807` & `159409967995`) | `LIVE-DB-PW01–10`, `LIVE-R7-PW01–10`, `LIVE-R72-PW01–08` |
| **Production Smoke (`a71dfab2`)** | `PS01`–`PS13` (`https://gemini-dev-chatbot.vercel.app`) | `12/13 PASS` (minor `PROD-01`–`04`) | Landing/auth/guest/modes/catalog/reload/logout; `PS13` broken Wikimedia logo (`PROD-01`) |
| **Live External LLM / E2B / Prod Smoke** | Live Gemini / OpenAI / E2B / TinyFish | `BLOCKED` / `NOT EXECUTED` | Requires authorized outside-AI-Studio credentials |

*(Note: Individual sub-capability rows and the exact 100-row checklist cross-reference live in [`FEATURE_INVENTORY.md`](../FEATURE_INVENTORY.md) Section 10.)*

---

## 2. Feature-by-Feature Regression Matrix (`FI-*`)

| Inventory ID | Domain / Feature | Mock / Stub | Unit | Server Integration | Real PG (incl. RLS) | Playwright E2E | Security / Negative | Concurrency / Cancel | Prod Smoke | Primary Planned Test |
|---|---|---|---|---|---|---|---|---|---|---|
| `FI-AUTH-02/06/07` | Login, Logout, JWT | `COVERED` | `COVERED` | `PARTIAL` | `COVERED` (login/key) | `COVERED` | `COVERED` (JWT/secret) | `COVERED` (`R7.5-01`) | `NOT EXECUTED` | Cross-tab logout & RBAC negative suite (`P01-A-03`) |
| `FI-AUTH-03` | Guest login (`00000000-...`) | `PARTIAL` | `PARTIAL` | `GAP` | `GAP` | `GAP` | `GAP` (`TD-18`) | `N/A` | `N/A` | Tenant-isolation guest removal tests (`P01-A-04`) |
| `FI-AUTH-04` | GitHub OAuth callback | `GAP` | `GAP` | `GAP` | `N/A` | `GAP` | `GAP` (CSRF/PKCE) | `N/A` | `NOT EXECUTED` | OAuth `state`/origin rejection suite (`P01-A-03`) |
| `FI-AUTH-05` | `ProtectedRoute` fail-closed | `GAP` | `GAP` | `N/A` | `N/A` | `GAP` | `GAP` (fails open!) | `N/A` | `N/A` | Non-`ApiError` network-drop test (`P01-A-03`) |
| `FI-CHAT-01/02` | Send & SSE Streaming | `COVERED` | `COVERED` | `COVERED` (`7/7`) | `COVERED` | `COVERED` | `PARTIAL` | `COVERED` | `BLOCKED` | `BaseStreamEvent v1` contract tests (`P02-C`) |
| `FI-CHAT-03` | Stop Generation & Finality | `COVERED` | `COVERED` (`CANCEL01–10`, `FINAL01–21`) | `COVERED` | `COVERED` | `COVERED` | `PARTIAL` | `COVERED` | `HISTORICAL_ONLY` (R7.1) | Multi-instance PG stop test (`P01-B-02`) |
| `FI-CHAT-04/05/06` | Retry, Edit, Revert | `COVERED` | `COVERED` | `COVERED` | `COVERED` (`EDIT01–03`) | `COVERED` | `PARTIAL` | `COVERED` (`DBR7-03`) | `NOT EXECUTED` | Durable OCC `409` conflict test (`P01-B-01`) |
| `FI-CHAT-10` | Markdown & `<ol start>` | `PARTIAL` | `COVERED` (`MD-R72-01–08`) | `N/A` | `COVERED` (`LIVE-R7-PW02`) | `COVERED` | `PARTIAL` | `N/A` | `N/A` | Unified `ContentBlock` renderer suite (`P03-B`) |
| `FI-CHAT-12/13` / `FI-SEC-02` | SVG / Mermaid / KaTeX / iframe XSS | `GAP` | `GAP` | `N/A` | `N/A` | `GAP` | **`CRITICAL GAP` (`TD-12`)** | `N/A` | `N/A` | XSS payload + opaque iframe tests (**`P01-C-01`**) |
| `FI-CHAT-16` | Response mode & Think labels | `PARTIAL` | `PARTIAL` | `N/A` | `N/A` | `PARTIAL` (local delta unpushed) | `N/A` | `N/A` | `N/A` | Verify selectors + labels after push |
| `FI-SESS-01..04/06` | Session CRUD & Persistence | `COVERED` | `COVERED` | `COVERED` | `COVERED` (`DB01–20`, `DB13`) | `COVERED` | `PARTIAL` (RLS GAP) | `COVERED` (`LOCK01–08`, `25x`) | `NOT EXECUTED` | Non-superuser RLS + keyset pagination (`P01-A-04`/`P01-B-01`) |
| `FI-SESS-05` | Sidebar session search | `GAP` | `GAP` | `GAP` | `GAP` | `GAP` | `N/A` | `N/A` | `N/A` | Search Pinned/Unpinned/Archive (`P03-A`) |
| `FI-INP-02` | Attachments / `onDrop` / file-only | `GAP` | `GAP` | `GAP` | `N/A` | **`GAP` (`onDrop` no-op)** | `GAP` (MIME/size) | `N/A` | `N/A` | Picker + drag-drop + paste + file-only E2E (`P01-C-02`) |
| `FI-INP-08` | Slash commands (13 + `/sandbox`) | `GAP` | `GAP` | `GAP` | `N/A` | `GAP` | `GAP` | `N/A` | `N/A` | Per-command contract matrix (`P02-B`/`P03-C`) |
| `FI-INP-09` | Autocomplete (`800ms` debounce) | `GAP` | `GAP` | `GAP` | `N/A` | `GAP` | `GAP` (cost/rate-limit) | `GAP` (cancel on edit) | `N/A` | Toggle + rate-limit + abort tests (`P02-A`) |
| `FI-INP-10` | Google Search grounding (`useSearch`) | `GAP` | `GAP` | **`GAP` (not wired)** | `N/A` | `GAP` | `GAP` (SSRF/citations) | `N/A` | `N/A` | Grounded citation + off-state tests (`P02-B`) |
| `FI-MOD-01/07` | Model switch, pricing, allowlists | `COVERED` | `COVERED` (`R46–R52`, `MODEL-R7`) | `COVERED` | `COVERED` (`KEY-DB*`) | `COVERED` (`Scenario A`, `R75-PW*`) | `COVERED` | `COVERED` (`RACE01–08`) | `NOT EXECUTED` | Full capability-registry matrix (`P02-A`) |
| `FI-MOD-03..05` | OpenAI/OpenRouter/NVIDIA NIM/12 others/Ollama | `PARTIAL` | `PARTIAL` (`400` fail-closed; `providerKeyValidation` `9/9`) | `GAP` (tools/media) | `N/A` | `PARTIAL` | `COVERED` (fail-closed) | `PARTIAL` (NVIDIA client cancel) | `PRODUCTION_OBSERVED` (`PR-01`–`07`, `ee6ac9a6`) | Reusable Provider Contract Suite (`P02-D`) incl. generic Ollama |
| `FI-MOD-06` | `AUTO` classifier & Auto-RAG | `PARTIAL` | `COVERED` (`ROUTE01–25`) | `GAP` (non-Google key) | `N/A` | `GAP` | `GAP` (cross-provider key) | `N/A` | `N/A` | Active-provider-only routing policy tests (`P02-A`) |
| `FI-SKL-01..06` | Skills Lab CRUD & `activeSkillIds` | `GAP` | `GAP` | **`GAP` (ignored)** | `GAP` | **`GAP` (no-op props)** | `GAP` (GitHub import SSRF) | `N/A` | `N/A` | Full UI CRUD + prompt-injection contract tests (`P01-C-03`/`P02-B`) |
| `FI-KNW-01..03` | Knowledge search, proposals, node edit/delete | `GAP` | `GAP` | `GAP` | `GAP` (RLS) | **`GAP` (no-op UI)** | `GAP` (tenant isolation) | `N/A` | `N/A` | Non-superuser RLS + node CRUD E2E (`P01-A-04`/`P01-C-03`/`P05`) |
| `FI-KNW-04` | Notion Brain isolation & `DurableExperienceStore` | `GAP` | `GAP` | `GAP` | `GAP` | `N/A` | **`CRITICAL GAP` (`TD-10`)** | `N/A` | `HISTORICAL_ONLY` (`186` rows) | Invariant 17 + DB-failure fail-closed tests (**`P01-A-05`**) |
| `FI-INT-02` | Profile `PUT /api/auth/me` | `GAP` | `GAP` | `GAP` | `GAP` | `GAP` (silent `!res.ok`) | `N/A` | `N/A` | `N/A` | HTTP `400`/`500` error feedback E2E (`P01-C-02`) |
| `FI-INT-04` | API Keys lifecycle | `COVERED` | `COVERED` (`20/20`) | `COVERED` | `COVERED` (`KEY-DB01–10`) | `COVERED` (`KEY-PW01–08`) | `COVERED` | `COVERED` (`LOCK06`) | `NOT EXECUTED` | Non-superuser RLS check (`P01-A-04`) |
| `FI-INT-05` | Context budgeting & truncation | `GAP` | `GAP` | `GAP` | `N/A` | `GAP` | `N/A` | `N/A` | `N/A` | Multi-model tokenizer & history-trim tests (`P02-A`) |
| `FI-INT-06` | `compile_applet`, `lint_applet`, `search_web`, `MCP`, false-success | `GAP` | `GAP` | **`GAP` (placeholders)** | `N/A` | `GAP` | `GAP` (false success!) | `GAP` (parallel loop) | `N/A` | Real tool execution + error-payload classification (`P02-B`/`P02-D`) |
| `FI-SEC-03` | Startup DDL & 8-file Postgres TLS | `GAP` | `GAP` | `GAP` | `GAP` | `N/A` | **`CRITICAL GAP` (`TD-17`/`19`)** | `N/A` | `N/A` | Read-only boot check + CA TLS test (**`P01-A-06`**) |
| `FI-SEC-04` | E2B sandbox isolation | `COVERED` | `COVERED` (`SEC-02` `28+414`) | `COVERED` (mocked) | `N/A` | `COVERED` (disabled UI) | `COVERED` | `COVERED` | `BLOCKED` (`E2B_API_KEY`) | Live E2B POC outside AI Studio (`P04`) |
| `FI-UX-03` | `manageSessionMemory` compaction | `GAP` | `GAP` | `GAP` | `GAP` | `GAP` | `N/A` | `GAP` (premature splice) | `N/A` | Non-destructive summary commit tests (`P05`) |
| `FI-UX-06` | Skill bootstrap, portability & export hygiene (`LFR-R1.2`) | `N/A` | `COVERED` (`R53.1–R53.11`) | `N/A` | `N/A` | `N/A` | `COVERED` (`verify-build-security` shared rules; `20/20` matrix) | `N/A` | `N/A` | Re-run `verify:portability` after every edit/test cleanup |

---

## 3. Feature-Impact Review Checklist (Mandatory Per `AGENTS.md` `R7.1-06`)

Whenever any future fix or recovery batch touches shared chat, model, persistence, or UI code, confirm tests explicitly cover:
1. Model key-alias badge suffixes preserved across partial updates & reload (`mergePreservingModelAlias`).
2. Model selector label, composer chip, and max context window parity (`deriveActiveModelDisplayState`).
3. Stop, edit, revert, regenerate metadata & History Archive hydration (`__dgMeta: 1`, `VALID_STOPPED_REASONS`).
4. Account-switch isolation (`abortAllForAccountReset`, HMAC-scoped diagnostics purge, preference epoch reset).
5. Non-superuser PostgreSQL RLS checks run **separately** from owner-role integration tests.
6. Zero regression in mocked Playwright tests (`PREF-01A.5.2` targeted `UserController.ts` + PG/RC/FIU tests: partitioned mocked run all 9 files **`210/210 PASS`** [`70/70` `208.8s` + `70/70` `248.4s` + `70/70` `293.9s`, `--workers=1 --retries=0`, `0` failed/skipped/interrupted/retried]; prior `PREF-01A.5.1` **`210/210 PASS`**; prior `PREF-01A.5` baseline `6852727a` / CI `#61` `53136289288` `SUCCESS`: **`202/202 PASS`** mocked PW, **`28/28 PASS`** PG PW, **`480/480`** reliability; prior `ENG-03` baseline `c35c4a58` / CI `#60` `53129539664` `SUCCESS`: **`194/194 PASS`** mocked PW, **`28/28 PASS`** PG PW, **`432/432`** reliability), `28` real-PG Playwright tests (`BLOCKED_ENVIRONMENT` locally; discovery verified `28 tests in 3 files`), `test:prc02-reliability` (**`538/538 PASS`** locally in `PREF-01A.5.2`, incl. `PREF01A52-RC01..12` & `FIU01..08`; prior `518/518` in `PREF-01A.5.1`, `480/480` in `PREF-01A.5`, `432/432` in `ENG-03`/`PREF-01A.4`), `test:batch-a-r2` (prior `17/17 PASS`), `test:prc02-pg` (`PRC02-PG-01..25` + `PREF01A51-PG01..08` + `PREF01A52-PG01..12` + `PREF01A52-FI01..08`, `BLOCKED_ENVIRONMENT` locally), isolated `/tmp/pref01a52-ci-verify` `verify:ci` + `verify-ci-coverage.mjs` (`PASS`, root `api/index.js` untouched byte-for-byte), and sentinel `agentActivityPersistence.test.ts` (`f1d26799...96809`).

---

## 4. `PREF-01A.5.1` Diagnostic & Real-Server Qualification Suites (`2027-01-02`)

| Suite / Range | Evidence Level | Status (Local) | Coverage |
|---|---|---|---|
| `PREF01A5-SR01..04` (reclassified) | `STATIC_ARCHITECTURE_GUARD` | `PASS` | Source/architecture assertions (not runtime server proof) |
| `PREF01A5-SR05` (reclassified) | `CLIENT_WITH_MOCK_SERVER` | `PASS` | Client behavior against mocked server response |
| `PREF01A5-SR11` (updated) | `STATIC_ARCHITECTURE_GUARD` | `PASS` | `0` unconditional `ROLLED_BACK` emissions; `>= 5` `classifyServerTxFailureDiagnostic(` calls |
| `PREF01A51-DG01..24` | `SOURCE_CONFIRMED` / unit | `PASS` (`24/24`) | `classifyServerSyncDiagnostic`, `classifyServerTxFailureDiagnostic`, `classifyClientStaleReason`, `classifyClientStalenessCategory`, sanitizer & formatting |
| `PREF01A51-RC01..14` | `REAL_CONTROLLER_WITH_CONTROLLED_DB` | `PASS` (`14/14`) | Real `mountUserController` Express route + JWT (`jose`) with controlled Drizzle boundary below `db.transaction` |
| `PREF01A51-PG01..08` + `pref01a51RevisionWorker.ts` | `REAL_MULTIPROCESS_WITH_REAL_PG` / `REAL_CONTROLLER_WITH_REAL_PG` | `BLOCKED_ENVIRONMENT` | Compiled & discovered; requires live `DATABASE_URL`/`TEST_DATABASE_URL` in hosted CI |
| `PREF01A51-PW01..08` (+ updated `PREF01A5-PW03`) | `CLIENT_WITH_MOCK_SERVER` | `PASS` (`8/8` inside `210/210`) | Browser Admin Console badges, `SYNC_STALE_OBSERVED`/`stale_unspecified`, cross-epoch isolation |

---

## 5. `PREF-01A.5.2` Atomic Preference First-Write & Fault-Injection Suites (`2027-01-02`)

| Suite / Range | Evidence Level | Status (Local) | Coverage |
|---|---|---|---|
| `PREF01A52-RC01..12` | `REAL_CONTROLLER_WITH_CONTROLLED_DB` | `PASS` (`12/12`) | Unseeded first-write `onConflictDoUpdate`, conflict changed/identical/disjoint, existing changed/unchanged, JSONB order/`false`/`[]`/`null`, empty/unknown, tenant isolation, keepalive, mixed-domain `noOp`, error propagation, `23505` negative control |
| `PREF01A52-FIU01..08` | `UNIT_VERIFIED` / `STATIC_ARCHITECTURE_GUARD` | `PASS` (`8/8`) | `DB-03` restoration before readback, assertion throw safety, own vs inherited descriptor, status-first check, single-shot firing, controlled rollback check, zero leak, `PG08`/`PG05` structure guard |
| `PREF01A51-PG05` (strengthened) & `PREF01A51-PG08` (fixed) | `REAL_MULTIPROCESS_WITH_REAL_PG` / `REAL_CONTROLLER_WITH_REAL_PG` | `BLOCKED_ENVIRONMENT` | Unseeded concurrent `PG05` + `withSingleShotTxFault` `PG08`; requires live CI PostgreSQL |
| `PREF01A52-PG01..12` & `PREF01A52-FI01..08` | `REAL_MULTIPROCESS_WITH_REAL_PG` / `REAL_CONTROLLER_WITH_REAL_PG` | `BLOCKED_ENVIRONMENT` | Typechecked cleanly; requires live CI PostgreSQL (`IMPLEMENTED — REAL POSTGRESQL VERIFICATION PENDING`) |


