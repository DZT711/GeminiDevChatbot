title:: Decisions
type:: [[type/adr]]

- # Architectural Decision Records (ADRs)

- ## Catalog of Verified Decisions (`[Verified / Accepted]`)
  - [[ADR/001-Provider-Agnostic-Agent-Core]] — Core agent directory `src/agent/` contains no vendor SDK dependencies.
  - [[ADR/002-Shared-Canonical-AgentSession]] — Single authoritative `AgentSession` across Normal Chat, Workspace, and Terminal.
  - [[ADR/003-Runtime-As-Execution-Authority]] — `AgentRuntime` is the exclusive orchestrator of execution state cycles.
  - [[ADR/004-ExecutionPipeline-Tool-Boundary]] — All tool executions must be routed through `ExecutionPipeline` checks and hooks.
  - [[ADR/005-M05-Planning-Authority]] — Planner strictly produces validated Directed Task Graphs; it never executes tools directly.

- ## Catalog of P00/P01 Transition Decisions (`[Approved: 2026-12-16 — Including Independent Review Amendments]`)
  - **ADR-P00-001 (`[Approved 2026-12-16]`) — Chat-First Transition**: Preserve the M01–M06 `src/agent/` core while transitioning from the IDE-centric UI to a chat-first product experience (`P03`), retaining coding, terminal, editor, filesystem, Git, and workspace capabilities when task context requires them.
  - **ADR-P00-002 (`[Approved 2026-12-16]`) — Mandatory Developer Brain Isolation (Invariant 17)**: Strictly separate Notion / `docs/brain/` developer project knowledge from user-facing runtime memory and execution reflections (`USE_NOTION_BRAIN_LEARNING = false` in runtime). Preserve developer Brain tooling for authorized developer workflows.
  - **ADR-P00-003 (`[Approved 2026-12-16]`) — Fail-Closed Cloud Sandbox Isolation (E2B Initial POC)**: Eliminate all host `child_process`/`os.tmpdir()`/`fs.existsSync` execution and Judge0 fallbacks. Require fail-closed cloud sandboxes behind an abstract provider interface. **E2B is an initial candidate requiring a POC** (alongside alternatives such as Daytona or Modal) — no permanent vendor lock-in.
  - **ADR-P00-004 (`[Approved 2026-12-16]`) — Supabase & Vercel Control Plane Consolidation**: Retain React + Vite + Node.js/Express on Vercel control plane for request-bound endpoints; adopt **Supabase PostgreSQL** (`pgvector` + Storage when needed, durable queue like `pgmq` in `P04`). **Evaluate Supabase Auth migration separately** from Supabase DB (preserve and harden existing JWT/OAuth auth if lower risk). Do not promise indefinite execution in serverless functions or introduce paid dedicated workers until task duration/reliability justifies them.
  - **ADR-P00-005 (`[Approved 2026-12-16]`) — Model Intelligence, Free-First & Privacy Routing**: Provider-agnostic `ModelProvider` + native/OpenAI-compatible tool-calling adapters, capability verification, budget tracking, privacy-aware routing, controlled fallback, and `usageMetadata` logging. Paid APIs & BYOK **do not** guarantee Zero Data Retention (`ZDR`); never silently send private data to unauthorized providers or retry non-idempotent external actions merely because inference failed.
  - **ADR-P00-006 (`[Approved 2026-12-16]`) — Universal MCP Integration**: Use the official `@modelcontextprotocol/sdk` with Streamable HTTP for remote MCP servers and OAuth per MCP specs/server capabilities. Treat MCP strictly as an implementation of `ToolProvider` routed through `ExecutionPipeline`.
  - **ADR-P00-007 (`[Approved 2026-12-16]`) — Modular Frontend Architecture, State Boundaries & Bundle Governance**: Decompose oversized client views into feature boundaries (`AppShell`, `ChatView`, `InspectorDrawer`, `SettingsView`); separate UI state (`Zustand`), server cache (`apiClient`), canonical `AgentSession` identity, and streaming reducer state; forbid `src/server/` imports and `Buffer`/SDK leaks in `src/client/`; enforce `<= 400 KB` gzip initial JS budget via `React.lazy`.
  - **ADR-P00-008 (`[Approved 2026-12-16]`) — Unified Model-to-UI Streaming Protocol (`BaseStreamEvent v1`)**: Single end-to-end streaming contract from provider adapters through `AgentRuntime` and SSE to one frontend stream multiplexer + batched React reducer (`rAF`/32–50ms); separate transient text watermark (`textSnapshotSeq`) from authoritative durable cursor (`lastDurableSeq` on `agent_events`) so text snapshots NEVER drop durable tool/execution/activity/approval/artifact events (`eventId`/`seq` dedup); block tool invocation on incomplete streamed arguments and never persist raw hidden chain-of-thought.
  - **ADR-P00-009 (`[Approved 2026-12-16]`) — Safe Unified Content Renderer & Design System Consolidation**: Standardize output into typed `ContentBlock` primitives; forbid unsanitized `dangerouslySetInnerHTML`, enforce DOMPurify + Mermaid `strict` + KaTeX `trust: false` + cross-origin sandboxed iframes for live HTML/SVG previews; offload syntax highlighting to a lazy `shiki/core` Web Worker; consolidate duplicate Tailwind v4 `@theme` design tokens and WCAG AA primitives.

