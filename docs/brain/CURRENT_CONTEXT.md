# DevGenie — Current Context Snapshot (`CURRENT_CONTEXT.md`)

> **Last Updated**: `2026-12-25` (`LFR-R1.1` — `LFR-R1` remains `OPEN`)  
> **Purpose**: Authoritative compact context sheet for Google AI Studio's single locked conversation. Read this first at the start of every task; treat older chat turns as historical background when they conflict with verified files below.

## 1. Project Identity
- **Name**: **DevGenie** — Universal Personal Cloud AI Agent (personal-first, public-ready; cloud-first, chat-first, model-agnostic), preserving verified `M01–M06` `src/agent/` core internally.
- **Repository**: `https://github.com/DZT711/GeminiDevChatbot`
- **Local Workspace**: Exported Google AI Studio snapshot (`HAS_DOT_GIT=false`, Node `v22.24.0`, npm `10.9.9`, `HAS_NOTION_PAT=false`, `HAS_DB_URL=false`, `HAS_GH=false`).

## 2. Current Active Milestone & Mode
- **Active Checkpoint**: **`LFR-R1` — CI Export Hygiene & Feature Traceability (`OPEN`)** — targeted corrections **`LFR-R1.1`** (`LFR-R1-F01`) implemented locally; independent review and hosted CI pending.
- **Paused Workstreams**: Legacy recovery implementation, `P01-A-03`–`P12`, Batch B (`R57`, `R59`, `R60`), and `P01-B-01` code/schema changes remain **paused** until explicit owner authorization.

## 3. Accepted Milestones
- **`P00`** (`APPROVED 2026-12-16`): `ADR-P00-001`–`009`, `P00–P12` roadmap (`P09–P12` tentative), `56` unique `LEG-*` legacy reconciliation IDs.
- **`P01-A-01`** (`ACCEPTED 2026-12-17`): Commit `d0a438743092be044285e7a4cf44dbfbd112279f` / CI `49842962887`.
- **`P01-A-02`** (`ACCEPTED 2026-12-18`): Commit `0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`.

## 4. Reviewed GitHub Baseline & Latest Hosted CI
- **Reviewed Baselines (owner-supplied; unauthenticated locally because `HAS_DOT_GIT=false`)**: `b213c51d4e57bfa8ab777eb1850ce683a8124d8c` (prior reviewed baseline) and `ba3bf28731a8e5a70c636c7204d7bc42457ac86c` (`LFR-R1` reviewed implementation).
- **Hosted CI Run [`51770274248`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51770274248)** *(reviewer-supplied; associated SHA not independently authenticated)*:
  - Verification job `160045718433`: **`FAILURE`** (`Forbidden path in public/: public/assets/aistudio/image_9c563855.png` — fixed locally in `LFR-R1-01`).
  - PostgreSQL integration job `160045718807`: **`SUCCESS`** (`28/28` real PostgreSQL Playwright).
- **Prior Full-Green Baseline**: Commit `5366320fee0b88c815f66166d6fcd07a0171c8b7` / Run [`51577176699`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51577176699) (`71/71` mocked PW + `28/28` real PG PW + `DBR7-03` `25/25`).

## 5. Local Unpushed Deltas (`LFR-R1` + `LFR-R1.1` vs `b213c51d4e57bfa8ab777eb1850ce683a8124d8c`)
1. **`LFR-R1-01`**: Removed unreferenced `public/assets/aistudio/image_9c563855.png` and empty `public/assets/aistudio/`, `public/assets/` (`public/favicon.svg` preserved; `p01a01SecretIsolation.test.ts` untouched).
2. **`LFR-R1-02` + `LFR-R1.1` (`LFR-R1-F01`)**: Shared `FORBIDDEN_PUBLIC_BOUNDARY_RULES` / `matchForbiddenPublicArtifact` in `scripts/verify-build-security.mjs` reused by a unified, symlink-safe, deduplicated, read-only traversal in `scripts/verify-portability.mjs` (`isTransientReportDir`, `isTransientArtifactFile`, `scanExportHygiene`). Fixed missed `public/storageState.json`, `dist/playwright-state.json`, `src/trace.zip` (regex `/(?:^|\.)trace\.zip$/i`), and nested report/auth dirs across workspace, `public/`, and `dist/` while preserving negative controls and never opening private `.env*` contents. Extended `src/server/tests/p01ReviewR53.test.ts` with `R53.9` and `R53.10`.
3. **`LFR-R1-03` / `LFR-R1-04`**: Added exact **100-row checklist cross-reference** (`CL-001`–`CL-100`: `98` `☑`, `1` `◐`, `1` `☐`) and split sub-capability `FI-*` IDs in `FEATURE_INVENTORY.md` (`featureCheckList.md` unchanged); reconciled companion docs while keeping `LFR-R1` **`OPEN`**.
4. *(Note: `src/client/components/ChatWindow.tsx:1277-1416` composer label rename remains untouched.)*

