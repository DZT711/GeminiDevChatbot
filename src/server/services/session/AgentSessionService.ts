import { EventEmitter } from 'events';
import { eq, desc } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { sessions, users } from '../../db/schema.js';
import {
  AgentSession,
  AgentSessionContext,
  AgentSessionInitOptions,
  AgentSessionEvent,
  AgentSessionEventHandler,
  AgentSessionStatus,
  AgentActivityRecord,
  AgentExecutionRecord,
  AgentExecutionStatus,
  ModelProviderRef,
  SurfaceContextRequest,
  AgentContextHandoff,
  SurfaceContextBridge
} from '../../../agent/session/index.js';
import { globalWorkspaceService } from '../workspace/WorkspaceService.js';
import { globalConversationMessageService } from '../message/ConversationMessageService.js';

/**
 * Shared Agent Session Service (M06-01).
 * Single authoritative service managing the lifecycle, workspace association,
 * execution linkage, and event streaming for all UI surfaces:
 * - Normal Chat UI
 * - Workspace Agent UI
 * - Workspace Terminal
 * - Goal / Plan interactions
 *
 * Core rule: "One Agent Session, multiple UI representations."
 * Does NOT duplicate agent runtimes, workspaces, or LLM loops.
 */
export class AgentSessionService {
  private activeSessions: Map<string, AgentSession> = new Map();
  private eventEmitter: EventEmitter = new EventEmitter();
  private executionSubscriptions: Map<string, () => void> = new Map();
  private dbAvailable: boolean = true;
  private lastDbCheck: number = 0;

  constructor() {
    this.eventEmitter.setMaxListeners(100);
  }

  /**
   * Retrieves an existing session from memory or DB, or creates a new one.
   */
  public async getOrCreateSession(
    sessionId: string,
    userId: string,
    initialConfig?: Partial<AgentSessionInitOptions>
  ): Promise<AgentSession> {
    if (!sessionId || typeof sessionId !== 'string') {
      throw new Error('sessionId must be a non-empty string');
    }

    // 1. Check in-memory active registry
    const cached = this.activeSessions.get(sessionId);
    if (cached) {
      if (initialConfig?.workspaceId && !cached.workspaceId) {
        cached.attachWorkspace(initialConfig.workspaceId);
      }
      await this.persistSession(cached, userId);
      return cached;
    }

    // 2. Query persistence layer
    const persisted = await this.loadFromDb(sessionId);
    if (persisted) {
      this.activeSessions.set(sessionId, persisted);
      if (initialConfig?.workspaceId && !persisted.workspaceId) {
        persisted.attachWorkspace(initialConfig.workspaceId);
        await this.persistSession(persisted, userId);
      }
      return persisted;
    }

    // 3. Create fresh AgentSession
    const session = new AgentSession({
      sessionId,
      userId,
      workspaceId: initialConfig?.workspaceId,
      executionId: initialConfig?.executionId,
      goalId: initialConfig?.goalId,
      planId: initialConfig?.planId,
      activeModel: initialConfig?.activeModel,
      metadata: {
        title: initialConfig?.metadata?.title || 'New Session',
        userId,
        ...(initialConfig?.metadata || {})
      },
      initialStatus: initialConfig?.initialStatus || 'IDLE'
    });

    this.activeSessions.set(sessionId, session);
    await this.persistSession(session, userId);

    this.emitSessionEvent({
      type: 'session_created',
      sessionId: session.sessionId,
      workspaceId: session.workspaceId,
      executionId: session.executionId,
      goalId: session.goalId,
      planId: session.planId,
      timestamp: Date.now(),
      data: session.getContext()
    });

    return session;
  }

  /**
   * Loads a session by ID. Checks memory first, then DB.
   */
  public async loadSession(sessionId: string, userId?: string): Promise<AgentSession | null> {
    if (!sessionId) return null;

    // Check memory
    let session = this.activeSessions.get(sessionId);
    if (!session) {
      session = await this.loadFromDb(sessionId);
      if (session) {
        this.activeSessions.set(sessionId, session);
      }
    }

    if (!session) {
      return null;
    }

    // Optional user isolation check
    if (userId && session.metadata.userId && session.metadata.userId !== userId && userId !== 'default_user') {
      return null;
    }

    return session;
  }

  /**
   * Attaches a workspace to an existing session.
   */
  public async attachWorkspace(
    sessionId: string,
    workspaceId: string,
    userId: string
  ): Promise<AgentSession> {
    const session = await this.getOrCreateSession(sessionId, userId);
    session.attachWorkspace(workspaceId);
    await this.persistSession(session, userId);

    this.emitSessionEvent({
      type: 'workspace_attached',
      sessionId: session.sessionId,
      workspaceId,
      timestamp: Date.now()
    });

    return session;
  }

