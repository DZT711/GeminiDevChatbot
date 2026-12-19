import express from 'express';
import {
  type BulkCancellationResult,
  type CommandCancellationResult,
  isSandboxExecutionError,
  type TerminationState,
} from '../../agent/workspace/SandboxContract.js';
import { WorkspacePathError } from '../../agent/workspace/WorkspaceTypes.js';
import { resolveSandboxConfig } from '../config/sandboxConfig.js';
import { di } from '../di.js';
import { AgentIntegrationService } from '../services/agentIntegration/AgentIntegrationService.js';
import { PlanExecutionApproval } from '../services/agentIntegration/planning/PlanExecutionService.js';
import { GoalPlanningResult } from '../services/agentIntegration/planning/GoalPlanningTypes.js';
import { globalWorkspaceService } from '../services/workspace/WorkspaceService.js';
import { formatAgentError } from '../utils/agentErrorFormatter.js';
import { buildPublicErrorResponse, generateSafeCorrelationId, sanitizeServerErrorMessage } from '../utils/publicError.js';
import { assertValidWorkspaceId, redactSandboxSecrets } from '../workspace/workspacePolicy.js';
import { isAuthConfigError, verifyControllerJwt } from './utils.js';

export const router = express.Router();

class WorkspaceHttpAuthError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'WorkspaceHttpAuthError';
  }
}

/**
 * Strictly requires a valid Bearer JWT.
 * Rejects spoofable x-workspace-user-id headers, query-string tokens, and default_user fallbacks.
 */
async function requireAuthenticatedUserId(req: express.Request): Promise<string> {
  if (typeof req.query?.token === 'string' && req.query.token.trim() !== '') {
    throw new WorkspaceHttpAuthError(
      401,
      'UNAUTHENTICATED',
      'Query string authentication tokens are not accepted; use an Authorization Bearer token.'
    );
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new WorkspaceHttpAuthError(401, 'UNAUTHENTICATED', 'Authentication Bearer token is required.');
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw new WorkspaceHttpAuthError(401, 'UNAUTHENTICATED', 'Authentication Bearer token is empty.');
  }

  try {
    const { payload } = await verifyControllerJwt(token);
    if (!payload || typeof payload.id !== 'string' || !payload.id.trim() || payload.id === 'default_user') {
      throw new WorkspaceHttpAuthError(401, 'UNAUTHENTICATED', 'Invalid authentication token payload.');
    }
    return payload.id;
  } catch (err) {
    if (err instanceof WorkspaceHttpAuthError) {
      throw err;
    }
    if (isAuthConfigError(err)) {
      throw err;
    }
    throw new WorkspaceHttpAuthError(401, 'UNAUTHENTICATED', 'Invalid or expired authentication token.');
  }
}

function sendWorkspaceError(
  res: express.Response,
  err: unknown,
  fallbackMessage = 'Workspace operation failed'
): void {
  const correlationId = generateSafeCorrelationId('ws');

  if (isAuthConfigError(err)) {
    res.status(503).json({
      code: 'AUTH_CONFIG_UNAVAILABLE',
      error: 'Authentication configuration is missing or insecure.',
      correlationId,
    });
    return;
  }

  if (err instanceof WorkspaceHttpAuthError) {
    res.status(err.statusCode).json({
      code: err.code,
      error: sanitizeServerErrorMessage(err.message, 'Authentication error.'),
      correlationId,
    });
    return;
  }

  if (isSandboxExecutionError(err)) {
    res.status(err.statusCode).json({
      code: err.code,
      category: err.category,
      error: sanitizeServerErrorMessage(err.message, fallbackMessage),
      retryable: err.retryable,
      correlationId,
    });
    return;
  }

  if (err instanceof WorkspacePathError || (err as { name?: string })?.name === 'WorkspacePathError') {
    res.status(400).json({
      code: 'WORKSPACE_PATH_INVALID',
      category: 'WORKSPACE',
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : fallbackMessage, fallbackMessage),
      correlationId,
    });
    return;
  }

  const msg = sanitizeServerErrorMessage(err, fallbackMessage);
  if (msg.toLowerCase().includes('conflict')) {
    res.status(409).json({ code: 'CONFLICT', error: msg, correlationId });
    return;
  }
  if (msg.toLowerCase().includes('mismatch') || msg.toLowerCase().includes('access denied')) {
    res.status(403).json({ code: 'WORKSPACE_ACCESS_DENIED', error: msg, correlationId });
    return;
  }
  if (msg.toLowerCase().includes('not found')) {
    res.status(404).json({ code: 'NOT_FOUND', error: msg, correlationId });
    return;
  }

  const publicErr = buildPublicErrorResponse(err, {
    correlationId,
    defaultCode: 'INTERNAL_ERROR',
    fallbackMessage,
    statusCode: 500,
  });
  res.status(500).json({ code: publicErr.code, error: publicErr.error, correlationId: publicErr.correlationId });
}

