title:: Skills_Auto_Use_Guide
type:: [[type/knowledge]]
status:: #active
verified-date:: 2026-12-14

- # DevGenie Auto-Use Skill Routing Guide

- ## 1. Installed & Built-In Skill Baseline
  - **Installed Ecosystem Skill**: `vercel-labs/skills@find-skills` (4.8M installs, `agents/skills/find-skills/SKILL.md`).
  - **Built-In System Skills** (`/skills/system_skills/*/SKILL.md`): `frontend-design`, `gemini-api`, `gemini-interactions-api`, `securecoder-persona`, `oauth-integration`, `real-time-and-multi-user`, `pwa-integration`, `applet-seo`, `workspace-integration`, `planning-mode`.
  - **Governance Rule**: Always read a skill's `SKILL.md` before coding when a task matches its domain; verify external skills via `find-skills` criteria (1K+ installs, reputable org like `vercel-labs`, `supabase`, `anthropics`, `google-gemini`, `cloudflare`, `microsoft`, and review Socket/Snyk alerts).

- ## 2. Famous High-Signal External Skills Matched to DevGenie (`P01`–`P08`)

| Domain / Task Trigger | Auto-Use Skill(s) | Source & Installs (`2026-12-14`) | Target DevGenie Phase / Files |
|---|---|---|---|
| **Discovering new skills or unfamiliar capabilities** | `vercel-labs/skills@find-skills` *(installed)* | `vercel-labs/skills` (4.8M) | Any phase when extending agent/dev tooling |
| **React 19 components, bundle splitting, state/streaming UI, drawer refactoring** | `vercel-labs/agent-skills@vercel-react-best-practices` + `vercel-labs/agent-skills@vercel-composition-patterns` + `anthropics/skills@frontend-design` *(or built-in `frontend-design`)* | `vercel-labs` (988.2K / 506.8K), `anthropics` (1.3M) | `P01` Chat-First Shell, Execution Drawer, 4.32 MB bundle reduction (`src/client/`) |
| **Strict TypeScript (`no any`, discriminated unions, generics) & Tailwind v4** | `wshobson/agents@typescript-advanced-types` + `wshobson/agents@tailwind-design-system` / `lombiq/tailwind-agent-skills@tailwind-4-docs` | `wshobson` (107.5K / 79K), `lombiq` (20.5K) | All `src/` modules (`no any`, explicit return types) |
| **Supabase Auth, Postgres schema, RLS policies, `pgvector` HNSW, `pgmq`, `pg_cron`, Storage** | `supabase/agent-skills@supabase-postgres-best-practices` + `supabase/agent-skills@supabase` | `supabase/agent-skills` (520.2K / 390.9K) | `P01`, `P02`, `P03`, `P05`, `P07` (`src/server/db/`, `drizzle/`) |
| **Security hardening, Auth/RBAC, SSRF, secret leaks, sandbox isolation review** | Built-in `securecoder-persona` + `cloudflare/security-audit-skill@security-audit` + `better-auth/skills@better-auth-security-best-practices` | `cloudflare` (152.4K), `better-auth` (55K) | `P01` remediation (`ToolExecutionAdapter`, `vite.config.ts`, controllers, BYOK vault) |
| **Gemini SDK streaming (`generateContentStream`), function calling, `usageMetadata`** | Built-in `gemini-api` + `google-gemini/gemini-skills@gemini-api-dev` | `google-gemini` (31.3K) | `P01` server `/api/chat` & LLM router (`llmService.ts`, `agent.config.ts`) |
| **Remote MCP servers/clients (`StreamableHTTPClientTransport`, OAuth 2.1 PKCE)** | `anthropics/skills@mcp-builder` + built-in `oauth-integration` | `anthropics/skills` (158K) | `P04` (`src/agent/tool-providers/mcp/`) |
| **Cloud Artifacts (PDF parsing/generation, DOCX reports, XLSX/PPTX exports)** | `anthropics/skills@pdf` + `anthropics/skills@docx` | `anthropics/skills` (251.6K / 239.4K) | `P03` Artifacts pipeline & E2B Python document engine |
| **Unit, integration, security negative tests & browser E2E verification** | `antfu/skills@vitest` + `anthropics/skills@webapp-testing` + `microsoft/playwright-cli@playwright-cli` | `antfu` (51.9K), `anthropics` (232.9K), `microsoft` (244K) | `P01`–`P08` Acceptance Gates |

- ## 3. Automatic Activation Rules (Self-Guidance)
  - **Before writing React/UI or optimizing Vite bundles**: Automatically check `frontend-design` (built-in) and apply `vercel-react-best-practices` / `vercel-composition-patterns` (install on demand via `npx --yes skills add <pkg> -y` if deep rules needed).
  - **Before modifying SQL migrations, Drizzle schemas, RLS, `pgvector`, or `pgmq`**: Automatically install/read `supabase/agent-skills@supabase-postgres-best-practices` and `supabase/agent-skills@supabase`.
  - **Before modifying auth, encryption, proxy routes, file/command execution, or user keys**: Automatically read `securecoder-persona` and consult `cloudflare/security-audit-skill@security-audit`.
  - **Before implementing MCP clients/tools or OAuth flows**: Automatically consult `anthropics/skills@mcp-builder` and built-in `oauth-integration`.
  - **Before editing Gemini streaming or `llmService.ts`**: Automatically read built-in `gemini-api` and consult `google-gemini/gemini-skills@gemini-api-dev`.
  - **Before building `P03` PDF/DOCX/Office artifact tools**: Automatically consult `anthropics/skills@pdf` and `anthropics/skills@docx`.
  - **Before building E2E/unit test suites**: Automatically consult `antfu/skills@vitest` and `anthropics/skills@webapp-testing` / `microsoft/playwright-cli@playwright-cli`.
  - **Always skip `find-skills`** for ordinary TypeScript questions, single-line bug fixes, or tasks already fully covered by loaded project knowledge.

- ## 4. Canonical `ENG-04` Policy Cross-References (Instruction-Based Routing)
  - **Database / PostgreSQL / fault-injection / multi-process testing**: Read [`docs/engineering/DATABASE_TESTING_RULES.md`](../../engineering/DATABASE_TESTING_RULES.md) (`DB-01`–`DB-15`).
  - **Hosted CI failures / flake-vs-defect triage / authorization boundaries**: Read [`docs/engineering/CI_FAILURE_TRIAGE.md`](../../engineering/CI_FAILURE_TRIAGE.md) (`CI-TRIAGE-01`–`CI-TRIAGE-12`, `CASE 01`–`CASE 08`).
  - **Deterministic task-to-skill routing matrix (scenarios `A–G`)**: Read [`docs/engineering/skills/skill-routing.md`](../../engineering/skills/skill-routing.md) (no native auto-loading assumed; only registered skills in `skill-registry.json` are active).
  - **Specialized PostgreSQL skill status**: **Proposal only — NOT installed** (any external skill addition requires `find-skills` provenance, license, pinned commit SHA, SHA-256 verification, and owner authorization).

