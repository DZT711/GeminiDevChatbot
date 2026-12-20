# DevGenie Project Notes — `webapp-testing`

- **Upstream Skill**: `anthropics/skills@webapp-testing` (`c82f95bc9d46711013adb11f692bcd915f559ce0`, Apache-2.0).
- **Important Runtime & Security Adaptation**:
  - Upstream `SKILL.md` references Python Playwright and helper scripts (`scripts/with_server.py`, `examples/*.py`). Those executable Python scripts were **intentionally NOT vendored**.
  - DevGenie uses **Node.js / TypeScript `@playwright/test@1.66.1`** (`playwright.config.ts`, `e2e/postA02Regressions.spec.ts`), running against `vite preview` with an isolated synthetic mocked backend (`npx playwright test --reporter=list`).
  - Use this skill's decision tree and DOM/log/screenshot debugging workflow with `@playwright/test`, and always clean transient artifacts (`test-results/`, `playwright-report/`, `blob-report/`).
  - Never confuse mocked-backend Playwright runs with live database/E2B integration verification.
