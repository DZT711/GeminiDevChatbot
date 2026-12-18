import crypto from 'crypto';
import {
  type BulkCancellationResult,
  type CancellationStatus,
  type CommandCancellationResult,
  type CommandTerminationReport,
  SandboxExecutionError,
  type TerminationState,
  type TerminationTrigger,
} from '../../agent/workspace/SandboxContract.js';
import { redactSandboxSecrets } from './workspacePolicy.js';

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
  abort: (trigger?: TerminationTrigger) => Promise<CommandTerminationReport | boolean | void>;
  onAbortRequested?: (trigger: TerminationTrigger) => void;
}

export interface UnresolvedCommandEntry {
  commandId: string;
  sessionId: string;
  userId: string;
  workspaceId: string;
  executionId?: string;
  sandboxId?: string;
  pid?: number;
  command: string;
  status: 'unconfirmed' | 'unknown' | 'failed';
  terminationState: TerminationState;
  detail: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}

interface CompletedCommandRecord {
  commandId: string;
  sessionId: string;
  userId: string;
  workspaceId: string;
  executionId?: string;
  completedAt: number;
  expiresAt: number;
}

interface StoredCommandEntry extends ActiveCommandEntry {
  commandId: string;
  attached: boolean;
  abortRequested: boolean;
  abortPromise?: Promise<CommandCancellationResult>;
}

export interface ActiveCommandRegistryOptions {
  unresolvedTtlMs?: number;
  maxUnresolvedEntries?: number;
  completedTtlMs?: number;
  maxCompletedEntries?: number;
}

const DEFAULT_UNRESOLVED_TTL_MS = 5 * 60_000;
const DEFAULT_MAX_UNRESOLVED_ENTRIES = 500;
const DEFAULT_COMPLETED_TTL_MS = 60_000;
const DEFAULT_MAX_COMPLETED_ENTRIES = 500;

function isTerminationReport(value: unknown): value is CommandTerminationReport {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { confirmed?: unknown }).confirmed === 'boolean' &&
    typeof (value as { state?: unknown }).state === 'string' &&
    typeof (value as { detail?: unknown }).detail === 'string'
  );
}

/**
 * Server-side registry of active cloud sandbox commands scoped to (userId, workspaceId, sessionId)
 * and keyed individually by unique commandId tokens to prevent cross-tenant collisions or stale cleanup.
 * Tracks bounded unresolved remote terminations truthfully without blocking subsequent user sessions.
 * Strictly zero host ChildProcess handles.
 */
export class ActiveCommandRegistry {
  private entriesByCommandId: Map<string, StoredCommandEntry> = new Map();
  private commandIdByScope: Map<string, string> = new Map();
  private unresolvedByCommandId: Map<string, UnresolvedCommandEntry> = new Map();
  private completedByCommandId: Map<string, CompletedCommandRecord> = new Map();
  private readonly unresolvedTtlMs: number;
  private readonly maxUnresolvedEntries: number;
  private readonly completedTtlMs: number;
  private readonly maxCompletedEntries: number;

  constructor(options: ActiveCommandRegistryOptions = {}) {
    this.unresolvedTtlMs = Math.max(50, options.unresolvedTtlMs ?? DEFAULT_UNRESOLVED_TTL_MS);
    this.maxUnresolvedEntries = Math.max(1, options.maxUnresolvedEntries ?? DEFAULT_MAX_UNRESOLVED_ENTRIES);
    this.completedTtlMs = Math.max(50, options.completedTtlMs ?? DEFAULT_COMPLETED_TTL_MS);
    this.maxCompletedEntries = Math.max(1, options.maxCompletedEntries ?? DEFAULT_MAX_COMPLETED_ENTRIES);
  }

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

  private pruneExpiredUnresolved(now: number = Date.now()): void {
    for (const [id, item] of this.unresolvedByCommandId.entries()) {
      if (item.expiresAt <= now) {
        this.unresolvedByCommandId.delete(id);
      }
    }
    while (this.unresolvedByCommandId.size > this.maxUnresolvedEntries) {
      const oldestKey = this.unresolvedByCommandId.keys().next().value;
      if (!oldestKey) break;
      this.unresolvedByCommandId.delete(oldestKey);
    }
  }

