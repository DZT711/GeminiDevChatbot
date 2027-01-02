import type { ChatSession, Message } from './chatSessionManager';
import {
  INTERRUPTED_BEFORE_TEXT_MESSAGE,
  STOPPED_BEFORE_TEXT_MESSAGE,
  extractVisibleTextForStop,
  type GenerationPhase,
} from '../../shared/streamingProtocol';
import {
  classifyClientStaleReason,
  classifyClientStalenessCategory,
  classifySyncDomain,
  recordSyncDiagnostic,
} from '../../shared/syncDiagnostics';

export interface GenerationBinding {
  readonly runId: number;
  readonly requestId: string;
  readonly generationId: string;
  readonly userId?: string;
  readonly sessionId: string;
  readonly userMessageId: string;
  readonly assistantMessageId: string;
  readonly baseMessages: readonly Message[];
  readonly provider?: string;
  readonly model?: string;
  readonly keyId?: string;
  readonly startedAt: number;
  readonly retryOfMessageId?: string;
  readonly retryAttemptAt?: number;
}

export interface GenerationProgressSnapshot {
  content: string;
  displayedContent: string;
  thoughtDurationSeconds?: number;
  modelName?: string;
  isFallback?: boolean;
  phase: GenerationPhase;
}

export type GenerationOutcome = 'completed' | 'stopped' | 'interrupted' | 'error';

export interface FinalizedGenerationResult {
  readonly binding: GenerationBinding;
  readonly outcome: GenerationOutcome;
  readonly messages: Message[];
  readonly shouldPersist: boolean;
  readonly alreadyFinalized: boolean;
}

export const MAX_KEEPALIVE_PAYLOAD_BYTES = 60_000;

/**
 * Pure, framework-agnostic coordinator ensuring every streaming generation is bound to its
 * immutable originating conversation/message/user/provider identity, supports concurrent
 * per-session runs without overwriting one another, separates transport completion from
 * presentation draining, finalizes idempotently at most once, preserves truthful
 * stopped/interrupted/error messages, and NEVER persists raw internal `thinkingContent` (R56.3).
 */
export class ChatGenerationCoordinator {
  private readonly bindings = new Map<number, GenerationBinding>();
  private readonly progress = new Map<number, GenerationProgressSnapshot>();
  private readonly activeRunBySession = new Map<string, number>();
  private readonly finalized = new Set<number>();
  private activeRunId = 0;

  public start(params: {
    sessionId: string;
    userMessageId: string;
    assistantMessageId: string;
    baseMessages: Message[];
    modelName?: string;
    userId?: string;
    provider?: string;
    keyId?: string;
    generationId?: string;
    retryOfMessageId?: string;
    retryAttemptAt?: number;
  }): GenerationBinding {
    const runId = ++this.activeRunId;
    const generationId = params.generationId || `gen-${Date.now()}-${runId}-${Math.random().toString(36).slice(2, 6)}`;
    const binding: GenerationBinding = Object.freeze({
      runId,
      requestId: `req-${Date.now()}-${runId}`,
      generationId,
      userId: params.userId,
      sessionId: params.sessionId,
      userMessageId: params.userMessageId,
      assistantMessageId: params.assistantMessageId,
      baseMessages: Object.freeze(params.baseMessages.map((m) => ({ ...m }))),
      provider: params.provider,
      model: params.modelName,
      keyId: params.keyId,
      startedAt: Date.now(),
      ...(params.retryOfMessageId ? { retryOfMessageId: params.retryOfMessageId } : {}),
      ...(typeof params.retryAttemptAt === 'number' && Number.isFinite(params.retryAttemptAt) && params.retryAttemptAt > 0
        ? { retryAttemptAt: params.retryAttemptAt }
        : {}),
    });
    this.bindings.set(runId, binding);
    this.activeRunBySession.set(params.sessionId, runId);
    this.progress.set(runId, {
      content: '',
      displayedContent: '',
      modelName: params.modelName,
      isFallback: false,
      phase: 'connecting',
    });
    return binding;
  }

  public getCurrentRunId(): number {
    return this.activeRunId;
  }

  public getRunForSession(sessionId: string): number | undefined {
    const runId = this.activeRunBySession.get(sessionId);
    if (runId === undefined || this.finalized.has(runId)) return undefined;
    return runId;
  }

  public getActiveSessionIds(): string[] {
    const active: string[] = [];
    for (const [sessionId, runId] of this.activeRunBySession.entries()) {
      if (!this.finalized.has(runId)) {
        active.push(sessionId);
      }
    }
    return active;
  }

  /**
   * True when `runId` is still the active (non-finalized) run for its own session.
   * Allows multiple sessions to stream or drain concurrently without cancelling each other.
   */
  public isActive(runId: number): boolean {
    if (this.finalized.has(runId)) return false;
    const binding = this.bindings.get(runId);
    if (!binding) return false;
    return this.activeRunBySession.get(binding.sessionId) === runId;
  }

  public isFinalized(runId: number): boolean {
    return this.finalized.has(runId);
  }

  public getBinding(runId: number): GenerationBinding | undefined {
    return this.bindings.get(runId);
  }

  public setPhase(runId: number, phase: GenerationPhase): boolean {
    if (this.finalized.has(runId)) return false;
    const snap = this.progress.get(runId);
    if (!snap) return false;
    snap.phase = phase;
    return true;
  }

  public recordModelSwitch(runId: number, modelName: string, isFallback: boolean): boolean {
    if (this.finalized.has(runId)) return false;
    const snap = this.progress.get(runId);
    if (!snap) return false;
    snap.modelName = modelName;
    snap.isFallback = isFallback;
    return true;
  }

  public recordChunk(runId: number, content: string, _ephemeralThinkingIgnored?: string, modelName?: string): boolean {
    if (this.finalized.has(runId)) return false;
    const snap = this.progress.get(runId);
    if (!snap) return false;
    snap.content = content;
    if (modelName && !snap.isFallback) {
      snap.modelName = modelName;
    }
    if (content.length > 0 && snap.phase !== 'draining' && snap.phase !== 'transport_complete') {
      snap.phase = 'streaming';
    }
    return true;
  }

  public recordDisplayedText(runId: number, displayedContent: string): boolean {
    if (this.finalized.has(runId)) return false;
    const snap = this.progress.get(runId);
    if (!snap) return false;
    snap.displayedContent = displayedContent;
    return true;
  }

  public recordThinkingDuration(runId: number, seconds: number): boolean {
    if (this.finalized.has(runId)) return false;
    const snap = this.progress.get(runId);
    if (!snap || !Number.isFinite(seconds) || seconds < 0) return false;
    snap.thoughtDurationSeconds = seconds;
    return true;
  }

  public getProgress(runId: number): GenerationProgressSnapshot | undefined {
    const snap = this.progress.get(runId);
    return snap ? { ...snap } : undefined;
  }

