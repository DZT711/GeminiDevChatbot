# DevGenie — Current Context Snapshot (`CURRENT_CONTEXT.md`)

> **Last Updated**: `2026-12-25` (`LFR-R1` / `LFR-R1.2` **`ACCEPTED / CLOSED`**; strategic roadmap reconciled in `docs/PRODUCT_ROADMAP.md` as **`PROPOSED`**)  
> **Purpose**: Authoritative compact context sheet for Google AI Studio's single locked conversation. Read this first at the start of every task; treat older chat turns as historical background when they conflict with verified files below.

## 1. Project Identity
- **Name**: **DevGenie** — Universal Personal Cloud AI Agent (personal-first, public-ready; cloud-first, chat-first, model-agnostic), preserving verified `M01–M06` `src/agent/` core internally.
- **Repository**: `https://github.com/DZT711/GeminiDevChatbot` (`main`)
- **Local Workspace**: Exported Google AI Studio snapshot (`HAS_DOT_GIT=false`, Node `v22.24.0`, npm `10.9.9`, `HAS_NOTION_PAT=false`, `HAS_DB_URL=false`, `HAS_GH=false`).

## 2. Current Active Status & Mode
- **Latest Closed Checkpoint**: **`LFR-R1` — CI Export Hygiene & Feature Traceability (`ACCEPTED / CLOSED`, `2026-12-25`)**
  - `LFR-R1` (`LFR-R1-01`–`04`): **`ACCEPTED / CLOSED`**
  - `LFR-R1.1` (`9168505c`): **`ACCEPTED AS SUPERSEDED CORRECTIVE ITERATION`**
  - `LFR-R1.2` (`a71dfab2`): **`ACCEPTED / CLOSED`**
- **Strategic Roadmap**: [`docs/PRODUCT_ROADMAP.md`](../PRODUCT_ROADMAP.md) — **`PROPOSED / PENDING OWNER APPROVAL`**.
- **Paused Workstreams**: Legacy recovery implementation (`REC-01`–`16`), `P01-A-03`–`P12`, `P01-B-01/02`, `P01-C-01..04`, and Batch B (`R57`, `R59`, `R60`) remain **paused** until explicit owner authorization.

## 3. Accepted Milestones & Verified Baseline
- **`P00`** (`APPROVED 2026-12-16`): `ADR-P00-001`–`009`, `P00–P12` roadmap (`P09–P12` tentative), `56` unique `LEG-*` IDs.
- **`P01-A-01`** (`ACCEPTED 2026-12-17`): Commit `d0a438743092be044285e7a4cf44dbfbd112279f` / CI `49842962887`.
- **`P01-A-02`** (`ACCEPTED 2026-12-18`): Commit `0a7d16862bf51eb4bccecfaf1cc840b8224fe76d` / CI `50281544767`.
- **`LFR-R1` / `LFR-R1.2`** (`ACCEPTED / CLOSED 2026-12-25` — *owner-supplied independent evidence; unauthenticated locally because `HAS_DOT_GIT=false`*):
  - **Accepted Commit**: `a71dfab20efd2dc7e24a7debc6e392f411bfc026`
  - **Hosted CI Run [`51833560829`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51833560829)** (`#27`): **`SUCCESS`** — Job `160247710096` (`verify`: `SUCCESS`), Job `160247710463` (`persistence-integration`: `SUCCESS`); mocked PW, real-PG PW, client build, bundle report, and Vercel status `SUCCESS`.
  - **Independent Scanner Matrix**: Original **`16/16 PASS`**, extended **`20/20 PASS`** (`LFR-R1-F01` & `LFR-R1.1-F01` `RESOLVED`).
  - **Production Smoke Test (`a71dfab2`, `READY`, `https://gemini-dev-chatbot.vercel.app`)**: **`12/13 PASS — PASS WITH MINOR FINDINGS`**, zero app console errors. Non-blocking **`PROD-01`** (broken Gemini logo, `PS13` `FAIL`), **`PROD-02`** (mixed branding), **`PROD-03`** (`"#"` social links), **`PROD-04`** (Python snippet alignment) recorded in `docs/TECHNICAL_DEBT.md` (unattributed to `LFR-R1`).
  - **Historical Failure Preserved**: Run [`51770274248`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51770274248) (`b213c51d`) remains historical only (`160045718433` **`FAILURE`**, `160045718807` **`SUCCESS`**).
  - **Prior Full-Green Batch A Baseline**: `5366320fee0b88c815f66166d6fcd07a0171c8b7` / Run [`51577176699`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51577176699) (`71/71` mocked PW + `28/28` real PG PW + `DBR7-03` `25/25`).