/**
 * GET /api/workspace/capabilities
 * Returns truthful sandbox capability & health status for the authenticated user
 */
router.get('/workspace/capabilities', async (req, res) => {
  try {
    await requireAuthenticatedUserId(req);
    const info = await globalWorkspaceService.getSandboxCapabilities();
    res.json(info);
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to inspect sandbox capabilities');
  }
});

/**
 * GET /api/workspace
 * Returns summary of current active workspace
 */
router.get('/workspace', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const workspaceId = req.query.workspaceId as string | undefined;
    const summary = await globalWorkspaceService.getActiveWorkspaceSummary(userId, workspaceId);
    const userWorkspaces = await globalWorkspaceService.listUserWorkspaces(userId);

    res.json({
      workspace: summary,
      workspaces: userWorkspaces,
    });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to fetch workspace');
  }
});

/**
 * POST /api/workspace
 * Select or initialize workspace
 */
router.post('/workspace', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { workspaceId } = req.body || {};
    const targetWsId = workspaceId
      ? assertValidWorkspaceId(workspaceId)
      : `ws_${Date.now()}`;
    const workspace = await globalWorkspaceService.resolveUserWorkspace(userId, targetWsId);
    const summary = await globalWorkspaceService.getActiveWorkspaceSummary(userId, workspace.getId());

    res.json({
      success: true,
      workspace: summary,
    });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to set workspace');
  }
});

/**
 * GET /api/workspace/files
 * List directory entries
 */
router.get('/workspace/files', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const workspaceId = req.query.workspaceId as string | undefined;
    const dirPath = (req.query.path as string) || '.';

    const listing = await globalWorkspaceService.listFiles(userId, workspaceId, dirPath);
    res.json({
      path: listing.path,
      total: listing.total,
      entries: listing.entries,
    });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to list files');
  }
});

/**
 * GET /api/workspace/file
 * Read file with metadata & provenance
 */
router.get('/workspace/file', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const workspaceId = req.query.workspaceId as string | undefined;
    const filePath = req.query.path as string;

    if (!filePath) {
      return res.status(400).json({ code: 'WORKSPACE_PATH_INVALID', error: 'File path is required' });
    }

    const file = await globalWorkspaceService.readFile(userId, workspaceId, filePath);
    res.json({ file });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to read file');
  }
});

/**
 * PUT /api/workspace/file
 * Create or edit file (Actor = USER)
 */
router.put('/workspace/file', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { path: filePath, content, workspaceId, actor = 'USER' } = req.body || {};

    if (!filePath) {
      return res.status(400).json({ code: 'WORKSPACE_PATH_INVALID', error: 'Path is required' });
    }
    if (content === undefined || content === null) {
      return res.status(400).json({ code: 'BAD_REQUEST', error: 'Content is required' });
    }

    const savedFile = await globalWorkspaceService.writeFile(
      userId,
      workspaceId,
      filePath,
      String(content),
      actor === 'AGENT' ? 'AGENT' : 'USER'
    );

    res.json({
      success: true,
      file: savedFile,
    });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to write file');
  }
});

/**
 * DELETE /api/workspace/file
 * Delete file (Actor = USER)
 */
router.delete('/workspace/file', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const filePath = (req.query.path as string) || req.body?.path;
    const workspaceId = (req.query.workspaceId as string) || req.body?.workspaceId;

    if (!filePath) {
      return res.status(400).json({ code: 'WORKSPACE_PATH_INVALID', error: 'Path is required' });
    }

    const result = await globalWorkspaceService.deleteFile(userId, workspaceId, filePath, 'USER');
    res.json(result);
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to delete file');
  }
});

/**
 * POST /api/workspace/file/rename
 * Rename file (Actor = USER)
 */
router.post('/workspace/file/rename', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { oldPath, newPath, workspaceId } = req.body || {};

    if (!oldPath || !newPath) {
      return res.status(400).json({ code: 'WORKSPACE_PATH_INVALID', error: 'oldPath and newPath are required' });
    }

    const renamed = await globalWorkspaceService.renameFile(userId, workspaceId, oldPath, newPath, 'USER');
    res.json({ success: true, file: renamed });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to rename file');
  }
});