## 6. Key Owner Architecture Decisions
- **DevGenie ↔ Ollama-Ngrok Independence (`2026-12-24`)**: Completely separate projects. **No** dedicated Ollama-Ngrok milestone, **no** 9Router requirement, **no** shared DB/memory/lifecycle, **no** ngrok hardcoding. Generic Ollama support belongs strictly under **`P02-A`**.
- **Master Plan Containment Order**: `P01-C-01` → `P01-A-05` → `P01-A-06` → `P01-A-03` → `P01-A-04` → coordinated `P01-B`/`P01-C` → `P02` → `P03`–`P12`.
- **Mandatory Gates**: `find-skills` discovery before `P01-C`; design research + owner-reviewed interactive prototype approval + visual/WCAG AA checks before broad `P03-A` redesign.
- **API Key Testing Policy (`2026-12-23`)**: One approved free Google Flash Lite credential per live smoke flow outside AI Studio; never rotate silently or expose keys.
- **Historical Data Protection**: Preserve `ADR-001`–`005`, `ADR-P00-001`–`009`, all `56` `LEG-*` entries, sentinel `agentActivityPersistence.test.ts` (`f1d26799...96809`), and all `186` historical prod `experience_records` untouched.

## 8. Hard Operational Constraints
- Runtime flags unchanged: `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`.
- Never execute live model/DB/cloud-sandbox calls inside AI Studio (`HAS_DOT_GIT=false`).
- Never claim native AI Studio auto-loading or erase/reset context claims; use instruction-based `bootstrap:skills` → `verify:skills` → `verify:portability`.
- Never write to external Notion; never run `git init`, `git push`, `npm audit fix --force`, or self-accept milestones.
- Keep `docs/brain/`, `.agents/`, and `AGENTS.md` excluded from runtime prompts and `dist/` (`ADR-P00-002` / Invariant 17).
- Distinguish **engineering skills** (`.agents/skills/*`, 9 Markdown skills) from **runtime Skills Lab** (`SkillsView.tsx` / `activeSkillIds`).

## 9. Known Blockers & Access Limits
- **`NOTION_READ_BLOCKED`**: `HAS_NOTION_PAT=false`; external Notion pages (`3ebfb68a...d051`, `437fb68a...27d2`, `440fb68a...b21e`) could not be read live and were not modified.
- **Local DB / Sandbox / Live LLM**: `DATABASE_URL`, `E2B_API_KEY`, Docker, and `gh` CLI unavailable in snapshot.
- **Open Baselines**: `TD-07` `npm audit` (`32` advisories: `4C / 11H / 12M / 5L`); `TD-15` startup JS (`3399.12 KB` raw / `1035.67 KB` gz vs `<= 400 KB` gz target).

## 10. Top Confirmed Legacy Audit Findings (`LFR-01`–`LFR-10`)
1. **Security Containment (`P01-C-01` / `P01-A-05` / `P01-A-06` / `P01-A-03`)**: `CodePreview.tsx:262,275-282,317` & `mathUtils.ts:10` XSS/iframe (`TD-12`); `USE_NOTION_BRAIN_LEARNING=true` (`AgentFeatureFlags.ts:12`) + `DurableExperienceStore.ts:31-39` synthetic success on DB error; startup DDL + 8-file `rejectUnauthorized: false`; `ProtectedRoute.tsx:21-28` fails open on non-`ApiError`.
2. **Disconnected UI Prop-Bag (`7b580688` refactor)**: `DevEngine.tsx:1261-1269,1273,1287-1288,1341,1345` passes `() => {}` / `(window as any).*` for **4 Skills Lab actions**, **Skill Edit**, **Knowledge Node Edit/Delete**, **Attach Files `onDrop`**, and `handleKeyDown`.
3. **Ignored Backend Flags**: `activeSkillIds` (`AgentAdapter.ts:45`) and `useSearch` (`:46`) have **zero reads** in `AgentIntegrationService.ts`.
4. **Placeholder Tools & False Success**: `PlanExecutionService.ts:682-703` stubs `compile_applet`/`lint_applet`/`search_web` returning `{ status: 'success' }`; `AgentIntegrationService.ts:1331-1350` logs `AGENT_TOOL_SUCCESS` / `workspace_file_changed` unconditionally.
5. **Providers, Aux Calls & Context**: `16` UI configs vs `3` server adapters (OpenAI/OpenRouter text-only, no tools/usage); `800ms` autocomplete (`gemini-3.8-flash`), Google-key `AUTO` classifier/auto-RAG; `chars/4` + hardcoded `1048576`/`8192` + unbudgeted `request.history`.
6. **UX Gaps**: `useChatSessions.ts:1659` blocks file-only submit; `SettingsModal.tsx:410-428` silent on `!res.ok`; `Sidebar.tsx` lacks session search; `manageSessionMemory()` unused with premature `splice()`.
7. **Historical DB Note (`HISTORICAL_ONLY`, not re-queried)**: `186` prod `experience_records` (`105` `LEARNING`, `81` `REFLECTION`, `54` `unknown_session`, `0` matches to current sessions).