## 4. What `LFR-R1` Delivered (Closed)
1. **`LFR-R1-01`**: Removed unreferenced `public/assets/aistudio/image_9c563855.png` & empty parent dirs (`public/favicon.svg` preserved).
2. **`LFR-R1-02` + `LFR-R1.1` + `LFR-R1.2`**: Shared `FORBIDDEN_PUBLIC_BOUNDARY_RULES` in `scripts/verify-build-security.mjs` reused by unified symlink-safe deduplicated read-only `scanExportHygiene()` in `scripts/verify-portability.mjs` (workspace-scoped `WORKSPACE_SKIP_DIR_NAMES`, full `public/`/`dist/` scanning, `R53.8`–`R53.11`).
3. **`LFR-R1-03` / `LFR-R1-04`**: Exact 100-row checklist cross-reference (`CL-001`–`CL-100`: `98` `☑`, `1` `◐`, `1` `☐`) & split `FI-*` IDs in `FEATURE_INVENTORY.md` (`featureCheckList.md` untouched); docs reconciled.
4. *(Note: Continuing operational requirement to run `npm run verify:portability` remains active.)*

## 5. Key Owner Architecture Decisions
- **DevGenie ↔ Ollama-Ngrok Independence (`2026-12-24`)**: Completely separate projects. **No** dedicated Ollama-Ngrok milestone, **no** 9Router requirement, **no** shared DB/memory/lifecycle, **no** ngrok hardcoding. Generic Ollama belongs strictly under **`P02-A`**.
- **Master Plan Containment Order**: `P01-C-01` → `P01-A-05` → `P01-A-06` → `P01-A-03` → `P01-A-04` → coordinated `P01-B`/`P01-C` → `P02` → `P03`–`P12`.
- **Mandatory Gates**: `find-skills` discovery before `P01-C`; design research + owner-reviewed interactive prototype + visual/WCAG AA checks before broad `P03-A` redesign.
- **API Key Testing Policy (`2026-12-23`)**: One approved free Google Flash Lite credential per live smoke flow outside AI Studio; never rotate silently or expose keys.
- **Historical Data Protection**: Preserve `ADR-001`–`005`, `ADR-P00-001`–`009`, all `56` `LEG-*` entries, sentinel `agentActivityPersistence.test.ts` (`f1d26799...96809`), and all `186` historical prod `experience_records` untouched.

## 6. Hard Operational Constraints
- Runtime flags unchanged: `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`.
- Never execute live model/DB/cloud-sandbox calls inside AI Studio (`HAS_DOT_GIT=false`).
- Never claim native AI Studio auto-loading; use `bootstrap:skills` → `verify:skills` → `verify:portability`.
- Never write to external Notion; never run `git init`, `git push`, `npm audit fix --force`, or self-accept milestones.
- Keep `docs/brain/`, `.agents/`, and `AGENTS.md` excluded from runtime prompts and `dist/` (`ADR-P00-002` / Invariant 17).
- Distinguish **engineering skills** (`.agents/skills/*`, 9 Markdown skills) from **runtime Skills Lab** (`SkillsView.tsx` / `activeSkillIds`).

## 7. Known Blockers & Unverified Production Scenarios
- **`NOTION_READ_BLOCKED`**: `HAS_NOTION_PAT=false`; external Notion pages untouched.
- **Local Snapshot Limits**: `DATABASE_URL`, `E2B_API_KEY`, Docker, `gh` CLI, and local Chromium binary absent.
- **Unverified Prod Scenarios (`a71dfab2`)**: Real GitHub/Google OAuth, live model inference, real agent execution, cross-session authenticated persistence, personal API credential handling, and external service operations.
- **Open Baselines**: `TD-07` `npm audit` (`32` advisories: `4C / 11H / 12M / 5L`); `TD-11` (startup secrets/provenance in `P01-A-06`); `TD-12` (XSS); `TD-15` startup JS (`3399.12 KB` raw / `1035.67 KB` gz vs `<= 400 KB` gz target).

