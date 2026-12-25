# DevGenie — Canonical Feature Inventory (`LFR-01`–`LFR-02`)

> **Status**: `RECONCILED WITH LOCAL SOURCE — DOCUMENTATION ONLY`  
> **Date**: `2026-12-24`  
> **Baseline Commit**: `5366320fee0b88c815f66166d6fcd07a0171c8b7` (Hosted CI [`51577176699`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51577176699) — `SUCCESS`)  
> **Checklist Reconciliation**: Maps all **`100`** entries from [`featureCheckList.md`](./featureCheckList.md) (`98` `☑`, `1` `◐` Retry, `1` `☐` Supabase auth) plus newly surfaced source capabilities across the **`9`** original groups — **zero duplicate inventory created**.  
> **Companion Docs**: [`docs/LEGACY_FEATURE_AUDIT.md`](./docs/LEGACY_FEATURE_AUDIT.md) · [`docs/TOOL_CAPABILITY_MATRIX.md`](./docs/TOOL_CAPABILITY_MATRIX.md) · [`docs/FEATURE_RECOVERY_PLAN.md`](./docs/FEATURE_RECOVERY_PLAN.md) · [`docs/FEATURE_REGRESSION_MATRIX.md`](./docs/FEATURE_REGRESSION_MATRIX.md) · [`docs/brain/CURRENT_CONTEXT.md`](./docs/brain/CURRENT_CONTEXT.md)

---

## Status & Confidence Legend

- **Runtime Status**: `ACTIVE` · `PARTIAL` · `DISCONNECTED` · `BROKEN` · `REMOVED` · `HIDDEN` · `DISABLED_BY_POLICY` · `PLACEHOLDER` · `PLANNED` · `UNVERIFIED`
- **Evidence Confidence**: `CI_VERIFIED` (mocked or real-PG CI) · `SOURCE_CONFIRMED` (line-verified locally) · `HISTORICAL_ONLY` (prior checklist/DB note, not re-verified live) · `UNVERIFIED`
- **Checklist Tag**: `[☑]` checked in `featureCheckList.md`, `[◐]` partial, `[☐]` unchecked, `[+]` added from `LFR` source audit.

> **Important**: `featureCheckList.md` marks `98/100` entries checked from an earlier snapshot. Those historical checkmarks are **not** proof that each feature currently works end-to-end.

---

## Group 1: Authentication (`FI-AUTH-*`)

| ID | Feature `[Checklist]` | Status | Confidence | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-AUTH-01` | Landing page `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `src/client/pages/Landing.tsx` | UI | Public route | Implicit in app boot | Dedicated visual/a11y test | `P03-A` |
| `FI-AUTH-02` | Login `[☑]` | `ACTIVE` | `CI_VERIFIED` | `src/client/pages/Login.tsx`, `AuthController.ts` | UI+API | Custom JWT (`jose`) | `LIVE-DB-PW*` / auth helpers | Brute-force & rate-limit E2E | `P01-A-03` |
| `FI-AUTH-03` | Guest login `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `AuthController.ts` (`POST /auth/guest`) | API+DB | Shared guest UUID `00000000-...` (`TD-18`) | Blocked from privileged keys (`P01-A-01`) | Removal/tenant-isolation gate | `P01-A-04` |
| `FI-AUTH-04` | GitHub OAuth callback `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `AuthController.ts` (`GET /auth/github/callback`) | API | Needs strict `state`/PKCE & origin (`TD-09`) | None | OAuth negative/CSRF tests | `P01-A-03` |
| `FI-AUTH-05` | Protected routes `[☑]` | `BROKEN` | `SOURCE_CONFIRMED` | `src/client/components/ProtectedRoute.tsx:21-28` | UI | **Fails open** (`setStatus('ok')`) on non-`ApiError` | None | Network-error fail-closed test | `P01-A-03` |
| `FI-AUTH-06` | Logout `[☑]` | `ACTIVE` | `CI_VERIFIED` | `Landing.tsx`, `AuthProvider.tsx`, `useChatSessions.ts` | UI+API | `abortAllForAccountReset()` (`R7.5-01`), clears diag | `R7.1`/`R7.5` unit + mocked E2E | Real cross-tab logout E2E | `P01-C-03` |
| `FI-AUTH-07` | JWT session `[☑]` | `ACTIVE` | `CI_VERIFIED` | `AuthController.ts` (`jose.SignJWT`) | API | `503` if weak/missing `JWT_SECRET` (`P01-A-01`) | `p01a01SecretIsolation.test.ts` | Centralized RBAC middleware | `P01-A-03` |
| `FI-AUTH-08` | Supabase Auth `[☐]` | `PLANNED` | `SOURCE_CONFIRMED` | `featureCheckList.md:255` (absent) | API | Evaluate separately per `ADR-P00-004` | N/A | Architecture decision only | Separate eval |

