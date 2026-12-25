# DevGenie — Canonical Feature Inventory (`LFR-01`–`LFR-02` + `LFR-R1-03`)

> **Status**: `RECONCILED WITH LOCAL SOURCE — DOCUMENTATION ONLY`  
> **Date**: `2026-12-25` (`LFR-R1`)  
> **Reviewed GitHub Baseline**: `b213c51d4e57bfa8ab777eb1850ce683a8124d8c` (Hosted CI [`51770274248`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51770274248) — verification job `160045718433` **`FAILED`** on forbidden `public/assets/aistudio/image_9c563855.png`, fixed locally in `LFR-R1-01`; PostgreSQL integration job `160045718807` **`PASSED`**, `28/28` real-PG Playwright). Prior full-green code baseline: `5366320fee0b88c815f66166d6fcd07a0171c8b7` (run `51577176699`). *(Note: Live GitHub API returned HTTP `403` during `LFR-R1`; run/job facts above are owner-supplied.)*  
> **Checklist Reconciliation**: Preserves [`featureCheckList.md`](./featureCheckList.md) unchanged and maps all **`100`** entries **exactly once** (`CL-001`–`CL-100`: `98` `☑`, `1` `◐` Retry, `1` `☐` Supabase auth) in Section 10 below — with independent sub-capabilities split into distinct `FI-*` rows so grouping cannot conceal regressions.  
> **Companion Docs**: [`docs/LEGACY_FEATURE_AUDIT.md`](./docs/LEGACY_FEATURE_AUDIT.md) · [`docs/TOOL_CAPABILITY_MATRIX.md`](./docs/TOOL_CAPABILITY_MATRIX.md) · [`docs/FEATURE_RECOVERY_PLAN.md`](./docs/FEATURE_RECOVERY_PLAN.md) · [`docs/FEATURE_REGRESSION_MATRIX.md`](./docs/FEATURE_REGRESSION_MATRIX.md) · [`docs/brain/CURRENT_CONTEXT.md`](./docs/brain/CURRENT_CONTEXT.md)

---

## Status & Evidence Legend

- **Runtime Status**: `ACTIVE` · `PARTIAL` · `DISCONNECTED` · `BROKEN` · `REMOVED` · `HIDDEN` · `DISABLED_BY_POLICY` · `PLACEHOLDER` · `UNSUPPORTED` · `PLANNED` · `UNVERIFIED`
- **Evidence Class**: `CI_VERIFIED (mocked)` · `CI_VERIFIED (real PG)` · `CI_VERIFIED (unit/security)` · `SOURCE_CONFIRMED` · `HISTORICAL_ONLY` · `PROD_VERIFIED` · `UNVERIFIED`
- **Checklist Tag**: `[☑]` checked in `featureCheckList.md`, `[◐]` partial, `[☐]` unchecked, `[+]` added from `LFR` source audit.
- **Test Status**: Explicit test/suite name when verified; `GAP` when no dedicated deterministic regression test exists.

> **Important**: `featureCheckList.md` marks `98/100` entries checked from an earlier snapshot. Those historical checkmarks are **not** proof that each feature currently works end-to-end.

---

## Group 1: Authentication (`FI-AUTH-*`)

| ID | Feature `[Checklist]` | Status | Evidence Class | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-AUTH-01` | Landing page `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `src/client/pages/Landing.tsx` | UI | Public route | `GAP` (implicit boot only) | Dedicated visual/a11y test | `P03-A` |
| `FI-AUTH-02` | Login `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `src/client/pages/Login.tsx`, `AuthController.ts` | UI+API | Custom JWT (`jose`) | `LIVE-DB-PW*` / auth helpers | Brute-force & rate-limit E2E | `P01-A-03` |
| `FI-AUTH-03` | Guest login `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `AuthController.ts` (`POST /auth/guest`) | API+DB | Shared guest UUID `00000000-...` (`TD-18`) | Blocked from privileged keys (`P01-A-01`) | Removal/tenant-isolation gate | `P01-A-04` |
| `FI-AUTH-04` | GitHub OAuth callback `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `AuthController.ts` (`GET /auth/github/callback`) | API | Needs strict `state`/PKCE & origin (`TD-09`) | `GAP` | OAuth negative/CSRF tests | `P01-A-03` |
| `FI-AUTH-05` | Protected routes / `ProtectedRoute` `[☑×2]` | `BROKEN` | `SOURCE_CONFIRMED` | `src/client/components/ProtectedRoute.tsx:21-28` | UI | **Fails open** (`setStatus('ok')`) on non-`ApiError` | `GAP` | Network-error fail-closed test | `P01-A-03` |
| `FI-AUTH-06` | Logout `[☑]` | `ACTIVE` | `CI_VERIFIED (mocked)` | `Landing.tsx`, `AuthProvider.tsx`, `useChatSessions.ts` | UI+API | `abortAllForAccountReset()` (`R7.5-01`), clears diag | `R7.1`/`R7.5` unit + mocked E2E | Real cross-tab logout E2E | `P01-C-03` |
| `FI-AUTH-07` | JWT session / `JWT` `[☑×2]` | `ACTIVE` | `CI_VERIFIED (unit/security)` | `AuthController.ts` (`jose.SignJWT`) | API | `503` if weak/missing `JWT_SECRET` (`P01-A-01`) | `p01a01SecretIsolation.test.ts` | Centralized RBAC middleware | `P01-A-03` |
| `FI-AUTH-08` | Supabase Auth `[☐]` | `PLANNED` | `SOURCE_CONFIRMED` | `featureCheckList.md:255` (absent) | API | Evaluate separately per `ADR-P00-004` | `GAP` (not implemented) | Architecture decision only | Separate eval |

---

## Group 2: Navigation & Transparency (`FI-NAV-*`)

| ID | Feature `[Checklist]` | Status | Evidence Class | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-NAV-01` | Sidebar `[☑]` | `ACTIVE` | `CI_VERIFIED (mocked)` | `src/client/components/Sidebar.tsx` | UI | Pinned / Unpinned sections (`:331-361`) | Playwright suites | Responsive/a11y + search | `P03-A` |
| `FI-NAV-02` | View switching `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `src/client/pages/DevEngine.tsx` | UI | Large prop-bag coupling (`TD-14`) | `GAP` (indirect Playwright only) | Route-split lazy views | `P01-C-04` |
| `FI-NAV-03` | Settings Modal `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `src/client/components/SettingsModal.tsx` | UI+API | Profile `!res.ok` silent | `GAP` (partial key tests only) | Full tab E2E & error states | `P01-C-03` |
| `FI-NAV-04` | Admin Debug View `[☑]` | `ACTIVE` | `CI_VERIFIED (unit/security)` | `src/client/components/views/AdminDebugView.tsx` | UI+API | Scoped per-account HMAC diag (`R7.1-03`) | `DIAG01–10` | Strict RBAC check | `P01-A-03` |
| `FI-NAV-05` | Transparency Dashboard `[☑×2]` | `PARTIAL` | `SOURCE_CONFIRMED` | `src/client/components/TransparencyDashboard.tsx` | UI | Reads `transparencyLogger` (client) | `R6-05` action-kind unit | Unified `BaseStreamEvent` trace | `P03-C` |
| `FI-NAV-06` | Reasoning display `[☑]` | `ACTIVE` | `CI_VERIFIED (mocked)` | `ThinkingProcessDrawer.tsx`, `ChatMessage.tsx` | UI | Raw `thinkingContent` never persisted (`R56.3`) | `PW12`, `R6-05` | Live non-Google reasoning | `P02-A` |
| `FI-NAV-07` | Logging (transparency) `[☑]` | `ACTIVE` | `CI_VERIFIED (unit/security)` | `src/client/utils/transparencyLogger.ts` | UI | Terminal states idempotent (`R4-10`) | `test:r6-activity` | Server trace correlation | `P08` |

---

## Group 3: Chat (`FI-CHAT-*`)