  private pruneExpiredCompleted(now: number = Date.now()): void {
    for (const [id, item] of this.completedByCommandId.entries()) {
      if (item.expiresAt <= now) {
        this.completedByCommandId.delete(id);
      }
    }
    while (this.completedByCommandId.size > this.maxCompletedEntries) {
      const oldestKey = this.completedByCommandId.keys().next().value;
      if (!oldestKey) break;
      this.completedByCommandId.delete(oldestKey);
    }
  }

  private clearCompletedForScope(userId: string, workspaceId: string, sessionId: string): void {
    for (const [id, item] of this.completedByCommandId.entries()) {
      if (item.userId === userId && item.workspaceId === workspaceId && item.sessionId === sessionId) {
        this.completedByCommandId.delete(id);
      }
    }
  }

  private recordUnresolved(
    entry: {
      commandId: string;
      sessionId: string;
      userId: string;
      workspaceId: string;
      executionId?: string;
      sandboxId?: string;
      pid?: number;
      command: string;
    },
    status: 'unconfirmed' | 'unknown' | 'failed',
    terminationState: TerminationState,
    detail: string
  ): void {
    const now = Date.now();
    this.pruneExpiredUnresolved(now);
    const existing = this.unresolvedByCommandId.get(entry.commandId);
    this.unresolvedByCommandId.set(entry.commandId, {
      commandId: entry.commandId,
      sessionId: entry.sessionId,
      userId: entry.userId,
      workspaceId: entry.workspaceId,
      executionId: entry.executionId,
      sandboxId: entry.sandboxId,
      pid: entry.pid,
      command: entry.command,
      status,
      terminationState,
      detail,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      expiresAt: now + this.unresolvedTtlMs,
    });
    this.pruneExpiredUnresolved(now);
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
    onAbortRequested?: (trigger: TerminationTrigger) => void;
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

    this.clearCompletedForScope(authedUser, params.workspaceId, params.sessionId);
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
      attached: false,
      abortRequested: false,
      onAbortRequested: params.onAbortRequested,
      abort: async (trigger) => {
        const now = Date.now();
        return {
          confirmed: false,
          state: 'unknown',
          detail:
            'Abort requested during command startup before remote process handle attached; late-handle cleanup armed.',
          trigger: trigger ?? 'registry_abort',
          attemptedAt: now,
          settledAt: now,
        };
      },
    };