---

## Group 2: Navigation (`FI-NAV-*`)

| ID | Feature `[Checklist]` | Status | Confidence | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-NAV-01` | Sidebar `[☑]` | `ACTIVE` | `CI_VERIFIED` | `src/client/components/Sidebar.tsx` | UI | Pinned / Unpinned sections (`:331-361`) | Playwright suites | Responsive/a11y + search | `P03-A` |
| `FI-NAV-02` | View switching `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `src/client/pages/DevEngine.tsx` | UI | Large prop-bag coupling (`TD-14`) | Indirect Playwright | Route-split lazy views | `P01-C-04` |
| `FI-NAV-03` | Settings Modal `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `src/client/components/SettingsModal.tsx` | UI+API | Skill/Node edit disconnected; Profile `!res.ok` silent | Partial key tests | Full tab E2E & error states | `P01-C-03` |
| `FI-NAV-04` | Admin Debug View `[☑]` | `ACTIVE` | `CI_VERIFIED` | `src/client/components/views/AdminDebugView.tsx` | UI+API | Scoped per-account HMAC diag (`R7.1-03`) | `DIAG01–10` | Strict RBAC check | `P01-A-03` |
| `FI-NAV-05` | Transparency Dashboard `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `src/client/components/TransparencyDashboard.tsx` | UI | Reads `transparencyLogger` (client) | `R6-05` action-kind unit | Unified `BaseStreamEvent` trace | `P03-C` |
| `FI-NAV-06` | Reasoning display `[☑]` | `ACTIVE` | `CI_VERIFIED` | `ThinkingProcessDrawer.tsx`, `ChatMessage.tsx` | UI | Raw `thinkingContent` never persisted (`R56.3`) | `PW12`, `R6-05` | Live non-Google reasoning | `P02-A` |
| `FI-NAV-07` | Logging (transparency) `[☑]` | `ACTIVE` | `CI_VERIFIED` | `src/client/utils/transparencyLogger.ts` | UI | Terminal states idempotent (`R4-10`) | `test:r6-activity` | Server trace correlation | `P08` |

---

## Group 3: Chat (`FI-CHAT-*`)

