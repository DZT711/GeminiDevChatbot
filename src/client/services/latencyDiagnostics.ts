/**
 * Client-side monotonic latency observability tracker & privacy-safe diagnostics store (R5-06 / R6-04).
 *
 * Uses `performance.now()` monotonic clock (fallback: Date.now() only if unavailable).
 * Never stores prompts, secrets, raw error bodies, or provider payloads.
 * Strictly distinguishes:
 * - submitStarted (user submit)
 * - requestDispatched (fetch invoked)
 * - responseHeadersReceived
 * - firstSseEventReceived (including status/thinking/routing)
 * - firstPublicTextReceived (`type: 'text'` non-empty payload ONLY)
 * - firstMatchingAssistantDomCommit (React effect commit for the exact matching generation/session/message)
 * - firstPostCommitFrame (estimated post-commit paint frame via requestAnimationFrame; NOT guaranteed GPU paint)
 * - streamCompleted
 * - persistenceAcknowledged
 * - cancelRequested / cancelObserved
 *
 * Enforces monotonic generation ordering so late diagnostics from an older generation
 * never overwrite the active/newest generation's snapshot.
 */

import {
  type ChatDiagnosticsSnapshot,
  type ClientLatencyMetrics,
  type ExecutionMode,
  type ProviderErrorCategory,
  type ServerLatencyMetrics,
  type TerminalGenerationOutcome,
} from '../../shared/executionModes';

export interface LatencyTrackerOptions {
  requestId?: string;
  generationId?: string;
  sessionId?: string;
  assistantMessageId?: string;
  nowFn?: () => number;
  rafFn?: (cb: FrameRequestCallback) => number;
}

let globalStartedSeq = 0;

function defaultMonotonicNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function detectClockSource(customNow?: () => number): 'browser_performance_now' | 'date_now_fallback' {
  if (customNow) return 'browser_performance_now';
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? 'browser_performance_now'
    : 'date_now_fallback';
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(value * 100) / 100);
}

export class ClientLatencyTracker {
  private readonly nowFn: () => number;
  private readonly rafFn?: (cb: FrameRequestCallback) => number;
  private readonly clockSource: 'browser_performance_now' | 'date_now_fallback';
  public readonly startedSeq: number;

  private requestId: string;
  private generationId?: string;
  private sessionId?: string;
  private assistantMessageId?: string;

  private submitMs: number;
  private dispatchMs?: number;
  private headersMs?: number;
  private firstSseEventMs?: number;
  private firstPublicTextMs?: number;
  private firstDomCommitMs?: number;
  private firstPostCommitFrameMs?: number;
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

  constructor(requestIdOrOptions?: string | LatencyTrackerOptions) {
    const opts: LatencyTrackerOptions =
      typeof requestIdOrOptions === 'string'
        ? { requestId: requestIdOrOptions }
        : (requestIdOrOptions || {});

    this.nowFn = opts.nowFn || defaultMonotonicNow;
    this.rafFn =
      opts.rafFn ??
      (typeof requestAnimationFrame === 'function' ? (cb) => requestAnimationFrame(cb) : undefined);
    this.clockSource = detectClockSource(opts.nowFn);
    this.startedSeq = ++globalStartedSeq;
    this.requestId = opts.requestId || `cli_${Math.random().toString(36).slice(2, 10)}`;
    this.generationId = opts.generationId;
    this.sessionId = opts.sessionId;
    this.assistantMessageId = opts.assistantMessageId;
    this.submitMs = this.nowFn();
  }

  public getRequestId(): string {
    return this.requestId;
  }

  public getGenerationId(): string | undefined {
    return this.generationId;
  }

  public bindGeneration(binding: {
    generationId?: string;
    sessionId?: string;
    assistantMessageId?: string;
  }): void {
    if (binding.generationId && !this.generationId) this.generationId = binding.generationId;
    if (binding.sessionId && !this.sessionId) this.sessionId = binding.sessionId;
    if (binding.assistantMessageId && !this.assistantMessageId) this.assistantMessageId = binding.assistantMessageId;
  }

