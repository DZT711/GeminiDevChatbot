# DevGenie Database Integration Testing Rules (`ENG-04`)

> **Status**: Canonical repository engineering policy (`ENG-04`, documentation & instructions only).  
> **Scope**: PostgreSQL, Drizzle/SQL, persistence controllers, multi-process workers, fault injection, transaction/rollback diagnostics, and database-backed Playwright verification.  
> **Isolation Boundary (`ADR-P00-002` / Invariant 17)**: Developer-only engineering policy. Never inject this document, `docs/brain/`, or `AGENTS.md` into runtime chat prompts or `dist/` bundles.  
> **Related Policies**: [`CI_FAILURE_TRIAGE.md`](./CI_FAILURE_TRIAGE.md) · [`AI_STUDIO_WORKFLOW.md`](./AI_STUDIO_WORKFLOW.md) · [`skills/skill-routing.md`](./skills/skill-routing.md) · [`../../AGENTS.md`](../../AGENTS.md).

---

## Policy Purpose

Database tests must establish honest, reproducible, environment-parity evidence without contaminating shared state, masking runtime concurrency defects, or overstating simulated results as real PostgreSQL proof. Every rule below carries a stable ID (`DB-01` through `DB-15`) for cross-referencing in plans, reviews, PRs, and incident reports.

---

## `DB-01` — Evidence Classification

- **Applicability**: Every database, persistence, controller, or concurrency claim in code reviews, test summaries, `CURRENT_CONTEXT.md`, and final handoff reports.
- **Required action**: Tag every claim with the exact highest evidence tier actually executed and observed:
  1. `SOURCE_CONFIRMED` — directly verified by reading live source files with line references.
  2. `STATIC_ARCHITECTURE_GUARD` — verified by static AST/regex/schema/contract check without runtime DB execution.
  3. `UNIT_VERIFIED` — verified via isolated unit test with no database or network I/O.
  4. `CLIENT_WITH_MOCK_SERVER` — browser/client test executed against mocked HTTP responses (e.g., `playwright.config.ts`).
  5. `REAL_CONTROLLER_WITH_CONTROLLED_DB` — actual production controller/route executed against a controlled in-memory/fake DB double.
  6. `REAL_CONTROLLER_WITH_REAL_PG` — actual production controller/route executed against a real disposable PostgreSQL instance.
  7. `REAL_MULTIPROCESS_WITH_REAL_PG` — two or more independent OS processes running against the same real disposable PostgreSQL instance.
  8. `HOSTED_CI_VERIFIED` — executed and passed in hosted GitHub Actions CI for the exact revision cited.
  9. `PRODUCTION_OBSERVED` — directly observed in production telemetry/logs (read-only).
  10. `BLOCKED_ENVIRONMENT` — could not execute because required DB/service/credentials are absent in the current runtime.
  11. `NOT_EXECUTED` — intentionally skipped or not reached in the current run.
  12. `PLAUSIBLE_UNPROVEN` — reasoned hypothesis supported by code reading, not yet proven by executable reproduction.
