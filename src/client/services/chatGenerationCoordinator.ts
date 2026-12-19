import type { ChatSession, Message } from './chatSessionManager';

export interface GenerationBinding {
  readonly runId: number;
  readonly requestId: string;
  readonly sessionId: string;
  readonly userMessageId: string;
  readonly assistantMessageId: string;
  readonly baseMessages: readonly Message[];
  readonly startedAt: number;
}

export interface GenerationProgressSnapshot {
  content: string;
  thinkingContent: string;
  modelName?: string;
  isFallback?: boolean;
}

export interface FinalizedGenerationResult {
  readonly binding: GenerationBinding;
  readonly outcome: 'completed' | 'stopped' | 'error';
  readonly messages: Message[];
  readonly shouldPersist: boolean;
  readonly alreadyFinalized: boolean;
}

export const MAX_KEEPALIVE_PAYLOAD_BYTES = 60_000;

/**
 * Pure, framework-agnostic coordinator ensuring every streaming generation is bound to its
 * immutable originating conversation/message IDs, finalizes idempotently at most once,
 * and never corrupts another conversation after rapid navigation.
 */
export class ChatGenerationCoordinator {
  private readonly bindings = new Map<number, GenerationBinding>();
  private readonly progress = new Map<number, GenerationProgressSnapshot>();
  private readonly finalized = new Set<number>();
  private activeRunId = 0;

  public start(params: {
    sessionId: string;
    userMessageId: string;
    assistantMessageId: string;
    baseMessages: Message[];
    modelName?: string;
  }): GenerationBinding {
    const runId = ++this.activeRunId;
    const binding: GenerationBinding = Object.freeze({
      runId,
      requestId: `req-${Date.now()}-${runId}`,
      sessionId: params.sessionId,
      userMessageId: params.userMessageId,
      assistantMessageId: params.assistantMessageId,
      baseMessages: Object.freeze(params.baseMessages.map((m) => ({ ...m }))),
      startedAt: Date.now(),
    });
    this.bindings.set(runId, binding);
    this.progress.set(runId, {
      content: '',
      thinkingContent: '',
      modelName: params.modelName,
      isFallback: false,
    });
    return binding;
  }

  public getCurrentRunId(): number {
    return this.activeRunId;
  }

  public isActive(runId: number): boolean {
    return runId === this.activeRunId && !this.finalized.has(runId);
  }

  public isFinalized(runId: number): boolean {
    return this.finalized.has(runId);
  }

  public getBinding(runId: number): GenerationBinding | undefined {
    return this.bindings.get(runId);
  }

  public recordModelSwitch(runId: number, modelName: string, isFallback: boolean): boolean {
    if (this.finalized.has(runId)) return false;
    const snap = this.progress.get(runId);
    if (!snap) return false;
    snap.modelName = modelName;
    snap.isFallback = isFallback;
    return true;
  }

  public recordChunk(runId: number, content: string, thinkingContent?: string, modelName?: string): boolean {
    if (this.finalized.has(runId)) return false;
    const snap = this.progress.get(runId);
    if (!snap) return false;
    snap.content = content;
    if (typeof thinkingContent === 'string' && thinkingContent.trim()) {
      snap.thinkingContent = thinkingContent;
    }
    if (modelName && !snap.isFallback) {
      snap.modelName = modelName;
    }
    return true;
  }

  public getProgress(runId: number): GenerationProgressSnapshot | undefined {
    const snap = this.progress.get(runId);
    return snap ? { ...snap } : undefined;
  }

  public finalize(
    runId: number,
    outcome: 'completed' | 'stopped' | 'error',
    override?: {
      content?: string;
      thinkingContent?: string;
      errorMessage?: Message;
      modelName?: string;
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

    this.finalized.add(runId);
    const snap = this.progress.get(runId);
    const finalContent =
      typeof override?.content === 'string' && override.content.trim().length > 0
        ? override.content
        : snap?.content || '';
    const finalThinking =
      typeof override?.thinkingContent === 'string' && override.thinkingContent.trim().length > 0
        ? override.thinkingContent
        : snap?.thinkingContent || '';
    const finalModelName = override?.modelName || snap?.modelName;

    const base = deduplicateSessionMessages([...binding.baseMessages]);
    let nextMessages: Message[] = base;

    if (outcome === 'error' && override?.errorMessage) {
      nextMessages = deduplicateSessionMessages([...base, override.errorMessage]);
    } else if (finalContent.trim().length > 0 || finalThinking.trim().length > 0) {
      const assistantMsg: Message = {
        id: binding.assistantMessageId,
        role: 'model',
        content: finalContent,
        ...(finalThinking ? { thinkingContent: finalThinking } : {}),
        ...(finalModelName ? { modelName: finalModelName } : {}),
        ...(snap?.isFallback ? { isFallback: true } : {}),
        ...(outcome === 'stopped' ? { stopped: true } : {}),
        interactionType: 'CHAT',
        messageRole: 'ASSISTANT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: outcome === 'error' ? 'CHAT_ERROR' : 'CHAT_FINAL',
        surface: 'CHAT',
      };
      nextMessages = deduplicateSessionMessages([...base, assistantMsg]);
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

export function deduplicateSessionMessages(messages: Message[]): Message[] {
  const seenIds = new Set<string>();
  const out: Message[] = [];
  for (const m of messages) {
    if (!m || !m.id) continue;
    if (
      m.role === 'model' &&
      !m.content?.trim() &&
      !m.thinkingContent?.trim() &&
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
  const updatedSession: ChatSession = {
    id: targetSessionId,
    title: forcedTitle || (existing ? existing.title : defaultTitle) || 'Chat Session',
    messages: deduped,
    updatedAt: now,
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
 * (never credentials, API keys, or unrelated settings/skills) and bounded below
 * the standard 64KB browser keepalive ceiling.
 */
export function buildKeepaliveSessionsPayload(
  sessions: ChatSession[],
  maxBytes: number = MAX_KEEPALIVE_PAYLOAD_BYTES,
): { body: string; sessionCount: number; byteLength: number; omittedOlder: boolean } | null {
  if (!Array.isArray(sessions) || sessions.length === 0) return null;

  const sorted = [...sessions].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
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

  const included: ReturnType<typeof sanitizeSession>[] = [];
  for (let i = 0; i < sorted.length; i++) {
    included.push(sanitizeSession(sorted[i]));
    const candidate = JSON.stringify({ sessions: included });
    if (measureBytes(candidate) > maxBytes) {
      included.pop();
      break;
    }
  }

  if (included.length === 0 || included.length < sorted.length) {
    // Do not send a truncated sessions list to a full-replace PUT /api/user/state endpoint;
    // rely on normal debounced/immediate persistence instead of risking deletion of older sessions.
    return null;
  }

  const body = JSON.stringify({ sessions: included });
  return {
    body,
    sessionCount: included.length,
    byteLength: measureBytes(body),
    omittedOlder: false,
  };
}