## 8. Top Confirmed Audit Findings (`LFR-01`–`LFR-10` — Still Open Until Authorized)
1. **Security Containment (`P01-C-01` / `P01-A-05` / `P01-A-06` / `P01-A-03`)**: `CodePreview.tsx` & `mathUtils.ts` XSS/iframe (`TD-12`); `USE_NOTION_BRAIN_LEARNING=true` (`AgentFeatureFlags.ts:12`) + `DurableExperienceStore.ts:31-39` synthetic success on DB error; startup DDL + 8-file `rejectUnauthorized: false`; `ProtectedRoute.tsx:21-28` fails open on non-`ApiError`.
2. **Disconnected UI Prop-Bag (`7b580688`)**: `DevEngine.tsx:1261-1345` passes no-op / `(window as any).*` props for Skills Lab, Knowledge Node Edit/Delete, Attach Files `onDrop`, and `handleKeyDown`.
3. **Ignored Flags & Stubs**: `activeSkillIds` / `useSearch` unread in `AgentIntegrationService.ts`; `compile_applet`/`lint_applet`/`search_web` stubs in `PlanExecutionService.ts:682-703`; unconditional `AGENT_TOOL_SUCCESS` logging.
4. **Providers & Context**: `16` UI configs (`providerConfigs.ts`) vs `3` server adapters (`llmService.ts`); `800ms` autocomplete & Google-key `AUTO`/auto-RAG; `chars/4` + hardcoded `1048576`/`8192`; unbudgeted `request.history`.
5. **UX Gaps**: File-only submit blocked (`useChatSessions.ts:1659`); silent `!res.ok` (`SettingsModal.tsx:410-428`); no `Sidebar` search; unused `manageSessionMemory()`.

## 9. Next Proposed Owner Decision (Do NOT Execute Without Approval)
- Review [`docs/PRODUCT_ROADMAP.md`](../PRODUCT_ROADMAP.md) (`DEC-PROP-01`–`05`) and authorize **one** scoped next task — recommended: **`P01-C-01`** (client XSS containment, `TD-12`) preceded by the mandatory `find-skills` discovery check, followed next by **`P01-A-05`** (`USE_NOTION_BRAIN_LEARNING=false` + fail-closed `DurableExperienceStore`).

## 10. Deferred / Paused Milestones
- `P01-A-03`–`06`, `P01-B-01/02`, `P01-C-01..04`, Batch B (`R57`, `R59`, `R60`), `P02`–`P08`, tentative `P09`–`P12`, `/video` (`501`), and `PROD-01`–`04` landing polish.

## 11. Canonical Document Links
- [`/AGENTS.md`](../../AGENTS.md) · [`/IMPLEMENTATION_PLAN.md`](../../IMPLEMENTATION_PLAN.md) · [`/FEATURE_INVENTORY.md`](../../FEATURE_INVENTORY.md)
- [`/docs/PRODUCT_ROADMAP.md`](../PRODUCT_ROADMAP.md) *(`PROPOSED`)* · [`/docs/TECHNICAL_DEBT.md`](../TECHNICAL_DEBT.md) · [`/docs/LEGACY_FEATURE_AUDIT.md`](../LEGACY_FEATURE_AUDIT.md)
- [`/docs/TOOL_CAPABILITY_MATRIX.md`](../TOOL_CAPABILITY_MATRIX.md) · [`/docs/FEATURE_RECOVERY_PLAN.md`](../FEATURE_RECOVERY_PLAN.md) · [`/docs/FEATURE_REGRESSION_MATRIX.md`](../FEATURE_REGRESSION_MATRIX.md)
- [`/docs/LEGACY_ROADMAP_RECONCILIATION.md`](../LEGACY_ROADMAP_RECONCILIATION.md) · [`/docs/engineering/AI_STUDIO_WORKFLOW.md`](../engineering/AI_STUDIO_WORKFLOW.md)
- [`./pages/Project State.md`](./pages/Project%20State.md) · [`./pages/Tasks.md`](./pages/Tasks.md) · [`./pages/Decisions.md`](./pages/Decisions.md)

## 12. Evidence Freshness & Single-Chat Rules
- Always tie claims to exact commit SHAs, run IDs, line numbers, and fresh command outputs; historical CI runs never validate later edits.
- Label checks separately as `PASS`, `FAIL`, `BLOCKED`, `NOT EXECUTED`, `OWNER_SUPPLIED_CI`, or `HISTORICAL_ONLY`.
- Never trust old conversation turns over `CURRENT_CONTEXT.md` and live workspace source.
