/**
 * Purpose: Fail-closed E2B Cloud Sandbox implementation of Workspace.
 * Zero host child_process, zero host fs reads/writes, zero local memory fallback.
 */
import path from 'path';
import type { Workspace } from '../../agent/workspace/Workspace.js';
import type { WorkspaceFile as DomainWorkspaceFile } from '../../agent/workspace/WorkspaceFile.js';
import type { WorkspaceState } from '../../agent/workspace/WorkspaceState.js';
import {
  type CommandTerminationReport,
  SandboxExecutionError,
  type SandboxCodeExecutionOptions,
  type SandboxHandle,
  type TerminationTrigger,
} from '../../agent/workspace/SandboxContract.js';
import {
  type CommandResult,
  type RunCommandOptions,
  type WorkspaceDirectoryEntry,
  type WorkspaceDirectoryListing,
  type WorkspaceEdit,
  type WorkspaceFile,
  WorkspacePathError,
  type WorkspaceRef,
} from '../../agent/workspace/WorkspaceTypes.js';
import {
  DEFAULT_SANDBOX_IDLE_TIMEOUT_MS,
  DEFAULT_SANDBOX_ROOT,
  MAX_FILE_BYTES,
  MAX_OUTPUT_BYTES,
  assertSandboxConfigEnabled,
  clampCommandTimeoutMs,
  type ResolvedSandboxConfig,
} from '../config/sandboxConfig.js';
import { activeCommandRegistry } from './activeCommandRegistry.js';
import { BoundedStreamAccumulator } from './boundedOutput.js';
import {
  assertNoSymlinkEntry,
  assertValidWorkspaceId,
  getSandboxAncestorPaths,
  isSandboxDirectoryEntry,
  isSandboxNotFoundError,
  redactSandboxSecrets,
  resolveSandboxWorkspacePath,
  sanitizeSandboxEnv,
  toRelativeSandboxPath,
} from './workspacePolicy.js';

export interface E2BSandboxLike {
  sandboxId?: string;
  isRunning?(opts?: { requestTimeoutMs?: number }): Promise<boolean>;
  kill?(opts?: { requestTimeoutMs?: number }): Promise<void>;
  files: {
    read(path: string, opts?: { format?: 'text' }): Promise<string>;
    write(path: string, data: string): Promise<unknown>;
    list(path: string): Promise<Array<{ name: string; path?: string; type?: unknown; size?: number; symlinkTarget?: string }>>;
    makeDir(path: string): Promise<unknown>;
    remove(path: string): Promise<unknown>;
    exists?(path: string): Promise<boolean>;
    getInfo?(path: string): Promise<{ name?: string; path?: string; type?: unknown; size?: number; symlinkTarget?: string }>;
  };
  commands: {
    run(
      cmd: string,
      opts?: {
        cwd?: string;
        envs?: Record<string, string>;
        timeoutMs?: number;
        background?: boolean;
        stdin?: boolean;
        onStdout?: (data: string) => void;
        onStderr?: (data: string) => void;
      }
    ): Promise<any>;
    kill?(pid: number): Promise<boolean>;
    sendStdin?(pid: number, data: string): Promise<void>;
  };
  runCode?(
    code: string,
    opts?: {
      language?: string;
      timeoutMs?: number;
      envs?: Record<string, string>;
      onStdout?: (msg: { line?: string } | string) => void;
      onStderr?: (msg: { line?: string } | string) => void;
    }
  ): Promise<{
    logs?: { stdout?: string[]; stderr?: string[] };
    text?: string;
    error?: { name?: string; value?: string; traceback?: string };
    results?: Array<{ text?: string; png?: string; html?: string }>;
  }>;
}

export type E2BSandboxFactory = (opts: {
  apiKey: string;
  timeoutMs: number;
  workspaceId: string;
}) => Promise<E2BSandboxLike>;

export interface E2BWorkspaceOptions {
  apiKey?: string;
  workingDirectory?: string;
  initialFiles?: DomainWorkspaceFile[];
  timeoutMs?: number;
  ownerUserId?: string;
  env?: Record<string, string | undefined>;
  configResolver?: () => ResolvedSandboxConfig;
  sandboxFactory?: E2BSandboxFactory;
}

const SUPPORTED_CODE_LANGUAGES: Record<string, string> = {
  python: 'python',
  py: 'python',
  javascript: 'javascript',
  js: 'javascript',
  typescript: 'typescript',
  ts: 'typescript',
  bash: 'bash',
  sh: 'bash',
};

async function defaultE2BSandboxFactory(opts: {
  apiKey: string;
  timeoutMs: number;
}): Promise<E2BSandboxLike> {
  const { Sandbox } = await import('@e2b/code-interpreter');
  return (await Sandbox.create({
    apiKey: opts.apiKey,
    timeoutMs: opts.timeoutMs,
  })) as unknown as E2BSandboxLike;
}

export type ProviderKillMethod = 'handle.kill' | 'commands.kill' | 'sandbox.kill';

/**
 * Races an async provider lifecycle call against a bounded unref'd timeout.
 */
async function withBoundedTimeout<T>(
  promise: Promise<T>,
  ms = 2000,
  label = 'kill()'
): Promise<T> {
  let killTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        killTimer = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms);
        if (typeof killTimer.unref === 'function') killTimer.unref();
      }),
    ]);
  } finally {
    if (killTimer) clearTimeout(killTimer);
  }
}

/**
 * Authoritative interpreter of E2B termination responses against the installed SDK contract:
 * - `handle.kill()` and `commands.kill(pid)` in `e2b@2.24.0` return `Promise<boolean>`
 *   (`true` = killed, `false` = not found / unconfirmed, throws on error). Neither `undefined`,
 *   `null`, nor non-boolean values are documented confirmations and must classify as `unknown`.
 * - `sandbox.kill()` in `e2b@2.24.0` (`@e2b/code-interpreter@2.5.0`) is typed `Promise<void>`:
 *   resolving `undefined` (or `true`) confirms HTTP termination, `false` is unconfirmed, and
 *   any unexpected value (`null`, string, number, object) fails closed as `unknown`.
 */
export function classifyProviderKillResult(
  method: ProviderKillMethod,
  res: unknown,
  trigger?: TerminationTrigger,
  attemptedAt: number = Date.now()
): CommandTerminationReport {
  const settledAt = Date.now();

  if (method === 'handle.kill' || method === 'commands.kill') {
    if (res === true) {
      return {
        confirmed: true,
        state: 'confirmed',
        detail: `Provider ${method}() explicitly returned true.`,
        trigger,
        attemptedAt,
        settledAt,
        providerSupported: true,
      };
    }
    if (res === false) {
      return {
        confirmed: false,
        state: 'unconfirmed',
        detail: `Provider ${method}() returned false (process not found or already exited).`,
        trigger,
        attemptedAt,
        settledAt,
        providerSupported: true,
      };
    }
    const receivedType = res === null ? 'null' : typeof res;
    return {
      confirmed: false,
      state: 'unknown',
      detail: `Provider ${method}() returned unexpected ${receivedType} without boolean termination confirmation.`,
      trigger,
      attemptedAt,
      settledAt,
      providerSupported: false,
    };
  }

  // method === 'sandbox.kill' (documented Promise<void> resolving undefined on HTTP 2xx/404)
  if (res === undefined || res === true) {
    return {
      confirmed: true,
      state: 'confirmed',
      detail:
        res === undefined
          ? 'Provider sandbox.kill() resolved void per documented E2B Promise<void> contract.'
          : 'Provider sandbox.kill() explicitly returned true.',
      trigger,
      attemptedAt,
      settledAt,
      providerSupported: true,
    };
  }
  if (res === false) {
    return {
      confirmed: false,
      state: 'unconfirmed',
      detail: 'Provider sandbox.kill() returned false.',
      trigger,
      attemptedAt,
      settledAt,
      providerSupported: true,
    };
  }

  const receivedType = res === null ? 'null' : typeof res;
  return {
    confirmed: false,
    state: 'unknown',
    detail: `Provider sandbox.kill() returned unexpected ${receivedType} without confirmation.`,
    trigger,
    attemptedAt,
    settledAt,
    providerSupported: false,
  };
}

