/**
 * Purpose: Fail-closed E2B Cloud Sandbox implementation of Workspace.
 * Zero host child_process, zero host fs reads/writes, zero local memory fallback.
 */
import path from 'path';
import type { Workspace } from '../../agent/workspace/Workspace.js';
import type { WorkspaceFile as DomainWorkspaceFile } from '../../agent/workspace/WorkspaceFile.js';
import type { WorkspaceState } from '../../agent/workspace/WorkspaceState.js';
import {
  SandboxExecutionError,
  type SandboxCodeExecutionOptions,
  type SandboxHandle,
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
  truncateBoundedOutput,
  type ResolvedSandboxConfig,
} from '../config/sandboxConfig.js';
import { activeCommandRegistry } from './activeCommandRegistry.js';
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

  constructor(id: string, options: E2BWorkspaceOptions = {}) {
    this.id = assertValidWorkspaceId(id);
    this.workspaceId = this.id;
    this.ownerUserId = options.ownerUserId;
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
    activePid?: number
  ): Promise<{ confirmed: boolean; state: 'confirmed' | 'unconfirmed' | 'unknown'; detail: string }> {
    const withBoundedTimeout = async <T>(promise: Promise<T>, ms = 2000): Promise<T> => {
      let killTimer: ReturnType<typeof setTimeout> | null = null;
      try {
        return await Promise.race([
          promise,
          new Promise<T>((_, reject) => {
            killTimer = setTimeout(() => reject(new Error(`kill() exceeded ${ms}ms`)), ms);
            if (typeof killTimer.unref === 'function') killTimer.unref();
          }),
        ]);
      } finally {
        if (killTimer) clearTimeout(killTimer);
      }
    };

    try {
      if (handle && typeof handle.kill === 'function') {
        const res = await withBoundedTimeout(Promise.resolve(handle.kill()));
        if (res === false) {
          return {
            confirmed: false,
            state: 'unconfirmed',
            detail: 'Provider handle.kill() returned false (process not found or already exited).',
          };
        }
        return { confirmed: true, state: 'confirmed', detail: 'Provider handle.kill() succeeded.' };
      }
      if (activePid !== undefined && typeof sandbox.commands.kill === 'function') {
        const res = await withBoundedTimeout(Promise.resolve(sandbox.commands.kill(activePid)));
        if (res === false) {
          return {
            confirmed: false,
            state: 'unconfirmed',
            detail: 'Provider commands.kill() returned false.',
          };
        }
        return { confirmed: true, state: 'confirmed', detail: 'Provider commands.kill(pid) succeeded.' };
      }
      return {
        confirmed: false,
        state: 'unknown',
        detail: 'Provider command handle does not expose kill() termination.',
      };
    } catch (killErr) {
      const safeDetail = redactSandboxSecrets(
        killErr instanceof Error ? killErr.message : String(killErr || 'kill error'),
        [this.explicitApiKey]
      );
      return {
        confirmed: false,
        state: 'unconfirmed',
        detail: `Provider kill() failed: ${safeDetail}`,
      };
    }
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

    let reservedCommandId: string | undefined;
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
      });
    }

    let sandbox: E2BSandboxLike;
    try {
      sandbox = await this.getSandbox();
    } catch (err) {
      if (reservedCommandId) {
        activeCommandRegistry.removeByCommandId(reservedCommandId, effectiveUserId);
      }
      throw err;
    }

    let stdoutAcc = '';
    let stderrAcc = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let outputTruncated = false;

    const appendBounded = (isErr: boolean, chunk: string): void => {
      const safeChunk = redactSandboxSecrets(chunk, [this.explicitApiKey]);
      const chunkBytes = Buffer.byteLength(safeChunk, 'utf8');
      if (isErr) {
        if (stderrBytes < MAX_OUTPUT_BYTES) {
          const remaining = MAX_OUTPUT_BYTES - stderrBytes;
          const piece =
            chunkBytes <= remaining
              ? safeChunk
              : Buffer.from(safeChunk, 'utf8').subarray(0, remaining).toString('utf8');
          stderrAcc += piece;
          stderrBytes += Buffer.byteLength(piece, 'utf8');
          if (chunkBytes > remaining) outputTruncated = true;
        }
        options?.onStderr?.(safeChunk);
      } else {
        if (stdoutBytes < MAX_OUTPUT_BYTES) {
          const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
          const piece =
            chunkBytes <= remaining
              ? safeChunk
              : Buffer.from(safeChunk, 'utf8').subarray(0, remaining).toString('utf8');
          stdoutAcc += piece;
          stdoutBytes += Buffer.byteLength(piece, 'utf8');
          if (chunkBytes > remaining) outputTruncated = true;
        }
        options?.onStdout?.(safeChunk);
      }
    };

    let cancelled = false;
    let startupTimer: ReturnType<typeof setTimeout> | null = null;
    let waitTimer: ReturnType<typeof setTimeout> | null = null;
    let removeSignalListener: (() => void) | null = null;
    let activePid: number | undefined;

    try {
      let startupAbandoned = false;
      const runPromise = Promise.resolve(
        sandbox.commands.run(command, {
          cwd: targetCwd,
          envs,
          timeoutMs,
          background: true,
          stdin: Boolean(sessionId),
          onStdout: (data: string) => appendBounded(false, data),
          onStderr: (data: string) => appendBounded(true, data),
        })
      );

      // Guard against late handle resolution after startup timeout or abort
      runPromise
        .then(async (lateHandle) => {
          if (startupAbandoned && lateHandle) {
            const latePid = typeof lateHandle.pid === 'number' ? lateHandle.pid : undefined;
            await this.terminateCommandHandle(lateHandle, sandbox, latePid);
          }
        })
        .catch(() => {});

      const handle = await new Promise<any>((resolve, reject) => {
        const onStartAbort = () => {
          startupAbandoned = true;
          cancelled = true;
          reject(
            new SandboxExecutionError(
              'EXECUTION_CANCELLED',
              'Command execution was cancelled during startup; remote termination attempted.',
              {
                statusCode: 499,
                details: { terminationState: 'unknown', terminationConfirmed: false },
              }
            )
          );
        };

        if (options?.signal) {
          if (options.signal.aborted) {
            onStartAbort();
            return;
          }
          options.signal.addEventListener('abort', onStartAbort, { once: true });
        }

        startupTimer = setTimeout(() => {
          startupAbandoned = true;
          reject(
            new SandboxExecutionError(
              'EXECUTION_TIMEOUT',
              `Command startup exceeded ${timeoutMs}ms timeout limit in cloud sandbox; remote process state is unknown.`,
              {
                statusCode: 504,
                details: { timeoutMs, terminationState: 'unknown', terminationConfirmed: false },
              }
            )
          );
        }, timeoutMs);

        runPromise
          .then((h) => {
            if (startupTimer) {
              clearTimeout(startupTimer);
              startupTimer = null;
            }
            if (options?.signal) {
              options.signal.removeEventListener('abort', onStartAbort);
            }
            resolve(h);
          })
          .catch((err) => {
            if (startupTimer) {
              clearTimeout(startupTimer);
              startupTimer = null;
            }
            if (options?.signal) {
              options.signal.removeEventListener('abort', onStartAbort);
            }
            reject(err);
          });
      });

      // Handle both E2B v2 CommandHandle (background: true -> handle.wait()) and simpler mock synchronous results
      if (handle && typeof handle.wait === 'function') {
        activePid = typeof handle.pid === 'number' ? handle.pid : undefined;
        let lastTermState: { confirmed: boolean; state: 'confirmed' | 'unconfirmed' | 'unknown'; detail: string } | undefined;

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
            abort: async () => {
              cancelled = true;
              const term = await this.terminateCommandHandle(handle, sandbox, activePid);
              lastTermState = term;
              return term.confirmed;
            },
          });

          if (abortRequested) {
            cancelled = true;
            const term = await this.terminateCommandHandle(handle, sandbox, activePid);
            throw new SandboxExecutionError(
              'EXECUTION_CANCELLED',
              term.confirmed
                ? 'Command execution was cancelled; remote process termination confirmed.'
                : `Command execution was cancelled; remote process termination is ${term.state} (${term.detail}).`,
              {
                statusCode: 499,
                details: {
                  terminationState: term.state,
                  terminationConfirmed: term.confirmed,
                  terminationDetail: term.detail,
                },
              }
            );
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

        const waitResult = await new Promise<any>((resolve, reject) => {
          let settled = false;
          let terminationStarted = false;
          const finishReject = (err: unknown) => {
            if (settled) return;
            settled = true;
            reject(err);
          };
          const finishResolve = (val: unknown) => {
            if (settled || terminationStarted) return;
            settled = true;
            resolve(val);
          };

          const onSignalAbort = async () => {
            if (settled || terminationStarted) return;
            terminationStarted = true;
            cancelled = true;
            const term = await this.terminateCommandHandle(handle, sandbox, activePid);
            lastTermState = term;
            finishReject(
              new SandboxExecutionError(
                'EXECUTION_CANCELLED',
                term.confirmed
                  ? 'Command execution was cancelled; remote process termination confirmed.'
                  : `Command execution was cancelled; remote process termination is ${term.state} (${term.detail}).`,
                {
                  statusCode: 499,
                  details: {
                    terminationState: term.state,
                    terminationConfirmed: term.confirmed,
                    terminationDetail: term.detail,
                  },
                }
              )
            );
          };

          if (options?.signal) {
            if (options.signal.aborted) {
              void onSignalAbort();
              return;
            }
            options.signal.addEventListener('abort', onSignalAbort, { once: true });
            removeSignalListener = () => options.signal?.removeEventListener('abort', onSignalAbort);
          }

          waitTimer = setTimeout(async () => {
            if (settled || terminationStarted) return;
            terminationStarted = true;
            const term = await this.terminateCommandHandle(handle, sandbox, activePid);
            lastTermState = term;
            const message = term.confirmed
              ? `Command exceeded ${timeoutMs}ms timeout limit in cloud sandbox; remote process termination confirmed.`
              : `Command exceeded ${timeoutMs}ms timeout limit in cloud sandbox; remote process termination is ${term.state} (${term.detail}).`;
            finishReject(
              new SandboxExecutionError('EXECUTION_TIMEOUT', message, {
                statusCode: 504,
                details: {
                  timeoutMs,
                  terminationState: term.state,
                  terminationConfirmed: term.confirmed,
                  terminationDetail: term.detail,
                },
              })
            );
          }, timeoutMs);

          Promise.resolve(handle.wait())
            .then(finishResolve)
            .catch(async (waitErr) => {
              if (settled || terminationStarted) return;
              const msg = String(waitErr instanceof Error ? waitErr.message : waitErr || '').toLowerCase();
              if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('deadline')) {
                terminationStarted = true;
                const term = await this.terminateCommandHandle(handle, sandbox, activePid);
                lastTermState = term;
                finishReject(
                  new SandboxExecutionError(
                    'EXECUTION_TIMEOUT',
                    term.confirmed
                      ? `Command exceeded ${timeoutMs}ms timeout limit in cloud sandbox; remote process termination confirmed.`
                      : `Command exceeded ${timeoutMs}ms timeout limit in cloud sandbox; remote process termination is ${term.state} (${term.detail}).`,
                    {
                      statusCode: 504,
                      cause: waitErr,
                      details: {
                        timeoutMs,
                        terminationState: term.state,
                        terminationConfirmed: term.confirmed,
                        terminationDetail: term.detail,
                      },
                    }
                  )
                );
                return;
              }
              finishReject(waitErr);
            });
        });

        if (cancelled) {
          throw new SandboxExecutionError(
            'EXECUTION_CANCELLED',
            lastTermState?.confirmed
              ? 'Command execution was cancelled; remote process termination confirmed.'
              : `Command execution was cancelled; remote process termination is ${lastTermState?.state ?? 'unknown'}.`,
            {
              statusCode: 499,
              details: {
                terminationState: lastTermState?.state ?? 'unknown',
                terminationConfirmed: lastTermState?.confirmed ?? false,
                terminationDetail: lastTermState?.detail,
              },
            }
          );
        }

        const finalStdout = stdoutAcc || redactSandboxSecrets(waitResult?.stdout || '', [this.explicitApiKey]);
        const finalStderr = stderrAcc || redactSandboxSecrets(waitResult?.stderr || '', [this.explicitApiKey]);
        const boundedOut = truncateBoundedOutput(finalStdout, MAX_OUTPUT_BYTES);
        const boundedErr = truncateBoundedOutput(finalStderr, MAX_OUTPUT_BYTES);

        return {
          exitCode: typeof waitResult?.exitCode === 'number' ? waitResult.exitCode : 0,
          stdout: boundedOut.text + (outputTruncated && !boundedOut.truncated ? '\n...[output truncated]' : ''),
          stderr: boundedErr.text,
          durationMs: Date.now() - startTime,
          workingDirectory: targetCwd,
        };
      }

      // Synchronous result object
      const finalStdout = stdoutAcc || redactSandboxSecrets(handle?.stdout || '', [this.explicitApiKey]);
      const finalStderr = stderrAcc || redactSandboxSecrets(handle?.stderr || '', [this.explicitApiKey]);
      const boundedOut = truncateBoundedOutput(finalStdout, MAX_OUTPUT_BYTES);
      const boundedErr = truncateBoundedOutput(finalStderr, MAX_OUTPUT_BYTES);

      return {
        exitCode: typeof handle?.exitCode === 'number' ? handle.exitCode : 0,
        stdout: boundedOut.text,
        stderr: boundedErr.text,
        durationMs: Date.now() - startTime,
        workingDirectory: targetCwd,
      };
    } catch (err) {
      this.mapSandboxFailure(err, 'runCommand');
    } finally {
      if (startupTimer) clearTimeout(startupTimer);
      if (waitTimer) clearTimeout(waitTimer);
      if (removeSignalListener) removeSignalListener();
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

    let reservedCommandId: string | undefined;
    let triggerRegistryAbort: (() => void) | null = null;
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
      });
    }

    let sandbox: E2BSandboxLike;
    try {
      sandbox = await this.getSandbox();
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

    let stdoutLines = '';
    let stderrLines = '';
    let timer: ReturnType<typeof setTimeout> | null = null;
    let removeSignalListener: (() => void) | null = null;

    try {
      const executionPromise = Promise.resolve(
        sandbox.runCode(code, {
          language: mappedLang,
          timeoutMs,
          envs,
          onStdout: (msg) => {
            const line = typeof msg === 'string' ? msg : msg?.line ?? '';
            const safe = redactSandboxSecrets(line, [this.explicitApiKey]);
            stdoutLines += safe.endsWith('\n') ? safe : `${safe}\n`;
            options?.onStdout?.(safe);
          },
          onStderr: (msg) => {
            const line = typeof msg === 'string' ? msg : msg?.line ?? '';
            const safe = redactSandboxSecrets(line, [this.explicitApiKey]);
            stderrLines += safe.endsWith('\n') ? safe : `${safe}\n`;
            options?.onStderr?.(safe);
          },
        })
      );
      executionPromise.catch(() => {});

      const execution = await new Promise<Awaited<ReturnType<NonNullable<E2BSandboxLike['runCode']>>>>(
        (resolve, reject) => {
          let settled = false;
          const finishReject = (err: unknown) => {
            if (settled) return;
            settled = true;
            reject(err);
          };
          const finishResolve = (val: Awaited<ReturnType<NonNullable<E2BSandboxLike['runCode']>>>) => {
            if (settled) return;
            settled = true;
            resolve(val);
          };

          const cancelUnknownState = () => {
            finishReject(
              new SandboxExecutionError(
                'EXECUTION_CANCELLED',
                'Code execution was cancelled; remote execution termination state is unknown because provider runCode() does not support confirmed per-execution cancellation.',
                {
                  statusCode: 499,
                  details: {
                    terminationState: 'unknown',
                    terminationConfirmed: false,
                    providerCancellationSupported: false,
                  },
                }
              )
            );
          };
          triggerRegistryAbort = cancelUnknownState;

          if (reservedCommandId) {
            const { abortRequested } = activeCommandRegistry.attachHandle(reservedCommandId, {
              sandboxId: this.sandboxId,
              supportsStdin: false,
              abort: async () => {
                cancelUnknownState();
                return false;
              },
            });
            if (abortRequested) {
              cancelUnknownState();
              return;
            }
          }

          if (options?.signal) {
            if (options.signal.aborted) {
              cancelUnknownState();
              return;
            }
            options.signal.addEventListener('abort', cancelUnknownState, { once: true });
            removeSignalListener = () => options.signal?.removeEventListener('abort', cancelUnknownState);
          }

          timer = setTimeout(() => {
            finishReject(
              new SandboxExecutionError(
                'EXECUTION_TIMEOUT',
                `Code execution timed out after ${timeoutMs}ms in cloud sandbox; remote execution termination state is unknown because provider runCode() does not confirm kernel cancellation.`,
                {
                  statusCode: 504,
                  details: {
                    timeoutMs,
                    terminationState: 'unknown',
                    terminationConfirmed: false,
                    providerCancellationSupported: false,
                  },
                }
              )
            );
          }, timeoutMs);

          executionPromise.then(finishResolve).catch(finishReject);
        }
      );

      // Avoid unused warning while documenting reference
      void triggerRegistryAbort;

      const logsStdout = Array.isArray(execution?.logs?.stdout) ? execution.logs!.stdout!.join('\n') : '';
      const logsStderr = Array.isArray(execution?.logs?.stderr) ? execution.logs!.stderr!.join('\n') : '';
      const mainText =
        execution?.text ||
        (Array.isArray(execution?.results)
          ? execution.results!.map((r) => r.text).filter(Boolean).join('\n')
          : '');

      const combinedOutRaw = stdoutLines || [logsStdout, mainText].filter(Boolean).join('\n');
      const errorTraceback = execution?.error
        ? `${execution.error.name || 'ExecutionError'}: ${execution.error.value || ''}\n${execution.error.traceback || ''}`.trim()
        : '';
      const combinedErrRaw = stderrLines || [logsStderr, errorTraceback].filter(Boolean).join('\n');

      const boundedOut = truncateBoundedOutput(
        redactSandboxSecrets(combinedOutRaw, [this.explicitApiKey]),
        MAX_OUTPUT_BYTES
      );
      const boundedErr = truncateBoundedOutput(
        redactSandboxSecrets(combinedErrRaw, [this.explicitApiKey]),
        MAX_OUTPUT_BYTES
      );

      return {
        exitCode: execution?.error ? 1 : 0,
        stdout: boundedOut.text,
        stderr: boundedErr.text,
        durationMs: Date.now() - startTime,
        workingDirectory: this.workingDirectory,
      };
    } catch (err) {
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
    if (this.ownerUserId) {
      await activeCommandRegistry.abortByExecutionOrWorkspace(this.ownerUserId, {
        workspaceId: this.id,
      });
    }
    const sb = this.sandbox;
    this.sandbox = null;
    if (sb && typeof sb.kill === 'function') {
      try {
        await sb.kill({ requestTimeoutMs: 5000 });
      } catch {
        // Best effort termination
      }
    }
  }
}
