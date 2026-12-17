/**
 * Purpose: Fail-closed E2B implementation of SandboxProvider & WorkspaceProvider.
 * Manages isolated cloud E2B sandbox sessions with owner enforcement and zero local fallback.
 */
import {
  SandboxExecutionError,
  type SandboxCapabilities,
  type SandboxCodeExecutionOptions,
  type SandboxHealthStatus,
  type SandboxProvider,
} from '../../agent/workspace/SandboxContract.js';
import type { Workspace } from '../../agent/workspace/Workspace.js';
import type {
  CommandResult,
  RunCommandOptions,
  WorkspaceCreateRequest,
} from '../../agent/workspace/WorkspaceTypes.js';
import {
  DEFAULT_SANDBOX_ROOT,
  MAX_COMMAND_TIMEOUT_MS,
  MAX_FILE_BYTES,
  MAX_OUTPUT_BYTES,
  assertSandboxConfigEnabled,
  resolveSandboxConfig,
  type ResolvedSandboxConfig,
} from '../config/sandboxConfig.js';
import { E2BWorkspace, type E2BSandboxFactory } from './E2BWorkspace.js';
import { assertValidWorkspaceId } from './workspacePolicy.js';

export interface E2BWorkspaceProviderOptions {
  apiKey?: string;
  env?: Record<string, string | undefined>;
  configResolver?: () => ResolvedSandboxConfig;
  sandboxFactory?: E2BSandboxFactory;
}

export class E2BWorkspaceProvider implements SandboxProvider {
  public readonly providerName = 'e2b' as const;
  private workspaces: Map<string, E2BWorkspace> = new Map();
  private workspaceOwners: Map<string, string> = new Map();
  private options: E2BWorkspaceProviderOptions;

  constructor(options: E2BWorkspaceProviderOptions = {}) {
    this.options = options;
  }

  public getCapabilities(): SandboxCapabilities {
    return {
      provider: 'e2b',
      filesystem: true,
      shellCommands: true,
      streamingOutput: true,
      interactiveStdin: true,
      codeExecution: true,
      supportedCodeLanguages: ['python', 'javascript', 'typescript', 'bash'],
      networkIsolationSupported: true,
      maxCommandTimeoutMs: MAX_COMMAND_TIMEOUT_MS,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      maxFileBytes: MAX_FILE_BYTES,
    };
  }

  public async healthCheck(): Promise<SandboxHealthStatus> {
    const cfg = this.resolveEffectiveConfig();
    return {
      healthy: cfg.enabled,
      enabled: cfg.enabled,
      provider: cfg.provider,
      code: cfg.errorCode,
      message: cfg.enabled
        ? 'E2B cloud sandbox provider is configured and ready.'
        : cfg.reason || 'Cloud sandbox execution is unavailable.',
      checkedAt: Date.now(),
    };
  }

  private resolveEffectiveConfig(): ResolvedSandboxConfig {
    if (this.options.configResolver) {
      return this.options.configResolver();
    }
    const effectiveEnv = this.options.apiKey
      ? { ...(this.options.env ?? process.env), E2B_API_KEY: this.options.apiKey }
      : this.options.env ?? process.env;
    return resolveSandboxConfig(effectiveEnv);
  }

  private assertEnabled(): void {
    if (this.options.configResolver) {
      const cfg = this.options.configResolver();
      if (!cfg.enabled || !cfg.apiKey) {
        const code = cfg.errorCode ?? 'EXECUTION_DISABLED';
        throw new SandboxExecutionError(
          code,
          cfg.reason || 'Cloud sandbox execution is disabled or misconfigured.',
          { statusCode: code === 'SANDBOX_PROVIDER_UNSUPPORTED' ? 400 : 503 }
        );
      }
      return;
    }
    const effectiveEnv = this.options.apiKey
      ? { ...(this.options.env ?? process.env), E2B_API_KEY: this.options.apiKey }
      : this.options.env ?? process.env;
    assertSandboxConfigEnabled(effectiveEnv);
  }

  private assertOwnerMatch(workspaceId: string, callerUserId?: string): void {
    const recordedOwner = this.workspaceOwners.get(workspaceId);
    if (recordedOwner && callerUserId && recordedOwner !== callerUserId) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Access denied: workspace belongs to another user.',
        { statusCode: 403 }
      );
    }
  }

  public async createWorkspace(
    request?: WorkspaceCreateRequest & { ownerUserId?: string }
  ): Promise<Workspace> {
    this.assertEnabled();

    const id = request?.id
      ? assertValidWorkspaceId(request.id)
      : `ws_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

    this.assertOwnerMatch(id, request?.ownerUserId);

    const workspace = new E2BWorkspace(id, {
      apiKey: this.options.apiKey,
      env: this.options.env,
      configResolver: this.options.configResolver,
      sandboxFactory: this.options.sandboxFactory,
      workingDirectory: request?.workingDirectory || DEFAULT_SANDBOX_ROOT,
      initialFiles: request?.initialFiles || [],
      timeoutMs: request?.timeoutMs,
      ownerUserId: request?.ownerUserId || this.workspaceOwners.get(id),
    });

    this.workspaces.set(id, workspace);
    if (request?.ownerUserId) {
      this.workspaceOwners.set(id, request.ownerUserId);
    }
    return workspace;
  }

  public async getWorkspace(id: string, ownerUserId?: string): Promise<Workspace | null> {
    const validId = assertValidWorkspaceId(id);
    this.assertOwnerMatch(validId, ownerUserId);
    return this.workspaces.get(validId) || null;
  }

  public async getOrCreateWorkspace(
    id: string,
    request?: WorkspaceCreateRequest & { ownerUserId?: string }
  ): Promise<Workspace> {
    this.assertEnabled();
    const validId = assertValidWorkspaceId(id);
    this.assertOwnerMatch(validId, request?.ownerUserId);

    const existing = this.workspaces.get(validId);
    if (existing) {
      return existing;
    }
    return this.createWorkspace({ ...request, id: validId });
  }

  public async executeCodeInWorkspace(
    workspaceId: string,
    code: string,
    language: string,
    options?: SandboxCodeExecutionOptions
  ): Promise<CommandResult> {
    const ws = (await this.getOrCreateWorkspace(workspaceId, {
      ownerUserId: options?.userId,
    })) as E2BWorkspace;
    return ws.executeCode(code, language, options);
  }

  public async runCommandInWorkspace(
    workspaceId: string,
    command: string,
    options?: RunCommandOptions & { userId?: string; executionId?: string }
  ): Promise<CommandResult> {
    const ws = (await this.getOrCreateWorkspace(workspaceId, {
      ownerUserId: options?.userId,
    })) as E2BWorkspace;
    return ws.runCommand(command, options);
  }

  public async destroyWorkspace(id: string, ownerUserId?: string): Promise<void> {
    const validId = assertValidWorkspaceId(id);
    this.assertOwnerMatch(validId, ownerUserId);

    const ws = this.workspaces.get(validId);
    if (ws) {
      await ws.cleanup();
      this.workspaces.delete(validId);
    }
    this.workspaceOwners.delete(validId);
  }
}