  public setRequestId(id: unknown): void {
    if (typeof id === 'string' && id.trim() && /^[A-Za-z0-9._:-]{3,96}$/.test(id.trim())) {
      this.requestId = id.trim();
    }
  }

  public markDispatch(): void {
    if (this.dispatchMs === undefined) {
      this.dispatchMs = this.nowFn();
    }
  }

  public markHeaders(): void {
    if (this.headersMs === undefined) {
      this.headersMs = this.nowFn();
    }
  }

  public markFirstSseEvent(): void {
    if (this.firstSseEventMs === undefined) {
      this.firstSseEventMs = this.nowFn();
    }
  }

  /**
   * Call ONLY when real visible assistant text (`type: 'text'`) arrives.
   * Status, thinking, heartbeat, routing, and metadata events MUST NOT call this.
   */
  public markFirstPublicText(): void {
    if (this.firstPublicTextMs === undefined) {
      this.firstPublicTextMs = this.nowFn();
      if (this.rafFn) {
        this.rafFn(() => {
          if (this.firstPaintMs === undefined) {
            this.firstPaintMs = this.nowFn();
          }
        });
      }
    }
  }

  /**
   * Called strictly from React's commit effect on the rendered assistant message
   * after non-empty public text is committed to the DOM. Guards against mismatched
   * generation/session/message IDs so stale renders never skew timings.
   */
  public markAssistantDomCommit(match: {
    generationId?: string;
    sessionId?: string;
    assistantMessageId?: string;
    textLength: number;
  }): boolean {
    if (this.firstDomCommitMs !== undefined) return false;
    if (!Number.isFinite(match.textLength) || match.textLength <= 0) return false;
    if (this.generationId && match.generationId !== this.generationId) return false;
    if (this.sessionId && match.sessionId && match.sessionId !== this.sessionId) return false;
    if (this.assistantMessageId && match.assistantMessageId && match.assistantMessageId !== this.assistantMessageId) {
      return false;
    }

    this.firstDomCommitMs = this.nowFn();
    // Schedule estimated post-commit frame measurement AFTER React DOM commit.
    if (this.rafFn) {
      this.rafFn(() => {
        if (this.firstPostCommitFrameMs === undefined) {
          this.firstPostCommitFrameMs = this.nowFn();
          recordChatDiagnostics(this.getSnapshot());
        }
      });
    }
    return true;
  }

  public markFirstPaintDirect(): void {
    if (this.firstPaintMs === undefined && this.firstPublicTextMs !== undefined) {
      this.firstPaintMs = this.nowFn();
    }
  }

  public markComplete(outcome: TerminalGenerationOutcome = 'completed'): void {
    if (this.completeMs === undefined) {
      this.completeMs = this.nowFn();
    }
    this.terminalOutcome = outcome;
  }

  public markPersistenceStart(): void {
    if (this.persistenceAckStartMs === undefined) {
      this.persistenceAckStartMs = this.nowFn();
    }
  }

  public markPersistenceAck(): void {
    if (this.persistenceAckDoneMs === undefined) {
      this.persistenceAckDoneMs = this.nowFn();
    }
  }

  public markCancelRequested(): void {
    if (this.cancelRequestedMs === undefined) {
      this.cancelRequestedMs = this.nowFn();
    }
  }

