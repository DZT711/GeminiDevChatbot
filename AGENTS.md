# DevGenie Engineering Instructions (`AGENTS.md`)

> **Canonical Roadmap Authority**: [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md) (`P00–P12` roadmap; `P01-A-01` and `P01-A-02` are **OWNER ACCEPTED**; `P01-A-03`–`P12` remain paused until explicit owner authorization).  
> **Local Brain & Debt**: `docs/TECHNICAL_DEBT.md`, `docs/brain/pages/Project State.md`, `docs/brain/pages/Tasks.md`, `docs/brain/pages/Decisions.md`.  
> **Skill Routing**: [`docs/engineering/skills/skill-routing.md`](./docs/engineering/skills/skill-routing.md) and [`docs/engineering/skills/skill-registry.json`](./docs/engineering/skills/skill-registry.json).  
> **Conditional Engineering Policies (`ENG-04`)**: [`docs/engineering/DATABASE_TESTING_RULES.md`](./docs/engineering/DATABASE_TESTING_RULES.md) · [`docs/engineering/CI_FAILURE_TRIAGE.md`](./docs/engineering/CI_FAILURE_TRIAGE.md).

---

## 1. Mandatory Engineering Verification Policy (12 Principles)

1. **Evidence Before Completion**: Never claim a fix, test, build, or check passed without fresh command output and exit code from the current task.
2. **Root Cause First**: Reproduce the defect and identify the underlying root cause before editing production code. Never apply symptom patches over unknown causes.
3. **Regression Tests First or Alongside**: Add deterministic, table-driven regression tests covering both happy paths and fail-closed edge cases for every defect corrected.
4. **Clean `npm ci` Verification on Manifest Changes**: Whenever `package.json` or `package-lock.json` dependencies change, verify reproducibility with a clean `npm ci` under the CI-supported Node.js/npm versions (never rely solely on incremental `npm install`, and never run `npm audit fix --force` blindly).
5. **No False-Green Verification**: Never weaken production security checks, soften assertions, swallow errors, or broaden fallback behavior just to turn a suite green.
6. **Honest Status Classification**: Report every verification check separately as `PASS`, `FAIL`, `BLOCKED`, or `NOT EXECUTED`. Never merge mocked E2E, unit suites, and live integration checks into one headline count.
7. **Environment Parity**: Clearly state runtime differences between local AI Studio snapshots and hosted GitHub Actions CI (Node/npm versions, unset `DATABASE_URL`/`E2B_API_KEY`, mocked backends, OS/browser availability).
8. **Exported File Review & Final Hygiene Check (`LFR-R1`)**: After **all** edits, builds, and Playwright runs (and cleanup of transient dirs), run `npm run verify:portability` as the final export hygiene check. Confirm transient outputs (`test-results/`, `playwright-report/`, `blob-report/`, `playwright/.auth/`, `storageState*.json`, `playwright-state*.json`, `*.trace.zip`, `*.tmp.png`), forbidden `public/`/`dist/` AI Studio artifacts, accidental `Paste_*` files outside `docs/archive/aistudio/`, and dev artifacts (`agents/`, `AGENTS.md`, `docs/brain/`) are excluded from `dist/` and server bundles, and unmodified sentinel files (e.g., `src/server/tests/agentActivityPersistence.test.ts`) retain their baseline hash. Never silently delete files or read/print `.env*` contents.
9. **No Stale Evidence**: Historical CI runs and prior test outputs do **not** validate subsequent edits. Always tie evidence to the exact code revision or local workspace state inspected.
10. **No Self-Acceptance**: Agents cannot approve or close owner-gated milestones (`P01-A-03+`, independent reviews, broad `P03-A` redesigns). Leave pending owner review clearly marked.
11. **No Git Assumptions in Exported Snapshots**: AI Studio workspaces may lack `.git/` (`HAS_DOT_GIT=false`). Do not run `git init`, `git push`, or fabricate commit SHAs or diffs; report missing Git metadata honestly.
12. **Historical CI Awareness**: Preserve verified historical hosted GitHub Actions context accurately — specifically:
    - Run **`50457053497`** (`6f8d752c3ef23456503bfa77e4b2a3bd4ab0d6ac`): **`FAILED`** at `npm ci` due to missing Playwright lockfile entries (`@playwright/test@1.66.1`).
    - Run **`50460252496`** (`5dc9d15f74542ff0b8e456e5b75c9405526e36d0`): **`SUCCESS`** after lockfile reconciliation (R39–R45; hosted Playwright `11/11` passed in `18.6s`).
    - Run **`50461842616`** (`7d462d105a7530e3eb97aeb76e5e198a9dfbaef2`, job `155702986451`): **`FAILED`** in `test:review-r46-r48` (`Missing skill registry file: .agents/skill-registry.json` at `p01ReviewR46R48.test.ts:463`) because `.gitignore` excluded `.agents/` (fixed in `R49` via selective allowlisting).
    - Run **`50620144525`** (`f4e76c79a32565451096a65d788d79a6bdc42a2e`, job `156195711094`): **`FAILED`** because AI Studio snapshot exports dropped the 9 upstream `SKILL.md` and 9 upstream `LICENSE*` files downloaded via shell tools even with `.gitignore` allowlisting (fixed in `R53` via deterministic hash-verified `scripts/bootstrap-skills.mjs`).
    - Run **`51770274248`** (`b213c51d4e57bfa8ab777eb1850ce683a8124d8c`): verification job `160045718433` **`FAILED`** (`Forbidden path in public/: public/assets/aistudio/image_9c563855.png`); PostgreSQL integration job `160045718807` **`PASSED`** (`28/28` real-PG Playwright). Fixed locally in **`LFR-R1`** (awaiting independent review & hosted CI).
    - Run **`53274362405`** (`CI #62`, `737061114d86cd748df67c607f8fe93f883078d0`, `PREF-01A.5.1`, `OWNER_SUPPLIED_INDEPENDENT_REVIEWER_EVIDENCE`): **`FAILURE`** — Verify job `164982206133` **`SUCCESS`** (Mocked PW `70+70+70 = 210/210`); Persistence integration job `164982206338` **`FAILURE`** (PG PRC-02 `31 passed, 2 failed`: `PREF01A51-PG05` first-write `user_preferences_pkey` race & `PREF01A51-PG08` un-restored fault-injection `Proxy`; PG Playwright **`NOT_REACHED`**). Previous baseline: `6852727aedfda5f4f7eb7c9f156d444745ba59d3` (`CI #61`, run `53136289288` **`SUCCESS`**).
    - Prior owner-accepted baselines: `P01-A-01` (`d0a43874` / CI `49842962887`), `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`).

