# DevGenie — AI Studio Engineering Workflow

## 1. Operating Model: Exported Snapshot Without `.git/`

Google AI Studio workspaces commonly run as exported snapshots with:
- Full local filesystem read/write and shell/build/test execution.
- **No `.git/` directory** (`HAS_DOT_GIT=false`), no Git push permissions, and no `gh` CLI authentication.
- No live PostgreSQL (`DATABASE_URL`), no live `E2B_API_KEY`, and no deployment credentials.
- No guaranteed native skill-loader integration.

Treat these as normal operating conditions:
- Never run `git init` or fabricate commit SHAs, branch status, or diffs.
- Never claim hosted GitHub Actions CI passed for local unpushed edits.
- Report `PASS`, `FAIL`, `BLOCKED`, and `NOT EXECUTED` honestly per check.

## 2. Native Skill Loading vs Instruction-Based Loading (`R53`)

| Mode | Where It Applies | How It Works |
|---|---|---|
| **Native skill loading** | Runtimes with built-in skill discovery (**not** assumed or claimed in AI Studio snapshots) | Tool host auto-mounts `SKILL.md` directories |
| **Instruction-based loading + deterministic bootstrap (DevGenie baseline)** | Google AI Studio exported snapshots & hosted CI | Run `npm run bootstrap:skills` (restores missing pinned assets) → `npm run verify:skills` → read `docs/engineering/skills/skill-routing.md` → load only matched `agents/skills/<id>/SKILL.md` + `PROJECT_NOTES.md` |

All 9 reviewed skills under `agents/skills/` are instruction-only Markdown files from 4 approved GitHub repositories (`vercel-labs/skills`, `obra/superpowers`, `anthropics/skills`, `github/awesome-copilot`) at immutable 40-char commit SHAs with verified MIT or Apache-2.0 licenses and SHA-256 checksums for **both** `SKILL.md` and `LICENSE*` recorded in `docs/engineering/skills/skill-registry.json`. Zero unreviewed third-party executable scripts are vendored.

Every future engineering task begins by:
1. Reading `AGENTS.md` and canonical roadmap/state docs.
2. Checking `docs/engineering/skills/skill-registry.json` and `docs/engineering/skills/skill-routing.md`.
3. Restoring missing approved assets via `npm run bootstrap:skills` (zero downloads if valid assets already exist; offline failures report actionable diagnostics).
4. Verifying skill integrity via `npm run verify:skills`.
5. Selecting relevant skills automatically using `docs/engineering/skills/skill-routing.md`.
6. Loading only relevant `SKILL.md` + `PROJECT_NOTES.md` instructions.
7. Applying the selected engineering procedures (use `find-skills` when coverage is insufficient; require provenance, compatibility, license, and SHA-256 integrity review before registering new skills).
8. Reporting skills actually applied in the final handoff report.

## 3. Tracked Source Files vs Reproducible Reviewed Assets (`R49` / `R53`)

AI Studio snapshot exports may omit files created via shell commands (confirmed in hosted CI run `50620144525`). Therefore DevGenie separates:
- **Required tracked source files** (must always exist in checkout/export): `AGENTS.md`, `.gitignore`, `package.json`, `package-lock.json`, `.github/workflows/ci.yml`, `docs/engineering/skills/skill-registry.json`, `docs/engineering/skills/skill-routing.md`, the 4 `docs/engineering/skills/notes/<id>/PROJECT_NOTES.md` files, `scripts/bootstrap-skills.mjs`, `scripts/verify-skill-registry.mjs`, `scripts/verify-portability.mjs`, and core source/test/config files.
- **Reproducible reviewed assets** (may be absent pre-bootstrap; must exist and pass SHA-256 verification after `npm run bootstrap:skills`): the 9 pinned `SKILL.md` files and 9 pinned `LICENSE*` files.

Root `.gitignore` excludes the generated `/agents/` cache and keeps `.gemini/`, `/.claude/`, `/agent/`, `GEMINI.md`, `skills-lock.json`, `.env*`, caches, temp files, and private tool settings excluded. Never commit `.gemini/settings.json` or expose `NOTION_PAT`.

## 4. Verification Before Handoff