  public finalize(
    runId: number,
    outcome: GenerationOutcome,
    override?: {
      content?: string;
      displayedContent?: string;
      /** @deprecated R56.3: raw thinkingContent is never persisted; accepted only for signature compatibility. */
      thinkingContent?: string;
      thoughtDurationSeconds?: number;
      errorMessage?: Message;
      modelName?: string;
      afterTransportComplete?: boolean;
    },
  ): FinalizedGenerationResult | null {
    const binding = this.bindings.get(runId);
    if (!binding) return null;

    if (this.finalized.has(runId)) {
      return {
        binding,
        outcome,
        messages: deduplicateSessionMessages([...binding.baseMessages]),
        shouldPersist: false,
        alreadyFinalized: true,
      };
    }

    const activeForSession = this.activeRunBySession.get(binding.sessionId);
    if (activeForSession !== undefined && activeForSession !== runId) {
      this.finalized.add(runId);
      return {
        binding,
        outcome,
        messages: deduplicateSessionMessages([...binding.baseMessages]),
        shouldPersist: false,
        alreadyFinalized: true,
      };
    }

    this.finalized.add(runId);
    if (activeForSession === runId) {
      this.activeRunBySession.delete(binding.sessionId);
    }

    const snap = this.progress.get(runId);
    const finalThoughtDuration =
      typeof override?.thoughtDurationSeconds === 'number' &&
      Number.isFinite(override.thoughtDurationSeconds) &&
      override.thoughtDurationSeconds >= 0
        ? override.thoughtDurationSeconds
        : snap?.thoughtDurationSeconds;
    const finalModelName = override?.modelName || snap?.modelName;

    const base = deduplicateSessionMessages([...binding.baseMessages]);
    let nextMessages: Message[] = base;

    if (outcome === 'error' && override?.errorMessage) {
      const { thinkingContent: _drop, ...safeError } = override.errorMessage;
      const errorMsg: Message = {
        ...safeError,
        id: safeError.id || binding.assistantMessageId,
        ...(typeof finalThoughtDuration === 'number' ? { thoughtDurationSeconds: finalThoughtDuration } : {}),
        generationId: binding.generationId,
        generationPhase: 'error',
        parentMessageId: safeError.parentMessageId || binding.userMessageId,
        ...(binding.retryOfMessageId ? { retryOfMessageId: binding.retryOfMessageId } : {}),
        ...(binding.retryAttemptAt ? { retryAttemptAt: binding.retryAttemptAt } : {}),
      };
      nextMessages = deduplicateSessionMessages([...base, errorMsg]);
    } else if (outcome === 'interrupted') {
      const exactVisible =
        typeof override?.displayedContent === 'string'
          ? override.displayedContent
          : typeof override?.content === 'string'
          ? override.content
          : snap?.displayedContent || snap?.content || '';
      const hasVisible = exactVisible.trim().length > 0;
      const assistantMsg: Message = {
        id: binding.assistantMessageId,
        role: 'model',
        content: hasVisible ? exactVisible : INTERRUPTED_BEFORE_TEXT_MESSAGE,
        ...(typeof finalThoughtDuration === 'number' ? { thoughtDurationSeconds: finalThoughtDuration } : {}),
        ...(finalModelName ? { modelName: finalModelName } : {}),
        ...(snap?.isFallback ? { isFallback: true } : {}),
        stopped: true,
        stoppedReason: 'interrupted',
        generationId: binding.generationId,
        generationPhase: 'interrupted',
        interactionType: 'CHAT',
        messageRole: 'ASSISTANT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_ERROR',
        surface: 'CHAT',
        parentMessageId: binding.userMessageId,
        ...(binding.retryOfMessageId ? { retryOfMessageId: binding.retryOfMessageId } : {}),
        ...(binding.retryAttemptAt ? { retryAttemptAt: binding.retryAttemptAt } : {}),
      };
      if (!hasVisible) {
        assistantMsg.content = STOPPED_BEFORE_TEXT_MESSAGE;
      }
      nextMessages = deduplicateSessionMessages([...base, assistantMsg]);
    } else if (outcome === 'stopped') {
      // Strictly freeze exact displayed visible text (NEVER drain buffered tail).
      const exactDisplayed =
        typeof override?.displayedContent === 'string'
          ? override.displayedContent
          : typeof override?.content === 'string'
          ? override.content
          : snap?.displayedContent || snap?.content || '';
      const stopResult = extractVisibleTextForStop(exactDisplayed);
      const stoppedAfterProviderDone =
        Boolean(override?.afterTransportComplete) ||
        snap?.phase === 'draining' ||
        snap?.phase === 'transport_complete';
      const resolvedStoppedReason =
        stopResult.stoppedReason === 'user_partial' && stoppedAfterProviderDone
          ? 'user_after_provider_complete'
          : stopResult.stoppedReason;
      const assistantMsg: Message = {
        id: binding.assistantMessageId,
        role: 'model',
        content: stopResult.content || STOPPED_BEFORE_TEXT_MESSAGE,
        ...(typeof finalThoughtDuration === 'number' ? { thoughtDurationSeconds: finalThoughtDuration } : {}),
        ...(finalModelName ? { modelName: finalModelName } : {}),
        ...(snap?.isFallback ? { isFallback: true } : {}),
        stopped: true,
        stoppedReason: resolvedStoppedReason,
        generationId: binding.generationId,
        generationPhase: 'stopped',
        interactionType: 'CHAT',
        messageRole: 'ASSISTANT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        surface: 'CHAT',
        parentMessageId: binding.userMessageId,
        ...(binding.retryOfMessageId ? { retryOfMessageId: binding.retryOfMessageId } : {}),
        ...(binding.retryAttemptAt ? { retryAttemptAt: binding.retryAttemptAt } : {}),
      };
      nextMessages = deduplicateSessionMessages([...base, assistantMsg]);
    } else {
      const finalContent =
        typeof override?.content === 'string' && override.content.trim().length > 0
          ? override.content
          : snap?.content || '';
      if (finalContent.trim().length > 0 || typeof finalThoughtDuration === 'number') {
        const assistantMsg: Message = {
          id: binding.assistantMessageId,
          role: 'model',
          content: finalContent,
          ...(typeof finalThoughtDuration === 'number' ? { thoughtDurationSeconds: finalThoughtDuration } : {}),
          ...(finalModelName ? { modelName: finalModelName } : {}),
          ...(snap?.isFallback ? { isFallback: true } : {}),
          generationId: binding.generationId,
          generationPhase: 'done',
          interactionType: 'CHAT',
          messageRole: 'ASSISTANT',
          messageKind: 'CHAT_RESPONSE',
          responseCode: outcome === 'error' ? 'CHAT_ERROR' : 'CHAT_FINAL',
          surface: 'CHAT',
          parentMessageId: binding.userMessageId,
          ...(binding.retryOfMessageId ? { retryOfMessageId: binding.retryOfMessageId } : {}),
          ...(binding.retryAttemptAt ? { retryAttemptAt: binding.retryAttemptAt } : {}),
        };
        nextMessages = deduplicateSessionMessages([...base, assistantMsg]);
      }
    }

    // Prune progress snapshot once finalized to keep memory bounded
    this.progress.delete(runId);
    this.bindings.delete(runId);

    return {
      binding,
      outcome,
      messages: nextMessages,
      shouldPersist: nextMessages.length > 0,
      alreadyFinalized: false,
    };
  }

  public pruneRetainedIds(maxRetained = 200): void {
    if (this.finalized.size <= maxRetained) return;
    const ordered = Array.from(this.finalized);
    const removeCount = ordered.length - maxRetained;
    for (let i = 0; i < removeCount; i++) {
      this.finalized.delete(ordered[i]);
    }
  }
}

export function stripPersistedThinking(message: Message): Message {
  if (!message || !('thinkingContent' in message)) return message;
  const { thinkingContent: _drop, ...rest } = message;
  return rest;
}

export function deduplicateSessionMessages(messages: Message[]): Message[] {
  const seenIds = new Set<string>();
  const out: Message[] = [];
  for (const raw of messages) {
    if (!raw || !raw.id) continue;
    const m = stripPersistedThinking(raw);
    if (
      m.role === 'model' &&
      m.stopped !== true &&
      !m.error &&
      !m.content?.trim() &&
      !m.imageUrl &&
      !m.videoUrl &&
      (!m.attachments || m.attachments.length === 0)
    ) {
      continue;
    }
    if (seenIds.has(m.id)) {
      const existingIdx = out.findIndex((x) => x.id === m.id);
      if (existingIdx >= 0) {
        out[existingIdx] = m;
      }
      continue;
    }
    seenIds.add(m.id);
    out.push(m);
  }
  return out;
}

