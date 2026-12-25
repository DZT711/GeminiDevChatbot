# DevGenie — Legacy Feature Audit (`LFR-01`–`LFR-10`)

> **Status**: `AUDIT COMPLETE — DOCUMENTATION & RECOVERY PLANNING ONLY (RECONCILED IN LFR-R1)`  
> **Date**: `2026-12-25` (`LFR-R1` reconciled against reviewed baseline `b213c51d4e57bfa8ab777eb1850ce683a8124d8c` / CI `51770274248`: job `160045718433` FAILED on `public/assets/aistudio/image_9c563855.png`, removed locally; job `160045718807` PASSED `28/28` real-PG Playwright. Live GitHub API returned HTTP `403` during `LFR-R1`.)  
> **Authorization**: Owner explicitly authorized the `LFR-01`–`LFR-10` audit and **`LFR-R1`** CI export hygiene & feature traceability corrections. **Zero legacy feature recovery, Batch B, schema, or dependency edits are authorized or included.**  
> **Canonical Companions**: [`FEATURE_INVENTORY.md`](../FEATURE_INVENTORY.md) *(incl. 100-row `featureCheckList.md` cross-reference)* · [`FEATURE_RECOVERY_PLAN.md`](./FEATURE_RECOVERY_PLAN.md) · [`FEATURE_REGRESSION_MATRIX.md`](./FEATURE_REGRESSION_MATRIX.md) · [`TOOL_CAPABILITY_MATRIX.md`](./TOOL_CAPABILITY_MATRIX.md) · [`brain/CURRENT_CONTEXT.md`](./brain/CURRENT_CONTEXT.md)

---

## 1. Audit Scope, Provenance & Evidence Boundary

### 1.1 Environment & Workspace Baseline
- **Repository**: `https://github.com/DZT711/GeminiDevChatbot`
- **Last Independently Reviewed & Hosted-Verified Commit**: `5366320fee0b88c815f66166d6fcd07a0171c8b7` (`2026-12-24T11:39:06Z`, confirmed latest commit on `main` via read-only GitHub API).
- **Verified Hosted GitHub Actions Run**: [`51577176699`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51577176699) (`completed` / `success`, `2026-12-24T11:39:09Z`–`11:43:21Z`):
  - Job `159409967541` (`Typecheck, Security Tests & Sentinel Build`): `completed` / `success` (`71/71` mocked Playwright, `R7.4` & `R7.5` suites executed per owner-verified baseline).
  - Job `159409967995` (`PostgreSQL Persistence Integration (DB01–DB20 + Live Browser)`): `completed` / `success` (`28/28` real PostgreSQL Playwright, `DBR7-03` `25/25` `PASS` per owner-verified baseline).
- **Local Workspace Context**: Exported Google AI Studio snapshot (`HAS_DOT_GIT=false`, `NODE=v22.24.0`, `NPM=10.9.9`, `HAS_NOTION_PAT=false`, `HAS_DB_URL=false`, `HAS_GH=false`).
- **Local Workspace Delta vs `5366320fee0b88c815f66166d6fcd07a0171c8b7`**: `src/client/components/ChatWindow.tsx:1277-1416` contains a prior local UI-label rename separating the two composer controls that previously both read `DEEP` (`FAST / AUTO / MAX`, `aria-label="Response mode"`, and `Think` / `Thinking Level` popover; internal values `'FAST' | 'AUTO' | 'DEEP'`, `data-testid="execution-mode-*"`, and `id="chat-deep-thinking-toggle"` unchanged). No hosted CI run covers that local label change.
- **Unchanged Runtime Flags**: `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`.
- **Historical Dependency Audit Baseline (`TD-07`)**: `Critical: 4 | High: 11 | Moderate: 12 | Low: 5 | Total: 32` (unchanged; zero manifest edits).
- **Historical Startup Bundle Baseline (`TD-15`)**: `3399.12 KB` raw / `1035.67 KB` gzip initial entry JS (target `P01-C-04`: `<= 400 KB` gzip — **not met**).

