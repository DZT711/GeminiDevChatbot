import { useEffect, useState } from 'react';

export type ActionCategory = 'Research/Retrieval' | 'Learning' | 'Analysis' | 'Task Execution' | 'Network' | 'System';
export type ActionKind = 'lifecycle' | 'routing' | 'status' | 'tool';

export interface ModelAction {
  id: string;
  timestamp: number;
  category: ActionCategory;
  kind?: ActionKind;
  description: string;
  metadata?: Record<string, any>;
  status?: 'pending' | 'active' | 'completed' | 'failed';
  outputPayload?: any;
  durationMs?: number;
}

export interface ToolActivitySummary {
  toolActions: ModelAction[];
  lifecycleActions: ModelAction[];
  routingActions: ModelAction[];
  statusActions: ModelAction[];
  executedToolCount: number;
  activeToolCount: number;
  failedToolCount: number;
}

const EXPLICIT_TOOL_PREFIX_RE = /^(invoking neural tool:|tool:\s*|executing tool:)/i;
const KNOWN_NON_TOOL_DESC_RE =
  /^(initializing neural generation|retrying neural generation|response routed:|authorized external google search access requested|preparing stream|request dispatched|streaming response|generation completed|generation stopped|generation failed)/i;

/**
 * Classifies a transparency log entry truthfully so routing/init/status logs
 * and available tool declarations are NEVER counted as executed tools (R6-05).
 */
export function classifyActionKind(action: ModelAction): ActionKind {
  if (action.kind === 'tool' || action.kind === 'routing' || action.kind === 'status' || action.kind === 'lifecycle') {
    return action.kind;
  }
  const desc = String(action.description || '').trim();
  if (KNOWN_NON_TOOL_DESC_RE.test(desc)) {
    if (/^response routed:/i.test(desc)) return 'routing';
    if (/^(initializing|retrying|request dispatched|streaming response|generation )/i.test(desc)) return 'lifecycle';
    return 'status';
  }
  if (EXPLICIT_TOOL_PREFIX_RE.test(desc) || action.metadata?.isToolExecution === true) {
    return 'tool';
  }
  if (action.category === 'Network') return 'routing';
  if (action.category === 'System') return 'status';
  if (action.category === 'Analysis') return 'lifecycle';
  if (action.category === 'Task Execution') return 'tool';
  return 'status';
}

export function summarizeToolActivity(actions: ModelAction[]): ToolActivitySummary {
  const toolActions: ModelAction[] = [];
  const lifecycleActions: ModelAction[] = [];
  const routingActions: ModelAction[] = [];
  const statusActions: ModelAction[] = [];
  let activeToolCount = 0;
  let failedToolCount = 0;

  for (const action of actions || []) {
    if (!action) continue;
    const kind = classifyActionKind(action);
    if (kind === 'tool') {
      toolActions.push(action);
      if (action.status === 'active' || action.status === 'pending') activeToolCount++;
      if (action.status === 'failed') failedToolCount++;
    } else if (kind === 'routing') {
      routingActions.push(action);
    } else if (kind === 'lifecycle') {
      lifecycleActions.push(action);
    } else {
      statusActions.push(action);
    }
  }

  return {
    toolActions,
    lifecycleActions,
    routingActions,
    statusActions,
    executedToolCount: toolActions.length,
    activeToolCount,
    failedToolCount,
  };
}

type Listener = (actions: ModelAction[]) => void;

class TransparencyLogger {
  private actions: ModelAction[] = [];
  private listeners: Set<Listener> = new Set();

  public readonly authorizedDomains = [
    { domain: '*.google.com', purpose: 'Search Grounding & Indexing' },
    { domain: 'api.github.com', purpose: 'Repository Analysis' },
    { domain: 'cdnjs.com', purpose: 'Library Retrieval' }
  ];

  public log(
    category: ActionCategory,
    description: string,
    metadata?: Record<string, any>,
    status: ModelAction['status'] = 'completed',
    kind?: ActionKind,
  ): string {
    const action: ModelAction = {
      id: Math.random().toString(36).substring(2, 11),
      timestamp: Date.now(),
      category,
      kind,
      description,
      metadata,
      status
    };

    this.actions = [action, ...this.actions].slice(0, 150); // retain last 150
    this.listeners.forEach(l => l(this.actions));
    return action.id;
  }

  public updateAction(
    id: string,
    updates: Partial<Pick<ModelAction, 'status' | 'outputPayload' | 'durationMs' | 'metadata' | 'description' | 'kind'>>,
  ) {
    const index = this.actions.findIndex(a => a.id === id);
    if (index === -1) return;
    const current = this.actions[index];
    const currentIsTerminal = current.status === 'completed' || current.status === 'failed';
    const nextUpdates = { ...updates };

    // R4-11: Terminal states are idempotent and irreversible. Never allow a failed action
    // to be overwritten as completed (or vice versa) in a finally block.
    if (currentIsTerminal && nextUpdates.status && nextUpdates.status !== current.status) {
      delete nextUpdates.status;
      if (Object.keys(nextUpdates).length === 0) {
        return;
      }
    }

    if (
      !currentIsTerminal &&
      (nextUpdates.status === 'completed' || nextUpdates.status === 'failed')
    ) {
      nextUpdates.durationMs = nextUpdates.durationMs || (Date.now() - current.timestamp);
    }

    this.actions[index] = { ...current, ...nextUpdates };
    // create a new array ref to trigger react renders
    this.actions = [...this.actions];
    this.listeners.forEach(l => l(this.actions));
  }

  public getActions() {
    return this.actions;
  }

  public subscribe(listener: Listener) {
    this.listeners.add(listener);
    listener(this.actions);
    return () => { this.listeners.delete(listener); };
  }

  public clear() {
    this.actions = [];
    this.listeners.forEach(l => l(this.actions));
  }
}

export const transparencyLogger = new TransparencyLogger();

export const useTransparencyLog = () => {
  const [actions, setActions] = useState<ModelAction[]>(transparencyLogger.getActions());

  useEffect(() => {
    return transparencyLogger.subscribe(setActions);
  }, []);

  return actions;
};

// ─── Thinking Store ────────────────────────────────────────────────────────────

interface ThinkingState { text: string; isThinking: boolean; }
type ThinkingListener = (state: ThinkingState) => void;

class ThinkingStore {
  private state: ThinkingState = { text: '', isThinking: false };
  private listeners: Set<ThinkingListener> = new Set();
  private emit() { this.listeners.forEach(l => l({ ...this.state })); }
  append(chunk: string) { this.state = { text: this.state.text + chunk, isThinking: true }; this.emit(); }
  finish() { this.state = { ...this.state, isThinking: false }; this.emit(); }
  reset() { this.state = { text: '', isThinking: false }; this.emit(); }
  get(): ThinkingState { return { ...this.state }; }
  subscribe(listener: ThinkingListener) {
    this.listeners.add(listener);
    listener({ ...this.state });
    return () => { this.listeners.delete(listener); };
  }
}

export const thinkingStore = new ThinkingStore();

export const useThinkingStore = (): ThinkingState => {
  const [state, setState] = useState<ThinkingState>(thinkingStore.get());
  useEffect(() => thinkingStore.subscribe(setState), []);
  return state;
};
