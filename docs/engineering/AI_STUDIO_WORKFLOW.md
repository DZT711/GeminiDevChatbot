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

## 3. `.gitignore` Visibility Advisory (Owner Decision Required)

The root `.gitignore` currently contains:
- `.agents/` (line 12)
- `.gemini/` (line 15)
- `AGENTS.md` (line 18)

Because this repository intentionally ignores AI Studio scratch/config folders, **`.agents/` and `AGENTS.md` will NOT be committed to GitHub unless the owner approves unignoring them** (e.g., adding negation rules or removing those lines, while keeping `.gemini/` ignored since `.gemini/settings.json` holds MCP config referencing `$NOTION_PAT`). Until the owner decides, `.gitignore` is left unchanged.

## 4. Verification Before Handoff

1. Run `npm run verify:skills` after any workflow, routing, or skill update.
2. Run `npm run verify:ci` (typecheck, unit, security, sandbox-security, regressions, R39–R45, R46–R48, sentinel build, build-security, bundle budget, serverless smoke).
3. Run `npx playwright test --reporter=list` and remove transient outputs (`test-results/`, `playwright-report/`, `blob-report/`).
4. Run `node scripts/report-npm-audit.mjs` (informational baseline; never blindly run `npm audit fix --force`).
5. Confirm `dist/`, `server-build/`, and `api/index.js` contain **no** `.agents/`, `AGENTS.md`, or `docs/brain/` files.
6. Confirm `src/server/tests/agentActivityPersistence.test.ts` remains untouched.

## 5. Historical CI Reference

- `50457053497` (`6f8d752c3ef23456503bfa77e4b2a3bd4ab0d6ac`): **`FAILED`** at `npm ci` (`@playwright/test@1.66.1` lockfile mismatch).
- `50460252496` (`5dc9d15f74542ff0b8e456e5b75c9405526e36d0`): **`SUCCESS`** (lockfile reconciled; Playwright `11/11` passed in `18.6s`).

## 6. Reusable AI Studio Bootstrap Prompt

Paste this short prompt at the start of future DevGenie tasks in AI Studio:

```text
Before editing, read AGENTS.md, .agents/skill-routing.md, IMPLEMENTATION_PLAN.md,
docs/TECHNICAL_DEBT.md, and docs/brain/pages/{Project State,Tasks,Decisions}.md.
Load only the matched .agents/skills/<id>/SKILL.md (and PROJECT_NOTES.md).
Respect workspace constraints (no .git fabrication, no git push, no unreviewed
global installs, USE_EXECUTION_TOOLS=false, SANDBOX_PROVIDER=e2b).
Reproduce root causes first, add deterministic regression tests, verify with
npm run verify:skills, npm run verify:ci, and Playwright (cleaning test-results/),
report PASS/FAIL/BLOCKED/NOT EXECUTED separately, and never self-accept owner gates.
```