### 1.2 Evidence Sources & Access Status
| Source | Status | What Was Verified |
|---|---|---|
| Local workspace source (`src/`, `e2e/`, `docs/`, root docs) | **ACCESSIBLE** | Line-numbered inspection of all active/disconnected handlers, controllers, adapters, and docs |
| Public GitHub API (`DZT711/GeminiDevChatbot`) | **ACCESSIBLE (read-only)** | Latest `main` commits, run `51577176699` + job states, and 6 historical commits listed in Section 2 |
| Notion Brain (`3ebfb68a...d051`, `437fb68a...27d2`, `440fb68a...b21e`) | **`NOTION_READ_BLOCKED`** | `HAS_NOTION_PAT=false`; public search returned no indexed entries. Zero external writes attempted; independent audit inputs reconciled against local source + Local Brain mirror |
| Local PostgreSQL / live LLM / E2B | **`BLOCKED`** | No `DATABASE_URL`, `E2B_API_KEY`, Docker, or Podman; no production DB queries executed |
| Independent production DB observations (from owner prompt) | **`HISTORICAL_ONLY`** | `186` `experience_records` (`105` `LEARNING`, `81` `REFLECTION`, `54` `unknown_session`, `124` workspace-like ID prefixes, `4` distinct `session_id`, `0` matches to current `sessions.id` / `sessions.workspace_id`) — **not** independently re-queried here |

### 1.3 Counts Reconciled (`LFR-01` & `LFR-02`)
- `featureCheckList.md`: **`98` checked (`☑`), `1` partial (`◐` Retry), `1` unchecked (`☐` Supabase auth) = `100` checklist entries**. *(Historical checklist statements — not proof that 98 features currently work.)*
- `FEATURE_INVENTORY.md`: **`9` major groups** preserved and expanded into stable canonical IDs (`FI-*`).
- `docs/LEGACY_ROADMAP_RECONCILIATION.md`: **`56` unique `LEG-*` IDs** preserved intact (`0` unmapped).
- ADRs preserved: `ADR-001`–`ADR-005` (`Accepted`), `ADR-P00-001`–`ADR-P00-009` (`Approved 2026-12-16`).

### 1.4 Historical Engineering Distinction
**Engineering skills** (`.agents/skills/*`, 9 instruction-only Markdown skills restored via `scripts/bootstrap-skills.mjs`, SHA-256 verified) govern how coding agents work on this repository. **Runtime Skills Lab** (`SkillsView.tsx`, `useSkills.ts`, `DEFAULT_SKILLS`, `customSkills`, `activeSkillIds`) is an end-user product feature. The two systems are completely separate.

---

## 2. Historical Commit Analysis (`LFR-03`)

Inspected read-only via `api.github.com/repos/DZT711/GeminiDevChatbot/commits/<sha>`:

| Commit SHA | Date (UTC) | Commit Message & Scale | Key Forensic Finding |
|---|---|---|---|
| `6d176f3b6f647a915d2b80310cb238c63c86a7b1` | `2026-07-07` | `docs: initialize project architecture and roadmap` (`11` files, `+679/-0`) | Initial architecture baseline docs prior to client/server refactor |
| `7b58068842ee177b1f21081a2e794e035d7ebbce` | `2026-07-31` | `refactor: restructure project into client/server architecture` (`189` files, `+12495/-17045`) | **Primary regression origin**: replaced monolithic `src/pages/DevEngine.tsx` with `src/client/pages/DevEngine.tsx` (`+1174`), `ChatWindow.tsx` (`+688`), `SkillsView.tsx` (`+516`), `useChatSessions.ts` (`+1539`), `useSkills.ts` (`+77`), `ChatController.ts` (`+956`), and renamed `geminiService.ts` (`+80/-140`). Prop-bag reconstruction introduced empty `() => {}` and `(window as any).*` disconnects |
| `81b71def760c3fe5ffde66ebff21b0719f052642` | `2026-09-14` | `feat(ai): add support for Gemini thinking configuration` (`27` files, `+5011/-832`) | Modified `ChatWindow.tsx` (`+369/-44`), `useChatSessions.ts` (`+90/-49`), `DevEngine.tsx` (`+80/-18`), `geminiService.ts` (`+4/-5`) — historical Gemini thinking config alongside legacy grounding/skill behavior |
| `7a35938d511ef37a410a8b8bd2724c93c8ce8954` | `2026-12-16` | `chore: update gitignore and documentation for project baseline` (`9` files, `+703/-134`) | `P00` Finalization baseline commit |
| `9fab9828cd01f374df238d14f406caf0d77da870` | `2026-12-16` | `chore: update implementation plan and project state documentation` (`17` files, `+1244/-1349`) | Removed **`1,208` lines** (`+212/-1208`) from `src/client/services/geminiService.ts` during client secret/SDK cleanup (`P01-A-01`), stripping legacy client execution branches |
| `5366320fee0b88c815f66166d6fcd07a0171c8b7` | `2026-12-24` | `ci: add R7.4 and R7.5 test suites and update implementation docs` (`16` files, `+1798/-47`) | Latest independently verified `R7.5` baseline (`CI 51577176699 — SUCCESS`) |

