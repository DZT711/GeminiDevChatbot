# DevGenie CI Failure Triage & Investigation Policy (`ENG-04`)

> **Status**: Canonical repository engineering policy (`ENG-04`, documentation & instructions only).  
> **Scope**: Hosted GitHub Actions failures, persistence/Playwright regressions, flake vs defect triage, fault-injection diagnosis, cascade analysis, and corrective authorization boundaries.  
> **Isolation Boundary (`ADR-P00-002` / Invariant 17)**: Developer-only engineering policy. Never inject this document, `docs/brain/`, or `AGENTS.md` into runtime chat prompts or `dist/` bundles.  
> **Related Policies**: [`DATABASE_TESTING_RULES.md`](./DATABASE_TESTING_RULES.md) · [`AI_STUDIO_WORKFLOW.md`](./AI_STUDIO_WORKFLOW.md) · [`skills/skill-routing.md`](./skills/skill-routing.md) · [`../../AGENTS.md`](../../AGENTS.md).

---

## Policy Purpose

Every hosted CI failure must be diagnosed from exact evidence, classified accurately, reproduced before proposing edits, and fixed strictly within owner authorization without relaxing assertions, skipping tests, or inflating timeouts. Rules carry stable IDs (`CI-TRIAGE-01` through `CI-TRIAGE-12`), followed by 8 verified historical case studies (`CASE 01`–`CASE 08`).

---

## `CI-TRIAGE-01` — Exact Failure Identity

