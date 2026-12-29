# DevGenie Project Notes — `find-skills`

- **Upstream Skill**: `vercel-labs/skills@find-skills` (`97dc068369c333513f644050f39315cb745d73d4`, MIT).
- **Security Adaptation (Mandatory)**:
  - Do **NOT** execute `npx skills add <owner/repo@skill> -g -y` or any global/unreviewed automatic skill installation inside DevGenie workspaces.
  - Before adopting any external skill, inspect its pinned commit SHA, `LICENSE`, required permissions, referenced scripts/assets, and safety risks.
  - Vendor only reviewed, redistributable files with SHA-256 checksums recorded in `docs/engineering/skills/skill-registry.json`, then run `npm run verify:skills`.
- **Coverage Gaps Flagged for Future Milestones**:
  - `npm` dependency/lockfile troubleshooting (`npm ci`, semver, audit triage): covered by repository CI policy (`report-npm-audit.mjs`), no external skill vendored yet.
  - Strict TypeScript (`typescript-advanced-types`) and React performance/composition (`vercel-react-best-practices`, `vercel-composition-patterns`): referenced in `docs/brain/pages/Skills_Auto_Use_Guide.md` as **unverified candidates** (not vendored).
  - Web performance/bundle budget, WCAG AA accessibility, design tokens/design systems, and visual regression testing: **required gaps** to evaluate prior to `P01-C` / `P03-A`.
  - Application security auditing (`security-audit`): unverified candidate; repository relies on `AGENTS.md`, `SEC-01`, and `SEC-02`.