/**
 * Returns true ONLY when a `handle.wait()` rejection represents an actual process exit
 * (`CommandExitError` / numeric `exitCode`), never for network disconnects, RPC failures,
 * or timeouts where the remote process may still be running.
 */
export function didRemoteProcessActuallyExitOnWaitError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as {
    name?: unknown;
    exitCode?: unknown;
    result?: { exitCode?: unknown } | null;
  };
  if (anyErr.name === 'CommandExitError') return true;
  if (typeof anyErr.exitCode === 'number' && Number.isFinite(anyErr.exitCode)) return true;
  if (
    anyErr.result &&
    typeof anyErr.result === 'object' &&
    typeof anyErr.result.exitCode === 'number' &&
    Number.isFinite(anyErr.result.exitCode)
  ) {
    return true;
  }
  return false;
}

export class E2BWorkspace implements Workspace, SandboxHandle {
  public readonly id: string;
  public readonly workspaceId: string;
  public readonly provider = 'e2b' as const;
  public readonly createdAt: number;
  public readonly ownerUserId?: string;
  public state: WorkspaceState;
  public workingDirectory: string;

  private sandbox: E2BSandboxLike | null = null;
  private sandboxIdValue: string;
  private explicitApiKey?: string;
  private idleTimeoutMs: number;
  private initialFiles: DomainWorkspaceFile[];
  private initialFilesApplied = false;
  private isDestroyed = false;
  private sandboxConnectPromise: Promise<E2BSandboxLike> | null = null;
  private envSource?: Record<string, string | undefined>;
  private configResolver?: () => ResolvedSandboxConfig;
  private sandboxFactory: E2BSandboxFactory;
  private readonly observedUserIds = new Set<string>();

  constructor(id: string, options: E2BWorkspaceOptions = {}) {
    this.id = assertValidWorkspaceId(id);
    this.workspaceId = this.id;
    this.ownerUserId = options.ownerUserId;
    if (options.ownerUserId && options.ownerUserId !== 'default_user') {
      this.observedUserIds.add(options.ownerUserId);
    }
    this.createdAt = Date.now();
    this.sandboxIdValue = `pending_${this.id}`;
    this.explicitApiKey = options.apiKey;
    this.idleTimeoutMs = options.timeoutMs ?? DEFAULT_SANDBOX_IDLE_TIMEOUT_MS;
    this.initialFiles = options.initialFiles ? [...options.initialFiles] : [];
    this.envSource = options.env;
    this.configResolver = options.configResolver;
    this.sandboxFactory = options.sandboxFactory ?? defaultE2BSandboxFactory;

    const requestedWd = options.workingDirectory || DEFAULT_SANDBOX_ROOT;
    this.workingDirectory = resolveSandboxWorkspacePath(requestedWd, DEFAULT_SANDBOX_ROOT, {
      allowRoot: true,
    });
    this.state = {
      currentDirectory: this.workingDirectory,
    };
  }

  public get sandboxId(): string {
    return this.sandbox?.sandboxId || this.sandboxIdValue;
  }

  public getId(): string {
    return this.id;
  }

  public getRef(): WorkspaceRef {
    return {
      id: this.id,
      name: `E2BWorkspace-${this.id}`,
      workingDirectory: this.workingDirectory,
      createdAt: this.createdAt,
      metadata: {
        provider: 'e2b',
        ownerUserId: this.ownerUserId,
        sandboxId: this.sandboxId,
        isConnected: Boolean(this.sandbox),
      },
    };
  }

  public getWorkingDirectory(): string {
    return this.workingDirectory;
  }

  public async isAlive(): Promise<boolean> {
    if (this.isDestroyed || !this.sandbox) return false;
    try {
      if (typeof this.sandbox.isRunning === 'function') {
        return await this.sandbox.isRunning({ requestTimeoutMs: 5000 });
      }
      return true;
    } catch {
      return false;
    }
  }

  public async destroy(): Promise<void> {
    await this.cleanup();
  }

  private assertConfigEnabled(): ResolvedSandboxConfig & { apiKey: string } {
    if (this.configResolver) {
      const cfg = this.configResolver();
      if (!cfg.enabled || !cfg.apiKey) {
        const code = cfg.errorCode ?? 'EXECUTION_DISABLED';
        throw new SandboxExecutionError(
          code,
          cfg.reason || 'Sandbox execution is disabled or misconfigured.',
          { statusCode: code === 'SANDBOX_PROVIDER_UNSUPPORTED' ? 400 : 503 }
        );
      }
      return cfg as ResolvedSandboxConfig & { apiKey: string };
    }

    const effectiveEnv = this.explicitApiKey
      ? { ...(this.envSource ?? process.env), E2B_API_KEY: this.explicitApiKey }
      : this.envSource ?? process.env;
    return assertSandboxConfigEnabled(effectiveEnv);
  }

  private ensureNotDestroyed(): void {
    if (this.isDestroyed) {
      throw new SandboxExecutionError(
        'SANDBOX_EXPIRED',
        `Workspace ${this.id} has been terminated and can no longer execute operations.`,
        { statusCode: 503 }
      );
    }
  }

  private normalizePath(inputPath: string, options?: { allowRoot?: boolean }): string {
    return resolveSandboxWorkspacePath(inputPath, this.workingDirectory, options);
  }

  private toRelativePath(absolutePath: string): string {
    return toRelativeSandboxPath(absolutePath, this.workingDirectory);
  }

  private mapSandboxFailure(err: unknown, context: string): never {
    if (err instanceof SandboxExecutionError || err instanceof WorkspacePathError) {
      throw err;
    }
    const rawMsg = redactSandboxSecrets(
      err instanceof Error ? err.message : String(err || 'Sandbox operation failed'),
      [this.explicitApiKey]
    );
    const lower = rawMsg.toLowerCase();

    if (
      lower.includes('expired') ||
      lower.includes('not running') ||
      lower.includes('sandbox not found') ||
      lower.includes('closed') ||
      lower.includes('terminated')
    ) {
      this.sandbox = null;
      throw new SandboxExecutionError(
        'SANDBOX_EXPIRED',
        `Cloud sandbox session expired during ${context}: ${rawMsg}`,
        { statusCode: 503, cause: err }
      );
    }

    if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('deadline')) {
      throw new SandboxExecutionError(
        'EXECUTION_TIMEOUT',
        `Sandbox operation timed out during ${context}: ${rawMsg}`,
        { statusCode: 504, cause: err }
      );
    }

    if (lower.includes('abort') || lower.includes('cancel') || lower.includes('sigkill')) {
      throw new SandboxExecutionError(
        'EXECUTION_CANCELLED',
        `Sandbox execution was cancelled during ${context}.`,
        { statusCode: 499, cause: err }
      );
    }