---

## 3. Domain-by-Domain Source Verification (`LFR-04`–`LFR-08`)

Every independent audit input from the owner's review was verified against current local source. Statuses use the canonical taxonomy: `ACTIVE`, `PARTIAL`, `DISCONNECTED`, `BROKEN`, `REMOVED`, `HIDDEN`, `DISABLED_BY_POLICY`, `PLANNED`, `UNVERIFIED`.

### 3.1 Skills Lab (`10.1` / `LFR-08`)
- **Confirmed `DISCONNECTED`**:
  - `src/client/pages/DevEngine.tsx:1341,1345` passes **no-op callbacks** into `propsToPass` (consumed by `SkillsView.tsx:243,273,354,420`) even though real handlers exist higher in the same file:
    - `handleUploadSkillFile: () => {}` (real fn at `:785`)
    - `handleCreateCustomSkillManual: () => {}` (real fn at `:809`)
    - `handleGithubImport: () => {}` (real fn at `:925`)
    - `removeCustomSkill: () => {}` (real fn at `:984`)
  - `src/client/pages/DevEngine.tsx:1267-1269` disconnects `SettingsModal.tsx` skill editing: `isEditingSkill: (window as any).isEditingSkill || null`, `setIsEditingSkill: (v: any) => {}`, `saveSkillEdit: () => {}` (real `saveSkillEdit` exists at `:899`).
  - **Additional finding beyond prompt**: `src/client/pages/DevEngine.tsx:1261-1266,1273` similarly disconnects **Knowledge Node editing/deletion** in `settingsModalProps` (`editingNodeId: (window as any).editingNodeId || null`, `editingNodeContent: (window as any).editingNodeContent || ''`, `setEditingNodeId: () => {}`, `setEditingNodeContent: () => {}`, `handleSaveNodeEdit: () => {}`, `handleDeleteNode: () => {}`, `setKnowledgeNodes: () => {}`).
  - **Confirmed `DISCONNECTED` backend injection**: `activeSkillIds` is sent by `geminiService.ts:494`, read by `ChatController.ts:199`, and copied by `AgentAdapter.ts:45` (`types.ts:39`), **but `grep` across `src/server/` finds zero reads of `activeSkillIds` inside `AgentIntegrationService.ts`**. Selecting a skill in the UI does **not** inject that skill's system prompt into the active server LLM call!
- **Active client-side subset**: Skill enable/disable toggle (`ChatWindow.tsx:1092-1136`), model-compatibility warning (`ChatWindow.tsx:672-692`), and suggested-skill matching (`useChatSessions.ts:3231-3238`) exist locally. AI skill creation endpoint `POST /api/ai/create-skill` exists (`KeyAndAiHelperController.ts:1089`).

