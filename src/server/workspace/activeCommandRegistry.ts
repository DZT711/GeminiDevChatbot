import { SandboxExecutionError } from '../../agent/workspace/SandboxContract.js';

export interface ActiveCommandEntry {
  sessionId: string;
  userId: string;
  workspaceId: string;
  executionId?: string;
  sandboxId?: string;
  pid?: number;
  command: string;
  startedAt: number;
  supportsStdin: boolean;
  sendStdin?: (data: string) => Promise<void>;
  abort: () => Promise<void>;
}

/**
 * Server-side registry of active cloud sandbox commands bound to authenticated (userId, workspaceId).
 * Strictly zero host ChildProcess handles.
 */
export class ActiveCommandRegistry {
  private activeCommands: Map<string, ActiveCommandEntry> = new Map();

  public register(entry: ActiveCommandEntry): void {
    this.activeCommands.set(entry.sessionId, entry);
  }

  public get(sessionId: string, userId?: string): ActiveCommandEntry | undefined {
    const entry = this.activeCommands.get(sessionId);
    if (!entry) return undefined;
    if (userId && entry.userId !== userId) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Cannot access an active command belonging to another user.',
        { statusCode: 403 }
      );
    }
    return entry;
  }

  public async sendInput(sessionId: string, input: string, userId?: string): Promise<boolean> {
    const entry = this.get(sessionId, userId);
    if (!entry) return false;
    if (!entry.supportsStdin || !entry.sendStdin) {
      throw new SandboxExecutionError(
        'SANDBOX_CAPABILITY_UNSUPPORTED',
        'Interactive stdin forwarding is not supported for this active sandbox command.',
        { statusCode: 400 }
      );
    }
    await entry.sendStdin(input);
    return true;
  }

  public async abort(sessionId: string, userId?: string): Promise<boolean> {
    const entry = this.get(sessionId, userId);
    if (!entry) return false;
    try {
      await entry.abort();
    } finally {
      this.activeCommands.delete(sessionId);
    }
    return true;
  }

  public async abortByExecutionOrWorkspace(
    userId: string,
    target: { executionId?: string; workspaceId?: string }
  ): Promise<number> {
    let aborted = 0;
    for (const [sessionId, entry] of Array.from(this.activeCommands.entries())) {
      if (entry.userId !== userId) continue;
      const matchesExecution = target.executionId && entry.executionId === target.executionId;
      const matchesWorkspace = target.workspaceId && entry.workspaceId === target.workspaceId;
      if (matchesExecution || matchesWorkspace) {
        try {
          await entry.abort();
        } catch {
          // Best-effort abort during teardown
        }
        this.activeCommands.delete(sessionId);
        aborted++;
      }
    }
    return aborted;
  }

  public remove(sessionId: string): void {
    this.activeCommands.delete(sessionId);
  }

  public clear(): void {
    this.activeCommands.clear();
  }
}

export const activeCommandRegistry = new ActiveCommandRegistry();