export function mergeMessagesIntoSessionList(
  prevSessions: ChatSession[],
  targetSessionId: string,
  messages: Message[],
  forcedTitle?: string,
  now: number = Date.now(),
): ChatSession[] {
  const deduped = deduplicateSessionMessages(messages);
  if (deduped.length === 0 || !deduped[0]) return prevSessions;

  const firstContent = deduped[0].content || '';
  const defaultTitle = firstContent.slice(0, 30) + (firstContent.length > 30 ? '...' : '');
  const idx = prevSessions.findIndex((s) => s.id === targetSessionId);
  const existing = idx > -1 ? prevSessions[idx] : null;
  const monotonicUpdatedAt = existing && typeof existing.updatedAt === 'number'
    ? Math.max(now, existing.updatedAt + 1)
    : now;

  const updatedSession: ChatSession = {
    id: targetSessionId,
    title: forcedTitle || (existing ? existing.title : defaultTitle) || 'Chat Session',
    messages: deduped,
    updatedAt: monotonicUpdatedAt,
    pinned: existing ? existing.pinned : false,
  };

  const next =
    idx > -1
      ? prevSessions.map((s, i) => (i === idx ? updatedSession : s))
      : [updatedSession, ...prevSessions];

  return [...next].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

/**
 * Builds a minimal unload keepalive recovery payload containing ONLY sessions
 * (never credentials, API keys, raw thinkingContent, or unrelated settings/skills),
 * explicitly marked `partial: true, keepalive: true` so the server preserves
 * omitted attachments/media/unrelated sessions (R56.2).
 */
export function buildKeepaliveSessionsPayload(
  sessions: ChatSession[],
  maxBytes: number = MAX_KEEPALIVE_PAYLOAD_BYTES,
  clientRevision?: number,
  dirtySessionIds?: readonly string[],
): { body: string; sessionCount: number; byteLength: number; omittedOlder: boolean } | null {
  if (!Array.isArray(sessions) || sessions.length === 0) return null;

  // R7-02 / PRC-02.8-F02: When dirtySessionIds is explicitly passed as an array (including []),
  // fail closed so empty/invalid arrays NEVER fall back to transmitting clean historical sessions.
  // Omitted/undefined remains legacy-compatible for existing non-production callers only.
  let candidateSessions: ChatSession[];
  if (Array.isArray(dirtySessionIds)) {
    const dirtySet = new Set(
      dirtySessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0),
    );
    if (dirtySet.size === 0) return null;
    candidateSessions = sessions.filter((s) => s && typeof s.id === 'string' && dirtySet.has(s.id));
  } else {
    candidateSessions = sessions;
  }
  if (candidateSessions.length === 0) return null;

  const sorted = [...candidateSessions].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const sanitizeSession = (s: ChatSession) => ({
    id: s.id,
    title: s.title,
    pinned: Boolean(s.pinned),
    updatedAt: s.updatedAt,
    messages: (s.messages || []).map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      modelName: m.modelName,
      isFallback: m.isFallback,
      stopped: m.stopped,
      stoppedReason: m.stoppedReason,
      error: m.error,
      errorStatus: m.errorStatus,
      editHistory: m.editHistory,
      activeVersionIndex: m.activeVersionIndex,
      thoughtDurationSeconds: m.thoughtDurationSeconds,
      generationId: m.generationId,
      generationPhase: m.generationPhase,
      rating: m.rating,
      interactionType: m.interactionType,
      messageRole: m.messageRole,
      messageKind: m.messageKind,
      responseCode: m.responseCode,
      surface: m.surface,
    })),
  });

  const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const measureBytes = (str: string) =>
    encoder ? encoder.encode(str).byteLength : str.length;

  const wrap = (list: ReturnType<typeof sanitizeSession>[]) =>
    JSON.stringify({
      partial: true,
      keepalive: true,
      sessions: list,
      ...(typeof clientRevision === 'number' ? { clientRevision } : {}),
    });

  const included: ReturnType<typeof sanitizeSession>[] = [];
  for (let i = 0; i < sorted.length; i++) {
    included.push(sanitizeSession(sorted[i]));
    const candidate = wrap(included);
    if (measureBytes(candidate) > maxBytes) {
      included.pop();
      break;
    }
  }

  if (included.length === 0 || included.length < sorted.length) {
    // Do not send a truncated sessions list; rely on normal debounced/immediate persistence instead.
    return null;
  }

  const body = wrap(included);
  return {
    body,
    sessionCount: included.length,
    byteLength: measureBytes(body),
    omittedOlder: false,
  };
}

/**
 * PRC-02.8-F01: Determines whether an auto-sync diff is strictly preference-only
 * and therefore eligible for immediate serialized dispatch without waiting for
 * the 300ms session debounce window.
 */
export function shouldDispatchPreferenceSyncImmediately(diff: {
  prefsDirty: boolean;
  skillsDirty: boolean;
  dirtySessions: readonly unknown[];
}): boolean {
  return Boolean(
    diff &&
    diff.prefsDirty === true &&
    diff.skillsDirty === false &&
    Array.isArray(diff.dirtySessions) &&
    diff.dirtySessions.length === 0,
  );
}

export interface PreferenceSnapshotForDispatch {
  theme?: string;
  currentModel?: string;
  activeKeyId?: string;
  showSkillSuggestions?: boolean;
  enabledModels?: readonly string[];
}

/**
 * PRC-02.11-F01: Returns true ONLY when the sole preference change since the last
 * baseline/dispatched snapshot is an explicit non-empty `currentModel` switch on the
 * exact same `activeKeyId`, `theme`, `showSkillSuggestions`, and `enabledModels`.
 * Ensures provider/key switches keep the 50ms coalesce window so chained
 * `activeKeyId -> currentModel` effects still commit atomically in one PUT.
 */
export function isModelOnlyPreferenceChange(
  prev: PreferenceSnapshotForDispatch | null | undefined,
  next: PreferenceSnapshotForDispatch | null | undefined,
): boolean {
  if (!prev || !next) return false;
  const prevModel = typeof prev.currentModel === 'string' ? prev.currentModel.trim() : '';
  const nextModel = typeof next.currentModel === 'string' ? next.currentModel.trim() : '';
  if (!prevModel || !nextModel || prevModel === nextModel) return false;
  if ((prev.activeKeyId ?? '') !== (next.activeKeyId ?? '')) return false;
  if ((prev.theme ?? '') !== (next.theme ?? '')) return false;
  if (Boolean(prev.showSkillSuggestions) !== Boolean(next.showSkillSuggestions)) return false;
  const prevEnabled = Array.isArray(prev.enabledModels) ? prev.enabledModels : [];
  const nextEnabled = Array.isArray(next.enabledModels) ? next.enabledModels : [];
  if (prevEnabled.length !== nextEnabled.length) return false;
  for (let i = 0; i < prevEnabled.length; i++) {
    if (prevEnabled[i] !== nextEnabled[i]) return false;
  }
  return true;
}

export interface ExplicitModelIntentRecord {
  readonly userId: string;
  readonly activeKeyId: string;
  readonly modelId: string;
  readonly epoch: number;
  readonly seq: number;
}

export interface ExplicitModelIntentQuery {
  userId?: string | null;
  activeKeyId?: string | null;
  modelId?: string | null;
  epoch: number;
  seq?: number;
}

export interface ExplicitModelIntentTracker {
  record(input: ExplicitModelIntentQuery): ExplicitModelIntentRecord | null;
  matches(query: ExplicitModelIntentQuery): boolean;
  getMatching(query: ExplicitModelIntentQuery): ExplicitModelIntentRecord | null;
  consumeMatching(query: ExplicitModelIntentQuery): boolean;
  invalidateMatching(query: ExplicitModelIntentQuery): boolean;
  invalidateIfMismatch(query: Omit<ExplicitModelIntentQuery, 'seq'>): boolean;
  clear(): void;
  getCurrent(): ExplicitModelIntentRecord | null;
}

function normalizeIntentUserId(userId?: string | null): string {
  return typeof userId === 'string' && userId.trim() ? userId.trim() : 'anon';
}

function normalizeIntentKeyId(activeKeyId?: string | null): string {
  return typeof activeKeyId === 'string' ? activeKeyId.trim() : '';
}

function normalizeIntentModelId(modelId?: string | null): string {
  const clean = typeof modelId === 'string' ? modelId.trim() : '';
  if (!clean || /^OFF:/i.test(clean)) return '';
  return clean;
}

function isValidIntentSeq(seq: number | undefined): boolean {
  if (seq === undefined) return true;
  return typeof seq === 'number' && Number.isFinite(seq) && Number.isInteger(seq) && seq > 0;
}

/**
 * PRC-02.12-F02 / PREF-01A-F01: Bounded, ephemeral in-memory tracker identifying explicit user
 * model selections strictly scoped by `(userId, activeKeyId, exact modelId, epoch, causal seq)`.
 * Never persists to browser storage, never alters server payloads, and clears cleanly
 * on account switch, unmount, supersede, no-op, tuple mismatch, or causal matching consume.
 */
