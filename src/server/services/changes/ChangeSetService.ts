import {
  type ChangeSet,
  type ChangeSetValidationResult,
  type FileChange,
  type FileChangeOperation,
} from '../../../agent/changes/ChangeSetTypes.js';
import {
  computeContentHash,
  generateUnifiedDiff,
} from '../../../agent/changes/DiffGenerator.js';
import { SandboxExecutionError } from '../../../agent/workspace/SandboxContract.js';
import { WorkspacePathError } from '../../../agent/workspace/WorkspaceTypes.js';
import {
  assertValidWorkspaceId,
  resolveSandboxWorkspacePath,
} from '../../workspace/workspacePolicy.js';
import { AgentSessionService } from '../session/AgentSessionService.js';
import { WorkspaceService, globalWorkspaceService } from '../workspace/WorkspaceService.js';

export interface RecordMutationParams {
  userId?: string;
  sessionId: string;
  workspaceId: string;
  executionId?: string;
  path: string;
  operation: FileChangeOperation;
  beforeContent?: string;
  afterContent?: string;
  metadata?: Record<string, unknown>;
}

export interface ChangeSetActionOptions {
  userId: string;
  sessionId?: string;
  workspaceId?: string;
  workspaceService?: WorkspaceService;
}

export class ChangeSetService {
  private changeSets: Map<string, ChangeSet> = new Map();
  private sessionIndex: Map<string, Set<string>> = new Map();
  private workspaceIndex: Map<string, Set<string>> = new Map();
  private executionIndex: Map<string, string> = new Map(); // executionId -> changeSetId
  private sessionService?: AgentSessionService;
  private locks: Map<string, Promise<void>> = new Map();

  constructor(sessionService?: AgentSessionService) {
    this.sessionService = sessionService;
  }

  private async acquireLock(changeSetId: string): Promise<() => void> {
    while (this.locks.has(changeSetId)) {
      await this.locks.get(changeSetId);
    }
    let release!: () => void;
    const p = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.locks.set(changeSetId, p);
    return () => {
      this.locks.delete(changeSetId);
      release();
    };
  }

  private recordAuditEntry(
    changeSet: ChangeSet,
    options: ChangeSetActionOptions,
    action: 'apply' | 'reject' | 'conflict',
    result: 'success' | 'conflict' | 'rejected' | 'applied',
    details?: string
  ): void {
    const wsService = options.workspaceService || (globalWorkspaceService as unknown as WorkspaceService);
    if (wsService && typeof wsService.recordChangeSetAudit === 'function') {
      try {
        wsService.recordChangeSetAudit({
          changeSetId: changeSet.changeSetId,
          sessionId: options.sessionId || changeSet.sessionId,
          executionId: changeSet.executionId,
          workspaceId: changeSet.workspaceId,
          action,
          timestamp: Date.now(),
          result,
          details,
        });
      } catch (err) {
        console.warn('[ChangeSetService] Failed to record audit log entry:', err);
      }
    }
  }

  public setSessionService(service: AgentSessionService): void {
    this.sessionService = service;
  }

  /**
   * Fail-closed POSIX workspace path validation preventing directory traversal and host path escapes.
   */
  public static validatePath(filePath: string, workspaceRoot?: string): void {
    resolveSandboxWorkspacePath(filePath, workspaceRoot);
  }