---

## 2. Automatic Skill Bootstrap & Routing Procedure (`R53` — No Native CLI Assumption)

Every engineering task MUST begin by executing these 8 steps:

1. **Read project instructions**: `AGENTS.md`, `IMPLEMENTATION_PLAN.md`, `docs/TECHNICAL_DEBT.md`, and `docs/brain/pages/{Project State,Tasks,Decisions}.md`.
2. **Check the skill registry**: Inspect `docs/engineering/skills/skill-registry.json` and `docs/engineering/skills/skill-routing.md`.
3. **Restore missing approved assets where necessary**: Run `npm run bootstrap:skills` (downloads only missing approved `SKILL.md` / `LICENSE*` assets from immutable pinned 40-char GitHub commit SHAs with SHA-256 verification before atomic writes; zero downloads when valid files already exist; never requires credentials).
4. **Verify skill integrity**: Run `npm run verify:skills` (enforces schema, provenance, license source path, license SHA-256, `SKILL.md` SHA-256, frontmatter, and routing).
5. **Select relevant skills automatically** using the deterministic routing table in `docs/engineering/skills/skill-routing.md`.
6. **Load only relevant skill instructions** (`agents/skills/<skill-id>/SKILL.md` and the registry’s `notesPath`, if present) via progressive disclosure.
7. **Apply the selected engineering procedures** (never run `npx skills add ... -g -y` or execute unreviewed third-party scripts; use `find-skills` when coverage is insufficient, and review provenance, compatibility, license, and SHA-256 integrity before registering any new external skill).
8. **Report skills actually applied** honestly in the final verification summary.

> **Important**: Native AI Studio automatic skill loading is **not** assumed or claimed; DevGenie relies on instruction-based routing backed by deterministic hash-verified restoration (`scripts/bootstrap-skills.mjs`).

### Conditional Policy Reading Gate (`ENG-04`)