export function createExplicitModelIntentTracker(): ExplicitModelIntentTracker {
  let seqCounter = 0;
  let current: ExplicitModelIntentRecord | null = null;

  const isMatch = (rec: ExplicitModelIntentRecord | null, query: ExplicitModelIntentQuery): boolean => {
    if (!rec) return false;
    if (!isValidIntentSeq(query.seq)) return false;
    if (query.seq !== undefined && rec.seq !== query.seq) return false;
    const modelId = normalizeIntentModelId(query.modelId);
    if (!modelId) return false;
    return (
      rec.epoch === query.epoch &&
      rec.userId === normalizeIntentUserId(query.userId) &&
      rec.activeKeyId === normalizeIntentKeyId(query.activeKeyId) &&
      rec.modelId === modelId
    );
  };

  return {
    record(input: ExplicitModelIntentQuery): ExplicitModelIntentRecord | null {
      const modelId = normalizeIntentModelId(input.modelId);
      if (!modelId) return null;
      const rec: ExplicitModelIntentRecord = Object.freeze({
        userId: normalizeIntentUserId(input.userId),
        activeKeyId: normalizeIntentKeyId(input.activeKeyId),
        modelId,
        epoch: input.epoch,
        seq: ++seqCounter,
      });
      current = rec;
      recordSyncDiagnostic({
        event: 'PREF_INTENT_RECORDED',
        source: 'client_intent',
        epoch: rec.epoch,
        intentSeq: rec.seq,
      });
      return rec;
    },
    matches(query: ExplicitModelIntentQuery): boolean {
      return isMatch(current, query);
    },
    getMatching(query: ExplicitModelIntentQuery): ExplicitModelIntentRecord | null {
      return isMatch(current, query) ? current : null;
    },
    consumeMatching(query: ExplicitModelIntentQuery): boolean {
      if (!isMatch(current, query)) return false;
      const consumedSeq = current!.seq;
      const consumedEpoch = current!.epoch;
      current = null;
      recordSyncDiagnostic({
        event: 'PREF_INTENT_CONSUMED',
        source: 'client_intent',
        epoch: consumedEpoch,
        intentSeq: consumedSeq,
        reason: 'matching_consume',
      });
      return true;
    },
    invalidateMatching(query: ExplicitModelIntentQuery): boolean {
      if (!isMatch(current, query)) return false;
      const invSeq = current!.seq;
      const invEpoch = current!.epoch;
      current = null;
      recordSyncDiagnostic({
        event: 'PREF_INTENT_INVALIDATED',
        source: 'client_intent',
        epoch: invEpoch,
        intentSeq: invSeq,
        reason: 'matching_invalidate',
      });
      return true;
    },
    invalidateIfMismatch(query: Omit<ExplicitModelIntentQuery, 'seq'>): boolean {
      if (!current) return false;
      const modelId = normalizeIntentModelId(query.modelId);
      const stillMatches =
        Boolean(modelId) &&
        current.epoch === query.epoch &&
        current.userId === normalizeIntentUserId(query.userId) &&
        current.activeKeyId === normalizeIntentKeyId(query.activeKeyId) &&
        current.modelId === modelId;
      if (stillMatches) return false;
      const invSeq = current.seq;
      const invEpoch = current.epoch;
      current = null;
      recordSyncDiagnostic({
        event: 'PREF_INTENT_INVALIDATED',
        source: 'client_intent',
        epoch: invEpoch,
        intentSeq: invSeq,
        reason: 'mismatch',
      });
      return true;
    },
    clear(): void {
      if (current) {
        recordSyncDiagnostic({
          event: 'PREF_INTENT_CLEARED',
          source: 'client_intent',
          epoch: current.epoch,
          intentSeq: current.seq,
          reason: 'explicit_clear',
        });
      }
      current = null;
    },
    getCurrent(): ExplicitModelIntentRecord | null {
      return current;
    },
  };
}

/**
 * PRC-02.12-F02: Triggers the 0ms immediate dispatch path ONLY when the preference
 * diff is model-only AND backed by a matching explicit user selection intent.
 * Non-manual model changes (fallback, hydration, catalog reconciliation) and key
 * switches retain the 50ms window.
 */
export function shouldDispatchModelSyncImmediately(input: {
  prev: PreferenceSnapshotForDispatch | null | undefined;
  next: PreferenceSnapshotForDispatch | null | undefined;
  hasMatchingExplicitIntent: boolean;
}): boolean {
  return (
    input.hasMatchingExplicitIntent === true &&
    isModelOnlyPreferenceChange(input.prev, input.next)
  );
}

export interface KeepaliveFlushPlanInput {
  isStateLoaded: boolean;
  hasToken: boolean;
  dirtyIds: readonly string[];
  sessions: ChatSession[];
  maxBytes?: number;
  pendingRevision: number;
  syncedRevision: number;
  lastKeepaliveBody?: string | null;
}

export interface KeepaliveFlushPlan {
  payload: NonNullable<ReturnType<typeof buildKeepaliveSessionsPayload>>;
  effectiveRev: number;
}

/**
 * PRC-02.8-F02 / R7-02: Fail-closed unload keepalive decision planner.
 * Guarantees zero keepalive dispatches whenever there are no genuine local dirty
 * session IDs, regardless of revision deltas, preference/skill edits, or historical
 * session count. Deduplicates identical consecutive unload snapshots without
 * suppressing genuinely new dirty mutations sharing the same revision.
 */
export function resolveKeepaliveFlushPlan(input: KeepaliveFlushPlanInput): KeepaliveFlushPlan | null {
  if (!input.isStateLoaded || !input.hasToken) return null;
  if (!Array.isArray(input.dirtyIds) || input.dirtyIds.length === 0) return null;
  const effectiveRev = Math.max(input.pendingRevision, input.syncedRevision);
  const payload = buildKeepaliveSessionsPayload(
    input.sessions,
    input.maxBytes ?? MAX_KEEPALIVE_PAYLOAD_BYTES,
    effectiveRev,
    input.dirtyIds,
  );
  if (!payload) return null;
  if (typeof input.lastKeepaliveBody === 'string' && input.lastKeepaliveBody === payload.body) {
    return null;
  }
  return { payload, effectiveRev };
}

export type KeepaliveAttemptStatus = 'none' | 'in_flight' | 'accepted' | 'failed' | 'auth_rejected';
export type KeepaliveResponseClassification = 'accepted' | 'failed' | 'auth_rejected';

export interface KeepaliveAttemptHandle {
  attemptId: number;
  epoch: number;
  body: string;
}

export interface KeepaliveAttemptRecord {
  attemptId: number;
  epoch: number;
  body: string;
  tokenFingerprint: string;
  status: Exclude<KeepaliveAttemptStatus, 'none'>;
}

/**
 * Produces a short non-reversible dual-32-bit FNV-1a fingerprint of a bearer token
 * so keepalive auth-rejection deduplication never retains raw credentials in memory.
 */
