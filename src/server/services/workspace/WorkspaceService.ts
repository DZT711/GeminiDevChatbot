import { EventEmitter } from 'events';
import {
  type BulkCancellationResult,
  type CommandCancellationResult,
  type CommandResult,
  type RunCommandOptions,
  SandboxExecutionError,
  type SandboxCodeExecutionOptions,
  type SandboxProvider,
  type TerminationState,
  type Workspace,
  type WorkspaceDirectoryListing,
  WorkspacePathError,
  type WorkspaceProvider,
} from '../../../agent/workspace/index.js';
import { DEFAULT_SANDBOX_ROOT, resolveSandboxConfig } from '../../config/sandboxConfig.js';
import { di } from '../../di.js';
import { activeCommandRegistry } from '../../workspace/activeCommandRegistry.js';
import { E2BWorkspaceProvider } from '../../workspace/E2BWorkspaceProvider.js';
import { assertValidWorkspaceId } from '../../workspace/workspacePolicy.js';
import { ExecutionIntegrationService } from '../agentIntegration/execution/ExecutionIntegrationService.js';
import {
  PlanExecutionOptions,
  PlanExecutionProgressEvent,
  PlanExecutionService,
  PlanExecutionSummary,
} from '../agentIntegration/planning/PlanExecutionService.js';

export type WorkspaceStatus = 'CREATING' | 'READY' | 'RUNNING' | 'STOPPED' | 'ERROR';
export type MutationActor = 'USER' | 'AGENT';

export interface FileProvenanceRecord {
  id: string;
  workspaceId: string;
  path: string;
  action: 'create' | 'edit' | 'delete';
  actor: MutationActor;
  taskId?: string;
  executionId?: string;
  timestamp: number;
  previousContent?: string;
  newContent?: string;
  changeSetId?: string;
  sessionId?: string;
  changeSetAction?: 'apply' | 'reject' | 'conflict';
  result?: string;
}

export interface ExecutionStopOutcome {
  stopped: boolean;
  localStopped: boolean;
  remoteTerminated: boolean;
  terminationState: TerminationState;
  commandCancellation: BulkCancellationResult;
  workspaceStatus?: WorkspaceStatus;
  message: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  provider: string;
  status: WorkspaceStatus;
  statusDetail?: string;
  workingDirectory: string;
  activeExecutionId?: string;
  createdAt: number;
  lastActivityAt: number;
  filesCount: number;
}

export interface FileWithMeta {
  path: string;
  name: string;
  content: string;
  size: number;
  language: string;
  modifiedAt: number;
  lastActor: MutationActor;
  lastTaskId?: string;
  lastExecutionId?: string;
  history: FileProvenanceRecord[];
}

export class WorkspaceService {
  private workspaceProvider: WorkspaceProvider;
  private planExecutionService?: PlanExecutionService;
  private userActiveWorkspaces: Map<string, string> = new Map(); // userId -> workspaceId
  private workspaceOwners: Map<string, string> = new Map(); // workspaceId -> owner userId
  private workspaceStatuses: Map<string, WorkspaceStatus> = new Map(); // workspaceId -> status
  private workspaceStatusDetails: Map<string, string> = new Map(); // workspaceId -> status detail
  private workspaceActiveExecution: Map<string, string> = new Map(); // workspaceId -> executionId
  private executionOwners: Map<string, string> = new Map(); // executionId -> userId
  private executionWorkspaces: Map<string, string> = new Map(); // executionId -> workspaceId
  private provenanceLogs: Map<string, FileProvenanceRecord[]> = new Map(); // workspaceId -> records
  private executionSummaries: Map<string, PlanExecutionSummary> = new Map(); // executionId -> summary
  private executionEvents: Map<string, PlanExecutionProgressEvent[]> = new Map(); // executionId -> events
  private eventEmitter: EventEmitter = new EventEmitter();

  constructor(workspaceProvider?: WorkspaceProvider) {
    this.workspaceProvider = workspaceProvider || new E2BWorkspaceProvider();
  }

  public getWorkspaceProvider(): WorkspaceProvider {
    return this.workspaceProvider;
  }