## 11. Immediate Next Task (Requires Explicit Owner Authorization)
- Owner reviews `LFR-01`–`LFR-10` audit & recovery docs, reconciles external Notion delta manually if desired, and authorizes **one** narrowly scoped implementation batch — recommended first step per Master Plan containment order: **`P01-C-01`** (client XSS containment) after mandatory `find-skills` check, followed by **`P01-A-05`** (`USE_NOTION_BRAIN_LEARNING=false` + fail-closed `DurableExperienceStore`).

## 12. Deferred / Paused Milestones
- `P01-A-03`, `P01-A-04`, `P01-A-05`, `P01-A-06`, `P01-B-01/02`, `P01-C-01..04`, Batch B (`R57`, `R59`, `R60`), `P02`–`P08`, tentative `P09`–`P12`, and `/video` (`501 VIDEO_GENERATION_DEFERRED`).

## 13. Canonical Document Links
- [`/AGENTS.md`](../../AGENTS.md) · [`/IMPLEMENTATION_PLAN.md`](../../IMPLEMENTATION_PLAN.md) · [`/FEATURE_INVENTORY.md`](../../FEATURE_INVENTORY.md)
- [`/docs/LEGACY_FEATURE_AUDIT.md`](../LEGACY_FEATURE_AUDIT.md) · [`/docs/TOOL_CAPABILITY_MATRIX.md`](../TOOL_CAPABILITY_MATRIX.md) · [`/docs/FEATURE_RECOVERY_PLAN.md`](../FEATURE_RECOVERY_PLAN.md) · [`/docs/FEATURE_REGRESSION_MATRIX.md`](../FEATURE_REGRESSION_MATRIX.md)
- [`/docs/LEGACY_ROADMAP_RECONCILIATION.md`](../LEGACY_ROADMAP_RECONCILIATION.md) · [`/docs/TECHNICAL_DEBT.md`](../TECHNICAL_DEBT.md) · [`/docs/engineering/AI_STUDIO_WORKFLOW.md`](../engineering/AI_STUDIO_WORKFLOW.md)
- [`./pages/Project State.md`](./pages/Project%20State.md) · [`./pages/Tasks.md`](./pages/Tasks.md) · [`./pages/Decisions.md`](./pages/Decisions.md) · [`./pages/P00_Notion_Reconciliation_Proposal.md`](./pages/P00_Notion_Reconciliation_Proposal.md)

## 14. Evidence Freshness Rules
- Always tie claims to exact commit SHAs, run IDs, line numbers, and fresh command outputs with exit codes.
- Historical CI runs never validate subsequent local edits (e.g., `ChatWindow.tsx` label delta or future code edits).
- Label every check separately as `PASS`, `FAIL`, `BLOCKED`, `NOT EXECUTED`, or `HISTORICAL_ONLY`.

## 15. Single-Chat Operating Policy
- Because Google AI Studio shares one persistent conversation, **never** treat old conversation turns as current authority without checking `CURRENT_CONTEXT.md` and live source files.
- After any significant architectural decision, CI-verified baseline, or milestone change, update `CURRENT_CONTEXT.md`, `Project State.md`, `Tasks.md`, `Decisions.md`, `IMPLEMENTATION_PLAN.md`, and `TECHNICAL_DEBT.md` cleanly without erasing historical records.