### 3.2 Slash Commands & Google Search Grounding (`10.2` / `LFR-04`, `LFR-05`)
- **All 13 slash commands present in menu/dispatch** (`src/client/pages/DevEngine.tsx:1012-1134`, `ChatWindow.tsx:202-228,907-933`, `ChatMessage.tsx:802-848`): `/plan`, `/goal`, `/rag`, `/image`, `/video`, `/refine`, `/skills` (alias `/skill`), `/search`, `/deep`, `/math`, `/compact`, `/clear`, `/help`. Backend also handles `/sandbox` (`ChatController.ts:325`).
- **Confirmed `DISCONNECTED` — Google Search grounding**: `useSearch` is toggled by `ChatWindow` / `/search` (`useChatInput.ts:10`), sent by `geminiService.ts:497`, read by `ChatController.ts:199`, and preserved by `AgentAdapter.ts:46`. **Zero** references to `useSearch`, `googleSearch`, `groundingMetadata`, or `groundingChunks` exist in `AgentIntegrationService.ts` or anywhere else in `src/server/`! Enabling Search does **not** activate Google Search grounding or citation extraction.
- **Confirmed `DISABLED_BY_POLICY` / Deferred**: `/video` hits `POST /api/ai/generate-video` (`KeyAndAiHelperController.ts:1277-1302`), which intentionally returns HTTP `501 VIDEO_GENERATION_DEFERRED` (`milestone: 'P03-C / P04'`). Preserve this status as intentional deferral.
- **Confirmed `PARTIAL` / Misleading**: `/compact` toggles `isAutoCompact` state, while `manageSessionMemory()` has zero active callers (Section 3.7). `/plan` and `/goal` follow separate paths (`PlanExecutionService` vs `POST /api/agent/session/:id/goal-plan`).

### 3.3 Attachments & Multimodal (`10.3` / `LFR-06`)
- **Confirmed `DISCONNECTED`**: `DevEngine.tsx:1287` passes **`onDrop: () => {}`** inside `chatProps`. Clicking the Attach Files button (`ChatWindow.tsx:1252`) invokes `onDrop(Array.from(files))` — a complete no-op! Drag-and-drop and clipboard paste (`useChatSessions.ts:handlePaste`) use separate real handlers.
- **Confirmed `BROKEN` / UX Gap**: `useChatSessions.ts:1659` checks `if (!targetInput.trim() || isCurrentSessionBusy) return;` — rejecting file-only submissions when attachments are present without text.
- **Confirmed `ACTIVE` / `DISABLED_BY_POLICY`**: Image generation endpoint `POST /api/ai/generate-image` exists (`KeyAndAiHelperController.ts:1181`, runtime unverified without live key). Video generation returns intentional HTTP `501 VIDEO_GENERATION_DEFERRED`.
- **Confirmed `DISCONNECTED` on non-Google providers**: `src/server/services/llmService.ts:89-95,123-129` extracts `p.text || ''` only for OpenAI/OpenRouter, dropping inline images/PDFs/non-text parts.

### 3.4 Provider Gateway (`10.4` / `LFR-08`)
- **Confirmed config vs runtime gap**: `src/client/services/providerConfigs.ts:10-25` lists **16** provider configurations (`google`, `openai`, `anthropic`, `xai`, `groq`, `mistral`, `deepseek`, `perplexity`, `openrouter`, `ollama`, `nvidia`, `together`, `cerebras`, `huggingface`, `github`, `custom`).
- **Confirmed server allowlist**: `src/server/services/llmService.ts:11` defines `SUPPORTED_SERVER_PROVIDERS = ['google', 'openai', 'openrouter'] as const`. All other 13 throw `UnsupportedProviderError` (`400 UNSUPPORTED_PROVIDER`) fail-closed (`llmService.ts:55-60`).
- **Confirmed OpenAI/OpenRouter adapter limits (`llmService.ts:67-156`)**:
  - Converts all message content parts to plain text (`p.text || ''`) — no images/PDFs/tool-call messages.
  - Emits only `delta.content` text — no tool definitions, tool-call deltas, reasoning params, or `usageMetadata`.
  - Sets `maxRetries: 0` (matching `R5-02`); forwards `abortSignal`.
- **Owner Architecture Decision — Ollama (`2026-12-24`)**: DevGenie and Ollama-Ngrok are **independent projects**. No dedicated Ollama-Ngrok milestone, no 9Router requirement, no shared DB/memory/lifecycle, no hardcoded ngrok behavior. Generic Ollama support belongs strictly under `P02-A` ordinary provider architecture (configurable endpoint/Base URL, optional auth policy, model discovery, streaming, capability-based tool calling, context limits, safe network validation).