| ID | Feature `[Checklist]` | Status | Evidence Class | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-CHAT-01` | Send message `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `ChatWindow.tsx`, `useChatSessions.ts` | UI+API | Blocks attachment-only submit (`:1659`) | Mocked + real-PG E2E | Attachment-only submit | `P01-C-02` |
| `FI-CHAT-02` | Streaming response `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `streamingProtocol.ts`, `ChatController.ts`, `geminiService.ts` | Full | Strict `event: end`/`[DONE]`, no `'token'` alias (`R7.2`) | `batchAStreamingIntegration` + PW | `BaseStreamEvent v1` | `P02-C` |
| `FI-CHAT-03` | Stop generation / Abort `[☑×2]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `GenerationCancellationRegistry` (`R7.5-01`), `ChatWindow.tsx:628` | Full | Exact visible-text freeze, durable `stopped` finality | `CANCEL01–10`, `FINAL01–21`, `LIVE-R7*` | Live multi-tab/instance PG | `P01-B-02` |
| `FI-CHAT-04` | Retry `[◐]` | `ACTIVE` *(improved since checklist)* | `CI_VERIFIED (real PG)` | `useChatSessions.ts` (`handleRetryMessage`), `ChatMessage.tsx` | Full | Manual-only on HTTP `503` (`R58`); zero paid auto-retry | `PW*`, `LIVE-R7*` | Update historical `featureCheckList` note | Maintain |
| `FI-CHAT-05` | Edit message `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `useChatSessions.ts`, `ChatMessage.tsx` | Full | Ack-before-commit, `editingSessionsRef`, edit draft (`R7-04`) | `EDIT01–03`, `LIVE-R72-PW01` | Durable `messages.revision` OCC | `P01-B-01` |
| `FI-CHAT-06` | Revert edited version `[☑]` | `ACTIVE` | `CI_VERIFIED (mocked)` | `ChatMessage.tsx`, `useChatSessions.ts` | Full | `__dgMeta: 1` `editHistory` | `R58`, `R7-04` unit + E2E | Durable `messages.metadata` | `P01-B-01` |
| `FI-CHAT-07a` | Copy message *(parent `FI-CHAT-07`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `ChatMessage.tsx` (`handleCopyMessage`) | UI | Browser clipboard API | `GAP` | Unit/E2E clipboard assertion | `P03-B` |
| `FI-CHAT-07b` | Copy full chat *(parent `FI-CHAT-07`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `useChatSessions.ts` (`handleCopyFullChat`) | UI | Browser clipboard API | `GAP` | Unit/E2E full-chat copy assertion | `P03-B` |
| `FI-CHAT-08` | Rate response `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `ChatMessage.tsx` (`onRate`) | UI+API | Preserved across partial writes (`R58.1`) | Partial merge unit | End-to-end PG roundtrip | `P01-B-01` |
| `FI-CHAT-09` | Thinking drawer `[☑]` | `ACTIVE` | `CI_VERIFIED (mocked)` | `ThinkingProcessDrawer.tsx` | UI | Hidden on trivial FAST/AUTO chat (`R6-05`) | `R6-05`, `PW12` | Keyboard/a11y audit | `P03-A` |
| `FI-CHAT-10` | Markdown rendering `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `ChatMessage.tsx`, `progressiveMarkdown.ts` | UI | `<ol start>` fixed (`R7.2-04`) | `MD-R72-01–08`, `LIVE-R7-PW02` | Unified `ContentBlock` renderer | `P03-B` |
| `FI-CHAT-11` | Syntax highlighting `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `react-syntax-highlighter` | UI | Heavy eager bundle (`TD-15`) | `GAP` | Shiki Web Worker POC | `P03-B` |
| `FI-CHAT-12` | Mermaid `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `CodePreview.tsx` (`innerHTML` without `strict`, `TD-12`) | UI | **XSS vector** | `GAP` | `strict` security + XSS test | **`P01-C-01`** |
| `FI-CHAT-13` | Sandpack preview `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `@codesandbox/sandpack-react`, `CodePreview.tsx:317` | UI | Eager bundle (`TD-15`); `allow-same-origin allow-scripts` | `GAP` | Lazy load + opaque sandbox | **`P01-C-01` / `P01-C-04`** |
| `FI-CHAT-14` | Auto scroll `[☑]` | `ACTIVE` | `CI_VERIFIED (mocked)` | `ChatWindow.tsx` | UI | Smart pause + `Jump to latest` (`R55`) | `batchAStreamingReliability` | Virtuoso virtualization | `P03-B` |
| `FI-CHAT-15` | Conversation history `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `chatSessionManager.ts`, `UserController.ts` | Full | Incremental sync, tombstones, `appliedSessionIds` | `DB01–20`, `LIVE-DB-PW*` | Keyset pagination | `P01-B-01` |
| `FI-CHAT-16` | Response mode (`FAST`/`AUTO`/`MAX`) & Thinking popover `[+]` | `ACTIVE` *(in baseline `b213c51d`)* | `SOURCE_CONFIRMED` | `ChatWindow.tsx:1277-1416` | UI+API | Labels `FAST`/`AUTO`/`MAX` & `Think` popover; internal IDs unchanged | `GAP` (no dedicated label assertion beyond Playwright smoke) | Dedicated label/popover regression | `P03-A` |

---

## Group 4: Sessions (`FI-SESS-*`)

| ID | Feature `[Checklist]` | Status | Evidence Class | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-SESS-01` | Create session `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `useChatSessions.ts` | Full | Same-ms ID collision guard (`R7.4-03`) | `LIVE-DB-PW*`, `CONC01–04` | Durable `sessions.revision` | `P01-B-01` |
| `FI-SESS-02` | Rename session `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `useChatSessions.ts` | Full | Synced via `PUT /api/user/state` | `GAP` (partial sync unit only) | Dedicated rename PG E2E | `P01-B-01` |
| `FI-SESS-03` | Pin session `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `useChatSessions.ts`, `Sidebar.tsx` | Full | Rendered in `Pinned` section | `GAP` | Pin/unpin reload E2E | `P01-B-01` |
| `FI-SESS-04` | Delete session `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `UserController.ts` (`DELETE /api/user/sessions/:id`) | Full | Requires `authoritativeDelete` (`R3-06`) | `DB13`, tombstones unit | Soft-delete/retention policy | `P01-B-01` |
| `FI-SESS-05` | Search sessions `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `featureCheckList.md:99` claims `Sidebar.tsx` (no search input exists!) | UI | Only `WorkspaceTerminal` & `FileExplorer` have `searchQuery` | `GAP` | Implement & E2E test | `P03-A` |
| `FI-SESS-06` | Persist sessions `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `chatSessionManager.ts`, `UserController.ts` | Full | `lockScope: 'session_rows'`, atomic `setWhere` (`R7.1-01`) | `DBR7-03` `25/25`, `28/28` PG PW | Multi-instance durable OCC | `P01-B-01` |

---

## Group 5: Prompt / Input & Generation (`FI-INP-*`)

