import { InteractivePlanContext } from '../../../agent/context/InteractivePlanContext.js';
import { type ExecutionMode, type GenerationTimingReport } from '../../../shared/executionModes.js';

export enum AgentExecutionMode {
    DIRECT_CHAT = 'DIRECT_CHAT',
    USE_RAG = 'USE_RAG',
    USE_SANDBOX = 'USE_SANDBOX'
}

export interface CodingRequestContext {
    sessionId?: string;
    workspaceId?: string;
    currentFile?: string;
    openFiles?: string[];
    selectedCode?: string;
    selection?: {
        startLine?: number;
        endLine?: number;
        text?: string;
    } | string;
    workspaceState?: Record<string, unknown>;
    planContext?: InteractivePlanContext;
}

export interface AgentRoutingMeta {
    routingMode: string;
    routingReason: string;
    classifierCalled: boolean;
    classifierDurationMs: number;
    hasExplicitToolCue?: boolean;
}

export interface AgentRequest {
    prompt: string;
    cleanPrompt: string;
    history: any[];
    model: string;
    rawModel?: string;
    activeSkillIds: string[];
    useSearch: boolean;
    thinkingLevel: number;
    provider: string;
    keyId?: string;
    userId: string;
    apiKey: string;
    customBaseUrl?: string;
    customInstructions?: string;
    routingStrategy: AgentExecutionMode;
    executionMode?: ExecutionMode;
    allowFallback?: boolean;
    costPolicy?: string;
    strictFreeOnly?: boolean;
    routingMeta?: AgentRoutingMeta;
    serverTimings?: GenerationTimingReport;
    requestId?: string;
    sessionId?: string;
    workspaceId?: string;
    codingContext?: CodingRequestContext;
    interactionType?: 'CHAT' | 'AGENT';
    surface?: 'CHAT' | 'AGENT' | 'TERMINAL' | 'PLANNING';
    userMessageId?: string;
    assistantMessageId?: string;
    parentMessageId?: string;
    generationId?: string;
    retryOfMessageId?: string;
    retryAttemptAt?: number;
}

export interface AgentResponse {
    type: 'event' | 'chunk' | 'status' | 'error' | 'end' | 'routing' | 'text' | 'metadata' | 'system_event' | 'model_switch' | 'thinking' | 'thinking_done' | 'message_saved';
    data: any;
}