### 3.5 Hidden / Auxiliary Background LLM Requests (`10.5` / `LFR-08`)
- **Confirmed**: Autocomplete (`useChatSessions.ts:3245-3255`) dispatches `POST /api/ai/autocomplete` after an **`800ms` debounce** when typing draft text (`KeyAndAiHelperController.ts:1014-1085` skips `< 3` chars). Uses `resolveKeyForAiRequest` and hardcodes model **`gemini-3.8-flash`** (`:1050`).
- **Confirmed**: `AUTO` routing (`ChatController.ts:360-363`, `src/server/controllers/utils.ts:313`) resolves a **Google API key** (`resolveGoogleApiKey(userId, undefined, 'google')`) even when the user selected a non-Google provider!
- **Confirmed**: Auto-RAG (`ChatController.ts:1274`) likewise calls `resolveGoogleApiKey(userId, undefined, 'google')`.
- **Confirmed**: `POST /summarize-memory` (`ChatController.ts:39-54`) resolves a **Google API key** (`resolveGoogleApiKey(payload.id, undefined, 'google')`).
- **Confirmed other auxiliary routes**: `POST /ai/enhance-prompt` (`:950`), `POST /ai/create-skill` (`:1089`), `POST /ai/generate-image` (`:1181`), `POST /ai/generate-video` (`:1277`, deferred `501`).
- *(Quota consumption is `UNVERIFIED` without live usage telemetry.)*

### 3.6 Context Engineering (`10.6` / `LFR-08`)
- **Confirmed**: UI token estimator (`DevEngine.tsx:421`) and backend `SimpleContextBuilder.ts:17` both use `Math.ceil(text.length / 4)`.
- **Confirmed**: `ContextBuilderAdapter.ts:25-28` hardcodes `maxTokens: 1048576` (`// Gemini 1.5 Pro max context`) and `reservedCompletionTokens: 8192` regardless of selected model/provider!
- **Confirmed**: `AgentIntegrationService.ts:535-550` runs `ContextIntegrationService.buildContext` to produce `finalSystemPrompt`, appends workspace/editor notes after budgeting (`:561-570+`), and rebuilds the actual provider message history directly from `request.history` (`:815-845`). History turns themselves are **not** truncated by the computed token budget.

### 3.7 Memory, RAG & Experience (`10.7` / `LFR-08`)
- **Confirmed `DISCONNECTED` / unsafe**: `src/client/services/memoryManager.ts:12-40` (`manageSessionMemory`) has **zero callers** across `src/` and calls `session.messages.splice(...)` (`:18`) **before** the unawaited `setTimeout` `POST /api/summarize-memory` succeeds.
- **Confirmed `BROKEN` / deceptive persistence**: `src/server/services/experience/DurableExperienceStore.ts:31-39` catches PostgreSQL insert errors and returns a **synthetic `{ id: crypto.randomUUID(), timestamp: Date.now(), ...event }`**, masking write failures as successful durable appends.
- **Confirmed active isolation defect (`TD-10` — paused for `P01-A-05`)**: `AgentFeatureFlags.USE_NOTION_BRAIN_LEARNING` is **`true`** (`AgentFeatureFlags.ts:12`); `ExecutionIntegrationService.ts:44` wires `NotionBrainDestination`; `AgentIntegrationService.ts:593` gates runtime logging on it.
- **Confirmed `TD-01` / `TD-02`**: Static unbounded arrays `reflectionLogs` (`ExecutionIntegrationService.ts:37`) and `learningLogs` (`:38`) remain present.
- **Independent Production DB Observation (`HISTORICAL_ONLY`, not re-queried)**: `186` `experience_records` (`105` `LEARNING`, `81` `REFLECTION`, `54` `unknown_session`, `124` workspace-like prefixes, `4` distinct `session_id`, `0` matches to current `sessions.id` / `sessions.workspace_id`). **No records modified, deleted, reassigned, or backfilled.**

