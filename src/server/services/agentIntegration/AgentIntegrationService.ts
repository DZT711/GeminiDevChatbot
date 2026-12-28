import { AgentRequest } from './types.js';
import { AgentAdapter } from './AgentAdapter.js';
import { AgentFeatureFlags } from './AgentFeatureFlags.js';
import { RetrieverAdapter } from './retrieval/RetrieverAdapter.js';
import { ContextIntegrationService } from './context/ContextIntegrationService.js';
import { ContextBuilderAdapter } from './context/ContextBuilderAdapter.js';
import { PromptContextMapper } from './context/PromptContextMapper.js';
import { ExecutionIntegrationService } from './execution/ExecutionIntegrationService.js';
import { formatInteractivePlanContextPrompt } from '../../../agent/context/InteractivePlanContext.js';
import { BrainIntegrationBridge } from '../brain/BrainIntegrationBridge.js';
import { DEFAULT_CHAT_MODEL, FALLBACK_CHAT_MODEL, PRO_CHAT_MODEL, FLASH_3_8_CHAT_MODEL, isThoughtSignatureModel, getThinkingConfigForModel } from '../../../agent/agent.config.js';
import { di } from '../../di.js';
import { appendSystemLog } from '../../logInterceptor.js';
import { AgentRuntime } from '../../../agent/runtime/AgentRuntime.js';
import { activeCommandRegistry } from '../../workspace/activeCommandRegistry.js';
import { UnsupportedProviderError, isSupportedServerProvider } from '../llmService.js';
import {
  resolveEligibleFallbackCandidates,
  resolveKeyModelAuthorization,
  type KeyModelAuthorization,
} from '../routing/fallbackEligibility.js';
import { formatAgentError } from '../../utils/agentErrorFormatter.js';
import { sanitizeServerLogEntry } from '../../utils/publicError.js';
import { RetryBudgetGovernor, isSideEffectingToolName } from './retryGovernance.js';
import {
    type BulkCancellationResult,
    type CommandCancellationResult,
    isSandboxExecutionError,
    SandboxExecutionError,
    type TerminationState,
} from '../../../agent/workspace/SandboxContract.js';
import { resolveSandboxConfig } from '../../config/sandboxConfig.js';
import { globalWorkspaceService } from '../workspace/WorkspaceService.js';
import {
  classifyProviderError,
  computeBoundedRetryDelayMs,
  normalizeExecutionMode,
  type GenerationTimingReport,
} from '../../../shared/executionModes.js';
import { encodeMessageMetaIntoAttachments } from '../../../shared/streamingProtocol.js';
import {
  buildSafePersistenceDiagnostic,
  classifyPersistenceFailure,
  sanitizePersistenceErrorCode,
  type MessagePersistenceStatus,
} from '../message/ConversationMessageService.js';

type PersistenceOutcomeLike = {
    message: any;
    persistedDurably: boolean;
    status: MessagePersistenceStatus | 'unverified_override';
    errorMessage?: string;
};

async function persistMessageWithOutcome(
    msgSvc: typeof di.conversationMessageService,
    input: Parameters<typeof di.conversationMessageService.saveMessage>[0],
): Promise<PersistenceOutcomeLike> {
    const hasOwnSaveOverride = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessage');
    const hasOwnOutcomeOverride = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessageWithOutcome');
    const canUseOutcome =
        typeof (msgSvc as any).saveMessageWithOutcome === 'function' &&
        (!hasOwnSaveOverride || hasOwnOutcomeOverride);

    if (canUseOutcome) {
        const result = await (msgSvc as any).saveMessageWithOutcome(input);
        return {
            message: result?.message,
            persistedDurably: result?.persistedDurably === true,
            status: result?.status ?? 'failed_db',
            errorMessage: result?.errorMessage,
        };
    }

    // Legacy caller or test double overrode saveMessage without saveMessageWithOutcome:
    // invoke saveMessage for compatibility, but fail closed on durable ACK verification.
    const message = await msgSvc.saveMessage(input);
    return {
        message,
        persistedDurably: false,
        status: 'unverified_override',
    };
}

function shouldEmitMessageSavedAck(args: {
    outcome: PersistenceOutcomeLike;
    expectedMessageId: string;
    cancelled: boolean;
    internalAborted: boolean;
    externalAborted: boolean;
    resDestroyed: boolean;
    resWritableEnded: boolean;
}): boolean {
    return (
        !args.cancelled &&
        !args.internalAborted &&
        !args.externalAborted &&
        !args.resDestroyed &&
        !args.resWritableEnded &&
        args.outcome.persistedDurably === true &&
        args.outcome.status === 'persisted_db' &&
        args.outcome.message?.id === args.expectedMessageId
    );
}

function monotonicNowMs(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
}

/**
 * Sleeps for up to `delayMs`, resolving immediately with `false` if `signal` aborts.
 * Ensures Stop cancels retry backoff immediately (R4-06).
 */
export function waitWithAbort(delayMs: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    const ms = Math.max(0, Math.round(delayMs));
    if (ms === 0) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve(true);
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            resolve(false);
        };
        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
        }
    });
}

export interface ActiveAgentExecution {
    executionId: string;
    sessionId?: string;
    workspaceId?: string;
    userId: string;
    abortController: AbortController;
    cancelled: boolean;
    runtime: AgentRuntime;
    startedAt?: number;
}

export function sanitizeModel(model?: string, provider?: string): string {
    const normalizedProvider = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
    if (normalizedProvider === 'openrouter') {
        return model || 'google/gemini-2.5-flash';
    }
    if (normalizedProvider && normalizedProvider !== 'google') {
        return model || '';
    }
    if (!model) return DEFAULT_CHAT_MODEL;

    // 1. Remove leading provider / path prefixes (e.g., 'google/', 'models/')
    let clean = model.replace(/^(google\/|models\/)/i, '').trim();

    // 2. Remove batch / test / free variant suffixes if present
    clean = clean.replace(/:(batch|free)$/i, '').trim();
    clean = clean.replace(/\s*\((TEST|BETA|FREE)\)\s*$/i, '').trim();

    // R4-01 Model Fidelity: NEVER silently rewrite model families or generations
    // (e.g. gemini-2.5-flash, gemini-2.0-flash, gemini-2.5-pro MUST remain exact).
    return clean || DEFAULT_CHAT_MODEL;
}

/**
 * Automatically adapts multi-turn contents when changing or switching models.
 * If previous turns contain tool calls that lack a cryptographic thoughtSignature,
 * or when switching across model architectures, converts them into contextual narrative
 * transcripts so that models requiring thought signatures (e.g. Gemini 3.8 Flash, 3.7 Flash,
 * 3.1 Flash Lite, 2.5 Pro) can parse the full context without throwing INVALID_ARGUMENT (missing thought_signature).
 */
export function adaptContentsForModelSwitch(contents: any[], targetModel?: string): any[] {
    if (!Array.isArray(contents)) return contents;
    const isTargetNonGoogle = targetModel && targetModel.includes('/') && !targetModel.startsWith('google/');

    return contents.map((turn: any) => {
        if (!turn.parts || !Array.isArray(turn.parts)) return turn;
        const turnModel = turn.modelUsed || turn.modelName || turn.model;
        const isModelDifferent = targetModel && turnModel && (turnModel !== targetModel);

        if (turn.role === 'model') {
            const newParts: any[] = [];
            for (const part of turn.parts) {
                if (part.functionCall) {
                    const sig = part.thoughtSignature || part.thought_signature || part.functionCall?.thoughtSignature || part.functionCall?.thought_signature;
                    if (isTargetNonGoogle || isModelDifferent || !sig) {
                        const argsStr = JSON.stringify(part.functionCall.args || {});
                        newParts.push({ text: `[Action: Executed tool '${part.functionCall.name}' with parameters: ${argsStr}]` });
                    } else {
                        newParts.push(part);
                    }
                } else if (part.thought) {
                    if (isTargetNonGoogle) {
                        continue;
                    }
                    newParts.push(part);
                } else {
                    newParts.push(part);
                }
            }
            return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: 'Acknowledged.' }] };
        } else if (turn.role === 'user') {
            const newParts: any[] = [];
            for (const part of turn.parts) {
                if (part.functionResponse) {
                    if (isTargetNonGoogle || isModelDifferent) {
                        const respStr = typeof part.functionResponse.response === 'object'
                            ? JSON.stringify(part.functionResponse.response)
                            : String(part.functionResponse.response);
                        newParts.push({ text: `[Tool Result for '${part.functionResponse.name}': ${respStr}]` });
                    } else {
                        newParts.push(part);
                    }
                } else {
                    newParts.push(part);
                }
            }
            return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: 'Please proceed.' }] };
        }
        return turn;
    });
}

export function sanitizeAllToolTurnsToText(contents: any[]): any[] {
    return contents.map((turn: any) => {
        if (!turn.parts || !Array.isArray(turn.parts)) return turn;
        if (turn.role === 'model') {
            const newParts: any[] = [];
            for (const part of turn.parts) {
                if (part.functionCall) {
                    const argsStr = JSON.stringify(part.functionCall.args || {});
                    newParts.push({ text: `[Action: Executed tool '${part.functionCall.name}' with parameters: ${argsStr}]` });
                } else if (part.thought) {
                    continue;
                } else {
                    newParts.push(part);
                }
            }
            return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: 'Acknowledged.' }] };
        } else if (turn.role === 'user') {
            const newParts: any[] = [];
            for (const part of turn.parts) {
                if (part.functionResponse) {
                    const respStr = typeof part.functionResponse.response === 'object'
                        ? JSON.stringify(part.functionResponse.response)
                        : String(part.functionResponse.response);
                    newParts.push({ text: `[Tool Result for '${part.functionResponse.name}': ${respStr}]` });
                } else {
                    newParts.push(part);
                }
            }
            return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: 'Please proceed.' }] };
        }
        return turn;
    });
}