  /**
   * Detaches workspace from an existing session.
   */
  public async detachWorkspace(
    sessionId: string,
    userId: string
  ): Promise<AgentSession> {
    const session = await this.getOrCreateSession(sessionId, userId);
    session.detachWorkspace();
    await this.persistSession(session, userId);

    this.emitSessionEvent({
      type: 'workspace_detached',
      sessionId: session.sessionId,
      timestamp: Date.now()
    });

    return session;
  }

  /**
   * Associates an execution ID with the session and bridges execution events.
   */
  public async associateExecution(
    sessionId: string,
    executionId: string | undefined,
    userId: string
  ): Promise<AgentSession> {
    const session = await this.getOrCreateSession(sessionId, userId);
    session.setExecution(executionId);

    // Bridge execution events to session subscribers
    if (executionId) {
      this.bridgeExecutionEvents(sessionId, executionId, userId);
    }

    await this.persistSession(session, userId);

    this.emitSessionEvent({
      type: executionId ? 'execution_associated' : 'execution_detached',
      sessionId: session.sessionId,
      executionId,
      workspaceId: session.workspaceId,
      timestamp: Date.now()
    });

    return session;
  }

  /**
   * Associates a goal and plan with the session without owning planning logic.
   */
  public async associateGoalAndPlan(
    sessionId: string,
    goalId: string | undefined,
    planId: string | undefined,
    userId: string
  ): Promise<AgentSession> {
    const session = await this.getOrCreateSession(sessionId, userId);
    session.setGoalAndPlan(goalId, planId);
    await this.persistSession(session, userId);

    this.emitSessionEvent({
      type: 'goal_plan_associated',
      sessionId: session.sessionId,
      goalId,
      planId,
      workspaceId: session.workspaceId,
      timestamp: Date.now()
    });

    if (planId) {
      this.emitSessionEvent({
        type: 'plan_attached',
        sessionId: session.sessionId,
        goalId,
        planId,
        workspaceId: session.workspaceId,
        timestamp: Date.now(),
        data: {
          goalId,
          planId
        }
      });
    }

    return session;
  }

  /**
   * Attaches an approved M05 plan to the session with optional workspace validation.
   */
  public async attachPlanToSession(
    sessionId: string,
    planId: string,
    goalId?: string,
    userId: string = 'default_user',
    workspaceId?: string
  ): Promise<AgentSession> {
    const session = await this.getOrCreateSession(sessionId, userId);
    if (workspaceId && session.workspaceId && session.workspaceId !== workspaceId) {
      throw new Error(`Workspace mismatch: Plan workspace ${workspaceId} cannot attach to session with workspace ${session.workspaceId}`);
    }
    if (workspaceId && !session.workspaceId) {
      session.attachWorkspace(workspaceId);
    }
    session.setGoalAndPlan(goalId, planId);
    await this.persistSession(session, userId);

    this.emitSessionEvent({
      type: 'goal_plan_associated',
      sessionId: session.sessionId,
      goalId,
      planId,
      workspaceId: session.workspaceId,
      timestamp: Date.now()
    });

    this.emitSessionEvent({
      type: 'plan_attached',
      sessionId: session.sessionId,
      goalId,
      planId,
      workspaceId: session.workspaceId,
      timestamp: Date.now(),
      data: {
        goalId,
        planId
      }
    });

    return session;
  }

  /**
   * Sets the active model / provider configuration for the session.
   */
  public async setModel(
    sessionId: string,
    modelId: string,
    provider?: string,
    displayName?: string,
    userId: string = 'default_user'
  ): Promise<AgentSession> {
    const session = await this.getOrCreateSession(sessionId, userId);
    session.setModel(modelId, provider, displayName);
    await this.persistSession(session, userId);

    this.emitSessionEvent({
      type: 'model_changed',
      sessionId: session.sessionId,
      timestamp: Date.now(),
      data: session.activeModel
    });

    return session;
  }

  /**
   * Updates session execution status.
   */
  public async setStatus(
    sessionId: string,
    status: AgentSessionStatus,
    userId: string = 'default_user'
  ): Promise<AgentSession> {
    const session = await this.getOrCreateSession(sessionId, userId);
    session.setStatus(status);
    await this.persistSession(session, userId);

    this.emitSessionEvent({
      type: 'session_status_changed',
      sessionId: session.sessionId,
      timestamp: Date.now(),
      data: { status }
    });

    return session;
  }

  /**
   * Returns current context snapshot for session if loaded.
   */
  public getActiveSessionContext(sessionId: string): AgentSessionContext | null {
    const session = this.activeSessions.get(sessionId);
    return session ? session.getContext() : null;
  }

