# DevGenie Automatic Skill Routing Guide

> **Loading Model**: Instruction-based progressive disclosure. This workspace does **not** assume native CLI skill loading or extra LLM routing calls. Read only the relevant `SKILL.md` (and `PROJECT_NOTES.md`, if present) **before** designing changes for a matching task.

## Deterministic Task-to-Skill Routing Matrix

| Task Category | Primary Skill IDs | Supporting Files | Routing Rule |
|---|---|---|---|
| **1. Bug / regression / test / CI failure** | `systematic-debugging`, `test-driven-development` | `agents/skills/<id>/SKILL.md` | Reproduce root cause first before editing production code. Add failing/table-driven regression test first or alongside the fix. |
| **2. Security-sensitive backend / auth / sandbox / pricing / routing** | `systematic-debugging`, `verification-before-completion`, `requesting-code-review` | `AGENTS.md`, `docs/TECHNICAL_DEBT.md` | Fail closed on unknown/missing/malformed metadata; run `test:security`, `test:sandbox-security`, and `verify:build-security -- --require-sentinels`. |
| **3. Dependency / `package.json` / `package-lock.json` changes** | `verification-before-completion`, `github-actions-hardening` | `scripts/report-npm-audit.mjs` | Never use `npm audit fix --force` blindly. Verify with clean `npm ci` in an isolated install or CI and confirm lockfile parity. |
| **4. GitHub Actions CI / workflow changes** | `github-actions-hardening`, `github-actions-efficiency` | `.github/workflows/ci.yml`, `PROJECT_NOTES.md` | Pin third-party actions by full commit SHA, keep least-privilege `permissions: contents: read`, avoid `${{ }}` shell injection, keep bounded timeouts. |
| **5. Playwright / browser E2E verification** | `webapp-testing`, `verification-before-completion` | `PROJECT_NOTES.md`, `playwright.config.ts` | Use Node/TS `@playwright/test@1.66.1` (NOT upstream Python helper scripts). Separate mocked E2E from live DB/E2B checks; clean `test-results/`. |
| **6. Frontend / React / UI / design changes** | `frontend-design`, `webapp-testing` | `docs/brain/pages/Skills_Auto_Use_Guide.md` | Enforce responsive layout, WCAG AA, and bundle discipline (`verify:bundle`). Broad redesign waits for `P03-A` owner-reviewed prototype gate. |
| **7. Code review & handoff preparation** | `requesting-code-review`, `verification-before-completion` | `PROJECT_NOTES.md` | Never fabricate Git SHAs when `.git/` is absent. Separate confirmed facts, assumptions, and blocked/unexecuted checks. |
| **8. Final completion / claim verification** | `verification-before-completion` | `AGENTS.md` | No completion/pass claims without fresh command output and exit code from the current task. Never self-accept owner-gated milestones. |
| **9. Discovering new or missing skills** | `find-skills` | `PROJECT_NOTES.md`, `docs/engineering/skills/skill-registry.json` | Evaluate pinned SHA, license, scripts, and safety first. **Never** run `npx skills add ... -g -y` automatically. Re-run `npm run verify:skills`. |

Resolve each `PROJECT_NOTES.md` via the registry’s `notesPath` under `docs/engineering/skills/notes/<id>/`. Only downloaded files live under `agents/skills/`.

## Registry Maintenance Rules

1. Every skill ID referenced in this file **must** exist in `docs/engineering/skills/skill-registry.json`.
2. Update SHA-256 checksums only after inspecting upstream file contents and license terms.
3. Run `npm run verify:skills` after any edit to `docs/engineering/skills/skill-registry.json`, `docs/engineering/skills/skill-routing.md`, or `agents/skills/*`.
4. Never vendor unreviewed third-party executable scripts (`.py`, `.sh`, `.js`, binaries) or store secrets in `agents/`.

## Local Project Playbooks (Repo-Owned, Outside Upstream Registry)

- **Post-task self-learning (`self-learning`)**: Read [`docs/engineering/SELF_LEARNING_SKILL.md`](../docs/engineering/SELF_LEARNING_SKILL.md) and [`docs/brain/pages/Lessons.md`](../docs/brain/pages/Lessons.md). Check prior lessons before fixing matching defects, append a concise lesson (`Mistake`, `Prevention Rule`, `Guard`) after any bug fix, regression, CI failure, or avoidable mistake, and sync sanitized lessons to Notion via `npx tsx scripts/sync-lessons-to-notion.ts --from-lessons` when configured.