export class AgentIntegrationService {
    public static activeExecutions: Map<string, ActiveAgentExecution> = new Map();

    public static async stopExecutionWithOutcome(identifier: {
        userId: string;
        executionId?: string;
        sessionId?: string;
        workspaceId?: string;
    }): Promise<{
        stopped: boolean;
        localStopped: boolean;
        remoteTerminated: boolean;
        terminationState: TerminationState;
        commandCancellation: BulkCancellationResult;
    }> {
        const authedUser = identifier.userId;
        if (!authedUser || typeof authedUser !== 'string' || authedUser === 'default_user') {
            throw new SandboxExecutionError(
                'WORKSPACE_ACCESS_DENIED',
                'Authenticated user identity is required to stop execution.',
                { statusCode: 403 }
            );
        }

        const matchedKeys: Array<[string, ActiveAgentExecution]> = [];
        for (const [key, active] of AgentIntegrationService.activeExecutions.entries()) {
            const matches =
                (identifier.executionId && active.executionId === identifier.executionId) ||
                (identifier.sessionId && active.sessionId === identifier.sessionId) ||
                (identifier.workspaceId && active.workspaceId === identifier.workspaceId);
            if (!matches) continue;
            if (active.userId !== authedUser) {
                throw new SandboxExecutionError(
                    'WORKSPACE_ACCESS_DENIED',
                    'Access denied: execution belongs to another user.',
                    { statusCode: 403 }
                );
            }
            matchedKeys.push([key, active]);
        }

        let localStopped = false;
        const seenCommandIds = new Set<string>();
        const allResults: CommandCancellationResult[] = [];

        const recordCmdResult = (item: CommandCancellationResult) => {
            if (item.commandId) {
                if (seenCommandIds.has(item.commandId)) return;
                seenCommandIds.add(item.commandId);
            }
            allResults.push(item);
        };

        for (const [key, active] of matchedKeys) {
            active.cancelled = true;
            active.abortController.abort();
            active.runtime.cancelExecution(active.executionId, 'Execution stopped by user').catch(() => {});

            const perExecResults: CommandCancellationResult[] = [];
            try {
                const bulk = await activeCommandRegistry.abortByExecutionOrWorkspace(active.userId, {
                    executionId: active.executionId,
                    workspaceId: active.workspaceId,
                });
                for (const item of bulk.results) {
                    perExecResults.push(item);
                    recordCmdResult(item);
                }
            } catch {
                // Best effort
            }

            if (active.sessionId) {
                try {
                    const sessionOutcome = await activeCommandRegistry.abortWithOutcome(
                        active.sessionId,
                        active.userId,
                        active.workspaceId
                    );
                    if (sessionOutcome.found) {
                        const alreadyIncluded = Boolean(
                            sessionOutcome.commandId && seenCommandIds.has(sessionOutcome.commandId)
                        );
                        if (!alreadyIncluded) {
                            perExecResults.push(sessionOutcome);
                            recordCmdResult(sessionOutcome);
                        }
                    }
                } catch {
                    // Best effort
                }
            }

            const execHasFailed = perExecResults.some((r) => r.status === 'failed');
            const execHasUnconfirmed = perExecResults.some((r) => r.status === 'unconfirmed');
            const execHasUnknown = perExecResults.some((r) => r.status === 'unknown');
            const execRemoteConfirmed =
                perExecResults.some((r) => r.remoteTerminated) && !execHasFailed && !execHasUnconfirmed && !execHasUnknown;
            const execTermState: TerminationState =
                perExecResults.length === 0
                    ? 'not_applicable'
                    : execRemoteConfirmed
                    ? 'confirmed'
                    : execHasFailed
                    ? 'failed'
                    : execHasUnconfirmed
                    ? 'unconfirmed'
                    : execHasUnknown
                    ? 'unknown'
                    : 'not_applicable';

            if (active.sessionId) {
                di.agentSessionService.setStatus(active.sessionId, 'PAUSED', active.userId).catch(() => {});
                di.agentSessionService.emitSessionEvent({
                    type: 'session_status_changed',
                    sessionId: active.sessionId,
                    workspaceId: active.workspaceId,
                    timestamp: Date.now(),
                    data: {
                        previousStatus: 'BUSY',
                        newStatus: 'PAUSED',
                        reason:
                            perExecResults.length > 0 && !execRemoteConfirmed
                                ? `Local execution stopped; remote command termination is ${execTermState}`
                                : 'User stopped execution'
                    }
                });
                di.agentSessionService.emitSessionEvent({
                    type: 'terminal_event',
                    sessionId: active.sessionId,
                    executionId: active.executionId,
                    workspaceId: active.workspaceId,
                    timestamp: Date.now(),
                    data: {
                        type: 'terminal_exit',
                        action: 'stop',
                        executionId: active.executionId,
                        exitCode: 130,
                        isAborted: true,
                        localObservationStopped: true,
                        remoteTerminated: execRemoteConfirmed,
                        terminationState: execTermState,
                        reason:
                            perExecResults.length > 0 && !execRemoteConfirmed
                                ? `Local execution stopped; remote command termination is ${execTermState}`
                                : 'User stopped execution'
                    }
                });
            }
            AgentIntegrationService.activeExecutions.delete(key);
            localStopped = true;
        }

        let confirmed = 0;
        let unconfirmed = 0;
        let unknown = 0;
        let failed = 0;
        let alreadyCompleted = 0;
        for (const r of allResults) {
            if (r.status === 'terminated') confirmed++;
            else if (r.status === 'unconfirmed') unconfirmed++;
            else if (r.status === 'unknown') unknown++;
            else if (r.status === 'failed') failed++;
            else if (r.status === 'already_completed') alreadyCompleted++;
        }
        const attempted = allResults.length;
        const remoteTerminated = confirmed > 0 && unconfirmed === 0 && unknown === 0 && failed === 0;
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

        const hasUnresolvedRemote = unconfirmed > 0 || unknown > 0 || failed > 0;
        return {
            stopped: localStopped && !hasUnresolvedRemote,
            localStopped,
            remoteTerminated,
            terminationState,
            commandCancellation: {
                attempted,
                confirmed,
                unconfirmed,
                unknown,
                failed,
                alreadyCompleted,
                remoteTerminated,
                localStopped,
                results: allResults,
            },
        };
    }

    /**
     * Authoritatively stops/cancels an active agent execution by executionId, sessionId, or workspaceId,
     * failing closed when the execution belongs to another user or caller identity is missing.
     */
    public static async stopExecution(identifier: {
        userId: string;
        executionId?: string;
        sessionId?: string;
        workspaceId?: string;
    }): Promise<boolean> {
        const outcome = await AgentIntegrationService.stopExecutionWithOutcome(identifier);
        return outcome.stopped;
    }