| ID | Feature `[Checklist]` | Status | Evidence Class | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-INP-01` | Paste handling `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `useChatSessions.ts` (`handlePaste`) | UI | Separate from broken `onDrop` prop | `GAP` | Image/file paste E2E | `P01-C-02` |
| `FI-INP-02a` | File attachment picker/handler *(parent `FI-INP-02`)* `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `useChatSessions.ts:1659` blocks file-only submit; `llmService.ts:89-95,123-129` strips non-text | Full | File-only submit blocked; non-Google drops binary parts | `GAP` | Allow file-only + multimodal adapter | `P01-C-02` / `P02-A` |
| `FI-INP-02b` | Attachments state/pipeline *(parent `FI-INP-02`)* `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `useChatSessions.ts` (attachment state + UI chips) | Full | Coupled to `FI-INP-02a` / `FI-UX-08` | `GAP` | MIME/size/validation E2E | `P01-C-02` |
| `FI-INP-03` | Repo attachment `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `useChatSessions.ts` (`handleAddRepo`), `ChatWindow.tsx` | UI+API | Depends on GitHub API & token budget | `GAP` | Live repo attach & budget test | `P02-B` / `P06` |
| `FI-INP-04` | Prompt enhance (`/refine`) `[☑]` | `UNVERIFIED` | `SOURCE_CONFIRMED` | `KeyAndAiHelperController.ts:950` | Full | Uses `resolveKeyForAiRequest` (Google) | `GAP` | Live/stub route test | `P02-A` |
| `FI-INP-05` | Summarize chat `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `useChatSessions.ts`, `ChatController.ts:39-54` | Full | `manageSessionMemory` unused (`:12-40`) | `GAP` | Safe non-destructive compaction | `P05` |
| `FI-INP-06` | Image generation (`/image`) `[☑]` | `UNVERIFIED` | `SOURCE_CONFIRMED` | `KeyAndAiHelperController.ts:1181` | Full | Requires Google key | `GAP` | Stub contract + UI test | `P03-C` |
| `FI-INP-07` | Video generation (`/video`) `[☑]` | **`DISABLED_BY_POLICY`** | `SOURCE_CONFIRMED` | `KeyAndAiHelperController.ts:1277-1302` (`501 VIDEO_GENERATION_DEFERRED`) | API | Intentional deferral (`P03-C / P04`) | `GAP` | Confirm truthful UI message | `P03-C` / `P04` |
| `FI-INP-08` | Slash commands (13 UI + `/sandbox` backend) `[+]` | `PARTIAL` | `SOURCE_CONFIRMED` | `DevEngine.tsx:1012-1134`, `ChatWindow.tsx:202-228`, `ChatController.ts:325` | Full | `/search` ignored server-side; `/compact` disconnected; `/video` `501` | `GAP` | Per-command contract suite | `P02-B` / `P03-C` |
| `FI-INP-09` | Autocomplete (`800ms` debounce) `[+]` | `ACTIVE` | `SOURCE_CONFIRMED` | `useChatSessions.ts:3245`, `KeyAndAiHelperController.ts:1014-1085` | Full | Hardcodes `gemini-3.8-flash`; implicit background cost | `GAP` | Policy toggle & rate-limit test | `P02-A` |
| `FI-INP-10` | Google Search grounding (`useSearch`) `[+]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | Sent `geminiService.ts:497`, copied `AgentAdapter.ts:46`, **0 reads** in `AgentIntegrationService.ts` | API | Zero `googleSearch` / `groundingMetadata` refs | `GAP` | Real search + citation test | `P02-B` |
| `FI-INP-11` | Composer textarea *(split from `FI-CHAT-01`)* `[☑]` | `ACTIVE` | `CI_VERIFIED (mocked)` | `src/client/components/ChatWindow.tsx` | UI | Coupled to submit validation | Playwright suites | Dedicated a11y/resize test | `P03-A` |
| `FI-INP-12` | Ctrl/Shift Enter submit *(split from `FI-CHAT-01`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `src/client/components/ChatWindow.tsx` | UI | Keyboard shortcut | `GAP` | Explicit Shift+Enter vs Enter E2E | `P03-A` |

---

## Group 6: Models & Providers (`FI-MOD-*`)

| ID | Feature `[Checklist]` | Status | Evidence Class | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-MOD-01a` | Provider switch *(parent `FI-MOD-01`)* `[☑]` | `ACTIVE` | `CI_VERIFIED (mocked)` | `src/client/services/providers/index.ts`, `useModelSettings.ts` | UI+API | Composite `(userId, provider, keyId)` pref | `MODEL-R7-01–08`, `RACE01–08` | Full provider matrix | `P02-A` |
| `FI-MOD-01b` | Model switch *(parent `FI-MOD-01`)* `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `ModelSelector.tsx`, `deriveActiveModelDisplayState()` (`R7.1-05`) | UI+API | Key-alias badge & context-window parity | `MODEL-R7-01–08`, `Scenario A`, `LIVE-R7*` | Live non-Google switch | `P02-A` |
| `FI-MOD-02` | Google Gemini server adapter `[+]` | `ACTIVE` | `CI_VERIFIED (unit/security)` | `llmService.ts:11`, `AgentIntegrationService.ts` | API | `attempts: 1`, `RetryBudgetGovernor` | Stubbed SSE & unit suites | Live multimodal & usage audit | `P02-A` |
| `FI-MOD-03` | OpenAI-compatible & OpenRouter server adapters `[☑]` | `PARTIAL` | `CI_VERIFIED (mocked)` | `llmService.ts:67-156` | API | Text-only, no tools, no reasoning, no `usageMetadata` | Mocked OpenRouter E2E | Tool calling & multimodal | `P02-A` |
| `FI-MOD-04a` | Groq provider *(parent `FI-MOD-04`)* `[☑]` | **`UNSUPPORTED`** *(fail-closed)* | `SOURCE_CONFIRMED` | `providerConfigs.ts` (UI) vs `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | UI/API | Never fallback silently (`P01-A-01`) | `p01a01SecretIsolation.test.ts` | Real adapter & contract test | `P02-A` |
| `FI-MOD-04b` | Together provider *(parent `FI-MOD-04`)* `[☑]` | **`UNSUPPORTED`** *(fail-closed)* | `SOURCE_CONFIRMED` | `providerConfigs.ts` (UI) vs `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | UI/API | Never fallback silently (`P01-A-01`) | `p01a01SecretIsolation.test.ts` | Real adapter & contract test | `P02-A` |
| `FI-MOD-04c` | Mistral provider *(parent `FI-MOD-04`)* `[☑]` | **`UNSUPPORTED`** *(fail-closed)* | `SOURCE_CONFIRMED` | `providerConfigs.ts` (UI) vs `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | UI/API | Never fallback silently (`P01-A-01`) | `p01a01SecretIsolation.test.ts` | Real adapter & contract test | `P02-A` |
| `FI-MOD-04d` | NVIDIA provider *(parent `FI-MOD-04`)* `[☑]` | **`UNSUPPORTED`** *(fail-closed)* | `SOURCE_CONFIRMED` | `providerConfigs.ts` (UI) vs `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | UI/API | Never fallback silently (`P01-A-01`) | `p01a01SecretIsolation.test.ts` | Real adapter & contract test | `P02-A` |
| `FI-MOD-04e` | HuggingFace provider *(parent `FI-MOD-04`)* `[☑]` | **`UNSUPPORTED`** *(fail-closed)* | `SOURCE_CONFIRMED` | `providerConfigs.ts` (UI) vs `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | UI/API | Never fallback silently (`P01-A-01`) | `p01a01SecretIsolation.test.ts` | Real adapter & contract test | `P02-A` |
| `FI-MOD-04f` | GitHub Models provider *(parent `FI-MOD-04`)* `[☑]` | **`UNSUPPORTED`** *(fail-closed)* | `SOURCE_CONFIRMED` | `providerConfigs.ts` (UI) vs `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | UI/API | Never fallback silently (`P01-A-01`) | `p01a01SecretIsolation.test.ts` | Real adapter & contract test | `P02-A` |
| `FI-MOD-04g` | Cerebras provider *(parent `FI-MOD-04`)* `[☑]` | **`UNSUPPORTED`** *(fail-closed)* | `SOURCE_CONFIRMED` | `providerConfigs.ts` (UI) vs `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | UI/API | Never fallback silently (`P01-A-01`) | `p01a01SecretIsolation.test.ts` | Real adapter & contract test | `P02-A` |
| `FI-MOD-05` | Ollama (generic provider) `[☑]` | **`UNSUPPORTED`** *(fail-closed)* | `SOURCE_CONFIRMED` | `providerConfigs.ts` vs `llmService.ts:11` | UI/API | **Owner decision `2026-12-24`**: generic only under `P02-A`; **NO** Ollama-Ngrok coupling | `p01a01SecretIsolation.test.ts` | Generic adapter & SSRF checks | `P02-A` |
| `FI-MOD-06` | `AUTO` mode classifier & Auto-RAG `[+]` | `PARTIAL` | `SOURCE_CONFIRMED` | `ChatController.ts:360,1274`, `utils.ts:313` | API | Forces `resolveGoogleApiKey(..., 'google')` regardless of active provider | `ROUTE01–25` | Provider-respecting policy | `P02-A` |
| `FI-MOD-07` | Pricing classification & key allowlists `[+]` | `ACTIVE` | `CI_VERIFIED (unit/security)` | `src/shared/pricingPolicy.ts`, `fallbackEligibility.ts` | Shared | Deny-wins `OFF:`, exact-zero underflow guard (`R51`) | `R46–R52` suites | Live catalog sync | `P02-A` |

---

## Group 7: Skills & Knowledge (`FI-SKL-*` / `FI-KNW-*`)