- ## P01-A-01 Enforcement Notes (`[ACCEPTED 2026-12-17 — Commit d0a43874 / CI Run 49842962887]`)
  - **Fail-Closed Helper, Auth & Provider Containment**: Reject missing/weak `JWT_SECRET` (`503` without `crypto.randomBytes` production fallback), bad/expired/query `?token=` auth (`401`), guest tokens (`403`), missing-role tokens on shared keys (`403` without authoritative `ADMIN` verification), decryption failures (`422` via `decryptKeyStrict`), unsupported non-Google providers on `/api/chat` & LLM routing (`400 UNSUPPORTED_PROVIDER` before Google origin checks or Gemini fallback), untrusted Google `baseUrl` (`400`), cross-tenant `keyId` (`404`), and non-verified `POST` auto-retries.
  - **Cancellation & Artifact Integrity**: Propagate `@google/genai` `AbortSignal` and hold concurrency slots until upstream settlement (`499` vs `504`); build Vite browser output to `dist/` and private server bundle to `server-build/server.cjs` (+ `.map`); enforce `--require-sentinels` across `dist/`, `server-build/server.cjs`, `.map`, and `api/index.js`; synchronize `package-lock.json` cleanly via `npm ci` + Node 22 LTS.

- ## P01-A-02 Enforcement Notes (`[Third Review Targeted Corrections (R06.1 & R08.1) Implemented Locally 2026-12-18 — Independent Re-Review & Hosted CI Pending]`)
  - **Vendor-Agnostic Contract & Zero Host RCE/FS**: Extracted abstract `SandboxProvider`/`SandboxHandle` contracts into `src/agent/workspace/SandboxContract.ts` (`0` vendor SDKs/`fs`/`child_process` in `src/agent/`); eliminated all host `os.tmpdir()`, `child_process`, `isLocalPath()`, host `fs.*` fallbacks, and `ce.judge0.com` submissions across `E2BWorkspace`, `E2BWorkspaceProvider`, `WorkspaceService`, `ChangeSetService`, `ToolExecutionAdapter`, `WorkspaceController`, and `ChatController`.
  - **Fail-Closed FS, Scoped Command Registry, Strict Termination Confirmation & Streaming Redaction (`R01`–`R08`, `R06.1`, `R08.1`)**: `USE_EXECUTION_TOOLS` defaults to `'false'`; missing `E2B_API_KEY` or missing `files.getInfo` fails closed (`503`); `verifyTargetSafety()` walks every ancestor beneath `workingDirectory` rejecting symlinks and unknown metadata (`requireKnownType: true`) — while acknowledging concurrent cross-RPC TOCTOU as a provider limit (`R01`); `assertExecutionOwnership` fails closed (`403`) with synchronous slot binding and SSE cleanup (`R02`); `ActiveCommandRegistry` enforces truthful `'terminated'`/`'unconfirmed'`/`'unknown'`/`'failed'`/`'already_completed'`/`'not_found'` outcomes with bounded unresolved tracking + `reconcileSettlement()` (`R03`/`R06`); `classifyProviderKillResult()` requires strict `=== true` on `handle.kill()`/`commands.kill(pid)` (`Promise<boolean>`), `didRemoteProcessActuallyExitOnWaitError()` reconciles only on real `CommandExitError` settlement, and `cleanup()` requires confirmed bounded `sandbox.kill()` (`Promise<void>`) before clearing unresolved records (`R06.1`); `E2BWorkspace` coordinates all triggers through one shared `coordinateTermination()` coordinator (`R04`/`R07`); `collectSandboxSecrets()` + `BoundedStreamAccumulator` enforce independent `MAX_OUTPUT_BYTES` per stream, UTF-8 safe slicing (`sliceUtf8Safe`), `1..L-1` split-secret redaction (`MIN=8..MAX=1024` streaming / `8192` contiguous) across env secrets, explicit secrets, and all 7 generic token families with overlap/overflow/fallback-tail protection and post-settlement `.close()` gating (`R08`/`R08.1`); CI/test harnesses use runtime `crypto.randomBytes` + `::add-mask::` while preserving unobfuscated placeholder checks (`R05`, GitGuardian `43439385`). Browser bundles forbid `E2B_API_KEY`/`SANDBOX_PROVIDER` markers (`verify-build-security.mjs`).

- ## P02+ Planning Invariants (`FINAL-09` & `FINAL-10` & Approved Amendments — `[Reconciled Proposal — Not Yet Implemented]`)
  - **Adaptive Token Budget Policy (`FINAL-09` under `P02-A/C`, `P05`, `P08`)**: Pre-call `effectiveOutputBudget` clamps across known applicable constraints (`taskRequestedOutput`, user/app caps, model limit, remaining context, known affordable budget, remaining execution budget) using configurable presets (`Auto`, `Economy`, `Balanced`, `Coding`, `Deep Research`, `Maximum`, `Custom`) — greetings never default to `65,536` output tokens and unknown affordability never equals `0` or unlimited credits.
  - **Unified Model Gateway, Error Contract & Incremental Evolution (`FINAL-10`)**: Preserve verified `M01–M06` core via incremental refactoring; route every model call through one validated `P02-A` policy boundary; normalize errors end-to-end (HTTP `400 !=` invalid API key; `402 !=` generic error; frontend never overrides sanitized backend diagnoses); test adapters via reusable `P02-D` contract suite.
  - **Owner-Approved Future Roadmap Extensions (`P02` / `P04` / `P05` / `P06` / `P08`)**: Preserve architectural compatibility for Fast Mode & Adaptive Latency (`P02-A`/`C`/`P08`), Dynamic Tool Intelligence (`P02-B`/`P04`), Durable Execution & Side-Effect Reconciliation (`P04`), CAG/KAG & Context Engineering (`P05`), Advanced Agent Security (`P01-A`/`P06`/`P08`), and Agent Evaluation & Observability (`P08`).

- ## Decision Criteria
  - Architectural decisions require:
    - Clear problem statement and context.
    - Verified code and behavioral test evidence (never confuse `Proposed` with `Verified`).
    - Explicit module boundary definitions.
    - Conformance to non-negotiable architecture invariants.


---

## Post-P01-A-02 Decisions (`R09–R38`, 2026-12-18)

