/**
 * Core type definitions for the Shared Agent Session (M06-01).
 * Completely provider-agnostic, vendor-neutral, and UI-independent.
 */

export type AgentSessionStatus = 'IDLE' | 'BUSY' | 'PAUSED' | 'TERMINATED' | 'ERROR';

export type AgentActivityType =
  | 'thinking'
  | 'tool'
  | 'terminal'
  | 'file'
  | 'search'
  | 'lifecycle';

export interface AgentActivityRecord {
  id: string;
  sessionId: string;
  timestamp: number;
  type: AgentActivityType;
  summary: string;
  details?: string;
  status: 'pending' | 'success' | 'error';
  thoughtDurationSeconds?: number;
  executionId?: string;
  toolCallId?: string;
  planId?: string;
  toolName?: string;
  filePath?: string;
  command?: string;
}

export type AgentExecutionStatus = 'running' | 'success' | 'error' | 'aborted' | 'timeout';

export interface AgentExecutionRecord {
  executionId: string;
  sessionId: string;
  workspaceId?: string;
  command: string;
  cwd?: string;
  stdout: string;
  stderr: string;
  exitCode?: number;
  status: AgentExecutionStatus;
  durationMs?: number;
  startedAt: number;
  completedAt?: number;
  timestamp: number;
}

export interface ModelProviderRef {
  modelId: string;
  provider?: string;
  displayName?: string;
}

export interface AgentSessionMetadata {
  title?: string;
  summary?: string;
  tags?: string[];
  userId?: string;
  customInstructions?: string;
  activities?: AgentActivityRecord[];
  executions?: AgentExecutionRecord[];
  [key: string]: unknown;
}

export interface AgentSessionContext {
  sessionId: string;
  status: AgentSessionStatus;
  workspaceId?: string;
  executionId?: string;
  goalId?: string;
  planId?: string;
  activeModel?: ModelProviderRef;
  metadata: AgentSessionMetadata;
  createdAt: number;
  updatedAt: number;
  lastActivityAt: number;
}

export interface AgentSessionInitOptions {
  sessionId: string;
  userId?: string;
  workspaceId?: string;
  executionId?: string;
  goalId?: string;
  planId?: string;
  activeModel?: ModelProviderRef;
  metadata?: AgentSessionMetadata;
  initialStatus?: AgentSessionStatus;
}