export function fingerprintKeepaliveToken(token: string): string {
  const input = String(token || '');
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Classifies an HTTP keepalive PUT response strictly against the `/api/user/state`
 * write contract so HTTP 5xx/429, malformed bodies, staleIgnored, acceptedWrite:false,
 * or missing/stale target session IDs never poison deduplication as accepted.
 */
export function classifyKeepaliveResponse(
  status: number,
  ok: boolean,
  body?: StateSyncResponse | null,
  expectedSessionIds?: readonly string[],
): KeepaliveResponseClassification {
  if (status === 401 || status === 403) return 'auth_rejected';
  if (!ok) return 'failed';
  if (status === 204) return 'accepted';
  if (body === null) return 'failed';
  if (
    body?.staleIgnored === true ||
    body?.acceptedWrite === false ||
    body?.success === false ||
    body?.conflict === true
  ) {
    return 'failed';
  }
  if (Array.isArray(expectedSessionIds) && expectedSessionIds.length > 0) {
    const hasAppliedContract = Array.isArray(body?.appliedSessionIds);
    const hasStaleContract = Array.isArray(body?.staleSessionIds);
    if (hasAppliedContract || hasStaleContract) {
      const staleSet = new Set(hasStaleContract ? body!.staleSessionIds! : []);
      const appliedSet = new Set(hasAppliedContract ? body!.appliedSessionIds! : []);
      for (const id of expectedSessionIds) {
        if (staleSet.has(id) || !appliedSet.has(id)) {
          return 'failed';
        }
      }
    }
  }
  return 'accepted';
}

/**
 * PRC-02.9-F02: Failure-aware, epoch-guarded keepalive deduplication tracker.
 * - Deduplicates identical snapshots while `in_flight` or `accepted`.
 * - Releases identical snapshots for retry on the next genuine lifecycle event after `failed`
 *   (sync throw, async rejection, abort, HTTP 5xx/429, or non-accepted HTTP 200).
 * - Suppresses uncontrolled retry loops on `401`/`403` for the same token fingerprint + body
 *   until token, body, or account epoch changes.
 * - Uses monotonically increasing `attemptId` + `epoch` guards so late callbacks from older
 *   attempts or previous accounts can never overwrite newer state.
 */
export function createKeepaliveDeduplicationTracker() {
  let nextAttemptId = 0;
  let current: KeepaliveAttemptRecord | null = null;

  const isSuppressed = (record: KeepaliveAttemptRecord, epoch: number, body: string, tokenFingerprint?: string): boolean => {
    if (record.epoch !== epoch || record.body !== body) return false;
    if (record.status === 'in_flight' || record.status === 'accepted') return true;
    if (record.status === 'auth_rejected') {
      return tokenFingerprint !== undefined && record.tokenFingerprint === tokenFingerprint;
    }
    return false;
  };

  const applyTerminal = (
    handle: KeepaliveAttemptHandle,
    status: Exclude<KeepaliveAttemptStatus, 'none' | 'in_flight'>,
  ): boolean => {
    if (!current || current.attemptId !== handle.attemptId || current.epoch !== handle.epoch) {
      return false;
    }
    current.status = status;
    return true;
  };

  return {
    getSuppressedBody(epoch: number, token?: string): string | null {
      if (!current || current.epoch !== epoch) return null;
      const fp = token !== undefined ? fingerprintKeepaliveToken(token) : undefined;
      return isSuppressed(current, epoch, current.body, fp) ? current.body : null;
    },
    beginAttempt(epoch: number, body: string, token: string): KeepaliveAttemptHandle | null {
      const tokenFingerprint = fingerprintKeepaliveToken(token);
      if (current && isSuppressed(current, epoch, body, tokenFingerprint)) {
        return null;
      }
      const attemptId = ++nextAttemptId;
      current = { attemptId, epoch, body, tokenFingerprint, status: 'in_flight' };
      return { attemptId, epoch, body };
    },
    markAccepted(handle: KeepaliveAttemptHandle): boolean {
      return applyTerminal(handle, 'accepted');
    },
    markFailed(handle: KeepaliveAttemptHandle): boolean {
      return applyTerminal(handle, 'failed');
    },
    markAuthRejected(handle: KeepaliveAttemptHandle): boolean {
      return applyTerminal(handle, 'auth_rejected');
    },
    reset(): void {
      current = null;
    },
    getState(): KeepaliveAttemptRecord | null {
      return current ? { ...current } : null;
    },
  };
}

export type DomainAckStatus =
  | 'confirmed'
  | 'unconfirmed'
  | 'stale_ignored'
  | 'rejected'
  | 'not_submitted';

export interface SubmittedSyncDomains {
  prefsDirty?: boolean;
  skillsDirty?: boolean;
  hasAuthoritativeDelete?: boolean;
  hasApiKeys?: boolean;
  isFullSync?: boolean;
}

export type StateSyncAckOutcome =
  | 'ACCEPTED'
  | 'PARTIAL_ACCEPTED'
  | 'STALE_IGNORED'
  | 'REJECTED'
  | 'NO_OP'
  | 'AMBIGUOUS'
  | 'TRANSPORT_FAILURE'
  | 'OBSOLETE_RESPONSE';

export interface StateSyncResponse {
  success?: boolean;
  acceptedWrite?: boolean;
  staleIgnored?: boolean;
  noOp?: boolean;
  partial?: boolean;
  revision?: number;
  conflict?: boolean;
  appliedSessionIds?: string[];
  staleSessionIds?: string[];
  skippedSessionCount?: number;
  correlationId?: string;
  timingsMs?: Record<string, unknown>;
}

export interface StateSyncResult {
  ackOutcome: StateSyncAckOutcome;
  accepted: boolean;
  globalAcceptedWrite?: boolean;
  staleIgnored: boolean;
  partial: boolean;
  noOp: boolean;
  timedOut: boolean;
  revision: number | null;
  appliedSessionIds: string[];
  hasAppliedSessionIdsContract?: boolean;
  hasStaleSessionIdsContract?: boolean;
  staleSessionIds: string[];
  prefsAck?: DomainAckStatus;
  skillsAck?: DomainAckStatus;
  correlationId?: string;
  timingsMs?: Record<string, unknown>;
  error?: unknown;
}

export interface ClassifiedStateSyncAck {
  ackOutcome: Exclude<StateSyncAckOutcome, 'TRANSPORT_FAILURE' | 'OBSOLETE_RESPONSE'>;
  accepted: boolean;
  globalAcceptedWrite: boolean;
  staleIgnored: boolean;
  partial: boolean;
  noOp: boolean;
  revision: number | null;
  appliedSessionIds: string[];
  hasAppliedSessionIdsContract: boolean;
  hasStaleSessionIdsContract: boolean;
  staleSessionIds: string[];
  prefsAck: DomainAckStatus;
  skillsAck: DomainAckStatus;
  correlationId?: string;
  timingsMs?: Record<string, unknown>;
}

/**
 * PREF-01A-F02: Pure, fail-closed client classifier for `/api/user/state` PUT responses.
 * - Never invents server confirmation on empty, null, array, primitive, malformed, or
 *   contradictory payloads (`AMBIGUOUS`).
 * - Never fabricates `clientRevision` when the server omits `revision` (`revision: null`).
 * - Treats server `{ success: true, acceptedWrite: false, noOp: true }` and omitted-flag
 *   `{ noOp: true }` honestly as `NO_OP` (`accepted: false`).
 * - Preserves legacy `{ success: true, revision: N }` compatibility when no contradictory
 *   or malformed flags are present.
 */
export function classifyStateSyncResponse(
  resp: unknown,
  targetSessionIds?: readonly string[],
  submittedDomains?: SubmittedSyncDomains,
): ClassifiedStateSyncAck {
  const prefsSubmitted = submittedDomains?.prefsDirty === true;
  const skillsSubmitted = submittedDomains?.skillsDirty === true;
  const hasOtherNonSession = Boolean(
    submittedDomains?.hasAuthoritativeDelete ||
    submittedDomains?.hasApiKeys ||
    submittedDomains?.isFullSync,
  );
  const unconfirmedPrefs: DomainAckStatus = submittedDomains
    ? (prefsSubmitted ? 'unconfirmed' : 'not_submitted')
    : 'unconfirmed';
  const unconfirmedSkills: DomainAckStatus = submittedDomains
    ? (skillsSubmitted ? 'unconfirmed' : 'not_submitted')
    : 'unconfirmed';

  const ambiguous = (correlationId?: string): ClassifiedStateSyncAck => ({
    ackOutcome: 'AMBIGUOUS',
    accepted: false,
    globalAcceptedWrite: false,
    staleIgnored: false,
    partial: false,
    noOp: false,
    revision: null,
    appliedSessionIds: [],
    hasAppliedSessionIdsContract: false,
    hasStaleSessionIdsContract: false,
    staleSessionIds: [],
    prefsAck: unconfirmedPrefs,
    skillsAck: unconfirmedSkills,
    ...(correlationId ? { correlationId } : {}),
  });

  if (resp === null || resp === undefined || typeof resp !== 'object' || Array.isArray(resp)) {
    return ambiguous();
  }

  const r = resp as Record<string, unknown>;
  const correlationId = typeof r.correlationId === 'string' && r.correlationId.trim()
    ? r.correlationId.trim()
    : undefined;

  const booleanFields = ['success', 'acceptedWrite', 'staleIgnored', 'noOp', 'partial', 'conflict'] as const;
  for (const field of booleanFields) {
    if (r[field] !== undefined && typeof r[field] !== 'boolean') {
      return ambiguous(correlationId);
    }
  }

  let parsedRev: number | null = null;
  if (r.revision !== undefined && r.revision !== null) {
    if (
      typeof r.revision !== 'number' ||
      !Number.isFinite(r.revision) ||
      r.revision < 0 ||
      Math.floor(r.revision) !== r.revision
    ) {
      return ambiguous(correlationId);
    }
    parsedRev = r.revision;
  }

  const isNonEmptyStringArray = (val: unknown): val is string[] =>
    Array.isArray(val) && val.every((item) => typeof item === 'string' && item.trim().length > 0);

  if (r.appliedSessionIds !== undefined && !isNonEmptyStringArray(r.appliedSessionIds)) {
    return ambiguous(correlationId);
  }
  if (r.staleSessionIds !== undefined && !isNonEmptyStringArray(r.staleSessionIds)) {
    return ambiguous(correlationId);
  }

  const hasAppliedSessionIdsContract = Array.isArray(r.appliedSessionIds);
  const rawAppliedIds = hasAppliedSessionIdsContract ? (r.appliedSessionIds as string[]) : [];
  const hasStaleSessionIdsContract = Array.isArray(r.staleSessionIds);
  const rawStaleIds = hasStaleSessionIdsContract ? (r.staleSessionIds as string[]) : [];

  // Deduplicate session IDs preserving order so duplicates never cause extra applications.
  const appliedSessionIds = Array.from(new Set(rawAppliedIds));
  const staleSessionIds = Array.from(new Set(rawStaleIds));
  const appliedSet = new Set(appliedSessionIds);
  const staleSet = new Set(staleSessionIds);

  // Conflicting session IDs appearing in both applied and stale lists fail closed.
  for (const id of appliedSessionIds) {
    if (staleSet.has(id)) {
      return ambiguous(correlationId);
    }
  }

  const hasExplicitTargets = Array.isArray(targetSessionIds);
  const canonicalTargets = hasExplicitTargets
    ? Array.from(
        new Set(targetSessionIds.filter((id) => typeof id === 'string' && id.trim().length > 0)),
      )
    : [];
  const targetSet = new Set(canonicalTargets);
  const targetMarkedStale = canonicalTargets.some((id) => staleSet.has(id));
  const hasUnknownApplied =
    hasExplicitTargets && hasAppliedSessionIdsContract && appliedSessionIds.some((id) => !targetSet.has(id));

  const success = r.success as boolean | undefined;
  const acceptedWrite = r.acceptedWrite as boolean | undefined;
  const staleIgnored = r.staleIgnored as boolean | undefined;
  const noOp = r.noOp as boolean | undefined;
  const partial = Boolean(r.partial);
  const conflict = r.conflict as boolean | undefined;

  // Reject impossible unknown session IDs in appliedSessionIds when targets were explicitly provided
  // (UserController only emits IDs that were present in the submitted sessions array).
  // Exception: if every explicit target was rejected as stale and zero targets were applied,
  // fail closed below as STALE_IGNORED with filtered appliedSessionIds: [] (ACK-01 compatibility).
  const isTargetOnlyStaleWithSiblingApplied =
    hasUnknownApplied &&
    targetMarkedStale &&
    staleIgnored !== true &&
    appliedSessionIds.every((id) => !targetSet.has(id));

  if (hasUnknownApplied && !isTargetOnlyStaleWithSiblingApplied) {
    return ambiguous(correlationId);
  }

  // Reject contradictory write-confirmation combinations fail-closed as AMBIGUOUS.
  // Under UserController.ts:1915-1937, `acceptedWrite:true && staleIgnored:true` is ONLY
  // legitimate when: success !== false, noOp !== true, conflict !== true, partial !== true,
  // both appliedSessionIds & staleSessionIds arrays are present, appliedSessionIds is EMPTY,
  // and staleSessionIds is NON-EMPTY (proving nonSessionMutated === true while all sessions were stale).
  const isLegitimateMixedNonSessionWithAllSessionsStale =
    acceptedWrite === true &&
    staleIgnored === true &&
    success !== false &&
    noOp !== true &&
    conflict !== true &&
    partial !== true &&
    hasAppliedSessionIdsContract &&
    hasStaleSessionIdsContract &&
    appliedSessionIds.length === 0 &&
    staleSessionIds.length > 0;

  if (
    (acceptedWrite === true && (success === false || noOp === true || conflict === true)) ||
    (acceptedWrite === true && staleIgnored === true && !isLegitimateMixedNonSessionWithAllSessionsStale) ||
    (acceptedWrite === true && hasStaleSessionIdsContract && !hasAppliedSessionIdsContract) ||
    (success === true && conflict === true) ||
    (acceptedWrite === false && success === true && noOp !== true && staleIgnored !== true)
  ) {
    return ambiguous(correlationId);
  }

  const base = {
    partial,
    revision: parsedRev,
    appliedSessionIds,
    hasAppliedSessionIdsContract,
    hasStaleSessionIdsContract,
    staleSessionIds,
    ...(correlationId ? { correlationId } : {}),
  };

  if (isTargetOnlyStaleWithSiblingApplied) {
    return {
      ...base,
      appliedSessionIds: [],
      staleSessionIds: staleSessionIds.filter((id) => targetSet.has(id)),
      ackOutcome: 'STALE_IGNORED',
      accepted: false,
      globalAcceptedWrite: false,
      staleIgnored: true,
      noOp: Boolean(noOp),
      prefsAck: submittedDomains ? (prefsSubmitted ? 'stale_ignored' : 'not_submitted') : 'unconfirmed',
      skillsAck: submittedDomains ? (skillsSubmitted ? 'stale_ignored' : 'not_submitted') : 'unconfirmed',
    };
  }

  const hasSessionAckContract = hasAppliedSessionIdsContract || hasStaleSessionIdsContract;
  const targetMissingFromApplied =
    hasSessionAckContract &&
    canonicalTargets.length > 0 &&
    canonicalTargets.some((id) => !appliedSet.has(id));

  // Confirmed write (either acceptedWrite:true OR legacy { success:true } with no contradictions/stale).
  const isConfirmedGlobalWrite =
    acceptedWrite === true ||
    (acceptedWrite === undefined && success === true && staleIgnored !== true && noOp !== true);

  if (isConfirmedGlobalWrite) {
    // Domain proof strictly per UserController.ts:1915-1937:
    // nonSessionMutated is proven ONLY when appliedSessionIds is empty (either zero target
    // sessions OR explicit appliedSessionIds:[] contract) AND a single non-session domain
    // was submitted without deletes/apiKeys/fullSync ambiguity.
    const canProveNonSession =
      submittedDomains !== undefined &&
      appliedSessionIds.length === 0 &&
      !hasOtherNonSession &&
      (canonicalTargets.length === 0 || hasAppliedSessionIdsContract);

    const prefsAck: DomainAckStatus = submittedDomains
      ? (prefsSubmitted
          ? (canProveNonSession && !skillsSubmitted ? 'confirmed' : 'unconfirmed')
          : 'not_submitted')
      : 'unconfirmed';
    const skillsAck: DomainAckStatus = submittedDomains
      ? (skillsSubmitted
          ? (canProveNonSession && !prefsSubmitted ? 'confirmed' : 'unconfirmed')
          : 'not_submitted')
      : 'unconfirmed';

    const hasPartialOrStaleOutcome =
      isLegitimateMixedNonSessionWithAllSessionsStale ||
      staleIgnored === true ||
      targetMarkedStale ||
      (staleSessionIds.length > 0 && !hasExplicitTargets) ||
      targetMissingFromApplied;

    return {
      ...base,
      ackOutcome: hasPartialOrStaleOutcome ? 'PARTIAL_ACCEPTED' : 'ACCEPTED',
      accepted: !hasPartialOrStaleOutcome,
      globalAcceptedWrite: true,
      staleIgnored: staleIgnored === true,
      noOp: false,
      prefsAck,
      skillsAck,
      ...(r.timingsMs && typeof r.timingsMs === 'object' ? { timingsMs: r.timingsMs as Record<string, unknown> } : {}),
    };
  }

  // Legacy HTTP 200 `{ success: true, staleIgnored: true }` (acceptedWrite omitted) stays STALE_IGNORED (R56.2-b).
  if (staleIgnored === true || targetMarkedStale) {
    return {
      ...base,
      ackOutcome: 'STALE_IGNORED',
      accepted: false,
      globalAcceptedWrite: false,
      staleIgnored: true,
      noOp: Boolean(noOp),
      prefsAck: submittedDomains ? (prefsSubmitted ? 'stale_ignored' : 'not_submitted') : 'unconfirmed',
      skillsAck: submittedDomains ? (skillsSubmitted ? 'stale_ignored' : 'not_submitted') : 'unconfirmed',
    };
  }

  if (noOp === true && appliedSessionIds.length === 0) {
    return {
      ...base,
      ackOutcome: 'NO_OP',
      accepted: false,
      globalAcceptedWrite: false,
      staleIgnored: false,
      noOp: true,
      prefsAck: unconfirmedPrefs,
      skillsAck: unconfirmedSkills,
    };
  }

  if (targetMissingFromApplied) {
    return {
      ...base,
      ackOutcome: 'REJECTED',
      accepted: false,
      globalAcceptedWrite: false,
      staleIgnored: false,
      noOp: Boolean(noOp),
      prefsAck: submittedDomains ? (prefsSubmitted ? 'rejected' : 'not_submitted') : 'unconfirmed',
      skillsAck: submittedDomains ? (skillsSubmitted ? 'rejected' : 'not_submitted') : 'unconfirmed',
    };
  }

  if (acceptedWrite === false || success === false || conflict === true) {
    return {
      ...base,
      ackOutcome: 'REJECTED',
      accepted: false,
      globalAcceptedWrite: false,
      staleIgnored: false,
      noOp: false,
      prefsAck: submittedDomains ? (prefsSubmitted ? 'rejected' : 'not_submitted') : 'unconfirmed',
      skillsAck: submittedDomains ? (skillsSubmitted ? 'rejected' : 'not_submitted') : 'unconfirmed',
    };
  }

  return ambiguous(correlationId);
}

export interface SerializedStateSyncQueueOptions {
  initialSyncedRevision?: number;
  /** Per-request timeout ceiling so a hung request never deadlocks the queue (R2-11.3). */
  timeoutMs?: number;
}

export const DEFAULT_STATE_SYNC_TIMEOUT_MS = 15_000;

/**
 * Pure FIFO serialized writer for `/api/user/state` PUT calls.
 * Guarantees out-of-order HTTP arrival cannot occur, checks per-session
 * acknowledgement (`appliedSessionIds` / `staleSessionIds`), enforces a bounded
 * per-request timeout so one hung PUT cannot block subsequent writes, and refuses
 * to advance `syncedRevision` when the server rejects, ignores, or omits confirmation
 * (R56.2, R2-06, R2-11.3, PREF-01A-F02).
 */
export function createSerializedStateSyncQueue<TPayload extends { clientRevision: number }>(
  sender: (payload: TPayload, signal?: AbortSignal) => Promise<StateSyncResponse>,
  initialSyncedRevisionOrOptions: number | SerializedStateSyncQueueOptions = 0,
) {
  const opts: SerializedStateSyncQueueOptions =
    typeof initialSyncedRevisionOrOptions === 'number'
      ? { initialSyncedRevision: initialSyncedRevisionOrOptions }
      : initialSyncedRevisionOrOptions;

  let chain: Promise<void> = Promise.resolve();
  let syncedRevision = opts.initialSyncedRevision ?? 0;
  let epoch = 0;
  let inFlightCount = 0;
  let pendingCount = 0;
  let activeAbortCtrl: AbortController | null = null;
  const latestByCoalesceKey = new Map<string, number>();
  const defaultTimeoutMs = opts.timeoutMs ?? DEFAULT_STATE_SYNC_TIMEOUT_MS;

  return {
    enqueue(
      payload: TPayload,
      enqueueOptions?: {
        targetSessionIds?: string[];
        timeoutMs?: number;
        coalesceKey?: string;
        submittedDomains?: SubmittedSyncDomains;
        onBeforeDispatch?: () => void;
      },
    ): Promise<StateSyncResult> {
      const enqueuedEpoch = epoch;
      const targetSessionIds = enqueueOptions?.targetSessionIds;
      const submittedDomains = enqueueOptions?.submittedDomains;
      const timeoutMs = enqueueOptions?.timeoutMs ?? defaultTimeoutMs;
      const coalesceKey = enqueueOptions?.coalesceKey;
      const coalesceToken = coalesceKey ? payload.clientRevision : undefined;
      if (coalesceKey && coalesceToken !== undefined) {
        latestByCoalesceKey.set(coalesceKey, coalesceToken);
      }
      pendingCount += 1;
      recordSyncDiagnostic({
        event: 'SYNC_BATCH_ENQUEUED',
        source: 'client_queue',
        epoch: enqueuedEpoch,
        clientRev: payload.clientRevision,
        coalesceKey: coalesceKey ?? 'none',
        domain: classifySyncDomain({
          prefsDirty: submittedDomains?.prefsDirty,
          skillsDirty: submittedDomains?.skillsDirty,
          sessionCount: targetSessionIds?.length ?? 0,
          hasAuthoritativeDelete: submittedDomains?.hasAuthoritativeDelete,
          isFullSync: submittedDomains?.isFullSync,
        }),
        phase: 'queued',
        prefsDirty: submittedDomains?.prefsDirty,
        skillsDirty: submittedDomains?.skillsDirty,
        sessionCount: targetSessionIds?.length ?? 0,
      });

      return new Promise<StateSyncResult>((resolve) => {
        const nextTask = async () => {
          pendingCount = Math.max(0, pendingCount - 1);

          if (enqueuedEpoch !== epoch) {
            resolve({
              ackOutcome: 'OBSOLETE_RESPONSE',
              accepted: false,
              staleIgnored: false,
              partial: false,
              noOp: true,
              timedOut: false,
              revision: null,
              appliedSessionIds: [],
              staleSessionIds: [],
              error: new Error('Sync cancelled due to account switch.'),
            });
            return;
          }

          // Skip superseded queued snapshots with the same coalesceKey (R4-07/R4-08)
          if (
            coalesceKey &&
            coalesceToken !== undefined &&
            latestByCoalesceKey.get(coalesceKey) !== coalesceToken
          ) {
            recordSyncDiagnostic({
              event: 'SYNC_BATCH_SUPERSEDED',
              source: 'client_queue',
              epoch: enqueuedEpoch,
              clientRev: payload.clientRevision,
              coalesceKey,
              outcome: 'NO_OP',
              reason: 'superseded_same_key',
              phase: 'settled',
            });
            resolve({
              ackOutcome: 'NO_OP',
              accepted: false,
              staleIgnored: false,
              partial: false,
              noOp: true,
              timedOut: false,
              revision: syncedRevision,
              appliedSessionIds: [],
              staleSessionIds: [],
            });
            return;
          }

          const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          activeAbortCtrl = abortCtrl;
          inFlightCount += 1;
          let timedOut = false;
          let timer: ReturnType<typeof setTimeout> | undefined;

          try {
            const timeoutPromise = new Promise<never>((_, reject) => {
              if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
                timer = setTimeout(() => {
                  timedOut = true;
                  abortCtrl?.abort();
                  const err = new Error(`State sync timed out after ${timeoutMs}ms.`);
                  err.name = 'SyncTimeoutError';
                  reject(err);
                }, timeoutMs);
              }
            });

            enqueueOptions?.onBeforeDispatch?.();
            const resp = await Promise.race([
              sender(payload, abortCtrl?.signal),
              timeoutPromise,
            ]);

            if (enqueuedEpoch !== epoch) {
              resolve({
                ackOutcome: 'OBSOLETE_RESPONSE',
                accepted: false,
                staleIgnored: false,
                partial: false,
                noOp: true,
                timedOut: false,
                revision: null,
                appliedSessionIds: [],
                staleSessionIds: [],
                error: new Error('Sync result discarded after account switch.'),
              });
              return;
            }

            const classified = classifyStateSyncResponse(resp, targetSessionIds, submittedDomains);
            recordSyncDiagnostic({
              event: 'SYNC_ACK_CLASSIFIED',
              source: 'client_queue',
              epoch: enqueuedEpoch,
              clientRev: payload.clientRevision,
              serverRevAfter: classified.revision,
              correlationId: classified.correlationId,
              outcome: classified.ackOutcome,
              prefsAck: classified.prefsAck,
              skillsAck: classified.skillsAck,
              appliedSessionCount: classified.appliedSessionIds.length,
              staleSessionCount: classified.staleSessionIds.length,
              reason: classifyClientStaleReason(classified),
              stalenessCategory: classifyClientStalenessCategory(classified),
              evidenceLevel: 'client_observed',
              globalAcceptedWrite: classified.globalAcceptedWrite,
              noOp: classified.noOp,
              partial: classified.partial,
              phase: 'settled',
            });
            if (
              classified.globalAcceptedWrite &&
              classified.revision !== null &&
              classified.revision > syncedRevision
            ) {
              syncedRevision = classified.revision;
            }

            resolve({
              ackOutcome: classified.ackOutcome,
              accepted: classified.accepted,
              globalAcceptedWrite: classified.globalAcceptedWrite,
              staleIgnored: classified.staleIgnored,
              partial: classified.partial,
              noOp: classified.noOp,
              timedOut: false,
              revision: classified.revision,
              appliedSessionIds: classified.appliedSessionIds,
              hasAppliedSessionIdsContract: classified.hasAppliedSessionIdsContract,
              hasStaleSessionIdsContract: classified.hasStaleSessionIdsContract,
              staleSessionIds: classified.staleSessionIds,
              prefsAck: classified.prefsAck,
              skillsAck: classified.skillsAck,
              ...(classified.correlationId ? { correlationId: classified.correlationId } : {}),
              ...(classified.timingsMs ? { timingsMs: classified.timingsMs } : {}),
            });
          } catch (error) {
            const catchOutcome = enqueuedEpoch !== epoch ? 'OBSOLETE_RESPONSE' : 'TRANSPORT_FAILURE';
            if (enqueuedEpoch === epoch) {
              recordSyncDiagnostic({
                event: 'SYNC_ACK_CLASSIFIED',
                source: 'client_queue',
                epoch: enqueuedEpoch,
                clientRev: payload.clientRevision,
                outcome: catchOutcome,
                reason: 'failed',
                evidenceLevel: 'client_observed',
                phase: 'settled',
              });
            }
            resolve({
              ackOutcome: catchOutcome,
              accepted: false,
              staleIgnored: false,
              partial: false,
              noOp: enqueuedEpoch !== epoch,
              timedOut,
              revision: null,
              appliedSessionIds: [],
              staleSessionIds: [],
              error,
            });
          } finally {
            inFlightCount = Math.max(0, inFlightCount - 1);
            if (activeAbortCtrl === abortCtrl) {
              activeAbortCtrl = null;
            }
            if (timer !== undefined) {
              clearTimeout(timer);
            }
          }
        };

        // Always advance the chain even if a task throws unexpectedly (never deadlock).
        chain = chain.then(nextTask, nextTask);
      });
    },
    getSyncedRevision(): number {
      return syncedRevision;
    },
    getInFlightCount(): number {
      return inFlightCount;
    },
    getPendingCount(): number {
      return pendingCount;
    },
    syncFromServer(serverRevision: number): void {
      if (Number.isFinite(serverRevision) && serverRevision > syncedRevision) {
        syncedRevision = Math.floor(serverRevision);
      }
    },
    resetForAccountSwitch(): void {
      epoch += 1;
      syncedRevision = 0;
      latestByCoalesceKey.clear();
      activeAbortCtrl?.abort();
      activeAbortCtrl = null;
    },
  };
}

