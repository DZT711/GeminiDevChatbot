import crypto from 'crypto';
import { SandboxExecutionError } from '../../agent/workspace/SandboxContract.js';

export interface ActiveCommandEntry {
  commandId?: string;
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
  abort: () => Promise<boolean | void>;
}

interface StoredCommandEntry extends ActiveCommandEntry {
  commandId: string;
  abortRequested: boolean;
  abortPromise?: Promise<boolean>;
}

/**
 * Server-side registry of active cloud sandbox commands scoped to (userId, workspaceId, sessionId)
 * and keyed individually by unique commandId tokens to prevent cross-tenant collisions or stale cleanup.
 * Strictly zero host ChildProcess handles.
 */
export class ActiveCommandRegistry {
  private entriesByCommandId: Map<string, StoredCommandEntry> = new Map();
  private commandIdByScope: Map<string, string> = new Map();

  private assertAuthenticatedUserId(userId?: string): string {
    if (!userId || typeof userId !== 'string' || !userId.trim() || userId === 'default_user') {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Authenticated user identity is required for active command operations.',
        { statusCode: 403 }
      );
    }
    return userId.trim();
  }

  private buildScopeKey(userId: string, workspaceId: string, sessionId: string): string {
    return `${userId}\0${workspaceId}\0${sessionId}`;
  }

  /**
   * Reserves an execution slot BEFORE spawning a cloud process, preventing duplicate active
   * commands on the same (userId, workspaceId, sessionId) and preventing unmanaged cloud processes.
   */
  public reserve(params: {
    sessionId: string;
    userId: string;
    workspaceId: string;
    executionId?: string;
    command: string;
    startedAt?: number;
  }): string {
    const authedUser = this.assertAuthenticatedUserId(params.userId);
    if (!params.workspaceId || !params.sessionId) {
      throw new SandboxExecutionError(
        'WORKSPACE_INVALID',
        'Both workspaceId and sessionId are required to register an active command.',
        { statusCode: 400 }
      );
    }

    const scopeKey = this.buildScopeKey(authedUser, params.workspaceId, params.sessionId);
    if (this.commandIdByScope.has(scopeKey)) {
      throw new SandboxExecutionError(
        'CONFLICT',
        'An active command is already running for this workspace session.',
        { statusCode: 409 }
      );
    }

    const commandId = `cmd_${crypto.randomUUID()}`;
    const stored: StoredCommandEntry = {
      commandId,
      sessionId: params.sessionId,
      userId: authedUser,
      workspaceId: params.workspaceId,
      executionId: params.executionId,
      command: params.command,
      startedAt: params.startedAt ?? Date.now(),
      supportsStdin: false,
      abortRequested: false,
      abort: async () => false,
    };

    this.entriesByCommandId.set(commandId, stored);
    this.commandIdByScope.set(scopeKey, commandId);
    return commandId;
  }

  /**
   * Attaches the live remote command handle to an existing reserved slot.
   * Reports whether an abort was already requested during startup so the caller can kill immediately.
   */
  public attachHandle(
    commandId: string,
    handle: {
      sandboxId?: string;
      pid?: number;
      supportsStdin: boolean;
      sendStdin?: (data: string) => Promise<void>;
      abort: () => Promise<boolean | void>;
    }
  ): { attached: boolean; abortRequested: boolean } {
    const entry = this.entriesByCommandId.get(commandId);
    if (!entry) {
      return { attached: false, abortRequested: true };
    }
    entry.sandboxId = handle.sandboxId;
    entry.pid = handle.pid;
    entry.supportsStdin = handle.supportsStdin;
    entry.sendStdin = handle.sendStdin;
    entry.abort = handle.abort;
    return { attached: true, abortRequested: entry.abortRequested };
  }

  /**
   * Registers a command entry atomically, rejecting duplicates on the exact (userId, workspaceId, sessionId).
   */
  public register(entry: ActiveCommandEntry): string {
    const authedUser = this.assertAuthenticatedUserId(entry.userId);
    if (!entry.workspaceId || !entry.sessionId) {
      throw new SandboxExecutionError(
        'WORKSPACE_INVALID',
        'Both workspaceId and sessionId are required to register an active command.',
        { statusCode: 400 }
      );
    }

    const scopeKey = this.buildScopeKey(authedUser, entry.workspaceId, entry.sessionId);
    if (this.commandIdByScope.has(scopeKey)) {
      throw new SandboxExecutionError(
        'CONFLICT',
        'An active command is already registered for this workspace session.',
        { statusCode: 409 }
      );
    }

    const commandId = entry.commandId || `cmd_${crypto.randomUUID()}`;
    if (this.entriesByCommandId.has(commandId)) {
      throw new SandboxExecutionError(
        'CONFLICT',
        'Duplicate command registration identifier rejected.',
        { statusCode: 409 }
      );
    }

    const stored: StoredCommandEntry = {
      ...entry,
      commandId,
      userId: authedUser,
      abortRequested: false,
    };

    this.entriesByCommandId.set(commandId, stored);
    this.commandIdByScope.set(scopeKey, commandId);
    return commandId;
  }

  private resolveScopedEntry(query: {
    sessionId: string;
    userId: string;
    workspaceId?: string;
    commandId?: string;
  }): StoredCommandEntry | undefined {
    const authedUser = this.assertAuthenticatedUserId(query.userId);

    if (query.commandId) {
      const byId = this.entriesByCommandId.get(query.commandId);
      if (!byId) return undefined;
      if (byId.userId !== authedUser || (query.workspaceId && byId.workspaceId !== query.workspaceId)) {
        throw new SandboxExecutionError(
          'WORKSPACE_ACCESS_DENIED',
          'Cannot access an active command belonging to another user or workspace.',
          { statusCode: 403 }
        );
      }
      return byId;
    }

    if (query.workspaceId) {
      const scopeKey = this.buildScopeKey(authedUser, query.workspaceId, query.sessionId);
      const cid = this.commandIdByScope.get(scopeKey);
      if (cid) {
        return this.entriesByCommandId.get(cid);
      }
      // Check whether another user holds this sessionId (or workspace) so cross-tenant attempts fail closed 403
      for (const candidate of this.entriesByCommandId.values()) {
        if (candidate.sessionId === query.sessionId && candidate.workspaceId === query.workspaceId && candidate.userId !== authedUser) {
          throw new SandboxExecutionError(
            'WORKSPACE_ACCESS_DENIED',
            'Cannot access an active command belonging to another user.',
            { statusCode: 403 }
          );
        }
      }
      return undefined;
    }

    // No explicit workspaceId: gather matching commands for authedUser by sessionId
    const ownedMatches: StoredCommandEntry[] = [];
    let foreignMatchFound = false;
    for (const candidate of this.entriesByCommandId.values()) {
      if (candidate.sessionId !== query.sessionId) continue;
      if (candidate.userId === authedUser) {
        ownedMatches.push(candidate);
      } else {
        foreignMatchFound = true;
      }
    }

    if (ownedMatches.length === 1) {
      return ownedMatches[0];
    }
    if (ownedMatches.length > 1) {
      throw new SandboxExecutionError(
        'WORKSPACE_INVALID',
        'Ambiguous active command session across multiple workspaces; workspaceId is required.',
        { statusCode: 400 }
      );
    }
    if (foreignMatchFound) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Cannot access an active command belonging to another user.',
        { statusCode: 403 }
      );
    }
    return undefined;
  }

  public get(sessionId: string, userId: string, workspaceId?: string, commandId?: string): ActiveCommandEntry | undefined {
    return this.resolveScopedEntry({ sessionId, userId, workspaceId, commandId });
  }

  public async sendInput(
    sessionId: string,
    input: string,
    userId: string,
    workspaceId?: string,
    commandId?: string
  ): Promise<boolean> {
    const entry = this.resolveScopedEntry({ sessionId, userId, workspaceId, commandId });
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

  private async executeIdempotentAbort(entry: StoredCommandEntry): Promise<boolean> {
    entry.abortRequested = true;
    if (!entry.abortPromise) {
      entry.abortPromise = (async () => {
        try {
          await entry.abort();
          return true;
        } finally {
          this.removeByCommandId(entry.commandId);
        }
      })();
    }
    return entry.abortPromise;
  }

  public async abort(
    sessionId: string,
    userId: string,
    workspaceId?: string,
    commandId?: string
  ): Promise<boolean> {
    const entry = this.resolveScopedEntry({ sessionId, userId, workspaceId, commandId });
    if (!entry) return false;
    return this.executeIdempotentAbort(entry);
  }

  public async abortByExecutionOrWorkspace(
    userId: string,
    target: { executionId?: string; workspaceId?: string }
  ): Promise<number> {
    const authedUser = this.assertAuthenticatedUserId(userId);
    if (!target.executionId && !target.workspaceId) {
      return 0;
    }
    let aborted = 0;
    for (const entry of Array.from(this.entriesByCommandId.values())) {
      if (entry.userId !== authedUser) continue;
      const matchesExecution = Boolean(target.executionId && entry.executionId === target.executionId);
      const matchesWorkspace = Boolean(target.workspaceId && entry.workspaceId === target.workspaceId);
      if (matchesExecution || matchesWorkspace) {
        try {
          await this.executeIdempotentAbort(entry);
        } catch {
          // Best-effort abort during teardown; still clean only this commandId
          this.removeByCommandId(entry.commandId);
        }
        aborted++;
      }
    }
    return aborted;
  }

  /**
   * Identity-safe removal: removes only the exact commandId and clears the scope index
   * only if it still points to that same commandId. Prevents an older command's finally
   * block from removing a newer command.
   */
  public removeByCommandId(commandId: string, userId?: string): boolean {
    const entry = this.entriesByCommandId.get(commandId);
    if (!entry) return false;
    if (userId && entry.userId !== userId) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Cannot remove an active command belonging to another user.',
        { statusCode: 403 }
      );
    }
    this.entriesByCommandId.delete(commandId);
    const scopeKey = this.buildScopeKey(entry.userId, entry.workspaceId, entry.sessionId);
    if (this.commandIdByScope.get(scopeKey) === commandId) {
      this.commandIdByScope.delete(scopeKey);
    }
    return true;
  }

  public countActive(): number {
    return this.entriesByCommandId.size;
  }

  public clear(): void {
    this.entriesByCommandId.clear();
    this.commandIdByScope.clear();
  }
}

export const activeCommandRegistry = new ActiveCommandRegistry();

