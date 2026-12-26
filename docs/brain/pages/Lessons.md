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
  - **State-Specific E2E Retry Selectors After Card UI Changes** (`2026-12-26`, `[Verified]`)
    - **Mistake**: After `ChatMessage.tsx` suppressed header `message-retry-btn` on errored cards, `PW06` and `PW08` continued targeting the header selector instead of the card's error-footer `message-inline-retry-btn`, breaking hosted CI run `51938789863`.
    - **Prevention Rule**: Match Playwright locators to the exact rendered state (header `Retry` for stopped turns, error-card-scoped `message-inline-retry-btn` for HTTP error cards) while preserving all original business assertions and reload/payload checks.
    - **Guard**: `e2e/batchACorrectionsR1.spec.ts` (`PW06`, `PW08`), `src/client/components/ChatMessage.tsx`.
  - **Sanitize Every External Field Before Truncation** (`2026-12-26`, `[Verified]`)
    - **Mistake**: `sync-lessons-to-notion.ts` passed `lesson.title.slice(0, 120)` unsanitized and `NotionBrainService.ts` / CLI scripts truncated or logged raw error strings before redaction, allowing partial secrets to leak across boundaries.
    - **Prevention Rule**: Centralize redaction-before-truncation across titles, audit names, IDs, metadata, and error diagnostics at both the governance and persistence boundaries, and reject empty or placeholder-only candidates.
    - **Guard**: `src/agent/brain/BrainGovernance.ts`, `src/server/services/brain/NotionBrainService.ts`, `src/server/tests/brainLearningSync.test.ts` (`SAN01`–`SAN09`).
  - **Paginate Notion Queries Completely Before Deduplication** (`2026-12-26`, `[Verified]`)
    - **Mistake**: Assuming the first Notion `queryDatabase` page (`<=100` rows) contains the full database silently misses existing lessons on later pages and creates duplicates.
    - **Prevention Rule**: Loop `startCursor` / `start_cursor` until `has_more !== true`, continue across empty intermediate pages, and fail closed with zero writes on missing cursor, repeated cursor, page-limit overflow, or page query error.
    - **Guard**: `src/server/services/brain/lessonSyncHelper.ts` (`enumerateAllDatabaseRecords`), `src/server/services/brain/NotionBrainProvider.ts`, `src/server/tests/brainLearningSync.test.ts` (`N01`–`N10`).
  - **Use Shared Safe Canonical Identity for Lesson Deduplication** (`2026-12-26`, `[Verified]`)
    - **Mistake**: Comparing raw or naively truncated titles fails on multi-fragment Notion titles, case/Unicode/whitespace differences, redaction placeholders, and >120-char prefix collisions.
    - **Prevention Rule**: Normalize sanitized NFC lowercase collapsed-whitespace titles alongside reusable rules and evidence via one shared helper for lookup, same-run dedup, persistence, and dry-runs; record persisted state only after write success so failures stay retryable.
    - **Guard**: `src/server/services/brain/lessonSyncHelper.ts` (`computeCanonicalLessonIdentity`, `doesLessonMatchExisting`), `src/server/tests/brainLearningSync.test.ts` (`N11`–`N20`).
  - **Enforce Canonical CI Execution with Drift Guards** (`2026-12-26`, `[Verified]`)
    - **Mistake**: `providerKeyValidation.test.ts` passed manually but was omitted from `package.json`, `scripts/run-ci-verification.mjs`, and `.github/workflows/ci.yml`, leaving provider validation coverage outside hosted CI.
    - **Prevention Rule**: Whenever adding or relying on a regression suite, register it in `package.json`, `run-ci-verification.mjs`, executable `verify` steps in `.github/workflows/ci.yml`, and `scripts/verify-ci-coverage.mjs` so drift fails fast.
    - **Guard**: `package.json`, `scripts/run-ci-verification.mjs`, `.github/workflows/ci.yml`, `scripts/verify-ci-coverage.mjs`, `src/server/tests/r75Corrections.test.ts` (`CI-DRIFT01`–`06`).
  - **Reconcile Reports Against Actual Changed Files** (`2026-12-26`, `[Verified]`)
    - **Mistake**: Commit `ca4fb679` was described narrowly as documentation/cleanup even though it modified `20` paths including `AGENTS.md`, `.agents/skill-routing.md`, generated `api/index.js`, `Decisions.md`, `Lessons.md`, `SELF_LEARNING_SKILL.md`, `sync-lessons-to-notion.ts`, and `BrainGovernance.ts`.
    - **Prevention Rule**: Inventory every modified, added, deleted, and build-regenerated path before writing a final report or Local Brain summary, and explicitly separate docs changes from governance, script, runtime, test, and generated-bundle changes.
    - **Guard**: `AGENTS.md` (Section 1 principle 8 & Section 5), `docs/brain/CURRENT_CONTEXT.md`.

- ## General Operational Rules
  - 1. **Check Build After Any Edit**: Always verify `npm run lint` (`tsc --noEmit`) and `npm run build` pass before completing a task.
  - 2. **Never Call Gemini API on Client**: Proxy all LLM calls through `/api/chat` or dedicated server endpoints.
  - 3. **Keep Model Configuration Centralized**: Model definitions live in `src/agent/agent.config.ts`.
  - 4. **Observable Errors**: Provide clear, user-visible error feedback rather than silent fallbacks or deceptive success indicators.

