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

## 2. Native Skill Loading vs Instruction-Based Loading

| Mode | Where It Applies | How It Works |
|---|---|---|
| **Native skill loading** | Runtimes with built-in skill discovery (not assumed in DevGenie snapshots) | Tool host auto-mounts `SKILL.md` directories |
| **Instruction-based loading (DevGenie baseline)** | Google AI Studio exported snapshots & standard coding agents | Agent reads `AGENTS.md` → `.agents/skill-routing.md` → only the matched `.agents/skills/<id>/SKILL.md` + `PROJECT_NOTES.md` |

All 9 vendored skills under `.agents/skills/` are instruction-only Markdown files from pinned upstream commits with verified MIT or Apache-2.0 licenses and SHA-256 checksums recorded in `.agents/skill-registry.json`. Zero unreviewed third-party executable scripts are vendored.

## 3. Selective `.gitignore` Allowlist (`R49`)

Root `.gitignore` now selectively allowlists **only** reviewed engineering skill assets:
- Root `AGENTS.md`
- `.agents/skill-registry.json` and `.agents/skill-routing.md`
- Reviewed `SKILL.md`, `LICENSE` / `LICENSE.txt`, and required `PROJECT_NOTES.md` files for all 9 registered skills

All private and unrelated agent artifacts remain excluded (`.gemini/`, `/.claude/`, `/agent/`, `GEMINI.md`, `skills-lock.json`, `.env*`, caches, temp files, and any unreviewed files/scripts placed under `.agents/`). Never commit `.gemini/settings.json` or expose `NOTION_PAT`.

## 4. Verification Before Handoff

1. Run `npm run verify:skills` after any workflow, routing, or skill update.
2. Run `npm run verify:portability` to verify all mandatory CI inputs and reviewed skill assets exist and remain eligible for export (note: in snapshots without `.git/`, actual Git tracking is reported as `unverified-no-git-metadata`).
3. Run `npm run verify:ci` (typecheck, unit, security, sandbox-security, regressions, R39–R45, `verify:skills`, `verify:portability`, R46–R48, R49–R52, sentinel build, build-security, bundle budget, serverless smoke).
4. Run `npx playwright test --reporter=list` and remove transient outputs (`test-results/`, `playwright-report/`, `blob-report/`).
5. Run `node scripts/report-npm-audit.mjs` (informational baseline; never blindly run `npm audit fix --force`).
6. Confirm `dist/`, `server-build/`, and `api/index.js` contain **no** `.agents/`, `AGENTS.md`, or `docs/brain/` files.
7. Confirm `src/server/tests/agentActivityPersistence.test.ts` remains untouched.

## 5. Historical CI Reference

- `50457053497` (`6f8d752c3ef23456503bfa77e4b2a3bd4ab0d6ac`): **`FAILED`** at `npm ci` (`@playwright/test@1.66.1` lockfile mismatch).
- `50460252496` (`5dc9d15f74542ff0b8e456e5b75c9405526e36d0`): **`SUCCESS`** (`R39`–`R45` lockfile reconciled; hosted Playwright `11/11` passed in `18.6s`).
- `50461842616` (`7d462d105a7530e3eb97aeb76e5e198a9dfbaef2`, job `155702986451`): **`FAILED`** in `test:review-r46-r48` (`Missing skill registry file: .agents/skill-registry.json` at `p01ReviewR46R48.test.ts:463` due to `.gitignore` excluding `.agents/`).

## 6. Reusable AI Studio Bootstrap Prompt

Paste this short prompt at the start of future DevGenie tasks in AI Studio:

```text
Before editing, read AGENTS.md, .agents/skill-routing.md, IMPLEMENTATION_PLAN.md,
docs/TECHNICAL_DEBT.md, and docs/brain/pages/{Project State,Tasks,Decisions}.md.
Load only the matched .agents/skills/<id>/SKILL.md (and PROJECT_NOTES.md).
Respect workspace constraints (no .git fabrication, no git push, no unreviewed
global installs, USE_EXECUTION_TOOLS=false, SANDBOX_PROVIDER=e2b).
Reproduce root causes first, add deterministic regression tests, verify with
npm run verify:skills, npm run verify:portability, npm run verify:ci, and
Playwright (cleaning test-results/), report PASS/FAIL/BLOCKED/NOT EXECUTED
separately, and never self-accept owner gates.
```