| ID | Feature `[Checklist]` | Status | Evidence Class | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-SKL-01` | Enable/Disable skills `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `ChatWindow.tsx:1092-1136` | UI | UI toggles `activeSkillIds`, **server ignores it** | `GAP` | End-to-end prompt injection test | `P02-B` |
| `FI-SKL-02a` | Custom skills list/state *(parent `FI-SKL-02`)* `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `useSkills.ts` | UI | Backend ignores `activeSkillIds` (`AgentIntegrationService.ts`) | `GAP` | Contract + reload persistence test | `P02-B` |
| `FI-SKL-02b` | Model-specific skills *(parent `FI-SKL-02`)* `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `geminiService.ts:33`, `useSkills.ts` | UI | Not enforced server-side | `GAP` | Compatibility filtering test | `P02-B` |
| `FI-SKL-02c` | Skill suggestions *(parent `FI-SKL-02`)* `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `useSkills.ts:8` (`suggestedSkills`), `useChatSessions.ts:3231` | UI | Suggestion apply coupled to disconnected Skills Lab | `GAP` | Suggestion + apply E2E | `P02-B` |
| `FI-SKL-03` | Upload skill file `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1341` (`handleUploadSkillFile: () => {}`; real fn `:785`) | UI | Prop-bag disconnect from `7b580688` | `GAP` | Rewire + E2E upload test | `P01-C-03` / `P02-B` |
| `FI-SKL-04` | Manual skill creation `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1341` (`handleCreateCustomSkillManual: () => {}`; real fn `:809`) | UI | Prop-bag disconnect | `GAP` | Rewire + E2E create test | `P01-C-03` / `P02-B` |
| `FI-SKL-05` | GitHub skill import `[+]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1345` (`handleGithubImport: () => {}`; real fn `:925`) | UI | Prop-bag disconnect | `GAP` | Rewire + SSRF check | `P01-C-03` / `P02-B` |
| `FI-SKL-06a` | Edit skill *(parent `FI-SKL-06`)* `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1267-1269,1345` (`(window as any).isEditingSkill`, `saveSkillEdit: () => {}`) | UI | Real fn at `:899` | `GAP` | Rewire + E2E edit test | `P01-C-03` / `P02-B` |
| `FI-SKL-06b` | Delete skill *(parent `FI-SKL-06`)* `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1345` (`removeCustomSkill: () => {}`) | UI | Real fn at `:984` | `GAP` | Rewire + E2E delete test | `P01-C-03` / `P02-B` |
| `FI-KNW-01a` | Knowledge search *(parent `FI-KNW-01`)* `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `KnowledgeController.ts:125` (`POST /knowledge/search`) | API+DB | Needs strict RLS (`TD-17`/`TD-18`) & N+1 fix (`TD-03`) | `GAP` | Non-superuser RLS integration | `P01-A-04` / `P05` |
| `FI-KNW-01b` | Vector similarity search *(parent `FI-KNW-01`)* `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `KnowledgeController.ts:176` (`cosineDistance`) | API+DB | Depends on pgvector & tenant isolation | `GAP` | pgvector HNSW + tenant test | `P01-A-04` / `P05` |
| `FI-KNW-02a` | Create knowledge proposal *(parent `FI-KNW-02`)* `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `KnowledgeController.ts` (`POST /knowledge/proposals`) | API+DB | Depends on strict tenant isolation | `GAP` | Proposal create PG/RLS test | `P01-A-04` / `P05` |
| `FI-KNW-02b` | Approve knowledge proposal *(parent `FI-KNW-02`)* `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `KnowledgeController.ts:404` | API+DB | Depends on strict tenant isolation | `GAP` | Proposal approve PG/RLS test | `P01-A-04` / `P05` |
| `FI-KNW-02c` | Reject knowledge proposal *(parent `FI-KNW-02`)* `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `KnowledgeController.ts:524` | API+DB | Depends on strict tenant isolation | `GAP` | Proposal reject PG/RLS test | `P01-A-04` / `P05` |
| `FI-KNW-02d` | Edit knowledge proposal *(parent `FI-KNW-02`)* `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `KnowledgeController.ts:357` (`PUT /knowledge/proposals/:id`) | API+DB | Depends on strict tenant isolation | `GAP` | Proposal edit PG/RLS test | `P01-A-04` / `P05` |
| `FI-KNW-03a` | Edit knowledge node *(parent `FI-KNW-03`)* `[☑]` | **`DISCONNECTED` (UI)** | `SOURCE_CONFIRMED` | API `PUT /knowledge/nodes/:id`; `DevEngine.tsx:1261-1266,1273` passes `(window as any).*` / `() => {}` | UI+API | Prop-bag disconnect found in `LFR` audit | `GAP` | Rewire + E2E edit node test | `P01-C-03` / `P05` |
| `FI-KNW-03b` | Delete knowledge node *(parent `FI-KNW-03`)* `[☑]` | **`DISCONNECTED` (UI)** | `SOURCE_CONFIRMED` | API `DELETE /knowledge/nodes/:id`; `DevEngine.tsx:1273` no-op callback | UI+API | Prop-bag disconnect found in `LFR` audit | `GAP` | Rewire + E2E delete node test | `P01-C-03` / `P05` |
| `FI-KNW-04` | `DurableExperienceStore` & Notion Brain runtime `[+]` | **`BROKEN` / `TD-10`** | `SOURCE_CONFIRMED` | `DurableExperienceStore.ts:31-39`; `AgentFeatureFlags.ts:12` (`USE_NOTION_BRAIN_LEARNING=true`) | API+DB | Violates Invariant 17 (`ADR-P00-002`); 186 prod rows `HISTORICAL_ONLY` | `GAP` | Fail-closed store + sever Notion | **`P01-A-05`** / `P05` |

---

## Group 8: Integrations & Settings (`FI-INT-*`)

| ID | Feature `[Checklist]` | Status | Evidence Class | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-INT-01a` | GitHub repository modal *(parent `FI-INT-01`)* `[☑]` | `UNVERIFIED` | `SOURCE_CONFIRMED` | `ChatWindow.tsx:675` | UI | Depends on GitHub auth | `GAP` | Modal open/close/error E2E | `P02-B` / `P06` |
| `FI-INT-01b` | Import GitHub repository *(parent `FI-INT-01`)* `[☑]` | `UNVERIFIED` | `SOURCE_CONFIRMED` | `useUIState.ts:13` (`isImportingGithub`) | UI+API | Live GitHub auth/rate limits | `GAP` | SSRF/token/import E2E | `P02-B` / `P06` |
| `FI-INT-02` | Settings: Profile `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `SettingsModal.tsx:410-428` (`PUT /api/auth/me`) | UI+API | No `else` branch for `!res.ok` (silent failure) | `GAP` | Non-2xx error UI test | `P01-C-02` |
| `FI-INT-03a` | Settings: System instructions *(parent `FI-INT-03`)* `[☑]` | `ACTIVE` | `CI_VERIFIED (mocked)` | `SettingsModal.tsx`, `useChatSessions.ts` | UI+API | Desired-hash preference reconcile (`R7.4-02`) | `PREF01–10`, `RACE01–08`, `R75-PW*` | Real-PG reload parity | `P01-B-01` |
| `FI-INT-03b` | Settings: Theme *(parent `FI-INT-03`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `SettingsModal.tsx:426` (`setTheme`) | UI | Local/synced preference | `GAP` (indirect UI only) | Theme reload & contrast test | `P03-A` |
| `FI-INT-03c` | Settings: Context settings *(parent `FI-INT-03`)* `[☑]` | `ACTIVE` | `CI_VERIFIED (mocked)` | `SettingsModal.tsx:395` | UI+API | Desired-hash preference reconcile (`R7.4-02`) | `PREF01–10`, `RACE01–08` | Context limit model parity | `P02-A` |
| `FI-INT-04a` | Settings: API keys *(parent `FI-INT-04`)* `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `KeysView.tsx`, `/api/user/keys` (`R2-11`) | Full | Masked-only, `503 ENCRYPTION_UNAVAILABLE` fail-closed | `KEY-DB01–10`, `KEY-PW01–08` | Non-superuser RLS | `P01-A-04` |
| `FI-INT-04b` | Settings: Provider settings *(parent `FI-INT-04`)* `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `KeysView.tsx`, `/api/user/keys` | Full | Tied to key allowlists (`OFF:` deny-wins) | `KEY-DB01–10`, `KEY-PW01–08` | Unsupported-provider notice E2E | `P02-A` |
| `FI-INT-05` | Context budgeting & token estimation `[+]` | **`PARTIAL` / `TD-04`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:421`, `SimpleContextBuilder.ts:17`, `ContextBuilderAdapter.ts:25-28`, `AgentIntegrationService.ts:535-570,815-845` | Full | `chars/4`, hardcoded `1048576`/`8192`, `request.history` bypasses budget | `GAP` | Model-aware tokenizer + truncation | `P02-A` / `P05` |
| `FI-INT-06` | Agent tools (`compile_applet`, `lint_applet`, `search_web`, `MCP`) `[+]` | **`PLACEHOLDER`** | `SOURCE_CONFIRMED` | `PlanExecutionService.ts:682-703`, `MCPToolProvider.ts` | API | Return fake `{ status: 'success' }`; `AgentIntegrationService.ts:1331-1350` logs false `AGENT_TOOL_SUCCESS` | `GAP` | Real implementations + error truth | `P02-B` / `P02-D` |

---

## Group 9: UX, Security & Performance (`FI-SEC-*` / `FI-UX-*`)