| ID | Feature `[Checklist]` | Status | Confidence | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-CHAT-01` | Send message / Textarea / Ctrl+Shift+Enter `[☑×3]` | `ACTIVE` | `CI_VERIFIED` | `ChatWindow.tsx`, `useChatSessions.ts` | UI+API | Blocks attachment-only submit (`:1659`) | Mocked + real-PG E2E | Attachment-only submit | `P01-C-02` |
| `FI-CHAT-02` | Streaming response `[☑]` | `ACTIVE` | `CI_VERIFIED` | `streamingProtocol.ts`, `ChatController.ts`, `geminiService.ts` | Full | Strict `event: end`/`[DONE]`, no `'token'` alias (`R7.2`) | `batchAStreamingIntegration` + PW | `BaseStreamEvent v1` | `P02-C` |
| `FI-CHAT-03` | Stop generation / Abort `[☑×2]` | `ACTIVE` | `CI_VERIFIED` | `GenerationCancellationRegistry` (`R7.5-01`), `ChatWindow.tsx:628` | Full | Exact visible-text freeze, durable `stopped` finality | `CANCEL01–10`, `FINAL01–21`, `LIVE-R7*` | Live multi-tab/instance PG | `P01-B-02` |
| `FI-CHAT-04` | Retry `[◐]` | `ACTIVE` *(improved since checklist)* | `CI_VERIFIED` | `useChatSessions.ts` (`handleRetryMessage`), `ChatMessage.tsx` | Full | Manual-only on HTTP `503` (`R58`); zero paid auto-retry | `PW*`, `LIVE-R7*` | Update historical `featureCheckList` note | Maintain |
| `FI-CHAT-05` | Edit message `[☑]` | `ACTIVE` | `CI_VERIFIED` | `useChatSessions.ts`, `ChatMessage.tsx` | Full | Ack-before-commit, `editingSessionsRef`, edit draft (`R7-04`) | `EDIT01–03`, `LIVE-R72-PW01` | Durable `messages.revision` OCC | `P01-B-01` |
| `FI-CHAT-06` | Revert edited version `[☑]` | `ACTIVE` | `CI_VERIFIED` | `ChatMessage.tsx`, `useChatSessions.ts` | Full | `__dgMeta: 1` `editHistory` | `R58`, `R7-04` unit + E2E | Durable `messages.metadata` | `P01-B-01` |
| `FI-CHAT-07` | Copy message / Copy full chat / Clipboard `[☑×3]` | `ACTIVE` | `SOURCE_CONFIRMED` | `ChatMessage.tsx`, `useChatSessions.ts` | UI | Browser clipboard API | None dedicated | Unit/E2E clipboard assertions | `P03-B` |
| `FI-CHAT-08` | Rate response `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `ChatMessage.tsx` (`onRate`) | UI+API | Preserved across partial writes (`R58.1`) | Partial merge unit | End-to-end PG roundtrip | `P01-B-01` |
| `FI-CHAT-09` | Thinking drawer `[☑]` | `ACTIVE` | `CI_VERIFIED` | `ThinkingProcessDrawer.tsx` | UI | Hidden on trivial FAST/AUTO chat (`R6-05`) | `R6-05`, `PW12` | Keyboard/a11y audit | `P03-A` |
| `FI-CHAT-10` | Markdown rendering `[☑]` | `ACTIVE` | `CI_VERIFIED` | `ChatMessage.tsx`, `progressiveMarkdown.ts` | UI | `<ol start>` fixed (`R7.2-04`) | `MD-R72-01–08`, `LIVE-R7-PW02` | Unified `ContentBlock` renderer | `P03-B` |
| `FI-CHAT-11` | Syntax highlighting `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `react-syntax-highlighter` | UI | Heavy eager bundle (`TD-15`) | None | Shiki Web Worker POC | `P03-B` |
| `FI-CHAT-12` | Mermaid `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `CodePreview.tsx` (`innerHTML` without `strict`, `TD-12`) | UI | **XSS vector** | None | `strict` security + XSS test | **`P01-C-01`** |
| `FI-CHAT-13` | Sandpack preview `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `@codesandbox/sandpack-react`, `CodePreview.tsx:317` | UI | Eager bundle (`TD-15`); `allow-same-origin allow-scripts` | None | Lazy load + opaque sandbox | **`P01-C-01` / `P01-C-04`** |
| `FI-CHAT-14` | Auto scroll `[☑]` | `ACTIVE` | `CI_VERIFIED` | `ChatWindow.tsx` | UI | Smart pause + `Jump to latest` (`R55`) | `batchAStreamingReliability` | Virtuoso virtualization | `P03-B` |
| `FI-CHAT-15` | Conversation history `[☑]` | `ACTIVE` | `CI_VERIFIED` | `chatSessionManager.ts`, `UserController.ts` | Full | Incremental sync, tombstones, `appliedSessionIds` | `DB01–20`, `LIVE-DB-PW*` | Keyset pagination | `P01-B-01` |
| `FI-CHAT-16` | Response mode (`FAST`/`AUTO`/`MAX`) & Thinking popover `[+]` | `ACTIVE` *(local delta)* | `SOURCE_CONFIRMED` | `ChatWindow.tsx:1277-1416` | UI+API | **Local unpushed label rename vs `5366320`** (`DEEP`→`MAX`, `Deep`→`Think`); internal IDs unchanged | `compile_applet`/`lint_applet` only (no hosted CI on delta) | Hosted CI after push | Sync/verify |

---

## Group 4: Sessions (`FI-SESS-*`)

| ID | Feature `[Checklist]` | Status | Confidence | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-SESS-01` | Create session `[☑]` | `ACTIVE` | `CI_VERIFIED` | `useChatSessions.ts` | Full | Same-ms ID collision guard (`R7.4-03`) | `LIVE-DB-PW*`, `CONC01–04` | Durable `sessions.revision` | `P01-B-01` |
| `FI-SESS-02` | Rename session `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `useChatSessions.ts` | Full | Synced via `PUT /api/user/state` | Partial sync unit | Dedicated rename PG E2E | `P01-B-01` |
| `FI-SESS-03` | Pin session `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `useChatSessions.ts`, `Sidebar.tsx` | Full | Rendered in `Pinned` section | None dedicated | Pin/unpin reload E2E | `P01-B-01` |
| `FI-SESS-04` | Delete session `[☑]` | `ACTIVE` | `CI_VERIFIED` | `UserController.ts` (`DELETE /api/user/sessions/:id`) | Full | Requires `authoritativeDelete` (`R3-06`) | `DB13`, tombstones unit | Soft-delete/retention policy | `P01-B-01` |
| `FI-SESS-05` | Search sessions `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `featureCheckList.md:99` claims `Sidebar.tsx` (no search input exists!) | UI | Only `WorkspaceTerminal` & `FileExplorer` have `searchQuery` | None | Implement & E2E test | `P03-A` |
| `FI-SESS-06` | Persist sessions `[☑]` | `ACTIVE` | `CI_VERIFIED` | `chatSessionManager.ts`, `UserController.ts` | Full | `lockScope: 'session_rows'`, atomic `setWhere` (`R7.1-01`) | `DBR7-03` `25/25`, `28/28` PG PW | Multi-instance durable OCC | `P01-B-01` |

---

## Group 5: Prompt / Input & Generation (`FI-INP-*`)

| ID | Feature `[Checklist]` | Status | Confidence | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-INP-01` | Paste handling `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `useChatSessions.ts` (`handlePaste`) | UI | Separate from broken `onDrop` prop | None dedicated | Image/file paste E2E | `P01-C-02` |
| `FI-INP-02` | Attachments / File / Drag & Drop `[☑×3]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1287` (`onDrop: () => {}`) → `ChatWindow.tsx:1252`; `useChatSessions.ts:1659` blocks file-only submit; `llmService.ts:89-95,123-129` strips non-text for OpenAI/OpenRouter | Full | Attach button is a no-op | None | Rewire handler, allow file-only, multimodal adapter | `P01-C-02` / `P02-A` |
| `FI-INP-03` | Repo attachment `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `useChatSessions.ts`, `ChatWindow.tsx` | UI+API | Depends on GitHub API & token budget | None | Live repo import & budget test | `P02-B` / `P06` |
| `FI-INP-04` | Prompt enhance (`/refine`) `[☑]` | `UNVERIFIED` | `SOURCE_CONFIRMED` | `KeyAndAiHelperController.ts:950` | Full | Uses `resolveKeyForAiRequest` (Google) | None live | Live/stub route test | `P02-A` |
| `FI-INP-05` | Summarize chat `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `useChatSessions.ts`, `ChatController.ts:39-54` | Full | `manageSessionMemory` unused (`:12-40`) | None | Safe non-destructive compaction | `P05` |
| `FI-INP-06` | Image generation (`/image`) `[☑]` | `UNVERIFIED` | `SOURCE_CONFIRMED` | `KeyAndAiHelperController.ts:1181` | Full | Requires Google key | None live | Stub contract + UI test | `P03-C` |
| `FI-INP-07` | Video generation (`/video`) `[☑]` | **`DISABLED_BY_POLICY`** | `SOURCE_CONFIRMED` | `KeyAndAiHelperController.ts:1277-1302` (`501 VIDEO_GENERATION_DEFERRED`) | API | Intentional deferral (`P03-C / P04`) | None | Confirm truthful UI message | `P03-C` / `P04` |
| `FI-INP-08` | Slash commands (13 UI + `/sandbox` backend) `[+]` | `PARTIAL` | `SOURCE_CONFIRMED` | `DevEngine.tsx:1012-1134`, `ChatWindow.tsx:202-228`, `ChatController.ts:325` | Full | `/search` ignored server-side; `/compact` disconnected; `/video` `501` | None comprehensive | Per-command contract suite | `P02-B` / `P03-C` |
| `FI-INP-09` | Autocomplete (`800ms` debounce) `[+]` | `ACTIVE` | `SOURCE_CONFIRMED` | `useChatSessions.ts:3245`, `KeyAndAiHelperController.ts:1014-1085` | Full | Hardcodes `gemini-3.8-flash`; implicit background cost | None | Policy toggle & rate-limit test | `P02-A` |
| `FI-INP-10` | Google Search grounding (`useSearch`) `[+]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | Sent `geminiService.ts:497`, copied `AgentAdapter.ts:46`, **0 reads** in `AgentIntegrationService.ts` | API | Zero `googleSearch` / `groundingMetadata` refs | None | Real search + citation test | `P02-B` |