    this.entriesByCommandId.set(commandId, stored);
    this.commandIdByScope.set(scopeKey, commandId);
    return commandId;
  }

  public setStartupAbortHook(commandId: string, hook: (trigger: TerminationTrigger) => void): void {
    const entry = this.entriesByCommandId.get(commandId);
    if (!entry) return;
    entry.onAbortRequested = hook;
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
      abort: (trigger?: TerminationTrigger) => Promise<CommandTerminationReport | boolean | void>;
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
    entry.attached = true;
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

    this.clearCompletedForScope(authedUser, entry.workspaceId, entry.sessionId);
    const stored: StoredCommandEntry = {
      ...entry,
      commandId,
      userId: authedUser,
      attached: true,
      abortRequested: false,
    };

    this.entriesByCommandId.set(commandId, stored);
    this.commandIdByScope.set(scopeKey, commandId);
    return commandId;
  }

  private resolveScopedFromMap<T extends { commandId: string; userId: string; workspaceId: string; sessionId: string }>(
    map: Map<string, T>,
    query: {
      sessionId: string;
      userId: string;
      workspaceId?: string;
      commandId?: string;
    },
    authedUser: string
  ): T | undefined {
    if (query.commandId) {
      const byId = map.get(query.commandId);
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

    const ownedMatches: T[] = [];
    let foreignMatchFound = false;
    for (const candidate of map.values()) {
      if (candidate.sessionId !== query.sessionId) continue;
      if (query.workspaceId && candidate.workspaceId !== query.workspaceId) continue;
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
      for (const candidate of this.entriesByCommandId.values()) {
        if (
          candidate.sessionId === query.sessionId &&
          candidate.workspaceId === query.workspaceId &&
          candidate.userId !== authedUser
        ) {
          throw new SandboxExecutionError(
            'WORKSPACE_ACCESS_DENIED',
            'Cannot access an active command belonging to another user.',
            { statusCode: 403 }
          );
        }
      }
      return undefined;
    }

    return this.resolveScopedFromMap(this.entriesByCommandId, query, authedUser);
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

  private normalizeAbortReturn(
    entry: StoredCommandEntry,
    raw: CommandTerminationReport | boolean | void
  ): CommandCancellationResult {
    let status: CancellationStatus = 'unknown';
    let terminationState: TerminationState = 'unknown';
    let remoteTerminated = false;
    let detail = 'Provider abort did not return confirmation of remote termination.';

    if (isTerminationReport(raw)) {
      if (raw.confirmed === true && raw.state === 'confirmed') {
        remoteTerminated = true;
        status = 'terminated';
        terminationState = 'confirmed';
        detail = raw.detail;
      } else if (raw.state === 'unconfirmed') {
        remoteTerminated = false;
        status = 'unconfirmed';
        terminationState = 'unconfirmed';
        detail = raw.detail;
      } else if (raw.state === 'failed') {
        remoteTerminated = false;
        status = 'failed';
        terminationState = 'failed';
        detail = raw.detail;
      } else if (raw.state === 'not_applicable') {
        remoteTerminated = false;
        status = 'already_completed';
        terminationState = 'not_applicable';
        detail = raw.detail;
      } else {
        remoteTerminated = false;
        status = 'unknown';
        terminationState = 'unknown';
        detail = raw.detail;
      }
    } else if (raw === true) {
      remoteTerminated = true;
      status = 'terminated';
      terminationState = 'confirmed';
      detail = 'Remote process termination confirmed.';
    } else if (raw === false) {
      remoteTerminated = false;
      status = 'unconfirmed';
      terminationState = 'unconfirmed';
      detail = 'Provider abort returned false; remote process termination unconfirmed.';
    } else {
      remoteTerminated = false;
      status = 'unknown';
      terminationState = 'unknown';
      detail = 'Provider abort completed without explicit termination confirmation.';
    }

    const retainedUnresolved = status === 'unconfirmed' || status === 'unknown' || status === 'failed';
    if (status === 'unconfirmed' || status === 'unknown' || status === 'failed') {
      this.recordUnresolved(entry, status, terminationState, detail);
    } else {
      this.unresolvedByCommandId.delete(entry.commandId);
    }

    return {
      commandId: entry.commandId,
      sessionId: entry.sessionId,
      workspaceId: entry.workspaceId,
      executionId: entry.executionId,
      found: true,
      abortRequested: true,
      localWaitCancelled: true,
      remoteTerminated,
      status,
      terminationState,
      retainedUnresolved,
      detail,
    };
  }

  private async executeIdempotentAbort(
    entry: StoredCommandEntry,
    trigger: TerminationTrigger = 'registry_abort'
  ): Promise<CommandCancellationResult> {
    entry.abortRequested = true;
    if (!entry.abortPromise) {
      entry.abortPromise = (async (): Promise<CommandCancellationResult> => {
        try {
          if (entry.onAbortRequested) {
            try {
              entry.onAbortRequested(trigger);
            } catch {
              // Do not abort cleanup on hook listener error
            }
          }
          const rawOutcome = await entry.abort(trigger);
          return this.normalizeAbortReturn(entry, rawOutcome);
        } catch (err) {
          const safeMsg = redactSandboxSecrets(
            err instanceof Error ? err.message : String(err || 'Abort execution failed')
          );
          const detail = `Remote termination attempt failed: ${safeMsg}`;
          this.recordUnresolved(entry, 'failed', 'failed', detail);
          return {
            commandId: entry.commandId,
            sessionId: entry.sessionId,
            workspaceId: entry.workspaceId,
            executionId: entry.executionId,
            found: true,
            abortRequested: true,
            localWaitCancelled: true,
            remoteTerminated: false,
            status: 'failed',
            terminationState: 'failed',
            retainedUnresolved: true,
            detail,
          };
        } finally {
          this.removeByCommandId(entry.commandId);
        }
      })();
    }
    return entry.abortPromise;
  }

  public async abortWithOutcome(
    sessionId: string,
    userId: string,
    workspaceId?: string,
    commandId?: string
  ): Promise<CommandCancellationResult> {
    const authedUser = this.assertAuthenticatedUserId(userId);
    const active = this.resolveScopedEntry({ sessionId, userId: authedUser, workspaceId, commandId });
    if (active) {
      return this.executeIdempotentAbort(active, 'registry_abort');
    }

    const now = Date.now();
    this.pruneExpiredUnresolved(now);
    const unresolved = this.resolveScopedFromMap(
      this.unresolvedByCommandId,
      { sessionId, userId: authedUser, workspaceId, commandId },
      authedUser
    );
    if (unresolved) {
      return {
        commandId: unresolved.commandId,
        sessionId: unresolved.sessionId,
        workspaceId: unresolved.workspaceId,
        executionId: unresolved.executionId,
        found: true,
        abortRequested: true,
        localWaitCancelled: true,
        remoteTerminated: false,
        status: unresolved.status,
        terminationState: unresolved.terminationState,
        retainedUnresolved: true,
        detail: unresolved.detail,
      };
    }

    this.pruneExpiredCompleted(now);
    const completed = this.resolveScopedFromMap(
      this.completedByCommandId,
      { sessionId, userId: authedUser, workspaceId, commandId },
      authedUser
    );
    if (completed) {
      return {
        commandId: completed.commandId,
        sessionId: completed.sessionId,
        workspaceId: completed.workspaceId,
        executionId: completed.executionId,
        found: true,
        abortRequested: false,
        localWaitCancelled: false,
        remoteTerminated: false,
        status: 'already_completed',
        terminationState: 'not_applicable',
        retainedUnresolved: false,
        detail: 'Command already completed before abort request arrived.',
      };
    }

    return {
      commandId,
      sessionId,
      workspaceId,
      found: false,
      abortRequested: false,
      localWaitCancelled: false,
      remoteTerminated: false,
      status: 'not_found',
      terminationState: 'not_applicable',
      retainedUnresolved: false,
      detail: 'No active or unresolved command matching the requested scope.',
    };
  }

  public async abort(
    sessionId: string,
    userId: string,
    workspaceId?: string,
    commandId?: string
  ): Promise<boolean> {
    const outcome = await this.abortWithOutcome(sessionId, userId, workspaceId, commandId);
    return outcome.remoteTerminated;
  }

  public async abortByExecutionOrWorkspace(
    userId: string,
    target: { executionId?: string; workspaceId?: string }
  ): Promise<BulkCancellationResult> {
    const authedUser = this.assertAuthenticatedUserId(userId);
    if (!target.executionId && !target.workspaceId) {
      return {
        attempted: 0,
        confirmed: 0,
        unconfirmed: 0,
        unknown: 0,
        failed: 0,
        alreadyCompleted: 0,
        remoteTerminated: false,
        localStopped: false,
        results: [],
      };
    }

    const results: CommandCancellationResult[] = [];
    for (const entry of Array.from(this.entriesByCommandId.values())) {
      if (entry.userId !== authedUser) continue;
      const matchesExecution = Boolean(target.executionId && entry.executionId === target.executionId);
      const matchesWorkspace = Boolean(target.workspaceId && entry.workspaceId === target.workspaceId);
      if (matchesExecution || matchesWorkspace) {
        const outcome = await this.executeIdempotentAbort(entry, 'execution_stop');
        results.push(outcome);
      }
    }

    let confirmed = 0;
    let unconfirmed = 0;
    let unknown = 0;
    let failed = 0;
    let alreadyCompleted = 0;
    for (const r of results) {
      switch (r.status) {
        case 'terminated':
          confirmed++;
          break;
        case 'unconfirmed':
          unconfirmed++;
          break;
        case 'unknown':
          unknown++;
          break;
        case 'failed':
          failed++;
          break;
        case 'already_completed':
          alreadyCompleted++;
          break;
        default:
          break;
      }
    }

    const attempted = results.length;
    const remoteTerminated = confirmed > 0 && unconfirmed === 0 && unknown === 0 && failed === 0;
    return {
      attempted,
      confirmed,
      unconfirmed,
      unknown,
      failed,
      alreadyCompleted,
      remoteTerminated,
      localStopped: attempted > 0,
      results,
    };
  }

  /**
   * Records that an execution timed out or ended without confirmed remote termination so
   * operators/diagnostics still observe it until the background remote promise settles or TTL expires.
   */
  public markUnresolved(
    commandId: string,
    report: {
      userId: string;
      status: 'unconfirmed' | 'unknown' | 'failed';
      terminationState: TerminationState;
      detail: string;
      sessionId?: string;
      workspaceId?: string;
      executionId?: string;
      sandboxId?: string;
      pid?: number;
      command?: string;
    }
  ): void {
    const authedUser = this.assertAuthenticatedUserId(report.userId);
    const active = this.entriesByCommandId.get(commandId);
    if (active && active.userId !== authedUser) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Cannot update an active command belonging to another user.',
        { statusCode: 403 }
      );
    }
    this.recordUnresolved(
      {
        commandId,
        sessionId: active?.sessionId ?? report.sessionId ?? '',
        userId: authedUser,
        workspaceId: active?.workspaceId ?? report.workspaceId ?? '',
        executionId: active?.executionId ?? report.executionId,
        sandboxId: active?.sandboxId ?? report.sandboxId,
        pid: active?.pid ?? report.pid,
        command: active?.command ?? report.command ?? '',
      },
      report.status,
      report.terminationState,
      report.detail
    );
  }

  /**
   * Reconciles a previously unresolved command once its lingering remote provider promise
   * or late-handle termination actually completes.
   */
  public reconcileSettlement(commandId: string): boolean {
    this.pruneExpiredUnresolved();
    return this.unresolvedByCommandId.delete(commandId);
  }

  /**
   * Marks a command as having completed normally before any abort happened, enabling
   * accurate `already_completed` classification when queried shortly afterward.
   */
  public markCompleted(commandId: string, userId?: string): void {
    const entry = this.entriesByCommandId.get(commandId);
    if (!entry) return;
    if (userId && entry.userId !== userId) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Cannot mark a command belonging to another user as completed.',
        { statusCode: 403 }
      );
    }
    if (entry.abortRequested) return;
    const now = Date.now();
    this.pruneExpiredCompleted(now);
    this.completedByCommandId.set(commandId, {
      commandId,
      sessionId: entry.sessionId,
      userId: entry.userId,
      workspaceId: entry.workspaceId,
      executionId: entry.executionId,
      completedAt: now,
      expiresAt: now + this.completedTtlMs,
    });
    this.unresolvedByCommandId.delete(commandId);
    this.removeByCommandId(commandId);
    this.pruneExpiredCompleted(now);
  }

  public getUnresolvedCommands(userId: string, workspaceId?: string): UnresolvedCommandEntry[] {
    const authedUser = this.assertAuthenticatedUserId(userId);
    this.pruneExpiredUnresolved();
    const list: UnresolvedCommandEntry[] = [];
    for (const item of this.unresolvedByCommandId.values()) {
      if (item.userId !== authedUser) continue;
      if (workspaceId && item.workspaceId !== workspaceId) continue;
      list.push(item);
    }
    return list;
  }

  public countUnresolved(): number {
    this.pruneExpiredUnresolved();
    return this.unresolvedByCommandId.size;
  }

  public clearUnresolvedByWorkspace(userId: string, workspaceId: string): number {
    const authedUser = this.assertAuthenticatedUserId(userId);
    let removed = 0;
    for (const [id, item] of this.unresolvedByCommandId.entries()) {
      if (item.userId === authedUser && item.workspaceId === workspaceId) {
        this.unresolvedByCommandId.delete(id);
        removed++;
      }
    }
    return removed;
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
    this.unresolvedByCommandId.clear();
    this.completedByCommandId.clear();
  }
}

export const activeCommandRegistry = new ActiveCommandRegistry();