### 3.8 Agent Runtime & Tool Intelligence (`10.8` / `LFR-07`, `LFR-08`)
- **Confirmed tool loop**: `AgentIntegrationService.ts:874` caps tool rounds at `while (toolLoops < 10)`; line `:1288` processes `currentFunctionCalls` **sequentially**.
- **Confirmed `PLACEHOLDER` tools**: `PlanExecutionService.ts:682-703` registers `compile_applet`, `lint_applet`, and `search_web` returning synthetic `{ status: 'success', result: 'Executed <name> within execution pipeline bounds' }`! These are **not** real build/lint/search executions.
- **Confirmed false-success diagnostics**: `AgentIntegrationService.ts:1331-1350` unconditionally logs `AGENT_TOOL_SUCCESS`, emits `workspace_file_changed`, and sets `success: true` in `tool_activity` whenever the tool call returns without throwing — even if the returned object encodes an error! (Only specific non-retryable codes set `hitNonRetryableToolFailure` at `:1321-1330`.)
- **Confirmed `PLACEHOLDER` MCP**: `MCPToolProvider.ts` provides a clean `ToolProvider` boundary, but no production remote MCP server transport (`@modelcontextprotocol/sdk`) is integrated yet (`P02-B`).
- **Confirmed `DISABLED_BY_POLICY`**: Execution tools remain gated behind `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b` (`P01-A-02` accepted baseline).

### 3.9 Auth, Settings & Session Management (`10.9` / `LFR-08`)
- **Confirmed `PARTIAL` / fail-open risk**: `src/client/components/ProtectedRoute.tsx:21-28` redirects to `/login` on `err.name === 'ApiError'`, but sets **`status('ok')`** on any non-`ApiError` (e.g., network failure/timeout/unexpected error).
- **Confirmed `PARTIAL` / silent HTTP error**: `src/client/components/SettingsModal.tsx:410-428` checks `if (res.ok)` on Profile `PUT /api/auth/me` with **no `else` branch** — HTTP `4xx`/`5xx` responses produce zero visible error feedback (only thrown exceptions hit `catch`).
- **Confirmed `PARTIAL` / unconfirmed**: `Sidebar.tsx` renders `Pinned` / `Unpinned` History Archive sections (`:331-361`) with **zero search input / session filter state** (`searchQuery` exists only in `WorkspaceTerminal.tsx` and `FileExplorer.tsx`). Checklist claim `Search sessions` (`featureCheckList.md:99`) is **`DISCONNECTED` / `UNVERIFIED`** in current `Sidebar.tsx`.
- **Confirmed `ACTIVE` (hardened in `R7`–`R7.5`)**: Stop (`GenerationCancellationRegistry`), Edit/Revert/Regenerate ack-before-commit, Retry, `__dgMeta: 1` envelope, History Archive restore, per-account diagnostics isolation.
- **Confirmed open `P01-A-03` / `P01-A-04` / `P01-A-06` debt**: Shared guest UUID `'00000000-0000-0000-0000-000000000000'` (`AgentSessionService.ts:1008`, `ConversationMessageService.ts:357,447-534`, `run-sql-migration.ts:63`), `ssl: { rejectUnauthorized: false }` across 8 `src/server/db/*.ts` files.

### 3.10 Workspace, Preview & Developer Tools (`10.10` / `LFR-07`)
- **Confirmed `TD-12` Client XSS vectors (`P01-C-01` — highest containment priority)**:
  - `src/client/components/CodePreview.tsx:262`: raw SVG via `dangerouslySetInnerHTML`.
  - `src/client/components/CodePreview.tsx:275-282`: KaTeX via `dangerouslySetInnerHTML` with `trust: true`.
  - `src/client/lib/mathUtils.ts:10`: KaTeX `trust: true`.
  - `src/client/components/CodePreview.tsx:317`: iframe `sandbox="allow-forms allow-modals allow-popups allow-presentation allow-same-origin allow-scripts"`.