---

## Group 6: Models & Providers (`FI-MOD-*`)

| ID | Feature `[Checklist]` | Status | Confidence | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-MOD-01` | Provider / Model switch `[☑×2]` | `ACTIVE` | `CI_VERIFIED` | `ModelSelector.tsx`, `useModelSettings.ts`, `deriveActiveModelDisplayState()` (`R7.1-05`) | UI+API | Composite `(userId, provider, keyId)` pref | `MODEL-R7-01–08`, `Scenario A`, `RACE01–08` | Full provider matrix | `P02-A` |
| `FI-MOD-02` | Google Gemini server adapter `[+]` | `ACTIVE` | `CI_VERIFIED` | `llmService.ts:11`, `AgentIntegrationService.ts` | API | `attempts: 1`, `RetryBudgetGovernor` | Stubbed SSE & unit suites | Live multimodal & usage audit | `P02-A` |
| `FI-MOD-03` | OpenAI & OpenRouter server adapters `[☑ OpenAI-compat]` | `PARTIAL` | `CI_VERIFIED` (mocked) | `llmService.ts:67-156` | API | Text-only, no tools, no reasoning, no `usageMetadata` | Mocked OpenRouter E2E | Tool calling & multimodal | `P02-A` |
| `FI-MOD-04` | Groq, Together, Mistral, NVIDIA, HuggingFace, GitHub Models, Cerebras `[☑×7]` | **`UNSUPPORTED`** *(server fail-closed)* | `SOURCE_CONFIRMED` | `providerConfigs.ts:10-25` (UI only) vs `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | UI/API | Never fallback silently (`P01-A-01`) | `p01a01SecretIsolation.test.ts` | Real adapters & contract tests | `P02-A` |
| `FI-MOD-05` | Ollama (generic provider) `[☑]` | **`UNSUPPORTED`** *(server fail-closed)* | `SOURCE_CONFIRMED` | `providerConfigs.ts` vs `llmService.ts:11` | UI/API | **Owner decision `2026-12-24`**: generic only under `P02-A`; NO Ollama-Ngrok coupling | Fail-closed test only | Generic adapter & SSRF checks | `P02-A` |
| `FI-MOD-06` | `AUTO` mode classifier & Auto-RAG `[+]` | `PARTIAL` | `SOURCE_CONFIRMED` | `ChatController.ts:360,1274`, `utils.ts:313` | API | Forces `resolveGoogleApiKey(..., 'google')` regardless of active provider | `ROUTE01–25` | Provider-respecting policy | `P02-A` |
| `FI-MOD-07` | Pricing classification & key allowlists `[+]` | `ACTIVE` | `CI_VERIFIED` | `src/shared/pricingPolicy.ts`, `fallbackEligibility.ts` | Shared | Deny-wins `OFF:`, exact-zero underflow guard (`R51`) | `R46–R52` suites | Live catalog sync | `P02-A` |