1. Run `npm run bootstrap:skills` (use `--offline` to verify a fully vendored offline cache without network access; use `--repair` only when intentionally replacing corrupted files from pinned upstream commits).
2. Run `npm run verify:skills` after any workflow, routing, or skill update.
3. Run `npm run verify:portability` (or `-- --pre-bootstrap` before restoration in an initial checkout; snapshot mode honestly reports `gitTrackingVerified: false`).
4. Run `npm run verify:ci` (`bootstrap:skills`, `verify:skills`, `verify:portability`, typecheck, unit, security, sandbox-security, regressions, R39–R45, R46–R48, R49–R52, R53, sentinel build, build-security, bundle budget, serverless smoke).
5. Run mocked Playwright sequentially (via `node scripts/playwright-ci-partitions.mjs plan`, `run --group group-a|group-b|group-c`, and `node scripts/verify-playwright-ci-partitions.mjs verify`, or `npx playwright test --reporter=list` for targeted runs) and remove transient outputs (`test-results/`, `playwright-report/`, `blob-report/`, `playwright/.auth/`, `storageState*.json`, `playwright-state*.json`, `*.trace.zip`, `*.tmp.png`).
6. Run `node scripts/report-npm-audit.mjs` (informational baseline; never blindly run `npm audit fix --force`).
7. Confirm `dist/`, `server-build/`, and `api/index.js` contain **no** `agents/`, `AGENTS.md`, `docs/brain/`, or `aistudio` screenshot artifacts (note: AI Studio chat image uploads land in `public/assets/aistudio/` and must be removed if unreferenced).
8. Confirm `src/server/tests/agentActivityPersistence.test.ts` remains untouched.
9. **Final export hygiene check (`LFR-R1-02` / `PRC-01-B`)**:
   - Treat user-uploaded screenshots as task context unless explicitly intended as application assets; never place reference screenshots into publicly served application directories (`public/` or `dist/`).
   - Inspect newly introduced `public/` assets before handoff.
   - After **all** implementation, documentation edits, builds, and test cleanup, execute `npm run verify:portability` as the final repository verification command (use `-- --strict-env` when preparing a manual archive outside the sandbox). It checks `public/`, `dist/`, accidental `Paste_*` files outside `docs/archive/aistudio/`, private `.env*` files (never reading/printing contents), and transient Playwright artifacts without deleting files.
   - Explicitly resolve any failed security or export hygiene check or report it as a blocker; never claim the workspace is ready for export while a known forbidden public artifact remains.

## 5. Historical CI Reference

- `50457053497` (`6f8d752c3ef23456503bfa77e4b2a3bd4ab0d6ac`): **`FAILED`** at `npm ci` (`@playwright/test@1.66.1` lockfile mismatch).
- `50460252496` (`5dc9d15f74542ff0b8e456e5b75c9405526e36d0`): **`SUCCESS`** (`R39`–`R45` lockfile reconciled; hosted Playwright `11/11` passed in `18.6s`).
- `50461842616` (`7d462d105a7530e3eb97aeb76e5e198a9dfbaef2`, job `155702986451`): **`FAILED`** in `test:review-r46-r48` (`Missing skill registry file: .agents/skill-registry.json` at `p01ReviewR46R48.test.ts:463` due to `.gitignore` excluding `.agents/`).
- `50620144525` (`f4e76c79a32565451096a65d788d79a6bdc42a2e`, job `156195711094`): **`FAILED`** because AI Studio snapshot exports dropped the 9 upstream `SKILL.md` and 9 `LICENSE*` files while keeping `AGENTS.md`, `.agents/skill-registry.json`, `.agents/skill-routing.md`, and the 4 `.agents/skills/<id>/PROJECT_NOTES.md` files (resolved in `R53` via deterministic hash-verified `scripts/bootstrap-skills.mjs`).
- `51770274248` (`b213c51d4e57bfa8ab777eb1850ce683a8124d8c`, **HISTORICAL ONLY**): verification job `160045718433` **`FAILED`** (`Forbidden path in public/: public/assets/aistudio/image_9c563855.png`); PostgreSQL integration job `160045718807` **`PASSED`** (`28/28` real-PG Playwright). Resolved by **`LFR-R1` / `LFR-R1.2`** (`a71dfab20efd2dc7e24a7debc6e392f411bfc026`, CI **`51833560829`** `SUCCESS`).

## 6. Reusable AI Studio Bootstrap Prompt

Paste this short prompt at the start of future DevGenie tasks in AI Studio:

```text
Before editing, read AGENTS.md, docs/engineering/skills/skill-registry.json, docs/engineering/skills/skill-routing.md,
IMPLEMENTATION_PLAN.md, docs/TECHNICAL_DEBT.md, and docs/brain/pages/{Project State,Tasks,Decisions}.md.
Run npm run bootstrap:skills (only missing approved files downloaded; SHA-256 verified)
and npm run verify:skills. Select and load only matched agents/skills/<id>/SKILL.md
(and PROJECT_NOTES.md). Use find-skills if coverage is insufficient; require provenance,
compatibility, license, and checksum review before registering new skills.
Respect workspace constraints (no .git fabrication, no git push, no unreviewed global
installs, USE_EXECUTION_TOOLS=false, SANDBOX_PROVIDER=e2b). Report skills applied,
reproduce root causes first, add deterministic regression tests, verify with
npm run verify:portability, npm run verify:ci, and Playwright (cleaning test-results/),
report PASS/FAIL/BLOCKED/NOT EXECUTED separately, and never self-accept owner gates.
```