- **Composite Model Preference Scope**: Scope persisted model selection by `(userId, provider, keyId)` and perform one-time compatible-only migration from legacy global `devengine_last_model`, clearing the legacy key afterward.
- **Neutral Unknown Pricing**: Classify missing/null/malformed pricing as `'unknown'` rather than `'paid'` or `'free'`, ranking `free < unknown < paid`.
- **Truthful Sandbox Decoupling**: Decouple Workspace/sandbox availability (`GET /api/workspace/capabilities`) from Agent/Model state. When disabled or unconfigured, omit sandbox/fs tools from LLM declarations and prompt claims, disable unavailable Workspace/Editor/Terminal/Run controls, never emulate shell commands client-side, and keep local previews active.
- **Identifier-Bounded Build Security Checks**: Match `ENV_REF:*` markers in `scripts/verify-build-security.mjs` on identifier boundaries so distinct error codes (e.g., `SANDBOX_PROVIDER_UNSUPPORTED`) are not misclassified as env var references while keeping `SANDBOX_PROVIDER` env references blocked.
- **Non-Destructive Abort Semantics**: Treat Stop Generation as a preserved turn (`stopped: true` with `STOPPED` badge) rather than deleting partial assistant text/thinking or appending noisy cancellation text.

---

## Independent Review Decisions (`R39–R45`, 2026-12-18)

- **Fail-Closed Server Fallback Eligibility (`R42`)**: Default non-Hybrid fallback requests to `strict_free_only`; never infer free pricing from `:free` model-name suffixes or provider names; require verified numeric zero pricing (`prompt === 0 && completion === 0 && (request == null || request === 0)`) or server-verified account free quota; never cross provider or key allowlist boundaries; return structured `NO_ELIGIBLE_FALLBACK` (`503`) when no eligible candidate remains.
- **Immutable Generation Coordination & Non-Truncating Unload Recovery (`R43`)**: Bind every stream to immutable `(runId, sessionId, userMessageId, assistantMessageId, baseMessages)`; finalize idempotently outside React state updaters; never send credentials, skills, preferences, or `thinkingContent` in unload keepalive payloads; return `null` instead of truncating sessions so full-replace `PUT /api/user/state` cannot delete older conversations.
- **Preserve Split-Boundary Secret Redaction (`R44`)**: Treat trailing-character holdback (`'d'` in `'hello end'` when a secret starts with `'d'`) as a required security invariant, fixing flakiness solely by isolating ambient secret env vars inside unit checks and testing all 16 hex prefixes deterministically.
- **Owner-Approved Future Frontend Gates (`2026-12-18`, Docs-Only)**: Require `find-skills` / equivalent discovery check before starting `P01-C`, and require design research + owner-reviewed interactive prototype approval + visual regression + accessibility checks before broad `P03-A` chat-first UI redesign.

---

## Targeted Corrections & Workflow Decisions (`R46–R48`, 2026-12-18)

- **Three-State Key Model Authorization (`R46`)**: Never conflate `'unrestricted'` (`models == null` on verified owned key), `'allowlist'` (any array including `[]` or all `OFF:`), and `'unavailable'` (missing DB, lookup failure, missing/non-owned key). Contradictory duplicate entries follow deterministic **deny-wins** (`OFF:` removes enabled duplicates case-insensitively).
- **Single Shared Strict Pricing Classifier (`R47`)**: Both server (`fallbackEligibility.ts`) and client (`modelSelectionPolicy.ts`) delegate to pure `src/shared/pricingPolicy.ts`, distinguishing `'absent'` vs `'invalid'` vs `'valid'`, scoping checks to operation-relevant dimensions, and returning `'unknown'` (never `'free'`) on any invalid applicable value.
- **Instruction-Based Pinned Skill Governance (`R48` / `R49`)**: Vendor only reviewed MIT/Apache-2.0 instruction-only `SKILL.md` files from pinned commit SHAs with local license copies and SHA-256 verification (`npm run verify:skills`). Never execute unreviewed third-party scripts or automatic global installs (`npx skills add ... -g -y`). Selectively allowlist only reviewed skill files and `AGENTS.md` in `.gitignore` while keeping `.gemini/`, `/.claude/`, `.env*`, and unreviewed scripts excluded.

---

## Independent Review Decisions (`R49–R52`, 2026-12-20)

- **Portable Unconditional Skill Registry CI (`R49` / `R50`)**: Never make mandatory CI registry assertions conditional on file existence or skip tests when `.gitignore` excludes required assets. Enforce narrow `.gitignore` allowlisting plus pre-handoff `npm run verify:portability` (honestly distinguishing snapshot `.gitignore` checks from authoritative Git tracking).
- **Exact-Zero Mantissa Underflow Guard (`R51`)**: Reject any numeric pricing string where `Number(trimmed) === 0` unless the mantissa matches `/^[+]?0*(?:\.0*)?$/`, preventing underflowed positive prices (`"1e-400"`, `"1e-9999"`, long nonzero decimals) from classifying as `'free'`. Remove unverified caller-supplied `(request as any).allowedKeyModels` trust in `AgentIntegrationService.ts` so `keyId`-scoped calls always fail closed unless backed by server-authoritative DB verification.
- **Exact Commit & CI Provenance (`R52`)**: Never round, truncate, or guess commit SHAs; keep `5dc9d15f74542ff0b8e456e5b75c9405526e36d0` (`50460252496` SUCCESS) and `7d462d105a7530e3eb97aeb76e5e198a9dfbaef2` (`50461842616` FAILED) distinct from `6f8d752c3ef23456503bfa77e4b2a3bd4ab0d6ac` (`50457053497` FAILED).

---

## Deterministic Skill Bootstrap Decisions (`R53`, 2026-12-20)