export interface SafeBrowserRecoveryRecord {
  userId: string;
  sessionId: string;
  updatedAt: number;
  messages: Array<Omit<Message, 'thinkingContent' | 'attachments'>>;
}

/**
 * Builds a minimal, user+session scoped recovery record free of credentials,
 * API keys, attachment binaries, and raw `thinkingContent` (R56.2, R56.3, R58.1).
 */
export function buildSafeRecoveryRecord(
  userId: string,
  sessionId: string,
  messages: Message[],
  updatedAt: number = Date.now(),
): SafeBrowserRecoveryRecord {
  return {
    userId,
    sessionId,
    updatedAt,
    messages: (messages || []).map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      ...(m.modelName ? { modelName: m.modelName } : {}),
      ...(m.isFallback ? { isFallback: true } : {}),
      ...(m.stopped ? { stopped: true } : {}),
      ...(m.stoppedReason ? { stoppedReason: m.stoppedReason } : {}),
      ...(m.error ? { error: m.error } : {}),
      ...(typeof m.errorStatus === 'number' ? { errorStatus: m.errorStatus } : {}),
      ...(m.editHistory && m.editHistory.length > 0 ? { editHistory: [...m.editHistory] } : {}),
      ...(typeof m.activeVersionIndex === 'number' ? { activeVersionIndex: m.activeVersionIndex } : {}),
      ...(typeof m.thoughtDurationSeconds === 'number' ? { thoughtDurationSeconds: m.thoughtDurationSeconds } : {}),
      ...(m.generationId ? { generationId: m.generationId } : {}),
      ...(m.generationPhase ? { generationPhase: m.generationPhase } : {}),
      ...(typeof m.rating === 'number' ? { rating: m.rating } : {}),
      ...(m.interactionType ? { interactionType: m.interactionType } : {}),
      ...(m.messageRole ? { messageRole: m.messageRole } : {}),
      ...(m.messageKind ? { messageKind: m.messageKind } : {}),
      ...(m.responseCode ? { responseCode: m.responseCode } : {}),
      ...(m.surface ? { surface: m.surface } : {}),
    })),
  };
}

