import { useEffect, useState } from 'react';

export type ActionCategory = 'Research/Retrieval' | 'Learning' | 'Analysis' | 'Task Execution' | 'Network' | 'System';

export interface ModelAction {
  id: string;
  timestamp: number;
  category: ActionCategory;
  description: string;
  metadata?: Record<string, any>;
  status?: 'pending' | 'active' | 'completed' | 'failed';
  outputPayload?: any;
  durationMs?: number;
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

  public log(category: ActionCategory, description: string, metadata?: Record<string, any>, status: ModelAction['status'] = 'completed'): string {
    const action: ModelAction = {
      id: Math.random().toString(36).substring(2, 11),
      timestamp: Date.now(),
      category,
      description,
      metadata,
      status
    };

    this.actions = [action, ...this.actions].slice(0, 150); // retain last 150
    this.listeners.forEach(l => l(this.actions));
    return action.id;
  }

  public updateAction(id: string, updates: Partial<Pick<ModelAction, 'status' | 'outputPayload' | 'durationMs' | 'metadata' | 'description'>>) {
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