- **Never Depend on Shell-Downloaded Upstream Files Surviving AI Studio Export**: Confirmed in hosted CI run `50620144525` (`f4e76c79a32565451096a65d788d79a6bdc42a2e`, job `156195711094`) that AI Studio snapshot exports can omit the 18 upstream `SKILL.md` / `LICENSE*` files even with `.gitignore` allowlisting. Tracked source files (`AGENTS.md`, registry, routing, `PROJECT_NOTES.md`, bootstrap/verify scripts, CI workflow) are authoritative; upstream skill & license assets are reproducibly restored and hash-verified via `scripts/bootstrap-skills.mjs`.
- **Fail-Closed Immutable Upstream Allowlist**: `bootstrap-skills.mjs` enforces a hardcoded reviewed repository allowlist (`vercel-labs/skills`, `obra/superpowers`, `anthropics/skills`, `github/awesome-copilot`), `raw.githubusercontent.com` HTTPS-only without redirects, full 40-char commit SHAs, explicit `licenseSourcePath`, independently verified SHA-256 digests for **both** `SKILL.md` and `LICENSE*`, symlink/traversal rejection, bounded size/timeout/retries, and atomic temp-file replacement. Never trust a downloaded hash as its own approval or auto-update pinned commits.
- **No Native AI Studio Auto-Loading Claim**: Document DevGenie's 8-step startup workflow honestly as instruction-based progressive disclosure paired with deterministic hash-verified restoration.

---

## Post-P01-A-02 Batch A Decisions (`R54`, `R55`, `R56`, `R58`, 2026-12-20)

- **Backward-Compatible `__dgMeta: 1` Attachments Envelope (`R58`)**: Without executing destructive DB migrations prior to `P01-B-01`, persist extended message metadata (`editHistory` supporting both `string[]` and object entries, `activeVersionIndex`, `stopped`, `stoppedReason`, `error`, `errorStatus`, `thinkingContent`, `thoughtDurationSeconds`, `isFallback`, `generationId`, `generationPhase`) inside a single `{ __dgMeta: 1, ... }` entry in `messages.attachments` JSONB, stripped deterministically before UI rendering and LLM prompt parts. Supersede with additive `messages.metadata jsonb` and durable `users.state_revision` columns in `P01-B-01`.
- **Single-rAF Adaptive Reveal & Exact Visible-Text Stop (`R55` / `R56`)**: Replace per-message `setTimeout(15)` timers with one shared `requestAnimationFrame` adaptive grapheme reveal controller (instant first text, code faster than prose, `<1s` post-transport drain, `prefers-reduced-motion`, hidden-tab reconcile) paired with memoized finalized Markdown blocks. On Stop, strictly freeze the exact rendered text without draining any buffered tail, and retain `STOPPED_BEFORE_TEXT_MESSAGE` when stopped before first visible text.
- **Concurrent Per-Session Generation Coordination (`R56`)**: Track active runs per `sessionId` (`activeRunBySession: Map<string, number>`) with immutable bindings so switching sessions never discards background streaming, stopped, or error states and never locks unrelated chats globally.
- **Truthful Manual-Only Error Recovery (`R58`)**: Preserve HTTP `503` / `HIGH DEMAND` responses via `ChatHttpError` with manual `Retry` and `Regenerate` actions (no duplicate user prompts) and zero automatic retries of paid inference calls.

---

## Batch A Independent Review Round 1 Decisions (`R54.1–R58.2`, 2026-12-20)

- **No Raw `thinkingContent` Persistence (`R56.3`)**: Raw internal reasoning text stays strictly ephemeral in memory during active streaming and is stripped on encode, decode, `PUT`/`GET /api/user/state`, and browser recovery records (legacy rows scrubbed on read). Only numeric `thoughtDurationSeconds` persists and renders `"Thought for Ns"`.
- **Fail-Closed SSE Terminal Verification & Error Propagation (`R54.3` / `R54.4`)**: `consumeChatSseStream` requires an explicit `event: end` or `data: [DONE]` terminal marker; premature EOF or invalid terminal JSON throws `ChatStreamInterruptedError` and surfaces truthful `INTERRUPTED` UI with manual `Retry`. Real upstream mid-stream errors in `AgentIntegrationService` must re-throw instead of being silently swallowed after partial output.
- **Serialized State Sync & Partial Write Contract (`R56.2` / `R58.1`)**: Client writes flow strictly FIFO through `createSerializedStateSyncQueue`, never advancing `syncedRevision` on `staleIgnored: true`. Keepalive/partial writes must declare `partial: true, keepalive: true` so the server preserves unrelated sessions and omitted media/attachment/rating fields, while `UserController` serializes writes per user with `SELECT ... FOR UPDATE`, enforces monotonic `updatedAt`, requires explicit `deletedSessionIds`, and rejects cross-session message ID collisions with HTTP `409`.
- **Owner-Provided Gemini Free Test Model Priority (Historical Observation Only)**: Recorded in `IMPLEMENTATION_PLAN.md` Section 32 for reference only — never hardcoded as permanent pricing/quota truth.

---

## Batch A Independent Review Round 2 Decisions (`R2-01`–`R2-12`, 2026-12-21)