- **Applicability**: Every investigation of a failed CI run or local verification failure.
- **Required action**: Record exact immutable identity before investigating: workflow/run number, Run ID, Job ID(s), exact commit SHA (40-char when known, or explicit `HAS_DOT_GIT=false` / snapshot disclosure), step name, exact failing test ID/file/line, timestamp/source (`OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` vs direct command output).
- **Forbidden shortcuts**: Referring vaguely to "the latest CI run" or conflating failures from different commits or jobs.
- **Required evidence**: Exact identity tuple (Run #, Run ID, Job ID, SHA, Step, Test ID).
- **Repository examples**: `CI #62`, Run ID `53274362405`, Persistence integration job `164982206338`, commit `737061114d86cd748df67c607f8fe93f883078d0`, failing tests `PREF01A51-PG05` & `PREF01A51-PG08`.

## `CI-TRIAGE-02` — Read Complete Relevant Evidence

- **Applicability**: Every triage pass before forming a root-cause hypothesis.
- **Required action**: Inspect the complete failing step output, surrounding passing/skipped steps, downstream `NOT_REACHED` steps, PostgreSQL service logs (when DB-backed), worker `stdout`/`stderr`, Playwright trace/error context summaries (if applicable), and exact live source lines of both the test and production code path under test.
- **Forbidden shortcuts**: Reading only the last 5 lines of a stack trace; diagnosing from test names alone; ignoring DB server logs showing constraint violations (`23505`) or lock waits (`55P03`).
- **Required evidence**: Line-referenced citations from logs/output (sanitized — zero secrets/tokens) and live source files.
- **Repository examples**: Reading `prc02Postgres.test.ts:1752-1854` alongside `UserController.ts:1229,1274-1284` separated the `PG05` runtime race from the `PG08` test-harness `Proxy` contamination.

## `CI-TRIAGE-03` — Failure Classification

- **Applicability**: Every diagnosed CI or verification failure.
- **Required action**: Assign one or more exact primary/secondary classifications from this 15-label taxonomy:
  1. `APPLICATION_RUNTIME_DEFECT`
  2. `DATABASE_CONCURRENCY_DEFECT`
  3. `DATABASE_SCHEMA_DEFECT`
  4. `TEST_HARNESS_DEFECT`
  5. `FAULT_INJECTION_SCOPE_CONTAMINATION`
  6. `SYNCHRONIZATION_ASSUMPTION_DEFECT`
  7. `DUPLICATE_DISPATCH_DEFECT`
  8. `CI_CAPACITY_TIMEOUT`
  9. `CI_WORKFLOW_CONFIG_DEFECT`
  10. `LOCKFILE_DEPENDENCY_DEFECT`
  11. `EXPORT_HYGIENE_ARTIFACT_DEFECT`
  12. `ENVIRONMENT_PARITY_GAP`
  13. `TRANSIENT_INFRA_FLAKINESS`
  14. `SECURITY_POLICY_GUARD_FAILURE`
  15. `UNKNOWN_NEEDS_REPRODUCTION`
- **Forbidden shortcuts**: Calling an unexplained failure "flaky"; bundling a runtime race and a test harness bug under one generic label.
- **Required evidence**: Chosen exact label(s) paired with concrete source/log justification.
- **Repository examples**: `PG05` → `APPLICATION_RUNTIME_DEFECT` + `DATABASE_CONCURRENCY_DEFECT`; `PG08` → `TEST_HARNESS_DEFECT` + `FAULT_INJECTION_SCOPE_CONTAMINATION`; `CI #59` → `CI_CAPACITY_TIMEOUT`.

## `CI-TRIAGE-04` — Reproduction Before Correction

- **Applicability**: Every proposed fix to application code, tests, or CI workflows.
- **Required action**: Execute these 11 steps strictly in order before editing production code:
  1. Confirm exact baseline revision and clean file state.
  2. Verify engineering assets (`npm run bootstrap:skills`, `npm run verify:skills`).
  3. Isolate the minimal failing test ID / command.
  4. Check environment prerequisites (`DATABASE_URL_SET`, `TEST_DATABASE_URL_SET`, browser availability).
  5. Attempt deterministic local reproduction of the exact failure signature.
  6. If local PG or CI environment is unavailable, record `BLOCKED_ENVIRONMENT` honestly and stop short of guessing a fix without evidence.
  7. Trace the exact production code path and test harness lifecycle line by line.
  8. Form a single falsifiable root-cause hypothesis consistent with all observed symptoms.
  9. Distinguish causal defect from downstream cascade symptoms (`NOT_REACHED` or secondary assertion errors).
  10. Define a deterministic regression test (failing before fix, passing after fix) covering both happy path and fail-closed edge cases.
  11. Confirm owner authorization matches the required edit scope before changing any file (see `CI-TRIAGE-10`).
- **Forbidden shortcuts**: Jumping straight to speculative edits before reproducing or proving root cause; claiming local mocked tests reproduced a real PostgreSQL failure.
- **Required evidence**: Reproduction command, observed failure signature (or honest `BLOCKED_ENVIRONMENT`), and root-cause explanation.
- **Repository examples**: `PREF-01A.3` and `PREF-01A.4` reproduced duplicate dispatch and queue replacement ownership before minimal client fixes.

## `CI-TRIAGE-05` — Prohibited False-Green Techniques

- **Applicability**: All CI, test, and runtime corrective work (reinforces `ENG-03`).
- **Required action**: Keep verification strict, deterministic, and full-coverage. Never use any of the following to turn a failing suite green:
  - Increasing timeouts or retry counts to mask slow or racy behavior.
  - Adding arbitrary `setTimeout`/sleep delays for synchronization.
  - Relaxing, removing, or weakening assertions (e.g., accepting `500` alongside `200`).
  - Marking failing tests as `.skip`, `.fixme`, or excluded from CI partitions.
  - Swallowing errors in `try/catch` or returning broad fallbacks.
  - Pre-seeding rows to hide first-write concurrency bugs (`DB-05`).
  - Reducing total regression test count (`ENG-03`).
- **Forbidden shortcuts**: Any "temporary" suppression without an explicit owner-approved waiver and linked debt ID.
- **Required evidence**: Unchanged timeout/retry settings, preserved exact test counts, and strict assertions verified in diffs/reviews.
- **Repository examples**: `ENG-03` solved `CI #59` capacity timeout by deterministic partitioning (`65+65+64 = 194/194`, zero dropped tests, zero raised timeouts/retries).

## `CI-TRIAGE-06` — Fault Injection Review

- **Applicability**: Any failure occurring inside or immediately after a test that injects faults, mocks, spies, or `Proxy` wrappers.
- **Required action**: Audit against `DB-02`, `DB-03`, and `DB-12`: verify whether the fault wrapper was restored in `finally` **before** any readback/GET/cleanup, whether own-property vs inherited restoration is exact, whether the fault fired only the intended number of times, and whether the assertion verified HTTP status before reading body fields (`DB-04`).
- **Forbidden shortcuts**: Assuming an unexpected `undefined` field means the transaction rolled back or the controller returned bad schema without inspecting whether the fault wrapper intercepted the readback.
- **Required evidence**: Exact line numbers of patch installation, fault throw, readback call, and `finally` restoration.
- **Repository examples**: `CASE 07` (`PREF01A51-PG08`).

## `CI-TRIAGE-07` — Database Failure Review

- **Applicability**: Any CI failure involving PostgreSQL queries, constraints, locks, or transactions.
- **Required action**: Check exact sanitized PostgreSQL SQLSTATE codes when present:
  - `23505` — unique violation (e.g., `user_preferences_pkey` duplicate key on concurrent `INSERT`).
  - `23503` — foreign key violation (parent missing or wrong deletion order).
  - `23502` — not-null violation (missing required column/default).
  - `40001` — serialization failure (concurrent serializable conflict).
  - `40P01` — deadlock detected (inconsistent lock ordering).
  - `55P03` — lock not available (`NOWAIT` / lock timeout or synthetic injected fault).
  - `57014` — query canceled (statement timeout or cancellation).
  Do **not** infer a SQLSTATE from an HTTP status code alone (e.g., HTTP `500` does not prove `23505`). Do **not** equate `55P03` (real or synthetic) with confirmed transaction rollback (`DB-08`).
- **Forbidden shortcuts**: Reporting a guessed SQLSTATE without log/driver evidence; assuming rollback succeeded without independent readback (`DB-12`).
- **Required evidence**: Exact observed SQLSTATE (or `UNOBSERVED_IN_LOGS`), constraint/table name if safe, and independent postcondition state.
- **Repository examples**: `PREF01A51-PG05` (`user_preferences_pkey` / `23505` on concurrent first-write `INSERT`); `PREF01A51-PG08` (synthetic `55P03` injected after `cb(tx)`).

## `CI-TRIAGE-08` — CI Dependency and Cascade Analysis

- **Applicability**: Multi-job and multi-step GitHub Actions workflows (e.g., `.github/workflows/ci.yml`).
- **Required action**: Map which steps/jobs actually executed, which failed directly, and which were **`NOT_REACHED`** because an earlier required step failed. Always report `NOT_REACHED` separately from `PASS` and `FAIL` — a `NOT_REACHED` downstream suite (such as PG Playwright after a failing PG unit/integration step) has zero execution evidence for that commit.
- **Forbidden shortcuts**: Treating an unexecuted job as "no regressions found"; attributing every skipped step to its own defect.
- **Required evidence**: Step-by-step execution map separating `PASS`, `FAIL`, `NOT_REACHED`, and `SKIPPED`.
- **Repository examples**: In `CI #62` (`53274362405`), Verify job `164982206133` was `SUCCESS` (Mocked PW `70/70/70 = 210/210`), Persistence job `164982206338` failed in PG PRC-02 (`31 passed, 2 failed`), and PG Playwright was **`NOT_REACHED`**.

## `CI-TRIAGE-09` — Test Coverage Preservation

- **Applicability**: Refactoring CI steps, partitioning test suites, or modifying test selection filters (`ENG-03`).
- **Required action**: Enforce exact total count reconciliation across partitions (`sum(partitions) === total_discovered`), zero duplicate runs unless explicitly intended, and zero omitted specs. Verify with `node scripts/verify-ci-coverage.mjs` and `node scripts/verify-playwright-ci-partitions.mjs --self-test` whenever CI partitioning changes.
- **Forbidden shortcuts**: Silently dropping slow specs; loosening glob patterns; counting retries as additional unique tests.
- **Required evidence**: Exact before/after discovered vs executed counts per partition.
- **Repository examples**: `ENG-03` (`CI #60`, `65 + 65 + 64 = 194/194`); `CI #62` Verify job (`70 + 70 + 70 = 210/210`).

## `CI-TRIAGE-10` — Corrective Authorization Boundary

- **Applicability**: Transitioning from diagnosis to editing files or proposing follow-up tasks.
- **Required action**: Never exceed the owner's explicit authorization type. Distinguish these 8 authorization types:
  1. `READ_ONLY_INVESTIGATION` — inspect, reproduce, report; zero repo edits.
  2. `DOCS_AND_POLICY_ONLY` — documentation, governance, routing, and Local Brain updates only.
  3. `TEST_HARNESS_ONLY` — test/fixture fixes without touching production runtime.
  4. `CI_WORKFLOW_ONLY` — `.github/workflows/**` and CI verifier scripts only (`ENG-03`).
  5. `TARGETED_RUNTIME_FIX` — minimal scoped runtime fix for named defect(s) plus regression tests.
  6. `DIAGNOSTICS_AND_OBSERVABILITY` — bounded safe diagnostics without altering persistence semantics (`PREF-01A.5`).
  7. `ARCHITECTURE_CHANGE` — schema/migration/fencing/contract changes (requires explicit milestone unlock, e.g., `PREF-01B/C/D`).
  8. `DEPLOYMENT_OR_PROD_OPERATION` — push, deploy, env var change, or prod DB action (never autonomous).

  When a root cause falls outside current authorization, stop and submit a **10-field corrective proposal** instead of editing:
  1. `Proposal ID`
  2. `Defect / Finding ID`
  3. `Classification` (`CI-TRIAGE-03`)
  4. `Root Cause Summary` (with file:line evidence)
  5. `Required Authorization Type` (from the 8 types above)
  6. `Exact Proposed File Allowlist`
  7. `Explicitly Excluded Scope`
  8. `Deterministic Regression Plan`
  9. `Verification & Environment Parity Requirements`
  10. `Risk / Rollback Notes`
- **Forbidden shortcuts**: Silently widening a `DOCS_AND_POLICY_ONLY` or `TEST_HARNESS_ONLY` task into a runtime controller fix (`UserController.ts`) or schema migration (`schema.ts`).
- **Required evidence**: Authorization check recorded before edits; out-of-scope fixes left untouched as `PROPOSED ONLY — NOT AUTHORIZED`.
- **Repository examples**: Under `ENG-04`, fixing `PREF01A51-PG05` and `PREF01A51-PG08` is strictly forbidden; `PREF-01A.5.2` remains `PROPOSED ONLY — NOT AUTHORIZED`.

## `CI-TRIAGE-11` — Final Closure Conditions

- **Applicability**: Updating task status, `CURRENT_CONTEXT.md`, or reporting completion after triage or remediation.
- **Required action**: Use only these 7 honest closure/status labels and never self-accept owner-gated milestones:
  1. `OPEN`
  2. `DIAGNOSED_AWAITING_AUTHORIZATION`
  3. `IMPLEMENTED_LOCAL_UNVERIFIED`
  4. `IMPLEMENTED_PENDING_INDEPENDENT_REVIEW`
  5. `HOSTED_CI_VERIFIED_PENDING_OWNER_ACCEPTANCE`
  6. `OWNER_ACCEPTED_CLOSED`
  7. `BLOCKED_ENVIRONMENT`
  Real-PG and CI fixes remain open until fresh hosted GitHub Actions CI passes on the exact revision and independent review / owner acceptance completes.
- **Forbidden shortcuts**: Marking a defect `CLOSED` after local docs/mocked edits; claiming owner acceptance without explicit owner sign-off.
- **Required evidence**: Fresh run ID, commit SHA, independent review reference, and owner sign-off when moving to `OWNER_ACCEPTED_CLOSED`.
- **Repository examples**: `ENG-02B` & `ENG-03` (`OWNER_ACCEPTED_CLOSED`); `PREF-01A.5.1` (`CORRECTIVE_REVIEW_PENDING`); `ENG-04` (`IMPLEMENTED_PENDING_INDEPENDENT_REVIEW`).

## `CI-TRIAGE-12` — Compact Reusable Incident Report Template

Copy and populate all 19 fields inline for every future CI failure triage report (no separate file required):

```markdown
### CI Failure Incident Report
1. **Incident / Task ID**:
2. **Workflow / Run # / Run ID**:
3. **Job ID(s) & Step Name**:
4. **Commit SHA (or `HAS_DOT_GIT=false` note)**:
5. **Evidence Source** (`HOSTED_CI_LOG` / `OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE` / `LOCAL_RUN`):
6. **Failing Test ID(s) & File:Line**:
7. **Downstream `NOT_REACHED` Steps/Jobs**:
8. **Exact Observed Error / Sanitized SQLSTATE**:
9. **Primary & Secondary Classification (`CI-TRIAGE-03`)**:
10. **Evidence Tier (`DB-01`)**:
11. **Reproduction Status & Command (`CI-TRIAGE-04`)**:
12. **Root Cause Analysis (source + log lines)**:
13. **Fault Injection / Readback Audit (`DB-03`, `DB-04`, `DB-12` if applicable)**:
14. **Environment Parity Notes (`DATABASE_URL_SET`, Node/npm, mocks)**:
15. **Authorization Check (`CI-TRIAGE-10`)**:
16. **Proposed Minimal Fix / File Allowlist (or `NOT AUTHORIZED`)**:
17. **Regression Tests Required (happy + fail-closed)**:
18. **Verification & Prohibited-Shortcut Confirmation (`CI-TRIAGE-05`)**:
19. **Closure Status (`CI-TRIAGE-11`) & Next Owner Action**:
```

---

## Historical Case Studies (`CASE 01`–`CASE 08`)

### `CASE 01` — `CI #56` (`52956245902` / `PRC028-PW05`)
- **Identity**: Hosted CI #56, Run ID `52956245902`, failing test `PRC028-PW05`.
- **Classification**: `SYNCHRONIZATION_ASSUMPTION_DEFECT` (client preference convergence / A1/B/A2 assertion synchronization).
- **Evidence**: `CLIENT_WITH_MOCK_SERVER` / hosted Playwright failure investigated in `PREF-01A.2`.
- **Key Lesson**: Deterministic convergence assertions must wait on real observable state/network acknowledgements rather than fragile timing assumptions.

### `CASE 02` — `CI #57` (`52963044186` / `PREF01A2-PW01`)
- **Identity**: Hosted CI #57, Run ID `52963044186`, failing test `PREF01A2-PW01`.
- **Classification**: `DUPLICATE_DISPATCH_DEFECT` (duplicate midnight `PUT` dispatch ownership).
- **Evidence**: Addressed via root-cause dispatch ownership analysis in `PREF-01A.3` and queue-replacement ownership preservation in `PREF-01A.4`.
- **Key Lesson**: Never relax duplicate-request assertions; satisfy both requirements simultaneously — latest legitimate mutation must not be stranded, and equivalent mutations with a surviving owner must not emit redundant `PUT`s.

### `CASE 03` — `CI #59` (`53125057693` / Mocked PW Timeout)
- **Identity**: Hosted CI #59, Run ID `53125057693`, mocked Playwright step timed out at `165` passed / `29` remaining out of `194`.
- **Classification**: `CI_CAPACITY_TIMEOUT`.
- **Evidence**: Hosted CI step timeout (not an assertion defect); diagnosed in `ENG-03`.
- **Key Lesson**: Solve capacity bottlenecks by deterministic bounded partitioning, never by increasing timeouts, adding retries, or dropping tests (`CI-TRIAGE-05`, `CI-TRIAGE-09`).

### `CASE 04` — `CI #60` (`53129539664` / `ENG-03` Partitioned Green)
- **Identity**: Hosted CI #60, Run ID `53129539664`, `ENG-03` verification.
- **Classification**: `CI_WORKFLOW_CONFIG_DEFECT` remediation verified (`OWNER_ACCEPTED_CLOSED`).
- **Evidence**: `HOSTED_CI_VERIFIED` — mocked Playwright partitioned into exact totals `65 + 65 + 64 = 194/194`.
- **Key Lesson**: Enforce exact-count coverage reconciliation (`verify-ci-coverage.mjs` + `verify-playwright-ci-partitions.mjs --self-test`) so partitioning cannot silently lose or duplicate specs.

### `CASE 05` — `PREF01A5-SR05` (Simulated Server Qualification Gap)
- **Identity**: Independent review finding following `PREF-01A.5` (`PREF01A5-SR05`).
- **Classification**: `ENVIRONMENT_PARITY_GAP` / `TEST_HARNESS_DEFECT`.
- **Evidence**: Review identified simulated server tests were insufficient to qualify actual production controller behavior and real PostgreSQL semantics (`DB-07`, `DB-08`).
- **Key Lesson**: Qualify real production controllers and isolated real PostgreSQL where available, labeling controlled doubles honestly as `REAL_CONTROLLER_WITH_CONTROLLED_DB`.

### `CASE 06` — `CI #62` / `PREF01A51-PG05` (First-Write Concurrency Race)
- **Identity**: Hosted CI #62, Run ID `53274362405`, Persistence integration job `164982206338`, commit `737061114d86cd748df67c607f8fe93f883078d0`, test `PREF01A51-PG05` (`src/server/tests/prc02Postgres.test.ts:1752-1774`).
- **Classification**: `APPLICATION_RUNTIME_DEFECT`, `DATABASE_CONCURRENCY_DEFECT`.
- **Observed Failure**: Concurrent PUTs from `wA` and `wB` for a disposable user with **no pre-seeded `user_preferences` row** bypassed `needsUserRowLock` (`src/server/controllers/UserController.ts:1229,1274-1284`, preference-only partial write) and executed `SELECT` → empty → `INSERT`, hitting `user_preferences_pkey` duplicate key (`23505` / HTTP `500`).
- **Status**: **`OPEN — RUNTIME CONCURRENCY DEFECT`** (`NOT AUTHORIZED` to modify under `ENG-04`).
- **Key Lesson**: Always test first-write concurrency separately from existing-row concurrency (`DB-05`, `DB-06`).

### `CASE 07` — `CI #62` / `PREF01A51-PG08` (Fault-Injection Scope Contamination)
- **Identity**: Hosted CI #62, Run ID `53274362405`, Persistence integration job `164982206338`, commit `737061114d86cd748df67c607f8fe93f883078d0`, test `PREF01A51-PG08` (`src/server/tests/prc02Postgres.test.ts:1823-1854`).
- **Classification**: `TEST_HARNESS_DEFECT`, `FAULT_INJECTION_SCOPE_CONTAMINATION`.
- **Observed Failure**: Test replaced `db.transaction` with a fault-injecting `Proxy` throwing synthetic `55P03` after `cb(tx)`, called `GET /api/user/state` (`fetchStateAt(baseUrl, u.token)`, line `1846`) **inside** `try` **before** `finally` restored `db.transaction` (lines `1851-1852`), and asserted `getAfter.body.revision === 5` without checking `getAfter.status === 200`, failing with `undefined !== 5`.
- **Status**: **`OPEN — TEST HARNESS DEFECT`** (`NOT AUTHORIZED` to modify under `ENG-04`).
- **Key Lesson**: Always restore fault wrappers in `finally` before any readback (`DB-03`, `DB-12`), assert HTTP status before body fields (`DB-04`), and never treat synthetic post-callback exceptions as proven rollback (`DB-08`).

### `CASE 08` — `CI #62` / `PREF01A51-PG01..PG03` (Multi-Process Real-PG Qualification)
- **Identity**: Hosted CI #62, Run ID `53274362405`, Persistence integration job `164982206338`, commit `737061114d86cd748df67c607f8fe93f883078d0`, tests `PREF01A51-PG01`, `PREF01A51-PG02`, `PREF01A51-PG03` (`src/server/tests/fixtures/pref01a51RevisionWorker.ts`).
- **Classification**: Verified characterization (`REAL_MULTIPROCESS_WITH_REAL_PG`, `HOSTED_CI_VERIFIED` for those specific passing cases inside an overall **failed** CI #62 run).
- **Observed Behavior**: Warm process rev `32` rejects cold process rev `1`; reverse routing commits stale rev `1`; restart resets GET revision to `0` while PostgreSQL retains persisted preferences (`UserController.ts:62` process-local `userStateRevisions` `Map`; `schema.ts:208-216` no durable `state_revision` column).
- **Key Lesson**: Individual passing cases inside a failed job do **not** turn the job or run green (`CI-TRIAGE-08`, `DB-15`). Process-local revisions cannot enforce cross-process durability (`DB-09`).