/**
 * Authoritative cancellation ownership record (R7.5-01).
 * Prevents cross-session aborts, stale run cleanup removing newer controllers,
 * and non-string UI event objects (e.g., React MouseEvent) from becoming session IDs.
 */
export interface CancellationTarget {
  readonly sessionId: string;
  readonly runId: number;
  readonly controller: AbortController;
}

export function resolveStopSessionId(
  targetSessionId: unknown,
  currentSessionId: string | null | undefined,
): string | undefined {
  if (typeof targetSessionId === 'string' && targetSessionId.trim().length > 0) {
    return targetSessionId.trim();
  }
  if (typeof currentSessionId === 'string' && currentSessionId.trim().length > 0) {
    return currentSessionId.trim();
  }
  return undefined;
}

export class GenerationCancellationRegistry {
  private readonly byRunId = new Map<number, CancellationTarget>();
  private readonly bySessionId = new Map<string, CancellationTarget>();

  public register(sessionId: string, runId: number, controller: AbortController): CancellationTarget {
    const target: CancellationTarget = Object.freeze({ sessionId, runId, controller });
    this.byRunId.set(runId, target);
    this.bySessionId.set(sessionId, target);
    return target;
  }

  public getForRun(sessionId: string, runId: number): CancellationTarget | undefined {
    const target = this.byRunId.get(runId);
    if (!target || target.sessionId !== sessionId) return undefined;
    return target;
  }