/**
 * POST /api/workspace/directory
 * Create a new directory
 */
router.post('/workspace/directory', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { path: dirPath, workspaceId } = req.body || {};

    if (!dirPath) {
      return res.status(400).json({ code: 'WORKSPACE_PATH_INVALID', error: 'Directory path is required' });
    }

    const result = await globalWorkspaceService.createDirectory(userId, workspaceId, dirPath, 'USER');
    res.json(result);
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to create directory');
  }
});

/**
 * DELETE /api/workspace/directory
 * Delete a directory and all its contents
 */
router.delete('/workspace/directory', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const dirPath = (req.query.path as string) || req.body?.path;
    const workspaceId = (req.query.workspaceId as string) || req.body?.workspaceId;

    if (!dirPath) {
      return res.status(400).json({ code: 'WORKSPACE_PATH_INVALID', error: 'Directory path is required' });
    }

    const result = await globalWorkspaceService.deleteDirectory(userId, workspaceId, dirPath, 'USER');
    res.json(result);
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to delete directory');
  }
});

/**
 * POST /api/workspace/command
 * Run command inside cloud sandbox workspace
 */
router.post('/workspace/command', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { command, cwd, timeoutMs, workspaceId, input, sessionId } = req.body || {};

    if (!command || typeof command !== 'string') {
      return res.status(400).json({ code: 'BAD_REQUEST', error: 'Command string is required' });
    }

    const effectiveSessionId = sessionId || `cmd_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    req.on('close', () => {
      if (!res.writableEnded) {
        globalWorkspaceService.abortCommand(userId, effectiveSessionId, workspaceId).catch(() => {});
      }
    });

    const startTime = Date.now();
    const result = await globalWorkspaceService.runCommand(userId, workspaceId, command, {
      cwd,
      timeoutMs: timeoutMs || (sessionId ? 180000 : 30000),
      input,
      sessionId: effectiveSessionId,
    });

    res.json({
      ...result,
      durationMs: Date.now() - startTime,
    });
  } catch (err) {
    sendWorkspaceError(res, err, 'Command execution failed');
  }
});

/**
 * POST /api/workspace/command/stream
 * Stream command output in real-time using SSE inside cloud sandbox
 */
router.post('/workspace/command/stream', async (req, res) => {
  let userId: string;
  try {
    userId = await requireAuthenticatedUserId(req);
  } catch (err) {
    sendWorkspaceError(res, err, 'Authentication required');
    return;
  }

  const { command, cwd, timeoutMs, workspaceId, input, sessionId } = req.body || {};
  if (!command || typeof command !== 'string') {
    return res.status(400).json({ code: 'BAD_REQUEST', error: 'Command string is required' });
  }

  try {
    if (workspaceId) {
      globalWorkspaceService.assertWorkspaceOwnership(userId, workspaceId);
    }
  } catch (err) {
    sendWorkspaceError(res, err, 'Workspace access denied');
    return;
  }

  const cfg = resolveSandboxConfig();
  if (!cfg.enabled) {
    const corrId = generateSafeCorrelationId('ws');
    return res.status(cfg.errorCode === 'SANDBOX_PROVIDER_UNSUPPORTED' ? 400 : 503).json({
      code: cfg.errorCode || 'EXECUTION_DISABLED',
      error: sanitizeServerErrorMessage(cfg.reason, 'Sandbox execution is disabled or misconfigured.'),
      correlationId: corrId,
    });
  }

  const effectiveSessionId = sessionId || `cmd_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let isCompleted = false;

  req.on('close', () => {
    if (!isCompleted) {
      globalWorkspaceService.abortCommand(userId, effectiveSessionId, workspaceId).catch(() => {});
    }
  });

  try {
    const result = await globalWorkspaceService.runCommand(userId, workspaceId, command, {
      cwd,
      timeoutMs: timeoutMs || 120000,
      input,
      sessionId: effectiveSessionId,
      onStdout: (chunk: string) => {
        if (!res.writableEnded) {
          res.write(`event: stdout\ndata: ${JSON.stringify({ chunk: redactSandboxSecrets(chunk) })}\n\n`);
        }
      },
      onStderr: (chunk: string) => {
        if (!res.writableEnded) {
          res.write(`event: stderr\ndata: ${JSON.stringify({ chunk: redactSandboxSecrets(chunk) })}\n\n`);
        }
      },
    });

    isCompleted = true;
    if (!res.writableEnded) {
      res.write(`event: exit\ndata: ${JSON.stringify(result)}\n\n`);
      res.end();
    }
  } catch (err: any) {
    isCompleted = true;
    const isSandboxErr = isSandboxExecutionError(err);
    const code = isSandboxErr ? err.code : 'EXECUTION_FAILED';
    const correlationId = generateSafeCorrelationId('cmd');
    const safeMsg = sanitizeServerErrorMessage(err, 'Command failed');
    const details = isSandboxErr ? err.details : undefined;
    const isAborted = code === 'EXECUTION_CANCELLED';
    const isTimeout = code === 'EXECUTION_TIMEOUT';
    if (!res.writableEnded) {
      res.write(
        `event: exit\ndata: ${JSON.stringify({
          exitCode: isAborted ? 130 : isTimeout ? 124 : 1,
          code,
          correlationId,
          stdout: '',
          stderr: safeMsg,
          error: safeMsg,
          isAborted,
          isTimeout,
          localObservationStopped: isAborted || isTimeout,
          terminationState: details?.terminationState,
          terminationConfirmed: details?.terminationConfirmed,
          terminationDetail: details?.terminationDetail ? sanitizeServerErrorMessage(details.terminationDetail, '') : undefined,
          durationMs: 0,
        })}\n\n`
      );
      res.end();
    }
  }
});