---

## Group 7: Skills & Knowledge (`FI-SKL-*` / `FI-KNW-*`)

| ID | Feature `[Checklist]` | Status | Confidence | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-SKL-01` | Enable/Disable skills `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `ChatWindow.tsx:1092-1136` | UI | UI toggles `activeSkillIds`, **server ignores it** | None | End-to-end prompt injection test | `P02-B` |
| `FI-SKL-02` | Custom skills & suggestions & model-specific `[☑×3]` | `PARTIAL` | `SOURCE_CONFIRMED` | `useSkills.ts`, `useChatSessions.ts:3231` | UI | Backend ignores `activeSkillIds` (`AgentIntegrationService.ts`) | None | Full Skills Lab contract tests | `P02-B` |
| `FI-SKL-03` | Upload skill file `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1341` (`handleUploadSkillFile: () => {}`; real fn `:785`) | UI | Prop-bag disconnect from `7b580688` | None | Rewire + E2E upload test | Recovery / `P02-B` |
| `FI-SKL-04` | Manual skill creation `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1341` (`handleCreateCustomSkillManual: () => {}`; real fn `:809`) | UI | Prop-bag disconnect | None | Rewire + E2E create test | Recovery / `P02-B` |
| `FI-SKL-05` | GitHub skill import `[+]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1345` (`handleGithubImport: () => {}`; real fn `:925`) | UI | Prop-bag disconnect | None | Rewire + SSRF check | Recovery / `P02-B` |
| `FI-SKL-06` | Edit / Delete skill `[☑×2]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1267-1269,1345` (`(window as any).isEditingSkill`, `saveSkillEdit: () => {}`, `removeCustomSkill: () => {}`) | UI | Real fns at `:899, :984` | None | Rewire + E2E edit/delete | Recovery / `P02-B` |
| `FI-KNW-01` | Knowledge search & vector similarity `[☑×2]` | `PARTIAL` | `SOURCE_CONFIRMED` | `KnowledgeController.ts:125,176` | API+DB | Needs strict RLS (`TD-17`/`TD-18`) & N+1 fix (`TD-03`) | None live PG | Non-superuser RLS + HNSW test | `P01-A-04` / `P05` |
| `FI-KNW-02` | Create / Approve / Reject / Edit proposal `[☑×4]` | `PARTIAL` | `SOURCE_CONFIRMED` | `KnowledgeController.ts:357,404,524` | API+DB | Depends on strict tenant isolation | None live PG | Tenant-isolation integration | `P01-A-04` / `P05` |
| `FI-KNW-03` | Edit / Delete knowledge node `[☑×2]` | **`DISCONNECTED` (UI)** | `SOURCE_CONFIRMED` | API exists; `DevEngine.tsx:1261-1266,1273` passes `(window as any).*` / `() => {}` | UI+API | Newly found in `LFR` audit | None | Rewire + E2E CRUD test | Recovery / `P05` |
| `FI-KNW-04` | `DurableExperienceStore` & Notion Brain runtime `[+]` | **`BROKEN` / `TD-10`** | `SOURCE_CONFIRMED` | `DurableExperienceStore.ts:31-39` (synthetic success on DB error); `AgentFeatureFlags.ts:12` (`USE_NOTION_BRAIN_LEARNING=true`) | API+DB | Violates Invariant 17 (`ADR-P00-002`); 186 prod rows `HISTORICAL_ONLY` | None | Fail-closed store + sever Notion | **`P01-A-05`** / `P05` |

