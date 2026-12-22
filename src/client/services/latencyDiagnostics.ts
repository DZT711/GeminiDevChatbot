/**
 * Client-side monotonic latency observability tracker & privacy-safe diagnostics store (R5-06).
 *
 * Uses `performance.now()` monotonic clock (fallback: Date.now() only if unavailable).
 * Never stores prompts, secrets, raw error bodies, or provider payloads.
 * Strictly distinguishes:
 * - headers received
 * - first SSE event (including status/thinking/routing/heartbeat)
 * - first public assistant text
 * - first visible paint (via requestAnimationFrame)
 * - total visible response completion
 * - persistence acknowledgment
 * - cancellation latency
 */

import {
  type ChatDiagnosticsSnapshot,
  type ClientLatencyMetrics,
  type ExecutionMode,
  type ProviderErrorCategory,
  type ServerLatencyMetrics,
  type TerminalGenerationOutcome,
} from '../../shared/executionModes';

function monotonicNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(value * 100) / 100);
}

export class ClientLatencyTracker {
  private requestId: string;
  private submitMs: number;
  private dispatchMs?: number;
  private headersMs?: number;
  private firstSseEventMs?: number;
  private firstPublicTextMs?: number;
  private firstPaintMs?: number;
  private completeMs?: number;
  private persistenceAckStartMs?: number;
  private persistenceAckDoneMs?: number;
  private cancelRequestedMs?: number;
  private cancelObservedMs?: number;

  private requestedProvider?: string;
  private requestedModel?: string;
  private effectiveProvider?: string;
  private effectiveModel?: string;
  private executionMode?: ExecutionMode;
  private routingReason?: string;
  private retryCount?: number;
  private fallbackOccurred?: boolean;
  private fallbackReason?: string;
  private terminalOutcome?: TerminalGenerationOutcome;
  private errorCategory?: ProviderErrorCategory;
  private serverMetrics?: ServerLatencyMetrics;

  constructor(requestId = `cli_${Math.random().toString(36).slice(2, 10)}`) {
    this.requestId = requestId;
    this.submitMs = monotonicNow();
  }

  public getRequestId(): string {
    return this.requestId;
  }

  public setRequestId(id: unknown): void {
    if (typeof id === 'string' && id.trim() && /^[A-Za-z0-9._:-]{3,96}$/.test(id.trim())) {
      this.requestId = id.trim();
    }
  }

  public markDispatch(): void {
    if (this.dispatchMs === undefined) {
      this.dispatchMs = monotonicNow();
    }
  }

  public markHeaders(): void {
    if (this.headersMs === undefined) {
      this.headersMs = monotonicNow();
    }
  }

  public markFirstSseEvent(): void {
    if (this.firstSseEventMs === undefined) {
      this.firstSseEventMs = monotonicNow();
    }
  }

