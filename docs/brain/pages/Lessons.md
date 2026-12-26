title:: Lessons
type:: [[type/lesson]]

- # Engineering Lessons Learned

- ## Resolved Defect Post-Mortems & Rules
  - [[Bug/ChatProvider-Render-Conflict]]
    - **Lesson**: React 19 state updaters must be strictly pure functions. Never invoke external context setters or cross-component mutations inside `setState((prev) => ...)`.
  - [[Bug/Katex-Pluggable-Tuple-Types]]
    - **Lesson**: Unified plugin lists (`rehypePlugins`, `remarkPlugins`) passed as variables require explicit tuple typing via `PluggableList` from `unified` to avoid TypeScript widening array elements into union types.
  - **Stored Masked API Keys Sent to Proxy** (`2026-12-25`, `[Verified]`)
    - **Mistake**: Client validation forwarded masked placeholders (e.g., `**********3377`) via `/api/proxy` for non-Google providers instead of validating stored credentials server-side by `keyId`.
    - **Prevention Rule**: Never transmit masked API key strings upstream; route stored key checks through `POST /api/keys/validate` with `keyId` and reject masked literal keys fail-closed on both client and server.
    - **Guard**: `src/server/controllers/KeyAndAiHelperController.ts`, `src/client/services/geminiService.ts`, `src/server/tests/providerKeyValidation.test.ts`.
  - **Provider Validation vs. Chat Execution Parity & Endpoint Trust** (`2026-12-25`, `[Verified]`)
    - **Mistake**: Added NVIDIA NIM key validation before enabling its server chat adapter, leaving chat requests failing with `400 UNSUPPORTED_PROVIDER`; also `/v1/models` does not always prove auth or inference entitlements (OpenRouter needs `/api/v1/key`, and NVIDIA NIM notes entitlement caveats).
    - **Prevention Rule**: Confirm both key-validation auth semantics and chat-execution adapter parity when adding a provider, and apply strict HTTPS official-origin endpoint validation (`redirect: 'manual'` on fetch) before sending credentials.
    - **Guard**: `src/server/lib/googleEndpointGuard.ts`, `src/server/services/llmService.ts`, `src/server/controllers/ChatController.ts`, `src/server/tests/providerKeyValidation.test.ts`.
  - **Duplicate Stopped Message & Retry Controls in Card UI** (`2026-12-25`, `[Verified]`)
    - **Mistake**: `ChatMessage.tsx` rendered both a header `Retry` button and a footer `Retry` button alongside two nearly identical "Stopped before..." messages on empty stopped turns.
    - **Prevention Rule**: Check existing E2E selectors (`message-retry-btn` vs. `message-inline-retry-btn`) before changing recovery UI, and ensure each assistant card renders at most one Retry button and no redundant status line.
    - **Guard**: `src/client/components/ChatMessage.tsx`, `e2e/batchACorrectionsR1.spec.ts`, `e2e/batchAStreamingReliability.spec.ts`.

- ## General Operational Rules
  - 1. **Check Build After Any Edit**: Always verify `npm run lint` (`tsc --noEmit`) and `npm run build` pass before completing a task.
  - 2. **Never Call Gemini API on Client**: Proxy all LLM calls through `/api/chat` or dedicated server endpoints.
  - 3. **Keep Model Configuration Centralized**: Model definitions live in `src/agent/agent.config.ts`.
  - 4. **Observable Errors**: Provide clear, user-visible error feedback rather than silent fallbacks or deceptive success indicators.