  /**
   * Finds an active or persisted session associated with a workspace ID.
   * If multiple sessions exist for a workspace, deterministically returns
   * the most recently updated session.
   */
  public async findSessionByWorkspace(
    workspaceId: string,
    userId: string = 'default_user'
  ): Promise<AgentSession | null> {
    // Check in-memory active sessions first (sorted by updatedAt descending)
    const matchingActive: AgentSession[] = [];
    for (const session of this.activeSessions.values()) {
      if (session.workspaceId === workspaceId) {
        matchingActive.push(session);
      }
    }

    if (matchingActive.length > 0) {
      matchingActive.sort((a, b) => b.updatedAt - a.updatedAt);
      return matchingActive[0];
    }

    // Check database with deterministic ordering by updatedAt descending
    try {
      const records = await db
        .select()
        .from(sessions)
        .where(eq(sessions.workspaceId, workspaceId))
        .orderBy(desc(sessions.updatedAt))
        .limit(1);

      if (records && records.length > 0) {
        return await this.loadSession(records[0].id, userId);
      }
    } catch (err) {
      console.warn('[AgentSessionService] Failed to query session by workspace:', err);
    }

    return null;
  }

  /**
   * Deterministically gets the active/persisted session for a workspace,
   * or creates a new one if none exists.
   */
  public async getOrCreateWorkspaceSession(
    workspaceId: string,
    userId: string = 'default_user',
    initialConfig?: Partial<AgentSessionInitOptions>
  ): Promise<AgentSession> {
    const existing = await this.findSessionByWorkspace(workspaceId, userId);
    if (existing) {
      return existing;
    }

    const sessionId = `session_ws_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    return await this.getOrCreateSession(sessionId, userId, {
      workspaceId,
      metadata: {
        title: `Workspace Agent (${workspaceId})`,
        ...initialConfig?.metadata
      },
      ...initialConfig
    });
  }

  /**
   * Authoritatively cancels execution for a session, updating session status
   * to PAUSED, emitting a terminal event, and persisting the state.
   */
  public async cancelSession(
    sessionId: string,
    userId: string = 'default_user',
    reason: string = 'User cancelled execution'
  ): Promise<{ success: boolean; session: AgentSession | null }> {
    const session = await this.loadSession(sessionId, userId);
    if (!session) {
      return { success: false, session: null };
    }

    const previousStatus = session.status;
    session.setStatus('PAUSED');
    session.touch();

    this.emitSessionEvent({
      type: 'session_status_changed',
      sessionId,
      workspaceId: session.workspaceId,
      timestamp: Date.now(),
      data: {
        previousStatus,
        newStatus: 'PAUSED',
        reason
      }
    });

    this.emitSessionEvent({
      type: 'terminal_event',
      sessionId,
      workspaceId: session.workspaceId,
      timestamp: Date.now(),
      data: {
        action: 'cancel',
        reason
      }
    });

    await this.persistSession(session, userId);

    return { success: true, session };
  }

  /**
   * Processes a context handoff request between UI surfaces (Chat <-> Agent) (M06-07).
   * Validates session identity, user ownership, workspace association, and plan boundaries.
   */
  public async createContextHandoff(
    request: SurfaceContextRequest,
    userId: string = 'default_user'
  ): Promise<AgentContextHandoff> {
    const session = await this.loadSession(request.sessionId, userId);
    if (!session) {
      throw new Error(`Session ${request.sessionId} not found or access denied for user`);
    }

    // Strict user ownership check
    if (userId !== 'default_user' && session.metadata?.userId && session.metadata.userId !== userId) {
      throw new Error(`Unauthorized: User ${userId} cannot access session ${request.sessionId}`);
    }

    // Workspace attachment validation
    if (request.workspaceId) {
      if (session.workspaceId && session.workspaceId !== request.workspaceId) {
        throw new Error(
          `Workspace mismatch: Session ${request.sessionId} belongs to workspace ${session.workspaceId}, cannot attach ${request.workspaceId}`
        );
      }
      if (!session.workspaceId) {
        session.attachWorkspace(request.workspaceId);
        await this.persistSession(session, userId);
      }
    }

    // Plan association validation
    let resolvedPlanContext = request.planContext;
    if (request.includePlan && request.planContext) {
      if (session.planId && session.planId !== request.planContext.planId) {
        // If session already has a different active plan, prevent stale contamination
        resolvedPlanContext = undefined;
      }
    }

    const handoff = SurfaceContextBridge.createHandoff({
      ...request,
      workspaceId: session.workspaceId || request.workspaceId,
      executionId: session.executionId || request.executionId,
      planContext: resolvedPlanContext
    });

    // Emit surface_transition event on session
    this.emitSessionEvent({
      type: 'surface_transition',
      sessionId: session.sessionId,
      workspaceId: session.workspaceId,
      executionId: session.executionId,
      timestamp: Date.now(),
      data: {
        sourceSurface: handoff.sourceSurface,
        targetSurface: handoff.targetSurface,
        summary: handoff.summary
      }
    });

    return handoff;
  }

  /**
   * Subscribes to events for a specific session.
   */
  public subscribeSession(
    sessionId: string,
    handler: AgentSessionEventHandler
  ): () => void {
    const eventName = `session:${sessionId}`;
    this.eventEmitter.on(eventName, handler);
    return () => {
      this.eventEmitter.off(eventName, handler);
    };
  }

  /**
   * Emits an event to all subscribers of the session.
   */
  public emitSessionEvent(event: AgentSessionEvent): void {
    if (event.sessionId) {
      this.handleAutomaticActivityRecording(event);
    }
    this.eventEmitter.emit(`session:${event.sessionId}`, event);
    this.eventEmitter.emit('session_all', event);
  }

  /**
   * Records a safe, durable Agent Activity summary for the session.
   * Strips raw chain-of-thought, private model reasoning, and secrets.
   */
  public async recordActivity(
    sessionId: string,
    activityInput: Omit<AgentActivityRecord, 'sessionId'> & { sessionId?: string },
    userId: string = 'default_user'
  ): Promise<AgentActivityRecord | null> {
    if (!sessionId) return null;
    const session = await this.getOrCreateSession(sessionId, userId);

    // Sanitize safe display summary (no raw chain-of-thought or model reasoning)
    const safeSummary = (activityInput.summary || 'Agent activity')
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .slice(0, 300);

    let safeDetails: string | undefined = undefined;
    if (activityInput.details && typeof activityInput.details === 'string') {
      safeDetails = activityInput.details
        .replace(/(?:Bearer\s+|api[_-]?key[:=\s]+)[A-Za-z0-9_\-\.]{8,}/gi, '[REDACTED]')
        .slice(0, 500);
    }

    const safeRecord: AgentActivityRecord = {
      id: activityInput.id || `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      sessionId: session.sessionId,
      timestamp: typeof activityInput.timestamp === 'number' ? activityInput.timestamp : Date.now(),
      type: activityInput.type || 'tool',
      summary: safeSummary,
      details: safeDetails,
      status: activityInput.status || 'success',
      thoughtDurationSeconds: typeof activityInput.thoughtDurationSeconds === 'number' ? activityInput.thoughtDurationSeconds : undefined,
      executionId: activityInput.executionId || session.executionId,
      toolCallId: activityInput.toolCallId,
      planId: activityInput.planId || session.planId,
      toolName: activityInput.toolName,
      filePath: activityInput.filePath,
      command: activityInput.command
    };

