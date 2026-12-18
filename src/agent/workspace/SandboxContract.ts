/**
 * Purpose: Provider-agnostic sandbox execution contract and structured error taxonomy for Agent Core.
 * STRICT ARCHITECTURAL RULE: Zero vendor SDK imports (no @e2b/*, no e2b) and zero Node fs/child_process imports.
 */
import type { Workspace } from './Workspace';
import type { WorkspaceProvider } from './WorkspaceProvider';
import type { CommandResult, RunCommandOptions, WorkspaceCreateRequest } from './WorkspaceTypes';

export type SandboxProviderType = 'e2b' | (string & {});

export type SandboxErrorCode =
  | 'EXECUTION_DISABLED'
  | 'SANDBOX_UNAVAILABLE'
  | 'SANDBOX_CONFIGURATION_INVALID'
  | 'SANDBOX_PROVIDER_UNSUPPORTED'
  | 'SANDBOX_CREATION_FAILED'
  | 'SANDBOX_EXPIRED'
  | 'SANDBOX_CAPABILITY_UNSUPPORTED'
  | 'WORKSPACE_INVALID'
  | 'WORKSPACE_ACCESS_DENIED'
  | 'WORKSPACE_PATH_INVALID'
  | 'EXECUTION_TIMEOUT'
  | 'EXECUTION_CANCELLED'
  | 'EXECUTION_FAILED'
  | 'CONFLICT'
  | 'RESOURCE_LIMIT_EXCEEDED';

export type SandboxErrorCategory = 'SANDBOX' | 'EXECUTION' | 'WORKSPACE' | 'AUTHORIZATION';

export interface SandboxCapabilities {
  provider: SandboxProviderType;
  filesystem: boolean;
  shellCommands: boolean;
  streamingOutput: boolean;
  interactiveStdin: boolean;
  codeExecution: boolean;
  supportedCodeLanguages: string[];
  networkIsolationSupported: boolean;
  maxCommandTimeoutMs: number;
  maxOutputBytes: number;
  maxFileBytes: number;
}

export interface SandboxHealthStatus {
  healthy: boolean;
  enabled: boolean;
  provider: SandboxProviderType;
  code?: SandboxErrorCode;
  message: string;
  checkedAt: number;
}

export type TerminationState = 'confirmed' | 'unconfirmed' | 'unknown' | 'failed' | 'not_applicable';

export type TerminationTrigger =
  | 'registry_abort'
  | 'abort_signal'
  | 'timeout'
  | 'provider_wait_timeout'
  | 'startup_abort'
  | 'workspace_cleanup'
  | 'execution_stop';

export interface CommandTerminationReport {
  confirmed: boolean;
  state: TerminationState;
  detail: string;
  trigger?: TerminationTrigger;
  attemptedAt: number;
  settledAt: number;
  providerSupported?: boolean;
}

export type CancellationStatus =
  | 'terminated'
  | 'unconfirmed'
  | 'unknown'
  | 'failed'
  | 'already_completed'
  | 'not_found';

export interface CommandCancellationResult {
  commandId?: string;
  sessionId: string;
  workspaceId?: string;
  executionId?: string;
  found: boolean;
  abortRequested: boolean;
  localWaitCancelled: boolean;
  remoteTerminated: boolean;
  status: CancellationStatus;
  terminationState: TerminationState;
  retainedUnresolved: boolean;
  detail: string;
}

export interface BulkCancellationResult {
  attempted: number;
  confirmed: number;
  unconfirmed: number;
  unknown: number;
  failed: number;
  alreadyCompleted: number;
  remoteTerminated: boolean;
  localStopped: boolean;
  results: CommandCancellationResult[];
}