| ID | Feature `[Checklist]` | Status | Evidence Class | Current / Historical Source | Layer | Dependencies / Constraints | Test Coverage | Missing Coverage | Target |
|---|---|---|---|---|---|---|---|---|---|
| `FI-SEC-01` | Encryption (`encryptKey` / `decryptKeyStrict`) `[☑]` | `ACTIVE` | `CI_VERIFIED (real PG)` | `src/server/lib/encryption.ts` | API | Dedicated key required (`R3-06`); legacy CBC migration pending (`P01-A-04`) | `KEY-DB10`, `p01a01SecretIsolation` | AES-256-GCM migration | `P01-A-04` |
| `FI-SEC-02` | Client XSS containment (`CodePreview`, `mathUtils`) `[+]` | **`BROKEN` / `TD-12`** | `SOURCE_CONFIRMED` | `CodePreview.tsx:262,275-282,317`, `mathUtils.ts:10` | UI | SVG raw HTML, KaTeX `trust: true`, `allow-same-origin` iframe | `GAP` | DOMPurify, `strict` Mermaid, XSS E2E | **`P01-C-01`** |
| `FI-SEC-03` | Database TLS & startup DDL `[+]` | **`BROKEN` / `TD-17` & `TD-19`** | `SOURCE_CONFIRMED` | 8 `src/server/db/*.ts` files (`rejectUnauthorized: false`); `db/index.ts` auto-DDL | DB | Migration/runtime privilege separation needed | `GAP` | Non-destructive boot + CA TLS | **`P01-A-06`** |
| `FI-SEC-04` | Sandbox execution isolation `[+]` | **`DISABLED_BY_POLICY`** | `CI_VERIFIED (unit/security)` | `E2BWorkspace.ts`, `sandboxConfig.ts`, `boundedOutput.ts` | API | `USE_EXECUTION_TOOLS=false`, `SANDBOX_PROVIDER=e2b`; zero host RCE/Judge0 | `SEC-02` `28/28` + `414` subcases | Live E2B POC (`E2B_API_KEY`) | `P04` |
| `FI-UX-01a` | Loading states *(parent `FI-UX-01`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `AuthProvider.tsx` (`isLoading`) | UI | Auth boot spinner | `GAP` | Dedicated slow-network E2E | `P03-A` |
| `FI-UX-01b` | Error boundary *(parent `FI-UX-01`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `ErrorBoundary.tsx` | UI | React top-level fallback | `GAP` | Crash-recovery test | `P01-C-03` |
| `FI-UX-01c` | Animations (`framer-motion`) *(parent `FI-UX-01`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `package.json`, UI components | UI | Bundle weight (`TD-15`) | `GAP` | `prefers-reduced-motion` check | `P03-A` |
| `FI-UX-01d` | AnimatePresence transitions *(parent `FI-UX-01`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `ChatWindow.tsx` | UI | Motion transitions | `GAP` | Reduced-motion + exit test | `P03-A` |
| `FI-UX-01e` | Hover states *(parent `FI-UX-01`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `ChatWindow.tsx` (Tailwind `hover:`) | UI | Keyboard focus parity needed | `GAP` | Visual & focus-visible check | `P03-A` |
| `FI-UX-01f` | Tooltips (`title` attrs) *(parent `FI-UX-01`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `ChatWindow.tsx` (`title=`) | UI | Native HTML titles only (weak a11y) | `GAP` | Accessible tooltip audit | `P03-A` |
| `FI-UX-01g` | Responsive layout *(parent `FI-UX-01`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `ChatWindow.tsx` (Tailwind breakpoints) | UI | Needs mobile/tablet sweep | `GAP` | Multi-viewport visual regression | `P03-A` |
| `FI-UX-01h` | Modal dialogs *(parent `FI-UX-01`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `SettingsModal.tsx` | UI | Focus trap / Escape check needed | `GAP` | Dialog a11y & focus-trap E2E | `P03-A` |
| `FI-UX-02` | Validation `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `src/client/hooks/useValidation.ts` | UI | Needs unified error contract | `GAP` | Form/API validation matrix | `P01-C-02` |
| `FI-UX-03` | Memory manager (`manageSessionMemory`) `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `src/client/services/memoryManager.ts:12-40` | UI | Zero callers; premature `splice()` before unawaited fetch | `GAP` | Safe server-backed compaction | `P05` |
| `FI-UX-04` | Log interception `[☑]` | `PARTIAL` | `SOURCE_CONFIRMED` | `src/server/logInterceptor.ts` | API | Static unbounded `reflectionLogs` / `learningLogs` (`TD-01`/`02`) | `GAP` | Bound/remove static arrays | `P01-B-02` |
| `FI-UX-05` | `DevEngine.tsx:1288` `handleKeyDown` prop `[+]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1288` (`handleKeyDown: () => {}`) | UI | Prop-bag disconnect from `7b580688` | `GAP` | Wire or remove dead prop | `P01-C-03` |
| `FI-UX-06` | DevGenie skill bootstrap, portability & export hygiene `[+]` | `ACTIVE` | `CI_VERIFIED (unit/security)` | `scripts/bootstrap-skills.mjs`, `verify-portability.mjs`, `verify-build-security.mjs`, `verify-ci-coverage.mjs` | Tooling | Engineering infra (not runtime Skills Lab); `LFR-R1-02` adds `scanExportHygiene` | `R53` (incl. `R53.8`), `CI-DRIFT01–06` | Maintain on every CI/export change | Continuous |
| `FI-UX-07` | Clipboard integration *(split from `FI-CHAT-07`)* `[☑]` | `ACTIVE` | `SOURCE_CONFIRMED` | `ChatMessage.tsx` (`handleCopyMessage`) | UI | Browser clipboard API | `GAP` | Copy success/failure fallback test | `P03-B` |
| `FI-UX-08` | Drag & Drop attachments *(split from `FI-INP-02`)* `[☑]` | **`DISCONNECTED`** | `SOURCE_CONFIRMED` | `DevEngine.tsx:1287` (`onDrop: () => {}`) → `ChatWindow.tsx:1252` | UI | Attach / drop button is a no-op | `GAP` | Rewire `onDrop` + E2E drop test | `P01-C-02` |

---

## Section 10: Complete 100-Row Checklist Cross-Reference (`featureCheckList.md` → Canonical `FI-*`)

Every original entry from [`featureCheckList.md`](./featureCheckList.md) (lines `24–267`) is mapped **exactly once** below (`98` `☑`, `1` `◐`, `1` `☐` = **`100` rows**). Duplicate labels across original sections are preserved individually for traceability.

| Checklist ID | Original Checklist Label (Section, Line) | Original Status | Canonical FI ID | Current Implementation Status | Evidence Reference | Regression Test Reference | Recovery Milestone / Disposition |
|---|---|---|---|---|---|---|---|
| `CL-001` | Landing page (`Authentication`, L26) | `☑` | `FI-AUTH-01` | `ACTIVE` | `SOURCE_CONFIRMED`: `src/client/pages/Landing.tsx` | `GAP` | `P03-A` (visual/a11y) |
| `CL-002` | Login (`Authentication`, L28) | `☑` | `FI-AUTH-02` | `ACTIVE` | `CI_VERIFIED (real PG)`: `Login.tsx`, `AuthController.ts` (run `51770274248` / `51577176699`) | `LIVE-DB-PW*` | `P01-A-03` (rate-limit/RBAC) |
| `CL-003` | Guest login (`Authentication`, L30) | `☑` | `FI-AUTH-03` | `PARTIAL` | `SOURCE_CONFIRMED`: `AuthController.ts` (`POST /auth/guest`, shared UUID) | `GAP` (key block only in `P01-A-01`) | `P01-A-04` (remove/isolate) |
| `CL-004` | OAuth callback (`Authentication`, L32) | `☑` | `FI-AUTH-04` | `PARTIAL` | `SOURCE_CONFIRMED`: `AuthController.ts` (`GET /auth/github/callback`) | `GAP` | `P01-A-03` (state/PKCE) |
| `CL-005` | Protected routes (`Authentication`, L34) | `☑` | `FI-AUTH-05` | `BROKEN` | `SOURCE_CONFIRMED`: `ProtectedRoute.tsx:21-28` fails open on non-`ApiError` | `GAP` | `P01-A-03` (`REC-04`) |
| `CL-006` | Logout (`Authentication`, L36) | `☑` | `FI-AUTH-06` | `ACTIVE` | `CI_VERIFIED (mocked)`: `Landing.tsx`, `AuthProvider.tsx`, `R7.5-01` reset | `R7.1`/`R7.5` unit + mocked E2E | `P01-C-03` (cross-tab E2E) |
| `CL-007` | JWT session (`Authentication`, L38) | `☑` | `FI-AUTH-07` | `ACTIVE` | `CI_VERIFIED (unit/security)`: `AuthController.ts` (`jose.SignJWT`, `503` guard) | `p01a01SecretIsolation.test.ts` | `P01-A-03` (central RBAC) |
| `CL-008` | Sidebar (`Navigation`, L43) | `☑` | `FI-NAV-01` | `ACTIVE` | `CI_VERIFIED (mocked)`: `src/client/components/Sidebar.tsx` | Playwright suites (indirect) | `P03-A` (responsive/search) |
| `CL-009` | View switching (`Navigation`, L45) | `☑` | `FI-NAV-02` | `ACTIVE` | `SOURCE_CONFIRMED`: `src/client/pages/DevEngine.tsx` | `GAP` | `P01-C-04` (lazy routes) |
| `CL-010` | Settings (`Navigation`, L47) | `☑` | `FI-NAV-03` | `PARTIAL` | `SOURCE_CONFIRMED`: `src/client/components/SettingsModal.tsx` | `GAP` | `P01-C-03` (tab E2E) |
| `CL-011` | Admin Debug (`Navigation`, L49) | `☑` | `FI-NAV-04` | `ACTIVE` | `CI_VERIFIED (unit/security)`: `AdminDebugView.tsx`, HMAC diag (`R7.1-03`) | `DIAG01–10` | `P01-A-03` (RBAC check) |
| `CL-012` | Transparency Dashboard (`Navigation`, L51) | `☑` | `FI-NAV-05` | `PARTIAL` | `SOURCE_CONFIRMED`: `TransparencyDashboard.tsx` (client logger) | `R6-05` (action-kind unit) | `P03-C` (unified trace) |
| `CL-013` | Send message (`Chat`, L56) | `☑` | `FI-CHAT-01` | `ACTIVE` | `CI_VERIFIED (real PG)`: `ChatWindow.tsx`, `useChatSessions.ts` | Mocked + `LIVE-DB-PW*` | `P01-C-02` (file-only submit) |
| `CL-014` | Streaming response (`Chat`, L58) | `☑` | `FI-CHAT-02` | `ACTIVE` | `CI_VERIFIED (real PG)`: `streamingProtocol.ts`, `ChatController.ts` | `batchAStreamingIntegration` + PW | `P02-C` (`BaseStreamEvent v1`) |
| `CL-015` | Stop generation (`Chat`, L60) | `☑` | `FI-CHAT-03` | `ACTIVE` | `CI_VERIFIED (real PG)`: `GenerationCancellationRegistry` (`R7.5-01`) | `CANCEL01–10`, `FINAL01–21`, `LIVE-R7*` | `P01-B-02` (multi-instance PG) |
| `CL-016` | Retry (`Chat`, L62) | `◐` | `FI-CHAT-04` | `ACTIVE` *(improved)* | `CI_VERIFIED (real PG)`: `useChatSessions.ts` (`handleRetryMessage`, `R58`) | `PW*`, `LIVE-R7*` | Maintain (no checklist edit) |
| `CL-017` | Edit message (`Chat`, L64) | `☑` | `FI-CHAT-05` | `ACTIVE` | `CI_VERIFIED (real PG)`: `useChatSessions.ts`, `ChatMessage.tsx` | `EDIT01–03`, `LIVE-R72-PW01` | `P01-B-01` (durable OCC) |
| `CL-018` | Revert edited version (`Chat`, L66) | `☑` | `FI-CHAT-06` | `ACTIVE` | `CI_VERIFIED (mocked)`: `ChatMessage.tsx`, `__dgMeta: 1` `editHistory` | `R58`, `R7-04` unit + E2E | `P01-B-01` (durable metadata) |
| `CL-019` | Copy message (`Chat`, L68) | `☑` | `FI-CHAT-07a` | `ACTIVE` | `SOURCE_CONFIRMED`: `ChatMessage.tsx` (`handleCopyMessage`) | `GAP` | `P03-B` |
| `CL-020` | Copy full chat (`Chat`, L70) | `☑` | `FI-CHAT-07b` | `ACTIVE` | `SOURCE_CONFIRMED`: `useChatSessions.ts` (`handleCopyFullChat`) | `GAP` | `P03-B` |
| `CL-021` | Rate response (`Chat`, L72) | `☑` | `FI-CHAT-08` | `PARTIAL` | `SOURCE_CONFIRMED`: `ChatMessage.tsx` (`onRate`, `R58.1` partial merge) | `GAP` (merge unit only) | `P01-B-01` (PG roundtrip) |
| `CL-022` | Thinking drawer (`Chat`, L74) | `☑` | `FI-CHAT-09` | `ACTIVE` | `CI_VERIFIED (mocked)`: `ThinkingProcessDrawer.tsx` | `R6-05`, `PW12` | `P03-A` (a11y audit) |
| `CL-023` | Markdown rendering (`Chat`, L76) | `☑` | `FI-CHAT-10` | `ACTIVE` | `CI_VERIFIED (real PG)`: `ChatMessage.tsx`, `progressiveMarkdown.ts` | `MD-R72-01–08`, `LIVE-R7-PW02` | `P03-B` (`ContentBlock`) |
| `CL-024` | Syntax highlighting (`Chat`, L78) | `☑` | `FI-CHAT-11` | `ACTIVE` | `SOURCE_CONFIRMED`: `react-syntax-highlighter` (`TD-15` bundle size) | `GAP` | `P03-B` (Shiki worker) |
| `CL-025` | Mermaid (`Chat`, L80) | `☑` | `FI-CHAT-12` | `PARTIAL` | `SOURCE_CONFIRMED`: `CodePreview.tsx` (no `strict`, `TD-12` XSS) | `GAP` | **`P01-C-01`** (`REC-01`) |
| `CL-026` | Sandpack preview (`Chat`, L82) | `☑` | `FI-CHAT-13` | `PARTIAL` | `SOURCE_CONFIRMED`: `CodePreview.tsx:317` (`allow-same-origin allow-scripts`) | `GAP` | **`P01-C-01`** / `P01-C-04` |
| `CL-027` | Auto scroll (`Chat`, L84) | `☑` | `FI-CHAT-14` | `ACTIVE` | `CI_VERIFIED (mocked)`: `ChatWindow.tsx` (`Jump to latest`, `R55`) | `batchAStreamingReliability` | `P03-B` (virtualization) |
| `CL-028` | Conversation history (`Chat`, L86) | `☑` | `FI-CHAT-15` | `ACTIVE` | `CI_VERIFIED (real PG)`: `chatSessionManager.ts`, `UserController.ts` | `DB01–20`, `LIVE-DB-PW*` | `P01-B-01` (keyset paging) |
| `CL-029` | Create session (`Sessions`, L91) | `☑` | `FI-SESS-01` | `ACTIVE` | `CI_VERIFIED (real PG)`: `useChatSessions.ts` (`R7.4-03` ID collision guard) | `LIVE-DB-PW*`, `CONC01–04` | `P01-B-01` |
| `CL-030` | Rename session (`Sessions`, L93) | `☑` | `FI-SESS-02` | `ACTIVE` | `SOURCE_CONFIRMED`: `useChatSessions.ts` (`PUT /api/user/state`) | `GAP` | `P01-B-01` |
| `CL-031` | Pin session (`Sessions`, L95) | `☑` | `FI-SESS-03` | `ACTIVE` | `SOURCE_CONFIRMED`: `useChatSessions.ts`, `Sidebar.tsx` | `GAP` | `P01-B-01` |
| `CL-032` | Delete session (`Sessions`, L97) | `☑` | `FI-SESS-04` | `ACTIVE` | `CI_VERIFIED (real PG)`: `UserController.ts` (`authoritativeDelete`) | `DB13`, tombstones unit | `P01-B-01` |
| `CL-033` | Search sessions (`Sessions`, L99) | `☑` | `FI-SESS-05` | `DISCONNECTED` | `SOURCE_CONFIRMED`: no search input in `Sidebar.tsx` | `GAP` | `P03-A` (`REC-14`) |
| `CL-034` | Persist sessions (`Sessions`, L101) | `☑` | `FI-SESS-06` | `ACTIVE` | `CI_VERIFIED (real PG)`: `lockScope: 'session_rows'`, `DBR7-03` | `DBR7-03` `25/25`, `28/28` PG PW | `P01-B-01` |
| `CL-035` | Textarea (`Prompt/Input`, L106) | `☑` | `FI-INP-11` | `ACTIVE` | `CI_VERIFIED (mocked)`: `src/client/components/ChatWindow.tsx` | Playwright suites (indirect) | `P03-A` |
| `CL-036` | Ctrl/Shift Enter (`Prompt/Input`, L108) | `☑` | `FI-INP-12` | `ACTIVE` | `SOURCE_CONFIRMED`: `src/client/components/ChatWindow.tsx` | `GAP` | `P03-A` |
| `CL-037` | Paste handling (`Prompt/Input`, L110) | `☑` | `FI-INP-01` | `ACTIVE` | `SOURCE_CONFIRMED`: `useChatSessions.ts` (`handlePaste`) | `GAP` | `P01-C-02` |
| `CL-038` | Attachments (`Prompt/Input`, L112) | `☑` | `FI-INP-02b` | `PARTIAL` | `SOURCE_CONFIRMED`: `useChatSessions.ts` (coupled to broken `onDrop`) | `GAP` | `P01-C-02` (`REC-06`) |
| `CL-039` | Repo attachment (`Prompt/Input`, L114) | `☑` | `FI-INP-03` | `PARTIAL` | `SOURCE_CONFIRMED`: `useChatSessions.ts` (`handleAddRepo`) | `GAP` | `P02-B` / `P06` |
| `CL-040` | File attachment (`Prompt/Input`, L116) | `☑` | `FI-INP-02a` | `DISCONNECTED` | `SOURCE_CONFIRMED`: `useChatSessions.ts:1659` blocks file-only; non-Google strips binary | `GAP` | `P01-C-02` / `P02-A` (`REC-06`) |
| `CL-041` | Prompt enhance (`Prompt/Input`, L118) | `☑` | `FI-INP-04` | `UNVERIFIED` | `SOURCE_CONFIRMED`: `KeyAndAiHelperController.ts:950` | `GAP` | `P02-A` |
| `CL-042` | Summarize chat (`Prompt/Input`, L120) | `☑` | `FI-INP-05` | `PARTIAL` | `SOURCE_CONFIRMED`: `ChatController.ts:39-54` (`manageSessionMemory` unused) | `GAP` | `P05` |
| `CL-043` | Image generation (`Generation`, L125) | `☑` | `FI-INP-06` | `UNVERIFIED` | `SOURCE_CONFIRMED`: `KeyAndAiHelperController.ts:1181` | `GAP` | `P03-C` |
| `CL-044` | Video generation (`Generation`, L127) | `☑` | `FI-INP-07` | `DISABLED_BY_POLICY` | `SOURCE_CONFIRMED`: `KeyAndAiHelperController.ts:1277-1302` (`501`) | `GAP` | `P03-C` / `P04` (`REC-16`) |
| `CL-045` | Provider switch (`Models & Providers`, L132) | `☑` | `FI-MOD-01a` | `ACTIVE` | `CI_VERIFIED (mocked)`: `providers/index.ts`, `useModelSettings.ts` | `MODEL-R7-01–08`, `RACE01–08` | `P02-A` |
| `CL-046` | Model switch (`Models & Providers`, L134) | `☑` | `FI-MOD-01b` | `ACTIVE` | `CI_VERIFIED (real PG)`: `ModelSelector.tsx`, `deriveActiveModelDisplayState` | `MODEL-R7-01–08`, `Scenario A`, `LIVE-R7*` | `P02-A` |
| `CL-047` | OpenAI-compatible (`Models & Providers`, L136) | `☑` | `FI-MOD-03` | `PARTIAL` | `CI_VERIFIED (mocked)`: `llmService.ts:67-156` (text-only, no tools/usage) | Mocked OpenRouter E2E | `P02-A` (`REC-10`) |
| `CL-048` | Groq (`Models & Providers`, L138) | `☑` | `FI-MOD-04a` | `UNSUPPORTED` | `SOURCE_CONFIRMED`: UI config only; `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | `p01a01SecretIsolation.test.ts` (fail-closed) | `P02-A` (`REC-10`) |
| `CL-049` | Together (`Models & Providers`, L140) | `☑` | `FI-MOD-04b` | `UNSUPPORTED` | `SOURCE_CONFIRMED`: UI config only; `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | `p01a01SecretIsolation.test.ts` (fail-closed) | `P02-A` (`REC-10`) |
| `CL-050` | Mistral (`Models & Providers`, L142) | `☑` | `FI-MOD-04c` | `UNSUPPORTED` | `SOURCE_CONFIRMED`: UI config only; `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | `p01a01SecretIsolation.test.ts` (fail-closed) | `P02-A` (`REC-10`) |
| `CL-051` | NVIDIA (`Models & Providers`, L144) | `☑` | `FI-MOD-04d` | `UNSUPPORTED` | `SOURCE_CONFIRMED`: UI config only; `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | `p01a01SecretIsolation.test.ts` (fail-closed) | `P02-A` (`REC-10`) |
| `CL-052` | Ollama (`Models & Providers`, L146) | `☑` | `FI-MOD-05` | `UNSUPPORTED` | `SOURCE_CONFIRMED`: UI config only; generic only (NO Ollama-Ngrok coupling) | `p01a01SecretIsolation.test.ts` (fail-closed) | `P02-A` (`REC-10`) |
| `CL-053` | HuggingFace (`Models & Providers`, L148) | `☑` | `FI-MOD-04e` | `UNSUPPORTED` | `SOURCE_CONFIRMED`: UI config only; `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | `p01a01SecretIsolation.test.ts` (fail-closed) | `P02-A` (`REC-10`) |
| `CL-054` | GitHub Models (`Models & Providers`, L150) | `☑` | `FI-MOD-04f` | `UNSUPPORTED` | `SOURCE_CONFIRMED`: UI config only; `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | `p01a01SecretIsolation.test.ts` (fail-closed) | `P02-A` (`REC-10`) |
| `CL-055` | Cerebras (`Models & Providers`, L152) | `☑` | `FI-MOD-04g` | `UNSUPPORTED` | `SOURCE_CONFIRMED`: UI config only; `llmService.ts:11` (`400 UNSUPPORTED_PROVIDER`) | `p01a01SecretIsolation.test.ts` (fail-closed) | `P02-A` (`REC-10`) |
| `CL-056` | Enable/Disable skills (`Skills`, L157) | `☑` | `FI-SKL-01` | `PARTIAL` | `SOURCE_CONFIRMED`: `ChatWindow.tsx:1092-1136` (server ignores `activeSkillIds`) | `GAP` | `P02-B` (`REC-09`) |
| `CL-057` | Custom skills (`Skills`, L159) | `☑` | `FI-SKL-02a` | `PARTIAL` | `SOURCE_CONFIRMED`: `useSkills.ts` (server ignores `activeSkillIds`) | `GAP` | `P02-B` (`REC-09`) |
| `CL-058` | Upload skill file (`Skills`, L161) | `☑` | `FI-SKL-03` | `DISCONNECTED` | `SOURCE_CONFIRMED`: `DevEngine.tsx:1341` (`() => {}`; real fn `:785`) | `GAP` | `P01-C-03` / `P02-B` (`REC-08`) |
| `CL-059` | Manual skill creation (`Skills`, L163) | `☑` | `FI-SKL-04` | `DISCONNECTED` | `SOURCE_CONFIRMED`: `DevEngine.tsx:1341` (`() => {}`; real fn `:809`) | `GAP` | `P01-C-03` / `P02-B` (`REC-08`) |
| `CL-060` | Edit skill (`Skills`, L165) | `☑` | `FI-SKL-06a` | `DISCONNECTED` | `SOURCE_CONFIRMED`: `DevEngine.tsx:1267-1269,1345` (`(window as any)`, `() => {}`) | `GAP` | `P01-C-03` / `P02-B` (`REC-08`) |
| `CL-061` | Delete skill (`Skills`, L167) | `☑` | `FI-SKL-06b` | `DISCONNECTED` | `SOURCE_CONFIRMED`: `DevEngine.tsx:1345` (`() => {}`; real fn `:984`) | `GAP` | `P01-C-03` / `P02-B` (`REC-08`) |
| `CL-062` | Model-specific skills (`Skills`, L169) | `☑` | `FI-SKL-02b` | `PARTIAL` | `SOURCE_CONFIRMED`: `geminiService.ts:33` (client param; unforced server-side) | `GAP` | `P02-B` (`REC-09`) |
| `CL-063` | Skill suggestions (`Skills`, L171) | `☑` | `FI-SKL-02c` | `PARTIAL` | `SOURCE_CONFIRMED`: `useSkills.ts:8` (`suggestedSkills`) | `GAP` | `P02-B` (`REC-09`) |
| `CL-064` | Knowledge search (`Knowledge`, L176) | `☑` | `FI-KNW-01a` | `PARTIAL` | `SOURCE_CONFIRMED`: `KnowledgeController.ts:125` (weak RLS, N+1 `TD-03`) | `GAP` | `P01-A-04` / `P05` (`REC-05`) |
| `CL-065` | Create proposal (`Knowledge`, L178) | `☑` | `FI-KNW-02a` | `PARTIAL` | `SOURCE_CONFIRMED`: `KnowledgeController.ts` (`POST /knowledge/proposals`) | `GAP` | `P01-A-04` / `P05` (`REC-05`) |
| `CL-066` | Approve proposal (`Knowledge`, L180) | `☑` | `FI-KNW-02b` | `PARTIAL` | `SOURCE_CONFIRMED`: `KnowledgeController.ts:404` | `GAP` | `P01-A-04` / `P05` (`REC-05`) |
| `CL-067` | Reject proposal (`Knowledge`, L182) | `☑` | `FI-KNW-02c` | `PARTIAL` | `SOURCE_CONFIRMED`: `KnowledgeController.ts:524` | `GAP` | `P01-A-04` / `P05` (`REC-05`) |
| `CL-068` | Edit proposal (`Knowledge`, L184) | `☑` | `FI-KNW-02d` | `PARTIAL` | `SOURCE_CONFIRMED`: `KnowledgeController.ts:357` (`PUT /knowledge/proposals/:id`) | `GAP` | `P01-A-04` / `P05` (`REC-05`) |
| `CL-069` | Delete node (`Knowledge`, L186) | `☑` | `FI-KNW-03b` | `DISCONNECTED` | `SOURCE_CONFIRMED`: API exists; `DevEngine.tsx:1273` passes `() => {}` | `GAP` | `P01-C-03` / `P05` (`REC-08`) |
| `CL-070` | Edit node (`Knowledge`, L188) | `☑` | `FI-KNW-03a` | `DISCONNECTED` | `SOURCE_CONFIRMED`: API exists; `DevEngine.tsx:1261-1266` uses `(window as any)` | `GAP` | `P01-C-03` / `P05` (`REC-08`) |
| `CL-071` | Vector similarity search (`Knowledge`, L190) | `☑` | `FI-KNW-01b` | `PARTIAL` | `SOURCE_CONFIRMED`: `KnowledgeController.ts:176` (`cosineDistance`) | `GAP` | `P01-A-04` / `P05` (`REC-05`) |
| `CL-072` | Repository modal (`GitHub`, L195) | `☑` | `FI-INT-01a` | `UNVERIFIED` | `SOURCE_CONFIRMED`: `ChatWindow.tsx:675` | `GAP` | `P02-B` / `P06` |
| `CL-073` | Import repository (`GitHub`, L197) | `☑` | `FI-INT-01b` | `UNVERIFIED` | `SOURCE_CONFIRMED`: `useUIState.ts:13` (`isImportingGithub`) | `GAP` | `P02-B` / `P06` |
| `CL-074` | Profile (`Settings`, L202) | `☑` | `FI-INT-02` | `PARTIAL` | `SOURCE_CONFIRMED`: `SettingsModal.tsx:410-428` (silent `!res.ok`) | `GAP` | `P01-C-02` (`REC-07`) |
| `CL-075` | System instructions (`Settings`, L204) | `☑` | `FI-INT-03a` | `ACTIVE` | `CI_VERIFIED (mocked)`: `SettingsModal.tsx`, `R7.4-02` desired-hash sync | `PREF01–10`, `RACE01–08`, `R75-PW*` | `P01-B-01` |
| `CL-076` | API keys (`Settings`, L206) | `☑` | `FI-INT-04a` | `ACTIVE` | `CI_VERIFIED (real PG)`: `KeysView.tsx`, `/api/user/keys` (`R2-11`) | `KEY-DB01–10`, `KEY-PW01–08` | `P01-A-04` (RLS) |
| `CL-077` | Provider settings (`Settings`, L208) | `☑` | `FI-INT-04b` | `ACTIVE` | `CI_VERIFIED (real PG)`: `KeysView.tsx`, allowlists (`OFF:` deny-wins) | `KEY-DB01–10`, `KEY-PW01–08` | `P02-A` |
| `CL-078` | Theme (`Settings`, L210) | `☑` | `FI-INT-03b` | `ACTIVE` | `SOURCE_CONFIRMED`: `SettingsModal.tsx:426` (`setTheme`) | `GAP` | `P03-A` |
| `CL-079` | Context settings (`Settings`, L212) | `☑` | `FI-INT-03c` | `ACTIVE` | `CI_VERIFIED (mocked)`: `SettingsModal.tsx:395`, `R7.4-02` | `PREF01–10`, `RACE01–08` | `P02-A` |
| `CL-080` | Transparency dashboard (`Transparency`, L217) *(duplicate of `CL-012`)* | `☑` | `FI-NAV-05` | `PARTIAL` | `SOURCE_CONFIRMED`: `TransparencyDashboard.tsx` (client logger) | `R6-05` (action-kind unit) | `P03-C` |
| `CL-081` | Logging (`Transparency`, L219) | `☑` | `FI-NAV-07` | `ACTIVE` | `CI_VERIFIED (unit/security)`: `transparencyLogger.ts` (`R4-10`) | `test:r6-activity` | `P08` |
| `CL-082` | Reasoning display (`Transparency`, L221) *(distinct from `CL-022` drawer)* | `☑` | `FI-NAV-06` | `ACTIVE` | `CI_VERIFIED (mocked)`: `ThinkingProcessDrawer.tsx`, `ChatMessage.tsx` | `PW12`, `R6-05` | `P02-A` |
| `CL-083` | Loading states (`Frontend UX`, L226) | `☑` | `FI-UX-01a` | `ACTIVE` | `SOURCE_CONFIRMED`: `AuthProvider.tsx` (`isLoading`) | `GAP` | `P03-A` |
| `CL-084` | Error boundary (`Frontend UX`, L228) | `☑` | `FI-UX-01b` | `ACTIVE` | `SOURCE_CONFIRMED`: `ErrorBoundary.tsx` | `GAP` | `P01-C-03` |
| `CL-085` | Animations (`Frontend UX`, L230) | `☑` | `FI-UX-01c` | `ACTIVE` | `SOURCE_CONFIRMED`: `package.json` (`framer-motion`) | `GAP` | `P03-A` |
| `CL-086` | AnimatePresence (`Frontend UX`, L232) | `☑` | `FI-UX-01d` | `ACTIVE` | `SOURCE_CONFIRMED`: `ChatWindow.tsx` | `GAP` | `P03-A` |
| `CL-087` | Drag & Drop (`Frontend UX`, L234) | `☑` | `FI-UX-08` | `DISCONNECTED` | `SOURCE_CONFIRMED`: `DevEngine.tsx:1287` (`onDrop: () => {}`) | `GAP` | `P01-C-02` (`REC-06`) |
| `CL-088` | Clipboard (`Frontend UX`, L236) *(distinct from `CL-019` message copy action)* | `☑` | `FI-UX-07` | `ACTIVE` | `SOURCE_CONFIRMED`: `ChatMessage.tsx` (`handleCopyMessage`) | `GAP` | `P03-B` |
| `CL-089` | Hover states (`Frontend UX`, L238) | `☑` | `FI-UX-01e` | `ACTIVE` | `SOURCE_CONFIRMED`: `ChatWindow.tsx` (Tailwind `hover:`) | `GAP` | `P03-A` |
| `CL-090` | Tooltips (`Frontend UX`, L240) | `☑` | `FI-UX-01f` | `ACTIVE` | `SOURCE_CONFIRMED`: `ChatWindow.tsx` (`title=`) | `GAP` | `P03-A` |
| `CL-091` | Responsive layout (`Frontend UX`, L242) | `☑` | `FI-UX-01g` | `ACTIVE` | `SOURCE_CONFIRMED`: `ChatWindow.tsx` (Tailwind breakpoints) | `GAP` | `P03-A` |
| `CL-092` | Modal dialogs (`Frontend UX`, L244) | `☑` | `FI-UX-01h` | `ACTIVE` | `SOURCE_CONFIRMED`: `SettingsModal.tsx` | `GAP` | `P03-A` |
| `CL-093` | Encryption (`Security`, L249) | `☑` | `FI-SEC-01` | `ACTIVE` | `CI_VERIFIED (real PG)`: `src/server/lib/encryption.ts` (`R3-06`) | `KEY-DB10`, `p01a01SecretIsolation` | `P01-A-04` (GCM) |
| `CL-094` | JWT (`Security`, L251) *(duplicate of `CL-007`)* | `☑` | `FI-AUTH-07` | `ACTIVE` | `CI_VERIFIED (unit/security)`: `AuthController.ts` (`jose.SignJWT`) | `p01a01SecretIsolation.test.ts` | `P01-A-03` |
| `CL-095` | ProtectedRoute (`Security`, L253) *(duplicate of `CL-005`)* | `☑` | `FI-AUTH-05` | `BROKEN` | `SOURCE_CONFIRMED`: `ProtectedRoute.tsx:21-28` fails open on non-`ApiError` | `GAP` | `P01-A-03` (`REC-04`) |
| `CL-096` | Supabase auth (`Security`, L255) | `☐` | `FI-AUTH-08` | `PLANNED` | `SOURCE_CONFIRMED`: absent (Postgres via `drizzle-orm` only) | `GAP` (not implemented) | Separate eval (`ADR-P00-004`) |
| `CL-097` | Abort/Stop (`Performance`, L260) *(duplicate of `CL-015`)* | `☑` | `FI-CHAT-03` | `ACTIVE` | `CI_VERIFIED (real PG)`: `GenerationCancellationRegistry` (`R7.5-01`) | `CANCEL01–10`, `FINAL01–21`, `LIVE-R7*` | `P01-B-02` |
| `CL-098` | Validation (`Performance`, L262) | `☑` | `FI-UX-02` | `ACTIVE` | `SOURCE_CONFIRMED`: `src/client/hooks/useValidation.ts` | `GAP` | `P01-C-02` |
| `CL-099` | Memory manager (`Performance`, L264) | `☑` | `FI-UX-03` | `DISCONNECTED` | `SOURCE_CONFIRMED`: `memoryManager.ts:12-40` (zero callers, premature `splice()`) | `GAP` | `P05` (`REC-15`) |
| `CL-100` | Log interception (`Performance`, L266) | `☑` | `FI-UX-04` | `PARTIAL` | `SOURCE_CONFIRMED`: `src/server/logInterceptor.ts` (unbounded static arrays) | `GAP` | `P01-B-02` |

---

## Checklist Accounting Summary (`featureCheckList.md` Unchanged)

- **Total mapped rows in Section 10**: **`100`** (`CL-001`–`CL-100`) — `98` `☑`, `1` `◐` (`CL-016` Retry), `1` `☐` (`CL-096` Supabase auth).
- **Duplicate original entries preserved individually**: `CL-012`/`CL-080` (Transparency Dashboard), `CL-005`/`CL-095` (ProtectedRoute), `CL-007`/`CL-094` (JWT), `CL-015`/`CL-097` (Stop/Abort), `CL-019`/`CL-088` (Copy message vs Clipboard), `CL-022`/`CL-082` (Thinking drawer vs Reasoning display).
- **Major discrepancies vs historical `☑` labels**:
  1. **Retry (`CL-016` `◐` → `ACTIVE`)**: Explicit `Retry` button and `handleRetryMessage` now exist (`R58`).
  2. **Skills Lab CRUD (`CL-058`–`CL-061` `☑` → `DISCONNECTED`)**: No-op / `(window as any)` callbacks in `DevEngine.tsx:1267-1269,1341,1345` + backend ignores `activeSkillIds`.
  3. **Knowledge Node Edit/Delete (`CL-069`–`CL-070` `☑` → `DISCONNECTED`)**: No-op / `(window as any)` callbacks in `DevEngine.tsx:1261-1266,1273`.
  4. **Search sessions (`CL-033` `☑` → `DISCONNECTED`)**: No search input exists in `Sidebar.tsx`.
  5. **File attachment & Drag & Drop (`CL-040`/`CL-087` `☑` → `DISCONNECTED`; `CL-038` → `PARTIAL`)**: `DevEngine.tsx:1287` passes `onDrop: () => {}`; `useChatSessions.ts:1659` blocks attachment-only prompts.
  6. **Video generation (`CL-044` `☑` → `DISABLED_BY_POLICY`)**: Intentional HTTP `501 VIDEO_GENERATION_DEFERRED`.
  7. **Memory manager (`CL-099` `☑` → `DISCONNECTED`)**: Zero callers in `src/` and unsafe premature `splice()`.
  8. **ProtectedRoute (`CL-005`/`CL-095` `☑` → `BROKEN`)**: Fails open on non-`ApiError`.
  9. **8 non-allowlisted providers (`CL-048`–`CL-055` `☑` → `UNSUPPORTED`)**: UI configs only; server rejects fail-closed with `400 UNSUPPORTED_PROVIDER` (Ollama remains generic under `P02-A`, independent of Ollama-Ngrok).