    session.recordActivity(safeRecord);
    await this.persistSession(session, userId);

    return safeRecord;
  }

  /**
   * Retrieves durable persisted activities for a session in chronological order.
   */
  public async getSessionActivities(
    sessionId: string,
    userId: string = 'default_user'
  ): Promise<AgentActivityRecord[]> {
    if (!sessionId) return [];
    const session = await this.loadSession(sessionId, userId);
    if (!session) return [];
    return session.activities;
  }

  /**
   * Records a durable terminal execution record for the session.
   * Preserves full command, stdout, stderr, exitCode, status, timestamps.
   */
  public async recordExecution(
    sessionId: string,
    executionInput: Partial<AgentExecutionRecord> & { executionId: string; command: string },
    userId: string = 'default_user'
  ): Promise<AgentExecutionRecord | null> {
    if (!sessionId || !executionInput.executionId) return null;
    const session = await this.getOrCreateSession(sessionId, userId);

    const now = Date.now();
    const existing = session.executions.find((e) => e.executionId === executionInput.executionId);

    const status: AgentExecutionStatus = executionInput.status || (executionInput.exitCode !== undefined ? (executionInput.exitCode === 0 ? 'success' : 'error') : 'running');

    const execRecord: AgentExecutionRecord = {
      executionId: executionInput.executionId,
      sessionId: session.sessionId,
      workspaceId: executionInput.workspaceId || session.workspaceId,
      command: executionInput.command,
      cwd: executionInput.cwd,
      stdout: executionInput.stdout !== undefined ? executionInput.stdout : (existing?.stdout || ''),
      stderr: executionInput.stderr !== undefined ? executionInput.stderr : (existing?.stderr || ''),
      exitCode: executionInput.exitCode !== undefined ? executionInput.exitCode : existing?.exitCode,
      status,
      durationMs: typeof executionInput.durationMs === 'number' ? executionInput.durationMs : existing?.durationMs,
      startedAt: typeof executionInput.startedAt === 'number' ? executionInput.startedAt : (existing?.startedAt || now),
      completedAt: typeof executionInput.completedAt === 'number' ? executionInput.completedAt : (status !== 'running' ? now : undefined),
      timestamp: typeof executionInput.timestamp === 'number' ? executionInput.timestamp : now
    };

    session.recordExecution(execRecord);
    await this.persistSession(session, userId);

    // Durable database persistence into canonical messages table
    try {
      await globalConversationMessageService.saveMessage({
        id: `term-msg-${execRecord.executionId}`,
        sessionId: session.sessionId,
        userId: userId || 'default_user',
        role: 'tool',
        messageRole: 'TOOL',
        interactionType: 'AGENT',
        messageKind: 'TOOL_RESULT',
        responseCode: 'AGENT_TOOL_RESULT',
        surface: 'AGENT',
        content: execRecord.stdout || (execRecord.stderr ? `Error: ${execRecord.stderr}` : `Command executed with exit code ${execRecord.exitCode ?? 0}`),
        executionId: execRecord.executionId,
        attachments: [{
          type: 'terminal',
          command: execRecord.command,
          stdout: execRecord.stdout,
          stderr: execRecord.stderr,
          exitCode: execRecord.exitCode,
          durationMs: execRecord.durationMs,
          cwd: execRecord.cwd,
          status: execRecord.status,
          startedAt: execRecord.startedAt,
          completedAt: execRecord.completedAt
        }]
      });
    } catch (saveErr) {
      console.warn('[AgentSessionService] Execution message persistence notice:', saveErr);
    }

    return execRecord;
  }

  /**
   * Retrieves durable persisted execution records for a session in chronological order.
   */
  public async getSessionExecutions(
    sessionId: string,
    userId: string = 'default_user'
  ): Promise<AgentExecutionRecord[]> {
    if (!sessionId) return [];
    const session = await this.loadSession(sessionId, userId);
    if (!session) return [];
    return session.executions;
  }

  /**
   * Automatically derives and records safe, user-visible activity summaries
   * from session events (tools, terminal, lifecycle) without storing raw CoT.
   */
  private handleAutomaticActivityRecording(event: AgentSessionEvent): void {
    try {
      const session = this.activeSessions.get(event.sessionId);
      if (!session) return;

      if (event.type === 'tool_activity') {
        const data = event.data as {
          phase?: 'call' | 'result';
          tool?: string;
          args?: Record<string, unknown>;
          success?: boolean;
          error?: string;
          result?: unknown;
        } | undefined;

        if (data?.tool) {
          const isResult = data.phase === 'result';
          const toolName = data.tool;
          const toolCallId = (data.args?.toolCallId as string) || (data.args?.callId as string) || undefined;
          const stableId = toolCallId
            ? `act_tool_${toolCallId}`
            : (event.executionId ? `act_tool_${event.executionId}_${toolName}` : `act_tool_${toolName}_${event.timestamp}`);

          let safeSummary = isResult
            ? (data.success ? `Tool '${toolName}' completed successfully` : `Tool '${toolName}' failed`)
            : `Invoking tool '${toolName}'`;

          let command: string | undefined = undefined;
          let filePath: string | undefined = undefined;

          if (toolName === 'run_command') {
            command = (data.args?.CommandLine as string) || (data.args?.command as string);
            safeSummary = isResult
              ? (data.success ? 'Command completed successfully' : 'Command failed')
              : (command ? `Decided to run ${command.slice(0, 80)}` : 'Started terminal execution');
          } else if (toolName === 'create_file') {
            filePath = (data.args?.TargetFile as string) || (data.args?.targetFile as string);
            const baseName = filePath ? filePath.split('/').pop() || filePath : 'file';
            safeSummary = isResult ? `Created ${baseName}` : `Creating ${baseName}`;
          } else if (toolName === 'edit_file' || toolName === 'multi_edit_file') {
            filePath = (data.args?.TargetFile as string) || (data.args?.targetFile as string);
            const baseName = filePath ? filePath.split('/').pop() || filePath : 'file';
            safeSummary = isResult ? `Edited ${baseName}` : `Editing ${baseName}`;
          } else if (toolName === 'delete_file') {
            filePath = (data.args?.TargetFile as string) || (data.args?.targetFile as string);
            const baseName = filePath ? filePath.split('/').pop() || filePath : 'file';
            safeSummary = isResult ? `Deleted ${baseName}` : `Deleting ${baseName}`;
          } else if (toolName === 'view_file' || toolName === 'read_file') {
            filePath = (data.args?.AbsolutePath as string) || (data.args?.filePath as string) || (data.args?.targetFile as string);
            const baseName = filePath ? filePath.split('/').pop() || filePath : 'file';
            safeSummary = isResult ? `Read ${baseName}` : `Reading ${baseName}`;
          } else if (toolName === 'search_web') {
            const q = (data.args?.query as string) || 'web';
            safeSummary = isResult ? `Explored search "${q.slice(0, 50)}"` : `Searching "${q.slice(0, 50)}"`;
          }

          let safeDetails: string | undefined = undefined;
          if (isResult) {
            if (data.error) {
              safeDetails = String(data.error).slice(0, 300);
            } else if (typeof data.result === 'string') {
              safeDetails = data.result.length > 200 ? `${data.result.slice(0, 200)}...` : data.result;
            } else if (data.result) {
              const str = JSON.stringify(data.result);
              safeDetails = str.length > 200 ? `${str.slice(0, 200)}...` : str;
            }
          }

          session.recordActivity({
            id: stableId,
            sessionId: event.sessionId,
            timestamp: event.timestamp || Date.now(),
            type: toolName === 'run_command' ? 'tool' : toolName.includes('file') ? 'file' : toolName === 'search_web' ? 'search' : 'tool',
            summary: safeSummary,
            details: safeDetails,
            status: isResult ? (data.success ? 'success' : 'error') : 'pending',
            executionId: event.executionId,
            toolCallId,
            planId: event.planId || session.planId,
            toolName,
            filePath,
            command
          });

          this.persistSession(session, (session.metadata?.userId as string) || 'default_user').catch(() => {});
        }
      } else if (event.type === 'terminal_event') {
        const data = event.data as Record<string, unknown> | undefined;
        if (data && event.executionId) {
          const execId = event.executionId;
          const stableId = `act_term_${execId}`;
          const cmd = (data.command as string) || 'terminal command';
          const eventType = (data.type as string) || (data.action === 'stop' ? 'terminal_exit' : undefined);

          // 1. Maintain durable execution record
          const existingExec = session.executions.find((e) => e.executionId === execId);
          if (eventType === 'terminal_started' || (!existingExec && data.command)) {
            session.recordExecution({
              executionId: execId,
              sessionId: event.sessionId,
              workspaceId: event.workspaceId || session.workspaceId,
              command: cmd,
              cwd: data.cwd as string | undefined,
              stdout: (data.stdout as string) || (data.line as string) || '',
              stderr: (data.stderr as string) || '',
              status: 'running',
              startedAt: event.timestamp || Date.now(),
              timestamp: event.timestamp || Date.now()
            });
          } else if (eventType === 'terminal_output' && existingExec) {
            const chunk = (data.chunk as string) || (data.line as string) || '';
            const isStderr = data.stream === 'stderr';
            session.recordExecution({
              ...existingExec,
              stdout: !isStderr ? existingExec.stdout + chunk : existingExec.stdout,
              stderr: isStderr ? existingExec.stderr + chunk : existingExec.stderr,
              timestamp: Date.now()
            });
          } else if (eventType === 'terminal_exit' || eventType === 'terminal_error' || data.exitCode !== undefined) {
            const isTimeout = Boolean(data.isTimeout || data.exitCode === 124);
            const isAborted = Boolean(data.isAborted || data.exitCode === 130);
            const isSuccess = data.exitCode === 0 && !data.error && !isAborted && !isTimeout;
            const finalExitCode = (data.exitCode as number) ?? (isSuccess ? 0 : 1);
            const finalStatus: AgentExecutionStatus = isTimeout ? 'timeout' : isAborted ? 'aborted' : isSuccess ? 'success' : 'error';
            const stdoutStr = (data.stdout as string) !== undefined ? (data.stdout as string) : (data.line as string) || existingExec?.stdout || '';
            const stderrStr = (data.stderr as string) !== undefined ? (data.stderr as string) : (data.error as string) || existingExec?.stderr || '';

            session.recordExecution({
              executionId: execId,
              sessionId: event.sessionId,
              workspaceId: event.workspaceId || session.workspaceId,
              command: existingExec?.command || cmd,
              cwd: (data.cwd as string) || existingExec?.cwd,
              stdout: stdoutStr,
              stderr: stderrStr,
              exitCode: finalExitCode,
              status: finalStatus,
              durationMs: typeof data.durationMs === 'number' ? data.durationMs : existingExec?.durationMs,
              startedAt: existingExec?.startedAt || event.timestamp || Date.now(),
              completedAt: Date.now(),
              timestamp: event.timestamp || Date.now()
            });

            // Persist terminal message to messages table as well
            globalConversationMessageService.saveMessage({
              id: `term-msg-${execId}`,
              sessionId: event.sessionId,
              userId: (session.metadata?.userId as string) || 'default_user',
              role: 'tool',
              messageRole: 'TOOL',
              interactionType: 'AGENT',
              messageKind: 'TOOL_RESULT',
              responseCode: 'AGENT_TOOL_RESULT',
              surface: 'AGENT',
              content: stdoutStr || (stderrStr ? `Error: ${stderrStr}` : `Command executed with exit code ${finalExitCode}`),
              executionId: execId,
              attachments: [{
                type: 'terminal',
                command: existingExec?.command || cmd,
                stdout: stdoutStr,
                stderr: stderrStr,
                exitCode: finalExitCode,
                durationMs: typeof data.durationMs === 'number' ? data.durationMs : existingExec?.durationMs,
                cwd: (data.cwd as string) || existingExec?.cwd,
                status: finalStatus,
                startedAt: existingExec?.startedAt || event.timestamp || Date.now(),
                completedAt: Date.now()
              }]
            }).catch(() => {});
          }

          // 2. Safe activity summary recording
          if (eventType === 'terminal_started' || data.command) {
            session.recordActivity({
              id: stableId,
              sessionId: event.sessionId,
              timestamp: event.timestamp || Date.now(),
              type: 'terminal',
              summary: 'Started terminal execution',
              details: cmd ? `$ ${cmd.slice(0, 100)}` : undefined,
              status: 'pending',
              executionId: execId,
              command: cmd
            });
          } else if (eventType === 'terminal_exit' || eventType === 'terminal_error' || data.exitCode !== undefined) {
            const isSuccess = data.exitCode === 0 && !data.error;
            const outputSnippet = (data.stdout as string) || (data.line as string) || (data.output as string) || '';
            session.recordActivity({
              id: stableId,
              sessionId: event.sessionId,
              timestamp: event.timestamp || Date.now(),
              type: 'terminal',
              summary: isSuccess ? 'Command completed successfully' : `Command failed with exit code ${(data.exitCode as number) ?? 1}`,
              details: outputSnippet ? `Result: ${String(outputSnippet).slice(0, 200)}` : undefined,
              status: isSuccess ? 'success' : 'error',
              executionId: execId,
              command: cmd
            });
          }

          this.persistSession(session, (session.metadata?.userId as string) || 'default_user').catch(() => {});
        }
      }
    } catch (err) {
      console.warn('[AgentSessionService] Error in automatic activity recording:', err);
    }
  }

  /**
   * Bridges execution events from globalWorkspaceService into session events.
   */
  private bridgeExecutionEvents(sessionId: string, executionId: string, userId?: string): void {
    const subKey = `${sessionId}:${executionId}`;
    if (this.executionSubscriptions.has(subKey)) {
      return;
    }

    const sessionMetaUserId = this.activeSessions.get(sessionId)?.metadata?.userId;
    const effectiveUserId =
      userId || (typeof sessionMetaUserId === 'string' && sessionMetaUserId.trim() ? sessionMetaUserId : 'system_internal');
    const unsubscribe = globalWorkspaceService.subscribeExecutionEvents(effectiveUserId, executionId, (execEvent) => {
      const session = this.activeSessions.get(sessionId);
      this.emitSessionEvent({
        type: 'terminal_event',
        sessionId,
        executionId,
        workspaceId: session?.workspaceId,
        timestamp: execEvent.timestamp || Date.now(),
        data: execEvent
      });
    });

    this.executionSubscriptions.set(subKey, unsubscribe);
  }

  private isDbUsable(): boolean {
    if (!this.dbAvailable && Date.now() - this.lastDbCheck < 30000) {
      return false;
    }
    return true;
  }

  /**
   * Loads session from database.
   */
  private async loadFromDb(sessionId: string): Promise<AgentSession | null> {
    if (!this.isDbUsable()) {
      return null;
    }

    try {
      const records = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
      this.dbAvailable = true;
      if (!records || records.length === 0) {
        return null;
      }

      const rec = records[0];
      let activeModel: ModelProviderRef | undefined;
      if (rec.activeModel) {
        try {
          activeModel = JSON.parse(rec.activeModel);
        } catch {
          activeModel = { modelId: rec.activeModel };
        }
      }

      return new AgentSession({
        sessionId: rec.id,
        userId: rec.userId,
        workspaceId: rec.workspaceId || undefined,
        executionId: rec.executionId || undefined,
        goalId: rec.goalId || undefined,
        planId: rec.planId || undefined,
        activeModel,
        metadata: {
          title: rec.title || undefined,
          summary: rec.summary || undefined,
          ...(typeof rec.metadata === 'object' && rec.metadata !== null ? (rec.metadata as Record<string, unknown>) : {})
        },
        initialStatus: (rec.status as AgentSessionStatus) || 'IDLE'
      });
    } catch (err: unknown) {
      this.dbAvailable = false;
      this.lastDbCheck = Date.now();
      // Database not configured or unreachable in dev/test: return null to let in-memory work
      console.warn(`[AgentSessionService] DB load fallback for ${sessionId}:`, err instanceof Error ? err.message : err);
      return null;
    }
  }

  /**
   * Persists session to database.
   */
  private async persistSession(session: AgentSession, userId: string): Promise<void> {
    if (!this.isDbUsable()) {
      return;
    }

    try {
      const context = session.getContext();
      const activeModelStr = context.activeModel ? JSON.stringify(context.activeModel) : null;
      const metadataObj = { ...context.metadata };

      // Upsert into sessions table
      const existing = await db.select().from(sessions).where(eq(sessions.id, session.sessionId)).limit(1);
      this.dbAvailable = true;

      // Ensure target user is a valid UUID and exists in DB
      let targetUserId = '00000000-0000-0000-0000-000000000000';
      if (userId && typeof userId === 'string' && userId.length === 36) {
        try {
          const u = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
          if (u.length > 0) {
            targetUserId = userId;
          } else {
            await db.insert(users).values({
              id: userId,
              email: `user_${userId.slice(0, 8)}@devgenie.local`,
              passwordHash: '$2a$10$defaultguestfallbackhash0000000000000000000000000000',
              role: 'USER'
            }).onConflictDoNothing();
            targetUserId = userId;
          }
        } catch {
          targetUserId = '00000000-0000-0000-0000-000000000000';
        }
      }

      if (targetUserId === '00000000-0000-0000-0000-000000000000') {
        try {
          const guestFound = await db.select({ id: users.id }).from(users).where(eq(users.id, '00000000-0000-0000-0000-000000000000')).limit(1);
          if (guestFound.length > 0) {
            targetUserId = guestFound[0].id;
          } else {
            const anyUser = await db.select({ id: users.id }).from(users).limit(1);
            if (anyUser.length > 0) {
              targetUserId = anyUser[0].id;
            } else {
              await db.insert(users).values({
                id: '00000000-0000-0000-0000-000000000000',
                email: 'system_guest@devgenie.local',
                passwordHash: '$2a$10$defaultguestfallbackhash0000000000000000000000000000',
                role: 'USER'
              }).onConflictDoNothing();
            }
          }
        } catch {
          try {
            const anyUser = await db.select({ id: users.id }).from(users).limit(1);
            if (anyUser.length > 0) {
              targetUserId = anyUser[0].id;
            }
          } catch {}
        }
      }

      if (existing && existing.length > 0) {
        await db.update(sessions).set({
          workspaceId: context.workspaceId || null,
          executionId: context.executionId || null,
          goalId: context.goalId || null,
          planId: context.planId || null,
          activeModel: activeModelStr,
          status: context.status,
          metadata: metadataObj,
          updatedAt: new Date()
        }).where(eq(sessions.id, session.sessionId));
      } else {
        await db.insert(sessions).values({
          id: session.sessionId,
          userId: targetUserId,
          title: (metadataObj.title as string) || 'New Session',
          pinned: false,
          summary: (metadataObj.summary as string) || null,
          workspaceId: context.workspaceId || null,
          executionId: context.executionId || null,
          goalId: context.goalId || null,
          planId: context.planId || null,
          activeModel: activeModelStr,
          status: context.status,
          metadata: metadataObj
        }).onConflictDoUpdate({
          target: sessions.id,
          set: {
            workspaceId: context.workspaceId || null,
            executionId: context.executionId || null,
            goalId: context.goalId || null,
            planId: context.planId || null,
            activeModel: activeModelStr,
            status: context.status,
            metadata: metadataObj,
            updatedAt: new Date()
          }
        });
      }
    } catch (err: unknown) {
      this.dbAvailable = false;
      this.lastDbCheck = Date.now();
      // Graceful degradation: in memory state persists even if remote DB is down or read-only
      console.warn(`[AgentSessionService] DB save fallback for ${session.sessionId}:`, err instanceof Error ? err.message : err);
    }
  }

  /**
   * Cleanup session from memory when closed.
   */
  public closeSession(sessionId: string): void {
    this.activeSessions.delete(sessionId);
    for (const [key, unsub] of this.executionSubscriptions.entries()) {
      if (key.startsWith(`${sessionId}:`)) {
        unsub();
        this.executionSubscriptions.delete(key);
      }
    }
    this.emitSessionEvent({
      type: 'session_closed',
      sessionId,
      timestamp: Date.now()
    });
  }
}

// Global Singleton Instance
export const globalAgentSessionService = new AgentSessionService();