- **Shared Router Mount Contract (`R2-01`)**: Production entrypoints and integration tests must both mount `UserController` via `mountUserController(app)` (`app.use('/api', router)`) and reference exported `USER_STATE_ROUTE` / `USER_KEYS_ROUTE` constants so route-prefix drift cannot silently pass mocked suites.
- **Post-Commit Revision Tracking & Truthful Acks (`R2-06`)**: Update `userStateRevisions` strictly after `db.transaction` commits, and return explicit `acceptedWrite`, `staleIgnored`, `noOp`, `partial`, `appliedSessionIds`, and `staleSessionIds` so clients never mistake an ignored or failed write for saved state.
- **Decoupled Masked-Only Credential Lifecycle (`R2-11` / `R2-12`)**: Persist API keys exclusively via dedicated idempotent `POST/PATCH/DELETE /api/user/keys` endpoints using bounded timeouts (`15s` persist, `10s` verify, `15s` discovery), strict save-before-verify separation, and lost-ack reconciliation via `GET /api/user/keys`. Never return decrypted plaintext or `enc::` ciphertext to the browser, omit `apiKeys` from routine session `PUT /api/user/state`, and fail closed (`503 ENCRYPTION_UNAVAILABLE`) when encryption configuration is absent.
- **Separate Real-DB Browser Suite (`R2-10`)**: Keep mocked browser tests (`playwright.config.ts`) cleanly separated from `playwright.db.config.ts` (`LIVE-DB-PW01–10`) so CI validates real Express + `UserController` + disposable PostgreSQL end-to-end without intercepting persistence routes.

---

## Batch A Urgent Production Database Corrections R3 Decisions (`R3-01`–`R3-07`, 2026-12-21)

- **`FOR NO KEY UPDATE` Over `FOR UPDATE` on `users` (`R3-01`)**: Serialize concurrent `PUT /api/user/state` writers per user with `FOR NO KEY UPDATE` instead of `FOR UPDATE` so PostgreSQL FK checks (`FOR KEY SHARE`) on concurrent `INSERT INTO api_keys` never block with `SQLSTATE 55P03`.
- **Decoupled Post-Commit Key Activation (`R3-01` / `LOCK06`)**: Commit `api_keys` INSERT first; update `user_preferences.activeKeyId` in a separate short bounded transaction so preference-row contention never rolls back or masks a saved credential.
- **Dedicated Encryption Key for New Writes (`R3-06` / `KEY-DB10`)**: `encryptKey()` requires `ENCRYPTION_MASTER_KEY` or `ENCRYPTION_KEY` and never falls back to `JWT_SECRET`. Keep `JWT_SECRET` strictly as a read-only legacy decryption fallback inside `decryptKeyStrict` (ignored when explicit `keyMaterial` is supplied).
- **Explicit Authoritative Deletion/Truncation Intent (`R3-06` / `DB13` / `EDIT01`)**: Never allow `keepalive` writes or ordinary `partial: true` writes to delete sessions or prune messages; require explicit `authoritativeDelete: true` (or `DELETE /api/user/sessions/:id`) and `authoritativeMessages: true`.

---

## Post-P01-A-02 Emergency Corrections R5 Decisions (`R5-01`–`R5-06`, 2026-12-22)

- **Separated Locked Playwright CI Provisioning (`R5-01`, Option A)**: Use `./node_modules/.bin/playwright` on pinned `ubuntu-24.04` with distinct OS-dep (`install-deps chromium`) and browser (`install chromium`) phases, bounded max-3 retries, 180s per-attempt timeouts, and sanitized `$GITHUB_STEP_SUMMARY` output so APT/download hangs never masquerade as test failures.
- **Unified Single-Retry Budget & Disabled SDK Retries (`R5-02`)**: Disable silent retries in provider SDK clients (`openai`: `maxRetries: 0`, `GoogleGenAI`: `attempts: 1`) and enforce one shared `RetryBudgetGovernor` (`MAX_AUTOMATIC_RETRIES_PER_REQUEST = 1`) across transient and thought-signature recovery combined; forbid retries after public text emission, cancellation, or side-effecting tool execution.
- **Content-Complete Incremental Sync & Epoch-Safe Acks (`R5-04`)**: Use a single shared `IncrementalSessionSyncTracker` (`WeakMap` per-message digest caching) with full content/attachment/metadata hashing, account-epoch resets, dispatched-fingerprint ack comparison, and preservation of pre-hydration local edits when transitioning from unseeded `null` `userId`.
- **Concurrent Pre-Generation Persistence Awaited Before End (`R5-06`)**: Dispatch optional session/user-message DB writes concurrently with provider streaming to keep them off TTFT, while keeping execution ownership registration synchronous and strictly awaiting `preGenPersistencePromise` before `res.end()` so serverless invocations never drop writes.
- **Non-Event `handleStop` Contract (Caught by `PW-R5-05`)**: Always guard `handleStop` against React `MouseEvent` arguments (`typeof targetSessionId === 'string'`) and pass `onClick={() => handleStop()}` so Stop Generation deterministically aborts the active SSE `AbortController` in addition to updating UI state.

---

## Post-P01-A-02 Emergency Corrections R6 Decisions (`R6-01`–`R6-05`, 2026-12-23)

- **Strict Per-Test Real-DB Fixtures (`R6-01`)**: Never share module-level `USER_ID`/`RUN_ID` across `LIVE-DB-PW*` tests; every test provisions and cleans up its own synthetic user/JWT/key/session so Playwright worker restarts cannot cascade failures.
- **Unseeded Pre-Hydration Mutation Preservation (`R6-02`)**: Do not call `tracker.ensureUser()`/`reset()` before `seedBaseline` when `this.userId === null && !this.seeded`, and fall through to `computeDiff` immediately after `seedBaseline` if `hasAnyPendingLocalMutations()` is true.
- **Explicit Empty `appliedSessionIds` Contract (`R6-03`)**: Treat `appliedSessionIds: []` as acknowledging zero sessions (never a wildcard); propagate `hasAppliedSessionIdsContract` from `createSerializedStateSyncQueue` so legacy `undefined` compatibility stays isolated.
- **Truthful Lifecycle & Thinking Separation (`R6-04` / `R6-05`)**: Classify `lifecycle`, `routing`, `status`, and `tool` actions explicitly. Never count non-tool logs in `Tools (N)`, never fabricate monologue text, hide the drawer on trivial FAST/AUTO chat, keep `Thought for Ns` strictly when real thinking metadata exists, and separate browser vs server clocks in `AdminDebugView.tsx`.