export interface SandboxCodeExecutionOptions {
  timeoutMs?: number;
  env?: Record<string, string>;
  sessionId?: string;
  executionId?: string;
  userId?: string;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface SandboxHandle {
  sandboxId: string;
  provider: SandboxProviderType;
  workspaceId: string;
  ownerUserId?: string;
  createdAt: number;
  expiresAt?: number;
  workingDirectory: string;
  isAlive(): Promise<boolean>;
  destroy(): Promise<void>;
}

export interface SandboxProvider extends WorkspaceProvider {
  readonly providerName: SandboxProviderType;
  getCapabilities(): SandboxCapabilities;
  healthCheck(): Promise<SandboxHealthStatus>;
  executeCodeInWorkspace?(
    workspaceId: string,
    code: string,
    language: string,
    options?: SandboxCodeExecutionOptions
  ): Promise<CommandResult>;
  runCommandInWorkspace?(
    workspaceId: string,
    command: string,
    options?: RunCommandOptions
  ): Promise<CommandResult>;
  createWorkspace(request?: WorkspaceCreateRequest & { ownerUserId?: string }): Promise<Workspace>;
  getOrCreateWorkspace(id: string, request?: WorkspaceCreateRequest & { ownerUserId?: string }): Promise<Workspace>;
}

export const WORKSPACE_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

export class SandboxExecutionError extends Error {
  public readonly code: SandboxErrorCode;
  public readonly statusCode: number;
  public readonly category: SandboxErrorCategory;
  public readonly retryable: boolean;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: SandboxErrorCode,
    message: string,
    options?: {
      statusCode?: number;
      category?: SandboxErrorCategory;
      retryable?: boolean;
      details?: Record<string, unknown>;
      cause?: unknown;
    }
  ) {
    super(message);
    this.name = 'SandboxExecutionError';
    this.code = code;
    this.statusCode = options?.statusCode ?? defaultStatusForSandboxCode(code);
    this.category = options?.category ?? defaultCategoryForSandboxCode(code);
    this.retryable = options?.retryable ?? defaultRetryableForSandboxCode(code);
    this.details = options?.details;
    if (options?.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

export function defaultStatusForSandboxCode(code: SandboxErrorCode): number {
  switch (code) {
    case 'EXECUTION_DISABLED':
    case 'SANDBOX_UNAVAILABLE':
    case 'SANDBOX_CONFIGURATION_INVALID':
    case 'SANDBOX_CREATION_FAILED':
    case 'SANDBOX_EXPIRED':
      return 503;
    case 'SANDBOX_PROVIDER_UNSUPPORTED':
    case 'WORKSPACE_INVALID':
    case 'WORKSPACE_PATH_INVALID':
    case 'SANDBOX_CAPABILITY_UNSUPPORTED':
    case 'RESOURCE_LIMIT_EXCEEDED':
      return 400;
    case 'WORKSPACE_ACCESS_DENIED':
      return 403;
    case 'EXECUTION_TIMEOUT':
      return 504;
    case 'EXECUTION_CANCELLED':
      return 499;
    case 'CONFLICT':
      return 409;
    case 'EXECUTION_FAILED':
    default:
      return 500;
  }
}

export function defaultCategoryForSandboxCode(code: SandboxErrorCode): SandboxErrorCategory {
  switch (code) {
    case 'WORKSPACE_ACCESS_DENIED':
      return 'AUTHORIZATION';
    case 'WORKSPACE_INVALID':
    case 'WORKSPACE_PATH_INVALID':
      return 'WORKSPACE';
    case 'EXECUTION_TIMEOUT':
    case 'EXECUTION_CANCELLED':
    case 'EXECUTION_FAILED':
    case 'CONFLICT':
    case 'RESOURCE_LIMIT_EXCEEDED':
      return 'EXECUTION';
    default:
      return 'SANDBOX';
  }
}

export function defaultRetryableForSandboxCode(code: SandboxErrorCode): boolean {
  return (
    code === 'SANDBOX_UNAVAILABLE' ||
    code === 'SANDBOX_CREATION_FAILED' ||
    code === 'SANDBOX_EXPIRED' ||
    code === 'EXECUTION_TIMEOUT'
  );
}

export function isSandboxExecutionError(err: unknown): err is SandboxExecutionError {
  return (
    err instanceof SandboxExecutionError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as { name?: unknown }).name === 'SandboxExecutionError' &&
      typeof (err as { code?: unknown }).code === 'string')
  );
}