## 7. Owner-Approved API Key Testing Policy (2026-12-23)

When executing authorized live model smoke checks outside Google AI Studio:
- Use **one** eligible owner-approved free Google Flash Lite credential per live smoke flow.
- Switch to a backup approved credential **only** when the active credential hits a quota/rate limit.
- **Never** automatically rotate keys silently, retry across unapproved providers/tiers, or expose raw/masked key secrets in logs, screenshots, CI summaries, or documentation.
- **Never** run live model or production database tests inside Google AI Studio exported snapshot workspaces (`HAS_DOT_GIT=false`).

## 8. Feature-Impact Review, In-Place Context Refresh & `LFR-01`–`LFR-10` Status (`2026-12-24`)

- At the start of every task in a locked AI Studio conversation, read [`docs/brain/CURRENT_CONTEXT.md`](../brain/CURRENT_CONTEXT.md) first (see `AGENTS.md` Section 5).
- Before applying targeted fixes, review affected existing features (model key-alias badges, selector/composer/context-window parity, Stop/edit/regenerate metadata, and History Archive hydration) and pair fixes with deterministic regression tests.
- The owner-authorized **`LFR-01`–`LFR-10` Legacy Feature Audit** and **`LFR-R1` / `LFR-R1.1` / `LFR-R1.2` CI Export Hygiene & Feature Traceability corrections** (`public/assets/aistudio/image_9c563855.png` removed; unified read-only, symlink-safe `scanExportHygiene()` with workspace-scoped `WORKSPACE_SKIP_DIR_NAMES`; `R53.8`–`R53.11` tests; 100-row checklist cross-reference in `FEATURE_INVENTORY.md`) are **`ACCEPTED / CLOSED`** (`a71dfab20efd2dc7e24a7debc6e392f411bfc026`, CI `51833560829` `SUCCESS`, scanner `20/20 PASS`; `LFR-R1.1` accepted as superseded corrective iteration). Strategic proposals live in [`docs/PRODUCT_ROADMAP.md`](../PRODUCT_ROADMAP.md) (`PROPOSED / PENDING OWNER APPROVAL`). **Legacy recovery implementation, Batch B, `P01-A-03`–`P12`, and `P01-B-01` code/schema work remain paused** until explicitly authorized by the owner.

## 9. Engineering Asset Recovery & Snapshot Preflight (`PRC-02.4-02`, `2026-12-27`)

- **Incident Reference**: Hosted CI run `36` / ID [`52140067165`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/52140067165) (`81e57c679a49ef43e08092a5f8e690a41d8802ee`, verify job `161226698802`) failed due to missing `.agents/skill-registry.json`. PostgreSQL job `161226698660` passed (`PRC-02` PG `12/12`, DB PW `28/28`, `LIVE-R72-PW05`, `PRC02-PG-11`, `PRC02-PG-12`).
- **Observed Facts vs. Hypotheses**:
  - *Confirmed repository fact*: Known-good commit `88ad65a689cd61c7f33d99a6b5cda3d01145fbab` retains all 6 tracked `.agents/*` files (`.agents/skill-registry.json`, `.agents/skill-routing.md`, and the 4 `.agents/skills/<id>/PROJECT_NOTES.md` files).
  - *Confirmed local snapshot fact*: Prior to `PRC-02.4-01` recovery, the 4 empty skill subdirectories existed under `.agents/skills/`, while all 6 tracked files were absent.
  - *Consistent platform behavior*: AI Studio snapshot exports have previously dropped dot-directory or shell-written assets (historical CI `50620144525`).
  - *Unverified hypothesis*: Exact internal exporter filter/sync rule responsible for omitting the 6 files in `81e57c67` cannot be inspected from inside the snapshot (`HAS_DOT_GIT=false`, no export manifest API).
- **Mandatory Recovery & Preflight Procedure**:
  1. Verify presence and SHA-256 of the 6 tracked files under `docs/engineering/skills/` before starting engineering tasks.
  2. If any are missing in a snapshot, restore byte-for-byte from a pinned known-good GitHub commit (`raw.githubusercontent.com/DZT711/GeminiDevChatbot/<sha>/<path>`) and verify SHA-256 checksums immediately post-write (never overwrite or edit `skill-registry.json`, `skill-routing.md`, or `PROJECT_NOTES.md` heuristically).
  3. Run `npm run bootstrap:skills` (`9` skills / `18` assets) → `npm run verify:skills` → `npm run verify:portability`.
  4. Never declare a snapshot export-ready while any required tracked source file is missing; explicitly record:
     - `LOCAL_FILES_VERIFIED` — once all 6 files pass local SHA-256 and `verify:skills` + `verify:portability`.
     - `EXPORT_PERSISTENCE_UNCONFIRMED` — when platform export manifest inspection is unavailable from inside the sandbox.
     - `REMOTE_GIT_CONFIRMATION_PENDING` — until the owner pushes/syncs and hosted GitHub Actions CI passes on the exact commit SHA.


