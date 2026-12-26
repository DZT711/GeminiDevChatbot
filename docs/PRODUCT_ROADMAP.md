# DevGenie — Strategic Product Roadmap & Architecture Reconciliation

> **Status**: **`PROPOSED — PENDING OWNER APPROVAL`** *(Documentation-only reconciliation; zero new product features, migrations, SDK installs, or paused milestones are authorized by this document.)*  
> **Last Updated**: `2026-12-25`  
> **Accepted Closure Baseline**: `LFR-R1` / `LFR-R1.2` **`ACCEPTED / CLOSED`** at commit `a71dfab20efd2dc7e24a7debc6e392f411bfc026` — Hosted CI [`51833560829`](https://github.com/DZT711/GeminiDevChatbot/actions/runs/51833560829) (`SUCCESS`), Independent Scanner Matrix `20/20 PASS`, Production Smoke Test `12/13 PASS — PASS WITH MINOR FINDINGS` *(owner-supplied independent evidence; local snapshot has `HAS_DOT_GIT=false`)*.  
> **Canonical Companions**: [`IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md) · [`brain/CURRENT_CONTEXT.md`](./brain/CURRENT_CONTEXT.md) · [`TECHNICAL_DEBT.md`](./TECHNICAL_DEBT.md) · [`FEATURE_RECOVERY_PLAN.md`](./FEATURE_RECOVERY_PLAN.md) · [`TOOL_CAPABILITY_MATRIX.md`](./TOOL_CAPABILITY_MATRIX.md) · [`LEGACY_ROADMAP_RECONCILIATION.md`](./LEGACY_ROADMAP_RECONCILIATION.md)

> **Evidence Rule**: Claims distinguish **`SOURCE_CONFIRMED`** (inspected directly in workspace source), **`OWNER_SUPPLIED_CI`** (independent hosted CI / scanner / production smoke results tied to `a71dfab2`), **`PROPOSED`** (pending owner approval), and **`UNVERIFIED`** (blocked without live credentials/DB/E2B). Pricing, free tiers, and model quotas are intentionally **not** fabricated.

---

## 1. Strategic Direction Anchor

DevGenie evolves toward a **Universal Personal Cloud AI Agent** — **personal-first, public-ready, cloud-first, chat-first, and model-agnostic** (`ADR-P00-001`–`009`). Core architectural boundaries remain intact:

- `src/agent/` stays vendor-free (`ADR-001`).
- Developer Brain (`docs/brain/`, `.agents/`, `AGENTS.md`, Notion) stays strictly isolated from user runtime memory (`ADR-P00-002`, Invariant 17).
- DevGenie and **Ollama-Ngrok** remain completely independent projects (`OWNER DECIDED 2026-12-24`); generic Ollama provider support belongs strictly under **`P02-A`**.
- `USE_EXECUTION_TOOLS=false` and `SANDBOX_PROVIDER=e2b` remain unchanged until authorized live POC verification.

---

## 2. Current Architecture Assessment (`C05` — Source-Grounded)

| Subsystem / Layer | Verified Source Anchors | Current Reality | Strategic Fit | Classification | Target Milestone |
|---|---|---|---|---|---|
| **Agent Core (`src/agent/`, 29 subdirs)** | `src/agent/workspace/SandboxContract.ts`, `AgentRuntime`, `ExecutionPipeline`, `Planner`, `PromotionService` | `SOURCE_CONFIRMED` vendor-free core (`0` SDK/host FS imports); `M01–M06` abstractions intact | Strong reusable foundation for multi-provider cloud agent | **`KEEP`** | Preserve across `P01–P12` |
| **Chat Reliability, Streaming & Sync (Batch A `R09–R7.5`)** | `src/shared/streamingProtocol.ts`, `src/client/services/chatGenerationCoordinator.ts`, `src/server/controllers/UserController.ts` | `OWNER_SUPPLIED_CI` (`71` mocked PW, `28` real-PG PW, `DBR7-03` `25x`, `LFR-R1.2` CI `51833560829`); in-memory revision map backed by PG row/upsert guards | Solid base, but `PUT /api/user/state` still needs durable resource-scoped schema & OCC | **`ADAPT`** | `P01-B-01` / `P01-B-02` / `P02-C` |
| **Cloud Sandbox Interface & E2B Adapter** | `src/agent/workspace/SandboxContract.ts`, `src/server/config/sandboxConfig.ts`, `E2BWorkspace.ts` | `SOURCE_CONFIRMED` fail-closed (`USE_EXECUTION_TOOLS=false`), host RCE/Judge0 removed, mocked `SEC-02` verified; live E2B unverified (`E2B_API_KEY` absent) | Correct isolation architecture; compute provider stays swappable POC | **`KEEP`** *(interface)* / **`INVESTIGATE`** *(live E2B POC)* | `P01-A-02` (accepted) → `P04` live POC |
| **Server LLM Gateway (`llmService.ts`)** | `src/server/services/llmService.ts:17`, `src/client/services/providerConfigs.ts:9-26` | `SOURCE_CONFIRMED` **16 UI provider configs vs 4 server adapters** (`google`, `openai`, `openrouter`, `nvidia` — added in `ee6ac9a6`; prior `a71dfab2` had 3); OpenAI-compatible adapters strip non-text parts and omit tools, reasoning, and `usageMetadata` | Blocks true multi-provider agent direction and confuses users selecting unsupported providers | **`ADAPT`** *(gateway)* / **`REPLACE CANDIDATE`** *(ad-hoc per-route calls)* | **`P02-A`** / `P02-D` |
| **Auxiliary LLM Calls & Context Budgeting** | `KeyAndAiHelperController.ts`, `ChatController.ts`, `ContextBuilderAdapter.ts`, `memoryManager.ts` | `SOURCE_CONFIRMED` `800ms` autocomplete (`gemini-3.8-flash`), Google-key `AUTO` classifier/auto-RAG, `chars/4` + hardcoded `1048576`/`8192`, unbudgeted history, unused `manageSessionMemory()` | Violates provider-agnostic & cost-transparent principles | **`ADAPT`** | **`P02-A`** → `P05` |
| **Developer Brain Runtime Wiring** | `src/server/services/agentIntegration/AgentFeatureFlags.ts:12`, `src/server/services/experience/DurableExperienceStore.ts:31-39` | `SOURCE_CONFIRMED` `USE_NOTION_BRAIN_LEARNING: true`; `DurableExperienceStore.append()` catches DB errors and returns synthetic `{ id, timestamp, ...event }` | **Critical Invariant 17 & truthful-persistence defect** | **`RETIRE CANDIDATE`** *(runtime Notion wiring)* / **`ADAPT`** *(fail-closed store)* | **`P01-A-05`** |
| **Client Rendering & Preview (`CodePreview`, `mathUtils`)** | `CodePreview.tsx:262,275-282,317`, `mathUtils.ts:10` | `SOURCE_CONFIRMED` SVG `dangerouslySetInnerHTML`, Mermaid non-strict, KaTeX `trust: true`, `allow-same-origin allow-scripts` iframe (`TD-12`) | **Critical client XSS exposure** incompatible with untrusted agent output | **`ADAPT`** *(immediate containment)* → **`REPLACE CANDIDATE`** *(Shiki/ContentBlock renderer)* | **`P01-C-01`** → `P03-B` |
| **Auth, Route Guard, Crypto & DB Lifecycle** | `ProtectedRoute.tsx:21-28`, `AuthController.ts`, `db/index.ts`, `run-sql-migration.ts`, 8 `db/*.ts` TLS files | `SOURCE_CONFIRMED` `ProtectedRoute` fails open on non-`ApiError`; missing OAuth `state`/PKCE; startup DDL + destructive drops; 8 files `rejectUnauthorized: false`; shared guest UUID `00000000-...` | Blocks safe public/multi-tenant operation and real OAuth connectors | **`ADAPT`** *(hardening)* / **`RETIRE CANDIDATE`** *(guest UUID fallback & startup DDL)* | **`P01-A-06`** / **`P01-A-03`** / **`P01-A-04`** |
| **Frontend Shell & Disconnected Prop-Bag** | `DevEngine.tsx:1261-1345`, `ChatWindow.tsx`, `Sidebar.tsx`, `SettingsModal.tsx:410-428` | `SOURCE_CONFIRMED` no-op/global props (Skills Lab, Knowledge edit/delete, `onDrop`, `handleKeyDown`), silent `!res.ok` profile save, no sidebar search, `~1,036 KB` gz startup bundle (`TD-15`) | High regression surface & IDE-first clutter vs chat-first target | **`ADAPT`** *(modularize & rewire)* → **`REPLACE CANDIDATE`** *(Chat-First shell)* | `P01-C-02..04` → `P03-A` |
| **Agent Tools, Grounding & MCP** | `PlanExecutionService.ts:682-703`, `AgentIntegrationService.ts:1331-1350`, `AgentAdapter.ts:45-46`, `MCPToolProvider.ts` | `SOURCE_CONFIRMED` `compile_applet`/`lint_applet`/`search_web` are stubs returning success; `activeSkillIds` & `useSearch` unread; MCP uses mock connection; unconditional tool-success logging | Incompatible with reliable cloud agent execution | **`REPLACE CANDIDATE`** *(stubs/mocks)* / **`ADAPT`** *(outcome classifier & MCP SDK)* | **`P02-B`** / **`P02-D`** |
| **Control Plane & Hosting (`vercel.json`)** | `vercel.json:1-20` (`api/index.js` serverless rewrite + static `dist/`) | `SOURCE_CONFIRMED` request-bound serverless API + static SPA | Ideal low-cost MVP control plane; **cannot** run indefinite background tasks | **`KEEP`** *(control plane)* / **`DEFER`** *(durable worker fleet)* | `P04` (`pgmq` + worker) |
| **Marketing Landing Page (`Landing.tsx`)** | `src/client/pages/Landing.tsx:59,86-93,100,285,303-304` | `OWNER_SUPPLIED_CI` prod smoke `12/13`: broken Wikimedia Gemini logo (`PROD-01`), mixed branding (`PROD-02`), `"#"` social links (`PROD-03`), Python library examples (`PROD-04`) | Low-severity polish & product alignment drift; non-blocking | **`ADAPT`** | `[PROVISIONAL]` Polish batch (e.g. `P03-A` or standalone low-risk docs/UI cleanup) |
| **Video Generation (`/api/ai/generate-video`)** | `KeyAndAiHelperController.ts:1277` | `SOURCE_CONFIRMED` intentional HTTP `501 VIDEO_GENERATION_DEFERRED` | Out of core MVP scope | **`DEFER`** | `P03-C` / `P04`+ |
| **External Agent Gateway / Multi-Agent / Agent OS / Fine-Tuning** | Not implemented (`M17`, `M10`, `M19`, `M20`) | No runtime code exists | Distracts from core personal MVP reliability | **`DEFER`** | Tentative `P09`–`P12` |
| **Engineering Skill Hygiene & Portability Tooling** | `scripts/bootstrap-skills.mjs`, `verify-skill-registry.mjs`, `verify-portability.mjs`, `verify-build-security.mjs` | `OWNER_SUPPLIED_CI` `LFR-R1.2` CI `51833560829` `SUCCESS`, scanner `20/20 PASS` | Strong export/security guardrail for AI Studio snapshots | **`KEEP`** | Ongoing mandatory gate |

---

## 3. Milestone Reconciliation Table (`C06`)

| Milestone / Workstream | Canonical Status | Evidence / Authority | Strategic Action (Proposed) |
|---|---|---|---|
| **`P00`** (Architecture & Legacy Reconciliation) | **`APPROVED & COMPLETE`** (`2026-12-16`) | `ADR-P00-001`–`009`, `56` `LEG-*` IDs (`7a35938`) | Retain intact |
| **`P01-A-01`** (Client Secrets & Build Sanitization) | **`ACCEPTED / CLOSED`** (`2026-12-17`) | Commit `d0a43874` / CI `49842962887` | Retain intact |
| **`P01-A-02`** (Fail-Closed Cloud Sandbox Isolation) | **`ACCEPTED / CLOSED`** (`2026-12-18`) | Commit `0a7d1686` / CI `50281544767` | Retain intact; live E2B POC deferred until key ready |
| **Post-`P01-A-02` Batch A (`R09`–`R7.5`)** | **`MERGED / CI-VERIFIED BASELINE`** | Prior CI `51577176699` + current `51833560829` (`SUCCESS`) | Preserve all Batch A reliability & cancellation invariants |
| **`LFR-01`–`LFR-10`** (Legacy Feature Audit) | **`DOCUMENTATION COMPLETE`** (`2026-12-24`) | `docs/LEGACY_FEATURE_AUDIT.md`, `FEATURE_INVENTORY.md` | Retain as recovery source of truth |
| **`LFR-R1` / `LFR-R1.1` / `LFR-R1.2`** (CI Export Hygiene & Traceability) | **`ACCEPTED / CLOSED`** (`2026-12-25`) | `a71dfab2` / CI `51833560829` / Scanner `20/20` (`R1.1` superseded) | Closed; maintain `verify:portability` operational check |
| **`P01-C-01`** (Client XSS Containment — `REC-01`) | **`PAUSED`** *(Pending Owner Auth)* | `TD-12` confirmed in `CodePreview.tsx` / `mathUtils.ts` | **`NOW`** — Recommended #1 containment batch (after `find-skills` check) |
| **`P01-A-05`** (Dev Brain Isolation — `REC-02`) | **`PAUSED`** *(Pending Owner Auth)* | `TD-10`, `AgentFeatureFlags.ts:12`, `DurableExperienceStore.ts:31-39` | **`NOW`** — Recommended #2 containment batch |
| **`P01-A-06`** (Non-Destructive DB Boot & TLS — `REC-03`) | **`PAUSED`** *(Pending Owner Auth)* | `TD-17`, `TD-19` (`8` `db/*.ts` files) | **`NOW`** — Containment #3 |
| **`P01-A-03`** (JWT/RBAC, `ProtectedRoute`, OAuth/SSRF — `REC-04`) | **`PAUSED`** *(Pending Owner Auth)* | `TD-09`, `ProtectedRoute.tsx:21-28` | **`NOW`** — Containment #4 |
| **`P01-A-04`** (AES-GCM, Guest UUID Removal, RLS — `REC-05`) | **`PAUSED`** *(Pending Owner Auth)* | `TD-09`, `TD-18` (requires test PG) | **`NOW`** — Containment #5 |
| **`P01-B-01` & `P01-B-02`** (Durable Persistence, OCC, Dual-Cursor SSE) | **`PAUSED`** *(Blueprint in `IMPLEMENTATION_PLAN.md` §38)* | `TD-01`, `TD-02`, `TD-13`, `TD-20` | **`NEXT`** — Foundation after containment |
| **`P01-C-02` / `P01-C-03` / `P01-C-04`** (`apiClient`, Rewired UI, `<= 400 KB` gz) | **`PAUSED`** *(Pending `find-skills` Gate)* | `TD-14`, `TD-15`, `REC-06`–`08` | **`NEXT`** — Coordinated with `P01-B` |
| **Batch B (`R57`, `R59`, `R60`)** | **`DEFERRED / PAUSED`** | Prior owner deferral | Keep paused; fold only overlapping items cleanly when authorized |
| **`P02-A` / `P02-B` / `P02-C` / `P02-D`** (Gateway, Generic Ollama, Tools/MCP, Stream v1, Verify) | **`PAUSED`** | `TD-04`, `TD-06`, `TD-16`, `REC-09`–`13` | **`NEXT`** — Core engine for first MVP vertical slice |
| **`P03-A` / `P03-B` / `P03-C`** (Chat-First Shell, ContentBlock, Artifacts & Diagnostics) | **`PAUSED`** *(Prototype Gate Active for `P03-A`)* | `REC-14`, `PROD-01`–`04` candidate | **`LATER`** — After `P02` & owner-reviewed prototype |
| **`P04`–`P08`** (Durable `pgmq` + Persistent WS, Hybrid RAG/CAG/KAG/Critic, Browser/Connectors, Automation, Eval/Public Scale) | **`PAUSED`** | `IMPLEMENTATION_PLAN.md` §§9, 14 | **`LATER`** — Sequenced by MVP demand & live infra |
| **`P09`–`P12`** (External Gateway, Multi-Agent, Agent OS, Research/FT) | **`TENTATIVE / DEFERRED`** | Approved strictly as long-term horizon | **`DEFERRED`** — No immediate commitment |
| **Legacy Recovery (`REC-01`–`REC-16`)** | **`PROPOSED`** | `docs/FEATURE_RECOVERY_PLAN.md` | Absorbed into `P01-C-01` → `P05` (no parallel track) |
| **Deferred Product Items (`/video` `501`, Full Computer Use, `PROD-01`–`04`)** | **`DEFERRED / LOW`** | `REC-16`, `DEF-01`, `docs/TECHNICAL_DEBT.md` | Revisit only when explicitly prioritized |

---

## 4. Workspace Strategy Reconciliation (`C07`)

DevGenie must explicitly separate **two distinct concepts** that are often conflated:
1. **User-Facing Workspace UI** (`WorkspaceTab`, `CodeEditor`, `WorkspaceTerminal`) — an IDE-oriented presentation layer.
2. **Internal Ephemeral Execution Environment** (`SandboxContract`, `E2BWorkspace`, `resolveSandboxConfig`) — a headless, fail-closed cloud compute backend invoked by agent tools when tasks genuinely require shell/FS/Python execution.

| Option | Summary | Pros | Cons / Risks | Fit w/ `ADR-P00-001` & Direction |
|---|---|---|---|---|
| **Option A — IDE-First Workspace Primary** | Keep full IDE tabs/editor/terminal as primary navigation | Familiar to coding-only users | Clutters non-coding tasks, keeps `~1 MB` gz eager bundle (`TD-15`), contradicts chat-first product transition | **Conflicts** with `ADR-P00-001` |
| **Option B — Chat-First Shell + Headless Sandbox + Lazy Inspector Drawer *(Recommended)*** | Primary surface is universal chat; coding/FS/terminal tools stay internal behind `SandboxContract` and open on demand in a lazy Inspector Drawer (`HIDE` by default); persistent FS/Git snapshots deferred to `P04` | Preserves `M01–M06` investments, reduces initial bundle dramatically, supports general & coding workflows cleanly, decouples compute sandbox lifecycle from UI | Requires `P03-A` prototype gate & `P01-C-04` lazy splitting before full UX payoff | **Strongest fit** — aligns with `ADR-P00-001`, `ADR-P00-003`, `ADR-P00-007` |
| **Option C — Remove Workspace & Sandbox Completely** | Delete `WorkspaceTab`, `E2BWorkspace`, and FS/shell tool adapters | Smallest codebase & attack surface | Discards accepted `P01-A-02` isolation work & blocks coding/Python document/data artifact workflows (`P03-C`, `P04`) | **Too narrow** for Universal Cloud AI Agent |

**Proposed Recommendation**: **Option B**. Keep `USE_EXECUTION_TOOLS=false` during security containment and MVP read-only workflows; activate ephemeral compute only after live `E2B_API_KEY` POC verification (or alternative provider behind `SandboxContract`).

---

## 5. Multi-Provider Strategy Assessment (`C08`)

**Current Baseline (`SOURCE_CONFIRMED`)**: `providerConfigs.ts` lists **16** UI providers, while `llmService.ts:17` allowlists **4** (`google`, `openai`, `openrouter`, `nvidia` — historically `3` at `a71dfab2`), and OpenAI-compatible adapters currently drop non-text parts, tools, reasoning params, and `usageMetadata`.

| Strategy | Trade-offs | Recommendation |
|---|---|---|
| **1. OpenAI-Compatible Only** | Lowest maintenance; misses native Gemini features (grounding, multimodal schemas, thought signatures) & native Anthropic prompt caching/blocks | Insufficient alone |
| **2. All Native Vendor SDKs** | Full feature fidelity; heavy server bundle, high maintenance churn across 16 vendors, duplicated retry/error logic | Over-engineered for personal-first MVP |
| **3. Hybrid Gateway *(Recommended)*** | **Native SDK** for primary high-leverage ecosystems (existing `@google/genai`, optional Anthropic native later) + **one capability-tested OpenAI-compatible adapter** covering OpenAI, OpenRouter, Groq, DeepSeek, Mistral, Nvidia, Together, Cerebras, generic **Ollama**, and Custom endpoints — all behind one `ModelGateway` contract with strict `RetryBudgetGovernor` & normalized error/usage events | **Best balance** of fidelity, simplicity, and provider freedom |
| **4. Local/Self-Hosted Endpoints (Generic Ollama)** | Supported strictly as a standard configurable OpenAI-compatible/Ollama endpoint under **`P02-A`** (base URL validation / SSRF allowlist, optional auth, model discovery, streaming). **Zero** coupling to Ollama-Ngrok, 9Router, or ngrok hardcoding | Part of Hybrid Gateway (`P02-A`) |

**Conceptual Capability-Driven Routing Roles** *(vendor/model-agnostic; zero hardcoded prices or fabricated quotas)*:
- **`fast_chat`**: Low-latency conversational & simple Q&A turns.
- **`reasoning_plan`**: Complex synthesis, multi-step planning, and critique.
- **`tool_coding`**: Verified structured tool-calling & code generation.
- **`vision_multimodal`**: Verified image/PDF input handling (never silently drop attachments).
- **`economy_fallback`**: Eligible strictly within the user's authorized provider/key policy (`strict_free_only` default on non-Hybrid fallback per `R42`/`R46`/`R47`).

**Capability Rules**: Drive the UI selector exclusively from verified server adapter capability flags (hide or clearly badge unsupported providers rather than exposing broken choices); never assume Paid/BYOK equals Zero Data Retention (`ADR-P00-005`).

---

## 6. Cloud Agent Execution Strategy (`C09`)

**Current Hosting Reality (`SOURCE_CONFIRMED`)**: `vercel.json` routes `/api/*` to serverless `api/index.js` and static files to `dist/`. Serverless invocations are **request-bound and ephemeral** — they cannot reliably host indefinite agent loops, browser sessions, or background schedulers.

| Execution Concern | Minimal Personal MVP (`P01`–`P03`) | Public / Long-Running Scale (`P04`–`P08`) |
|---|---|---|
| **Request Lifecycle** | Streaming SSE within bounded request timeout; truthful `INTERRUPTED`/`STOPPED` finality & manual retry | Durable job row + `pgmq` queue + leased worker process decoupled from HTTP/SSE connection |
| **State & Recovery** | Postgres sessions/messages + durable `users.state_revision` / `chat_runs` (`P01-B-01`) | Dual-cursor `agent_events` replay + transactional checkpoints & side-effect idempotency ledger (`P04`) |
| **Compute Sandbox** | Off by default (`USE_EXECUTION_TOOLS=false`); optional ephemeral E2B POC for Python/shell | Persistent workspace FS/snapshots/Git separated from ephemeral sandbox compute (`P04`) |
| **Budgets & Approvals** | `RetryBudgetGovernor` (max 1 retry), explicit user-clicked tool/aux actions, strict `effectiveOutputBudget` clamping | Per-user spend/token/rate caps, inline approval pause/resume, escalation & emergency stop (`P04`/`P07`) |
| **Hosting Cost Posture** | Stay on free/low-cost serverless control plane + managed Postgres until task duration demands a worker | Add dedicated lightweight worker **only** when durable async jobs justify ongoing compute |

---

## 7. First End-to-End MVP Workflow Comparison (`C10`)

Comparing three concrete candidates for the **first** real end-to-end Universal Cloud AI Agent vertical slice (after `P01` containment and `P02` core gateway/tools):

| Dimension | Candidate A — GitHub Repo Analysis & Issue Resolution | Candidate B — Google Drive Doc Analysis & Artifact Gen | Candidate C — Cited Web Research & Structured Report |
|---|---|---|---|
| **User Value** | High for developers; lower for non-coding personal workflows | High for personal knowledge workers | **High & universal** across coding, research, and daily work |
| **Existing Code Reuse** | `read_github_repo` exists; OAuth exists (lacks `state`/PKCE) | **Low** — no Google Drive OAuth connector or Picker exists yet | `useSearch` UI toggle exists; `search_web` stub ready to replace; Markdown/Mermaid/export preview exists |
| **Permission & Security Risk** | **Medium–High** (repo write tokens, prompt injection via issues/code, PR side effects) | **Medium** (broad Drive OAuth scopes, sensitive personal files) | **Low** (read-only search/fetch + SSRF guard + sanitized report rendering) |
| **External Dependencies** | GitHub OAuth hardening (`P01-A-03`), GitHub scopes, sandbox/PR rules | Google Cloud Drive OAuth consent & connector vault (`P06`) | Search provider key **or** Gemini Search grounding + URL fetch SSRF guard (`P02-B`) |
| **Serverless Compatibility** | Good for read-only analysis; risky for full clone/test/PR loops without `P04` | Moderate (file downloads/binary parsing need Storage/sandbox) | **Excellent** (fits bounded SSE request timeout cleanly) |
| **Verifiable Demoability** | Requires real test repo + token | Requires real Drive folder + OAuth consent | **Easy to verify** end-to-end with deterministic sources, clickable citations, and downloadable Markdown report |

### Recommended First Vertical Slice *(Proposed — Pending Owner Approval)*
**Candidate C — Cited Web Research & Structured Report** (read-only, chat-first, universal utility, lowest security/OAuth risk, full Vercel serverless compatibility).

Proposed small verifiable increments:
1. **`MVP-C1` (`P02-A` prereq)**: Unified capability-aware model request + adaptive output budget + honest `usageMetadata`.
2. **`MVP-C2` (`P02-B`)**: Replace stubbed `search_web` and wire `useSearch` / SSRF-safe `web_fetch` returning structured citation records (`title`, `url`, `snippet`, `fetchedAt`).
3. **`MVP-C3` (`P02-D`)**: Enforce truthful tool error classification (never emit `AGENT_TOOL_SUCCESS` on error objects) + citation integrity check (every cited URL comes from actual fetched tool output).
4. **`MVP-C4` (`P03-B`/`C` minimal slice)**: Render inline source cards + downloadable structured Markdown report artifact inside safe sanitized preview (post-`P01-C-01`).

*(Natural **second** vertical slice once `P01-A-03` OAuth PKCE/state & `P04` persistent workspace land: read-only **Candidate A** GitHub repository analysis, followed by write actions under explicit inline approvals.)*

---

## 8. Proposed Roadmap (`C11` — `PROPOSED / PENDING OWNER APPROVAL`)

> *Existing canonical milestone IDs are reused wherever applicable. Any item outside the existing ID scheme is explicitly marked `[PROVISIONAL]`.*

| Horizon | Milestone / Item ID | Description | Gate / Dependency |
|---|---|---|---|
| **`NOW`** *(Security & Integrity Containment)* | **`P01-C-01`** (`REC-01`) | Client XSS containment (`CodePreview.tsx`, `mathUtils.ts`, `dompurify`, Mermaid `strict`, KaTeX `trust: false`, opaque iframe) | Owner auth + `find-skills` discovery check before `P01-C` |
| **`NOW`** | **`P01-A-05`** (`REC-02`) | Set `USE_NOTION_BRAIN_LEARNING=false`; make `DurableExperienceStore.append()` fail-closed; leave 186 historical rows untouched | Owner auth |
| **`NOW`** | **`P01-A-06`** (`REC-03`) | Read-only boot schema readiness check + CA-verified Postgres TLS across 8 `db/*.ts` files | Owner auth + test PG for verify |
| **`NOW`** | **`P01-A-03`** (`REC-04`) | Centralized JWT/RBAC, fail-closed `ProtectedRoute`, SSRF guard, OAuth `state`/PKCE | Owner auth |
| **`NOW`** | **`P01-A-04`** (`REC-05`) | AES-256-GCM migration (read-only legacy fallback), remove guest UUID `00000000-...`, strict non-superuser RLS | `P01-A-03` + test PG |
| **`NEXT`** *(Foundation & First MVP Engine)* | **`P01-B-01` / `P01-B-02`** | Durable canonical persistence, OCC, `chat_runs`, `messages.metadata`, dual-cursor `agent_events`, remove static logs | `P01-A-04` + test PG |
| **`NEXT`** | **`P01-C-02` / `P01-C-03` / `P01-C-04`** | Unified `apiClient`, rewire `DevEngine` prop-bag disconnects (`REC-06`–`08`), lazy splits `<= 400 KB` gz | `P01-C` skill gate + `P01-B-01` |
| **`NEXT`** | **`P02-A`** (`REC-10`, `REC-11`) | Hybrid Model Gateway, capability registry, generic Ollama adapter (independent of Ollama-Ngrok), governed auxiliary calls, model-aware context budget | `P01` completion gate |
| **`NEXT`** | **`P02-B` / `P02-C` / `P02-D`** (`REC-09`, `12`, `13`) | Real `web_search`/`web_fetch` + `useSearch`, `activeSkillIds`, official `@modelcontextprotocol/sdk`, `BaseStreamEvent v1`, truthful tool outcomes & Provider Contract Suite (**enables Candidate C MVP!**) | `P02-A` |
| **`LATER`** *(UX & Durable Cloud Scale)* | **`P03-A` / `P03-B` / `P03-C`** (`REC-14`) | Chat-First shell + lazy Inspector Drawer, Sidebar search, typed `ContentBlock` + Shiki worker, Python sandbox docs, signed artifacts, diagnostics | **Owner-reviewed interactive prototype gate** + WCAG AA |
| **`LATER`** | **`[PROVISIONAL]` Landing Polish (`PROD-01`–`04`)** | Fix broken Gemini API logo (`PROD-01`), unify brand name (`PROD-02`), replace `"#"` social links (`PROD-03`), align Python usage snippet (`PROD-04`) | Owner decision on canonical brand name |
| **`LATER`** | **`P04` – `P08`** | `pgmq` durable jobs & persistent workspace/Git + live E2B POC (`P04`); Hybrid RAG/CAG/KAG, safe compaction & Critic (`P05`); OAuth connectors & managed Playwright (`P06`); scheduled agents (`P07`); Eval/Observability & public scale (`P08`) | Respective milestone gates & live infra |
| **`DEFERRED`** *(Long-Term / Explicit Opt-In)* | **`P09`–`P12`**, Batch B (`R57`/`R59`/`R60`), `REC-16` (`/video` `501`), `DEF-01` (Full Computer Use) | External Agent Gateway, Multi-Agent, Agent OS, Research/Fine-Tuning POCs, video generation, OS desktop control | Explicit future owner authorization |
| **`OWNER DECISION REQUIRED`** | **See Section 9 (`DEC-PROP-01`–`05`)** | Next immediate task auth, workspace Option B confirmation, MVP Candidate C confirmation, canonical public brand name, live Postgres/key testing schedule | Immediate owner review |

---

## 9. Compact Decision Register — Top 5 Immediate Owner Decisions (`C12`)

*(All entries below are **PROPOSED DECISIONS — NOT ACCEPTED ADRs**. Formal ADRs are recorded only after explicit owner approval.)*

| Proposal ID | Decision Needed | Recommended Option | Impact if Deferred |
|---|---|---|---|
| **`DEC-PROP-01`** | Authorize the single next implementation batch after `LFR-R1` closure | **`P01-C-01`** (client XSS containment, `TD-12`) preceded by the mandatory `find-skills` check — followed next by `P01-A-05` (`TD-10`) | Critical client XSS & runtime Notion Brain exposure remain live |
| **`DEC-PROP-02`** | Confirm strategic **first MVP vertical slice** (`C10`) | **Candidate C** — Cited Web Research & Structured Report (read-only, serverless-safe, lowest risk) | Prevents premature Drive/GitHub connector sprawl before `P02` |
| **`DEC-PROP-03`** | Confirm **Hybrid Multi-Provider Gateway** & UI capability gating (`C08`) | Native Google SDK + unified OpenAI-compatible adapter (incl. generic Ollama, zero Ollama-Ngrok coupling); hide/badge unimplemented providers | Leaves 12 of 16 UI provider configs failing `400 UNSUPPORTED_PROVIDER` |
| **`DEC-PROP-04`** | Confirm **canonical public product brand name** (`PROD-02`, `PROD-04`) | Standardize on **`DevGenie`** across `Landing.tsx`, metadata, and docs; replace Python library snippet or label clearly | Minor user-facing confusion remains on production landing page |
| **`DEC-PROP-05`** | Confirm **external test infrastructure cadence** (`P01-A-04` / `P01-B` / `P02` / `P04`) | Keep `DATABASE_URL` test PG in hosted CI + designate non-superuser RLS test role; defer live E2B POC until `P04` or key provisioning | Blocks RLS verification (`P01-A-04`) and live sandbox verification |

---

## 10. Production Smoke Baseline Reference (`a71dfab2` — Non-Blocking Findings)

Recorded from owner-supplied production smoke test on deployed SHA `a71dfab20efd2dc7e24a7debc6e392f411bfc026` (`READY`, `https://gemini-dev-chatbot.vercel.app`): **`12/13 PASS — PASS WITH MINOR FINDINGS`**, zero application console errors. Full row-by-row `PS01`–`PS13` table and unverified production scenarios are preserved in [`brain/pages/Project State.md`](./brain/pages/Project%20State.md); non-blocking findings **`PROD-01`** (broken Gemini API logo), **`PROD-02`** (mixed `DevEngine`/`GeminiDevChatbot`/`DevGenie AI` branding), **`PROD-03`** (`"#"` social links), and **`PROD-04`** (Python library snippet alignment) are tracked in [`TECHNICAL_DEBT.md`](./TECHNICAL_DEBT.md). None are attributed to `LFR-R1` without causal evidence.