/**
 * POST /api/workspace/command/input
 */
router.post('/workspace/command/input', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { sessionId, input, workspaceId, commandId } = req.body || {};
    if (!sessionId || typeof sessionId !== 'string') {
      return res.status(400).json({ code: 'BAD_REQUEST', error: 'sessionId is required' });
    }

    const success = await globalWorkspaceService.sendInputToCommand(
      userId,
      sessionId,
      String(input ?? ''),
      workspaceId,
      commandId
    );
    res.json({ success });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to forward stdin to command');
  }
});

/**
 * POST /api/workspace/command/abort
 */
router.post('/workspace/command/abort', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { sessionId, workspaceId, commandId } = req.body || {};
    if (!sessionId || typeof sessionId !== 'string') {
      return res.status(400).json({ code: 'BAD_REQUEST', error: 'sessionId is required' });
    }

    const outcome = await globalWorkspaceService.abortCommandWithOutcome(
      userId,
      sessionId,
      workspaceId,
      commandId
    );
    res.json({
      success: outcome.remoteTerminated,
      abortRequested: outcome.abortRequested,
      localWaitCancelled: outcome.localWaitCancelled,
      remoteTerminated: outcome.remoteTerminated,
      status: outcome.status,
      terminationState: outcome.terminationState,
      retainedUnresolved: outcome.retainedUnresolved,
      detail: outcome.detail,
      commandId: outcome.commandId,
      sessionId: outcome.sessionId,
    });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to abort command');
  }
});

/**
 * POST /api/workspace/execute
 */
router.post('/workspace/execute', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { planningResult, approval, workspaceId, apiKey, model, sessionId } = req.body as {
      planningResult: GoalPlanningResult;
      approval: PlanExecutionApproval;
      workspaceId?: string;
      apiKey?: string;
      model?: string;
      sessionId?: string;
    };

    if (!planningResult || !planningResult.plan) {
      return res.status(400).json({ code: 'BAD_REQUEST', error: 'Valid planningResult with plan is required.' });
    }

    if (!approval || !approval.confirmed) {
      return res.status(400).json({
        code: 'APPROVAL_REQUIRED',
        error: 'Execution rejected: Explicit user confirmation and approval is required.',
      });
    }

    const summary = await globalWorkspaceService.executePlan(userId, {
      planningResult,
      approval,
      workspaceId,
      apiKey,
      model,
      sessionId,
    });

    const diagnosis = !summary.success && summary.error ? formatAgentError(summary.error) : undefined;

    res.json({
      success: summary.success,
      summary,
      diagnosis,
    });
  } catch (err: unknown) {
    if (err instanceof WorkspaceHttpAuthError || isAuthConfigError(err)) {
      sendWorkspaceError(res, err);
      return;
    }
    const diag = formatAgentError(err);
    console.error('[WorkspaceController] Error executing plan:', diag.code, diag.correlationId);
    res.status(diag.statusCode || 500).json({
      code: diag.code,
      correlationId: diag.correlationId,
      error: `${diag.title}: ${diag.message}`,
      diagnosis: diag,
    });
  }
});