## ENG-02B — Verify tracked sources after sync

Recover only from a pinned ENG-02B or later commit with the same layout. The registry and routing live under `docs/engineering/skills/`. Follow each `notesPath` for project notes. Never recover these from the generated cache. A clean checkout may lack `agents/` entirely. Bootstrap recreates only the pinned downloads.
After importing into AI Studio and again after a genuine workspace recreation, compare the two control files and four project notes with the pinned commit before bootstrap. Inspect the export diff for deletions or unexpected generated files before syncing. Verify the same six paths and hashes on GitHub after an authorized round trip. A local or hosted CI pass alone does not prove snapshot persistence.

## 10. Conditional Preflight Checklists & Mandatory Reading Receipt (`ENG-04`)

Apply the relevant checklist below alongside [`DATABASE_TESTING_RULES.md`](./DATABASE_TESTING_RULES.md) and [`CI_FAILURE_TRIAGE.md`](./CI_FAILURE_TRIAGE.md) (instruction-based loading; grants no extra edit authority).

- **Before DB / Persistence / Fault-Injection Work**:
  - [ ] Read `DATABASE_TESTING_RULES.md` (`DB-01`–`DB-15`).
  - [ ] Confirm environment safety & exact flags (`DATABASE_URL_SET`, `TEST_DATABASE_URL_SET`, disposable target only; `DB-02`).
  - [ ] Audit `SELECT→INSERT`, `SELECT→UPDATE`, lock scope/ordering, and process-local maps (`DB-05`, `DB-06`, `DB-09`).
  - [ ] Verify fault-injection `finally` restoration precedes all readbacks/cleanups and HTTP status asserts precede body reads (`DB-03`, `DB-04`, `DB-12`).
- **Before CI Failure Correction**:
  - [ ] Read `CI_FAILURE_TRIAGE.md` (`CI-TRIAGE-01`–`CI-TRIAGE-12`, plus `DATABASE_TESTING_RULES.md` if DB-related).
  - [ ] Record exact Run #, Run ID, Job ID(s), commit SHA, failing step/test IDs, and downstream `NOT_REACHED` steps (`CI-TRIAGE-01`, `CI-TRIAGE-08`).
  - [ ] Classify root cause using exact 15-label taxonomy (`CI-TRIAGE-03`) and reproduce before editing (`CI-TRIAGE-04`).
  - [ ] Verify authorization type matches edit scope; if out of scope, emit a 10-field proposal instead of editing (`CI-TRIAGE-10`).
- **After Implementation / Before Handoff**:
  - [ ] Confirm zero false-green shortcuts (no raised timeouts/retries, sleeps, skipped tests, weakened assertions; `CI-TRIAGE-05`, `DB-10`).
  - [ ] Tag every check honestly (`DB-01`, `DB-15`, `CI-TRIAGE-11`); use `IMPLEMENTED — REAL POSTGRESQL VERIFICATION PENDING` if real PG did not execute.
  - [ ] Run `npm run verify:skills` and run **`npm run verify:portability`** as the strictly final hygiene check (clean transient Playwright dirs first).

### Mandatory Reading Receipt Template (10 Fields)

```markdown
1. Task ID & Authorization Type (`CI-TRIAGE-10`):
2. Baseline Commit SHA / `HAS_DOT_GIT` Status:
3. Relevant Triggers Matched (`DB` / `CI_FAILURE` / `BOTH` / `NONE`):
4. Canonical Policy Docs Read (`DATABASE_TESTING_RULES.md` / `CI_FAILURE_TRIAGE.md` / `N/A`):
5. Matched Registered Skill IDs (`skill-routing.md`):
6. Skill Bootstrap & Registry Status (`bootstrap:skills` / `verify:skills`):
7. `CURRENT_CONTEXT.md` & `Lessons.md` Checked:
8. Environment Parity Flags (`DATABASE_URL_SET`, `TEST_DATABASE_URL_SET`, `E2B_API_KEY_SET`, `NOTION_PAT_SET`):
9. Out-of-Scope Boundaries Confirmed Untouched:
10. Historical Failure Context Verified (e.g., `CI #62` `53274362405` if relevant):
```

