# DevGenie — Provider, Model & Tool Capability Matrix (`LFR-09`)

> **Status**: `AUDIT COMPLETE — DOCUMENTATION ONLY`  
> **Date**: `2026-12-25` (`LFR-R1` / `LFR-R1.2` **`ACCEPTED / CLOSED`** @ `a71dfab20efd2dc7e24a7debc6e392f411bfc026` / CI `51833560829`; historical `b213c51d` / CI `51770274248` retained historically)  
> **Evidence Note**: Provider/tool capabilities below are `SOURCE_CONFIRMED` unless explicitly labeled `CI_VERIFIED (mocked)` or `CI_VERIFIED (unit/security)`. DevGenie and Ollama-Ngrok remain independent projects; generic Ollama belongs solely under `P02-A`.  
> **Classification Legend**: `AVAILABLE` · `CONDITIONALLY_AVAILABLE` · `UNSUPPORTED` · `DISABLED_BY_POLICY` · `PLACEHOLDER` · `UNVERIFIED`  
> **Authority**: Companion to [`LEGACY_FEATURE_AUDIT.md`](./LEGACY_FEATURE_AUDIT.md) and [`FEATURE_INVENTORY.md`](../FEATURE_INVENTORY.md) (incl. split `FI-MOD-04a`–`04g` & 100-row checklist cross-reference). Zero placeholder tools are classified as operational.

---

## 1. Server Provider Gateway Matrix (`src/server/services/llmService.ts`)

`src/client/services/providerConfigs.ts:10-25` displays **16** provider configurations in the UI. `src/server/services/llmService.ts:17` allows **4** server-side execution providers (`SUPPORTED_SERVER_PROVIDERS = ['google', 'openai', 'openrouter', 'nvidia']`); all others throw `400 UNSUPPORTED_PROVIDER` fail-closed.

