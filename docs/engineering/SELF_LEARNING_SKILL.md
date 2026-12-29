---
name: self-learning
description: >-
  Post-task self-learning procedure for DevGenie. Run after completing any bug
  fix, regression, CI failure, or unexpected mistake to capture a concise,
  actionable rule in docs/brain/pages/Lessons.md and prevent repeating it.
---

# Post-Task Self-Learning Skill (Local Project Playbook)

> **Storage Boundary & Standing Authorization (`2026-12-26`)**: The project owner authorizes autonomous developer CLI reads, writes, deduplication, consolidation, archival of stale entries, and Notion Cloud Brain sync (`docs/brain/pages/Lessons.md` + `scripts/sync-lessons-to-notion.ts`) on every task. This playbook and developer memory are **never** injected into user-facing runtime chat prompts or `dist/` (`ADR-P00-002` / Developer Brain Isolation).

## When to Run

Execute this procedure on **every task**:
1. **Before** starting edits involving bugs, API keys, provider adapters, CI failures, persistence, or shared UI state — scan `docs/brain/pages/Lessons.md` for matching rules.
2. **After** completing the task — auto-manage memory by recording any newly uncovered durable lesson, consolidating duplicates/outdated rules, promoting repeated issues to automated guards, and syncing to Notion.

## 6-Step Self-Learning & Memory Management Loop

1. **Identify the Real Mistake or Reusable Pattern (Not the Symptom)**
   - Name the exact flaw, constraint, or false assumption (for example: *assumed `/models` enforces API key auth*, *forwarded masked key placeholder to `/api/proxy`*, or *added a second visible `Retry` button*).
   - Skip trivial typos or routine edits that revealed no reusable lesson.

2. **Deduplicate, Consolidate & Archive Stale Entries in `docs/brain/pages/Lessons.md`**
   - Before adding anything, check for matching or overlapping entries in `docs/brain/pages/Lessons.md`.
   - Tighten an existing rule or note recurrence instead of creating duplicate entries.
   - Move obsolete or superseded entries into an `Archived / Superseded` subsection rather than silently deleting verified history.
   - If a lesson recurs **twice or more**, promote it to an automated safeguard (regression test, runtime guard, or strict type check) rather than relying on prose alone.

3. **Record a Compact Lesson Entry**
   - Append to `docs/brain/pages/Lessons.md` using the template below.
   - Keep entries factual, under 5 lines each, and tied to concrete files or test names.

4. **Tie Every Fix to a Deterministic Guard**
   - Where feasible, add or update a test or explicit validation check covering both the happy path and the failure mode so the mistake cannot silently return.

5. **Keep It Clean, Honest & Safe**
   - **Never** include API keys, tokens, passwords, `.env` values, raw chat transcripts, or personal user data in `Lessons.md` or Notion.
   - **Never** invent Git SHAs, unverified causes, or claim a lesson is enforced automatically when it is instruction-based.
   - After editing `docs/brain/pages/Lessons.md`, `AGENTS.md`, or `docs/engineering/skills/skill-routing.md`, run `npm run verify:skills` and `npm run verify:portability` before closing the task (reporting any pre-existing artifacts honestly).

6. **Sync Durable Lessons to Notion (Developer Brain CLI)**
   - After updating `docs/brain/pages/Lessons.md`, preview sanitized entries with:
     `npx tsx scripts/sync-lessons-to-notion.ts --from-lessons --dry-run`
   - Then sync missing lessons (sanitized **before** truncation, strictly validated across all `start_cursor` pages, deduplicated by durable sanitized identity with `[id:<12hex>]` tags for >120-char unambiguous titles and `REVIEW_REQUIRED` flagging for ambiguous collisions via `src/server/services/brain/lessonSyncHelper.ts`) into Notion **Lessons & Bug Memory** (with audit trail in **Agent Learning Log**) via:
     `npx tsx scripts/sync-lessons-to-notion.ts --from-lessons`
   - If `NOTION_PAT` or `db_map.json` is unavailable, record `NOTION_SYNC_SKIPPED` honestly — do **not** bypass governance sanitization or embed Notion secrets in source files.
   - Regression guard: `npm run test:brain-learning-sync` (`SAN01`–`SAN09`, `N01`–`N25`, `ISO01`–`ISO02`, enforced in `verify:ci` and `.github/workflows/ci.yml`).

## Entry Template (`docs/brain/pages/Lessons.md`)

```markdown
  - **<Short Title>** (`YYYY-MM-DD`, `[Verified]`)
    - **Mistake**: What broke or what wrong assumption caused it.
    - **Prevention Rule**: Concrete check to follow before/during future edits.
    - **Guard**: File, runtime check, or regression test that enforces it.
```