In addition to the 8-step skill routing procedure above, load the matching canonical engineering policy **before** designing or editing:
- **Database / PostgreSQL / Drizzle / persistence controller / fault-injection / multi-process worker triggers** → read [`docs/engineering/DATABASE_TESTING_RULES.md`](./docs/engineering/DATABASE_TESTING_RULES.md) (`DB-01`–`DB-15`).
- **CI failure / regression triage / flake-vs-defect / test-partition / authorization-boundary triggers** → read [`docs/engineering/CI_FAILURE_TRIAGE.md`](./docs/engineering/CI_FAILURE_TRIAGE.md) (`CI-TRIAGE-01`–`CI-TRIAGE-12`, `CASE 01`–`CASE 08`).
- **Both triggers** (e.g., PostgreSQL CI failure) → read **both** documents.
- **Unrelated frontend, copy, or standalone documentation work** → unaffected (skip unnecessary policy reads).
- **Authority boundary**: These policies supplement registered skills via instruction-based loading and grant **zero** extra authorization to modify runtime code, schemas, tests, CI workflows, or deployments.

---

## 3. Repository & Security Guardrails

- **Developer Brain Isolation (`ADR-P00-002` / Invariant 17)**: Never inject `docs/brain/`, `docs/engineering/skills/`, `agents/`, or `AGENTS.md` into runtime chat prompts or public `dist/` assets.
- **Sandbox & Tool Execution Safety**: Keep `USE_EXECUTION_TOOLS=false` and `SANDBOX_PROVIDER=e2b` in tests/CI unless explicitly authorized with a live key. Never reintroduce host `child_process`, `os.tmpdir()`, host `fs`, or Judge0 fallbacks.
- **Fail-Closed Authorization & Pricing**:
  - Distinguish unrestricted (`null`/`undefined` on verified owned key) from explicit allowlist (any array including `[]` or all-`OFF:`) and unavailable metadata (missing DB, DB error, non-owned key -> `'unavailable'`). Deny (`OFF:`) always wins over enabled duplicates.
  - Validate pricing strictly via shared `src/shared/pricingPolicy.ts` (`'free' | 'paid' | 'unknown'`). Malformed, negative, `null`, boolean, `NaN`, `Infinity`, empty/whitespace, object, or **underflowed positive** decimal/scientific strings (e.g., `"1e-400"`, `"1e-9999"`) must return `'unknown'`, never `'free'`.
