title:: Workspace
type:: [[type/component]]
layer:: #frontend
path:: `src/client/components/WorkspaceTab.tsx`
status:: #active
depends-on:: [[Agent Panel]], [[Workspace Terminal]], [[ChangeSet]]
consumed-by:: [[DevGenie]]

- # Workspace
  - **Role**: Developer workspace interface combining file explorer, editor, [[Workspace Terminal]], and [[Agent Panel]] backed by isolated cloud sandboxes (`SandboxContract` / `WorkspaceService`) with fail-closed availability reporting (`UNAVAILABLE`, `DISCONNECTED`, `ERROR`).
  - **Source Implementation**: `src/client/components/WorkspaceTab.tsx` and `src/agent/workspace/SandboxContract.ts`

- ## Architecture & Layout
  - **Left / Center Pane**: Directory tree, file tabs, code editor with syntax highlighting, honest sandbox capability/error banner (with retry action), and collapsible [[Workspace Terminal]] displaying accurate sandbox availability instead of optimistic ready fallbacks.
  - **Right Pane**: Collapsible [[Agent Panel]] displaying live agent turns and diffs.
  - **State Synchronization**: Subscribes to execution events via Bearer-authenticated `apiClient.stream()` (zero `?token=` URL parameters) and automatically refreshes workspace file states upon sandbox command termination or changeset application.
