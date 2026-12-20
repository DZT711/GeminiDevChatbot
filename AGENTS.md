# DevGenie Engineering Instructions (`AGENTS.md`)

> **Canonical Roadmap Authority**: [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md) (`P00–P12` roadmap; `P01-A-01` and `P01-A-02` are **OWNER ACCEPTED**; `P01-A-03`–`P12` remain paused until explicit owner authorization).  
> **Local Brain & Debt**: `docs/TECHNICAL_DEBT.md`, `docs/brain/pages/Project State.md`, `docs/brain/pages/Tasks.md`, `docs/brain/pages/Decisions.md`.  
> **Skill Routing**: [`.agents/skill-routing.md`](./.agents/skill-routing.md) and [`.agents/skill-registry.json`](./.agents/skill-registry.json).

---

## 1. Mandatory Engineering Verification Policy (12 Principles)

1. **Evidence Before Completion**: Never claim a fix, test, build, or check passed without fresh command output and exit code from the current task.
2. **Root Cause First**: Reproduce the defect and identify the underlying root cause before editing production code. Never apply symptom patches over unknown causes.
3. **Regression Tests First or Alongside**: Add deterministic, table-driven regression tests covering both happy paths and fail-closed edge cases for every defect corrected.
4. **Clean `npm ci` Verification on Manifest Changes**: Whenever `package.json` or `package-lock.json` dependencies change, verify reproducibility with a clean `npm ci` under the CI-supported Node.js/npm versions (never rely solely on incremental `npm install`, and never run `npm audit fix --force` blindly).
5. **No False-Green Verification**: Never weaken production security checks, soften assertions, swallow errors, or broaden fallback behavior just to turn a suite green.
6. **Honest Status Classification**: Report every verification check separately as `PASS`, `FAIL`, `BLOCKED`, or `NOT EXECUTED`. Never merge mocked E2E, unit suites, and live integration checks into one headline count.
7. **Environment Parity**: Clearly state runtime differences between local AI Studio snapshots and hosted GitHub Actions CI (Node/npm versions, unset `DATABASE_URL`/`E2B_API_KEY`, mocked backends, OS/browser availability).
8. **Exported File Review**: Before claiming completion, confirm transient outputs (`test-results/`, `playwright-report/`, `blob-report/`, temp logs) are absent, dev artifacts (`.agents/`, `AGENTS.md`, `docs/brain/`) are excluded from `dist/` and server bundles, and unmodified sentinel files (e.g., `src/server/tests/agentActivityPersistence.test.ts`) retain their baseline hash.
9. **No Stale Evidence**: Historical CI runs and prior test outputs do **not** validate subsequent edits. Always tie evidence to the exact code revision or local workspace state inspected.
10. **No Self-Acceptance**: Agents cannot approve or close owner-gated milestones (`P01-A-03+`, independent reviews, broad `P03-A` redesigns). Leave pending owner review clearly marked.
11. **No Git Assumptions in Exported Snapshots**: AI Studio workspaces may lack `.git/` (`HAS_DOT_GIT=false`). Do not run `git init`, `git push`, or fabricate commit SHAs or diffs; report missing Git metadata honestly.
12. **Historical CI Awareness**: Preserve verified historical hosted GitHub Actions context accurately — specifically:
    - Run **`50457053497`** (`6f8d752c3ef23456503bfa77e4b2a3bd4ab0d6ac`): **`FAILED`** at `npm ci` due to missing Playwright lockfile entries (`@playwright/test@1.66.1`).
    - Run **`50460252496`** (`5dc9d15f74542ff0b8e456e5b75c9405526e36d0`): **`SUCCESS`** after lockfile reconciliation (R39–R45; hosted Playwright `11/11` passed in `18.6s`).
    - Run **`50461842616`** (`7d462d105a7530e3eb97aeb76e5e198a9dfbaef2`, job `155702986451`): **`FAILED`** in `test:review-r46-r48` (`Missing skill registry file: .agents/skill-registry.json` at `p01ReviewR46R48.test.ts:463`) because `.gitignore` excluded `.agents/` (fixed in `R49` via selective allowlisting).
    - Prior owner-accepted baselines: `P01-A-01` (`d0a43874` / CI `49842962887`), `P01-A-02` (`0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`).

---

## 2. Automatic Skill Routing Procedure (No Native CLI Assumption)

1. Read `.agents/skill-routing.md` at the start of a task to identify matching skill IDs for the task category (debugging, security/routing, deps, CI, Playwright, frontend, review, completion, discovery).
2. Read only the matched `.agents/skills/<skill-id>/SKILL.md` and `PROJECT_NOTES.md` (if present) using progressive disclosure — zero extra LLM routing calls.
3. Follow DevGenie safety adaptations:
   - Never run `npx skills add ... -g -y` or execute unreviewed third-party scripts (`.py`, `.sh`, binaries).
   - Pin external skills by commit SHA, inspect `LICENSE`, record SHA-256 in `.agents/skill-registry.json`, and run `npm run verify:skills`.
4. Note: Native CLI skill loading is **not** assumed inside Google AI Studio exported workspaces; instruction-based loading via `AGENTS.md` + `.agents/` is the supported baseline.

---

## 3. Repository & Security Guardrails

- **Developer Brain Isolation (`ADR-P00-002` / Invariant 17)**: Never inject `docs/brain/`, `.agents/`, or `AGENTS.md` into runtime chat prompts or public `dist/` assets.
- **Sandbox & Tool Execution Safety**: Keep `USE_EXECUTION_TOOLS=false` and `SANDBOX_PROVIDER=e2b` in tests/CI unless explicitly authorized with a live key. Never reintroduce host `child_process`, `os.tmpdir()`, host `fs`, or Judge0 fallbacks.
- **Fail-Closed Authorization & Pricing**:
  - Distinguish unrestricted (`null`/`undefined` on verified owned key) from explicit allowlist (any array including `[]` or all-`OFF:`) and unavailable metadata (missing DB, DB error, non-owned key -> `'unavailable'`). Deny (`OFF:`) always wins over enabled duplicates.
  - Validate pricing strictly via shared `src/shared/pricingPolicy.ts` (`'free' | 'paid' | 'unknown'`). Malformed, negative, `null`, boolean, `NaN`, `Infinity`, empty/whitespace, object, or **underflowed positive** decimal/scientific strings (e.g., `"1e-400"`, `"1e-9999"`) must return `'unknown'`, never `'free'`.
- **Untouched Baseline Test**: Keep `src/server/tests/agentActivityPersistence.test.ts` unmodified (`sha256: f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Selective `.gitignore` Allowlisting (`R49`)**: Root `.gitignore` selectively allowlists `AGENTS.md`, `.agents/skill-registry.json`, `.agents/skill-routing.md`, and the reviewed `SKILL.md` / `LICENSE*` / `PROJECT_NOTES.md` files for all 9 registered skills, while keeping `.gemini/`, `/.claude/`, `/agent/`, local env/auth files, caches, and unreviewed files excluded. Run `npm run verify:portability` before handoff.
- **Never** expose credentials, touch `.gemini/settings.json`, push to Git, deploy, alter Vercel env vars, or run destructive DB migrations.

---

## 4. Standard Verification Commands

```bash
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
npm run verify:ci
npx playwright test --reporter=list
node scripts/report-npm-audit.mjs
```
