# DevGenie Emergency Corrections R4 (`BATCH_A_CORRECTIONS_R4.md`)

**Status**: IMPLEMENTED LOCALLY — INDEPENDENT SOURCE REVIEW, HOSTED CI, POSTGRESQL VERIFICATION AND PRODUCTION PERFORMANCE RETEST PENDING.  
**Do NOT self-accept.** `P01-A-03` and Batch B remain paused until explicit owner authorization.

---

## 1. Provenance Distinction
- **Last independently observed GitHub & Vercel baseline**: `d3d3aefdcd69dedade9ca3dc4dfdb7bab4ebf4d8`
- **Local AI Studio workspace** (`HAS_DOT_GIT=false`): contains previously implemented local Batch A R3 (`R3-01`–`R3-07`), the masked-key/execution-owner/`excluded.api_key_value` hotfixes, and these **Emergency Corrections R4** (`R4-01`–`R4-11`). No Git commits, pushes, deployments, external Notion writes, or production DB connections were performed.

---

## 2. Implemented Corrections (`R4-01`–`R4-11`)

| ID | Summary | Primary Files |
|---|---|---|
| **R4-01** | Explicit model fidelity: removed silent family/generation rewriting (`gemini-2.5-flash` / `gemini-2.0-flash` / `gemini-2.5-pro`) in `sanitizeModel()` and `normalizeConfigModel()`; fallback candidates only appended for `hybrid` or explicit `allowFallback: true`. | `src/agent/agent.config.ts`, `src/server/services/agentIntegration/AgentIntegrationService.ts` |
| **R4-02 / R4-03** | Deterministic EN+VI local-first intent router (`routeIntentLocally`) eliminating remote LLM classifier calls for greetings, arithmetic, explanations, translation, summarization, ordinary code Q&A, slash overrides, and explicit KB/repo/sandbox cues. Bounded remote timeout (`CLASSIFIER_TIMEOUT_MS`, default `1200ms`, clamped `500–2500ms`) only for genuinely ambiguous `AUTO`-mode prompts, with zero classifier fallback chain and zero credential invalidation. | `src/server/services/routing/intentRouter.ts`, `src/server/controllers/utils.ts`, `src/server/controllers/ChatController.ts` |
| **R4-04** | Tool-capable execution modes (`FAST`, `AUTO`, `DEEP`), defaulting to `FAST` and persisted in user-scoped `localStorage` (avoiding unapproved DB migrations). Approved tools remain enabled in `FAST` mode while default thinking overhead is minimized (`MINIMAL` on 3.x Flash/Lite, `LOW` on 3.x Pro, `thinkingBudget: 0` on 2.5 Flash/Lite). | `src/shared/executionModes.ts`, `src/agent/agent.config.ts`, `src/client/pages/DevEngine.tsx`, `src/client/components/ChatWindow.tsx` |
| **R4-05** | 17-category `classifyProviderError()` taxonomy (`PROVIDER_RATE_LIMITED`, `PROVIDER_OVERLOADED`, `MODEL_UNAVAILABLE`, `UNSUPPORTED_MODEL`, `CONTEXT_LIMIT_EXCEEDED`, `DATABASE_FAILURE`, `NO_ELIGIBLE_FALLBACK`, etc.). `429`, `503`, timeouts, model errors, DB errors, and classifier errors set `invalidatesCredential: false`. No raw upstream secrets, SQL, or stack paths leaked. | `src/shared/executionModes.ts`, `src/server/utils/agentErrorFormatter.ts`, `src/client/utils/agentErrorDiagnostics.ts` |
| **R4-06** | Bounded retry/fallback policy: max 1 transient retry before public text is emitted; 0 retries for auth/403/400/unsupported/context/DB/rate-limit/quota/cancelled; `waitWithAbort()` cancels retry backoff immediately on Stop; `abortSignal` forwarded on thought-signature retry; `Retry-After` parsed & clamped (`250–8000ms`). | `src/shared/executionModes.ts`, `src/server/services/agentIntegration/AgentIntegrationService.ts` |
| **R4-07 / R4-08** | Dirty-only incremental sync (`partial: true` with fingerprinted changed prefs/skills/sessions; 0 redundant PUTs on unchanged state or hydration); `apiKeys` removed from debounced auto-sync dependency array; `createSerializedStateSyncQueue` enhanced with `coalesceKey`, `getInFlightCount()`, `getPendingCount()`, and abort-on-account-switch; fixed `EventSource` leak in `useChatSessions.ts` cleanup. `UserController.ts` allows non-keepalive partial updates of explicitly supplied `preferences`/`customSkills` while keeping `apiKeys` and destructive deletes strictly guarded. | `src/client/hooks/useChatSessions.ts`, `src/client/services/chatGenerationCoordinator.ts`, `src/server/controllers/UserController.ts` |
| **R4-09 / R4-10** | Truthful routing, model, fallback, retry, classifier, tool, and monotonic timing telemetry (`requestedProvider`, `requestedModel`, `effectiveProvider`, `effectiveModel`, `executionMode`, `routingMode`, `fallbackOccurred`, `fallbackReason`, `retryCount`, `classifierCalled`, `classifierDurationMs`, `toolInvocationStatus`, `timingsMs`) without raw prompts, answers, secrets, or cross-machine clock subtraction. | `src/server/controllers/ChatController.ts`, `src/server/services/agentIntegration/AgentIntegrationService.ts`, `src/client/services/geminiService.ts` |
| **R4-11** | Idempotent terminal diagnostics: `TransparencyLogger.updateAction()` forbids flipping terminal `failed` ↔ `completed`; `useChatSessions.ts` `finally` blocks only mark `completed` when terminal outcome is `'completed'`; `AgentIntegrationService.ts` calls `runtime.failExecution()` on error and skips `runtime.completeExecution()`. | `src/client/utils/transparencyLogger.ts`, `src/client/hooks/useChatSessions.ts`, `src/server/services/agentIntegration/AgentIntegrationService.ts` |
| **Header Guard** | Preserved masked API key hotfix and hardened `validateApiKeyHeaderValue()` / `LLMService.getClient()` to reject empty, masked (`••••`, `****`), control chars, `\r`/`\n`, and non-Latin1 ByteString values (`charCode > 255`) with `INVALID_API_KEY` (400). | `src/shared/executionModes.ts`, `src/server/services/llmService.ts` |

---

## 3. Verification Suites Added & Wired into CI
- `npm run test:r4-routing` — `ROUTE01–ROUTE25` (`src/server/tests/r4Routing.test.ts`)
- `npm run test:r4-performance` — `PERF01–PERF10` (`src/server/tests/r4Performance.test.ts`)
- `npm run test:r4-sync` — `SYNC01–SYNC10` (`src/server/tests/r4Sync.test.ts`)
- Wired into `package.json`, `scripts/run-ci-verification.mjs`, and `.github/workflows/ci.yml`.

---

## 4. Notion Sync Delta (Local Record Only — External Notion Not Modified)
- Record R4 implementation complete locally; pending independent source review, hosted CI (`verify` + `persistence-integration`), PostgreSQL validation (`DB01–DB20`, `LOCK01–LOCK08`, `LIVE-DB-PW01–10`), and production performance retest.
- Keep `P01-A-01` and `P01-A-02` as owner-accepted; keep `P01-A-03`–`P12` and Batch B (`R57`/`R59`/`R60`) open.