  public getActiveForSession(sessionId: string): CancellationTarget | undefined {
    return this.bySessionId.get(sessionId);
  }

  /**
   * Aborts strictly the controller owned by `(sessionId, runId)`.
   * Idempotent: returns `didAbort: false` when absent or already aborted.
   */
  public abortRun(
    sessionId: string,
    runId: number,
  ): { target: CancellationTarget | undefined; didAbort: boolean } {
    const target = this.getForRun(sessionId, runId);
    if (!target) {
      return { target: undefined, didAbort: false };
    }
    this.release(sessionId, runId, target.controller);
    if (target.controller.signal.aborted) {
      return { target, didAbort: false };
    }
    target.controller.abort();
    return { target, didAbort: true };
  }

  /**
   * Removes ownership entries ONLY when identity still matches the target generation.
   * Prevents a completing/stopping run A1 from removing a newer run A2's controller.
   */
  public release(sessionId: string, runId: number, controller?: AbortController): boolean {
    let removed = false;
    const runEntry = this.byRunId.get(runId);
    if (
      runEntry &&
      runEntry.sessionId === sessionId &&
      (controller === undefined || runEntry.controller === controller)
    ) {
      this.byRunId.delete(runId);
      removed = true;
    }
    const sessionEntry = this.bySessionId.get(sessionId);
    if (
      sessionEntry &&
      sessionEntry.runId === runId &&
      (controller === undefined || sessionEntry.controller === controller)
    ) {
      this.bySessionId.delete(sessionId);
      removed = true;
    }
    return removed;
  }

  /**
   * Intentional account-level teardown (logout / account switch only).
   * Never invoked by normal user Stop actions.
   */
  public abortAllForAccountReset(): number {
    const targets = Array.from(this.byRunId.values());
    this.byRunId.clear();
    this.bySessionId.clear();
    let abortedCount = 0;
    for (const target of targets) {
      if (!target.controller.signal.aborted) {
        target.controller.abort();
        abortedCount++;
      }
    }
    return abortedCount;
  }

  public getRegisteredCount(): number {
    return this.byRunId.size;
  }
}