- **Forbidden shortcuts**: Promoting `CLIENT_WITH_MOCK_SERVER` or `REAL_CONTROLLER_WITH_CONTROLLED_DB` to real PostgreSQL proof; omitting exact tier labels; citing prior CI runs as evidence for unpushed local edits.
- **Required evidence**: Exact tier label, command executed, exit code, environment parity notes (`DATABASE_URL_SET`, `TEST_DATABASE_URL_SET`, Node/npm versions), and scope (exact test IDs).
- **Repository examples**: `PREF01A51-PG01..PG03` are `REAL_MULTIPROCESS_WITH_REAL_PG` (`HOSTED_CI_VERIFIED` for those cases in CI #62 job `164982206338`); `PREF01A51-PG05` and `PREF01A51-PG08` failed in that same job; local AI Studio runs without `DATABASE_URL` are `BLOCKED_ENVIRONMENT` for real-PG suites.

## `DB-02` — Database Environment Safety

- **Applicability**: Any script, test runner, or manual command connecting to PostgreSQL.
- **Required action**: Use only a disposable, dedicated test database (`TEST_DATABASE_URL` or CI ephemeral service container) with synthetic test users and unique IDs. Explicitly distinguish four environments: (a) local AI Studio snapshot (typically `DATABASE_URL_SET=false`, `TEST_DATABASE_URL_SET=false`), (b) hosted CI ephemeral PostgreSQL, (c) controlled in-memory/fake DB double, and (d) production PostgreSQL (strictly forbidden for test mutations). When no disposable DB is configured, fail closed and classify as `BLOCKED_ENVIRONMENT`.
- **Forbidden shortcuts**: Running tests against production or shared staging DBs; printing connection strings, passwords, or `.env*` contents; silently skipping PG tests while reporting a green overall suite.
- **Required evidence**: Redacted boolean env flags (`DATABASE_URL_SET`, `TEST_DATABASE_URL_SET`), confirmation of ephemeral/disposable target, and explicit `BLOCKED_ENVIRONMENT` status when unavailable.
- **Repository examples**: `src/server/tests/prc02Postgres.test.ts` targets disposable CI PostgreSQL; AI Studio workspace snapshots lack `DATABASE_URL` and must report `BLOCKED_ENVIRONMENT` rather than skipping silently.

## `DB-03` — Fault Injection Lifecycle

- **Applicability**: Any test that monkey-patches, wraps, or replaces `db.transaction`, pool clients, repository methods, or controller dependencies with a `Proxy`, stub, or spy.
- **Required action**: Follow this strict 11-step lifecycle:
  1. Capture the exact pre-patch descriptor via `Object.getOwnPropertyDescriptor(target, key)` and record whether it was an own property or inherited.
  2. Document the exact fault trigger, target SQLSTATE/error class, and invocation count limit (e.g., throw once on call #1 only).
  3. Restrict the fault scope to the single statement/action under test.
  4. Never share a mutated module-level singleton across concurrent tests or unrelated requests.
  5. Install the wrapper inside a narrow `try` block immediately before the target call.
  6. Execute **only** the faulted operation inside the active patch window.
  7. Restore the original property in `finally` **before** executing any `GET`, readback, verification assertion, or cleanup query.
  8. Restore accurately: if the original property was an own property, restore with `Object.defineProperty`; if inherited/absent, `delete target[key]`.
  9. Assert the fault actually fired (invocation counter > 0 and expected error observed) so a silent bypass cannot pass.
  10. Run independent postcondition/readback assertions only **after** restoration completes.
  11. Verify in teardown that the target object has returned to its original descriptor/reference.
- **Forbidden shortcuts**: Calling `GET /api/user/state` or readback helpers while the fault-injecting `Proxy` is still installed; relying on `target[key] = undefined` instead of deleting an absent own property; unconditional infinite fault injection.
- **Required evidence**: Code structure showing `finally` restoration strictly precedes readback, invocation count assertion, and post-restoration readback status/body.
- **Repository examples**: **`PREF01A51-PG08`** (`src/server/tests/prc02Postgres.test.ts:1823-1854`) replaced `db.transaction` with a fault-injecting `Proxy` throwing synthetic `55P03` after `cb(tx)` and called `fetchStateAt(baseUrl, u.token)` (`GET /api/user/state`, line `1846`) inside `try` **before** `finally` restored `db.transaction` (lines `1851-1852`).

## `DB-04` — HTTP Status Before Response Assertions

- **Applicability**: Every HTTP integration test calling Express/API endpoints or workers.
- **Required action**: Execute assertions in this strict 6-step sequence:
  1. Verify transport completion (no unhandled socket/timeout error).
  2. Assert exact HTTP status code (e.g., `assert.strictEqual(res.status, 200)`).
  3. Assert expected content type and non-null JSON body shape when reading structured fields.
  4. Assert explicit application outcome/acknowledgement fields (`acceptedWrite`, `prefsAck`, error code/category).
  5. Assert domain payload values (e.g., `revision`, preference fields).
  6. Never equate HTTP `200` alone with `acceptedWrite === true` or `prefsAck === 'confirmed'`; verify the contract payload explicitly.
- **Forbidden shortcuts**: Reading `res.body.revision` or `res.body.error` without first asserting `res.status`; asserting `res.ok` only when the endpoint encodes partial rejection or degraded ack inside HTTP `200`.
- **Required evidence**: Status assertion line strictly preceding body field assertions, plus sanitized status/body diagnostics on failure.
- **Repository examples**: In **`PREF01A51-PG08`** (`prc02Postgres.test.ts:1846-1848`), `getAfter.body.revision === 5` was asserted without checking `getAfter.status === 200`, masking the underlying faulted HTTP response as `undefined !== 5`.

## `DB-05` — First-Write vs Existing-Row Concurrency

- **Applicability**: Any persistence endpoint performing create-or-update (upsert), partial merge, or revisioned writes on relational tables keyed by `userId` or composite keys.
- **Required action**: Explicitly test **both** scenarios separately:
  - **First-write concurrency**: brand-new disposable user with **no pre-existing row** in the target table (e.g., no `user_preferences` row), receiving simultaneous concurrent writes.
  - **Existing-row concurrency**: pre-seeded user row receiving simultaneous concurrent updates (full write, partial write, and mixed preference/profile writes).
  Pre-seeding a row for convenience must **never** replace first-write concurrency coverage.
- **Forbidden shortcuts**: Seeding missing rows in test fixtures to hide a `SELECT → INSERT` race; collapsing first-write and existing-row tests into one case; treating `23505` duplicate key as acceptable noise.
- **Required evidence**: Explicit test setup proving row absence (for first-write) or presence (for existing-row), concurrent execution results from all participants, and final DB row count/integrity check.
- **Repository examples**: **`PREF01A51-PG05`** (`prc02Postgres.test.ts:1752-1774`, `UserController.ts:1229,1274-1284`): disposable user created without a pre-seeded `user_preferences` row; concurrent PUTs from `wA` and `wB` bypassed `needsUserRowLock` (preference-only partial write) and executed `SELECT` → empty → `INSERT`, hitting `user_preferences_pkey` (`23505` / HTTP `500`).

## `DB-06` — Database Concurrency Hazard Review

- **Applicability**: Designing, modifying, or auditing any controller/repository code that reads and writes PostgreSQL rows.
- **Required action**: Audit every read-modify-write path for:
  - `SELECT → INSERT` races lacking `INSERT ... ON CONFLICT` or parent row locking.
  - `SELECT → UPDATE` lost-update races lacking `FOR UPDATE`, optimistic version predicate (`WHERE revision = ...`), or serializable retry.
  - Lock scope gaps (e.g., locking `users` only on some fields while skipping preference-only partial writes).
  - Lock ordering consistency across tables to prevent deadlocks (`40P01`).
  - Unique/foreign/not-null constraint handling (`23505`, `23503`, `23502`).
  - Process-local locks/maps (`Map`, mutexes, in-memory revision counters) that provide **zero** cross-process or serverless protection.
- **Forbidden shortcuts**: Assuming Node.js single-threaded event loop prevents concurrent async DB interleaving; trusting process-local `Map` state as durable revision authority across workers.
- **Required evidence**: Source-confirmed lock/conflict matrix for the path under review, noting exact SQL/Drizzle operations and table keys (`src/server/db/schema.ts`).
- **Repository examples**: `src/server/controllers/UserController.ts:62` holds process-local `userStateRevisions` `Map`; `src/server/db/schema.ts:208-216` defines `userPreferences` PK on `userId` with no durable `state_revision` column; `UserController.ts:1229` gates `needsUserRowLock`.

## `DB-07` — Actual Controller-Path Verification

- **Applicability**: Qualifying backend persistence behavior, rejection semantics, error mapping, and diagnostic emission.
- **Required action**: Invoke the real production controller/Express handler (`UserController`, router middleware, Drizzle transaction boundary) rather than a test-only simulation that re-implements the controller's SQL or branching logic. When real PG is unavailable, label the result `REAL_CONTROLLER_WITH_CONTROLLED_DB` (never `REAL_CONTROLLER_WITH_REAL_PG`).
- **Forbidden shortcuts**: Writing a simplified mock handler that duplicates controller logic and claiming it qualifies the production controller; skipping auth/middleware paths when they enforce scoping or error translation.
- **Required evidence**: Import/call trace to the production handler, exact evidence tier label, and verified request/response contract.
- **Repository examples**: `PREF01A5-SR05` exposed the gap where a simulated server test could pass while production controller behavior differed; `PREF-01A.5.1` replaced simulated server qualification with production-controller and real-PG tests.

## `DB-08` — Transaction Outcome Evidence

- **Applicability**: Diagnostics, error handlers, telemetry, and tests reporting PostgreSQL transaction commit/rollback state.
- **Required action**: Distinguish all 10 transaction outcomes precisely without conflation:
  1. `NOT_STARTED` — failed before acquiring client / issuing `BEGIN`.
  2. `BEGIN_FAILED` — connection/transaction start failed.
  3. `STATEMENT_FAILED_PRE_COMMIT` — query inside transaction threw before `COMMIT` was attempted.
  4. `CALLBACK_COMPLETED_UNVERIFIED_COMMIT` — `cb(tx)` returned without error, but `COMMIT` outcome is not independently observed.
  5. `COMMIT_FAILED` — `COMMIT` issued and rejected by driver/DB.
  6. `COMMIT_OUTCOME_UNKNOWN` — transport/connection dropped during `COMMIT` (may or may not be committed).
  7. `ROLLBACK_REQUESTED_NOT_CONFIRMED` — exception triggered rollback path, driver confirmation not independently observed.
  8. `ROLLBACK_CONFIRMED` — explicit driver rollback success and/or independent post-state check proved no partial persistence.
  9. `ROLLBACK_FAILED` — rollback attempt itself threw an error (connection may be tainted).
  10. `COMMIT_CONFIRMED_READBACK` — independent post-transaction query on a separate read path confirmed durable state.
  An exception thrown inside or after `cb(tx)` is **not** proven rollback; callback completion is **not** proven commit.
- **Forbidden shortcuts**: Emitting `rolled_back` solely because a `catch` block executed; classifying a synthetic post-`cb(tx)` throw (like `55P03` after `cb(tx)` resolved) as proven database rollback.
- **Required evidence**: Exact outcome label matching observational boundaries (per `PREF-01A.5.1`) and independent readback when claiming `COMMIT_CONFIRMED_READBACK` or `ROLLBACK_CONFIRMED`.
- **Repository examples**: In `PREF01A51-PG08`, the injected `Proxy` threw synthetic `55P03` **after** `cb(tx)` finished, demonstrating why post-callback exceptions cannot prove rollback without independent readback.

## `DB-09` — Multi-Process and Serverless Qualification

- **Applicability**: Any feature relying on revision counters, caches, rate limits, advisory state, sessions, or idempotency keys.
- **Required action**: Explicitly classify the durability/visibility scope of every state container across these 6 scopes:
  1. `REQUEST_LOCAL` — lives only for a single HTTP request.
  2. `PROCESS_LOCAL_MEMORY` — module-level variable/`Map`/cache; lost on restart, invisible to sibling workers/serverless instances.
  3. `WORKER_LOCAL_DISK` — ephemeral container filesystem; not shared across instances.
  4. `SHARED_DB_TRANSIENT` — DB row/table without monotonic fence or TTL contract.
  5. `SHARED_DB_DURABLE` — committed PostgreSQL row with documented constraints and durability.
  6. `EXTERNAL_DISTRIBUTED_COORD` — dedicated shared coordinator (Redis/advisory lock/durable queue) with cross-process semantics.
  Single-process tests cannot qualify multi-process or serverless correctness.
- **Forbidden shortcuts**: Testing cross-instance revision fencing with two calls to one Node process; claiming process-local `Map` revisions survive restarts or horizontal scaling.
- **Required evidence**: Explicit state-scope declaration and multi-process test evidence (`REAL_MULTIPROCESS_WITH_REAL_PG`) spawning distinct OS processes against the same PG database.
- **Repository examples**: `PREF01A51-PG01..PG03` (`src/server/tests/fixtures/pref01a51RevisionWorker.ts`) proved via real OS workers that warm proc rev 32 rejects cold proc rev 1, reverse routing can commit stale rev 1, and restart resets GET revision to `0` while PostgreSQL retains persisted preferences (`UserController.ts:62`).

## `DB-10` — Deterministic Concurrency Testing

- **Applicability**: All tests asserting behavior under concurrent requests, locks, or race conditions.
- **Required action**: Use deterministic coordination primitives (barriers, deferred promises, explicit readiness signals, controlled interleaving hooks) to force the intended overlap deterministically. Note explicitly that `Promise.all([reqA, reqB])` alone does **not** guarantee statement-level interleaving inside PostgreSQL or Node.js.
- **Forbidden shortcuts**: Adding arbitrary `setTimeout`/sleeps to "hit the race"; raising retry counts or timeouts to suppress flakiness; claiming a single non-interleaved `Promise.all` pass proves race-freedom.
- **Required evidence**: Explanation of the synchronization point forced, deterministic pass/fail behavior across repeated runs, and zero reliance on magic sleep delays.
- **Repository examples**: Worker-coordinated concurrent PUTs in `prc02Postgres.test.ts` (using `pref01a51RevisionWorker.ts` startup readiness protocol) and deterministic queue-replacement tests from `PREF-01A.4`.

## `DB-11` — Worker Lifecycle and Diagnostic Visibility

- **Applicability**: Tests or scripts spawning child processes, background servers, or worker fixtures against PostgreSQL.
- **Required action**: Implement explicit startup readiness handshake (never blind sleep), bounded shutdown timeout with graceful `SIGTERM` followed by forced cleanup in `finally`, and capture bounded sanitized `stdout`/`stderr` plus sanitized SQLSTATE/error categories on failure. Never log raw error objects containing SQL bind parameters, connection strings, session tokens, or credentials.
- **Forbidden shortcuts**: Leaving orphan worker processes running after failure; swallowing worker `stderr`; printing full `DATABASE_URL` or auth tokens on failure.
- **Required evidence**: Clean worker exit confirmation (exit code/signal), bounded failure diagnostics containing only safe categories/SQLSTATEs, and zero leaked secrets.
- **Repository examples**: `src/server/tests/fixtures/pref01a51RevisionWorker.ts` manages child worker lifecycle for `PG01–PG08`.

## `DB-12` — Postcondition and Rollback Verification

- **Applicability**: Every test asserting write success, rejection, conflict handling, rollback, or error recovery.
- **Required action**: Always verify persisted DB state via an **independent** readback path (separate clean query/connection after fault restoration and outside the failing transaction). Never reuse a tainted transaction, fault-injected `Proxy`, or un-restored singleton to verify its own postcondition.
- **Forbidden shortcuts**: Asserting only the response returned by the failing call; reading cached in-memory state instead of persisted PostgreSQL rows; running readback before `finally` restores mocks/proxies.
- **Required evidence**: Independent readback result (HTTP status + body and/or direct SQL row check) confirming expected committed or unchanged state.
- **Repository examples**: In `PREF01A51-PG08`, readback ran through the un-restored `Proxy`, invalidating the postcondition assertion.

## `DB-13` — Existing Defect Characterization

- **Applicability**: Tests documenting known open bugs, legacy gaps, or un-remediated architectural defects.
- **Required action**: Label characterization tests explicitly using one of these 7 exact labels:
  1. `CONFIRMED_RUNTIME_DEFECT`
  2. `CONFIRMED_TEST_HARNESS_DEFECT`
  3. `EXPECTED_BEHAVIOR_CHARACTERIZATION`
  4. `KNOWN_LIMITATION_ACCEPTED`
  5. `REGRESSION_GUARD_PASSING`
  6. `REGRESSION_GUARD_FAILING`
  7. `UNCONFIRMED_HYPOTHESIS`
  Keep failing defects honestly red/tracked until owner-authorized remediation lands; never invert an assertion to expect a bug merely to turn CI green unless explicitly authorized as a documented characterization test with an open tracking ID.
- **Forbidden shortcuts**: Downgrading a real regression to `test.skip` or passing by asserting broken behavior (`status === 500`) without owner authorization and open debt ID.
- **Required evidence**: Exact characterization label, linked debt/task ID (e.g., `PREF01A51-PG05`, `PROD-05`), and expected target behavior after remediation.
- **Repository examples**: `PREF01A51-PG05` (`CONFIRMED_RUNTIME_DEFECT`, `OPEN — RUNTIME CONCURRENCY DEFECT`) and `PREF01A51-PG08` (`CONFIRMED_TEST_HARNESS_DEFECT`, `OPEN — TEST HARNESS DEFECT`).

## `DB-14` — Database Test Isolation and Cleanup

- **Applicability**: Every test creating, updating, or deleting rows in PostgreSQL.
- **Required action**: Scope all test fixtures with unique synthetic identifiers (e.g., run-scoped email/UUID), track created IDs explicitly, delete only those bounded fixture rows in `finally` (respecting FK order), and avoid cross-test shared mutable rows. Never run blanket `TRUNCATE` or un-scoped `DELETE FROM <table>` unless the test owns a freshly created single-use database.
- **Forbidden shortcuts**: Relying on execution order between tests; mutating seeded shared rows without restoration; skipping cleanup on assertion failure.
- **Required evidence**: Bounded `WHERE id IN (...)` / scoped user cleanup inside `finally`, plus verification that cleanup completes even when the test body throws.
- **Repository examples**: `src/server/tests/prc02Postgres.test.ts` teardown cleans up synthetic disposable test users created per test case.

## `DB-15` — Environment Parity and Honest Completion

- **Applicability**: All task summaries, handoff reports, and milestone status updates touching database or persistence code.
- **Required action**: Report every check separately using one of these 8 exact statuses:
  1. `PASS`
  2. `FAIL`
  3. `BLOCKED_ENVIRONMENT`
  4. `NOT_EXECUTED`
  5. `NOT_REACHED`
  6. `MOCKED_ONLY`
  7. `HOSTED_CI_VERIFIED`
  8. `OWNER_ACCEPTED`
  Explicitly list parity differences between local AI Studio snapshots (Node/npm versions, unset `DATABASE_URL`/`TEST_DATABASE_URL`/`E2B_API_KEY`, mocked backends) and hosted GitHub Actions CI. When real PostgreSQL verification could not run locally, use the exact wording: **`IMPLEMENTED — REAL POSTGRESQL VERIFICATION PENDING`**. Never write a blanket `ALL TESTS PASSED` when any check is `BLOCKED_ENVIRONMENT`, `NOT_EXECUTED`, `NOT_REACHED`, or `FAIL`.
- **Forbidden shortcuts**: Merging unit, mocked Playwright, and real-PG counts into one headline total; claiming CI passed based on local mocked checks; self-accepting owner-gated milestones.
- **Required evidence**: Separate verification table per suite/environment, explicit parity block, and honest pending-verification wording.
- **Repository examples**: `CI #62` (`53274362405`) had Verify job `164982206133` `PASS` (Mocked PW `70+70+70 = 210/210`), PG PRC-02 `31 passed, 2 failed` (`FAIL`), and PG Playwright `NOT_REACHED`.

---

## Future Specialized PostgreSQL Skill (Proposal Only)

A dedicated registered engineering skill for PostgreSQL concurrency & Drizzle migration safety is **PROPOSED ONLY — NOT INSTALLED** under `ENG-04`. No external skill was downloaded, registered in `docs/engineering/skills/skill-registry.json`, or approved. Any future proposal must follow `find-skills` governance, license review, pinned 40-char commit SHA provenance, SHA-256 verification, and explicit owner authorization.