  public getPlanExecutionService(): PlanExecutionService {
    if (!this.planExecutionService) {
      this.planExecutionService = new PlanExecutionService(this.workspaceProvider);
    }
    return this.planExecutionService;
  }

  private assertAuthenticatedUser(userId: string): string {
    if (!userId || typeof userId !== 'string' || userId === 'default_user') {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Authenticated user identity is required to access workspace resources.',
        { statusCode: 403 }
      );
    }
    return userId;
  }

  private buildDefaultWorkspaceId(userId: string): string {
    const sanitized = userId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const candidate = `ws_user_${sanitized}`.slice(0, 64);
    return assertValidWorkspaceId(candidate);
  }

  public assertWorkspaceOwnership(userId: string, workspaceId: string): void {
    const authedUser = this.assertAuthenticatedUser(userId);
    const validWsId = assertValidWorkspaceId(workspaceId);
    const owner = this.workspaceOwners.get(validWsId);
    if (owner && owner !== authedUser) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Access denied: workspace belongs to another user.',
        { statusCode: 403 }
      );
    }
  }

  public assertExecutionOwnership(userId: string, executionId: string): string {
    const authedUser = this.assertAuthenticatedUser(userId);
    if (!executionId || typeof executionId !== 'string' || !executionId.trim()) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Access denied: execution not found or not owned by caller.',
        { statusCode: 403 }
      );
    }
    const owner = this.executionOwners.get(executionId);
    if (!owner || owner !== authedUser) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Access denied: execution not found or not owned by caller.',
        { statusCode: 403 }
      );
    }
    return authedUser;
  }

  public registerExecutionOwner(userId: string, executionId: string, workspaceId?: string): string {
    const authedUser = this.assertAuthenticatedUser(userId);
    const trimmedExecId = typeof executionId === 'string' ? executionId.trim() : '';
    if (!trimmedExecId) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Access denied: execution identifier is required.',
        { statusCode: 403 }
      );
    }
    const existingOwner = this.executionOwners.get(trimmedExecId);
    if (existingOwner && existingOwner !== authedUser) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Access denied: execution identifier is owned by another user.',
        { statusCode: 403 }
      );
    }
    this.executionOwners.set(trimmedExecId, authedUser);
    if (workspaceId && typeof workspaceId === 'string' && workspaceId.trim()) {
      const validWsId = assertValidWorkspaceId(workspaceId);
      const wsOwner = this.workspaceOwners.get(validWsId);
      if (wsOwner && wsOwner !== authedUser) {
        throw new SandboxExecutionError(
          'WORKSPACE_ACCESS_DENIED',
          'Access denied: workspace belongs to another user.',
          { statusCode: 403 }
        );
      }
      this.executionWorkspaces.set(trimmedExecId, validWsId);
    }
    return authedUser;
  }

  private detectLanguage(filePath: string): string {
    const ext = filePath.split('.').pop()?.toLowerCase() || '';
    switch (ext) {
      case 'ts':
      case 'tsx':
        return 'typescript';
      case 'js':
      case 'jsx':
      case 'mjs':
      case 'cjs':
        return 'javascript';
      case 'json':
        return 'json';
      case 'html':
        return 'html';
      case 'css':
        return 'css';
      case 'md':
      case 'markdown':
        return 'markdown';
      case 'py':
        return 'python';
      case 'sh':
      case 'bash':
        return 'bash';
      case 'sql':
        return 'sql';
      case 'yml':
      case 'yaml':
        return 'yaml';
      case 'svg':
        return 'svg';
      case 'xml':
        return 'xml';
      default:
        return 'plaintext';
    }
  }

  /**
   * Resolves or initializes default workspace for authenticated user (fail-closed if sandbox unavailable).
   */
  public async resolveUserWorkspace(userId: string, workspaceId?: string): Promise<Workspace> {
    const authedUser = this.assertAuthenticatedUser(userId);
    const targetId = workspaceId
      ? assertValidWorkspaceId(workspaceId)
      : this.userActiveWorkspaces.get(authedUser) || this.buildDefaultWorkspaceId(authedUser);

    this.assertWorkspaceOwnership(authedUser, targetId);

    const provider = this.workspaceProvider as SandboxProvider;
    const workspace = await provider.getOrCreateWorkspace(targetId, {
      id: targetId,
      name: `Workspace ${targetId}`,
      workingDirectory: DEFAULT_SANDBOX_ROOT,
      ownerUserId: authedUser,
    });

    if (!this.workspaceOwners.has(targetId)) {
      this.workspaceOwners.set(targetId, authedUser);
    }
    if (!this.workspaceStatuses.has(targetId)) {
      this.workspaceStatuses.set(targetId, 'READY');
    }
    this.userActiveWorkspaces.set(authedUser, targetId);
    return workspace;
  }

  public async getActiveWorkspaceSummary(userId: string, requestedId?: string): Promise<WorkspaceSummary> {
    const workspace = await this.resolveUserWorkspace(userId, requestedId);
    const ref = workspace.getRef();
    const status = this.workspaceStatuses.get(workspace.getId()) || 'READY';
    const statusDetail = this.workspaceStatusDetails.get(workspace.getId());
    const activeExecutionId = this.workspaceActiveExecution.get(workspace.getId());

    const listing = await workspace.listDir('.');
    const filesCount = listing.total || listing.entries.length;

    return {
      id: ref.id,
      name: ref.name || `Workspace-${ref.id}`,
      provider: (ref.metadata?.provider as string) || 'e2b',
      status,
      ...(statusDetail ? { statusDetail } : {}),
      workingDirectory: workspace.getWorkingDirectory(),
      activeExecutionId,
      createdAt: ref.createdAt || Date.now(),
      lastActivityAt: Date.now(),
      filesCount,
    };
  }

  public async listUserWorkspaces(userId: string): Promise<WorkspaceSummary[]> {
    const activeWs = await this.getActiveWorkspaceSummary(userId);
    return [activeWs];
  }

  public async getSandboxCapabilities(): Promise<Record<string, unknown>> {
    const provider = this.workspaceProvider as Partial<SandboxProvider>;
    const health = typeof provider.healthCheck === 'function'
      ? await provider.healthCheck()
      : {
          healthy: resolveSandboxConfig().enabled,
          enabled: resolveSandboxConfig().enabled,
          provider: resolveSandboxConfig().provider,
          code: resolveSandboxConfig().errorCode,
          message: resolveSandboxConfig().reason || 'Sandbox capability state resolved.',
          checkedAt: Date.now(),
        };
    const capabilities = typeof provider.getCapabilities === 'function' ? provider.getCapabilities() : null;
    return { health, capabilities };
  }

  public async listFiles(
    userId: string,
    workspaceId?: string,
    dirPath?: string
  ): Promise<WorkspaceDirectoryListing> {
    const workspace = await this.resolveUserWorkspace(userId, workspaceId);
    return workspace.listDir(dirPath);
  }

  public async readFile(
    userId: string,
    workspaceId?: string,
    filePath?: string
  ): Promise<FileWithMeta> {
    if (!filePath) {
      throw new WorkspacePathError('File path is required to read file', '');
    }
    const workspace = await this.resolveUserWorkspace(userId, workspaceId);
    const file = await workspace.readFile(filePath);
    const wsId = workspace.getId();

    const logs = this.provenanceLogs.get(wsId) || [];
    const fileLogs = logs.filter(
      (l) => l.path === file.path || l.path.endsWith(file.path) || file.path.endsWith(l.path)
    );
    const lastRecord = fileLogs[fileLogs.length - 1];
    const fileName = file.path.split('/').pop() || file.path;

    return {
      path: file.path,
      name: fileName,
      content: file.content,
      size: file.size || file.content.length,
      language: this.detectLanguage(file.path),
      modifiedAt: file.modifiedAt || Date.now(),
      lastActor: lastRecord ? lastRecord.actor : 'USER',
      lastTaskId: lastRecord?.taskId,
      lastExecutionId: lastRecord?.executionId,
      history: fileLogs,
    };
  }

  public async writeFile(
    userId: string,
    workspaceId: string | undefined,
    filePath: string,
    content: string,
    actor: MutationActor = 'USER',
    meta: { taskId?: string; executionId?: string } = {}
  ): Promise<FileWithMeta> {
    if (!filePath || filePath.trim() === '') {
      throw new WorkspacePathError('File path cannot be empty', '');
    }
    const workspace = await this.resolveUserWorkspace(userId, workspaceId);
    const wsId = workspace.getId();

    let previousContent = '';
    let isCreate = true;
    try {
      const existing = await workspace.readFile(filePath);
      previousContent = existing.content;
      isCreate = false;
    } catch (err) {
      if (err instanceof WorkspacePathError) {
        throw err;
      }
      if (err instanceof SandboxExecutionError && err.statusCode !== 404) {
        throw err;
      }
      isCreate = true;
    }

    await workspace.writeFile(filePath, content);
    const savedFile = await workspace.readFile(filePath);

    const record: FileProvenanceRecord = {
      id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      workspaceId: wsId,
      path: savedFile.path,
      action: isCreate ? 'create' : 'edit',
      actor,
      taskId: meta.taskId,
      executionId: meta.executionId,
      timestamp: Date.now(),
      previousContent,
      newContent: content,
    };

    if (!this.provenanceLogs.has(wsId)) {
      this.provenanceLogs.set(wsId, []);
    }
    this.provenanceLogs.get(wsId)!.push(record);

    const fileName = savedFile.path.split('/').pop() || savedFile.path;

    return {
      path: savedFile.path,
      name: fileName,
      content: savedFile.content,
      size: savedFile.size || savedFile.content.length,
      language: this.detectLanguage(savedFile.path),
      modifiedAt: savedFile.modifiedAt || Date.now(),
      lastActor: actor,
      lastTaskId: meta.taskId,
      lastExecutionId: meta.executionId,
      history: (this.provenanceLogs.get(wsId) || []).filter((l) => l.path === savedFile.path),
    };
  }

  public async deleteFile(
    userId: string,
    workspaceId: string | undefined,
    filePath: string,
    actor: MutationActor = 'USER'
  ): Promise<{ success: boolean; path: string }> {
    if (!filePath || filePath === '/' || filePath === '.') {
      throw new WorkspacePathError('Cannot delete workspace root directory', filePath);
    }
    const workspace = await this.resolveUserWorkspace(userId, workspaceId);
    const wsId = workspace.getId();

    let previousContent = '';
    try {
      const existing = await workspace.readFile(filePath);
      previousContent = existing.content;
    } catch (err) {
      if (err instanceof WorkspacePathError) throw err;
      if (err instanceof SandboxExecutionError && err.statusCode !== 404) throw err;
    }

    await workspace.deleteFile(filePath);

    const record: FileProvenanceRecord = {
      id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      workspaceId: wsId,
      path: filePath,
      action: 'delete',
      actor,
      timestamp: Date.now(),
      previousContent,
    };

    if (!this.provenanceLogs.has(wsId)) {
      this.provenanceLogs.set(wsId, []);
    }
    this.provenanceLogs.get(wsId)!.push(record);

    return { success: true, path: filePath };
  }

  public async renameFile(
    userId: string,
    workspaceId: string | undefined,
    oldPath: string,
    newPath: string,
    actor: MutationActor = 'USER'
  ): Promise<FileWithMeta> {
    if (!oldPath || !newPath) {
      throw new WorkspacePathError('Both old and new paths are required for renaming', '');
    }
    const workspace = await this.resolveUserWorkspace(userId, workspaceId);
    const wsId = workspace.getId();

    const existing = await workspace.readFile(oldPath);
    const content = existing.content;

    await workspace.writeFile(newPath, content);
    await workspace.deleteFile(oldPath);

    const savedFile = await workspace.readFile(newPath);

    const record: FileProvenanceRecord = {
      id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      workspaceId: wsId,
      path: newPath,
      action: 'edit',
      actor,
      timestamp: Date.now(),
      previousContent: `[Renamed from ${oldPath}]`,
      newContent: content,
    };

    if (!this.provenanceLogs.has(wsId)) {
      this.provenanceLogs.set(wsId, []);
    }
    this.provenanceLogs.get(wsId)!.push(record);

    const fileName = savedFile.path.split('/').pop() || savedFile.path;

    return {
      path: savedFile.path,
      name: fileName,
      content: savedFile.content,
      size: savedFile.size || savedFile.content.length,
      language: this.detectLanguage(savedFile.path),
      modifiedAt: savedFile.modifiedAt || Date.now(),
      lastActor: actor,
      history: (this.provenanceLogs.get(wsId) || []).filter((l) => l.path === savedFile.path),
    };
  }

  public async createDirectory(
    userId: string,
    workspaceId: string | undefined,
    dirPath: string,
    actor: MutationActor = 'USER'
  ): Promise<{ success: boolean; path: string }> {
    if (!dirPath || dirPath === '/' || dirPath === '.') {
      throw new WorkspacePathError('Valid directory path is required', dirPath);
    }
    const workspace = await this.resolveUserWorkspace(userId, workspaceId);
    const wsId = workspace.getId();

    if (workspace.makeDir) {
      await workspace.makeDir(dirPath);
    }

    const record: FileProvenanceRecord = {
      id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      workspaceId: wsId,
      path: dirPath,
      action: 'create',
      actor,
      timestamp: Date.now(),
      newContent: '[Directory Created]',
    };

    if (!this.provenanceLogs.has(wsId)) {
      this.provenanceLogs.set(wsId, []);
    }
    this.provenanceLogs.get(wsId)!.push(record);

    return { success: true, path: dirPath };
  }

  public async deleteDirectory(
    userId: string,
    workspaceId: string | undefined,
    dirPath: string,
    actor: MutationActor = 'USER'
  ): Promise<{ success: boolean; path: string }> {
    if (!dirPath || dirPath === '/' || dirPath === '.') {
      throw new WorkspacePathError('Cannot delete root directory', dirPath);
    }
    const workspace = await this.resolveUserWorkspace(userId, workspaceId);
    const wsId = workspace.getId();

    if (workspace.deleteDir) {
      await workspace.deleteDir(dirPath, true);
    }

    const record: FileProvenanceRecord = {
      id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      workspaceId: wsId,
      path: dirPath,
      action: 'delete',
      actor,
      timestamp: Date.now(),
      previousContent: '[Directory Deleted]',
    };

    if (!this.provenanceLogs.has(wsId)) {
      this.provenanceLogs.set(wsId, []);
    }
    this.provenanceLogs.get(wsId)!.push(record);

    return { success: true, path: dirPath };
  }

  public async runCommand(
    userId: string,
    workspaceId: string | undefined,
    command: string,
    options: RunCommandOptions = {}
  ): Promise<CommandResult> {
    if (!command || command.trim() === '') {
      throw new SandboxExecutionError('EXECUTION_FAILED', 'Command cannot be empty.', { statusCode: 400 });
    }
    const workspace = await this.resolveUserWorkspace(userId, workspaceId);
    return workspace.runCommand(command, {
      ...options,
      userId,
    } as RunCommandOptions & { userId: string });
  }

  public async executeCode(
    userId: string,
    workspaceId: string | undefined,
    code: string,
    language: string,
    options?: SandboxCodeExecutionOptions
  ): Promise<CommandResult> {
    if (!code || typeof code !== 'string') {
      throw new SandboxExecutionError('EXECUTION_FAILED', 'Code payload must be non-empty.', {
        statusCode: 400,
      });
    }
    const workspace = await this.resolveUserWorkspace(userId, workspaceId);
    if (typeof workspace.executeCode !== 'function') {
      throw new SandboxExecutionError(
        'SANDBOX_CAPABILITY_UNSUPPORTED',
        'Active workspace does not support structured code execution.',
        { statusCode: 400 }
      );
    }
    return (
      workspace as Workspace & {
        executeCode: (c: string, l: string, o?: SandboxCodeExecutionOptions) => Promise<CommandResult>;
      }
    ).executeCode(code, language, {
      ...options,
      userId,
    });
  }

  public async sendInputToCommand(
    userId: string,
    sessionId: string,
    input: string,
    workspaceId?: string,
    commandId?: string
  ): Promise<boolean> {
    const authedUser = this.assertAuthenticatedUser(userId);
    if (workspaceId) {
      this.assertWorkspaceOwnership(authedUser, workspaceId);
    }
    return activeCommandRegistry.sendInput(sessionId, input, authedUser, workspaceId, commandId);
  }

  public async abortCommandWithOutcome(
    userId: string,
    sessionId: string,
    workspaceId?: string,
    commandId?: string
  ): Promise<CommandCancellationResult> {
    const authedUser = this.assertAuthenticatedUser(userId);
    if (workspaceId) {
      this.assertWorkspaceOwnership(authedUser, workspaceId);
    }
    return activeCommandRegistry.abortWithOutcome(sessionId, authedUser, workspaceId, commandId);
  }

  public async abortCommand(
    userId: string,
    sessionId: string,
    workspaceId?: string,
    commandId?: string
  ): Promise<boolean> {
    const outcome = await this.abortCommandWithOutcome(userId, sessionId, workspaceId, commandId);
    return outcome.remoteTerminated;
  }

  public async executePlan(
    userId: string,
    options: PlanExecutionOptions
  ): Promise<PlanExecutionSummary> {
    const authedUser = this.assertAuthenticatedUser(userId);
    if (options.executionId) {
      const existingOwner = this.executionOwners.get(options.executionId);
      if (existingOwner && existingOwner !== authedUser) {
        throw new SandboxExecutionError(
          'WORKSPACE_ACCESS_DENIED',
          'Access denied: execution identifier is owned by another user.',
          { statusCode: 403 }
        );
      }
    }
    const planWsId = (options.planningResult as any)?.workspaceId || (options.planningResult as any)?.goal?.workspaceId;
    if (planWsId && options.workspaceId && planWsId !== options.workspaceId) {
      throw new SandboxExecutionError(
        'WORKSPACE_INVALID',
        `Workspace mismatch: Plan belongs to workspace ${planWsId}, cannot execute against ${options.workspaceId}`,
        { statusCode: 400 }
      );
    }

    const workspace = await this.resolveUserWorkspace(authedUser, options.workspaceId);
    const wsId = workspace.getId();

    if (planWsId && planWsId !== wsId) {
      throw new SandboxExecutionError(
        'WORKSPACE_INVALID',
        `Workspace mismatch: Plan belongs to workspace ${planWsId}, cannot execute against ${wsId}`,
        { statusCode: 400 }
      );
    }

    const goalId = options.planningResult?.goal?.id;
    const planId = (options.planningResult?.repairedPlan || options.planningResult?.plan)?.id;
    if (options.sessionId && planId) {
      try {
        await di.agentSessionService.associateGoalAndPlan(options.sessionId, goalId, planId, authedUser);
      } catch {
        // Non-blocking
      }
    }

    if (this.workspaceActiveExecution.has(wsId)) {
      const activeExecId = this.workspaceActiveExecution.get(wsId);
      if (activeExecId && this.getPlanExecutionService().isExecutionActive(activeExecId)) {
        throw new Error(
          `Workspace ${wsId} is already running active execution ${activeExecId}. Concurrent executions on the same workspace are rejected.`
        );
      }
    }

    this.workspaceStatuses.set(wsId, 'RUNNING');
    this.workspaceStatusDetails.delete(wsId);

    const handleProgress = (event: PlanExecutionProgressEvent) => {
      this.workspaceActiveExecution.set(wsId, event.executionId);
      this.executionOwners.set(event.executionId, authedUser);
      this.executionWorkspaces.set(event.executionId, wsId);

      if (!this.executionEvents.has(event.executionId)) {
        this.executionEvents.set(event.executionId, []);
      }
      this.executionEvents.get(event.executionId)!.push(event);
      this.eventEmitter.emit(`exec_event:${event.executionId}`, event);
      this.eventEmitter.emit(`ws_event:${wsId}`, event);

      if (options.onProgress) {
        options.onProgress(event);
      }
    };

    const handleFileChanged = (change: {
      path: string;
      action: 'create' | 'edit' | 'delete';
      actor: 'AGENT';
      taskId?: string;
      executionId?: string;
      timestamp: number;
    }) => {
      const record: FileProvenanceRecord = {
        id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        workspaceId: wsId,
        path: change.path,
        action: change.action,
        actor: 'AGENT',
        taskId: change.taskId,
        executionId: change.executionId,
        timestamp: change.timestamp,
      };

      if (!this.provenanceLogs.has(wsId)) {
        this.provenanceLogs.set(wsId, []);
      }
      this.provenanceLogs.get(wsId)!.push(record);
      this.eventEmitter.emit(`file_changed:${wsId}`, record);

      if (options.onFileChanged) {
        options.onFileChanged(change);
      }
    };

    const handleExecutionCreated = (executionId: string, createdWorkspaceId: string) => {
      this.executionOwners.set(executionId, authedUser);
      this.executionWorkspaces.set(executionId, createdWorkspaceId || wsId);
      this.workspaceActiveExecution.set(wsId, executionId);
      if (!this.executionEvents.has(executionId)) {
        this.executionEvents.set(executionId, []);
      }
      if (options.onExecutionCreated) {
        options.onExecutionCreated(executionId, createdWorkspaceId || wsId);
      }
    };

    try {
      const summary = await this.getPlanExecutionService().executePlan({
        ...options,
        userId: authedUser,
        workspaceId: wsId,
        workspaceProvider: this.workspaceProvider,
        onExecutionCreated: handleExecutionCreated,
        onProgress: handleProgress,
        onFileChanged: handleFileChanged,
      });

      this.executionOwners.set(summary.executionId, authedUser);
      this.executionWorkspaces.set(summary.executionId, wsId);
      this.executionSummaries.set(summary.executionId, summary);
      this.workspaceStatuses.set(wsId, summary.success ? 'READY' : 'STOPPED');
      this.workspaceStatusDetails.delete(wsId);
      this.workspaceActiveExecution.delete(wsId);

      if (summary.observation) {
        try {
          const execIntegration = new ExecutionIntegrationService();
          await execIntegration.observePlanExecution(summary.observation);
        } catch (learnErr) {
          console.warn('[WorkspaceService] Non-fatal plan learning observation error:', learnErr);
        }
      }

      return summary;
    } catch (err: unknown) {
      this.workspaceStatuses.set(wsId, 'ERROR');
      this.workspaceStatusDetails.set(wsId, err instanceof Error ? err.message : 'Execution failed');
      this.workspaceActiveExecution.delete(wsId);
      throw err;
    }
  }

  public async stopExecutionWithOutcome(userId: string, executionId: string): Promise<ExecutionStopOutcome> {
    this.assertExecutionOwnership(userId, executionId);
    const planLocalStopped = this.getPlanExecutionService().stopExecution(executionId);
    const bulk = await activeCommandRegistry.abortByExecutionOrWorkspace(userId, { executionId });
    const localStopped = Boolean(planLocalStopped || bulk.localStopped);

    let terminationState: TerminationState = 'not_applicable';
    if (bulk.attempted > 0) {
      if (bulk.remoteTerminated) {
        terminationState = 'confirmed';
      } else if (bulk.failed > 0) {
        terminationState = 'failed';
      } else if (bulk.unconfirmed > 0) {
        terminationState = 'unconfirmed';
      } else if (bulk.unknown > 0) {
        terminationState = 'unknown';
      }
    }

    const remoteTerminated = bulk.remoteTerminated;
    const hasUnresolvedRemote = bulk.unconfirmed > 0 || bulk.unknown > 0 || bulk.failed > 0;
    let updatedStatus: WorkspaceStatus | undefined;

    const candidateWorkspaces = new Set<string>();
    const mappedWs = this.executionWorkspaces.get(executionId);
    if (mappedWs) {
      candidateWorkspaces.add(mappedWs);
    }
    for (const [wsId, activeExecId] of this.workspaceActiveExecution.entries()) {
      if (activeExecId === executionId) {
        this.workspaceActiveExecution.delete(wsId);
        candidateWorkspaces.add(wsId);
      }
    }

    for (const wsId of candidateWorkspaces) {
      if (bulk.failed > 0) {
        updatedStatus = 'ERROR';
        this.workspaceStatusDetails.set(
          wsId,
          'Execution stop requested; remote command termination failed.'
        );
      } else if (bulk.unconfirmed > 0 || bulk.unknown > 0) {
        updatedStatus = 'RUNNING';
        this.workspaceStatusDetails.set(
          wsId,
          `Local execution stopped; remote command termination is ${terminationState}.`
        );
      } else if (localStopped || remoteTerminated) {
        updatedStatus = 'STOPPED';
        this.workspaceStatusDetails.delete(wsId);
      }
      if (updatedStatus) {
        this.workspaceStatuses.set(wsId, updatedStatus);
      }
    }

    const message =
      bulk.failed > 0
        ? 'Local execution stopped, but remote command termination failed.'
        : bulk.unconfirmed > 0
        ? 'Local execution stopped, but remote command termination is unconfirmed.'
        : bulk.unknown > 0
        ? 'Local execution stopped, but remote command termination state is unknown.'
        : remoteTerminated
        ? 'Execution stopped and remote command termination confirmed.'
        : localStopped
        ? 'Local execution stopped.'
        : 'No active execution found to stop.';

    return {
      stopped: localStopped && !hasUnresolvedRemote,
      localStopped,
      remoteTerminated,
      terminationState,
      commandCancellation: bulk,
      workspaceStatus: updatedStatus,
      message,
    };
  }

  public async stopExecution(userId: string, executionId: string): Promise<boolean> {
    const outcome = await this.stopExecutionWithOutcome(userId, executionId);
    return outcome.stopped;
  }

  public getExecutionSummary(userId: string, executionId: string): PlanExecutionSummary | undefined {
    this.assertExecutionOwnership(userId, executionId);
    return this.executionSummaries.get(executionId);
  }

  public getExecutionEvents(userId: string, executionId: string): PlanExecutionProgressEvent[] {
    this.assertExecutionOwnership(userId, executionId);
    return this.executionEvents.get(executionId) || [];
  }

  public subscribeExecutionEvents(
    userId: string,
    executionId: string,
    handler: (event: PlanExecutionProgressEvent) => void
  ): () => void {
    this.assertExecutionOwnership(userId, executionId);
    const eventName = `exec_event:${executionId}`;
    this.eventEmitter.on(eventName, handler);
    return () => {
      this.eventEmitter.off(eventName, handler);
    };
  }

  public recordChangeSetAudit(entry: {
    changeSetId: string;
    sessionId?: string;
    executionId?: string;
    workspaceId: string;
    action: 'apply' | 'reject' | 'conflict';
    timestamp: number;
    result: 'success' | 'conflict' | 'rejected' | 'applied';
    path?: string;
    details?: string;
  }): void {
    const wsId = assertValidWorkspaceId(entry.workspaceId);
    const record: FileProvenanceRecord = {
      id: `cs_audit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      workspaceId: wsId,
      path: entry.path || `[changeset:${entry.changeSetId}]`,
      action: entry.action === 'reject' ? 'delete' : 'edit',
      actor: 'USER',
      executionId: entry.executionId,
      timestamp: entry.timestamp,
      changeSetId: entry.changeSetId,
      sessionId: entry.sessionId,
      changeSetAction: entry.action,
      result: entry.result,
    };

    if (!this.provenanceLogs.has(wsId)) {
      this.provenanceLogs.set(wsId, []);
    }
    this.provenanceLogs.get(wsId)!.push(record);
    this.eventEmitter.emit(`file_changed:${wsId}`, record);
  }

  public getFileAuditLog(
    userId: string,
    workspaceId: string,
    filePath?: string
  ): FileProvenanceRecord[] {
    this.assertWorkspaceOwnership(userId, workspaceId);
    const validWsId = assertValidWorkspaceId(workspaceId);
    const logs = this.provenanceLogs.get(validWsId) || [];
    if (!filePath) {
      return logs;
    }
    return logs.filter(
      (l) => l.path === filePath || l.path.endsWith(filePath) || filePath.endsWith(l.path)
    );
  }
}

export const globalWorkspaceService = new WorkspaceService();
