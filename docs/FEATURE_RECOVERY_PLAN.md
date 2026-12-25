# DevGenie — Feature Recovery Plan (`LFR-08`–`LFR-10`)

> **Status**: `PROPOSED — AWAITING INDEPENDENT REVIEW & OWNER AUTHORIZATION`  
> **Date**: `2026-12-25` (`LFR-R1`)  
> **Scope**: Planning only. **Zero production code, schema, dependency, or legacy recovery changes are authorized by this document.** *(Only `LFR-R1` CI export hygiene remediation & `R53.8` fixture tests were implemented separately.)*  
> **Canonical Roadmap**: [`IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md) (`P01-A-01`, `P01-A-02`, and **`LFR-R1` / `LFR-R1.2`** accepted @ `a71dfab2` / CI [`51833560829`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51833560829); strategic roadmap proposals live in [`PRODUCT_ROADMAP.md`](./PRODUCT_ROADMAP.md); `P01-A-03`–`P12`, Batch B `R57`/`R59`/`R60`, and `P01-B-01` implementation remain paused). Historical CI [`51770274248`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51770274248) (`b213c51d4e57bfa8ab777eb1850ce683a8124d8c`) is preserved as historical evidence only. Granular sub-capability IDs (`FI-*-a/b/...`) and the exact 100-row checklist cross-reference live in [`FEATURE_INVENTORY.md`](../FEATURE_INVENTORY.md) Section 10.

---

## 1. Strict Sequencing & Containment Order (Master Plan Preserved)

All proposed legacy feature recovery work slots into — and **never bypasses** — the Master Plan containment order:

```text
1. P01-C-01  (Client XSS containment: SVG / Mermaid strict / KaTeX trust:false / iframe sandbox)
2. P01-A-05  (Developer Brain Isolation — Invariant 17: USE_NOTION_BRAIN_LEARNING=false + fail-closed DurableExperienceStore)
3. P01-A-06  (Non-destructive startup DB checks + CA-verified Postgres TLS across 8 db/*.ts files)
4. P01-A-03  (Centralized JWT/RBAC, ProtectedRoute fail-closed, SSRF guard, OAuth state/PKCE)
5. P01-A-04  (AES-256-GCM migration, shared guest UUID 00000000-... removal, strict RLS)
   ─────── Coordinated Foundation (after mandatory `find-skills` discovery before P01-C) ───────
6. P01-B-01 / P01-B-02  (Durable resource-scoped persistence, OCC, chat_runs, dual-cursor agent_events, static log removal)
   & P01-C-02 / P01-C-03 / P01-C-04  (Unified apiClient, DevEngine prop-bag untangling, rewired disconnected controls, <= 400 KB gz)
   ─────── Capability & Intelligence Milestones ───────
7. P02-A  (Unified Model Gateway, generic Ollama adapter, multimodal non-Google adapters, auxiliary LLM policy, model-aware context budgets)
8. P02-B  (Backend activeSkillIds injection, real web_search / Google Search grounding, @modelcontextprotocol/sdk)
9. P02-C  (BaseStreamEvent v1, actual usageMetadata, truncation, dual-cursor replay)
10. P02-D (Real compile_applet / lint_applet verification, truthful tool success/failure reporting, Provider Contract Suite)
   ─────── Owner-Reviewed Interactive Prototype Gate Required Before Broad P03-A Redesign ───────
11. P03-A / P03-B / P03-C (Chat-First UI, Sidebar session search, unified ContentBlock renderer, Shiki worker, Diagnostics, Image/Video UX)
12. P04 / P05 (Durable pgmq jobs, live sandbox POC, safe memory compaction, Hybrid RAG/CAG/KAG, governed PromotionService)
```

> **Preserved Gates**:
> - Mandatory `find-skills` / equivalent discovery check before starting **`P01-C`**.
> - Design research + **owner-reviewed interactive prototype approval** + visual regression + WCAG AA accessibility checks before broad **`P03-A`** redesign.
> - Batch B (`R57`, `R59`, `R60`) remains deferred until explicitly authorized.

---

## 2. Prioritized Recovery Items (`REC-*`)

| Recovery ID | Feature(s) | Severity | Root Cause (Verified) | Target Phase | Dependencies | Acceptance Criteria | Rollback Notes |
|---|---|---|---|---|---|---|---|
| `REC-01` | `FI-SEC-02` (`CodePreview` SVG/KaTeX/iframe, `mathUtils` KaTeX) | **P0 CRITICAL** | Unsanitized SVG `dangerouslySetInnerHTML`, KaTeX `trust: true`, `allow-same-origin allow-scripts` iframe (`TD-12`) | **`P01-C-01`** | `dompurify` (approved install upon start) | Zero unsanitized HTML sinks; Mermaid `securityLevel: 'strict'`; KaTeX `trust: false`; opaque cross-origin preview sandbox; XSS payload E2E tests pass | Feature-flag safe fallback to plain code block |
| `REC-02` | `FI-KNW-04` (Notion Brain isolation + `DurableExperienceStore`) | **P0 CRITICAL** | `USE_NOTION_BRAIN_LEARNING=true` (`AgentFeatureFlags.ts:12`); `DurableExperienceStore.ts:31-39` fabricates UUIDs on DB insert failure (`TD-10`) | **`P01-A-05`** | None | Runtime flag `false` by default; `NotionBrainDestination` unreachable from user chats; store returns typed error on DB failure (never synthetic success); **zero** mutation of the 186 historical prod rows | Flag revert prohibited for user isolation; keep read-only historical archive |
| `REC-03` | `FI-SEC-03` (Startup DDL + 8-file Postgres TLS) | **P0 HIGH** | `db/index.ts` auto-DDL; `run-sql-migration.ts:13` destructive drops; `rejectUnauthorized: false` in 8 files (`TD-17`/`TD-19`) | **`P01-A-06`** | `DATABASE_SSL_CA` / test PG | Read-only schema readiness check on boot; explicit CLI migrations; CA-verified TLS in production | Keep explicit opt-in local dev flag for loopback PG only |
| `REC-04` | `FI-AUTH-04`/`05` (`ProtectedRoute` fail-open, OAuth/SSRF/RBAC) | **P0 HIGH** | `ProtectedRoute.tsx:21-28` sets `'ok'` on non-`ApiError`; missing OAuth `state`/PKCE (`TD-09`) | **`P01-A-03`** | None | `ProtectedRoute` fails closed (`error` / retry / `/login`) on network/unexpected errors; centralized JWT/RBAC middleware; negative auth E2E tests pass | Revert route-specific gate only if broken login UX, never fail open |
| `REC-05` | `FI-AUTH-03`, `FI-SEC-01`, `FI-KNW-01/02` (Guest UUID, GCM, RLS) | **P0 HIGH** | Shared `00000000-...` guest UUID (`TD-18`), legacy CBC, weak RLS | **`P01-A-04`** | `P01-A-03`, test PG | Read-only legacy decrypt fallback preserved; strict non-superuser RLS suite passes; zero cross-tenant fallback | Keep read-only legacy decrypt fallback until data re-encrypted |
| `REC-06` | `FI-INP-02` (Attach Files `onDrop: () => {}`, attachment-only submit) | **P1 HIGH** | Prop-bag disconnect in `DevEngine.tsx:1287` (`7b580688`); `useChatSessions.ts:1659` requires `targetInput.trim()` | **`P01-C-02`** | `P01-C` skill check | Attach Files opens picker and adds files via shared handler; drag-drop, paste, and picker share validation; file-only prompts allowed when valid attachment present; E2E verifies payload | Disable file-only toggle safely if provider rejects empty text |
| `REC-07` | `FI-INT-02` (Profile `PUT /api/auth/me` silent error) & `FI-UX-05` (`handleKeyDown: () => {}`) | **P1 MEDIUM** | Missing `else` branch at `SettingsModal.tsx:410-428`; dead prop at `DevEngine.tsx:1288` | **`P01-C-02` / `P01-C-03`** | `P01-C` skill check | Non-2xx `PUT /api/auth/me` renders explicit inline error and retains unsaved draft; `handleKeyDown` wired or removed cleanly | Low risk; isolated UI change |
| `REC-08` | `FI-SKL-03..06`, `FI-KNW-03` (Skills Lab & Knowledge Node edit/delete disconnects) | **P1 HIGH** | `DevEngine.tsx:1261-1269,1273,1341,1345` pass `() => {}` and `(window as any).*` (`7b580688`) | **`P01-C-03`** *(UI rewire)* | `P01-C` skill check, `P01-A-04` (for node CRUD) | All 4 Skills Lab actions, Skill Edit, and Knowledge Node Edit/Delete call typed handlers (zero `window as any` or no-op props); unit + Playwright CRUD tests pass | Keep feature flags or hide unavailable buttons rather than no-op clicks |
| `REC-09` | `FI-SKL-01/02` (Backend `activeSkillIds` prompt injection) | **P1 HIGH** | `AgentIntegrationService.ts` never reads `request.activeSkillIds` | **`P02-B`** | `REC-08`, `P02-A` token budget | Selected skills deterministically inject bounded, tenant-validated system instructions; model compatibility checked; prompt-size budget respected; negative ownership tests pass | Per-skill toggle disables injection immediately |
| `REC-10` | `FI-MOD-03..06`, `FI-INP-09` (Unified Gateway, non-Google multimodal/tools, generic Ollama, auxiliary LLM policy) | **P1 HIGH** | 16 UI configs vs 3 server adapters; OpenAI/OpenRouter strip non-text & drop tools/usage; hidden Google-key calls (`autocomplete`, `AUTO`, auto-RAG) | **`P02-A`** | `P01-A-03`/`04`, `P01-B-01` | Capability registry drives UI; generic Ollama adapter (no ngrok coupling, SSRF-validated); multimodal & tool-call adapters verified via `P02-D` contract suite; auxiliary calls obey Section 3 policy | Per-provider allowlist flag keeps fail-closed `400 UNSUPPORTED_PROVIDER` |
| `REC-11` | `FI-INT-05` (Model-aware context budgeting & history truncation) | **P1 HIGH** | `chars/4` UI+server; hardcoded `1048576`/`8192`; `request.history` bypasses budget | **`P02-A`** *(baseline)* → **`P05`** *(compression)* | `P02-A` capability registry | Exact/calibrated model-aware estimator replaces hardcoded `1048576`; post-budget notes accounted for; history trimmed or summarized within Section 4 design | Safe conservative margin (`85%` of context) until exact tokenizer verified |
| `REC-12` | `FI-INP-10` (Google Search grounding `useSearch`) & `FI-INT-06` (`search_web`, `MCPToolProvider`) | **P1 HIGH** | Zero server wiring for `useSearch`; `search_web` & MCP are placeholders | **`P02-B`** | `P02-A` | Real search returns verifiable citations (`groundingMetadata` or structured sources); honest unavailable error when unconfigured; `@modelcontextprotocol/sdk` Streamable HTTP behind `ExecutionPipeline` | Disable toggle with truthful reason when key/provider unsupported |
| `REC-13` | `FI-INT-06` (`compile_applet`, `lint_applet` placeholders & false `AGENT_TOOL_SUCCESS`) | **P1 HIGH** | `PlanExecutionService.ts:682-703` stubs return `{ status: 'success' }`; `AgentIntegrationService.ts:1331-1350` marks error payloads `success: true` | **`P02-D`** | `P01-A-02` sandbox policy | Placeholder stubs removed or gated `DISABLED_BY_POLICY` until backed by real sandbox execution; tool outcome classifier reads structured error fields before logging success or emitting `workspace_file_changed` | Fail-closed unavailable response when `USE_EXECUTION_TOOLS=false` |
| `REC-14` | `FI-SESS-05` (`Sidebar` session search) | **P2 MEDIUM** | Search input missing from `Sidebar.tsx` despite `featureCheckList.md:99` | **`P03-A`** | Owner-reviewed `P03-A` prototype | Client/server-safe search filters Pinned & Unpinned sessions + History Archive with empty state & keyboard clear | Isolated sidebar input |
| `REC-15` | `FI-UX-03` (`manageSessionMemory` compaction) | **P2 MEDIUM** | Zero callers; destructive `splice()` before unawaited `setTimeout` summarize call | **`P05`** | `P01-B-01`, `P02-A` budget | Never mutates/splices local messages before durable server summary commits; keeps original turn archive accessible | Non-destructive summary checkpoint only |
| `REC-16` | `FI-INP-07` (`/video` generation) | **P3 DEFERRED** | Intentional HTTP `501 VIDEO_GENERATION_DEFERRED` | **`P03-C` / `P04`** | Explicit owner scope | Keep truthful `501` UI notice until authorized | N/A |

---

## 3. Proposed Governed Auxiliary LLM Invocation Policy (`P02-A` Design Input)

Every non-chat LLM request must pass through one explicit policy boundary (zero hidden cross-provider surprises):

1. **User-Explicit Consent Classes**:
   - `EXPLICIT_ACTION`: `/refine` (`enhance-prompt`), AI skill generator (`create-skill`), `/image` — allowed on click with visible active model/provider chip and `AbortSignal`.
   - `OPTIONAL_ASSIST`: `autocomplete` (`800ms` debounce) — **default off or explicit user toggle**, per-user rate limit, hard minimum length, max input slice, cancellation on keystroke/blur, and **never** silently charges a different provider's key than selected.
   - `INTERNAL_ROUTING`: `AUTO` mode classifier & auto-RAG — **must** prefer deterministic local routing first (`intentRouter.ts`, already active in `R4`); if an LLM pre-call is ever required, restrict it to the **user's active authorized provider/key** or an explicitly opted-in auxiliary model (never implicit `resolveGoogleApiKey(..., 'google')` when OpenAI/OpenRouter/Ollama is active).
2. **Hard Invariants**:
   - Zero silent fallback across providers or free→paid tiers (`ADR-P00-005`).
   - Emit privacy-safe numeric telemetry (`purpose`, `provider`, `model`, `promptTokens`, `completionTokens`, `estimatedCostClass`, `latencyMs`) — never raw prompt text.
   - All auxiliary calls obey `RetryBudgetGovernor` (zero SDK hidden retries) and strict abort propagation.

---

## 4. Proposed Model-Aware Context Budget Design (`P02-A` / `P05` Design Input)

Replaces `chars/4`, hardcoded `1048576`/`8192`, and unbudgeted `request.history`:

```text
effectiveContextLimit = ModelCapabilityRegistry.getContextWindow(provider, model)  // conservative fallback if unknown
reservedOutputTokens  = AdaptiveOutputBudget.clamp(preset, userCap, modelMaxOut, affordableMax)  // FINAL-09
systemBudget          = tokens(baseSystemPrompt) + tokens(activeSkills) + tokens(workspaceNotes)  // BEFORE history!
safetyMargin          = ceil(effectiveContextLimit * 0.05)  // absorbs heuristic tokenizer variance
historyBudget         = max(0, effectiveContextLimit - reservedOutputTokens - systemBudget - safetyMargin)
packedHistory         = packNewestWithinBudget(request.history, historyBudget)  // never drop active user turn silently
```

- When exact tokenizer isn't bundled for a provider, calibrate conservative per-script ratios (code/CJK/Vietnamese/English) and show `"estimated"` vs `"measured"` in diagnostics (`provider usageMetadata` reconciles after stream ends).
- When `packedHistory` drops older turns, surface an explicit non-destructive context notice (`"N older messages omitted from request"`) — never splice persisted history.

---

## 5. Owner Decisions Captured & Open Gates

| Decision | Status | Details |
|---|---|---|
| **DevGenie ↔ Ollama-Ngrok Separation** | **`OWNER DECIDED (2026-12-24)`** | Independent projects. **Rejected**: dedicated Ollama-Ngrok milestone, 9Router requirement, shared DB/memory/lifecycle, ngrok hardcoding. Generic Ollama belongs strictly under `P02-A`. |
| **186 Historical `experience_records`** | **`OWNER PRESERVED (DO NOT MODIFY)`** | Observed historically (`HISTORICAL_ONLY`). Zero deletion, backfill, or reassignment until `P01-A-05` + explicit data governance authorization. |
| **Chat-First Redesign (`P03-A`)** | **`GATE ACTIVE`** | Requires design research + owner-reviewed interactive prototype + visual regression + WCAG AA checks before implementation. |
| **`P01-C` Engineering Skill Check** | **`GATE ACTIVE`** | Requires `find-skills` / equivalent discovery check before starting `P01-C`. |
| **Implementation Authorization** | **`PAUSED`** | Pending independent review of `LFR-01`–`LFR-10` docs and explicit owner go-ahead for the next single scoped batch. |