---

## Post-P01-A-02 Emergency Corrections R7 Decisions (`R7-01`–`R7-09`, 2026-12-23)

- **Narrowed Lock Scope on Partial Writes (`R7-01`)**: Skip `users` row locking for preference-only partial writes (`lockScope: 'none'`) and session-only partial writes (`lockScope: 'session_rows'`, locking only existing target session rows in sorted `ORDER BY id` order with `FOR NO KEY UPDATE`). Retain `users FOR NO KEY UPDATE` strictly for full-sync, explicit delete, credential, and mixed writes.
- **Durable `stopped` Finality Over Late Saves (`R7-03`)**: Never allow a late in-flight stream write or empty `attachments: []` payload to overwrite a durably persisted `stopped` turn or strip existing `__dgMeta: 1` metadata; enforce identically in `ConversationMessageService.ts` (in-memory + SQL `WHERE`) and `UserController.ts`, and re-check cancellation immediately before persistence in `AgentIntegrationService.ts`.
- **Ack-Before-Commit Destructive UI Operations (`R7-04` / `R7-05`)**: Edit, Revert, and Regenerate must lock per session, preserve prior committed messages in UI (and save an edit draft for Edit/Revert) until server acknowledgment succeeds, restore prior state cleanly on failure, and emit a single deduplicated error keyed by `operationId`.
- **Owner-Approved API Key Testing Policy (`2026-12-23`)**: Use one eligible owner-approved free Google Flash Lite credential per live smoke flow; use backup keys only when quota-limited; never rotate automatically or expose keys; never run live model tests inside AI Studio.
- **`P01-B-01` Future Architecture Scope (`Docs Only`)**: Captured Sections A–I (resource-scoped REST APIs, durable OCC, idempotency receipts, scalable PG access, durable `chat_runs`/`messages.metadata` lifecycle, offline/multi-device recovery, RLS, pagination, and `agent_events`/`P04` compatibility) in `IMPLEMENTATION_PLAN.md` Section 38 without executing schema or runtime migrations in R7.

---

## Post-P01-A-02 Targeted Corrections `R7.1` Decisions (`R7.1-01`–`R7.1-06`, 2026-12-23)

- **Atomic Session Upsert Ordering (`R7.1-01`)**: Never rely on pre-insert `SELECT ... FOR NO KEY UPDATE` to order concurrent writes for nonexistent session rows. Enforce ownership and `updated_at IS NULL OR excluded.updated_at >= sessions.updated_at` atomically inside `ON CONFLICT (id) DO UPDATE ... setWhere ... RETURNING id`, skipping downstream message writes/pruning when `0` rows are returned.
- **SQL Three-Valued Finality Guards & Alias Preservation (`R7.1-02`)**: Wrap every JSONB `__dgMeta` sub-predicate in `COALESCE(..., false)` so NULL metadata never blocks ordinary updates while durably stopped rows stay protected, and preserve non-empty `modelUsed` key-alias suffixes on conflict via `mergePreservingModelAlias()` and SQL `CASE`. Clear local recovery snapshots strictly after `markSessionSynced(...)` accepts the matching epoch and mutation version.
- **HMAC-Scoped Local Diagnostics (`R7.1-03`)**: Scope in-process server persistence diagnostics using a process-local random HMAC salt (`diagHmacSalt`) over verified JWT `userId` (`account_instance_local`), ignore client-supplied account IDs on reads, cap accounts/entries, and purge client diagnostics on account switch, auth failure, and logout.
- **Single Model Display State & Unrestricted Key Semantics (`R7.1-05`)**: Derive selector label, composer chip, and max context capacity strictly from `deriveActiveModelDisplayState()`, and distinguish `rawKeyModels === undefined` (unrestricted key) from explicit array allowlists (`[]`, `['OFF:...']`, lists).
- **Feature-Impact Review & `LFR-01`–`LFR-10` Planning Boundary (`R7.1-06`, Docs Only)**: Require feature-impact review on bug fixes; keep `LFR-01`–`LFR-10` strictly as docs/inventory planning until explicitly authorized by the owner. Preserve `ADR-001..005`, `ADR-P00-001..009`, all 56 reconciliation entries, `P01-A-01/02` accepted baselines, and external Notion records unchanged.

---

## Post-P01-A-02 Final CI & Real E2E Corrections `R7.2` Decisions (`R7.2-01`–`R7.2-04`, 2026-12-24)

- **Strict Protocol Lock Without Production Compatibility Alias (`R7.2-01` / `R7.2-03`)**: Fix incompatible test fixtures (`'token'` → `'text'`) via a shared typed test-only helper (`e2e/helpers/controlledChatStream.ts`) that throws on unsupported event names, rather than loosening the production SSE parser (`geminiService.ts`) with a `'token'` alias.
- **Explicit Supplemental Real-DB E2E Coverage (`R7.2-02`)**: Isolate `LIVE-R72-PW01`–`PW08` in `e2e/liveDbRecoveryR72.spec.ts` using real Express + `UserController` + disposable PG + fresh BrowserContext B (auth JWT only) + fail-closed `requireDisposableDbUrl()`, leaving `liveDbPersistence.spec.ts` and `liveDbRecoveryR7.spec.ts` focused and bumping only CI timeouts (`persistence-integration` `22`→`25`, `test_pw_db` `5`→`8`) with zero `continue-on-error`.
- **Render-Only `<ol start>` Fix (`R7.2-04`)**: Forward CommonMark's `start` attribute on `<ol>` in `src/client/components/ChatMessage.tsx` without modifying raw stored or provider text; treat the production ~69 vs 68 observation honestly as unconfirmed rather than claiming a proven root cause.