  /**
   * Call ONLY when real visible assistant text (`type: 'text'`) arrives.
   * Status, thinking, heartbeat, routing, and metadata events MUST NOT call this.
   */
  public markFirstPublicText(): void {
    if (this.firstPublicTextMs === undefined) {
      this.firstPublicTextMs = monotonicNow();
      // Schedule next animation frame to measure paint delta when available in browser
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (this.firstPaintMs === undefined) {
            this.firstPaintMs = monotonicNow();
          }
        });
      }
    }
  }

  public markFirstPaintDirect(): void {
    if (this.firstPaintMs === undefined && this.firstPublicTextMs !== undefined) {
      this.firstPaintMs = monotonicNow();
    }
  }

  public markComplete(outcome: TerminalGenerationOutcome = 'completed'): void {
    if (this.completeMs === undefined) {
      this.completeMs = monotonicNow();
    }
    this.terminalOutcome = outcome;
  }

  public markPersistenceStart(): void {
    if (this.persistenceAckStartMs === undefined) {
      this.persistenceAckStartMs = monotonicNow();
    }
  }

  public markPersistenceAck(): void {
    if (this.persistenceAckDoneMs === undefined) {
      this.persistenceAckDoneMs = monotonicNow();
    }
  }

  public markCancelRequested(): void {
    if (this.cancelRequestedMs === undefined) {
      this.cancelRequestedMs = monotonicNow();
    }
  }

  public markCancelObserved(): void {
    if (this.cancelObservedMs === undefined) {
      this.cancelObservedMs = monotonicNow();
    }
    this.terminalOutcome = 'stopped';
  }

  public recordRouting(data: any): void {
    if (!data || typeof data !== 'object') return;
    if (data.requestId) this.setRequestId(data.requestId);
    if (typeof data.routingReason === 'string') this.routingReason = data.routingReason;
    if (typeof data.executionMode === 'string') this.executionMode = data.executionMode as ExecutionMode;
  }

  public recordMetadata(data: any): void {
    if (!data || typeof data !== 'object') return;
    if (data.requestId) this.setRequestId(data.requestId);
    if (typeof data.requestedProvider === 'string') this.requestedProvider = data.requestedProvider;
    if (typeof data.requestedModel === 'string') this.requestedModel = data.requestedModel;
    if (typeof data.effectiveProvider === 'string') this.effectiveProvider = data.effectiveProvider;
    if (typeof data.effectiveModel === 'string') this.effectiveModel = data.effectiveModel;
    if (typeof data.executionMode === 'string') this.executionMode = data.executionMode as ExecutionMode;
    if (typeof data.routingReason === 'string') this.routingReason = data.routingReason;
    if (typeof data.retryCount === 'number' && Number.isFinite(data.retryCount)) this.retryCount = data.retryCount;
    if (typeof data.fallbackOccurred === 'boolean') this.fallbackOccurred = data.fallbackOccurred;
    if (typeof data.fallbackReason === 'string') this.fallbackReason = data.fallbackReason;
    if (typeof data.terminalOutcome === 'string') this.terminalOutcome = data.terminalOutcome as TerminalGenerationOutcome;
    if (typeof data.errorCategory === 'string') this.errorCategory = data.errorCategory as ProviderErrorCategory;

    const t = data.timingsMs;
    if (t && typeof t === 'object') {
      const pick = (v: unknown): number | undefined =>
        typeof v === 'number' && Number.isFinite(v) && v >= 0 ? roundMs(v) : undefined;
      this.serverMetrics = {
        authMs: pick(t.authMs),
        credentialLookupMs: pick(t.credentialLookupMs),
        credentialDecryptMs: pick(t.credentialDecryptMs),
        modelAuthorizationMs: pick(t.modelAuthorizationMs),
        routingMs: pick(t.routingMs),
        classifierMs: pick(t.classifierMs ?? t.classifierDurationMs),
        contextAssemblyMs: pick(t.contextAssemblyMs),
        optionalPreGenerationWorkMs: pick(t.optionalPreGenerationWorkMs),
        providerDispatchMs: pick(t.providerDispatchMs),
        providerFirstChunkMs: pick(t.providerFirstChunkMs ?? t.providerConnectMs),
        providerFirstPublicTextMs: pick(t.providerFirstPublicTextMs ?? t.firstTokenMs),
        firstPublicSseWriteMs: pick(t.firstPublicSseWriteMs),
        toolExecutionMs: pick(t.toolExecutionMs),
        retryBackoffMs: pick(t.retryBackoffMs),
        persistenceMs: pick(t.persistenceMs),
        totalMs: pick(t.totalMs ?? t.totalDurationMs),
      };
    }
  }

  public buildClientMetrics(): ClientLatencyMetrics {
    const dispatchRef = this.dispatchMs ?? this.submitMs;
    return {
      submitToDispatchMs: this.dispatchMs !== undefined ? roundMs(this.dispatchMs - this.submitMs) : undefined,
      dispatchToHeadersMs: this.headersMs !== undefined ? roundMs(this.headersMs - dispatchRef) : undefined,
      dispatchToFirstSseEventMs: this.firstSseEventMs !== undefined ? roundMs(this.firstSseEventMs - dispatchRef) : undefined,
      dispatchToFirstPublicTextMs: this.firstPublicTextMs !== undefined ? roundMs(this.firstPublicTextMs - dispatchRef) : undefined,
      firstPublicTextToPaintMs:
        this.firstPaintMs !== undefined && this.firstPublicTextMs !== undefined
          ? roundMs(this.firstPaintMs - this.firstPublicTextMs)
          : undefined,
      totalVisibleResponseMs: this.completeMs !== undefined ? roundMs(this.completeMs - this.submitMs) : undefined,
      persistenceAckMs:
        this.persistenceAckDoneMs !== undefined && this.persistenceAckStartMs !== undefined
          ? roundMs(this.persistenceAckDoneMs - this.persistenceAckStartMs)
          : this.persistenceAckDoneMs !== undefined
            ? roundMs(this.persistenceAckDoneMs - dispatchRef)
            : undefined,
      cancellationLatencyMs:
        this.cancelObservedMs !== undefined && this.cancelRequestedMs !== undefined
          ? roundMs(this.cancelObservedMs - this.cancelRequestedMs)
          : undefined,
    };
  }

  public getSnapshot(): ChatDiagnosticsSnapshot {
    return {
      requestId: this.requestId,
      requestedProvider: this.requestedProvider,
      requestedModel: this.requestedModel,
      effectiveProvider: this.effectiveProvider,
      effectiveModel: this.effectiveModel,
      executionMode: this.executionMode,
      routingReason: this.routingReason,
      retryCount: this.retryCount,
      fallbackOccurred: this.fallbackOccurred,
      fallbackReason: this.fallbackReason,
      terminalOutcome: this.terminalOutcome,
      errorCategory: this.errorCategory,
      serverMetrics: this.serverMetrics,
      clientMetrics: this.buildClientMetrics(),
      recordedAtMs: Date.now(),
    };
  }
}

const MAX_DIAGNOSTICS_HISTORY = 10;
let diagnosticsHistory: ChatDiagnosticsSnapshot[] = [];
const listeners = new Set<(snapshot: ChatDiagnosticsSnapshot | null) => void>();

export function recordChatDiagnostics(snapshot: ChatDiagnosticsSnapshot): void {
  const existingIdx = diagnosticsHistory.findIndex((s) => s.requestId === snapshot.requestId);
  if (existingIdx >= 0) {
    diagnosticsHistory[existingIdx] = snapshot;
  } else {
    diagnosticsHistory = [snapshot, ...diagnosticsHistory].slice(0, MAX_DIAGNOSTICS_HISTORY);
  }
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // Never break runtime on diagnostics subscriber error
    }
  }
}

export function getLatestChatDiagnostics(): ChatDiagnosticsSnapshot | null {
  return diagnosticsHistory[0] ?? null;
}

export function getChatDiagnosticsHistory(): readonly ChatDiagnosticsSnapshot[] {
  return diagnosticsHistory;
}

export function clearChatDiagnostics(): void {
  diagnosticsHistory = [];
  for (const listener of listeners) {
    try {
      listener(null);
    } catch {
      // Ignore
    }
  }
}

export function subscribeChatDiagnostics(listener: (snapshot: ChatDiagnosticsSnapshot | null) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