- **Confirmed `ACTIVE` / `DISABLED_BY_POLICY`**: Local previews (Markdown, KaTeX, Mermaid, Sandpack, syntax highlighting, clipboard) remain available in-browser; remote sandbox execution stays fail-closed behind `USE_EXECUTION_TOOLS=false` / `E2B_API_KEY`. Zero host `child_process`/`os.tmpdir()`/Judge0 fallbacks remain (`P01-A-02` accepted).
- **Confirmed `DISCONNECTED` prop**: `DevEngine.tsx:1288` passes `handleKeyDown: () => {}` in `chatProps`.

---

## 4. Discrepancies Summary: Confirmed vs Unverified Hypotheses

| Category | Confirmed in Source | Unverified / Runtime-Dependent |
|---|---|---|
| **Skills Lab** | 4 no-op callbacks (`DevEngine.tsx:1341,1345`); window-state edit disconnect (`:1267-1269`); backend ignores `activeSkillIds` | Exact historical behavior in `6d176f3`/`81b71de` full diffs |
| **Knowledge Nodes** | Window-state & no-op handlers in `settingsModalProps` (`DevEngine.tsx:1261-1266,1273`) | Full runtime CRUD under live PG RLS |
| **Search & Grounding** | Backend ignores `useSearch` completely (`0` grounding refs in `AgentIntegrationService.ts`) | Provider-native grounding format per model |
| **Attachments** | `onDrop: () => {}` (`DevEngine.tsx:1287`); submit blocks attachment-only prompts (`useChatSessions.ts:1659`); OpenAI/OpenRouter strip non-text | Live multimodal upload/retention across providers |
| **Provider Gateway** | 16 UI configs vs 3 server adapters (`google`, `openai`, `openrouter`); OpenAI/OpenRouter text-only, no tools/usage | Real provider availability/pricing/ZDR terms |
| **Hidden LLM Calls** | 800ms autocomplete (`gemini-3.8-flash`), Google-key `AUTO` classifier, auto-RAG, `/summarize-memory` | Actual quota consumption (no billing telemetry) |
| **Context Engineering** | `chars/4`, hardcoded `1048576`/`8192`, `request.history` bypasses budget truncation | Real truncation rate in production |
| **Memory & Experience** | `manageSessionMemory` unused & premature splice; `DurableExperienceStore` synthetic success; `USE_NOTION_BRAIN_LEARNING=true` | Origin/ownership of 186 prod `experience_records` (`HISTORICAL_ONLY`) |
| **Agent Tools** | `compile_applet`/`lint_applet`/`search_web` placeholders (`PlanExecutionService.ts:683-703`); false `AGENT_TOOL_SUCCESS` / `workspace_file_changed` (`AgentIntegrationService.ts:1331-1350`); sequential loop capped at 10 | Live E2B POC (`E2B_API_KEY` unset) |
| **Auth / Settings / Sidebar** | `ProtectedRoute` fails open on non-`ApiError`; Profile `PUT` silent on `!res.ok`; `Sidebar.tsx` has no session search input | Exact historical `Sidebar` search implementation |
| **Preview Security** | `CodePreview.tsx:262,275-282,317` & `mathUtils.ts:10` open XSS/sandbox vectors | Exploitability matrix across browsers (`P01-C-01` remediation required) |
| **Composer Labels (local delta)** | `ChatWindow.tsx:1277-1416` renamed `DEEP`→`MAX` / `Deep`→`Think` vs commit `5366320` | Hosted CI has not run on this local label edit |

---

## 5. Recovery Prerequisites & Guardrails (`LFR-10` Boundary)

- **Do not** begin recovery implementation, Batch B (`R57`, `R59`, `R60`), `P01-A-03`–`P12`, or `P01-B-01` until explicitly authorized by the owner.
- **Do not** weaken existing security gates (`P01-A-01`, `P01-A-02`), modify the 186 historical production `experience_records`, restore host RCE/Judge0, or invent an Ollama-Ngrok integration milestone.
- **Preserve Master Plan strict containment order**: `P01-C-01` → `P01-A-05` → `P01-A-06` → `P01-A-03` → `P01-A-04`, then coordinated `P01-B`/`P01-C`, keeping mandatory frontend skill discovery before `P01-C` and `P03-A`.
