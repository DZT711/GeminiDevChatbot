# DevGenie Project Notes — `github-actions-efficiency`

- **Upstream Skill**: `github/awesome-copilot@github-actions-efficiency` (`ccf3a00b8ff9e1f885aa0b6d6599d04ec11d226b`, MIT).
- **Snapshot Adaptation**:
  - Upstream companion files under `./references/` (`actions.md`, `reporting.md`, `patterns.md`) were **not** vendored.
  - When `gh` CLI or live workflow logs are unavailable inside the exported AI Studio workspace, treat reviews of `.github/workflows/ci.yml` as **static-only analysis** and clearly distinguish historical hosted CI facts (e.g., runs `50457053497` and `50460252496`) from unexecuted future runs.
