# DevGenie Project Notes — `requesting-code-review`

- **Upstream Skill**: `obra/superpowers@requesting-code-review` (`522986dabe61efd8bee711a6ffe30df679cf6195`, MIT).
- **Snapshot Adaptation**:
  - DevGenie AI Studio workspaces are often exported snapshots without `.git/` (`HAS_DOT_GIT=false`).
  - Do **NOT** fabricate Git SHAs or run `git rev-parse` / `git merge-base` / `git diff` assumptions when `.git/` is absent.
  - Review modified files directly against acceptance criteria, security invariants, regression tests, and independent review findings.
  - Upstream companion file `code-reviewer.md` was **not** vendored; use DevGenie's `AGENTS.md` checklist instead.