---

## Group 8: Integrations & Settings (`FI-INT-*`)

| ID | Feature `[Checklist]` | Status | Confidence | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-INT-01` | GitHub repository modal / import `[☑×2]` | `UNVERIFIED` | `SOURCE_CONFIRMED` | `ChatWindow.tsx`, `useUIState.ts` | UI+API | Live GitHub auth/rate limits | None | SSRF/token handling tests | `P02-B` / `P06` |
| `FI-INT-02` | Settings: Profile `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `SettingsModal.tsx:410-428` (`PUT /api/auth/me`) | UI+API | No `else` branch for `!res.ok` (silent failure) | None | Non-2xx error UI test | `P01-C-02` |
| `FI-INT-03` | Settings: System instructions, Theme, Context `[☑×3]` | `ACTIVE` | `CI_VERIFIED` | `SettingsModal.tsx`, `useChatSessions.ts` | UI+API | Desired-hash preference reconcile (`R7.4-02`) | `PREF01–10`, `RACE01–08`, `R75-PW*` | Context limit model parity | `P02-A` |
| `FI-INT-04` | Settings: API keys & Provider settings `[☑×2]` | `ACTIVE` | `CI_VERIFIED` | `KeysView.tsx`, `/api/user/keys` (`R2-11`) | Full | Masked-only, `503 ENCRYPTION_UNAVAILABLE` fail-closed | `KEY-DB01–10`, `KEY-PW01–08` | Non-superuser RLS | `P01-A-04` |
| `FI-INT-05` | Context budgeting & token estimation `[+]` | **`PARTIAL` / `TD-04`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:421`, `SimpleContextBuilder.ts:17`, `ContextBuilderAdapter.ts:25-28`, `AgentIntegrationService.ts:535-570,815-845` | Full | `chars/4`, hardcoded `1048576`/`8192`, `request.history` bypasses budget | None | Model-aware tokenizer + truncation | `P02-A` / `P05` |
| `FI-INT-06` | Agent tools (`compile_applet`, `lint_applet`, `search_web`, `MCP`) `[+]` | **`PLACEHOLDER`** | `SOURCE_CONFIRMED` | `PlanExecutionService.ts:682-703`, `MCPToolProvider.ts` | API | Return fake `{ status: 'success' }`; `AgentIntegrationService.ts:1331-1350` logs false `AGENT_TOOL_SUCCESS` | None | Real implementations + error truth | `P02-B` / `P02-D` |

---

## Group 9: UX, Security & Performance (`FI-SEC-*` / `FI-UX-*`)

| ID | Feature `[Checklist]` | Status | Confidence | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-SEC-01` | Encryption (`encryptKey` / `decryptKeyStrict`) `[☑]` | `ACTIVE` | `CI_VERIFIED` | `src/server/lib/encryption.ts` | API | Dedicated key required (`R3-06`); legacy CBC migration pending (`P01-A-04`) | `KEY-DB10`, `p01a01SecretIsolation` | AES-256-GCM migration | `P01-A-04` |
| `FI-SEC-02` | Client XSS containment (`CodePreview`, `mathUtils`) `[+]` | **`BROKEN` / `TD-12`** | `SOURCE_CONFIRMED` | `CodePreview.tsx:262,275-282,317`, `mathUtils.ts:10` | UI | SVG raw HTML, KaTeX `trust: true`, `allow-same-origin` iframe | None | DOMPurify, `strict` Mermaid, XSS E2E | **`P01-C-01`** |
| `FI-SEC-03` | Database TLS & startup DDL `[+]` | **`BROKEN` / `TD-17` & `TD-19`** | `SOURCE_CONFIRMED` | 8 `src/server/db/*.ts` files (`rejectUnauthorized: false`); `db/index.ts` auto-DDL | DB | Migration/runtime privilege separation needed | None | Non-destructive boot + CA TLS | **`P01-A-06`** |
| `FI-SEC-04` | Sandbox execution isolation `[+]` | **`DISABLED_BY_POLICY`** | `CI_VERIFIED` (mocked) | `E2BWorkspace.ts`, `sandboxConfig.ts`, `boundedOutput.ts` | API | `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; zero host RCE/Judge0 | `SEC-02` `28/28` + `414` subcases | Live E2B POC (`E2B_API_KEY`) | `P04` |
| `FI-UX-01` | Loading states, Error boundary, Animations, AnimatePresence, Hover, Tooltips, Responsive, Modals `[☑×8]` | `ACTIVE` | `SOURCE_CONFIRMED` | `ErrorBoundary.tsx`, `AuthProvider.tsx`, `ChatWindow.tsx`, `SettingsModal.tsx` | UI | Eager JS `3399.12 KB` raw / `1035.67 KB` gz (`TD-15`) | Partial Playwright | WCAG AA, visual regression, `<= 400 KB` gz | `P01-C-04` / `P03-A` |
| `FI-UX-02` | Validation `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `src/client/hooks/useValidation.ts` | UI | Needs unified error contract | None dedicated | Form/API validation matrix | `P01-C-02` |
| `FI-UX-03` | Memory manager (`manageSessionMemory`) `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `src/client/services/memoryManager.ts:12-40` | UI | Zero callers; premature `splice()` before unawaited fetch | None | Safe server-backed compaction | `P05` |
| `FI-UX-04` | Log interception `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `src/server/logInterceptor.ts` | API | Static unbounded `reflectionLogs` / `learningLogs` (`TD-01`/`02`) | None | Bound/remove static arrays | `P01-B-02` |
| `FI-UX-05` | `DevEngine.tsx:1288` `handleKeyDown` prop `[+]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1288` (`handleKeyDown: () => {}`) | UI | Prop-bag disconnect from `7b580688` | None | Wire or remove dead prop | `P01-C-03` |
| `FI-UX-06` | DevGenie skill bootstrap & CI coverage guard `[+]` | `ACTIVE` | `CI_VERIFIED` | `scripts/bootstrap-skills.mjs`, `verify-portability.mjs`, `verify-ci-coverage.mjs` | Tooling | Engineering infra (not runtime Skills Lab) | `R53`, `CI-DRIFT01–06` | Maintain on every CI change | Continuous |