---

## Post-P01-A-02 Targeted Persistence & Test Contract Fix `R7.3` Decisions (`R7.3-01`–`R7.3-04`, 2026-12-24)

- **Single Authoritative `StoppedReason` Allowlist (`R7.3-01`)**: Never duplicate inline `stoppedReason` union checks across decoder, encoder, and partial metadata merger; delegate all three to `VALID_STOPPED_REASONS` + `isStoppedReason()` in `src/shared/streamingProtocol.ts` while preserving explicit clearing (`''`, `null`, `clearMetaFields`) and invalid rejection.
- **No Speculative Persistence Refactor Without Hosted Evidence (`R7.3-02` / `R7.3-04`)**: When a real-DB Playwright failure (`LIVE-R7-PW01`, `LIVE-R72-PW01`) does not reproduce in local headless Chromium without PostgreSQL, emit structured redacted stdout diagnostics (`[LIVE-DB-R73-DIAG]`) and add deterministic auth/hydration `200` waits rather than adding arbitrary sleeps, weakening assertions, or refactoring production persistence blindly.
- **Semantic Markdown List Assertion (`R7.3-03`)**: Do not alter production Markdown rendering solely to satisfy raw `getByText('1. ...')` assertions against CSS `::marker` pseudo-elements; verify semantic `<ol><li>` DOM text inside the scoped message container alongside exact raw SQL content.

---

## Post-P01-A-02 Emergency Corrections `R7.4` Decisions (`R7.4-01`–`R7.4-04`, 2026-12-24)

- **Worker-Scoped Ownership for Module-Cached App Pool (`R7.4-01`)**: Never close the ESM-cached `src/server/db/index.js` singleton pool inside a spec file's `test.afterAll()`. Own initialization and single idempotent teardown strictly at Playwright worker scope (`e2e/fixtures/liveDbWorkerFixture.ts`), keeping per-spec fixture SQL pools and Express listeners spec-scoped and leaving production pooling unchanged.
- **Intent-Driven Preference Reconciliation (`R7.4-02`)**: Never rely on `currentHash !== lastSyncedHash` alone to detect dirty preferences when another preference mutation is in flight (`A -> B in-flight -> A`), and never abort a debounced preference sync on unrelated session revision bumps. Track desired hash, monotonic mutation/ACK versions, and in-flight conflicts, and perform at most one bounded post-ACK reconciliation dispatch.
- **Primary-Failure-Preserving Teardown & `[LIVE-DB-R74-DIAG]` (`R7.4-03` / `R7.4-04`)**: Capture sanitized browser/SQL/pool diagnostics before closing contexts or deleting fixture rows, release/abort open controlled streams before closing browser contexts, and record secondary cleanup failures without masking the primary assertion failure.




---

## Post-P01-A-02 `R7.5` Targeted Corrections Decisions (`R7.5-01`–`R7.5-03`, 2026-12-24)

- **Authoritative `(sessionId, runId, controller)` Cancellation Ownership (`R7.5-01`)**: User-initiated Stop actions may only abort and finalize an active run owned by the resolved target session, never a global fallback controller or run ID, and completion/cleanup may only delete controller references whose identity matches the finalizing run. Intentional global abort is reserved exclusively for logout/account reset (`abortAllForAccountReset()`).
- **Executable CI Step Verification Without New Dependencies (`R7.5-02`)**: Hosted CI summaries are never trusted as proof of execution. A dependency-free script (`scripts/verify-ci-coverage.mjs`) inspects actual executable `run:` lines inside job `verify` (excluding comments, `echo`/`printf`, `GITHUB_STEP_SUMMARY`, `continue-on-error: true`, and `|| true`) alongside `package.json` and `scripts/run-ci-verification.mjs`.
- **Deferred-Barrier Behavioral Preference Race Testing (`R7.5-03`)**: Source-text assertions alone cannot prove async preference convergence; pair real `IncrementalSessionSyncTracker` + `createSerializedStateSyncQueue` deferred-promise races (`RACE01`–`RACE08`) with controlled-barrier Playwright tests (`R75-PW01`–`R75-PW04`) while preserving all 67 prior mocked E2E tests and 28 real-PG E2E tests.

---

## Owner Architecture & Context-Governance Decisions (`2026-12-24` — No Conflicting ADR ID Allocated)

- **DevGenie ↔ Ollama-Ngrok Project Independence (`OWNER DECIDED`)**: DevGenie and Ollama-Ngrok are separate, independent projects. Explicitly **rejected**: any dedicated Ollama-Ngrok milestone, 9Router requirement, shared database/memory/lifecycle, or ngrok-specific hardcoding inside DevGenie. Generic Ollama support belongs strictly under **`P02-A`** ordinary provider architecture (configurable endpoint/Base URL, optional auth policy, model discovery, streaming, capability-based tool calling, context limits, safe network validation).
- **In-Place Context Refresh (`LFR-01`–`LFR-10`) Governance**: In Google AI Studio's single locked conversation, anchor every task on compact [`docs/brain/CURRENT_CONTEXT.md`](../CURRENT_CONTEXT.md) + live source inspection (`AGENTS.md` Section 5). Treat older chat turns as historical when conflicting with verified repository files. Preserve `ADR-001`–`005`, `ADR-P00-001`–`009`, all `56` `LEG-*` IDs, `P01-A-01`/`P01-A-02` accepted baselines, sentinel `agentActivityPersistence.test.ts`, and the `186` historical prod `experience_records` untouched.
- **No Unapproved Recovery Implementation**: All `REC-01`–`REC-16` items in `docs/FEATURE_RECOVERY_PLAN.md` remain **`PROPOSED`** until owner authorization, honoring Master Plan containment order (`P01-C-01` → `P01-A-05` → `P01-A-06` → `P01-A-03` → `P01-A-04`) and mandatory `P01-C` / `P03-A` gates.