    throw new SandboxExecutionError(
      'SANDBOX_UNAVAILABLE',
      `Cloud sandbox failed during ${context}: ${rawMsg}`,
      { statusCode: 503, cause: err }
    );
  }

  private async getSandbox(): Promise<E2BSandboxLike> {
    this.ensureNotDestroyed();
    const cfg = this.assertConfigEnabled();

    if (this.sandbox) {
      if (typeof this.sandbox.isRunning === 'function') {
        const alive = await this.sandbox.isRunning({ requestTimeoutMs: 5000 }).catch(() => false);
        if (!alive) {
          this.sandbox = null;
          throw new SandboxExecutionError(
            'SANDBOX_EXPIRED',
            `Cloud sandbox for workspace ${this.id} expired or disconnected.`,
            { statusCode: 503 }
          );
        }
      }
      return this.sandbox;
    }

    if (this.sandboxConnectPromise) {
      return this.sandboxConnectPromise;
    }

    this.sandboxConnectPromise = (async () => {
      try {
        const created = await this.sandboxFactory({
          apiKey: cfg.apiKey,
          timeoutMs: this.idleTimeoutMs,
          workspaceId: this.id,
        });
        if (!created || !created.files || !created.commands) {
          throw new SandboxExecutionError(
            'SANDBOX_CREATION_FAILED',
            'Sandbox provider returned an invalid sandbox handle.',
            { statusCode: 503 }
          );
        }

        this.sandbox = created;
        this.sandboxIdValue = created.sandboxId || `e2b_${this.id}`;

        await created.files.makeDir(this.workingDirectory);
        const rootSafety = await this.verifyTargetSafety(created, this.workingDirectory, '.', {
          allowMissing: false,
        });
        if (!rootSafety.exists || !rootSafety.isDirectory) {
          throw new SandboxExecutionError(
            'SANDBOX_CREATION_FAILED',
            `Sandbox workspace root could not be verified as a safe directory: ${this.workingDirectory}`,
            { statusCode: 503 }
          );
        }

        if (!this.initialFilesApplied && this.initialFiles.length > 0) {
          this.initialFilesApplied = true;
          for (const file of this.initialFiles) {
            const target = this.normalizePath(file.path);
            const byteLen = Buffer.byteLength(file.content || '', 'utf8');
            if (byteLen > MAX_FILE_BYTES) {
              throw new SandboxExecutionError(
                'RESOURCE_LIMIT_EXCEEDED',
                `Initial file exceeds maximum allowed size (${MAX_FILE_BYTES} bytes): ${file.path}`,
                { statusCode: 400 }
              );
            }
            const safety = await this.verifyTargetSafety(created, target, file.path, {
              allowMissing: true,
            });
            if (safety.exists && safety.isDirectory) {
              throw new WorkspacePathError(
                `Initial file path collides with existing directory: ${file.path}`,
                file.path
              );
            }
            const parentDir = path.posix.dirname(target);
            if (parentDir && parentDir !== '/' && parentDir !== this.workingDirectory) {
              await created.files.makeDir(parentDir);
            }
            await created.files.write(target, file.content || '');
          }
        }

        return created;
      } catch (err) {
        if (err instanceof SandboxExecutionError || err instanceof WorkspacePathError) {
          throw err;
        }
        const safeMsg = redactSandboxSecrets(
          err instanceof Error ? err.message : String(err || 'Unknown sandbox creation error'),
          [cfg.apiKey]
        );
        throw new SandboxExecutionError(
          'SANDBOX_CREATION_FAILED',
          `Failed to provision cloud E2B sandbox for workspace ${this.id}: ${safeMsg}`,
          { statusCode: 503, cause: err }
        );
      } finally {
        this.sandboxConnectPromise = null;
      }
    })();

    return this.sandboxConnectPromise;
  }

  private async verifyTargetSafety(
    sandbox: E2BSandboxLike,
    resolvedPath: string,
    requestedPath: string,
    options?: { allowMissing?: boolean }
  ): Promise<{ exists: boolean; isDirectory: boolean; size?: number }> {
    if (typeof sandbox.files?.getInfo !== 'function') {
      throw new SandboxExecutionError(
        'SANDBOX_CAPABILITY_UNSUPPORTED',
        'Sandbox filesystem metadata inspection (files.getInfo) is unavailable; failing closed.',
        { statusCode: 503 }
      );
    }

    const allowMissing = options?.allowMissing ?? true;
    const ancestors = getSandboxAncestorPaths(resolvedPath, this.workingDirectory);

    // 1. Validate workspace root and every existing ancestor component down to parent of target.
    for (let i = 0; i < ancestors.length; i++) {
      const ancestorPath = ancestors[i];
      try {
        const ancestorInfo = await sandbox.files.getInfo(ancestorPath);
        assertNoSymlinkEntry(ancestorInfo, i === 0 ? ancestorPath : requestedPath, {
          requireKnownType: true,
        });
        if (!isSandboxDirectoryEntry(ancestorInfo)) {
          throw new WorkspacePathError(
            `Parent path component is not a directory: ${ancestorPath}`,
            requestedPath
          );
        }
      } catch (err) {
        if (err instanceof WorkspacePathError || err instanceof SandboxExecutionError) {
          throw err;
        }
        if (isSandboxNotFoundError(err)) {
          if (i === 0) {
            throw new SandboxExecutionError(
              'SANDBOX_UNAVAILABLE',
              `Sandbox workspace root metadata not found: ${this.workingDirectory}`,
              { statusCode: 503, cause: err }
            );
          }
          return { exists: false, isDirectory: false };
        }
        return this.mapSandboxFailure(err, 'ancestor path inspection');
      }
    }

    if (resolvedPath === this.workingDirectory) {
      return { exists: true, isDirectory: true };
    }

    // 2. Inspect final target metadata and fail closed on symlinks or unknown metadata.
    try {
      const info = await sandbox.files.getInfo(resolvedPath);
      assertNoSymlinkEntry(info, requestedPath, { requireKnownType: true });
      return {
        exists: true,
        isDirectory: isSandboxDirectoryEntry(info),
        size: info?.size,
      };
    } catch (err) {
      if (err instanceof WorkspacePathError || err instanceof SandboxExecutionError) {
        throw err;
      }
      if (isSandboxNotFoundError(err)) {
        if (!allowMissing) {
          return { exists: false, isDirectory: false };
        }
        return { exists: false, isDirectory: false };
      }
      return this.mapSandboxFailure(err, 'path inspection');
    }
  }

  public async listDir(dirPath?: string): Promise<WorkspaceDirectoryListing> {
    const requested = dirPath || '.';
    const targetDir = this.normalizePath(requested, { allowRoot: true });
    const sandbox = await this.getSandbox();

    const safety = await this.verifyTargetSafety(sandbox, targetDir, requested, { allowMissing: false });
    if (!safety.exists) {
      throw new SandboxExecutionError(
        'EXECUTION_FAILED',
        `Directory not found in sandbox workspace: ${requested}`,
        { statusCode: 404 }
      );
    }
    if (!safety.isDirectory) {
      throw new SandboxExecutionError(
        'EXECUTION_FAILED',
        `Path refers to a file, not a directory: ${requested}`,
        { statusCode: 400 }
      );
    }

    try {
      const rawEntries = await sandbox.files.list(targetDir);
      const entries: WorkspaceDirectoryEntry[] = [];
      for (const e of rawEntries || []) {
        try {
          assertNoSymlinkEntry(e as { type?: unknown; symlinkTarget?: unknown; isSymlink?: unknown }, e.name, {
            requireKnownType: true,
          });
        } catch {
          continue; // Never expose or follow symlinks / indeterminate entries
        }
        const isDirectory = isSandboxDirectoryEntry(e);
        const fullPath = e.path || path.posix.join(targetDir, e.name);
        entries.push({
          name: e.name,
          path: this.toRelativePath(fullPath),
          isDirectory,
          size: e.size,
        });
      }
      return {
        path: this.toRelativePath(targetDir),
        entries,
        total: entries.length,
      };
    } catch (err) {
      this.mapSandboxFailure(err, 'listDir');
    }
  }

  public async makeDir(dirPath: string): Promise<void> {
    const target = this.normalizePath(dirPath);
    const sandbox = await this.getSandbox();
    const safety = await this.verifyTargetSafety(sandbox, target, dirPath, { allowMissing: true });
    if (safety.exists && !safety.isDirectory) {
      throw new SandboxExecutionError(
        'EXECUTION_FAILED',
        `Cannot create directory over existing file: ${dirPath}`,
        { statusCode: 400 }
      );
    }
    try {
      await sandbox.files.makeDir(target);
    } catch (err) {
      this.mapSandboxFailure(err, 'makeDir');
    }
  }

  public async deleteDir(dirPath: string, _recursive = true): Promise<void> {
    const target = this.normalizePath(dirPath);
    if (target === this.workingDirectory) {
      throw new WorkspacePathError('Cannot delete workspace root directory.', dirPath);
    }
    const sandbox = await this.getSandbox();
    const safety = await this.verifyTargetSafety(sandbox, target, dirPath, { allowMissing: false });
    if (!safety.exists) {
      throw new SandboxExecutionError(
        'EXECUTION_FAILED',
        `Directory not found for deletion: ${dirPath}`,
        { statusCode: 404 }
      );
    }
    if (!safety.isDirectory) {
      throw new SandboxExecutionError(
        'EXECUTION_FAILED',
        `Path is not a directory: ${dirPath}`,
        { statusCode: 400 }
      );
    }
    try {
      await sandbox.files.remove(target);
    } catch (err) {
      this.mapSandboxFailure(err, 'deleteDir');
    }
  }

  public async readFile(filePath: string): Promise<WorkspaceFile> {
    const target = this.normalizePath(filePath);
    const sandbox = await this.getSandbox();
    const safety = await this.verifyTargetSafety(sandbox, target, filePath);
    if (!safety.exists) {
      throw new SandboxExecutionError(
        'EXECUTION_FAILED',
        `File not found in sandbox workspace: ${filePath}`,
        { statusCode: 404 }
      );
    }
    if (safety.isDirectory) {
      throw new SandboxExecutionError(
        'EXECUTION_FAILED',
        `Path refers to a directory, not a file: ${filePath}`,
        { statusCode: 400 }
      );
    }
    if (typeof safety.size === 'number' && safety.size > MAX_FILE_BYTES) {
      throw new SandboxExecutionError(
        'RESOURCE_LIMIT_EXCEEDED',
        `File exceeds maximum readable size limit (${MAX_FILE_BYTES} bytes): ${filePath}`,
        { statusCode: 400 }
      );
    }

    try {
      const content = await sandbox.files.read(target, { format: 'text' });
      const byteLen = Buffer.byteLength(content, 'utf8');
      if (byteLen > MAX_FILE_BYTES) {
        throw new SandboxExecutionError(
          'RESOURCE_LIMIT_EXCEEDED',
          `File content exceeds maximum readable size limit (${MAX_FILE_BYTES} bytes): ${filePath}`,
          { statusCode: 400 }
        );
      }
      return {
        path: this.toRelativePath(target),
        content,
        size: byteLen,
        modifiedAt: Date.now(),
      };
    } catch (err) {
      this.mapSandboxFailure(err, 'readFile');
    }
  }

  public async writeFile(filePath: string, content: string): Promise<void> {
    const target = this.normalizePath(filePath);
    const byteLen = Buffer.byteLength(content ?? '', 'utf8');
    if (byteLen > MAX_FILE_BYTES) {
      throw new SandboxExecutionError(
        'RESOURCE_LIMIT_EXCEEDED',
        `File write exceeds maximum allowed size (${MAX_FILE_BYTES} bytes): ${filePath}`,
        { statusCode: 400 }
      );
    }

    const sandbox = await this.getSandbox();
    const safety = await this.verifyTargetSafety(sandbox, target, filePath, { allowMissing: true });
    if (safety.exists && safety.isDirectory) {
      throw new SandboxExecutionError(
        'EXECUTION_FAILED',
        `Cannot overwrite directory with file: ${filePath}`,
        { statusCode: 400 }
      );
    }

    const parentDir = path.posix.dirname(target);
    try {
      if (parentDir && parentDir !== '/' && parentDir !== this.workingDirectory) {
        await sandbox.files.makeDir(parentDir);
      }
      await sandbox.files.write(target, content ?? '');
    } catch (err) {
      this.mapSandboxFailure(err, 'writeFile');
    }
  }

  public async editFile(filePath: string, edit: WorkspaceEdit): Promise<void> {
    let existingContent = '';
    let fileExists = false;
    try {
      const existing = await this.readFile(filePath);
      existingContent = existing.content;
      fileExists = true;
    } catch (err) {
      if (err instanceof SandboxExecutionError && err.statusCode === 404) {
        fileExists = false;
      } else {
        throw err;
      }
    }

    let newContent = existingContent;
    if (edit.targetContent !== undefined && edit.replacementContent !== undefined) {
      if (!fileExists) {
        throw new SandboxExecutionError(
          'EXECUTION_FAILED',
          `Cannot replace target content: file does not exist (${filePath}).`,
          { statusCode: 404 }
        );
      }
      if (!newContent.includes(edit.targetContent)) {
        throw new SandboxExecutionError(
          'EXECUTION_FAILED',
          `Target content not found in file ${filePath}.`,
          { statusCode: 400 }
        );
      }
      newContent = newContent.replace(edit.targetContent, edit.replacementContent);
    } else if (edit.range && edit.replacementContent !== undefined) {
      if (!fileExists) {
        throw new SandboxExecutionError(
          'EXECUTION_FAILED',
          `Cannot apply line range edit: file does not exist (${filePath}).`,
          { statusCode: 404 }
        );
      }
      const lines = newContent.split('\n');
      const start = Math.max(0, edit.range.startLine - 1);
      const end = Math.min(lines.length, edit.range.endLine);
      lines.splice(start, end - start, edit.replacementContent);
      newContent = lines.join('\n');
    } else if (edit.replacementContent !== undefined) {
      newContent = edit.replacementContent;
    }

    await this.writeFile(filePath, newContent);
  }

  public async deleteFile(filePath: string): Promise<void> {
    const target = this.normalizePath(filePath);
    const sandbox = await this.getSandbox();
    const safety = await this.verifyTargetSafety(sandbox, target, filePath, { allowMissing: false });
    if (!safety.exists) {
      throw new SandboxExecutionError(
        'EXECUTION_FAILED',
        `File not found for deletion: ${filePath}`,
        { statusCode: 404 }
      );
    }
    if (safety.isDirectory) {
      throw new SandboxExecutionError(
        'EXECUTION_FAILED',
        `Path refers to a directory, not a file: ${filePath}`,
        { statusCode: 400 }
      );
    }
    try {
      await sandbox.files.remove(target);
    } catch (err) {
      this.mapSandboxFailure(err, 'deleteFile');
    }
  }

  private async terminateCommandHandle(
    handle: any,
    sandbox: E2BSandboxLike,
    activePid?: number,
    trigger?: TerminationTrigger
  ): Promise<CommandTerminationReport> {
    const attemptedAt = Date.now();

    try {
      if (handle && typeof handle.kill === 'function') {
        const res = await withBoundedTimeout(Promise.resolve(handle.kill()), 2000, 'handle.kill()');
        return classifyProviderKillResult('handle.kill', res, trigger, attemptedAt);
      }
      if (activePid !== undefined && typeof sandbox.commands.kill === 'function') {
        const res = await withBoundedTimeout(
          Promise.resolve(sandbox.commands.kill(activePid)),
          2000,
          'commands.kill()'
        );
        return classifyProviderKillResult('commands.kill', res, trigger, attemptedAt);
      }
      return {
        confirmed: false,
        state: 'unknown',
        detail: 'Provider command handle does not expose kill() termination.',
        trigger,
        attemptedAt,
        settledAt: Date.now(),
        providerSupported: false,
      };
    } catch (killErr) {
      const safeDetail = redactSandboxSecrets(
        killErr instanceof Error ? killErr.message : String(killErr || 'kill error'),
        [this.explicitApiKey]
      );
      return {
        confirmed: false,
        state: 'failed',
        detail: `Provider kill() failed: ${safeDetail}`,
        trigger,
        attemptedAt,
        settledAt: Date.now(),
        providerSupported: true,
      };
    }
  }

  private buildTerminationError(
    trigger: TerminationTrigger,
    report: CommandTerminationReport,
    timeoutMs: number,
    cause?: unknown
  ): SandboxExecutionError {
    if (trigger === 'timeout' || trigger === 'provider_wait_timeout') {
      const msg = report.confirmed
        ? `Command exceeded ${timeoutMs}ms timeout limit in cloud sandbox; remote process termination confirmed.`
        : `Command exceeded ${timeoutMs}ms timeout limit in cloud sandbox; remote process termination is ${report.state} (${report.detail}).`;
      return new SandboxExecutionError('EXECUTION_TIMEOUT', msg, {
        statusCode: 504,
        cause,
        details: {
          timeoutMs,
          trigger,
          terminationState: report.state,
          terminationConfirmed: report.confirmed,
          terminationDetail: report.detail,
          providerCancellationSupported: report.providerSupported,
        },
      });
    }

    const msg = report.confirmed
      ? 'Command execution was cancelled; remote process termination confirmed.'
      : `Command execution was cancelled; remote process termination is ${report.state} (${report.detail}).`;
    return new SandboxExecutionError('EXECUTION_CANCELLED', msg, {
      statusCode: 499,
      cause,
      details: {
        trigger,
        terminationState: report.state,
        terminationConfirmed: report.confirmed,
        terminationDetail: report.detail,
        providerCancellationSupported: report.providerSupported,
      },
    });
  }

  public async runCommand(
    command: string,
    options?: RunCommandOptions & { userId?: string; executionId?: string }
  ): Promise<CommandResult> {
    this.ensureNotDestroyed();
    this.assertConfigEnabled();
    if (!command || typeof command !== 'string' || !command.trim()) {
      throw new SandboxExecutionError('EXECUTION_FAILED', 'Command must be a non-empty string.', {
        statusCode: 400,
      });
    }

    if (options?.signal?.aborted) {
      throw new SandboxExecutionError(
        'EXECUTION_CANCELLED',
        'Command execution was cancelled before starting; termination confirmed.',
        {
          statusCode: 499,
          details: { terminationState: 'confirmed', terminationConfirmed: true },
        }
      );
    }

    const startTime = Date.now();
    const targetCwd = options?.cwd
      ? this.normalizePath(options.cwd, { allowRoot: true })
      : this.workingDirectory;
    const timeoutMs = clampCommandTimeoutMs(options?.timeoutMs);
    const envs = sanitizeSandboxEnv(options?.env, this.workingDirectory);
    const sessionId = options?.sessionId;
    const effectiveUserId = options?.userId || this.ownerUserId;
    if (effectiveUserId && effectiveUserId !== 'default_user') {
      this.observedUserIds.add(effectiveUserId);
    }

    let reservedCommandId: string | undefined;
    let startupAbortRequested = false;
    let startupAbortCallback: ((trigger: TerminationTrigger) => void) | null = null;

    if (sessionId) {
      if (!effectiveUserId || effectiveUserId === 'default_user') {
        throw new SandboxExecutionError(
          'WORKSPACE_ACCESS_DENIED',
          'Authenticated user identity is required for session-scoped command execution.',
          { statusCode: 403 }
        );
      }
      // Reserve slot BEFORE provisioning or spawning cloud command so duplicates reject without orphan processes
      reservedCommandId = activeCommandRegistry.reserve({
        sessionId,
        userId: effectiveUserId,
        workspaceId: this.id,
        executionId: options?.executionId,
        command,
        startedAt: startTime,
        onAbortRequested: (trigger) => {
          startupAbortRequested = true;
          startupAbortCallback?.(trigger);
        },
      });
    }

    let sandbox: E2BSandboxLike;
    try {
      sandbox = await this.getSandbox();
      if (startupAbortRequested || options?.signal?.aborted) {
        throw new SandboxExecutionError(
          'EXECUTION_CANCELLED',
          'Command execution was cancelled before sandbox launch; termination confirmed.',
          {
            statusCode: 499,
            details: { terminationState: 'confirmed', terminationConfirmed: true },
          }
        );
      }
    } catch (err) {
      if (reservedCommandId) {
        activeCommandRegistry.removeByCommandId(reservedCommandId, effectiveUserId);
      }
      throw err;
    }

    const stdoutStream = new BoundedStreamAccumulator({
      maxBytes: MAX_OUTPUT_BYTES,
      extraSecrets: [this.explicitApiKey],
      onEmit: options?.onStdout,
    });
    const stderrStream = new BoundedStreamAccumulator({
      maxBytes: MAX_OUTPUT_BYTES,
      extraSecrets: [this.explicitApiKey],
      onEmit: options?.onStderr,
    });

    let startupTimer: ReturnType<typeof setTimeout> | null = null;
    let waitTimer: ReturnType<typeof setTimeout> | null = null;
    let removeStartupSignalListener: (() => void) | null = null;
    let removeWaitSignalListener: (() => void) | null = null;
    let attachedHandle: any = null;
    let activePid: number | undefined;
    let inFlightTermination: Promise<CommandTerminationReport> | null = null;
    let firstTerminationTrigger: TerminationTrigger | null = null;
    let startupAbandoned = false;
    let startupRejector: ((err: SandboxExecutionError) => void) | null = null;
    let waitRejector: ((err: SandboxExecutionError) => void) | null = null;
    let localWaitSettled = false;

    const recordUnresolvedIfNeeded = (report: CommandTerminationReport) => {
      if (!report.confirmed && reservedCommandId && sessionId && effectiveUserId) {
        activeCommandRegistry.markUnresolved(reservedCommandId, {
          userId: effectiveUserId,
          status:
            report.state === 'unconfirmed'
              ? 'unconfirmed'
              : report.state === 'failed'
              ? 'failed'
              : 'unknown',
          terminationState: report.state,
          detail: report.detail,
          sessionId,
          workspaceId: this.id,
          executionId: options?.executionId,
          sandboxId: this.sandboxId,
          pid: activePid,
          command,
        });
      }
    };

    // Single shared per-command termination coordinator: guarantees handle.kill() is called at most once
    // across AbortSignal, registry abort, execution stop, timeout, provider_wait_timeout, and late handle cleanup.
    const coordinateTermination = async (
      trigger: TerminationTrigger,
      cause?: unknown
    ): Promise<CommandTerminationReport> => {
      stdoutStream.close();
      stderrStream.close();

      if (!firstTerminationTrigger) {
        firstTerminationTrigger = trigger;
      }
      const effectiveTrigger = firstTerminationTrigger;

      if (attachedHandle) {
        if (!inFlightTermination) {
          inFlightTermination = this.terminateCommandHandle(
            attachedHandle,
            sandbox,
            activePid,
            effectiveTrigger
          );
        }
        const report = await inFlightTermination;
        recordUnresolvedIfNeeded(report);
        const termErr = this.buildTerminationError(effectiveTrigger, report, timeoutMs, cause);
        if (!localWaitSettled && waitRejector) {
          waitRejector(termErr);
        }
        return report;
      }

      // Startup phase before handle resolved: reject startup wait immediately and arm late-handle termination
      startupAbandoned = true;
      const now = Date.now();
      const startupReport: CommandTerminationReport = {
        confirmed: false,
        state: 'unknown',
        detail:
          effectiveTrigger === 'timeout'
            ? `Command startup exceeded ${timeoutMs}ms timeout limit before handle resolved; remote process state is unknown.`
            : 'Command execution was cancelled during startup before remote handle resolved; late-handle cleanup armed.',
        trigger: effectiveTrigger,
        attemptedAt: now,
        settledAt: now,
      };
      recordUnresolvedIfNeeded(startupReport);
      if (startupRejector) {
        startupRejector(this.buildTerminationError(effectiveTrigger, startupReport, timeoutMs, cause));
      }
      return startupReport;
    };

    startupAbortCallback = (trigger: TerminationTrigger) => {
      void coordinateTermination(trigger);
    };

    try {
      const runPromise = Promise.resolve(
        sandbox.commands.run(command, {
          cwd: targetCwd,
          envs,
          timeoutMs,
          background: true,
          stdin: Boolean(sessionId),
          onStdout: (data: string) => stdoutStream.push(data),
          onStderr: (data: string) => stderrStream.push(data),
        })
      );

      // Guard against late handle resolution after startup timeout or abort using the SAME coordinator
      runPromise
        .then(async (lateHandle) => {
          if (startupAbandoned && lateHandle) {
            attachedHandle = lateHandle;
            activePid = typeof lateHandle.pid === 'number' ? lateHandle.pid : undefined;
            if (!inFlightTermination) {
              inFlightTermination = this.terminateCommandHandle(
                lateHandle,
                sandbox,
                activePid,
                firstTerminationTrigger ?? 'startup_abort'
              );
            }
            const lateReport = await inFlightTermination;
            if (reservedCommandId && lateReport.confirmed) {
              activeCommandRegistry.reconcileSettlement(reservedCommandId);
            }
            if (typeof lateHandle.wait === 'function') {
              Promise.resolve(lateHandle.wait())
                .then(() => {
                  if (reservedCommandId) {
                    activeCommandRegistry.reconcileSettlement(reservedCommandId);
                  }
                })
                .catch((waitErr) => {
                  if (reservedCommandId && didRemoteProcessActuallyExitOnWaitError(waitErr)) {
                    activeCommandRegistry.reconcileSettlement(reservedCommandId);
                  }
                });
            }
          }
        })
        .catch(() => {});

      const handle = await new Promise<any>((resolve, reject) => {
        let settledStartup = false;
        const rejectStartup = (err: unknown) => {
          if (settledStartup) return;
          settledStartup = true;
          if (startupTimer) {
            clearTimeout(startupTimer);
            startupTimer = null;
          }
          if (removeStartupSignalListener) {
            removeStartupSignalListener();
            removeStartupSignalListener = null;
          }
          reject(err);
        };
        const resolveStartup = (h: any) => {
          if (settledStartup || startupAbandoned || firstTerminationTrigger !== null) return;
          settledStartup = true;
          if (startupTimer) {
            clearTimeout(startupTimer);
            startupTimer = null;
          }
          if (removeStartupSignalListener) {
            removeStartupSignalListener();
            removeStartupSignalListener = null;
          }
          resolve(h);
        };

        startupRejector = (err) => rejectStartup(err);

        if (startupAbortRequested) {
          void coordinateTermination('startup_abort');
          return;
        }

        const onStartSignalAbort = () => {
          void coordinateTermination('abort_signal');
        };

        if (options?.signal) {
          if (options.signal.aborted) {
            onStartSignalAbort();
            return;
          }
          options.signal.addEventListener('abort', onStartSignalAbort, { once: true });
          removeStartupSignalListener = () =>
            options.signal?.removeEventListener('abort', onStartSignalAbort);
        }

        startupTimer = setTimeout(() => {
          void coordinateTermination('timeout');
        }, timeoutMs);

        runPromise
          .then(resolveStartup)
          .catch((err) => rejectStartup(err));
      });

      attachedHandle = handle;

      // Handle both E2B v2 CommandHandle (background: true -> handle.wait()) and simpler mock synchronous results
      if (handle && typeof handle.wait === 'function') {
        activePid = typeof handle.pid === 'number' ? handle.pid : undefined;

        if (reservedCommandId && sessionId && effectiveUserId) {
          const { abortRequested } = activeCommandRegistry.attachHandle(reservedCommandId, {
            sandboxId: this.sandboxId,
            pid: activePid,
            supportsStdin: typeof handle.sendStdin === 'function' || typeof sandbox.commands.sendStdin === 'function',
            sendStdin: async (data: string) => {
              if (typeof handle.sendStdin === 'function') {
                await handle.sendStdin(data);
              } else if (activePid !== undefined && typeof sandbox.commands.sendStdin === 'function') {
                await sandbox.commands.sendStdin(activePid, data);
              } else {
                throw new SandboxExecutionError(
                  'SANDBOX_CAPABILITY_UNSUPPORTED',
                  'Sandbox command does not support stdin.',
                  { statusCode: 400 }
                );
              }
            },
            abort: async (trigger) => coordinateTermination(trigger ?? 'registry_abort'),
          });

          if (abortRequested) {
            const report = await coordinateTermination(firstTerminationTrigger ?? 'startup_abort');
            throw this.buildTerminationError(firstTerminationTrigger ?? 'startup_abort', report, timeoutMs);
          }

          if (options?.input) {
            await activeCommandRegistry.sendInput(
              sessionId,
              options.input,
              effectiveUserId,
              this.id,
              reservedCommandId
            );
          }
        }

        const waitPromise = Promise.resolve(handle.wait());
        waitPromise
          .then(() => {
            if (reservedCommandId) {
              activeCommandRegistry.reconcileSettlement(reservedCommandId);
            }
          })
          .catch((waitErr) => {
            if (reservedCommandId && didRemoteProcessActuallyExitOnWaitError(waitErr)) {
              activeCommandRegistry.reconcileSettlement(reservedCommandId);
            }
          });

        const waitResult = await new Promise<any>((resolve, reject) => {
          const finishReject = (err: unknown) => {
            if (localWaitSettled) return;
            localWaitSettled = true;
            reject(err);
          };
          const finishResolve = (val: unknown) => {
            if (localWaitSettled || firstTerminationTrigger !== null || inFlightTermination !== null) {
              return;
            }
            localWaitSettled = true;
            resolve(val);
          };

          waitRejector = (err) => finishReject(err);

          const onSignalAbort = () => {
            void coordinateTermination('abort_signal');
          };

          if (options?.signal) {
            if (options.signal.aborted) {
              onSignalAbort();
              return;
            }
            options.signal.addEventListener('abort', onSignalAbort, { once: true });
            removeWaitSignalListener = () => options.signal?.removeEventListener('abort', onSignalAbort);
          }

          waitTimer = setTimeout(() => {
            void coordinateTermination('timeout');
          }, timeoutMs);

          waitPromise
            .then(finishResolve)
            .catch((waitErr) => {
              if (localWaitSettled || firstTerminationTrigger !== null || inFlightTermination !== null) {
                return;
              }
              const msg = String(waitErr instanceof Error ? waitErr.message : waitErr || '').toLowerCase();
              if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('deadline')) {
                void coordinateTermination('provider_wait_timeout', waitErr);
                return;
              }
              finishReject(waitErr);
            });
        });

        // Double-check cancellation did not race in the settlement microtask
        if (firstTerminationTrigger !== null || inFlightTermination !== null) {
          const report = inFlightTermination
            ? await inFlightTermination
            : await coordinateTermination(firstTerminationTrigger ?? 'registry_abort');
          throw this.buildTerminationError(firstTerminationTrigger ?? 'registry_abort', report, timeoutMs);
        }

        stdoutStream.flush();
        stderrStream.flush();
        if (!stdoutStream.hasContent() && waitResult?.stdout) {
          stdoutStream.pushFallback(String(waitResult.stdout));
        }
        if (!stderrStream.hasContent() && waitResult?.stderr) {
          stderrStream.pushFallback(String(waitResult.stderr));
        }
        stdoutStream.close();
        stderrStream.close();
        if (reservedCommandId) {
          activeCommandRegistry.markCompleted(reservedCommandId, effectiveUserId);
        }

        const outFinal = stdoutStream.finalize();
        const errFinal = stderrStream.finalize();

        return {
          exitCode: typeof waitResult?.exitCode === 'number' ? waitResult.exitCode : 0,
          stdout: outFinal.text,
          stderr: errFinal.text,
          durationMs: Date.now() - startTime,
          workingDirectory: targetCwd,
          truncated: outFinal.truncated || errFinal.truncated,
          stdoutTruncated: outFinal.truncated,
          stderrTruncated: errFinal.truncated,
        };
      }

      // Synchronous result object
      stdoutStream.flush();
      stderrStream.flush();
      if (!stdoutStream.hasContent() && handle?.stdout) {
        stdoutStream.pushFallback(String(handle.stdout));
      }
      if (!stderrStream.hasContent() && handle?.stderr) {
        stderrStream.pushFallback(String(handle.stderr));
      }
      stdoutStream.close();
      stderrStream.close();
      if (reservedCommandId) {
        activeCommandRegistry.markCompleted(reservedCommandId, effectiveUserId);
      }

      const outFinal = stdoutStream.finalize();
      const errFinal = stderrStream.finalize();

      return {
        exitCode: typeof handle?.exitCode === 'number' ? handle.exitCode : 0,
        stdout: outFinal.text,
        stderr: errFinal.text,
        durationMs: Date.now() - startTime,
        workingDirectory: targetCwd,
        truncated: outFinal.truncated || errFinal.truncated,
        stdoutTruncated: outFinal.truncated,
        stderrTruncated: errFinal.truncated,
      };
    } catch (err) {
      stdoutStream.close();
      stderrStream.close();
      this.mapSandboxFailure(err, 'runCommand');
    } finally {
      if (startupTimer) clearTimeout(startupTimer);
      if (waitTimer) clearTimeout(waitTimer);
      if (removeStartupSignalListener) removeStartupSignalListener();
      if (removeWaitSignalListener) removeWaitSignalListener();
      if (reservedCommandId) {
        activeCommandRegistry.removeByCommandId(reservedCommandId, effectiveUserId);
      }
    }
  }

  public async executeCode(
    code: string,
    language: string,
    options?: SandboxCodeExecutionOptions
  ): Promise<CommandResult> {
    this.ensureNotDestroyed();
    this.assertConfigEnabled();

    if (options?.signal?.aborted) {
      throw new SandboxExecutionError(
        'EXECUTION_CANCELLED',
        'Code execution was cancelled before starting; termination confirmed.',
        {
          statusCode: 499,
          details: { terminationState: 'confirmed', terminationConfirmed: true },
        }
      );
    }

    const rawLang = (language || '').trim().toLowerCase();
    const mappedLang = SUPPORTED_CODE_LANGUAGES[rawLang];
    if (!mappedLang) {
      throw new SandboxExecutionError(
        'SANDBOX_CAPABILITY_UNSUPPORTED',
        `Language "${language}" is not supported inside the configured E2B cloud sandbox.`,
        { statusCode: 400, details: { language, supported: Object.keys(SUPPORTED_CODE_LANGUAGES) } }
      );
    }

    const startTime = Date.now();
    const timeoutMs = clampCommandTimeoutMs(options?.timeoutMs);
    const envs = sanitizeSandboxEnv(options?.env, this.workingDirectory);
    const sessionId = options?.sessionId;
    const effectiveUserId = options?.userId || this.ownerUserId;
    if (effectiveUserId && effectiveUserId !== 'default_user') {
      this.observedUserIds.add(effectiveUserId);
    }

    let reservedCommandId: string | undefined;
    let startupAbortRequested = false;
    let startupAbortCallback: ((trigger: TerminationTrigger) => void) | null = null;

    if (sessionId) {
      if (!effectiveUserId || effectiveUserId === 'default_user') {
        throw new SandboxExecutionError(
          'WORKSPACE_ACCESS_DENIED',
          'Authenticated user identity is required for session-scoped code execution.',
          { statusCode: 403 }
        );
      }
      reservedCommandId = activeCommandRegistry.reserve({
        sessionId,
        userId: effectiveUserId,
        workspaceId: this.id,
        executionId: options?.executionId,
        command: `[code:${mappedLang}]`,
        startedAt: startTime,
        onAbortRequested: (trigger) => {
          startupAbortRequested = true;
          startupAbortCallback?.(trigger);
        },
      });
    }

    let sandbox: E2BSandboxLike;
    try {
      sandbox = await this.getSandbox();
      if (startupAbortRequested || options?.signal?.aborted) {
        throw new SandboxExecutionError(
          'EXECUTION_CANCELLED',
          'Code execution was cancelled before starting; termination confirmed.',
          {
            statusCode: 499,
            details: { terminationState: 'confirmed', terminationConfirmed: true },
          }
        );
      }
    } catch (err) {
      if (reservedCommandId) {
        activeCommandRegistry.removeByCommandId(reservedCommandId, effectiveUserId);
      }
      throw err;
    }

    if (typeof sandbox.runCode !== 'function') {
      if (reservedCommandId) {
        activeCommandRegistry.removeByCommandId(reservedCommandId, effectiveUserId);
      }
      throw new SandboxExecutionError(
        'SANDBOX_CAPABILITY_UNSUPPORTED',
        'Active sandbox handle does not support structured code execution.',
        { statusCode: 400 }
      );
    }

    const stdoutStream = new BoundedStreamAccumulator({
      maxBytes: MAX_OUTPUT_BYTES,
      extraSecrets: [this.explicitApiKey],
      onEmit: options?.onStdout,
    });
    const stderrStream = new BoundedStreamAccumulator({
      maxBytes: MAX_OUTPUT_BYTES,
      extraSecrets: [this.explicitApiKey],
      onEmit: options?.onStderr,
    });

    let timer: ReturnType<typeof setTimeout> | null = null;
    let removeSignalListener: (() => void) | null = null;
    let firstTerminationTrigger: TerminationTrigger | null = null;
    let codeWaitSettled = false;
    let codeRejector: ((err: SandboxExecutionError) => void) | null = null;

    const coordinateCodeTermination = async (
      trigger: TerminationTrigger
    ): Promise<CommandTerminationReport> => {
      stdoutStream.close();
      stderrStream.close();

      if (!firstTerminationTrigger) {
        firstTerminationTrigger = trigger;
      }
      const effectiveTrigger = firstTerminationTrigger;
      const now = Date.now();
      const report: CommandTerminationReport = {
        confirmed: false,
        state: 'unknown',
        providerSupported: false,
        trigger: effectiveTrigger,
        attemptedAt: now,
        settledAt: now,
        detail:
          effectiveTrigger === 'timeout'
            ? `Code execution timed out after ${timeoutMs}ms in cloud sandbox; remote execution termination state is unknown because provider runCode() does not confirm kernel cancellation.`
            : 'Code execution was cancelled; remote execution termination state is unknown because provider runCode() does not support confirmed per-execution cancellation.',
      };

      if (reservedCommandId && sessionId && effectiveUserId) {
        activeCommandRegistry.markUnresolved(reservedCommandId, {
          userId: effectiveUserId,
          status: 'unknown',
          terminationState: 'unknown',
          detail: report.detail,
          sessionId,
          workspaceId: this.id,
          executionId: options?.executionId,
          sandboxId: this.sandboxId,
          command: `[code:${mappedLang}]`,
        });
      }

      if (!codeWaitSettled && codeRejector) {
        codeRejector(
          new SandboxExecutionError(
            effectiveTrigger === 'timeout' ? 'EXECUTION_TIMEOUT' : 'EXECUTION_CANCELLED',
            report.detail,
            {
              statusCode: effectiveTrigger === 'timeout' ? 504 : 499,
              details: {
                ...(effectiveTrigger === 'timeout' ? { timeoutMs } : {}),
                trigger: effectiveTrigger,
                terminationState: 'unknown',
                terminationConfirmed: false,
                providerCancellationSupported: false,
              },
            }
          )
        );
      }

      return report;
    };

    startupAbortCallback = (trigger: TerminationTrigger) => {
      void coordinateCodeTermination(trigger);
    };

    try {
      const executionPromise = Promise.resolve(
        sandbox.runCode(code, {
          language: mappedLang,
          timeoutMs,
          envs,
          onStdout: (msg) => {
            const raw = typeof msg === 'string' ? msg : msg?.line ?? '';
            const normalized = raw ? (raw.endsWith('\n') ? raw : `${raw}\n`) : '';
            stdoutStream.push(normalized);
          },
          onStderr: (msg) => {
            const raw = typeof msg === 'string' ? msg : msg?.line ?? '';
            const normalized = raw ? (raw.endsWith('\n') ? raw : `${raw}\n`) : '';
            stderrStream.push(normalized);
          },
        })
      );
      executionPromise
        .then(() => {
          if (reservedCommandId) {
            activeCommandRegistry.reconcileSettlement(reservedCommandId);
          }
        })
        .catch(() => {
          // A rejected runCode() promise (timeout, network error) does not confirm kernel cancellation.
        });

      const execution = await new Promise<Awaited<ReturnType<NonNullable<E2BSandboxLike['runCode']>>>>(
        (resolve, reject) => {
          const finishReject = (err: unknown) => {
            if (codeWaitSettled) return;
            codeWaitSettled = true;
            reject(err);
          };
          const finishResolve = (val: Awaited<ReturnType<NonNullable<E2BSandboxLike['runCode']>>>) => {
            if (codeWaitSettled || firstTerminationTrigger !== null) return;
            codeWaitSettled = true;
            resolve(val);
          };

          codeRejector = (err) => finishReject(err);

          if (reservedCommandId) {
            const { abortRequested } = activeCommandRegistry.attachHandle(reservedCommandId, {
              sandboxId: this.sandboxId,
              supportsStdin: false,
              abort: async (trigger) => coordinateCodeTermination(trigger ?? 'registry_abort'),
            });
            if (abortRequested) {
              void coordinateCodeTermination(firstTerminationTrigger ?? 'startup_abort');
              return;
            }
          }

          if (options?.signal) {
            const onCodeSignalAbort = () => {
              void coordinateCodeTermination('abort_signal');
            };
            if (options.signal.aborted) {
              onCodeSignalAbort();
              return;
            }
            options.signal.addEventListener('abort', onCodeSignalAbort, { once: true });
            removeSignalListener = () => options.signal?.removeEventListener('abort', onCodeSignalAbort);
          }

          timer = setTimeout(() => {
            void coordinateCodeTermination('timeout');
          }, timeoutMs);

          executionPromise.then(finishResolve).catch(finishReject);
        }
      );

      if (firstTerminationTrigger !== null) {
        const report = await coordinateCodeTermination(firstTerminationTrigger);
        throw this.buildTerminationError(firstTerminationTrigger, report, timeoutMs);
      }

      stdoutStream.flush();
      stderrStream.flush();

      if (!stdoutStream.hasContent()) {
        if (Array.isArray(execution?.logs?.stdout)) {
          for (let i = 0; i < execution.logs!.stdout!.length && !stdoutStream.isTruncated(); i++) {
            const line = String(execution.logs!.stdout![i] ?? '');
            stdoutStream.pushFallback(i > 0 ? `\n${line}` : line);
          }
        }
        const mainText =
          execution?.text ||
          (Array.isArray(execution?.results)
            ? execution.results!.map((r) => r.text).filter(Boolean).join('\n')
            : '');
        if (mainText && !stdoutStream.isTruncated()) {
          stdoutStream.pushFallback(stdoutStream.hasContent() ? `\n${mainText}` : mainText);
        }
      }

      if (!stderrStream.hasContent()) {
        if (Array.isArray(execution?.logs?.stderr)) {
          for (let i = 0; i < execution.logs!.stderr!.length && !stderrStream.isTruncated(); i++) {
            const line = String(execution.logs!.stderr![i] ?? '');
            stderrStream.pushFallback(i > 0 ? `\n${line}` : line);
          }
        }
        const errorTraceback = execution?.error
          ? `${execution.error.name || 'ExecutionError'}: ${execution.error.value || ''}\n${execution.error.traceback || ''}`.trim()
          : '';
        if (errorTraceback && !stderrStream.isTruncated()) {
          stderrStream.pushFallback(stderrStream.hasContent() ? `\n${errorTraceback}` : errorTraceback);
        }
      }

      stdoutStream.close();
      stderrStream.close();
      if (reservedCommandId) {
        activeCommandRegistry.markCompleted(reservedCommandId, effectiveUserId);
      }

      const outFinal = stdoutStream.finalize();
      const errFinal = stderrStream.finalize();

      return {
        exitCode: execution?.error ? 1 : 0,
        stdout: outFinal.text,
        stderr: errFinal.text,
        durationMs: Date.now() - startTime,
        workingDirectory: this.workingDirectory,
        truncated: outFinal.truncated || errFinal.truncated,
        stdoutTruncated: outFinal.truncated,
        stderrTruncated: errFinal.truncated,
      };
    } catch (err) {
      stdoutStream.close();
      stderrStream.close();
      this.mapSandboxFailure(err, 'executeCode');
    } finally {
      if (timer) clearTimeout(timer);
      if (removeSignalListener) removeSignalListener();
      if (reservedCommandId) {
        activeCommandRegistry.removeByCommandId(reservedCommandId, effectiveUserId);
      }
    }
  }

  public async listFiles(): Promise<WorkspaceFile[]> {
    const rootListing = await this.listDir('.');
    const collected: WorkspaceFile[] = [];
    const queue = [...rootListing.entries];

    while (queue.length > 0 && collected.length < 500) {
      const entry = queue.shift()!;
      if (entry.isDirectory) {
        const sub = await this.listDir(entry.path);
        queue.push(...sub.entries);
      } else {
        try {
          const f = await this.readFile(entry.path);
          collected.push(f);
        } catch {
          // Skip unreadable or oversized entries
        }
      }
    }
    return collected;
  }

  public async cleanup(): Promise<void> {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    const usersToReconcile = new Set<string>(this.observedUserIds);
    if (this.ownerUserId && this.ownerUserId !== 'default_user') {
      usersToReconcile.add(this.ownerUserId);
    }
    for (const userId of usersToReconcile) {
      try {
        await activeCommandRegistry.abortByExecutionOrWorkspace(userId, {
          workspaceId: this.id,
        });
      } catch {
        // Ignore invalid synthetic user ids during teardown while attempting other scopes
      }
    }
    const sb = this.sandbox;
    this.sandbox = null;
    if (sb && typeof sb.kill === 'function') {
      try {
        const killRes = await withBoundedTimeout(
          Promise.resolve(sb.kill({ requestTimeoutMs: 5000 })),
          5000,
          'sandbox.kill()'
        );
        const killReport = classifyProviderKillResult('sandbox.kill', killRes, 'workspace_cleanup');
        if (killReport.confirmed) {
          for (const userId of usersToReconcile) {
            try {
              activeCommandRegistry.clearUnresolvedByWorkspace(userId, this.id);
            } catch {
              // Ignore non-authenticated user id
            }
          }
        }
      } catch {
        // Best effort termination; unresolved commands stay retained until TTL if kill failed or timed out
      }
    }
  }
}