- **Untouched Baseline Test**: Keep `src/server/tests/agentActivityPersistence.test.ts` unmodified (`sha256: f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **ENG-02B**: Track the six engineering sources under `docs/engineering/skills/`. Ignore the generated `/agents/` cache. Never commit credentials, downloaded code or private tool settings. Run `npm run verify:portability` before handoff.
- **Feature-Impact Review Rule (`R7.1-06`)**: Before patching bugs or refactoring shared state/persistence/UI code, explicitly check affected existing features — including message key-alias suffixes, model selector / composer chip / context-window parity, Stop/edit/regenerate metadata, and History Archive recovery — and add regression assertions so fixes never silently regress working legacy behavior.
- **Never** expose credentials, touch `.gemini/settings.json`, push to Git, deploy, alter Vercel env vars, or run destructive DB migrations.

---

## 4. Standard Verification Commands

```bash
npm run bootstrap:skills
npm run verify:skills
npm run verify:portability
npm run typecheck
npm run test:unit
npm run test:security
npm run test:sandbox-security
npm run test:regressions
npm run test:review-r39-r45
npm run test:review-r46-r48
npm run test:review-r49-r52
npm run test:review-r53
npm run verify:ci
npx playwright test --reporter=list
node scripts/report-npm-audit.mjs
```

---

## 5. In-Place Context Refresh Policy (Single Locked AI Studio Conversation)

Because Google AI Studio workspaces operate inside a single persistent conversation that cannot be reset while keeping project files, every new task MUST follow this instruction-driven refresh discipline (this does **not** erase model context or claim native AI Studio memory features):

1. Read [`docs/brain/CURRENT_CONTEXT.md`](./docs/brain/CURRENT_CONTEXT.md) first to anchor on the active milestone, verified commit SHA, hosted CI baseline, unpushed local deltas, and owner decisions.
2. Treat older chat turns as **historical** whenever they conflict with `CURRENT_CONTEXT.md`, `IMPLEMENTATION_PLAN.md`, `AGENTS.md`, or current source files.
3. Inspect live workspace source files directly before editing or making claims about feature status.
4. Keep `CURRENT_CONTEXT.md`, `FEATURE_INVENTORY.md`, `docs/LEGACY_FEATURE_AUDIT.md`, `docs/TOOL_CAPABILITY_MATRIX.md`, `docs/FEATURE_RECOVERY_PLAN.md`, and `docs/FEATURE_REGRESSION_MATRIX.md` aligned whenever a significant milestone, baseline commit, CI run, or owner decision changes.
5. Never silently discard historical records, accepted baselines (`P01-A-01`, `P01-A-02`), `ADR-001`–`005`, `ADR-P00-001`–`009`, or any of the `56` `LEG-*` entries in `docs/LEGACY_ROADMAP_RECONCILIATION.md`.
6. Never assume Notion Brain (`docs/brain/` external mirror) is readable or writable without explicit credentials and authorization; record `NOTION_READ_BLOCKED` honestly.
7. Separate engineering skills (`agents/skills/*`) from runtime product Skills Lab (`SkillsView.tsx` / `activeSkillIds`) in all audits and docs.
8. Disclose any unpushed local workspace deltas (e.g., edits absent from the latest hosted-verified GitHub commit) explicitly in reports and `CURRENT_CONTEXT.md`.
9. Verify local links, sentinel SHA-256, `npm run verify:skills`, and run **`npm run verify:portability` as the final export hygiene check** after all edits, builds, and test cleanup before handing off documentation or code checkpoints.
10. Keep `CURRENT_CONTEXT.md` compact (~150–250 lines) so it stays fast and reliable as the first read of every turn.

---

## 6. Post-Task Self-Learning & Autonomous Memory Management Rule

> **Standing Owner Authorization (`2026-12-26`)**: The project owner authorizes the agent to **read, write, deduplicate, consolidate, archive stale entries, and sync** developer memory (`docs/brain/pages/Lessons.md` and Notion **Lessons & Bug Memory** / **Agent Learning Log** via `scripts/sync-lessons-to-notion.ts`) automatically on **every task** without asking per edit. Runtime isolation (`ADR-P00-002` / Invariant 17) remains strictly enforced.

To avoid repeating mistakes across tasks inside this workspace:

1. **Before matching edits**, skim [`docs/brain/pages/Lessons.md`](./docs/brain/pages/Lessons.md) for relevant prior mistakes and prevention rules (especially for auth/keys, provider adapters, persistence, CI hygiene, and shared UI components).
2. **After every task** (bug fix, regression, CI failure, feature change, or avoidable mistake), follow [`docs/engineering/SELF_LEARNING_SKILL.md`](./docs/engineering/SELF_LEARNING_SKILL.md) to keep memory accurate and lean:
   - Append one concise, factual lesson (`Mistake`, `Prevention Rule`, `Guard`) when a reusable pitfall, root cause, or constraint was uncovered.
   - Deduplicate overlapping entries, tighten outdated rules, and move superseded entries to an archived subsection instead of letting stale prose pile up (never delete verified history silently).
3. **Sync to Notion Cloud Brain automatically (when configured)**: Run `npx tsx scripts/sync-lessons-to-notion.ts --from-lessons --dry-run` to confirm sanitized output, then `npx tsx scripts/sync-lessons-to-notion.ts --from-lessons` to persist missing lessons (deduplicated by title) into Notion **Lessons & Bug Memory** with an **Agent Learning Log** audit entry. Report `NOTION_SYNC_SKIPPED` honestly when `NOTION_PAT` or the DB map is unavailable.
4. **Promote repeated mistakes to automated guards**: if a lesson occurs twice or more, enforce it with a deterministic regression test, strict type check, or fail-closed runtime guard rather than prose alone.
5. **Strict safety & isolation boundaries**: never write API keys, tokens, `.env` values, raw chat transcripts, or PII to `Lessons.md` or Notion; never bypass `BrainGovernance.sanitizeForBrain()`; never modify `src/server/tests/agentActivityPersistence.test.ts`; and never inject `Lessons.md`, `docs/brain/`, or `SELF_LEARNING_SKILL.md` into user-facing runtime chat prompts or `dist/`.