/**
 * POST /api/workspace/stop
 */
router.post('/workspace/stop', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { executionId, sessionId, workspaceId } = req.body || {};

    if (!executionId && !sessionId && !workspaceId) {
      return res.status(400).json({ code: 'BAD_REQUEST', error: 'executionId, sessionId, or workspaceId is required' });
    }
    if (workspaceId) {
      globalWorkspaceService.assertWorkspaceOwnership(userId, workspaceId);
    }

    const runtimeOutcome = await AgentIntegrationService.stopExecutionWithOutcome({
      userId,
      executionId,
      sessionId,
      workspaceId,
    });

    let wsOutcome: Awaited<ReturnType<typeof globalWorkspaceService.stopExecutionWithOutcome>> | null = null;
    if (executionId) {
      if (!runtimeOutcome.localStopped) {
        wsOutcome = await globalWorkspaceService.stopExecutionWithOutcome(userId, executionId);
      } else {
        try {
          wsOutcome = await globalWorkspaceService.stopExecutionWithOutcome(userId, executionId);
        } catch (err) {
          if (!isSandboxExecutionError(err) || err.code !== 'WORKSPACE_ACCESS_DENIED') {
            throw err;
          }
        }
      }
    }

    let sessionCancelled = false;
    if (sessionId) {
      await di.agentSessionService.cancelSession(sessionId, userId, 'Execution stopped by user');
      sessionCancelled = true;
    } else if (workspaceId) {
      const activeSession = await di.agentSessionService.findSessionByWorkspace(workspaceId, userId);
      if (activeSession) {
        await di.agentSessionService.cancelSession(activeSession.sessionId, userId, 'Execution stopped by user');
        sessionCancelled = true;
      }
    }

    const seenIds = new Set<string>();
    const combinedResults: CommandCancellationResult[] = [];
    for (const r of [
      ...runtimeOutcome.commandCancellation.results,
      ...(wsOutcome?.commandCancellation.results ?? []),
    ]) {
      if (r.commandId) {
        if (seenIds.has(r.commandId)) continue;
        seenIds.add(r.commandId);
      }
      combinedResults.push(r);
    }

    let confirmed = 0;
    let unconfirmed = 0;
    let unknown = 0;
    let failed = 0;
    let alreadyCompleted = 0;
    for (const r of combinedResults) {
      if (r.status === 'terminated') confirmed++;
      else if (r.status === 'unconfirmed') unconfirmed++;
      else if (r.status === 'unknown') unknown++;
      else if (r.status === 'failed') failed++;
      else if (r.status === 'already_completed') alreadyCompleted++;
    }

    const attempted = combinedResults.length;
    const localStopped = Boolean(runtimeOutcome.localStopped || wsOutcome?.localStopped || sessionCancelled);
    const remoteTerminated = confirmed > 0 && unconfirmed === 0 && unknown === 0 && failed === 0;
    const hasUnresolvedRemote = unconfirmed > 0 || unknown > 0 || failed > 0;
    const terminationState: TerminationState =
      attempted === 0
        ? 'not_applicable'
        : remoteTerminated
        ? 'confirmed'
        : failed > 0
        ? 'failed'
        : unconfirmed > 0
        ? 'unconfirmed'
        : unknown > 0
        ? 'unknown'
        : 'not_applicable';

    const combinedBulk: BulkCancellationResult = {
      attempted,
      confirmed,
      unconfirmed,
      unknown,
      failed,
      alreadyCompleted,
      remoteTerminated,
      localStopped,
      results: combinedResults,
    };

    const message =
      failed > 0
        ? 'Local execution stopped, but remote command termination failed.'
        : unconfirmed > 0
        ? 'Local execution stopped, but remote command termination is unconfirmed.'
        : unknown > 0
        ? 'Local execution stopped, but remote command termination state is unknown.'
        : remoteTerminated
        ? 'Execution stopped and remote command termination confirmed.'
        : localStopped
        ? 'Execution stopped locally.'
        : 'No active execution found to stop.';

    res.json({
      success: (localStopped || remoteTerminated) && !hasUnresolvedRemote,
      stopped: localStopped,
      localObservationStopped: localStopped,
      remoteTerminated,
      terminationState,
      commandCancellation: combinedBulk,
      executionId,
      sessionId,
      workspaceId,
      message,
    });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to stop execution');
  }
});

/**
 * GET /api/workspace/execution/:id
 */