---

## Checklist Accounting Summary (`featureCheckList.md`)

- **Total entries in `featureCheckList.md`**: `100` (`98` `☑`, `1` `◐` Retry, `1` `☐` Supabase auth).
- **Major discrepancies corrected vs historical `☑` labels**:
  1. **Retry (`◐` → `ACTIVE`)**: Explicit `Retry` button and `handleRetryMessage` now exist (`R58`).
  2. **Upload/Manual/Edit/Delete Skill (`☑` → `DISCONNECTED`)**: No-op / `(window as any)` callbacks in `DevEngine.tsx:1267-1269,1341,1345` + backend ignores `activeSkillIds`.
  3. **Edit/Delete Knowledge Node (`☑` → `DISCONNECTED` UI)**: No-op / `(window as any)` callbacks in `DevEngine.tsx:1261-1266,1273`.
  4. **Search sessions (`☑` → `DISCONNECTED`)**: No search input exists in `Sidebar.tsx`.
  5. **Attachments / File / Drag & Drop (`☑` → `DISCONNECTED`)**: `DevEngine.tsx:1287` passes `onDrop: () => {}`; `useChatSessions.ts:1659` blocks attachment-only prompts.
  6. **Video generation (`☑` → `DISABLED_BY_POLICY`)**: Intentional HTTP `501 VIDEO_GENERATION_DEFERRED`.
  7. **Memory manager (`☑` → `DISCONNECTED`)**: Zero callers in `src/` and unsafe premature `splice()`.
  8. **ProtectedRoute (`☑` → `BROKEN`)**: Fails open on non-`ApiError`.
  9. **8 non-allowlisted providers (`☑` → `UNSUPPORTED`)**: UI configs only; server rejects fail-closed with `400 UNSUPPORTED_PROVIDER`.