| Provider ID (UI Config) | Server Allowlist | Chat Text | Streaming | System Prompt | Images / PDFs | Native Tools / Tool Deltas | Reasoning Params | `usageMetadata` | AbortSignal | Verification Status | Target Milestone |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `google` (Google Gemini) | **YES** | `AVAILABLE` | `AVAILABLE` | `AVAILABLE` | `UNVERIFIED` (adapter forwards SDK parts) | `AVAILABLE` (SDK path; `AgentIntegrationService` seq. loop) | `AVAILABLE` (`agent.config.ts`) | `CONDITIONALLY_AVAILABLE` | `AVAILABLE` (`attempts: 1`) | `LOCAL_TEST_VERIFIED` + `HISTORICAL_ONLY` prod inference | Preserve / extend `P02-A` |
| `openai` | **YES** | `AVAILABLE` | `AVAILABLE` | `AVAILABLE` | `UNSUPPORTED` (`p.text \|\| ''` only) | `UNSUPPORTED` (omitted in `chat.completions.create`) | `UNSUPPORTED` | `UNSUPPORTED` (dropped) | `AVAILABLE` (`maxRetries: 0`) | `SOURCE_CONFIRMED` / `LOCAL_TEST_VERIFIED` (key validate); live prod `NOT_VERIFIED` | `P02-A` |
| `openrouter` | **YES** | `AVAILABLE` | `AVAILABLE` | `AVAILABLE` | `UNSUPPORTED` (`p.text \|\| ''` only) | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `AVAILABLE` (`maxRetries: 0`) | `PRODUCTION_OBSERVED` (`PR-04` `~recursive/flint-latest:free`); mid-gen cancel `NOT_VERIFIED` | `P02-A` |
| `ollama` *(Owner Decision: generic only)* | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` / `LOCAL_TEST_VERIFIED` (`400`) | **`P02-A`** (generic OpenAI/Ollama adapter; **no** Ollama-Ngrok project coupling) |
| `anthropic` | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` / `LOCAL_TEST_VERIFIED` (`400`) | `P02-A` |
| `xai` (Grok) | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` | `P02-A` |
| `groq` | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` | `P02-A` |
| `mistral` | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` | `P02-A` |
| `deepseek` | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` | `P02-A` |
| `perplexity` | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` | `P02-A` |
| `nvidia` (NVIDIA NIM) | **YES** *(added `ee6ac9a6`)* | `AVAILABLE` | `AVAILABLE` | `AVAILABLE` | `UNSUPPORTED` (`p.text \|\| ''` only) | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `AVAILABLE` (`maxRetries: 0`; upstream cancel `NOT_VERIFIED`) | `PRODUCTION_OBSERVED` (`PR-01`/`02`/`03`/`05` `nemotron-3-nano-omni-30b-a3b-reasoning`); key discovery ≠ full inference entitlement | `P02-A` |
| `together` | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` | `P02-A` |
| `cerebras` | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` | `P02-A` |
| `huggingface` | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` | `P02-A` |
| `github` (GitHub Models) | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` | `P02-A` |
| `custom` | **NO** | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `UNSUPPORTED` | `SOURCE_CONFIRMED` | `P02-A` |

> **Owner Architecture Note (`2026-12-24`)**: DevGenie and Ollama-Ngrok are separate independent projects. Generic Ollama support under `P02-A` covers configurable endpoint/Base URL, optional auth policy, model discovery, streaming, capability-based tool calling, context limits, and safe network validation — **without** any ngrok-specific hardcoding, 9Router dependency, shared DB, or coupled lifecycle.

---

## 2. Auxiliary / Background Model Invocation Policy Audit

| Route / Caller | Trigger | Selected Provider / Model | Credential Selection | Explicit User Intent? | Cancellation | Data Sent | Status | Target Governance |
|---|---|---|---|---|---|---|---|---|
| `POST /api/ai/autocomplete` (`KeyAndAiHelperController.ts:1014`, `useChatSessions.ts:3245`) | `800ms` typing debounce (`draft >= 3` chars) | Hardcoded `google` / `gemini-3.8-flash` | `resolveKeyForAiRequest` (server Google key) | **NO** (automatic background call) | `attachClientDisconnectSignal` | Draft prompt text (`<= 50k` chars) | `AVAILABLE` (cost/quota `UNVERIFIED`) | Governed toggle & policy in `P02-A` |
| `AUTO` routing classifier (`ChatController.ts:360`, `utils.ts:313`) | Ambiguous prompt in `AUTO` mode (`>= 24` chars + tool cue) | `google` classifier | `resolveGoogleApiKey(userId, undefined, 'google')` (**ignores non-Google active provider!**) | **Partial** (`AUTO` selected; cross-provider key surprise) | Bounded `CLASSIFIER_TIMEOUT_MS` (`500–2500ms`) | Clean user prompt | `CONDITIONALLY_AVAILABLE` | Single invocation policy `P02-A` |
| Auto-RAG query (`ChatController.ts:1274`) | Background RAG branch | `google` | `resolveGoogleApiKey(userId, undefined, 'google')` | **NO** (implicit cross-provider lookup) | Request lifecycle | Prompt text | `CONDITIONALLY_AVAILABLE` | `P02-A` / `P05` |
| `POST /api/summarize-memory` (`ChatController.ts:39-54`) | Called only by unused `memoryManager.ts:29` | `google` | `resolveGoogleApiKey(payload.id, undefined, 'google')` | **NO** (caller disconnected) | Request lifecycle | Compressed message logs | `CONDITIONALLY_AVAILABLE` | `P05` |
| `POST /api/ai/enhance-prompt` (`:950`) | User clicks Enhance / `/refine` | `google` | `resolveKeyForAiRequest` | **YES** | `attachClientDisconnectSignal` | Draft prompt | `UNVERIFIED` (live key) | `P02-A` |
| `POST /api/ai/create-skill` (`:1089`) | User clicks AI Generate Skill | `google` | `resolveKeyForAiRequest` | **YES** | `attachClientDisconnectSignal` | Skill description | `UNVERIFIED` (live key) | `P02-A` |
| `POST /api/ai/generate-image` (`:1181`) | User triggers `/image` | `google` | `resolveKeyForAiRequest` | **YES** | `attachClientDisconnectSignal` | Image prompt | `UNVERIFIED` (live key) | `P03-C` |
| `POST /api/ai/generate-video` (`:1277`) | User triggers `/video` | None (returns HTTP `501`) | None | **YES** | N/A | None forwarded | `DISABLED_BY_POLICY` (`VIDEO_GENERATION_DEFERRED`) | `P03-C` / `P04` |

---

## 3. Agent Tool & Execution Capability Matrix

| Tool Name | Registered In | Execution Adapter / Implementation | Reality Status | Auth / Permission | Cancellation | Persistence | Verification | Planned Recovery |
|---|---|---|---|---|---|---|---|---|
| `view_file` / `read_file` | `ExecutionIntegrationService.ts:80-84` | `ToolExecutionAdapter` → `E2BWorkspace` | `DISABLED_BY_POLICY` (`USE_EXECUTION_TOOLS=false`) | Verified owner (`P01-A-02`) | `ActiveCommandRegistry` | Ephemeral E2B | `CI_VERIFIED` (mocked E2B `SEC-02`) | `P01-A-02` live POC / `P04` |
| `create_file` / `edit_file` / `delete_file` | `ExecutionIntegrationService.ts:86-88` | `ToolExecutionAdapter` → `E2BWorkspace` | `DISABLED_BY_POLICY` | Verified owner (`P01-A-02`) | `ActiveCommandRegistry` | Ephemeral E2B | `CI_VERIFIED` (mocked E2B `SEC-02`) | `P04` durable FS |
| `list_dir` | `ExecutionIntegrationService.ts:89` | `ToolExecutionAdapter` → `E2BWorkspace` | `DISABLED_BY_POLICY` | Verified owner | `ActiveCommandRegistry` | Ephemeral E2B | `CI_VERIFIED` (mocked) | `P04` |
| `run_command` / `execute_code` | `ExecutionIntegrationService.ts:76,90` | `ToolExecutionAdapter` → `E2BWorkspace` | `DISABLED_BY_POLICY` | Verified owner (`USE_EXECUTION_TOOLS=false`) | `coordinateTermination()` (`R04`/`R06.1`) | Ephemeral E2B | `CI_VERIFIED` (mocked) | Live E2B POC / `P04` |
| `propose_knowledge` | `ExecutionIntegrationService.ts:75` | `ToolExecutionAdapter` → `KnowledgeStore` | `CONDITIONALLY_AVAILABLE` | Missing strict tenant RLS (`TD-17`/`TD-18`) | N/A | `knowledge_proposals` | `SOURCE_CONFIRMED` | `P01-A-04` / `P05` |
| `read_github_repo` | `ExecutionIntegrationService.ts:77` | `ToolExecutionAdapter` | `UNVERIFIED` (live API) | Public/auth GitHub API | Request abort | Transient | `SOURCE_CONFIRMED` | `P02-B` / `P06` |
| `compile_applet` *(app tool)* | `PlanExecutionService.ts:683-703` | `BaseToolAdapter` stub returning `{ status: 'success' }` | **`PLACEHOLDER`** | None (`permissions: []`) | None | None | `SOURCE_CONFIRMED` (NOT real build) | **`P02-D`** (never confuse with GitHub Actions `npm run build`) |
| `lint_applet` *(app tool)* | `PlanExecutionService.ts:683-703` | `BaseToolAdapter` stub returning `{ status: 'success' }` | **`PLACEHOLDER`** | None (`permissions: []`) | None | None | `SOURCE_CONFIRMED` (NOT real lint) | **`P02-D`** (never confuse with `tsc --noEmit`) |
| `search_web` *(app tool)* | `PlanExecutionService.ts:683-703` | `BaseToolAdapter` stub returning `{ status: 'success' }` | **`PLACEHOLDER`** | None (`permissions: []`) | None | None | `SOURCE_CONFIRMED` (NOT real search) | **`P02-B`** |
| Google Search grounding (`useSearch`) | Client flag → `AgentAdapter.ts:46` | Not wired in `AgentIntegrationService.ts` | **`UNSUPPORTED`** (disconnected) | N/A | N/A | None | `SOURCE_CONFIRMED` | **`P02-B`** |
| `MCPToolProvider` | `src/agent/tool-providers/mcp/MCPToolProvider.ts` | Abstract interface + mock connection only | **`PLACEHOLDER`** | None | Interface only | None | `SOURCE_CONFIRMED` | **`P02-B`** (`@modelcontextprotocol/sdk`) |
| Video generation (`Veo`) | `POST /api/ai/generate-video` | Intentional HTTP `501` response | `DISABLED_BY_POLICY` | Authenticated caller | N/A | None | `SOURCE_CONFIRMED` | `P03-C` / `P04` |
| Local host execution / Judge0 | Removed in `P01-A-02` | Permanently rejected (`ADR-P00-003`) | `UNSUPPORTED` (banned) | N/A | N/A | None | `CI_VERIFIED` (`SEC-02`) | **Permanently rejected** |

> **False-Success Warning (`AgentIntegrationService.ts:1331-1350`)**: Even real registered tools currently emit `AGENT_TOOL_SUCCESS`, `workspace_file_changed`, and `tool_activity.success: true` whenever the adapter returns an object without throwing. Tracked for fix in `P02-D`.