  private assertActionOwnership(changeSet: ChangeSet, options: ChangeSetActionOptions): void {
    if (!options.userId) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Authenticated user identity is required for ChangeSet operations.',
        { statusCode: 403 }
      );
    }
    if (changeSet.userId && changeSet.userId !== options.userId) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Access denied: ChangeSet belongs to another user.',
        { statusCode: 403 }
      );
    }
    if (options.sessionId && options.sessionId !== changeSet.sessionId) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        `Session mismatch: ChangeSet belongs to session ${changeSet.sessionId}, not ${options.sessionId}`,
        { statusCode: 403 }
      );
    }
    if (options.workspaceId && options.workspaceId !== changeSet.workspaceId) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        `Workspace mismatch: ChangeSet belongs to workspace ${changeSet.workspaceId}, not ${options.workspaceId}`,
        { statusCode: 403 }
      );
    }
  }

  /**
   * Records a file mutation performed during an agent execution, aggregating
   * it into the active ChangeSet for the session/execution.
   */
  public async recordFileMutation(params: RecordMutationParams): Promise<ChangeSet> {
    const {
      userId,
      sessionId,
      workspaceId,
      executionId,
      path: filePath,
      operation,
      beforeContent = '',
      afterContent = '',
      metadata,
    } = params;

    const validWsId = assertValidWorkspaceId(workspaceId);
    ChangeSetService.validatePath(filePath);

    let changeSetId = executionId ? this.executionIndex.get(executionId) : undefined;
    let changeSet = changeSetId ? this.changeSets.get(changeSetId) : undefined;

    if (!changeSet || changeSet.status === 'APPLIED' || changeSet.status === 'REJECTED') {
      changeSetId = `cs_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      changeSet = {
        changeSetId,
        userId,
        sessionId,
        executionId,
        workspaceId: validWsId,
        status: 'PROPOSED',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        files: [],
        summary: `Proposed changes for session ${sessionId}`,
      };
      this.changeSets.set(changeSetId, changeSet);

      if (!this.sessionIndex.has(sessionId)) {
        this.sessionIndex.set(sessionId, new Set());
      }
      this.sessionIndex.get(sessionId)!.add(changeSetId);

      if (!this.workspaceIndex.has(validWsId)) {
        this.workspaceIndex.set(validWsId, new Set());
      }
      this.workspaceIndex.get(validWsId)!.add(changeSetId);

      if (executionId) {
        this.executionIndex.set(executionId, changeSetId);
      }
    } else if (userId && !changeSet.userId) {
      changeSet.userId = userId;
    }

    const existingFileIndex = changeSet.files.findIndex((f) => f.path === filePath);

    if (existingFileIndex >= 0) {
      const existingFile = changeSet.files[existingFileIndex];
      const effectiveBefore =
        existingFile.operation === 'CREATE' ? '' : (existingFile.before ?? beforeContent);
      const effectiveOp: FileChangeOperation =
        existingFile.operation === 'CREATE'
          ? operation === 'DELETE'
            ? 'DELETE'
            : 'CREATE'
          : operation;

      const diffResult = generateUnifiedDiff(filePath, effectiveBefore, afterContent, effectiveOp);
      const updatedFileChange: FileChange = {
        path: filePath,
        operation: effectiveOp,
        before: effectiveBefore,
        after: afterContent,
        diff: diffResult.diff,
        beforeHash: computeContentHash(effectiveBefore),
        afterHash: computeContentHash(afterContent),
        additions: diffResult.additions,
        deletions: diffResult.deletions,
        metadata: {
          ...existingFile.metadata,
          ...metadata,
          additions: diffResult.additions,
          deletions: diffResult.deletions,
        },
      };

      changeSet.files[existingFileIndex] = updatedFileChange;
    } else {
      const diffResult = generateUnifiedDiff(filePath, beforeContent, afterContent, operation);
      const fileChange: FileChange = {
        path: filePath,
        operation,
        before: beforeContent,
        after: afterContent,
        diff: diffResult.diff,
        beforeHash: computeContentHash(beforeContent),
        afterHash: computeContentHash(afterContent),
        additions: diffResult.additions,
        deletions: diffResult.deletions,
        metadata: {
          ...metadata,
          additions: diffResult.additions,
          deletions: diffResult.deletions,
        },
      };

      changeSet.files.push(fileChange);
    }

    if (metadata) {
      changeSet.metadata = {
        ...changeSet.metadata,
        ...metadata,
      };
    }

    changeSet.updatedAt = Date.now();

    this.sessionService?.emitSessionEvent({
      type: 'change_set_updated',
      sessionId,
      workspaceId: validWsId,
      executionId,
      goalId: (metadata?.goalId as string) || (changeSet.metadata?.goalId as string),
      planId: (metadata?.planId as string) || (changeSet.metadata?.planId as string),
      taskId: (metadata?.taskId as string) || (changeSet.metadata?.taskId as string),
      timestamp: Date.now(),
      data: {
        changeSetId: changeSet.changeSetId,
        status: changeSet.status,
        filesCount: changeSet.files.length,
        files: changeSet.files.map((f) => ({
          path: f.path,
          operation: f.operation,
          additions: f.additions,
          deletions: f.deletions,
        })),
        changeSet,
      },
    });

    return changeSet;
  }

  public getChangeSet(changeSetId: string, userId?: string): ChangeSet | undefined {
    const cs = this.changeSets.get(changeSetId);
    if (!cs) return undefined;
    if (userId && cs.userId && cs.userId !== userId) {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Access denied: ChangeSet belongs to another user.',
        { statusCode: 403 }
      );
    }
    return cs;
  }

  public getChangeSetsBySession(sessionId: string, userId?: string): ChangeSet[] {
    const ids = this.sessionIndex.get(sessionId);
    if (!ids) return [];
    return Array.from(ids)
      .map((id) => this.changeSets.get(id))
      .filter((cs): cs is ChangeSet => cs !== undefined && (!userId || !cs.userId || cs.userId === userId));
  }

  public getChangeSetsByWorkspace(workspaceId: string, userId?: string): ChangeSet[] {
    assertValidWorkspaceId(workspaceId);
    const ids = this.workspaceIndex.get(workspaceId);
    if (!ids) return [];
    return Array.from(ids)
      .map((id) => this.changeSets.get(id))
      .filter((cs): cs is ChangeSet => cs !== undefined && (!userId || !cs.userId || cs.userId === userId));
  }

  /**
   * Validates ChangeSet files strictly via the authorized sandbox WorkspaceService (zero host fs).
   */
  public async validateChangeSetState(
    changeSet: ChangeSet,
    options: ChangeSetActionOptions
  ): Promise<ChangeSetValidationResult> {
    this.assertActionOwnership(changeSet, options);
    assertValidWorkspaceId(changeSet.workspaceId);

    const wsService = options.workspaceService;
    if (!wsService) {
      throw new SandboxExecutionError(
        'SANDBOX_UNAVAILABLE',
        'WorkspaceService sandbox boundary is required to validate ChangeSet state.',
        { statusCode: 503 }
      );
    }

    const conflicts: Array<{ path: string; reason: string; expectedHash?: string; currentHash?: string }> = [];

    for (const file of changeSet.files) {
      ChangeSetService.validatePath(file.path);

      let currentContent: string | null = null;
      try {
        const res = await wsService.readFile(options.userId, changeSet.workspaceId, file.path);
        currentContent = res.content;
      } catch (err) {
        if (
          err instanceof WorkspacePathError ||
          (err instanceof SandboxExecutionError && err.code !== 'EXECUTION_FAILED')
        ) {
          throw err;
        }
        if (err instanceof SandboxExecutionError && err.statusCode !== 404) {
          throw err;
        }
        currentContent = null;
      }

      const currentHash = currentContent !== null ? computeContentHash(currentContent) : undefined;

      if (file.operation === 'MODIFY') {
        if (currentContent === null) {
          conflicts.push({
            path: file.path,
            reason: 'File was deleted or missing in workspace',
            expectedHash: file.afterHash,
          });
        } else if (currentHash !== file.afterHash && currentHash !== file.beforeHash) {
          conflicts.push({
            path: file.path,
            reason: 'File content was modified concurrently in workspace',
            expectedHash: file.afterHash,
            currentHash,
          });
        }
      } else if (file.operation === 'CREATE') {
        if (currentContent !== null && currentHash !== file.afterHash) {
          conflicts.push({
            path: file.path,
            reason: 'A conflicting file was created concurrently in workspace',
            expectedHash: file.afterHash,
            currentHash,
          });
        }
      } else if (file.operation === 'DELETE') {
        if (currentContent !== null && currentHash !== file.beforeHash) {
          conflicts.push({
            path: file.path,
            reason: 'File exists with conflicting content in workspace',
            expectedHash: undefined,
            currentHash,
          });
        }
      }
    }

    return {
      valid: conflicts.length === 0,
      conflicts,
    };
  }

  public async applyChangeSet(changeSetId: string, options: ChangeSetActionOptions): Promise<ChangeSet> {
    const release = await this.acquireLock(changeSetId);
    try {
      const changeSet = this.changeSets.get(changeSetId);
      if (!changeSet) {
        throw new Error(`ChangeSet not found: ${changeSetId}`);
      }

      this.assertActionOwnership(changeSet, options);
      assertValidWorkspaceId(changeSet.workspaceId);

      const wsService = options.workspaceService;
      if (!wsService) {
        throw new SandboxExecutionError(
          'SANDBOX_UNAVAILABLE',
          'WorkspaceService sandbox boundary is required to apply ChangeSet.',
          { statusCode: 503 }
        );
      }

      if (changeSet.status === 'APPLIED') {
        return changeSet;
      }
      if (changeSet.status === 'REJECTED') {
        throw new Error(`Cannot apply rejected ChangeSet: ${changeSetId}`);
      }
      if (changeSet.status === 'CONFLICT') {
        throw new Error(`Cannot apply conflicting ChangeSet: ${changeSetId}`);
      }
      if (changeSet.status !== 'PROPOSED') {
        throw new Error(`Invalid state transition: Cannot apply ChangeSet in status ${changeSet.status}`);
      }

      const validation = await this.validateChangeSetState(changeSet, options);
      if (!validation.valid) {
        changeSet.status = 'CONFLICT';
        changeSet.conflictReason = validation.conflicts.map((c) => `${c.path}: ${c.reason}`).join('; ');
        changeSet.updatedAt = Date.now();

        this.recordAuditEntry(changeSet, options, 'conflict', 'conflict', changeSet.conflictReason);

        this.sessionService?.emitSessionEvent({
          type: 'change_set_conflict',
          sessionId: changeSet.sessionId,
          workspaceId: changeSet.workspaceId,
          executionId: changeSet.executionId,
          timestamp: Date.now(),
          data: {
            changeSetId,
            status: 'CONFLICT',
            conflictReason: changeSet.conflictReason,
            changeSet,
          },
        });

        throw new Error(`Conflict detected while applying change set: ${changeSet.conflictReason}`);
      }

      try {
        for (const file of changeSet.files) {
          ChangeSetService.validatePath(file.path);

          if (file.operation === 'DELETE') {
            try {
              await wsService.deleteFile(options.userId, changeSet.workspaceId, file.path, 'USER');
            } catch (delErr) {
              if (delErr instanceof SandboxExecutionError && delErr.statusCode === 404) {
                continue;
              }
              throw delErr;
            }
          } else {
            await wsService.writeFile(
              options.userId,
              changeSet.workspaceId,
              file.path,
              file.after ?? '',
              'USER',
              { executionId: changeSet.executionId }
            );
          }
        }
      } catch (mutationErr: any) {
        this.sessionService?.emitSessionEvent({
          type: 'change_set_failed',
          sessionId: changeSet.sessionId,
          workspaceId: changeSet.workspaceId,
          executionId: changeSet.executionId,
          timestamp: Date.now(),
          data: {
            changeSetId,
            error: mutationErr.message || 'Failed to apply mutations to workspace',
          },
        });
        throw mutationErr;
      }

      changeSet.status = 'APPLIED';
      changeSet.conflictReason = undefined;
      changeSet.updatedAt = Date.now();

      this.recordAuditEntry(changeSet, options, 'apply', 'applied');

      this.sessionService?.emitSessionEvent({
        type: 'change_set_applied',
        sessionId: changeSet.sessionId,
        workspaceId: changeSet.workspaceId,
        executionId: changeSet.executionId,
        timestamp: Date.now(),
        data: {
          changeSetId,
          status: 'APPLIED',
          filesCount: changeSet.files.length,
          changeSet,
        },
      });

      return changeSet;
    } finally {
      release();
    }
  }

  public async rejectChangeSet(changeSetId: string, options: ChangeSetActionOptions): Promise<ChangeSet> {
    const release = await this.acquireLock(changeSetId);
    try {
      const changeSet = this.changeSets.get(changeSetId);
      if (!changeSet) {
        throw new Error(`ChangeSet not found: ${changeSetId}`);
      }

      this.assertActionOwnership(changeSet, options);
      assertValidWorkspaceId(changeSet.workspaceId);

      const wsService = options.workspaceService;
      if (!wsService) {
        throw new SandboxExecutionError(
          'SANDBOX_UNAVAILABLE',
          'WorkspaceService sandbox boundary is required to reject ChangeSet.',
          { statusCode: 503 }
        );
      }

      if (changeSet.status === 'REJECTED') {
        return changeSet;
      }
      if (changeSet.status === 'APPLIED') {
        throw new Error(`Cannot reject already applied ChangeSet: ${changeSetId}`);
      }
      if (changeSet.status === 'CONFLICT') {
        throw new Error(`Cannot reject conflicting ChangeSet: ${changeSetId}`);
      }
      if (changeSet.status !== 'PROPOSED') {
        throw new Error(`Invalid state transition: Cannot reject ChangeSet in status ${changeSet.status}`);
      }

      const validation = await this.validateChangeSetState(changeSet, options);
      if (!validation.valid) {
        changeSet.status = 'CONFLICT';
        changeSet.conflictReason =
          'Reject blocked due to concurrent modifications: ' +
          validation.conflicts.map((c) => `${c.path}: ${c.reason}`).join('; ');
        changeSet.updatedAt = Date.now();

        this.recordAuditEntry(changeSet, options, 'conflict', 'conflict', changeSet.conflictReason);

        this.sessionService?.emitSessionEvent({
          type: 'change_set_conflict',
          sessionId: changeSet.sessionId,
          workspaceId: changeSet.workspaceId,
          executionId: changeSet.executionId,
          timestamp: Date.now(),
          data: {
            changeSetId,
            status: 'CONFLICT',
            conflictReason: changeSet.conflictReason,
            changeSet,
          },
        });

        throw new Error(`Conflict detected while rejecting change set: ${changeSet.conflictReason}`);
      }

      try {
        for (const file of changeSet.files) {
          ChangeSetService.validatePath(file.path);

          if (file.operation === 'CREATE') {
            try {
              await wsService.deleteFile(options.userId, changeSet.workspaceId, file.path, 'USER');
            } catch (delErr) {
              if (delErr instanceof SandboxExecutionError && delErr.statusCode === 404) {
                continue;
              }
              throw delErr;
            }
          } else if (file.operation === 'MODIFY' || file.operation === 'DELETE') {
            await wsService.writeFile(
              options.userId,
              changeSet.workspaceId,
              file.path,
              file.before ?? '',
              'USER',
              { executionId: changeSet.executionId }
            );
          }
        }
      } catch (rollbackErr: any) {
        this.sessionService?.emitSessionEvent({
          type: 'change_set_failed',
          sessionId: changeSet.sessionId,
          workspaceId: changeSet.workspaceId,
          executionId: changeSet.executionId,
          timestamp: Date.now(),
          data: {
            changeSetId,
            error: rollbackErr.message || 'Failed to roll back workspace mutations',
          },
        });
        throw rollbackErr;
      }

      changeSet.status = 'REJECTED';
      changeSet.updatedAt = Date.now();

      this.recordAuditEntry(changeSet, options, 'reject', 'rejected');

      this.sessionService?.emitSessionEvent({
        type: 'change_set_rejected',
        sessionId: changeSet.sessionId,
        workspaceId: changeSet.workspaceId,
        executionId: changeSet.executionId,
        timestamp: Date.now(),
        data: {
          changeSetId,
          status: 'REJECTED',
          filesCount: changeSet.files.length,
          changeSet,
        },
      });

      return changeSet;
    } finally {
      release();
    }
  }
}

export const globalChangeSetService = new ChangeSetService();