router.get('/workspace/execution/:id', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const executionId = req.params.id;
    const summary = globalWorkspaceService.getExecutionSummary(userId, executionId);
    const events = globalWorkspaceService.getExecutionEvents(userId, executionId);

    res.json({
      executionId,
      summary: summary || null,
      events,
    });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to retrieve execution');
  }
});

/**
 * GET /api/workspace/events/:id
 */
router.get('/workspace/events/:id', async (req, res) => {
  let userId: string;
  try {
    userId = await requireAuthenticatedUserId(req);
  } catch (err) {
    sendWorkspaceError(res, err, 'Authentication required');
    return;
  }

  const executionId = req.params.id;
  let unsubscribe: (() => void) | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const cleanupStream = () => {
    if (closed) return;
    closed = true;
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = undefined;
    }
  };

  try {
    const pastEvents = globalWorkspaceService.getExecutionEvents(userId, executionId);
    unsubscribe = globalWorkspaceService.subscribeExecutionEvents(userId, executionId, (event) => {
      if (closed || res.writableEnded) {
        cleanupStream();
        return;
      }
      res.write(`data: ${JSON.stringify(event)}\n\n`);
      if (
        event.type === 'execution_completed' ||
        event.type === 'execution_failed' ||
        event.type === 'execution_aborted'
      ) {
        closeTimer = setTimeout(() => {
          cleanupStream();
          if (!res.writableEnded) {
            res.end();
          }
        }, 500);
      }
    });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    for (const event of pastEvents) {
      if (closed || res.writableEnded) break;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }

    req.on('close', cleanupStream);
    res.on('close', cleanupStream);
  } catch (err) {
    cleanupStream();
    sendWorkspaceError(res, err, 'Failed to subscribe to execution events');
  }
});

/**
 * GET /api/workspace/audit
 */
router.get('/workspace/audit', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const workspaceId = req.query.workspaceId as string | undefined;
    if (!workspaceId) {
      return res.status(400).json({ code: 'WORKSPACE_INVALID', error: 'workspaceId query parameter is required' });
    }
    const filePath = req.query.path as string | undefined;
    const logs = globalWorkspaceService.getFileAuditLog(userId, workspaceId, filePath);

    res.json({ logs });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to retrieve audit log');
  }
});

/**
 * GET /api/workspace/changesets
 */
router.get('/workspace/changesets', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const sessionId = req.query.sessionId as string | undefined;
    const workspaceId = req.query.workspaceId as string | undefined;

    let changeSets: any[] = [];
    if (sessionId) {
      changeSets = di.changeSetService.getChangeSetsBySession(sessionId, userId);
    } else if (workspaceId) {
      globalWorkspaceService.assertWorkspaceOwnership(userId, workspaceId);
      changeSets = di.changeSetService.getChangeSetsByWorkspace(workspaceId, userId);
    }
    res.json({ changeSets });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to retrieve changesets');
  }
});

/**
 * GET /api/workspace/changeset/:id
 */
router.get('/workspace/changeset/:id', async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const changeSetId = req.params.id;
    const changeSet = di.changeSetService.getChangeSet(changeSetId, userId);
    if (!changeSet) {
      return res.status(404).json({ code: 'NOT_FOUND', error: 'ChangeSet not found' });
    }
    res.json({ changeSet });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to retrieve changeset');
  }
});

/**
 * POST /api/workspace/changeset/:id/apply
 */
router.post('/workspace/changeset/:id/apply', async (req, res) => {
  try {
    const changeSetId = req.params.id;
    const userId = await requireAuthenticatedUserId(req);
    const { sessionId, workspaceId } = req.body || {};

    const applied = await di.changeSetService.applyChangeSet(changeSetId, {
      userId,
      sessionId,
      workspaceId,
      workspaceService: globalWorkspaceService,
    });

    res.json({ success: true, changeSet: applied });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to apply changeset');
  }
});

/**
 * POST /api/workspace/changeset/:id/reject
 */
router.post('/workspace/changeset/:id/reject', async (req, res) => {
  try {
    const changeSetId = req.params.id;
    const userId = await requireAuthenticatedUserId(req);
    const { sessionId, workspaceId } = req.body || {};

    const rejected = await di.changeSetService.rejectChangeSet(changeSetId, {
      userId,
      sessionId,
      workspaceId,
      workspaceService: globalWorkspaceService,
    });

    res.json({ success: true, changeSet: rejected });
  } catch (err) {
    sendWorkspaceError(res, err, 'Failed to reject changeset');
  }
});
