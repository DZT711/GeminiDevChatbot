title:: ToolExecutionAdapter
type:: [[type/service]]
layer:: #backend
path:: `src/server/services/agentIntegration/execution/ToolExecutionAdapter.ts`
status:: #active
depends-on:: [[Workspace Terminal]], [[AgentSessionService]]
consumed-by:: [[AgentIntegrationService]], [[PlanExecutionService]]

- # ToolExecutionAdapter
  - **Role**: Fail-closed tool execution boundary delegating workspace filesystem and shell commands strictly through `WorkspaceService` and the abstract `SandboxContract` (`SandboxHandle`), with zero host `child_process` or host `fs.*` fallback paths.
  - **Source Implementation**: `src/server/services/agentIntegration/execution/ToolExecutionAdapter.ts`

- ## Available Tools
  - `run_command`: Executes commands inside an isolated cloud sandbox via `SandboxHandle.runCommand`, streams redacted stdout/stderr chunks, supports abort cancellation via `activeCommandRegistry`, and captures `{ exitCode, stdout, stderr, durationMs }`. Fails closed with `EXECUTION_DISABLED` or `SANDBOX_UNAVAILABLE` if cloud sandbox execution is disabled or unconfigured.
  - `view_file` / `read_file`: Reads files strictly inside the isolated sandbox root after path and symlink traversal validation (`workspacePolicy.ts`).
  - `create_file` / `write_to_file`: Creates or updates files inside the isolated sandbox root with size/path policy enforcement.
  - `edit_file`: Performs string replacements within files inside the isolated cloud sandbox.
  - `delete_file`: Deletes target files inside the isolated sandbox root safely.
  - `list_dir` / `find_files` / `grep_search`: Lists and searches directory entries inside the isolated cloud sandbox root.

- ## Output Contract
  - Output and error payloads are redacted (`redactSandboxSecrets`), normalized into structured JSON results or error envelopes (`agentErrorFormatter.ts`), and fed back into model turns as `functionResponse`.