  public markCancelObserved(): void {
    if (this.cancelObservedMs === undefined) {
      this.cancelObservedMs = this.nowFn();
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
      firstMatchingAssistantDomCommitMs:
        this.firstDomCommitMs !== undefined && this.firstPublicTextMs !== undefined
          ? roundMs(this.firstDomCommitMs - this.firstPublicTextMs)
          : undefined,
      submitToDomCommitMs:
        this.firstDomCommitMs !== undefined ? roundMs(this.firstDomCommitMs - this.submitMs) : undefined,
      firstPostCommitFrameMs:
        this.firstPostCommitFrameMs !== undefined && this.firstDomCommitMs !== undefined
          ? roundMs(this.firstPostCommitFrameMs - this.firstDomCommitMs)
          : undefined,
      firstPublicTextToPaintMs:
        this.firstPaintMs !== undefined && this.firstPublicTextMs !== undefined
          ? roundMs(this.firstPaintMs - this.firstPublicTextMs)
          : undefined,
      totalVisibleResponseMs: this.completeMs !== undefined ? roundMs(this.completeMs - this.submitMs) : undefined,
      persistenceAckMs:
        this.persistenceAckDoneMs !== undefined && this.persistenceAckStartMs !== undefined
          ? roundMs(this.persistenceAckDoneMs - this.persistenceAckStartMs)
          : undefined,
      cancellationLatencyMs:
        this.cancelObservedMs !== undefined && this.cancelRequestedMs !== undefined
          ? roundMs(this.cancelObservedMs - this.cancelRequestedMs)
          : undefined,
      clientClockSource: this.clockSource,
    };
  }

  public getSnapshot(): ChatDiagnosticsSnapshot {
    return {
      requestId: this.requestId,
      generationId: this.generationId,
      sessionId: this.sessionId,
      assistantMessageId: this.assistantMessageId,
      startedSeq: this.startedSeq,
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
      serverClockSource: this.serverMetrics ? 'server_hrtime_ms' : undefined,
      serverMetrics: this.serverMetrics,
      clientMetrics: this.buildClientMetrics(),
      recordedAtMs: Date.now(),
    };
  }
}

const MAX_DIAGNOSTICS_HISTORY = 10;
let diagnosticsHistory: ChatDiagnosticsSnapshot[] = [];
const listeners = new Set<(snapshot: ChatDiagnosticsSnapshot | null) => void>();
const trackersByGenerationId = new Map<string, ClientLatencyTracker>();

export function registerLatencyTracker(tracker: ClientLatencyTracker): void {
  const gid = tracker.getGenerationId();
  if (!gid) return;
  trackersByGenerationId.set(gid, tracker);
  // Bound map size safely
  if (trackersByGenerationId.size > 50) {
    const oldest = trackersByGenerationId.keys().next().value;
    if (oldest) trackersByGenerationId.delete(oldest);
  }
}

export function unregisterLatencyTracker(generationId?: string): void {
  if (!generationId) return;
  trackersByGenerationId.delete(generationId);
}

export function reportAssistantDomCommit(match: {
  generationId?: string;
  sessionId?: string;
  assistantMessageId?: string;
  textLength: number;
}): boolean {
  if (!match.generationId) return false;
  const tracker = trackersByGenerationId.get(match.generationId);
  if (!tracker) return false;
  const recorded = tracker.markAssistantDomCommit(match);
  if (recorded) {
    recordChatDiagnostics(tracker.getSnapshot());
  }
  return recorded;
}

export function recordChatDiagnostics(snapshot: ChatDiagnosticsSnapshot): void {
  const existingIdx = diagnosticsHistory.findIndex((s) => s.requestId === snapshot.requestId);
  if (existingIdx >= 0) {
    diagnosticsHistory[existingIdx] = snapshot;
  } else {
    diagnosticsHistory = [snapshot, ...diagnosticsHistory].slice(0, MAX_DIAGNOSTICS_HISTORY);
  }
  // Sort strictly so the newest generation (highest startedSeq) stays at index 0.
  // Stale generations finishing late NEVER overwrite the active/latest snapshot.
  diagnosticsHistory.sort((a, b) => {
    const seqA = typeof a.startedSeq === 'number' ? a.startedSeq : -1;
    const seqB = typeof b.startedSeq === 'number' ? b.startedSeq : -1;
    if (seqA !== seqB) return seqB - seqA;
    return b.recordedAtMs - a.recordedAtMs;
  });

  const latest = diagnosticsHistory[0] ?? null;
  for (const listener of listeners) {
    try {
      listener(latest);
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
  trackersByGenerationId.clear();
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