---

## `LFR-R1` Export Hygiene & Traceability Decisions (`ACCEPTED / CLOSED` — `2026-12-25`)

- **Single Shared Public Boundary Policy (`LFR-R1-02`, `LFR-R1.1`, `LFR-R1.2`)**: Reuse `FORBIDDEN_PUBLIC_BOUNDARY_RULES` / `matchForbiddenPublicArtifact()` from `scripts/verify-build-security.mjs` inside `scripts/verify-portability.mjs` (`scanExportHygiene`) rather than duplicating regex rules or relying solely on `.gitignore`. Never silently delete files and never read or print `.env*` file contents. Treat ignored untracked root `.env*` files as warnings in non-strict sandbox mode and errors when nested, unignored, tracked, or under `--strict-env`. Scope `WORKSPACE_SKIP_DIR_NAMES` (`node_modules`, `.git`) strictly to `scanZone === 'workspace'` so `public/` and `dist/` remain scanned completely.
- **1-to-1 Historical Checklist Traceability (`LFR-R1-03`)**: Keep `featureCheckList.md` unmodified and maintain an exact 100-row cross-reference (`CL-001`–`CL-100`) in `FEATURE_INVENTORY.md`, splitting independent sub-capabilities (`FI-*-a/b/...`) and preserving duplicate entries individually so grouping never conceals regressions or missing test coverage (`GAP`).
- **Formal Closure Acceptance (`2026-12-25`, Owner-Authorized)**: `LFR-R1` (`LFR-R1-01`–`04`) and `LFR-R1.2` (`a71dfab20efd2dc7e24a7debc6e392f411bfc026`) are **`ACCEPTED / CLOSED`**; `LFR-R1.1` (`9168505cdf36185edd03f0fcbc77b01ec06c2dda`) is **`ACCEPTED AS SUPERSEDED CORRECTIVE ITERATION`** — backed by owner-supplied hosted CI **`51833560829` (`SUCCESS`)**, independent scanner matrix **`20/20 PASS`**, and production smoke test **`12/13 PASS — PASS WITH MINOR FINDINGS`** (`PROD-01`–`04` non-blocking, unattributed to `LFR-R1`). Historical run `51770274248` remains preserved as historical failure evidence only.
- **Proposed Strategic Roadmap Decisions (`PROPOSED — NOT ACCEPTED ADRs`)**: Five immediate proposals (`DEC-PROP-01` next task `P01-C-01`, `DEC-PROP-02` MVP Candidate C, `DEC-PROP-03` Hybrid Multi-Provider Gateway, `DEC-PROP-04` canonical brand `DevGenie`, `DEC-PROP-05` external test DB/sandbox cadence) live strictly in [`docs/PRODUCT_ROADMAP.md`](../../PRODUCT_ROADMAP.md) Section 9 pending explicit owner approval. `ADR-001`–`005` and `ADR-P00-001`–`009` remain unchanged.

---

## Owner Self-Learning & Memory Management Authorization (`2026-12-26` — No Conflicting ADR ID Allocated)

- **Standing Developer Memory Authorization (`OWNER DECIDED`)**: On every task, the agent is explicitly authorized to **read, write, deduplicate, consolidate, archive superseded entries, promote recurring lessons to automated guards, and sync** developer memory across local `docs/brain/pages/Lessons.md` and Notion Cloud Brain (**Lessons & Bug Memory** + **Agent Learning Log** via `scripts/sync-lessons-to-notion.ts`) without requesting per-edit confirmation.
- **Preserved Security & Isolation Boundaries**: `BrainGovernance.sanitizeForBrain()` redaction remains mandatory; API keys, tokens, `.env` values, raw chat transcripts, and PII are never written to `Lessons.md` or Notion; verified history is archived rather than silently deleted; and `ADR-P00-002` / Invariant 17 continues to forbid injecting `docs/brain/`, `.agents/`, `AGENTS.md`, or `SELF_LEARNING_SKILL.md` into user-facing runtime chat prompts or `dist/`.
- **Honest Unavailable Handling**: When `NOTION_PAT` or `db_map.json` is unavailable in an environment, record `NOTION_SYNC_SKIPPED` honestly rather than bypassing sanitization or embedding credentials.

---

## `PRC-02.5` Read-Only `F03` (`A05` / Option A) Qualification Record (`2026-12-28` — No Conflicting ADR ID Allocated)

- **Primary Conclusion**: **`B REQUIRES_ADDITIONAL_DURABLE_STATE`**.
- **Preserved Contract**: Accepted **`R7-05`** remains unchanged and **Option A was NOT implemented**. Zero DB migrations, zero DDL, and zero hidden JSONB tombstones/markers were added.
- **Individual Qualification Answers**:
  - Additional durable state required to solve `A05` completely? **`YES`** (under `R7-05`, deleting `A1` leaves zero durable row to attach `__dgMeta` to, so late Run 1 resurrects `A1` when Run 2 cancels/fails).
  - Physical schema migration strictly required? **`NO`** *(if Master authorizes bounded durable fencing inside existing `sessions.metadata` JSONB; **`YES`** if Master requires a dedicated normalized column/table or index)*.
  - `R7-05` contract change required? **`YES`** *(specifically for Option A / keeping the previous canonical assistant row until Run 2 commits)*.
- **`F02` (`PROD-05`) Safety Decision**: Fixed `pendingSyncRevisionRef` lag on accepted sync responses in `useChatSessions.ts`, and deliberately refused blind auto-retry on `staleIgnored` preference/skill writes because `userPreferences` and `customSkills` lack `updatedAt`/OCC columns (`UserController.ts:1233–1244`).