    /**
     * Entry point for the new Agent Runtime pipeline.
     */
    async handleRequest(request: AgentRequest, res: any, externalSignal?: AbortSignal): Promise<void> {
        const executionId = `exec_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const abortController = new AbortController();
        const runtime = new AgentRuntime();
        runtime.createExecution(request.sessionId, executionId);
        const activeExecution: ActiveAgentExecution = {
            executionId,
            sessionId: request.sessionId,
            workspaceId: request.workspaceId,
            userId: request.userId,
            abortController,
            cancelled: false,
            runtime
        };
        AgentIntegrationService.activeExecutions.set(executionId, activeExecution);

        const onExternalAbort = () => {
            if (!activeExecution.cancelled) {
                activeExecution.cancelled = true;
                abortController.abort();
            }
        };
        if (externalSignal) {
            if (externalSignal.aborted) {
                onExternalAbort();
            } else {
                externalSignal.addEventListener('abort', onExternalAbort, { once: true });
            }
        }

        const sendEvent = (type: any, data: any) => {
            if (activeExecution.cancelled || res?.writableEnded || res?.destroyed) return;
            if (type === 'end') {
                AgentAdapter.handleAgentResponse(res, { type: 'end', data: {} });
            } else {
                AgentAdapter.handleAgentResponse(res, { type, data });
            }
        };

        const requestedProvider = typeof request.provider === 'string' && request.provider.trim()
            ? request.provider.trim().toLowerCase()
            : undefined;
        let activeModel = sanitizeModel(request.model || request.rawModel, requestedProvider);
        let accumulatedFinalText = '';
        const effectiveExecutionMode = normalizeExecutionMode(request.executionMode);
        const serviceStartedMs = monotonicNowMs();
        const requestId = request.requestId || executionId;
        const retryGovernor = new RetryBudgetGovernor(1);
        let executionFailed = false;
        let hasEmittedPublicText = false;
        let totalRetryCount = 0;
        let fallbackOccurred = false;
        let fallbackReason: string | undefined = undefined;
        let toolInvocationStatus: 'none' | 'available' | 'invoked' | 'failed' = 'available';
        let providerConnectMs: number | undefined = undefined;
        let providerDispatchMs: number | undefined = undefined;
        let providerFirstChunkMs: number | undefined = undefined;
        let providerFirstPublicTextMs: number | undefined = undefined;
        let firstPublicSseWriteMs: number | undefined = undefined;
        let firstTokenMs: number | undefined = undefined;
        let modelAuthorizationMs: number | undefined = undefined;
        let contextAssemblyMs: number | undefined = undefined;
        let optionalPreGenerationWorkMs: number | undefined = undefined;
        let toolExecutionMs = 0;
        let retryBackoffMs = 0;
        let persistenceMs = 0;
        let preGenPersistencePromise: Promise<void> | null = null;

        try {
            if (requestedProvider && !isSupportedServerProvider(requestedProvider)) {
                throw new UnsupportedProviderError(requestedProvider);
            }
            const rawRequestedModel = typeof (request.rawModel || request.model) === 'string'
                ? String(request.rawModel || request.model).trim()
                : '';
            if (
                (!requestedProvider || requestedProvider === 'google') &&
                rawRequestedModel.includes('/') &&
                !rawRequestedModel.toLowerCase().startsWith('google/') &&
                !rawRequestedModel.toLowerCase().startsWith('models/')
            ) {
                const mismatchErr: any = new Error(
                    `Model '${rawRequestedModel}' is incompatible with provider '${requestedProvider || 'google'}'. Select a Google model or switch API keys.`
                );
                mismatchErr.code = 'MODEL_PROVIDER_MISMATCH';
                mismatchErr.statusCode = 400;
                throw mismatchErr;
            }

            const sandboxConfig = resolveSandboxConfig();
            const aiInstance = di.llmService.getClient(request.apiKey, request.customBaseUrl, requestedProvider);

            await runtime.startExecution(executionId);
            const baseSystemPrompt = `You are GeminiDevChatbot, an elite AI Software Engineering Assistant explicitly customized for the development, maintenance, and optimization of this repository.

### CORE OPERATING RULES
1. Strict Grounding: Analyze and formulate responses using the codebase context or any attached repository context provided.
2. File Path References: State full file paths wherever pertinent.
3. TypeScript Excellence: Ensure any code provided is valid, strictly typed TypeScript.
4. Repository Context: When the user attaches or links a repository (or asks about a repository/project), use the provided repository details and use the \`read_github_repo\` tool if you need to fetch specific file contents (such as README.md, package.json, or source code) or explore the file tree.`;

            let cleanPrompt = request.cleanPrompt;
            let sandboxInstructions = '';
            if (request.routingStrategy === 'USE_SANDBOX') {
                if (sandboxConfig.enabled) {
                    sandboxInstructions = `### MANDATORY SANDBOX INSTRUCTION\nThe user has explicitly requested to run code in the sandbox for this query. You MUST use the \`execute_code\` tool to write and execute the code to solve the user's prompt. After receiving the output, present the results clearly to the user.`;
                    cleanPrompt = `Please write and execute the code to solve this, using the execute_code tool. Query: ${cleanPrompt}`;
                } else {
                    sandboxInstructions = `### SANDBOX EXECUTION UNAVAILABLE\n${sandboxConfig.reason || 'Cloud sandbox execution is disabled by server policy.'}\nDo NOT claim to have executed code or shell commands in a sandbox. Inform the user clearly that sandbox execution is currently disabled.`;
                }
            }

            // 1. Retrieve Knowledge
            const contextAssemblyStartedMs = monotonicNowMs();
            let retrievedDocs: { id: string; content: string }[] | undefined = undefined;
            if (AgentFeatureFlags.USE_AGENT_RETRIEVER && request.routingStrategy === 'USE_RAG') {
                const retriever = new RetrieverAdapter(request.userId, request.apiKey, request.provider, request.customBaseUrl);
                retrievedDocs = await retriever.retrieveKnowledge(cleanPrompt, sendEvent);
            }

            // 2. Build Context
            let finalSystemPrompt = baseSystemPrompt;
            if (AgentFeatureFlags.USE_AGENT_CONTEXT_BUILDER) {
                const simpleHistory = request.history.map((h: any) => ({
                    role: h.role,
                    content: h.parts.map((p: any) => p.text || '').join('\n')
                }));
                const reqContext = ContextBuilderAdapter.toContextBuilderRequest(
                    cleanPrompt,
                    baseSystemPrompt,
                    simpleHistory,
                    retrievedDocs,
                    request.customInstructions,
                    sandboxInstructions
                );
                const ctxIntegration = new ContextIntegrationService();
                const m03Context = await ctxIntegration.buildContext(reqContext);
                finalSystemPrompt = PromptContextMapper.toLegacySystemPrompt(m03Context);
            } else {
                if (sandboxInstructions && !finalSystemPrompt.includes(sandboxInstructions)) {
                    finalSystemPrompt += `\n\n${sandboxInstructions}`;
                }
                if (request.customInstructions && !finalSystemPrompt.includes(request.customInstructions)) {
                    finalSystemPrompt += `\n\nUser Custom Personalization:\n${request.customInstructions}`;
                }
            }

            // Enrich prompt with active workspace and editor context (M06-03)
            if (request.codingContext || request.workspaceId) {
                const codingCtx = request.codingContext;
                let contextNote = `\n\n### Interactive Workspace Context`;
                if (request.workspaceId) {
                    contextNote += `\n- Active Workspace ID: ${request.workspaceId}`;
                }
                if (codingCtx?.currentFile) {
                    contextNote += `\n- Currently Active File in Editor: ${codingCtx.currentFile}`;
                }
                if (codingCtx?.selectedCode) {
                    contextNote += `\n- Current User Selection in Editor:\n\`\`\`\n${codingCtx.selectedCode}\n\`\`\``;
                } else if (typeof codingCtx?.selection === 'string') {
                    contextNote += `\n- Current User Selection in Editor:\n\`\`\`\n${codingCtx.selection}\n\`\`\``;
                } else if (codingCtx?.selection && typeof codingCtx.selection === 'object' && codingCtx.selection.text) {
                    contextNote += `\n- Current User Selection in Editor (Lines ${codingCtx.selection.startLine ?? '?'}-${codingCtx.selection.endLine ?? '?'}):\n\`\`\`\n${codingCtx.selection.text}\n\`\`\``;
                }
                if (sandboxConfig.enabled) {
                    contextNote += `\nYou have access to interactive workspace coding tools (view_file, create_file, edit_file, delete_file, list_dir, run_command) to inspect, edit, create, and verify code inside the user's workspace.
When the user asks to run, test, or execute any shell/terminal command, script, or check version/environment (e.g. "Run npm test", "Chạy npm --version", "node -v", "npm run build", "git status", "ls", etc.), you MUST call the 'run_command' tool with the exact command line.
DO NOT merely answer with speculative or assumed textual output without running the tool. Running the command via 'run_command' streams the live process output directly into the user's Workspace Terminal in real-time.`;
                } else {
                    contextNote += `\nNote: Interactive cloud sandbox tools (workspace file operations and terminal command execution) are currently disabled (${sandboxConfig.reason || 'disabled by server policy'}). Do NOT attempt to run commands or claim that workspace files or commands were inspected or executed.`;
                }
                finalSystemPrompt += contextNote;
            }

            // Enrich prompt with active plan context (M06-06)
            if (request.codingContext?.planContext) {
                finalSystemPrompt += `\n\n${formatInteractivePlanContextPrompt(request.codingContext.planContext)}`;
            }

            // Enrich prompt with compact Notion Cloud Brain context if enabled
            if (AgentFeatureFlags.USE_NOTION_BRAIN_LEARNING) {
                const activeFiles = request.codingContext?.currentFile ? [request.codingContext.currentFile] : [];
                const brainContextStr = await BrainIntegrationBridge.getBrainContextForPrompt(cleanPrompt, activeFiles);
                if (brainContextStr) {
                    finalSystemPrompt += brainContextStr;
                }
            }

            // 3. Execution Pipeline Setup
            let execIntegration: ExecutionIntegrationService | undefined;
            if (AgentFeatureFlags.USE_EXECUTION_PIPELINE) {
                execIntegration = new ExecutionIntegrationService();
                await execIntegration.registerProductionTools(
                    { id: request.userId, sessionId: request.sessionId, executionId },
                    sendEvent,
                    request.workspaceId
                );
            }
            contextAssemblyMs = Math.max(0, Math.round((monotonicNowMs() - contextAssemblyStartedMs) * 100) / 100);

            // 4. Set up LLM client
            const Type = di.llmService.getTypeEnum();
            const originalRequestedModel = request.rawModel || request.model || DEFAULT_CHAT_MODEL;
            activeModel = sanitizeModel(request.model || request.rawModel, requestedProvider);
            let hasEmittedInitialNormalization = false;

            if (activeModel !== originalRequestedModel) {
                console.log(`[MODEL ROUTING] Normalized requested model '${originalRequestedModel}' to Studio format '${activeModel}'`);
                appendSystemLog('AGENT_MODEL_NORM', `Normalized requested model '${originalRequestedModel}' to '${activeModel}'`);
                sendEvent('model_switch', { model: activeModel, isFallback: false, previousModel: originalRequestedModel });
                hasEmittedInitialNormalization = true;
            }

            appendSystemLog('AGENT_STREAM_INIT', `Starting agent response generation for model '${activeModel}' (userId: ${request.userId || 'anon'})`);

            // Keep execution ownership registration synchronous before stream dispatch;
            // run optional session metadata & user message persistence concurrently so it
            // does NOT block TTFT, and strictly AWAIT completion before res.end() (R5-06).
            if (request.sessionId) {
                if (request.userId && request.userId !== 'default_user') {
                    globalWorkspaceService.registerExecutionOwner(request.userId, executionId, request.workspaceId);
                }
                const preGenStartMs = monotonicNowMs();
                preGenPersistencePromise = (async () => {
                    try {
                        await di.agentSessionService.getOrCreateSession(request.sessionId!, request.userId, {
                            workspaceId: request.workspaceId,
                            activeModel: { modelId: activeModel, provider: request.provider }
                        });
                        await di.agentSessionService.associateExecution(request.sessionId!, executionId, request.userId);
                        await di.agentSessionService.setStatus(request.sessionId!, 'BUSY', request.userId);
                    } catch (sessionErr) {
                        console.warn('[AgentIntegrationService] Session association notice:', sanitizeServerLogEntry(sessionErr, {
                            correlationId: requestId,
                            stage: 'session_association',
                            provider: requestedProvider || 'google',
                            model: activeModel,
                        }));
                    }

                    // Canonical persistence of user message
                    try {
                        const isAgent = (request.interactionType === 'AGENT') || Boolean(request.workspaceId);
                        const userMsgId = request.userMessageId || `user-${executionId}`;
                        const pStart = monotonicNowMs();
                        await di.conversationMessageService.saveMessage({
                            id: userMsgId,
                            sessionId: request.sessionId!,
                            userId: request.userId,
                            role: 'user',
                            messageRole: 'USER',
                            interactionType: request.interactionType || (isAgent ? 'AGENT' : 'CHAT'),
                            messageKind: 'USER_INPUT',
                            responseCode: 'USER_INPUT',
                            surface: request.surface || (isAgent ? 'AGENT' : 'CHAT'),
                            content: request.cleanPrompt || request.prompt,
                            modelUsed: activeModel,
                            executionId: executionId,
                            planId: request.codingContext?.planContext?.planId,
                            parentMessageId: request.parentMessageId
                        });
                        persistenceMs += Math.max(0, Math.round((monotonicNowMs() - pStart) * 100) / 100);
                    } catch (userMsgErr) {
                        console.warn('[AgentIntegrationService] User message persistence notice:', {
                            ...buildSafePersistenceDiagnostic({
                                event: 'db_message_persist_failed',
                                operation: 'save_message',
                                failureCategory: classifyPersistenceFailure(userMsgErr),
                                err: userMsgErr,
                            }),
                            correlationId: requestId,
                            stage: 'user_message_persist',
                            provider: requestedProvider || 'google',
                            model: activeModel,
                        });
                    } finally {
                        optionalPreGenerationWorkMs = Math.max(0, Math.round((monotonicNowMs() - preGenStartMs) * 100) / 100);
                    }
                })();
            } else {
                optionalPreGenerationWorkMs = 0;
            }

            const proposeKnowledgeTool: any = {
                functionDeclarations: [
                    {
                        name: 'proposeKnowledge',
                        description: 'Propose a new knowledge memory node to be indexed if the user shares important information that needs to be permanently stored and recalled in future conversions.',
                        parameters: {
                            type: Type.OBJECT,
                            properties: {
                                content: { type: Type.STRING, description: 'The core knowledge content to store.' },
                                reason: { type: Type.STRING, description: 'Why this knowledge should be remembered.' }
                            },
                            required: ['content', 'reason']
                        }
                    },
                    ...(sandboxConfig.enabled ? [{
                        name: "execute_code",
                        description: "Execute code in a secure, ephemeral sandbox. Use this tool when you need to test code logic, execute data-processing algorithms, or verify math formulas. Supports 'python', 'javascript', and 'bash' (shell). Strip all markdown formatting like backticks from the 'code' parameter.",
                        parameters: {
                            type: Type.OBJECT,
                            properties: {
                                code: { type: Type.STRING, description: "Raw, executable source code." },
                                language: { type: Type.STRING, description: "The language of the code ('javascript', 'python', or 'bash').", enum: ['javascript', 'python', 'bash'] }
                            },
                            required: ["code", "language"]
                        }
                    }] : []),
                    {
                        name: "read_github_repo",
                        description: "Read the file structure and contents of a public GitHub repository. This tool returns the repository file tree. You can optionally request the content of specific files by providing their paths. Use this when the user shares a GitHub link, attaches a repository, or asks you to read or analyze a repository.",
                        parameters: {
                            type: Type.OBJECT,
                            properties: {
                                repoUrl: { type: Type.STRING, description: "The public GitHub repository URL (e.g. https://github.com/owner/repo)" },
                                filesToRead: {
                                    type: Type.ARRAY,
                                    items: { type: Type.STRING },
                                    description: "Optional list of file paths (from the repo root) to read their contents. e.g. ['package.json', 'src/index.ts']"
                                }
                            },
                            required: ["repoUrl"]
                        }
                    }
                ]
            };

            // Add workspace coding tools ONLY when in workspace context AND sandbox capability is enabled
            if ((request.workspaceId || request.codingContext) && sandboxConfig.enabled) {
                proposeKnowledgeTool.functionDeclarations.push(
                    {
                        name: 'view_file',
                        description: 'Read the contents of a file in the workspace.',
                        parameters: {
                            type: Type.OBJECT,
                            properties: {
                                filePath: { type: Type.STRING, description: 'Path of the file to read' },
                                TargetFile: { type: Type.STRING, description: 'Alternative alias for filePath' }
                            },
                            required: ['filePath']
                        }
                    },
                    {
                        name: 'create_file',
                        description: 'Create a new file with specified content in the workspace.',
                        parameters: {
                            type: Type.OBJECT,
                            properties: {
                                TargetFile: { type: Type.STRING, description: 'Path of the file to create' },
                                Content: { type: Type.STRING, description: 'Full content of the new file' }
                            },
                            required: ['TargetFile', 'Content']
                        }
                    },
                    {
                        name: 'edit_file',
                        description: 'Edit or replace content in an existing file in the workspace.',
                        parameters: {
                            type: Type.OBJECT,
                            properties: {
                                TargetFile: { type: Type.STRING, description: 'Path of the file to edit' },
                                TargetContent: { type: Type.STRING, description: 'The exact string snippet to replace' },
                                ReplacementContent: { type: Type.STRING, description: 'The replacement string' },
                                Content: { type: Type.STRING, description: 'Optional: full replacement content' }
                            },
                            required: ['TargetFile']
                        }
                    },
                    {
                        name: 'delete_file',
                        description: 'Delete a file from the workspace.',
                        parameters: {
                            type: Type.OBJECT,
                            properties: {
                                TargetFile: { type: Type.STRING, description: 'Path of the file to delete' }
                            },
                            required: ['TargetFile']
                        }
                    },
                    {
                        name: 'list_dir',
                        description: 'List entries in a directory of the workspace.',
                        parameters: {
                            type: Type.OBJECT,
                            properties: {
                                DirectoryPath: { type: Type.STRING, description: 'Optional directory path to list' }
                            }
                        }
                    },
                    {
                        name: 'run_command',
                        description: 'Execute a terminal command or script in the workspace sandbox.',
                        parameters: {
                            type: Type.OBJECT,
                            properties: {
                                CommandLine: { type: Type.STRING, description: 'Command line string to run' },
                                Cwd: { type: Type.STRING, description: 'Optional working directory' }
                            },
                            required: ['CommandLine']
                        }
                    }
                );
            }

            const promptText = (cleanPrompt || request.prompt || '').trim();

            // Sanitize history and filter out completely empty turns
            const rawHistory: any[] = Array.isArray(request.history) ? request.history : [];
            const sanitizedHistory = rawHistory.filter((h: any) => {
                if (!h || !Array.isArray(h.parts) || h.parts.length === 0) return false;
                return h.parts.some((p: any) => {
                    if (p.text && typeof p.text === 'string' && p.text.trim().length > 0) return true;
                    if (p.functionCall || p.functionResponse || p.thought) return true;
                    return false;
                });
            });

            const lastTurn = sanitizedHistory[sanitizedHistory.length - 1];
            let historyWithUserTurn: any[];

            if (lastTurn && lastTurn.role === 'user') {
                // Ensure the final user turn carries the prompt text
                historyWithUserTurn = sanitizedHistory.map((h: any, idx: number) => {
                    if (idx === sanitizedHistory.length - 1) {
                        let replaced = false;
                        const parts = h.parts.map((p: any) => {
                            if (!replaced && typeof p.text === 'string') {
                                replaced = true;
                                return { ...p, text: promptText || p.text || 'Hello' };
                            }
                            return p;
                        });
                        if (!replaced) {
                            parts.unshift({ text: promptText || 'Hello' });
                        }
                        return { role: h.role, parts, modelUsed: h.modelUsed || h.modelName };
                    }
                    return h;
                });
            } else {
                // History does not end in a user turn or is empty; append the user prompt
                historyWithUserTurn = [
                    ...sanitizedHistory,
                    {
                        role: 'user',
                        parts: [{ text: promptText || 'Hello' }]
                    }
                ];
            }

            let formattedContents = adaptContentsForModelSwitch(historyWithUserTurn, activeModel);

            // Invariant: contents and parts must never be empty
            formattedContents = (Array.isArray(formattedContents) ? formattedContents : []).filter(
                (turn: any) => Array.isArray(turn?.parts) && turn.parts.length > 0
            );
            if (formattedContents.length === 0) {
                formattedContents = [{
                    role: 'user',
                    parts: [{ text: promptText || 'Hello' }]
                }];
            }

            let toolLoops = 0;
            let lastUsageMetadata: any = null;

            while (toolLoops < 10) {
                if (activeExecution.cancelled || abortController.signal.aborted) {
                    sendEvent('status', { message: 'Execution cancelled by user.' });
                    break;
                }
                const config: any = {
                    systemInstruction: finalSystemPrompt,
                    tools: [proposeKnowledgeTool],
                };

                // Ensure non-empty parts on every turn before streaming
                const safeContents = formattedContents.filter(
                    (turn: any) => Array.isArray(turn?.parts) && turn.parts.length > 0
                );
                if (safeContents.length === 0) {
                    safeContents.push({
                        role: 'user',
                        parts: [{ text: promptText || 'Hello' }]
                    });
                }

                const isGoogleProvider = !requestedProvider || requestedProvider === 'google';
                const normalizedOriginalRequested = sanitizeModel(originalRequestedModel, requestedProvider);
                const isHybridRequest =
                    normalizedOriginalRequested.toLowerCase() === 'hybrid' ||
                    (typeof request.costPolicy === 'string' && request.costPolicy.toLowerCase() === 'hybrid');
                const fallbackPermitted = isHybridRequest || request.allowFallback === true;
                const candidateFallbacks = isGoogleProvider && fallbackPermitted
                    ? [FLASH_3_8_CHAT_MODEL, DEFAULT_CHAT_MODEL, FALLBACK_CHAT_MODEL, PRO_CHAT_MODEL]
                    : [];
                const requestedKeyId =
                    typeof (request as any).keyId === 'string' && (request as any).keyId.trim()
                        ? (request as any).keyId.trim()
                        : undefined;
                const authzStartedMs = monotonicNowMs();
                const keyAuthorization: KeyModelAuthorization = resolveKeyModelAuthorization({
                    requestedKeyId,
                    dbAvailable: false,
                    ownedKey: null,
                });
                const fallbackResolution = fallbackPermitted
                    ? resolveEligibleFallbackCandidates({
                        provider: requestedProvider || 'google',
                        requestedModel: activeModel,
                        candidateModels: candidateFallbacks,
                        keyAuthorization,
                        costPolicy: typeof (request as any).costPolicy === 'string'
                            ? (request as any).costPolicy
                            : (isHybridRequest ? 'hybrid' : undefined),
                        strictFreeOnly: (request as any).strictFreeOnly === true,
                    })
                    : { eligibleCandidates: [], rejectedCandidates: [] };
                if (modelAuthorizationMs === undefined) {
                    modelAuthorizationMs = Math.max(0, Math.round((monotonicNowMs() - authzStartedMs) * 100) / 100);
                }
                const modelsToTry = [
                    activeModel,
                    ...fallbackResolution.eligibleCandidates.map((c) => c.modelId),
                ];
                const uniqueModels = Array.from(new Set(modelsToTry.filter(Boolean)));
                let responseStream: any = null;
                let lastStreamError: any = null;
                const candidateTransientRetries = new Set<string>();
                const thinkingLevelStr = typeof request.thinkingLevel === 'string' ? request.thinkingLevel : undefined;

                for (let mIdx = 0; mIdx < uniqueModels.length; mIdx++) {
                    if (activeExecution.cancelled || abortController.signal.aborted) {
                        break;
                    }
                    const candidateModel = uniqueModels[mIdx];
                    const connectStartedMs = monotonicNowMs();
                    if (providerDispatchMs === undefined) {
                        providerDispatchMs = Math.max(0, Math.round((connectStartedMs - serviceStartedMs) * 100) / 100);
                    }
                    try {
                        const callConfig: any = { ...config };
                        const thinkingConfig = getThinkingConfigForModel(candidateModel, thinkingLevelStr, effectiveExecutionMode);
                        if (thinkingConfig) {
                            callConfig.thinkingConfig = thinkingConfig;
                        } else {
                            delete callConfig.thinkingConfig;
                        }

                        const initialStream = await aiInstance.models.generateContentStream({
                            model: candidateModel,
                            contents: safeContents,
                            config: {
                                ...callConfig,
                                abortSignal: abortController.signal,
                            }
                        });
                        const iterator = initialStream[Symbol.asyncIterator]();
                        const firstResult = await iterator.next();
                        const firstChunk = !firstResult.done ? firstResult.value : null;
                        const firstChunkDoneMs = monotonicNowMs();
                        if (providerConnectMs === undefined) {
                            providerConnectMs = Math.max(0, Math.round((firstChunkDoneMs - connectStartedMs) * 100) / 100);
                        }
                        if (firstChunk && providerFirstChunkMs === undefined) {
                            providerFirstChunkMs = Math.max(0, Math.round((firstChunkDoneMs - serviceStartedMs) * 100) / 100);
                        }

                        async function* wrappedStream() {
                            if (firstChunk) yield firstChunk;
                            for await (const chunk of iterator) yield chunk;
                        }
                        responseStream = wrappedStream();
                        activeModel = candidateModel;

                        const isRealFallback =
                            candidateModel !== normalizedOriginalRequested &&
                            mIdx > 0;
                        if (isRealFallback) {
                            fallbackOccurred = true;
                            retryGovernor.recordFallbackTransition();
                            console.log(`[MODEL FALLBACK SUCCESS] Streaming with eligible fallback '${activeModel}' (requested: '${normalizedOriginalRequested}', reason: ${fallbackReason || 'provider_error'})`);
                            sendEvent('model_switch', {
                                model: activeModel,
                                isFallback: true,
                                previousModel: normalizedOriginalRequested,
                                reason: fallbackReason || 'provider_error',
                            });
                            sendEvent('status', { message: `Using eligible fallback model '${activeModel}' (${fallbackReason || 'temporary unavailability'}).` });
                        }
                        break;
                    } catch (streamErr: any) {
                        if (streamErr instanceof UnsupportedProviderError || streamErr?.code === 'UNSUPPORTED_PROVIDER') {
                            throw streamErr;
                        }
                        if (activeExecution.cancelled || abortController.signal.aborted) {
                            break;
                        }
                        lastStreamError = streamErr;
                        const errText = streamErr?.message || String(streamErr);
                        const causeText = streamErr?.cause?.message || String(streamErr?.cause || '');
                        const combinedErrText = `${errText} ${causeText}`;
                        const errLower = combinedErrText.toLowerCase();
                        const isThoughtSigError =
                            isGoogleProvider &&
                            (errLower.includes('thought_signature') ||
                                errLower.includes('thoughtsignature') ||
                                errLower.includes('thought signature') ||
                                errLower.includes('missing thought') ||
                                errLower.includes('invalid thought') ||
                                errLower.includes('thought_context'));

                        // Unified retry governance (R5-02): thought-signature recovery shares the
                        // exact same request-level automatic retry budget (max 1) as transient retries,
                        // and is strictly blocked after public text, cancellation, or side-effecting tools.
                        if (isThoughtSigError) {
                            const retryAuth = retryGovernor.consumeIfAllowed(
                                'thought_signature',
                                candidateModel,
                                'thought_signature_mismatch',
                                {
                                    hasEmittedPublicText,
                                    cancelled: activeExecution.cancelled || abortController.signal.aborted,
                                },
                            );
                            if (retryAuth.allowed) {
                                totalRetryCount = retryGovernor.usedRetries;
                                console.warn(`[AgentRuntime] Detected thought_signature mismatch on model '${candidateModel}'. Converting history tool turns into context transcripts and retrying (attempt #${retryAuth.retryAttempt})...`);
                                formattedContents = sanitizeAllToolTurnsToText(formattedContents);
                                try {
                                    const callConfig: any = { ...config };
                                    const retryThinkingConfig = getThinkingConfigForModel(candidateModel, thinkingLevelStr, effectiveExecutionMode);
                                    if (retryThinkingConfig) {
                                        callConfig.thinkingConfig = retryThinkingConfig;
                                    } else {
                                        delete callConfig.thinkingConfig;
                                    }

                                    const retryStream = await aiInstance.models.generateContentStream({
                                        model: candidateModel,
                                        contents: formattedContents,
                                        config: {
                                            ...callConfig,
                                            abortSignal: abortController.signal,
                                        }
                                    });
                                    const rIter = retryStream[Symbol.asyncIterator]();
                                    const rRes = await rIter.next();
                                    const rChunk = !rRes.done ? rRes.value : null;

                                    async function* wrappedRetryStream() {
                                        if (rChunk) yield rChunk;
                                        for await (const chunk of rIter) yield chunk;
                                    }
                                    responseStream = wrappedRetryStream();
                                    activeModel = candidateModel;
                                    break;
                                } catch (retryErr: any) {
                                    if (activeExecution.cancelled || abortController.signal.aborted) {
                                        break;
                                    }
                                    console.warn('[AgentRuntime] Thought-signature retry failed:', sanitizeServerLogEntry(retryErr, {
                                        correlationId: requestId,
                                        stage: 'thought_signature_retry',
                                        category: 'MODEL_UNAVAILABLE',
                                        provider: requestedProvider || 'google',
                                        model: candidateModel,
                                        retryAttempt: retryAuth.retryAttempt,
                                        elapsedMs: monotonicNowMs() - serviceStartedMs,
                                    }));
                                }
                            }
                        }

                        const classified = classifyProviderError(streamErr, {
                            source: 'chat',
                            model: candidateModel,
                            provider: requestedProvider || 'google',
                            aborted: activeExecution.cancelled || abortController.signal.aborted,
                        });
                        const nextModel = uniqueModels[mIdx + 1];

                        // R4-06 / R5-02: Unified max 1 automatic retry across transient + thought-signature recovery.
                        // ZERO retries for 401/403/400/unsupported/context/DB/rate-limit/quota/cancelled/side-effect.
                        const isRetryableTransient =
                            classified.retryable &&
                            (classified.category === 'PROVIDER_OVERLOADED' ||
                                classified.category === 'PROVIDER_TIMEOUT' ||
                                classified.category === 'NETWORK_INTERRUPTION') &&
                            !candidateTransientRetries.has(candidateModel);

                        if (isRetryableTransient) {
                            const retryAuth = retryGovernor.consumeIfAllowed(
                                'transient',
                                candidateModel,
                                classified.category,
                                {
                                    hasEmittedPublicText,
                                    cancelled: activeExecution.cancelled || abortController.signal.aborted,
                                },
                            );
                            if (retryAuth.allowed) {
                                candidateTransientRetries.add(candidateModel);
                                totalRetryCount = retryGovernor.usedRetries;
                                const delayMs = computeBoundedRetryDelayMs(0, classified.retryAfterMs);
                                console.info(`[AgentRuntime] Transient ${classified.category} on '${candidateModel}'. Bounded retry #${retryAuth.retryAttempt} in ${delayMs}ms...`);
                                sendEvent('status', { message: `Model '${candidateModel}' is temporarily busy (${classified.category}). Retrying once...` });
                                const sleepStartedMs = monotonicNowMs();
                                const completedSleep = await waitWithAbort(delayMs, abortController.signal);
                                retryBackoffMs += Math.max(0, Math.round((monotonicNowMs() - sleepStartedMs) * 100) / 100);
                                if (!completedSleep || activeExecution.cancelled || abortController.signal.aborted) {
                                    break;
                                }
                                mIdx--;
                                continue;
                            }
                        }

                        // R4-01 / R4-06 / R5-02: Fallback only occurs when policy permits eligible fallback candidates.
                        if (classified.fallbackEligible && nextModel) {
                            fallbackReason = classified.category;
                            console.info(`[MODEL FALLBACK] Model '${candidateModel}' hit ${classified.category}. Switching to eligible fallback '${nextModel}'.`);
                            sendEvent('status', { message: `Model '${candidateModel}' unavailable (${classified.category}). Trying eligible fallback '${nextModel}'...` });
                            continue;
                        }

                        console.error('[AgentRuntime] generateContentStream failed:', sanitizeServerLogEntry(streamErr, {
                            correlationId: requestId,
                            stage: 'generate_content_stream',
                            category: classified.category,
                            provider: requestedProvider || 'google',
                            model: candidateModel,
                            httpStatus: classified.httpStatus,
                            retryAttempt: retryGovernor.usedRetries,
                            elapsedMs: monotonicNowMs() - serviceStartedMs,
                            cancelled: activeExecution.cancelled || abortController.signal.aborted,
                        }));
                        throw streamErr;
                    }
                }

                if (activeExecution.cancelled || abortController.signal.aborted) {
                    sendEvent('status', { message: 'Execution cancelled by user.' });
                    break;
                }

                if (!responseStream) {
                    throw lastStreamError || new Error('Failed to obtain streaming response from model');
                }

                let loopNeedsToolExecution = false;
                const currentFunctionCalls: Array<{ name: string; args?: Record<string, unknown> }> = [];
                const currentFunctionCallParts: Array<{
                    functionCall: { name: string; args?: Record<string, unknown> };
                    thoughtSignature?: string;
                    thought_signature?: string;
                }> = [];
                let currentModelText = '';
                let currentThoughtText = '';
                let latestThoughtSignature: string | undefined = undefined;

                try {
                    for await (const chunk of responseStream) {
                        if (activeExecution.cancelled || abortController.signal.aborted) {
                            break;
                        }
                        if (chunk.usageMetadata) {
                            lastUsageMetadata = chunk.usageMetadata;
                        }

                        const candidate = chunk.candidates?.[0];
                        const rawParts = (candidate?.content?.parts as Array<Record<string, unknown>> | undefined) || [];

                        for (const part of rawParts) {
                            const sig = (part.thoughtSignature as string | undefined) ||
                                        (part.thought_signature as string | undefined) ||
                                        ((part.functionCall as Record<string, unknown> | undefined)?.thoughtSignature as string | undefined) ||
                                        ((part.functionCall as Record<string, unknown> | undefined)?.thought_signature as string | undefined);
                            if (sig) {
                                latestThoughtSignature = sig;
                            }

                            if (part.thought === true && typeof part.text === 'string') {
                                currentThoughtText += part.text;
                                sendEvent('thinking', part.text);
                            }

                            if (part.functionCall && typeof (part.functionCall as { name?: string }).name === 'string') {
                                loopNeedsToolExecution = true;
                                const fc = part.functionCall as { name: string; args?: Record<string, unknown> };
                                currentFunctionCalls.push(fc);

                                const partSig = sig || latestThoughtSignature;
                                const preservedPart = {
                                    functionCall: fc,
                                    ...(partSig ? { thoughtSignature: partSig, thought_signature: partSig } : {})
                                };
                                currentFunctionCallParts.push(preservedPart);
                            }
                        }

                        // Fallback to chunk.functionCalls helper getter if parts array didn't capture it
                        if (chunk.functionCalls && chunk.functionCalls.length > 0) {
                            loopNeedsToolExecution = true;
                            for (const fc of chunk.functionCalls as Array<{ name: string; args?: Record<string, unknown> }>) {
                                const alreadyCaptured = currentFunctionCalls.some(
                                    existing => existing.name === fc.name && JSON.stringify(existing.args) === JSON.stringify(fc.args)
                                );
                                if (!alreadyCaptured) {
                                    currentFunctionCalls.push(fc);
                                    const sig = ((fc as Record<string, unknown>).thoughtSignature as string | undefined) ||
                                                ((fc as Record<string, unknown>).thought_signature as string | undefined) ||
                                                latestThoughtSignature;
                                    const preservedPart = {
                                        functionCall: fc,
                                        ...(sig ? { thoughtSignature: sig, thought_signature: sig } : {})
                                    };
                                    currentFunctionCallParts.push(preservedPart);
                                }
                            }
                        }

                        if (chunk.text) {
                            if (!hasEmittedPublicText) {
                                hasEmittedPublicText = true;
                                const nowMs = monotonicNowMs();
                                const elapsed = Math.max(0, Math.round((nowMs - serviceStartedMs) * 100) / 100);
                                firstTokenMs = elapsed;
                                providerFirstPublicTextMs = elapsed;
                            }
                            currentModelText += chunk.text;
                            sendEvent('text', chunk.text);
                            if (firstPublicSseWriteMs === undefined) {
                                firstPublicSseWriteMs = Math.max(0, Math.round((monotonicNowMs() - serviceStartedMs) * 100) / 100);
                            }
                        }
                    }
                } catch (streamIterErr: unknown) {
                    const iterErrStr = streamIterErr instanceof Error ? streamIterErr.message : String(streamIterErr);
                    const isIncompleteJson = iterErrStr.includes('Incomplete JSON segment at the end');

                    if (isIncompleteJson) {
                        console.warn('[AgentRuntime] Handled trailing SSE stream completion artifact:', sanitizeServerLogEntry(streamIterErr, {
                            correlationId: requestId,
                            stage: 'stream_iteration',
                            category: 'NETWORK_INTERRUPTION',
                            provider: requestedProvider || 'google',
                            model: activeModel,
                            retryAttempt: retryGovernor.usedRetries,
                            elapsedMs: monotonicNowMs() - serviceStartedMs,
                        }));
                        // If model already produced text, thoughts, or function calls, treat stream as successfully completed
                        if (currentModelText.trim().length > 0 || currentThoughtText.trim().length > 0 || currentFunctionCalls.length > 0) {
                            console.log(`[AgentRuntime] Preserving generated output (${currentModelText.length} text chars, ${currentThoughtText.length} thought chars) prior to trailing SSE delimiter artifact.`);
                        } else {
                            // If stream broke before generating anything, provide user-visible message rather than crashing
                            console.warn(`[AgentRuntime] Incomplete JSON encountered before any tokens received.`);
                            currentModelText = 'The AI model stream connection closed unexpectedly before returning tokens. Please retry your prompt or switch to another model.';
                            sendEvent('text', currentModelText);
                        }
                    } else {
                        // Never silently swallow real upstream stream errors as successful completion.
                        // Already-emitted partial text remains visible on the client, and re-throwing
                        // propagates an honest error event instead of a false terminal success (R54.3 / DGA54).
                        console.warn('[AgentRuntime] Stream iteration failed:', sanitizeServerLogEntry(streamIterErr, {
                            correlationId: requestId,
                            stage: 'stream_iteration',
                            category: 'NETWORK_INTERRUPTION',
                            provider: requestedProvider || 'google',
                            model: activeModel,
                            retryAttempt: retryGovernor.usedRetries,
                            elapsedMs: monotonicNowMs() - serviceStartedMs,
                        }));
                        throw streamIterErr;
                    }
                }

                if (loopNeedsToolExecution) {
                    const toolResponseParts: any[] = [];
                    let hitNonRetryableToolFailure = false;
                    for (const fc of currentFunctionCalls) {
                        if (activeExecution.cancelled || abortController.signal.aborted) {
                            sendEvent('status', { message: 'Tool execution cancelled by user.' });
                            break;
                        }
                        appendSystemLog('AGENT_TOOL_CALL', `Agent invoked tool '${fc.name}'`, fc.args);
                        if (request.sessionId) {
                            di.agentSessionService.emitSessionEvent({
                                type: 'tool_activity',
                                sessionId: request.sessionId,
                                workspaceId: request.workspaceId,
                                timestamp: Date.now(),
                                data: {
                                    phase: 'call',
                                    tool: fc.name,
                                    args: fc.args
                                }
                            });
                        }
                        if (execIntegration) {
                            toolInvocationStatus = 'invoked';
                            if (isSideEffectingToolName(fc.name)) {
                                retryGovernor.recordSideEffectingTool(fc.name);
                            }
                            const toolStartedMs = monotonicNowMs();
                            try {
                                const result = await execIntegration.executeTool(fc.name, fc.args, {
                                    executionId,
                                    workspaceId: request.workspaceId,
                                    sessionId: request.sessionId,
                                    userId: request.userId
                                });
                                toolExecutionMs += Math.max(0, Math.round((monotonicNowMs() - toolStartedMs) * 100) / 100);
                                if (
                                    result &&
                                    typeof result === 'object' &&
                                    (result as any).retryable === false &&
                                    ((result as any).code === 'EXECUTION_DISABLED' ||
                                      (result as any).code === 'SANDBOX_CONFIGURATION_INVALID' ||
                                      (result as any).code === 'SANDBOX_PROVIDER_UNSUPPORTED')
                                ) {
                                    hitNonRetryableToolFailure = true;
                                }
                                appendSystemLog('AGENT_TOOL_SUCCESS', `Tool '${fc.name}' completed execution`);
                                sendEvent('system_event', {
                                    type: 'workspace_file_changed',
                                    tool: fc.name,
                                    workspaceId: request.workspaceId,
                                    sessionId: request.sessionId
                                });
                                if (request.sessionId) {
                                    di.agentSessionService.emitSessionEvent({
                                        type: 'tool_activity',
                                        sessionId: request.sessionId,
                                        workspaceId: request.workspaceId,
                                        timestamp: Date.now(),
                                        data: {
                                            phase: 'result',
                                            tool: fc.name,
                                            success: true,
                                            result
                                        }
                                    });
                                }
                                toolResponseParts.push({
                                    functionResponse: {
                                        name: fc.name,
                                        response: typeof result === 'object' && result !== null ? result : { output: String(result) }
                                    }
                                });
                            } catch (err: any) {
                                const errorMessage = err?.message || String(err) || "Tool execution error";
                                if (
                                    isSandboxExecutionError(err) &&
                                    (!err.retryable ||
                                      err.code === 'EXECUTION_DISABLED' ||
                                      err.code === 'SANDBOX_CONFIGURATION_INVALID' ||
                                      err.code === 'SANDBOX_PROVIDER_UNSUPPORTED')
                                ) {
                                    hitNonRetryableToolFailure = true;
                                } else if (
                                    errorMessage.includes('EXECUTION_DISABLED') ||
                                    errorMessage.includes('SANDBOX_CONFIGURATION_INVALID') ||
                                    errorMessage.includes('SANDBOX_PROVIDER_UNSUPPORTED')
                                ) {
                                    hitNonRetryableToolFailure = true;
                                }
                                toolInvocationStatus = 'failed';
                                appendSystemLog('AGENT_TOOL_ERROR', `Tool '${fc.name}' failed: ${errorMessage}`);
                                if (request.sessionId) {
                                    di.agentSessionService.emitSessionEvent({
                                        type: 'tool_activity',
                                        sessionId: request.sessionId,
                                        workspaceId: request.workspaceId,
                                        timestamp: Date.now(),
                                        data: {
                                            phase: 'result',
                                            tool: fc.name,
                                            success: false,
                                            error: errorMessage
                                        }
                                    });
                                }
                                toolResponseParts.push({
                                    functionResponse: {
                                        name: fc.name,
                                        response: { status: "error", error: errorMessage, retryable: !hitNonRetryableToolFailure }
                                    }
                                });
                            }
                        } else {
                            hitNonRetryableToolFailure = true;
                            toolResponseParts.push({
                                functionResponse: {
                                    name: fc.name,
                                    response: { status: "error", error: "Execution pipeline disabled", retryable: false }
                                }
                            });
                        }
                    }

                    // Ensure single model turn combining thoughts, text and function calls with thought signatures intact
                    const modelTurnParts: Array<Record<string, unknown>> = [];
                    if (currentThoughtText) {
                        modelTurnParts.push({
                            thought: true,
                            text: currentThoughtText,
                            ...(latestThoughtSignature ? { thoughtSignature: latestThoughtSignature, thought_signature: latestThoughtSignature } : {})
                        });
                    }
                    if (currentModelText) {
                        accumulatedFinalText = currentModelText;
                        modelTurnParts.push({ text: currentModelText });
                    }
                    for (const fcp of currentFunctionCallParts) {
                        const sig = fcp.thoughtSignature || fcp.thought_signature || latestThoughtSignature;
                        const partObj: Record<string, unknown> = {
                            functionCall: fcp.functionCall
                        };
                        if (sig) {
                            partObj.thoughtSignature = sig;
                            partObj.thought_signature = sig;
                        }
                        modelTurnParts.push(partObj);
                    }

                    if (modelTurnParts.length > 0) {
                        formattedContents.push({
                            role: 'model',
                            parts: modelTurnParts
                        });
                    }
                    if (toolResponseParts.length > 0) {
                        formattedContents.push({
                            role: 'user',
                            parts: toolResponseParts
                        });
                    }
                    if (hitNonRetryableToolFailure) {
                        break;
                    }
                    retryGovernor.recordToolContinuation();
                    toolLoops++;
                } else {
                    if (currentModelText) {
                        accumulatedFinalText = currentModelText;
                        formattedContents.push({
                            role: 'model',
                            parts: [{ text: currentModelText }]
                        });
                    }
                    break;
                }
            }

            // Ensure any concurrent pre-generation persistence completes BEFORE emitting final ack / closing stream
            if (preGenPersistencePromise) {
                await preGenPersistencePromise;
                preGenPersistencePromise = null;
            }

            const totalDurationMs = Math.max(0, Math.round((monotonicNowMs() - serviceStartedMs) * 100) / 100);
            const effectiveProvider = requestedProvider || 'google';
            const timingsMs: GenerationTimingReport = {
                ...(request.serverTimings || {}),
                modelAuthorizationMs,
                classifierMs: request.routingMeta?.classifierDurationMs ?? request.serverTimings?.classifierDurationMs,
                contextAssemblyMs,
                optionalPreGenerationWorkMs,
                providerConnectMs,
                providerDispatchMs,
                providerFirstChunkMs,
                providerFirstPublicTextMs,
                firstPublicSseWriteMs,
                firstTokenMs,
                toolExecutionMs: toolExecutionMs > 0 ? Math.round(toolExecutionMs * 100) / 100 : undefined,
                retryBackoffMs: retryBackoffMs > 0 ? Math.round(retryBackoffMs * 100) / 100 : undefined,
                persistenceMs: persistenceMs > 0 ? Math.round(persistenceMs * 100) / 100 : undefined,
                totalDurationMs,
                totalMs: totalDurationMs,
            };
            const telemetryPayload = {
                ...(lastUsageMetadata || {}),
                requestId,
                model: activeModel,
                isFallback: fallbackOccurred,
                requestedProvider: effectiveProvider,
                requestedModel: originalRequestedModel,
                effectiveProvider,
                effectiveModel: activeModel,
                executionMode: effectiveExecutionMode,
                routingMode: request.routingMeta?.routingMode || request.routingStrategy,
                routingReason: request.routingMeta?.routingReason || 'direct',
                fallbackOccurred,
                ...(fallbackReason ? { fallbackReason } : {}),
                retryCount: totalRetryCount,
                classifierCalled: request.routingMeta?.classifierCalled === true,
                classifierDurationMs: request.routingMeta?.classifierDurationMs || 0,
                toolInvocationStatus,
                terminalOutcome: activeExecution.cancelled ? 'stopped' : 'completed',
                timingsMs,
            };
            sendEvent('metadata', telemetryPayload);

            // Canonical persistence of assistant final message (ONE durable DB record)
            // R7-03: Also check abortController.signal.aborted so a late abort skips overwriting client-stopped text.
            if (request.sessionId && !activeExecution.cancelled && !abortController.signal.aborted) {
                if (!externalSignal?.aborted && !res?.destroyed && !res?.writableEnded) {
                    try {
                        const asstMsgId = request.assistantMessageId || `asst-${executionId}`;
                        const isAgent = (request.interactionType === 'AGENT') || Boolean(request.workspaceId);
                        const targetInteractionType = (request.interactionType === 'AGENT' || request.interactionType === 'CHAT')
                            ? request.interactionType
                            : (isAgent ? 'AGENT' : 'CHAT');
                        const targetResponseCode = targetInteractionType === 'AGENT' ? 'AGENT_FINAL' : 'CHAT_FINAL';

                        const pStart = monotonicNowMs();
                        const assistantMetaAttachments = encodeMessageMetaIntoAttachments([], {
                            ...(request.generationId ? { generationId: request.generationId } : {}),
                            generationPhase: 'done',
                            ...(request.retryOfMessageId ? { retryOfMessageId: request.retryOfMessageId } : {}),
                            ...(request.retryAttemptAt ? { retryAttemptAt: request.retryAttemptAt } : {}),
                        });
                        const savedOutcome = await persistMessageWithOutcome(di.conversationMessageService, {
                            id: asstMsgId,
                            sessionId: request.sessionId,
                            userId: request.userId,
                            role: 'model',
                            messageRole: 'ASSISTANT',
                            interactionType: targetInteractionType,
                            messageKind: targetInteractionType === 'AGENT' ? 'AGENT_RESPONSE' : 'CHAT_RESPONSE',
                            responseCode: targetResponseCode,
                            surface: request.surface || targetInteractionType,
                            content: accumulatedFinalText,
                            modelUsed: activeModel,
                            attachments: assistantMetaAttachments,
                            executionId: executionId,
                            planId: request.codingContext?.planContext?.planId,
                            parentMessageId: request.userMessageId || `user-${executionId}`,
                            preventDuplicateChatFinalForParent: targetInteractionType === 'CHAT' && targetResponseCode === 'CHAT_FINAL',
                            ...(request.retryOfMessageId ? { retryOfMessageId: request.retryOfMessageId } : {}),
                            ...(request.retryAttemptAt ? { retryAttemptAt: request.retryAttemptAt } : {}),
                        });
                        persistenceMs += Math.max(0, Math.round((monotonicNowMs() - pStart) * 100) / 100);
                        if (shouldEmitMessageSavedAck({
                            outcome: savedOutcome,
                            expectedMessageId: asstMsgId,
                            cancelled: activeExecution.cancelled,
                            internalAborted: abortController.signal.aborted,
                            externalAborted: Boolean(externalSignal?.aborted),
                            resDestroyed: Boolean(res?.destroyed),
                            resWritableEnded: Boolean(res?.writableEnded),
                        })) {
                            sendEvent('message_saved', savedOutcome.message);
                        } else if (!savedOutcome.persistedDurably || savedOutcome.status !== 'persisted_db' || savedOutcome.message?.id !== asstMsgId) {
                            console.warn('[AgentIntegrationService] Suppressed message_saved ACK for non-durable assistant persistence:', {
                                ...buildSafePersistenceDiagnostic({
                                    event: 'message_saved_ack_suppressed',
                                    operation: 'save_message',
                                    failureCategory: sanitizePersistenceErrorCode(savedOutcome.errorMessage, savedOutcome.status),
                                }),
                                correlationId: requestId,
                                stage: 'assistant_message_persist_ack_suppressed',
                                category: savedOutcome.status,
                                provider: effectiveProvider,
                                model: activeModel,
                            });
                        }
                    } catch (saveErr) {
                        console.warn('[AgentIntegrationService] Assistant message persistence notice:', {
                            ...buildSafePersistenceDiagnostic({
                                event: 'db_message_persist_failed',
                                operation: 'save_message',
                                failureCategory: classifyPersistenceFailure(saveErr),
                                err: saveErr,
                            }),
                            correlationId: requestId,
                            stage: 'assistant_message_persist',
                            provider: effectiveProvider,
                            model: activeModel,
                        });
                    }
                }
            }

            if (request.sessionId && !activeExecution.cancelled && !abortController.signal.aborted && !externalSignal?.aborted) {
                try {
                    await di.agentSessionService.setStatus(request.sessionId, 'IDLE', request.userId);
                } catch (statusErr) {
                    console.warn('[AgentIntegrationService] Failed to set IDLE status:', sanitizeServerLogEntry(statusErr, {
                        correlationId: requestId,
                        stage: 'session_status_idle',
                        provider: effectiveProvider,
                        model: activeModel,
                    }));
                }
            }

            AgentAdapter.handleAgentResponse(res, { type: 'end', data: {} });
        } catch (e: any) {
            executionFailed = true;
            if (preGenPersistencePromise) {
                await preGenPersistencePromise.catch(() => {});
                preGenPersistencePromise = null;
            }
            const errStr = e?.message || String(e) || '';
            const isIncompleteJson = errStr.includes('Incomplete JSON segment at the end');
            const classified = classifyProviderError(e, {
                source: 'chat',
                model: activeModel,
                provider: requestedProvider || 'google',
                aborted: activeExecution.cancelled || abortController.signal.aborted,
            });
            const errTerminalOutcome = activeExecution.cancelled ? 'stopped' : classified.category === 'PROVIDER_TIMEOUT' ? 'timed_out' : 'failed';
            const totalErrMs = Math.max(0, Math.round((monotonicNowMs() - serviceStartedMs) * 100) / 100);
            if (isIncompleteJson) {
                console.warn('[AgentRuntime] Handled stream completion error gracefully:', sanitizeServerLogEntry(e, {
                    correlationId: requestId,
                    stage: 'handle_request',
                    category: classified.category,
                    provider: requestedProvider || 'google',
                    model: activeModel,
                    httpStatus: classified.httpStatus,
                    retryAttempt: retryGovernor.usedRetries,
                    elapsedMs: totalErrMs,
                    cancelled: activeExecution.cancelled,
                    terminalOutcome: errTerminalOutcome,
                }));
            } else {
                console.error('[AgentRuntime ERROR]:', sanitizeServerLogEntry(e, {
                    correlationId: requestId,
                    stage: 'handle_request',
                    category: classified.category,
                    provider: requestedProvider || 'google',
                    model: activeModel,
                    httpStatus: classified.httpStatus,
                    retryAttempt: retryGovernor.usedRetries,
                    elapsedMs: totalErrMs,
                    cancelled: activeExecution.cancelled,
                    terminalOutcome: errTerminalOutcome,
                }));
            }
            if (!activeExecution.cancelled) {
                const errObj = e instanceof Error ? e : new Error(classified.userMessage);
                await runtime.failExecution(executionId, errObj).catch(() => {});
            }
            if (request.sessionId && !activeExecution.cancelled) {
                try {
                    await di.agentSessionService.setStatus(request.sessionId, 'ERROR', request.userId);
                } catch (statusErr) {
                    console.warn('[AgentIntegrationService] Failed to set ERROR status:', sanitizeServerLogEntry(statusErr, {
                        correlationId: requestId,
                        stage: 'session_status_error',
                        provider: requestedProvider || 'google',
                        model: activeModel,
                    }));
                }
            }
            const diag = formatAgentError(e);
            const friendlyError =
                e instanceof UnsupportedProviderError ||
                e?.code === 'UNSUPPORTED_PROVIDER' ||
                e?.code === 'MODEL_PROVIDER_MISMATCH' ||
                e?.code === 'INVALID_API_KEY'
                    ? (e.message || diag.message)
                    : isIncompleteJson
                    ? 'The model streaming connection closed prematurely or encountered a network drop. Please retry your request.'
                    : classified.userMessage || diag.message || 'An unexpected error occurred in backend chat pipeline.';

            // Emit truthful metadata even on error (never mark completed/success after failure)
            sendEvent('metadata', {
                requestId,
                model: activeModel,
                isFallback: fallbackOccurred,
                requestedProvider: requestedProvider || 'google',
                requestedModel: request.rawModel || request.model || DEFAULT_CHAT_MODEL,
                effectiveProvider: requestedProvider || 'google',
                effectiveModel: activeModel,
                executionMode: effectiveExecutionMode,
                routingMode: request.routingMeta?.routingMode || request.routingStrategy,
                routingReason: request.routingMeta?.routingReason || 'direct',
                fallbackOccurred,
                ...(fallbackReason ? { fallbackReason } : {}),
                retryCount: totalRetryCount,
                classifierCalled: request.routingMeta?.classifierCalled === true,
                classifierDurationMs: request.routingMeta?.classifierDurationMs || 0,
                toolInvocationStatus,
                errorCategory: classified.category,
                invalidatesCredential: classified.invalidatesCredential,
                terminalOutcome: errTerminalOutcome,
                timingsMs: {
                    ...(request.serverTimings || {}),
                    modelAuthorizationMs,
                    classifierMs: request.routingMeta?.classifierDurationMs ?? request.serverTimings?.classifierDurationMs,
                    contextAssemblyMs,
                    optionalPreGenerationWorkMs,
                    providerConnectMs,
                    providerDispatchMs,
                    providerFirstChunkMs,
                    providerFirstPublicTextMs,
                    firstPublicSseWriteMs,
                    firstTokenMs,
                    toolExecutionMs: toolExecutionMs > 0 ? Math.round(toolExecutionMs * 100) / 100 : undefined,
                    retryBackoffMs: retryBackoffMs > 0 ? Math.round(retryBackoffMs * 100) / 100 : undefined,
                    persistenceMs: persistenceMs > 0 ? Math.round(persistenceMs * 100) / 100 : undefined,
                    totalDurationMs: totalErrMs,
                    totalMs: totalErrMs,
                },
            });

            // Canonical persistence of error assistant message
            if (
                request.sessionId &&
                !activeExecution.cancelled &&
                !abortController.signal.aborted &&
                !externalSignal?.aborted &&
                !res?.destroyed &&
                !res?.writableEnded
            ) {
                try {
                    const asstMsgId = request.assistantMessageId || `asst-${executionId}`;
                    const isAgent = (request.interactionType === 'AGENT') || Boolean(request.workspaceId);
                    const targetInteractionType = (request.interactionType === 'AGENT' || request.interactionType === 'CHAT')
                        ? request.interactionType
                        : (isAgent ? 'AGENT' : 'CHAT');
                    const targetResponseCode = targetInteractionType === 'AGENT' ? 'AGENT_ERROR' : 'CHAT_ERROR';

                    const savedErrorOutcome = await persistMessageWithOutcome(di.conversationMessageService, {
                        id: asstMsgId,
                        sessionId: request.sessionId,
                        userId: request.userId,
                        role: 'model',
                        messageRole: 'ASSISTANT',
                        interactionType: targetInteractionType,
                        messageKind: 'ERROR',
                        responseCode: targetResponseCode,
                        surface: request.surface || targetInteractionType,
                        content: friendlyError,
                        modelUsed: activeModel,
                        executionId: executionId,
                        planId: request.codingContext?.planContext?.planId,
                        parentMessageId: request.userMessageId || `user-${executionId}`
                    });
                    if (shouldEmitMessageSavedAck({
                        outcome: savedErrorOutcome,
                        expectedMessageId: asstMsgId,
                        cancelled: activeExecution.cancelled,
                        internalAborted: abortController.signal.aborted,
                        externalAborted: Boolean(externalSignal?.aborted),
                        resDestroyed: Boolean(res?.destroyed),
                        resWritableEnded: Boolean(res?.writableEnded),
                    })) {
                        sendEvent('message_saved', savedErrorOutcome.message);
                    } else if (!savedErrorOutcome.persistedDurably || savedErrorOutcome.status !== 'persisted_db' || savedErrorOutcome.message?.id !== asstMsgId) {
                        console.warn('[AgentIntegrationService] Suppressed message_saved ACK for non-durable error persistence:', {
                            ...buildSafePersistenceDiagnostic({
                                event: 'message_saved_ack_suppressed',
                                operation: 'save_message',
                                failureCategory: sanitizePersistenceErrorCode(savedErrorOutcome.errorMessage, savedErrorOutcome.status),
                            }),
                            correlationId: requestId,
                            stage: 'error_message_persist_ack_suppressed',
                            category: savedErrorOutcome.status,
                            provider: requestedProvider || 'google',
                            model: activeModel,
                        });
                    }
                } catch (saveErr) {
                    console.warn('[AgentIntegrationService] Error message persistence notice:', {
                        ...buildSafePersistenceDiagnostic({
                            event: 'db_message_persist_failed',
                            operation: 'save_message',
                            failureCategory: classifyPersistenceFailure(saveErr),
                            err: saveErr,
                        }),
                        correlationId: requestId,
                        stage: 'error_message_persist',
                        provider: requestedProvider || 'google',
                        model: activeModel,
                    });
                }
            }

            sendEvent('error', friendlyError);
            AgentAdapter.handleAgentResponse(res, { type: 'end', data: {} });
        } finally {
            if (preGenPersistencePromise) {
                await preGenPersistencePromise.catch(() => {});
                preGenPersistencePromise = null;
            }
            if (externalSignal) {
                externalSignal.removeEventListener('abort', onExternalAbort);
            }
            AgentIntegrationService.activeExecutions.delete(executionId);
            if (!activeExecution.cancelled && !executionFailed) {
                await runtime.completeExecution(executionId).catch(() => {});
            }
            if (res && !res.writableEnded && !res.destroyed) {
                res.end();
            }
        }
    }
}
