import React, { useEffect, useRef, useMemo } from "react";
import { ChatSession, Message } from "@/services/chatSessionManager";
import { githubService } from "@/services/githubService";
import { geminiService, DEFAULT_SKILLS, PROVIDER_CONFIGS, ChatStreamInterruptedError } from "@/services/geminiService";

import { apiClient } from "@/services/apiClient";
import { transparencyLogger, thinkingStore } from "@/utils/transparencyLogger";
import { Attachment } from "@/services/chatSessionManager";
import JSZip from "jszip";
import { useDropzone } from "react-dropzone";
import { storageService } from "@/services/storageService";
import { ModelId } from "@/services/types";
import { GoalPlanningService } from "../../server/services/agentIntegration/planning/GoalPlanningService";
import { diagnoseAgentError } from "../utils/agentErrorDiagnostics";
import {
  captureRequestExecutionSnapshot,
  clearLegacyGlobalModelPreference,
  normalizeProviderName,
  pickBestModelForContext,
  readScopedModelPreference,
  writeScopedModelPreference,
} from "@/services/modelSelectionPolicy";
import {
  ChatGenerationCoordinator,
  GenerationCancellationRegistry,
  MAX_KEEPALIVE_PAYLOAD_BYTES,
  buildKeepaliveSessionsPayload,
  resolveKeepaliveFlushPlan,
  classifyKeepaliveResponse,
  createKeepaliveDeduplicationTracker,
  createExplicitModelIntentTracker,
  isModelOnlyPreferenceChange,
  shouldDispatchModelSyncImmediately,
  shouldDispatchPreferenceSyncImmediately,
  buildSafeRecoveryRecord,
  createSerializedStateSyncQueue,
  deduplicateSessionMessages,
  mergeMessagesIntoSessionList,
  resolveStopSessionId,
  type ExplicitModelIntentTracker,
  type PreferenceSnapshotForDispatch,
  type StateSyncResponse,
} from "@/services/chatGenerationCoordinator";
import {
  createAdaptiveRevealController,
  type AdaptiveRevealController,
} from "../../shared/adaptiveReveal";
import {
  isMaskedApiKey,
  stripInternalMetaAttachments,
} from "../../shared/streamingProtocol";
import { getSharedSessionSyncTracker } from "@/services/incrementalSyncTracker";
import {
  ClientLatencyTracker,
  clearChatDiagnostics,
  recordChatDiagnostics,
  registerLatencyTracker,
  unregisterLatencyTracker,
} from "@/services/latencyDiagnostics";
import {
  RunScopedSupersessionTracker,
  clearPersistenceDiagnostics,
  recordPersistenceDiagnostics,
  type PersistenceOperationType,
  type SupersededTargetDescriptor,
} from "../../shared/persistenceDiagnostics";
import {
  classifyClientStaleReason,
  classifyClientStalenessCategory,
  clearSyncDiagnostics,
  recordSyncDiagnostic,
} from "../../shared/syncDiagnostics";

function toUsableCustomKey(key?: string): string | undefined {
  if (typeof key !== "string") return undefined;
  const trimmed = key.trim();
  return trimmed && !isMaskedApiKey(trimmed) ? trimmed : undefined;
}

// Shared across useChatInteractions and useDevEngineEffects so account resets
// and auth failures clear in-flight recovery snapshot version guards cleanly.
const sharedRecoveryVersionBySession = new Map<string, number>();



export function useChatSessions({
  sessions,
  setSessions,
  currentSessionId,
  setCurrentSessionId,
  setMessages,
  setView,
  setShowHistory,
}: {
  sessions: ChatSession[];
  setSessions: React.Dispatch<React.SetStateAction<ChatSession[]>>;
  currentSessionId: string | null;
  setCurrentSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  setView: any;
  setShowHistory: React.Dispatch<React.SetStateAction<boolean>>;
}) {
  const loadSession = (session: ChatSession) => {
    setCurrentSessionId(session.id);
    const cleaned = (session.messages || []).filter(
      (m) =>
        m &&
        (m.role === "user" ||
          m.stopped === true ||
          Boolean(m.error) ||
          Boolean(m.content && m.content.trim()) ||
          m.imageUrl ||
          m.videoUrl ||
          (m.attachments && m.attachments.length > 0)),
    );
    setMessages(cleaned);
    setView("chat");
    setShowHistory(false);
  };

  const createNewSession = () => {
    setCurrentSessionId(null);
    setMessages([]);
    setView("chat");
  };

  const saveCurrentSession = (
    updatedMessages: Message[],
    sessionId?: string,
    forcedTitle?: string,
  ): ChatSession[] | null => {
    if (updatedMessages.length === 0 || !updatedMessages[0]) return null;

    const dedupedMessages = deduplicateSessionMessages(updatedMessages);
    if (dedupedMessages.length === 0 || !dedupedMessages[0]) return null;

    const finalId = sessionId || currentSessionId || `session-${Date.now()}`;
    getSharedSessionSyncTracker().markLocalMutation(finalId);
    const computedNext = mergeMessagesIntoSessionList(
      sessions,
      finalId,
      dedupedMessages,
      forcedTitle,
    );
    setSessions((prev) =>
      mergeMessagesIntoSessionList(prev, finalId, dedupedMessages, forcedTitle),
    );

    if (!currentSessionId && !sessionId) {
      setCurrentSessionId(finalId);
    }
    return computedNext;
  };

  const deleteSession = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    getSharedSessionSyncTracker().removeSession(id);
    const nextSessions = sessions.filter((s) => s.id !== id);
    setSessions((prev) => prev.filter((s) => s.id !== id));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('devgenie:session-deleted', { detail: { sessionId: id, sessions: nextSessions } }));
    }
    if (currentSessionId === id) {
      createNewSession();
    }
  };

  const handleTogglePinSession = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    getSharedSessionSyncTracker().markLocalMutation(id);
    setSessions((prev) =>
      prev.map((s) => (s.id === id ? { ...s, pinned: !s.pinned } : s)),
    );
  };

  return {
    loadSession,
    createNewSession,
    saveCurrentSession,
    deleteSession,
    handleTogglePinSession,
  };
}

export const handleCopyFullChat = async (
  messages: Message[],
  addNotification: (message: string, type?: "info" | "success" | "warning" | "error") => void
) => {
  const text = messages
    .map((m) => `[${m.role.toUpperCase()}]\n${m.content}`)
    .join("\n\n");
  try {
    await navigator.clipboard.writeText(text);
    addNotification("Full chat copied to clipboard", "success");
  } catch (err) {
    addNotification("Failed to copy chat", "error");
  }
};






export function useChatInteractions(options: any) {
  const {
    messages, setMessages,
    input, setInput,
    isLoading, setIsLoading,
    attachments, setAttachments,
    currentSessionId, setCurrentSessionId,
    saveCurrentSession,
    isImageMode, isVideoMode,
    activeKey, currentModel, modelQueueManager,
    addNotification, setValidationStatus,
    abortControllerRef,
    activeSkillIds, customSkills,
    autoScroll, scrollRef,
    useSearch,
    isRepoModalOpen, setIsRepoModalOpen, repoUrl, setRepoUrl,
    editingSessionId, setEditingSessionId, editingSessionTitle, setEditingSessionTitle,
    setSessions, sessions, isEnhancingPrompt, setIsEnhancingPrompt, thinkingMode, user, setCurrentModel, isAutoCompact,
    setView, syncUserStateImmediate, executionMode = 'FAST'
} = options;

  const activeStreamRunIdRef = useRef(0);
  const coordinatorRef = useRef<ChatGenerationCoordinator>(new ChatGenerationCoordinator());
  const cancellationRegistryRef = useRef<GenerationCancellationRegistry>(new GenerationCancellationRegistry());
  const revealControllersByRunRef = useRef<Map<number, AdaptiveRevealController>>(new Map());
  const drainSafetyTimersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const thinkingStartedAtByRunRef = useRef<Map<number, number>>(new Map());
  const latencyTrackersByRunRef = useRef<Map<number, ClientLatencyTracker>>(new Map());
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number | null>(null);
  const currentSessionIdRef = useRef<string | null>(currentSessionId);
  const prevUserIdRef = useRef<string | null>(user?.id ?? null);
  useEffect(() => {
    const nextUserId = user?.id ?? null;
    const prevUserId = prevUserIdRef.current;
    prevUserIdRef.current = nextUserId;
    if (prevUserId !== null && prevUserId !== nextUserId) {
      cancellationRegistryRef.current.abortAllForAccountReset();
      runSupersessionTrackerRef.current.clearAll();
      abortControllerRef.current = null;
    }
  }, [user?.id, abortControllerRef]);
  const messagesRef = useRef<Message[]>(messages || []);
  const sessionsRef = useRef<ChatSession[]>(sessions || []);
  const pendingLocalSessionsAtRef = useRef<number>(0);
  const editingSessionsRef = useRef<Set<string>>(new Set());
  const regeneratingSessionsRef = useRef<Set<string>>(new Set());
  const runSupersessionTrackerRef = useRef<RunScopedSupersessionTracker>(new RunScopedSupersessionTracker());
  currentSessionIdRef.current = currentSessionId;
  messagesRef.current = Array.isArray(messages) ? messages : [];
  // Guard sessionsRef against stale React render snapshots overwriting a synchronous persistSessionSnapshot write.
  if (Array.isArray(sessions)) {
    const incomingMaxUpdated = sessions.reduce((max, s) => Math.max(max, Number(s?.updatedAt || 0)), 0);
    if (incomingMaxUpdated >= pendingLocalSessionsAtRef.current || sessionsRef.current.length === 0) {
      sessionsRef.current = sessions;
    }
  }

  const getPrefersReducedMotion = () => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  };

  const clearDrainSafetyTimer = (runId: number) => {
    const timer = drainSafetyTimersRef.current.get(runId);
    if (timer !== undefined) {
      clearTimeout(timer);
      drainSafetyTimersRef.current.delete(runId);
    }
  };

  const stopRafIfIdle = () => {
    if (revealControllersByRunRef.current.size === 0 && rafIdRef.current !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafIdRef.current);
      }
      rafIdRef.current = null;
      lastFrameTimeRef.current = null;
    }
  };

  const syncTrackerRef = React.useRef(getSharedSessionSyncTracker());

  const writeRecoverySnapshot = (sessionId: string, msgs: Message[], mutationVersion?: number) => {
    const uid = user?.id;
    if (!uid || typeof window === 'undefined') return;
    if (typeof mutationVersion === 'number' && Number.isFinite(mutationVersion)) {
      sharedRecoveryVersionBySession.set(sessionId, mutationVersion);
    } else {
      sharedRecoveryVersionBySession.set(
        sessionId,
        (sharedRecoveryVersionBySession.get(sessionId) ?? 0) + 1,
      );
    }
    try {
      const rec = buildSafeRecoveryRecord(String(uid), sessionId, msgs);
      window.sessionStorage.setItem(`devgenie_recovery_v1:${uid}:${sessionId}`, JSON.stringify(rec));
    } catch {
      // Best-effort browser recovery only; never break chat UX on storage quota errors
    }
  };

  const clearRecoverySnapshot = (sessionId: string, expectedVersion?: number) => {
    const uid = user?.id;
    if (!uid || typeof window === 'undefined') return;
    if (
      typeof expectedVersion === 'number' &&
      sharedRecoveryVersionBySession.get(sessionId) !== expectedVersion
    ) {
      return;
    }
    sharedRecoveryVersionBySession.delete(sessionId);
    try {
      window.sessionStorage.removeItem(`devgenie_recovery_v1:${uid}:${sessionId}`);
    } catch {
      // ignore
    }
  };

  const updateDisplayedMessageForRun = (runId: number, displayedText: string, modelName?: string, phase?: Message['generationPhase']) => {
    const binding = coordinatorRef.current.getBinding(runId);
    if (!binding) return;
    coordinatorRef.current.recordDisplayedText(runId, displayedText);

    if (currentSessionIdRef.current === binding.sessionId) {
      setMessages((prev: Message[]) => {
        const idx = prev.findIndex((m) => m.id === binding.assistantMessageId);
        if (idx === -1) return prev;
        const current = prev[idx];
        if (
          current.content === displayedText &&
          (!phase || current.generationPhase === phase) &&
          (!modelName || current.isFallback || current.modelName === modelName)
        ) {
          return prev;
        }
        const next = [...prev];
        next[idx] = {
          ...current,
          content: displayedText,
          ...(modelName && !current.isFallback ? { modelName } : {}),
          ...(phase ? { generationPhase: phase } : {}),
        };
        return next;
      });
    }
  };

  const persistSessionSnapshot = async (
    targetSessionId: string,
    msgs: Message[],
    forcedTitle?: string,
    options?: {
      writeRecovery?: boolean;
      authoritativeMessages?: boolean;
      latencyTracker?: ClientLatencyTracker;
      operationType?: PersistenceOperationType;
      skipUiStateUpdate?: boolean;
      supersededTargets?: SupersededTargetDescriptor[];
    },
  ): Promise<boolean> => {
    const tracker = syncTrackerRef.current;
    const expectedEpoch = tracker.getCurrentEpoch();
    const dispatchToken = tracker.allocateToken();
    const expectedMutationVersion = tracker.markLocalMutation(targetSessionId);

    const nextSessions = mergeMessagesIntoSessionList(
      sessionsRef.current,
      targetSessionId,
      msgs,
      forcedTitle,
    );
    const targetSession = nextSessions.find((s) => s.id === targetSessionId);

    if (!options?.skipUiStateUpdate) {
      const maxUpdated = nextSessions.reduce((max, s) => Math.max(max, Number(s?.updatedAt || 0)), 0);
      pendingLocalSessionsAtRef.current = Math.max(pendingLocalSessionsAtRef.current, maxUpdated);
      sessionsRef.current = nextSessions;
      setSessions((prev: ChatSession[]) =>
        mergeMessagesIntoSessionList(prev, targetSessionId, msgs, forcedTitle),
      );
    }
    if (options?.writeRecovery !== false) {
      writeRecoverySnapshot(targetSessionId, msgs, expectedMutationVersion);
    }
    const lt = options?.latencyTracker;
    if (syncUserStateImmediate && targetSession) {
      // R7-02: Send ONLY the single changed session with `partial: true` (never the entire history list).
      const payloadSession: any = { ...targetSession };
      if (options?.authoritativeMessages) {
        payloadSession.authoritativeMessages = true;
      }
      if (options?.supersededTargets && options.supersededTargets.length > 0) {
        payloadSession.supersededTargets = options.supersededTargets;
      }
      lt?.markPersistenceStart();
      try {
        const ok = await syncUserStateImmediate({
          partial: true,
          operationType: options?.operationType || 'autosave',
          sessions: [payloadSession],
          targetSessionIds: [targetSessionId],
        });
        if (ok) {
          // R7.1-02: Mark session synced FIRST, and clear local recovery ONLY if neither
          // account epoch nor this session's mutation version advanced while the PUT was in flight.
          const syncedAccepted = tracker.markSessionSynced(payloadSession, user?.id ?? null, {
            expectedEpoch,
            dispatchToken,
            expectedMutationVersion,
          });
          if (
            syncedAccepted &&
            expectedEpoch === tracker.getCurrentEpoch() &&
            sharedRecoveryVersionBySession.get(targetSessionId) === expectedMutationVersion
          ) {
            clearRecoverySnapshot(targetSessionId, expectedMutationVersion);
          }
          lt?.markPersistenceAck();
          if (lt) {
            recordChatDiagnostics(lt.getSnapshot());
          }
        }
        return ok;
      } finally {
        if (lt) {
          unregisterLatencyTracker(lt.getGenerationId());
        }
      }
    }
    if (lt) {
      unregisterLatencyTracker(lt.getGenerationId());
    }
    return false;
  };

  const finalizeGenerationRun = (
    runId: number,
    outcome: 'completed' | 'stopped' | 'interrupted' | 'error',
    override?: {
      content?: string;
      displayedContent?: string;
      thoughtDurationSeconds?: number;
      errorMessage?: Message;
      modelName?: string;
      skipDrain?: boolean;
      afterTransportComplete?: boolean;
    },
  ) => {
    const revealCtrl = revealControllersByRunRef.current.get(runId);

    // R54.1: Separate transport completion from presentation completion.
    // On normal foreground completion with remaining buffered text, drain smoothly across frames
    // instead of calling flushAll(), keeping Stop and draining status active until drained.
    if (
      outcome === 'completed' &&
      !override?.skipDrain &&
      revealCtrl &&
      typeof document !== 'undefined' &&
      !document.hidden &&
      !getPrefersReducedMotion()
    ) {
      revealCtrl.markTransportComplete();
      const snap = revealCtrl.getSnapshot();
      if (!snap.isDrained && !snap.isStopped) {
        coordinatorRef.current.setPhase(runId, 'draining');
        const prog = coordinatorRef.current.getProgress(runId);
        updateDisplayedMessageForRun(runId, snap.displayedText, prog?.modelName, 'draining');
        ensureRevealLoop();
        if (!drainSafetyTimersRef.current.has(runId)) {
          const timer = setTimeout(() => {
            drainSafetyTimersRef.current.delete(runId);
            const activeCtrl = revealControllersByRunRef.current.get(runId);
            if (!activeCtrl || !coordinatorRef.current.isActive(runId)) return;
            const finalText = activeCtrl.flushAll();
            finalizeGenerationRun(runId, 'completed', {
              content: finalText,
              displayedContent: finalText,
              thoughtDurationSeconds: override?.thoughtDurationSeconds,
              modelName: override?.modelName,
              skipDrain: true,
            });
          }, 1000);
          drainSafetyTimersRef.current.set(runId, timer);
        }
        return null;
      }
    }

    clearDrainSafetyTimer(runId);
    revealControllersByRunRef.current.delete(runId);
    stopRafIfIdle();

    let frozenDisplayed = override?.displayedContent;
    if ((outcome === 'stopped' || outcome === 'interrupted') && revealCtrl && typeof frozenDisplayed !== 'string') {
      frozenDisplayed = revealCtrl.stop();
    } else if (outcome === 'completed' && revealCtrl && typeof frozenDisplayed !== 'string') {
      revealCtrl.markTransportComplete();
      frozenDisplayed = revealCtrl.getSnapshot().isDrained
        ? revealCtrl.getSnapshot().displayedText
        : revealCtrl.flushAll();
    }

    const startedAt = thinkingStartedAtByRunRef.current.get(runId);
    thinkingStartedAtByRunRef.current.delete(runId);
    const derivedThoughtDuration =
      typeof override?.thoughtDurationSeconds === 'number'
        ? override.thoughtDurationSeconds
        : startedAt
        ? Math.max(1, Math.round((Date.now() - startedAt) / 1000))
        : undefined;

    const result = coordinatorRef.current.finalize(runId, outcome, {
      ...override,
      ...(typeof derivedThoughtDuration === 'number' ? { thoughtDurationSeconds: derivedThoughtDuration } : {}),
      ...(typeof frozenDisplayed === 'string' ? { displayedContent: frozenDisplayed } : {}),
      ...(outcome === 'completed' && typeof frozenDisplayed === 'string' && !override?.content
        ? { content: frozenDisplayed }
        : {}),
    });
    if (!result || result.alreadyFinalized) {
      return result;
    }
    const { binding } = result;
    cancellationRegistryRef.current.release(binding.sessionId, runId);
    // Update visible message thread ONLY when the user is still viewing the originating session
    if (currentSessionIdRef.current === binding.sessionId) {
      setMessages(result.messages);
      if (coordinatorRef.current.getRunForSession(binding.sessionId) === undefined) {
        setIsLoading(false);
      }
    }
    const runTracker = latencyTrackersByRunRef.current.get(runId);
    latencyTrackersByRunRef.current.delete(runId);
    if (outcome === 'stopped' && runTracker) {
      runTracker.markCancelObserved();
      recordChatDiagnostics(runTracker.getSnapshot());
    }
    // Always persist the originating session cleanly without touching another session's view.
    // R7-03: Distinguish generation outcome (`stopped` / `completed`) from persistence outcome;
    // keep the stopped recovery snapshot until server ACK confirms durability.
    // Consume and ALWAYS clear any run-scoped retry supersession binding on terminal outcome (PRC-02-F01).
    const consumedSupersession = runSupersessionTrackerRef.current.consumeForTerminal({
      runId,
      sessionId: binding.sessionId,
      generationId: binding.generationId,
      outcome,
      messages: result.messages,
    });
    if (result.shouldPersist) {
      const opType: PersistenceOperationType = outcome === 'stopped' ? 'chat_stop' : 'chat_completion';
      void persistSessionSnapshot(binding.sessionId, result.messages, undefined, {
        writeRecovery: true,
        latencyTracker: runTracker,
        operationType: opType,
        ...(opType === 'chat_completion' && consumedSupersession
          ? { supersededTargets: [consumedSupersession] }
          : {}),
      }).then((persistedOk) => {
        if (!persistedOk && outcome === 'stopped') {
          setValidationStatus?.({
            type: 'error',
            operationId: `stop-save:${binding.generationId}`,
            message: 'Response stopped, but server save could not be confirmed. Your stopped text is kept locally for recovery.',
          });
        } else if (persistedOk && outcome === 'stopped') {
          setValidationStatus?.((prev: any) =>
            prev?.operationId === `stop-save:${binding.generationId}` ? null : prev,
          );
        }
      });
    } else if (runTracker) {
      unregisterLatencyTracker(runTracker.getGenerationId());
    }
    coordinatorRef.current.pruneRetainedIds();
    return result;
  };

  const ensureRevealLoop = () => {
    if (rafIdRef.current !== null) return;
    if (typeof requestAnimationFrame !== 'function') {
      // Non-browser / headless fallback: flush immediately
      for (const [runId, ctrl] of Array.from(revealControllersByRunRef.current.entries())) {
        const text = ctrl.flushAll();
        const prog = coordinatorRef.current.getProgress(runId);
        updateDisplayedMessageForRun(runId, text, prog?.modelName, prog?.phase);
        if (ctrl.getSnapshot().isTransportComplete && ctrl.getSnapshot().isDrained) {
          finalizeGenerationRun(runId, 'completed', {
            content: text,
            displayedContent: text,
            skipDrain: true,
          });
        }
      }
      return;
    }

    const tick = (now: number) => {
      const dt = lastFrameTimeRef.current !== null ? now - lastFrameTimeRef.current : 16.67;
      lastFrameTimeRef.current = now;

      for (const [runId, ctrl] of Array.from(revealControllersByRunRef.current.entries())) {
        if (!coordinatorRef.current.isActive(runId)) {
          clearDrainSafetyTimer(runId);
          revealControllersByRunRef.current.delete(runId);
          continue;
        }
        const changed = ctrl.step(dt);
        const snap = ctrl.getSnapshot();
        const prog = coordinatorRef.current.getProgress(runId);
        if (changed) {
          updateDisplayedMessageForRun(runId, snap.displayedText, prog?.modelName, prog?.phase);
        }
        if (snap.isTransportComplete && snap.isDrained) {
          finalizeGenerationRun(runId, 'completed', {
            content: snap.displayedText,
            displayedContent: snap.displayedText,
            skipDrain: true,
          });
        }
      }

      if (revealControllersByRunRef.current.size > 0) {
        rafIdRef.current = requestAnimationFrame(tick);
      } else {
        rafIdRef.current = null;
        lastFrameTimeRef.current = null;
      }
    };

    rafIdRef.current = requestAnimationFrame(tick);
  };

  // Sync loading indicator and live in-flight (or draining) assistant output when switching sessions
  useEffect(() => {
    if (!currentSessionId) {
      setIsLoading(false);
      return;
    }
    const activeRunId = coordinatorRef.current.getRunForSession(currentSessionId);
    if (activeRunId !== undefined) {
      setIsLoading(true);
      const binding = coordinatorRef.current.getBinding(activeRunId);
      const prog = coordinatorRef.current.getProgress(activeRunId);
      if (binding && prog) {
        const liveAssistant: Message = {
          id: binding.assistantMessageId,
          role: 'model',
          content: prog.displayedContent || '',
          ...(typeof prog.thoughtDurationSeconds === 'number' ? { thoughtDurationSeconds: prog.thoughtDurationSeconds } : {}),
          ...(prog.modelName ? { modelName: prog.modelName } : {}),
          ...(prog.isFallback ? { isFallback: true } : {}),
          generationId: binding.generationId,
          generationPhase: prog.phase,
          interactionType: 'CHAT',
          messageRole: 'ASSISTANT',
          messageKind: 'CHAT_RESPONSE',
          responseCode: 'CHAT_FINAL',
          surface: 'CHAT',
        };
        setMessages([...deduplicateSessionMessages([...binding.baseMessages]), liveAssistant]);
      }
    } else {
      setIsLoading(false);
      // R7.5-01: Guard against stale History Archive click closures hiding a
      // generation that finalized in the background right as the user switched back.
      const latestSession = sessionsRef.current.find((s) => s.id === currentSessionId);
      if (latestSession && Array.isArray(latestSession.messages) && latestSession.messages.length > 0) {
        const currentMsgs = messagesRef.current;
        const latestLast = latestSession.messages[latestSession.messages.length - 1];
        const currentLast = currentMsgs[currentMsgs.length - 1];
        if (
          latestSession.messages.length > currentMsgs.length ||
          (latestLast?.id && latestLast.id === currentLast?.id && latestLast.content !== currentLast?.content)
        ) {
          setMessages(latestSession.messages);
        }
      }
    }
  }, [currentSessionId, setIsLoading, setMessages]);

  // Fast-forward hidden tabs and reconcile on visibility return
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      const hidden = Boolean(document.hidden);
      for (const [runId, ctrl] of Array.from(revealControllersByRunRef.current.entries())) {
        ctrl.setHidden(hidden);
        const snap = ctrl.getSnapshot();
        const prog = coordinatorRef.current.getProgress(runId);
        if (!hidden) {
          updateDisplayedMessageForRun(runId, snap.displayedText, prog?.modelName, prog?.phase);
        }
        if (hidden && snap.isTransportComplete && snap.isDrained) {
          finalizeGenerationRun(runId, 'completed', {
            content: snap.displayedText,
            displayedContent: snap.displayedText,
            skipDrain: true,
          });
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      for (const timer of drainSafetyTimersRef.current.values()) {
        clearTimeout(timer);
      }
      drainSafetyTimersRef.current.clear();
    };
  }, []);

  // Listen for agent execution events and notify chat thread with specific situational reports
  useEffect(() => {
    const handleAgentExecutionResult = (e: Event) => {
      const customEvent = e as CustomEvent<{
        success: boolean;
        planResult?: any;
        summary?: any;
        diagnosis?: any;
      }>;
      const { success, planResult, summary, diagnosis } = customEvent.detail || {};
      const goalIntent = planResult?.goal?.intent || 'Agent task execution';

      const randomSuffix = Math.random().toString(36).substring(2, 7);

      if (success) {
        const completedCount = summary?.completedTasks?.length ?? 0;
        const totalCount = summary?.totalTasks ?? (planResult?.plan?.steps?.length || 0);
        const durationStr = summary?.durationMs ? ` (${(summary.durationMs / 1000).toFixed(1)}s)` : '';

        const successMsg: Message = {
          id: `exec-success-${Date.now()}-${randomSuffix}`,
          role: 'model',
          content: `✅ **Agent Execution Succeeded**${durationStr}\n\nAll planned tasks completed for: **${goalIntent}**\n- **Tasks Executed:** ${completedCount} / ${totalCount}\n- **Workspace Status:** All file modifications and tools completed with verified outputs.`
        };
        setMessages((prev: Message[]) => [...prev, successMsg]);
        if (saveCurrentSession) {
          setTimeout(() => {
            setMessages((currentMsgs: Message[]) => {
              saveCurrentSession(currentMsgs, currentSessionId || undefined);
              return currentMsgs;
            });
          }, 0);
        }
        if (addNotification) {
          addNotification(`Agent executed successfully: ${goalIntent}`, 'success');
        }
      } else {
        const diag = diagnosis || diagnoseAgentError(summary?.error || 'Execution stopped with failures');
        const failMsg: Message = {
          id: `exec-fail-${Date.now()}-${randomSuffix}`,
          role: 'model',
          content: `⚠️ **Agent Execution Unsuccessful**\n\n**Situation:** ${diag.title} \`[${diag.badge}]\`\n${diag.description}\n\n💡 **Recommended Action:** ${diag.suggestion}\n\n*Target Goal:* ${goalIntent}`
        };
        setMessages((prev: Message[]) => {
          const last = prev[prev.length - 1];
          if (last && last.role === 'model' && (!last.content || !last.content.trim())) {
            return [...prev.slice(0, -1), failMsg];
          }
          return [...prev, failMsg];
        });
        if (saveCurrentSession) {
          setTimeout(() => {
            setMessages((currentMsgs: Message[]) => {
              saveCurrentSession(currentMsgs, currentSessionId || undefined);
              return currentMsgs;
            });
          }, 0);
        }
        if (addNotification) {
          addNotification(`Agent execution unsuccessful: ${diag.title}`, 'error');
        }
      }
    };

    window.addEventListener('agent:execution-result', handleAgentExecutionResult);
    return () => {
      window.removeEventListener('agent:execution-result', handleAgentExecutionResult);
    };
  }, [setMessages, saveCurrentSession, addNotification, currentSessionId]);

  const handleStop = (targetSessionId?: unknown) => {
    // R7.5-01: Resolve strictly to a valid session ID (never MouseEvent or non-string)
    // and match ONLY an active generation owned by that exact session.
    const sessionId = resolveStopSessionId(targetSessionId, currentSessionIdRef.current);
    if (!sessionId) return;
    const sessionRunId = coordinatorRef.current.getRunForSession(sessionId);
    if (sessionRunId === undefined) return;

    // Record cancel requested synchronously BEFORE aborting transport (R6-04).
    const stoppingTracker = latencyTrackersByRunRef.current.get(sessionRunId);
    stoppingTracker?.markCancelRequested();

    // Synchronously freeze visible text for the target run ONLY without cancelling other sessions' rAF loop.
    const revealCtrl = revealControllersByRunRef.current.get(sessionRunId);
    const wasTransportComplete = Boolean(revealCtrl?.getSnapshot().isTransportComplete);
    const frozenDisplayed = revealCtrl ? revealCtrl.stop() : undefined;

    // Abort ONLY the controller bound to (sessionId, sessionRunId).
    // Never abort an unrelated global abortControllerRef.current or finalize via activeStreamRunIdRef fallback.
    const abortResult = cancellationRegistryRef.current.abortRun(sessionId, sessionRunId);
    if (abortResult.target && abortControllerRef.current === abortResult.target.controller) {
      abortControllerRef.current = null;
    }
    if (sessionId === currentSessionIdRef.current) {
      setIsLoading(false);
    }

    // Finalize immediately & idempotently using exact displayed text (never drains buffered tail)
    // Raw thinkingContent is NEVER persisted (R56.3).
    finalizeGenerationRun(sessionRunId, 'stopped', {
      displayedContent: frozenDisplayed,
      skipDrain: true,
      afterTransportComplete: wasTransportComplete,
    });
  };

  const writeEditDraft = (sessionId: string, messageId: string, draftContent: string) => {
    const uid = user?.id;
    if (!uid || typeof window === 'undefined') return;
    try {
      window.sessionStorage.setItem(
        `devgenie_edit_draft_v1:${uid}:${sessionId}`,
        JSON.stringify({ messageId, content: draftContent, updatedAt: Date.now() }),
      );
    } catch {
      // Best-effort draft preservation only
    }
  };

  const clearEditDraft = (sessionId: string) => {
    const uid = user?.id;
    if (!uid || typeof window === 'undefined') return;
    try {
      window.sessionStorage.removeItem(`devgenie_edit_draft_v1:${uid}:${sessionId}`);
    } catch {
      // ignore
    }
  };

  const handleEditMessage = async (indexOrId: number | string, newContent: string) => {
    const currentSid = currentSessionIdRef.current;
    if (currentSid && coordinatorRef.current.getRunForSession(currentSid) !== undefined) return;
    if (currentSid && editingSessionsRef.current.has(currentSid)) return;

    const currentMsgs = messagesRef.current;
    let targetIdx = -1;
    if (typeof indexOrId === "string") {
      targetIdx = currentMsgs.findIndex((m: Message) => m.id === indexOrId);
    } else if (typeof indexOrId === "number") {
      targetIdx = indexOrId;
    }

    if (targetIdx === -1 || !currentMsgs[targetIdx]) {
      console.warn("[handleEditMessage] Target message not found for identifier:", indexOrId);
      return;
    }

    const messageToEdit = currentMsgs[targetIdx];
    const oldContent = messageToEdit.content;
    const history = messageToEdit.editHistory || [];
    const nextHistory = [...history, oldContent];

    const updatedMessage: Message = {
      ...messageToEdit,
      content: newContent,
      editHistory: nextHistory,
      activeVersionIndex: nextHistory.length,
    };

    const prevCommittedMessages = [...currentMsgs];
    const updatedMessages = [...currentMsgs.slice(0, targetIdx), updatedMessage];

    let sessionId = currentSessionIdRef.current || currentSessionId;
    if (!sessionId) {
      sessionId = `session-${Date.now()}`;
      currentSessionIdRef.current = sessionId;
      setCurrentSessionId(sessionId);
    }

    const opId = `edit:${sessionId}:${messageToEdit.id}:${Date.now()}`;
    editingSessionsRef.current.add(sessionId);
    // R7-04: Preserve the user's edited draft separately WITHOUT permanently wiping the
    // committed conversation answer before the server confirms the edit save.
    writeEditDraft(sessionId, messageToEdit.id, newContent);

    try {
      const saved = await persistSessionSnapshot(sessionId, updatedMessages, undefined, {
        writeRecovery: false,
        authoritativeMessages: true,
        operationType: 'edit',
        skipUiStateUpdate: true,
      });
      if (!saved) {
        // R7-04 / R7-06: Restore original committed conversation view, keep recoverable draft,
        // and emit ONE sanitized error notification (never double-toast).
        messagesRef.current = prevCommittedMessages;
        setMessages(prevCommittedMessages);
        setValidationStatus?.({
          type: "error",
          operationId: opId,
          message: "Edit could not be saved to server. Your previous answer is preserved and your draft is saved for retry.",
        });
        return;
      }

      clearEditDraft(sessionId);
      setValidationStatus?.(null);
      messagesRef.current = updatedMessages;
      setMessages(updatedMessages);
      const nextSessions = mergeMessagesIntoSessionList(sessionsRef.current, sessionId, updatedMessages);
      const maxUpdated = nextSessions.reduce((max, s) => Math.max(max, Number(s?.updatedAt || 0)), 0);
      pendingLocalSessionsAtRef.current = Math.max(pendingLocalSessionsAtRef.current, maxUpdated);
      sessionsRef.current = nextSessions;
      setSessions((prev: ChatSession[]) => mergeMessagesIntoSessionList(prev, sessionId, updatedMessages));
      void handleSubmit(undefined, updatedMessages);
    } finally {
      editingSessionsRef.current.delete(sessionId);
    }
  };

  const handleRevertMessage = async (indexOrId: number | string, versionContent: string) => {
    const currentSid = currentSessionIdRef.current;
    if (currentSid && coordinatorRef.current.getRunForSession(currentSid) !== undefined) return;
    if (currentSid && editingSessionsRef.current.has(currentSid)) return;

    const currentMsgs = messagesRef.current;
    let targetIdx = -1;
    if (typeof indexOrId === "string") {
      targetIdx = currentMsgs.findIndex((m: Message) => m.id === indexOrId);
    } else if (typeof indexOrId === "number") {
      targetIdx = indexOrId;
    }

    if (targetIdx === -1 || !currentMsgs[targetIdx]) {
      targetIdx = currentMsgs.findIndex((m: Message) =>
        m.editHistory && m.editHistory.includes(versionContent)
      );
    }

    if (targetIdx === -1 || !currentMsgs[targetIdx]) {
      console.warn("[handleRevertMessage] Target message not found for identifier:", indexOrId);
      return;
    }

    const messageToRevert = currentMsgs[targetIdx];
    const oldContent = messageToRevert.content;
    const history = messageToRevert.editHistory || [];
    const nextHistory = history
      .filter((h: string) => h !== versionContent)
      .concat(oldContent);

    const updatedMessage: Message = {
      ...messageToRevert,
      content: versionContent,
      editHistory: nextHistory,
      activeVersionIndex: nextHistory.length,
    };

    const prevCommittedMessages = [...currentMsgs];
    const updatedMessages = [...currentMsgs.slice(0, targetIdx), updatedMessage];

    let sessionId = currentSessionIdRef.current || currentSessionId;
    if (!sessionId) {
      sessionId = `session-${Date.now()}`;
      currentSessionIdRef.current = sessionId;
      setCurrentSessionId(sessionId);
    }

    const opId = `revert:${sessionId}:${messageToRevert.id}:${Date.now()}`;
    editingSessionsRef.current.add(sessionId);
    writeEditDraft(sessionId, messageToRevert.id, versionContent);

    try {
      const saved = await persistSessionSnapshot(sessionId, updatedMessages, undefined, {
        writeRecovery: false,
        authoritativeMessages: true,
        operationType: 'revert',
        skipUiStateUpdate: true,
      });
      if (!saved) {
        messagesRef.current = prevCommittedMessages;
        setMessages(prevCommittedMessages);
        setValidationStatus?.({
          type: "error",
          operationId: opId,
          message: "Could not save restored version to server. Your previous conversation is preserved.",
        });
        return;
      }
      clearEditDraft(sessionId);
      setValidationStatus?.(null);
      messagesRef.current = updatedMessages;
      setMessages(updatedMessages);
      const nextSessions = mergeMessagesIntoSessionList(sessionsRef.current, sessionId, updatedMessages);
      const maxUpdated = nextSessions.reduce((max, s) => Math.max(max, Number(s?.updatedAt || 0)), 0);
      pendingLocalSessionsAtRef.current = Math.max(pendingLocalSessionsAtRef.current, maxUpdated);
      sessionsRef.current = nextSessions;
      setSessions((prev: ChatSession[]) => mergeMessagesIntoSessionList(prev, sessionId, updatedMessages));
      if (addNotification) {
        addNotification("Restored message to previous state.", "info");
      }
      void handleSubmit(undefined, updatedMessages);
    } finally {
      editingSessionsRef.current.delete(sessionId);
    }
  };

  /**
   * Retries a stopped/errored assistant message OR regenerates a completed assistant
   * message strictly WITHOUT duplicating the preceding user prompt and WITHOUT clearing
   * the previous answer before server persistence confirms (R7-05 / R7-06).
   */
  const handleRegenerateMessage = async (assistantMessageIdOrIndex: string | number) => {
    const currentSid = currentSessionIdRef.current;
    if (currentSid && coordinatorRef.current.getRunForSession(currentSid) !== undefined) return;
    if (currentSid && regeneratingSessionsRef.current.has(currentSid)) return;

    const currentMsgs = messagesRef.current;
    let targetIdx = -1;
    if (typeof assistantMessageIdOrIndex === 'string') {
      targetIdx = currentMsgs.findIndex((m: Message) => m.id === assistantMessageIdOrIndex);
    } else {
      targetIdx = assistantMessageIdOrIndex;
    }
    if (targetIdx === -1) return;

    // Walk backward to the nearest preceding user message
    let userIdx = -1;
    for (let i = targetIdx - 1; i >= 0; i--) {
      if (currentMsgs[i]?.role === 'user') {
        userIdx = i;
        break;
      }
    }
    if (userIdx === -1) return;

    const prevCommittedMessages = [...currentMsgs];
    const baseMessages = currentMsgs.slice(0, userIdx + 1);
    const activeSid = currentSessionIdRef.current || currentSessionId;
    const opId = `regen:${activeSid || 'new'}:${currentMsgs[targetIdx]?.id || targetIdx}:${Date.now()}`;

    if (activeSid) {
      regeneratingSessionsRef.current.add(activeSid);
    }
    try {
      if (activeSid) {
        // R7-05: Keep the existing assistant answer visible in UI until server save confirms!
        const saved = await persistSessionSnapshot(activeSid, baseMessages, undefined, {
          writeRecovery: false,
          authoritativeMessages: true,
          operationType: 'regenerate',
          skipUiStateUpdate: true,
        });
        if (!saved) {
          messagesRef.current = prevCommittedMessages;
          setMessages(prevCommittedMessages);
          setValidationStatus?.({
            type: "error",
            operationId: opId,
            message: "Regeneration could not start. Your previous answer has been preserved.",
          });
          return;
        }
        setValidationStatus?.(null);
        const supersededId = currentMsgs[targetIdx]?.id;
        const parentUserMsgId = baseMessages[baseMessages.length - 1]?.id;
        const retryAttemptAt = Date.now();
        const retryContext =
          typeof supersededId === 'string' &&
          supersededId.trim() &&
          typeof parentUserMsgId === 'string' &&
          parentUserMsgId.trim()
            ? {
                targetAssistantId: supersededId.trim(),
                parentUserMessageId: parentUserMsgId.trim(),
                retryAttemptAt,
              }
            : undefined;
        const nextSessions = mergeMessagesIntoSessionList(sessionsRef.current, activeSid, baseMessages);
        const maxUpdated = nextSessions.reduce((max, s) => Math.max(max, Number(s?.updatedAt || 0)), 0);
        pendingLocalSessionsAtRef.current = Math.max(pendingLocalSessionsAtRef.current, maxUpdated);
        sessionsRef.current = nextSessions;
        setSessions((prev: ChatSession[]) => mergeMessagesIntoSessionList(prev, activeSid, baseMessages));
        messagesRef.current = baseMessages;
        setMessages(baseMessages);
        void handleSubmit(undefined, baseMessages, retryContext);
        return;
      }
      messagesRef.current = baseMessages;
      setMessages(baseMessages);
      void handleSubmit(undefined, baseMessages);
    } finally {
      if (activeSid) {
        regeneratingSessionsRef.current.delete(activeSid);
      }
    }
  };

  const handleRetryMessage = (messageIdOrIndex: string | number) => {
    void handleRegenerateMessage(messageIdOrIndex);
  };

  const handleRateMessage = async (messageId: string, rating: number) => {
    const updatedMessages = messages.map((m) =>
      m.id === messageId ? { ...m, rating } : m,
    );
    setMessages(updatedMessages);

    if (currentSessionId) {
      saveCurrentSession(updatedMessages, currentSessionId);
    }

    try {
      const token = storageService.getItem("session");
      if (token) {
        await apiClient.put(`/api/messages/${messageId}/rating`, { rating });
      }
    } catch (e) {
      console.error("Failed to post rating change", e);
    }
  };

  const handleToggleRepoModal = () => {
    if (!isRepoModalOpen && input.includes("github.com/")) {
      const match = input.match(/https?:\/\/github\.com\/[^/\s]+\/[^/\s]+/);
      if (match) {
        setRepoUrl(match[0]);
        setValidationStatus({
          type: "success",
          message: "GITHUB URL DETECTED & TRANSFERRED",
        });
        setTimeout(() => setValidationStatus(null), 2000);
      }
    }
    setIsRepoModalOpen(!isRepoModalOpen);
  };

  
  
      
  const handleStartEditingSession = (
    e: React.MouseEvent,
    id: string,
    currentTitle: string,
  ) => {
    e.stopPropagation();
    setEditingSessionId(id);
    setEditingSessionTitle(currentTitle);
  };

  const handleSaveSessionTitle = (
    e: React.FormEvent | React.MouseEvent,
    id: string,
  ) => {
    e.stopPropagation();
    e.preventDefault();
    if (editingSessionTitle.trim()) {
      syncTrackerRef.current.markLocalMutation(id);
      setSessions((prev) =>
        prev.map((s) =>
          s.id === id ? { ...s, title: editingSessionTitle.trim() } : s,
        ),
      );
    }
    setEditingSessionId(null);
  };

    const handleImageGen = async (prompt: string, sessionId?: string) => {
    if (isLoading) return;
    setIsLoading(true);

    const tempId = `img-temp-${Date.now()}`;
    const initialMsg: Message = {
      id: tempId,
      role: "model",
      content: `*Generating neural vision for: "${prompt}"...*`,
    };

    setMessages((prev) => [...prev, initialMsg]);

    try {
      transparencyLogger.log(
        "Task Execution",
        `Initializing Image Generation node`,
        { prompt },
        'active',
        'tool',
      );

      const imageUrl = await geminiService.generateImage(prompt, toUsableCustomKey(activeKey?.key));
      const finalMsg: Message = {
        id: `img-${Date.now()}`,
        role: "model",
        content: `Neural vision integrated. Prompt: "${prompt}"`,
        imageUrl,
      };

      setMessages((prev) => {
        const next = prev.map((m) => (m.id === tempId ? finalMsg : m));
        // Important: save sessions after state is updated to avoid race conditions
        setTimeout(() => {
          try {
            saveCurrentSession(next, sessionId);
          } catch (e) {
            console.error("Session persistence failure", e);
          }
        }, 50);
        return next;
      });
    } catch (err: any) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempId
            ? {
                ...m,
                content: `**Neural Link Failure:** ${err.message}`,
              }
            : m,
        ),
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleVideoGen = async (prompt: string, sessionId?: string) => {
    if (isLoading) return;
    setIsLoading(true);

    const tempId = `vid-temp-${Date.now()}`;
    const initialMsg: Message = {
      id: tempId,
      role: "model",
      content: `*Checking video generation availability for: "${prompt}"...*`,
    };

    setMessages((prev) => [...prev, initialMsg]);

    try {
      transparencyLogger.log(
        "Task Execution",
        `Video generation requested (deferred to P03-C / P04)`,
        { prompt },
        'active',
        'tool',
      );

      const videoUrl = await geminiService.generateVideo(
        prompt,
        toUsableCustomKey(activeKey?.key),
      );
      const finalMsg: Message = {
        id: `vid-${Date.now()}`,
        role: "model",
        content: `Video generation complete. Prompt: "${prompt}"`,
        videoUrl,
      };

      setMessages((prev) => {
        const next = prev.map((m) => (m.id === tempId ? finalMsg : m));
        setTimeout(() => {
          try {
            saveCurrentSession(next, sessionId);
          } catch (e) {
            console.error("Session persistence failure", e);
          }
        }, 50);
        return next;
      });
    } catch (err: any) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempId
            ? {
                ...m,
                content: `**Video Generation Deferred (P03-C / P04):** ${err.message}`,
              }
            : m,
        ),
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoalPlanning = async (goalObjective: string, sessionId?: string) => {
    if (isLoading) return;
    setIsLoading(true);

    const targetSessionId = sessionId || currentSessionId || `session-${Date.now()}`;
    if (!currentSessionId) {
      setCurrentSessionId(targetSessionId);
    }

    if (!goalObjective || !goalObjective.trim()) {
      const errorMsg: Message = {
        id: `goal-err-${Date.now()}`,
        role: "model",
        content: `### ⚠️ Goal Objective Required\nPlease specify your engineering objective after \`/goal\`.\n\n**Example:** \`/goal make a 3d site with Three.js and React Three Fiber\`\n\nThis will trigger the **M05 Planning Intelligence pipeline** (Goal Validation → Goal Decomposition → TaskGraph DAG → Rule-Based Strategy → 7-Stage Pre-Flight Validation).`,
        modelName: "M05 Planning Engine"
      };
      setMessages((prev) => {
        const next = [...prev, errorMsg];
        setTimeout(() => {
          try {
            saveCurrentSession(next, targetSessionId);
          } catch (e) {
            console.error("Session persistence failure", e);
          }
        }, 50);
        return next;
      });
      setIsLoading(false);
      return;
    }

    const tempId = `goal-temp-${Date.now()}`;
    const initialMsg: Message = {
      id: tempId,
      role: "model",
      content: `*Initializing M05 Planning Intelligence pipeline for: "${goalObjective}"...*`,
      modelName: "M05 Planning Engine"
    };

    setMessages((prev) => [...prev, initialMsg]);

    try {
      transparencyLogger.log(
        "Analysis",
        `Executing M05 Planning Intelligence Pipeline: Goal → Decomposition → TaskGraph → Plan → 7-Stage Validation`,
        { objective: goalObjective }
      );

      const planningService = new GoalPlanningService();
      const planningResult = await planningService.createPlanFromGoal({
        objective: goalObjective,
        availableTools: [
          'view_file',
          'edit_file',
          'create_file',
          'delete_file',
          'list_dir',
          'lint_applet',
          'compile_applet',
          'run_command'
        ]
      });

      // Cache active planning result for the Planning Lab transition
      (window as any).__ACTIVE_PLANNING_FIXTURE__ = planningResult;

      try {
        const storedFixturesRaw = localStorage.getItem('devgenie_planning_fixtures');
        const storedFixtures = storedFixturesRaw ? JSON.parse(storedFixturesRaw) : [];
        const activeGoal = planningResult.goal;
        const fixtureId = `custom-goal-${activeGoal?.id || Date.now()}`;
        const newFixture = {
          id: fixtureId,
          name: `🎯 Goal: ${activeGoal?.title || activeGoal?.rawPrompt || 'Live Planning Goal'}`,
          description: `Live planning scenario created via /goal: "${activeGoal?.rawPrompt || activeGoal?.title}"`,
          goal: activeGoal,
          initialTasks: planningResult.taskSpecs || [],
          initialTaskGraph: planningResult.taskGraph,
          initialPlan: planningResult.repairedPlan || planningResult.plan,
          metadata: {
            source: 'goal_command',
            createdAt: Date.now(),
            sessionId: targetSessionId
          }
        };

        const updated = [newFixture, ...storedFixtures.filter((f: any) => f.goal?.id !== activeGoal?.id)].slice(0, 25);
        localStorage.setItem('devgenie_planning_fixtures', JSON.stringify(updated));
        window.dispatchEvent(new CustomEvent('custom:planning-fixture-added', { detail: newFixture }));
      } catch (e) {
        console.warn('Failed to persist planning fixture to local storage', e);
      }

      const formattedMarkdown = GoalPlanningService.formatPlanningMarkdown(planningResult);

      const finalMsg: Message = {
        id: `goal-plan-${Date.now()}`,
        role: "model",
        content: formattedMarkdown,
        modelName: "M05 Planning Engine"
      };

      setMessages((prev) => {
        const next = prev.map((m) => (m.id === tempId ? finalMsg : m));
        setTimeout(() => {
          try {
            saveCurrentSession(next, targetSessionId);
          } catch (e) {
            console.error("Session persistence failure", e);
          }
        }, 50);
        return next;
      });

      transparencyLogger.log(
        "Task Execution",
        `M05 Planning Complete: ${planningResult.status.toUpperCase()} (${planningResult.durationMs}ms)`,
        {
          taskCount: planningResult.taskSpecs?.length || 0,
          stepCount: planningResult.plan?.steps.length || 0,
          validationPassed: planningResult.validation?.isValid ?? false
        },
        'completed',
        'tool',
      );
    } catch (err: any) {
      console.error("M05 Goal Planning Error:", err);
      const errMsg: Message = {
        id: `goal-err-${Date.now()}`,
        role: "model",
        content: `**M05 Planning Pipeline Error:** ${err?.message || String(err)}`,
        modelName: "M05 Planning Engine"
      };
      setMessages((prev) => prev.map((m) => (m.id === tempId ? errMsg : m)));
    } finally {
      setIsLoading(false);
    }
  };

  const onDrop = async (acceptedFiles: File[]) => {
    const newAttachments: Attachment[] = [];

    for (const file of acceptedFiles) {
      if (file.name.endsWith(".zip")) {
        const zip = new JSZip();
        try {
          const content = await zip.loadAsync(file);
          for (const [path, zipEntry] of Object.entries(content.files)) {
            if (!zipEntry.dir) {
              const fileContent = await zipEntry.async("string");
              newAttachments.push({
                name: path,
                content: fileContent,
                type: "file",
              });
            }
          }
        } catch (e) {
          console.error("Error reading zip:", e);
        }
      } else if (
        file.type.startsWith("image/") ||
        file.type.startsWith("video/") ||
        file.type === "application/pdf" ||
        file.name.endsWith(".pdf")
      ) {
        // Handle media and PDFs as data URLs for multi-modal context
        try {
          const reader = new FileReader();
          const content = await new Promise<string>((resolve, reject) => {
            reader.onload = (e) => resolve(e.target?.result as string);
            reader.onerror = (err) => reject(err);
            reader.readAsDataURL(file);
          });
          newAttachments.push({
            name: file.name,
            content: content,
            type:
              file.type ||
              (file.name.endsWith(".pdf")
                ? "application/pdf"
                : "application/octet-stream"),
          });
        } catch (e) {
          console.error("Binary read failure:", e);
        }
      } else {
        const content = await file.text();
        newAttachments.push({
          name: file.name,
          content: content,
          type: file.type || "text/plain",
        });
      }
    }
    setAttachments((prev) => [...prev, ...newAttachments]);
  };

  const handlePaste = async (e: React.ClipboardEvent) => {
    const items = e.clipboardData.items;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.indexOf("image") !== -1) {
        const file = items[i].getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      onDrop(files);
    }
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    noClick: true,
    noKeyboard: true,
  });

  const removeAttachment = (index: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const handleAddRepo = async () => {
    if (!repoUrl.trim()) return;
    setIsLoading(true);
    try {
      const info = await githubService.getRepoInfo(repoUrl);
      if (info) {
        const repoContent: Attachment = {
          name: `Repo: ${info.owner}/${info.name}`,
          content: githubService.formatRepoSummary(info),
          type: "repo",
        };
        setAttachments((prev) => [...prev, repoContent]);
        setIsRepoModalOpen(false);
        setValidationStatus({
          type: "success",
          message: `Neural map of ${info.name} added.`,
        });

        transparencyLogger.log(
          "Learning",
          `Parsed repository neural map from GitHub: ${info.owner}/${info.name}`,
          { url: `https://github.com/${info.owner}/${info.name}` },
        );

        setTimeout(() => setValidationStatus(null), 3000);
      } else {
        throw new Error("Could not fetch repo info");
      }
      setRepoUrl("");
    } catch (err: any) {
      setValidationStatus({
        type: "error",
        message: err.message || "GitHub link validation failed.",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleEnhancePrompt = async () => {
    if (!input.trim() || isEnhancingPrompt) return;
    setIsEnhancingPrompt(true);
    try {
      transparencyLogger.log(
        "Analysis",
        `Enhancing prompt complexity and structure`,
        { originalLength: input.length },
      );
      const enhanced = await geminiService.enhancePrompt(input, toUsableCustomKey(activeKey?.key));
      setInput(enhanced);
    } catch (err) {
      console.error("Failed to enhance prompt:", err);
    } finally {
      setIsEnhancingPrompt(false);
    }
  };

  const handleSummarizeChat = async () => {
    if (isLoading || messages.length === 0) return;
    setIsLoading(true);

    const sessionId = currentSessionId || `session-${Date.now()}`;
    const userMessage: Message = {
      id: `msg-${Date.now()}`,
      role: "user",
      content:
        "Summarize the interaction so far and assign a title to the session.",
    };

    const newMessages = [...messages, userMessage];
    setMessages(newMessages);

    try {
      const assistantMessage: Message = {
        id: `msg-${Date.now() + 1}`,
        role: "model",
        content: "",
        modelName: `summarizer`,
      };
      setMessages((prev) => [...prev, assistantMessage]);

      const history = newMessages
        .filter((m) => m && m.role && m.content)
        .map((m) => ({
          role: m.role,
          parts: [{ text: m.content }],
        }));

      // A simple specialized summarizing skill/prompt
      const summarizeSkill = {
        name: "Chat Summarizer",
        systemPrompt:
          'You are a session summarizer. Give a very brief 3-sentence summary of the user interaction. Prefix the summary with "Session Summary: ". On a new line at the very end, output "TITLE: <a short 3-5 word title for the session>". Do not output anything else.',
      };

      await geminiService.generateResponse(
        userMessage.content,
        // Active skill ids
        ["sys-summarizer"],
        // Custom skills list (just inject our temporary one)
        [
          ...customSkills,
          {
            id: "sys-summarizer",
            name: summarizeSkill.name,
            description: "Summarizer",
            systemPrompt: summarizeSkill.systemPrompt,
            icon: "FileText",
          },
        ],
        history,
        {
          model: currentModel,
          keyId: activeKey?.id,
          customKey: toUsableCustomKey(activeKey?.key),
          provider: activeKey?.provider,
          customBaseUrl: activeKey?.baseUrl,
          thinkingLevel:
            thinkingMode !== "none"
              ? (thinkingMode as any)
              : undefined,
        },
        (content) => {
          setMessages((prev) => {
            const next = [...prev];
            const msgIdx = next.findIndex((m) => m.id === assistantMessage.id);
            if (msgIdx > -1) {
              next[msgIdx] = { ...next[msgIdx], content };
            }
            return next;
          });
        },
      );

      // Now extract the title and save the session
      setMessages((prev) => {
        const nextMessages = [...prev];
        const lastMsg = { ...nextMessages[nextMessages.length - 1] };

        let finalTitle = undefined;
        if (
          lastMsg &&
          lastMsg.role === "model" &&
          lastMsg.content.includes("TITLE:")
        ) {
          const parts = lastMsg.content.split("TITLE:");
          finalTitle = parts[1].trim();
          lastMsg.content = parts[0].trim();
          nextMessages[nextMessages.length - 1] = lastMsg;
        }

        setTimeout(
          () => saveCurrentSession(nextMessages, sessionId, finalTitle),
          50,
        );
        return nextMessages;
      });
    } catch (err: any) {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        const errMsg: Message = {
          id: last?.id || `msg-${Date.now() + 2}`,
          role: "model",
          content: `**Summarizer Skill Failure:** ${err.message}`,
          modelName: "summarizer",
        };
        const updated =
          last && last.role === "model" && (!last.content || !last.content.trim())
            ? [...prev.slice(0, -1), errMsg]
            : [...prev, errMsg];
        setTimeout(() => saveCurrentSession(updated, sessionId), 0);
        return updated;
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = async (
    e?: React.FormEvent,
    overrideMessages?: Message[],
    retryContext?: {
      targetAssistantId: string;
      parentUserMessageId: string;
      retryAttemptAt: number;
    },
  ) => {
    e?.preventDefault();
    const targetInput = overrideMessages
      ? overrideMessages[overrideMessages.length - 1]?.content || ""
      : input;
    const activeSid = currentSessionIdRef.current;
    const isCurrentSessionBusy = Boolean(
      activeSid && coordinatorRef.current.getRunForSession(activeSid) !== undefined
    );
    if (!targetInput.trim() || isCurrentSessionBusy) return;

    // Immediately update UI for the active session without globally blocking other sessions
    setIsLoading(true);
    if (!overrideMessages) {
      if (activeSid) {
        runSupersessionTrackerRef.current.clearForSession(activeSid);
      }
      setInput("");
      const currentAttachments = [...attachments];
      // Keep repo attachments in the UI for persistence
      setAttachments(currentAttachments.filter((a) => a.type === "repo"));

      const processedInput = targetInput;
      const runId = ++activeStreamRunIdRef.current;
      const localAbortCtrl = new AbortController();
      abortControllerRef.current = localAbortCtrl;

      const snapshot = captureRequestExecutionSnapshot({
        userId: user?.id,
        activeKey,
        model: currentModel,
        defaultModel:
          currentModel === ModelId.HYBRID
            ? modelQueueManager.getCurrentModel()
            : currentModel,
      });

      // Auto-detect GitHub URL and suggest attachment if repo is mentioned
      let finalAttachments = currentAttachments;
      if (
        targetInput.includes("github.com/") &&
        !currentAttachments.some((a) => a.type === "repo")
      ) {
        try {
          const info = await githubService.getRepoInfo(targetInput);
          if (info) {
            const repoContent: Attachment = {
              name: `Context: ${info.owner}/${info.name}`,
              content: githubService.formatRepoSummary(info),
              type: "repo",
            };
            finalAttachments = [...currentAttachments, repoContent];
            // Also append this auto-detected repo to persistent state
            setAttachments((prev) => [
              ...prev.filter((a) => a.type === "repo"),
              repoContent,
            ]);
            setValidationStatus({
              type: "success",
              message: `Neural Link established with ${info.name}`,
            });

            transparencyLogger.log(
              "Research/Retrieval",
              `Retrieved repository context from GitHub: ${info.owner}/${info.name}`,
              { url: `https://github.com/${info.owner}/${info.name}` },
              'completed',
              'tool',
            );

            setTimeout(() => setValidationStatus(null), 3000);
          }
        } catch (e: any) {
          console.warn("Auto-repo detection failed", e);
          if (e.message) {
            setValidationStatus({ type: "error", message: e.message });
            setTimeout(() => setValidationStatus(null), 3000);
          }
        }
      }

      let sessionId = currentSessionId;
      if (!sessionId) {
        let candidateId = `session-${Date.now()}`;
        let suffix = 1;
        while (sessionsRef.current.some((s) => s?.id === candidateId)) {
          candidateId = `session-${Date.now()}-${suffix++}`;
        }
        sessionId = candidateId;
        setCurrentSessionId(sessionId);
      }

      const userMessage: Message = {
        id: `msg-${Date.now()}`,
        role: "user",
        content: processedInput,
        attachments:
          finalAttachments.length > 0 ? finalAttachments : undefined,
        editHistory: [],
        interactionType: 'CHAT',
        messageRole: 'USER',
        messageKind: 'USER_INPUT',
        responseCode: 'USER_INPUT',
        surface: 'CHAT'
      };

      const newMessages = [...messages, userMessage];
      setMessages(newMessages);
      const savedAfterUser = saveCurrentSession(newMessages, sessionId);
      if (savedAfterUser) {
        const maxUpdated = savedAfterUser.reduce((max, s) => Math.max(max, Number(s?.updatedAt || 0)), 0);
        pendingLocalSessionsAtRef.current = Math.max(pendingLocalSessionsAtRef.current, maxUpdated);
        sessionsRef.current = savedAfterUser;
        writeRecoverySnapshot(sessionId, newMessages);
        if (syncUserStateImmediate) {
          // R7-02: Send ONLY the single active session with `partial: true`.
          const targetOnly = savedAfterUser.find((s) => s.id === sessionId);
          if (targetOnly) {
            void syncUserStateImmediate({
              partial: true,
              operationType: 'chat_completion',
              sessions: [targetOnly],
              targetSessionIds: [sessionId],
            });
          }
        }
      }

      // Simple Intent Detection for Image/Video Gen / Goal planning
      let effectivePrompt = processedInput;
      if (processedInput.toLowerCase().startsWith("/plan")) {
        const planQuery = processedInput.replace(/^\/plan\s*/i, "").trim();
        effectivePrompt = planQuery 
          ? `[ENGINEERING PLAN REQUEST]\nPlease produce a comprehensive, structured technical implementation plan for: "${planQuery}".\n\nInclude:\n1. Architectural Decisions & Scope Boundaries\n2. Phased File-by-File Implementation Steps\n3. Edge Cases & Safety Invariants\n4. Verification & Automated Testing Strategy`
          : `[ENGINEERING PLAN REQUEST]\nPlease analyze our ongoing project context and outline a prioritized technical implementation roadmap with concrete execution milestones and verification steps.`;
      }

      if (processedInput.toLowerCase().startsWith("/goal")) {
        const goalQuery = processedInput.replace(/^\/goal\s*/i, "").trim();
        await handleGoalPlanning(goalQuery, sessionId);
        return;
      }

      if (
        isImageMode ||
        processedInput.toLowerCase().startsWith("generate image")
      ) {
        await handleImageGen(
          processedInput.replace(/generate image/i, "").trim() ||
            processedInput,
          sessionId,
        );
        return;
      }

      if (
        isVideoMode ||
        processedInput.toLowerCase().startsWith("generate video")
      ) {
        await handleVideoGen(
          processedInput.replace(/generate video/i, "").trim() ||
            processedInput,
          sessionId,
        );
        return;
      }

      let mainActionId: string | undefined;
      const effectiveModel =
        snapshot.model === ModelId.HYBRID
          ? modelQueueManager.getCurrentModel()
          : snapshot.model;
      const initialModelLabel = `${effectiveModel}${activeKey ? ` (${activeKey.name})` : ""}`;
      const assistantMessage: Message = {
        id: `msg-${Date.now() + 1}`,
        role: "model",
        content: "",
        modelName: initialModelLabel,
        interactionType: 'CHAT',
        messageRole: 'ASSISTANT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        surface: 'CHAT',
        parentMessageId: userMessage.id,
      };
      const binding = coordinatorRef.current.start({
        sessionId,
        userMessageId: userMessage.id,
        assistantMessageId: assistantMessage.id,
        baseMessages: newMessages,
        modelName: initialModelLabel,
        userId: user?.id,
        provider: snapshot.provider,
        keyId: snapshot.keyId || undefined,
      });
      const revealCtrl = createAdaptiveRevealController({
        reducedMotion: getPrefersReducedMotion(),
      });
      if (typeof document !== 'undefined' && document.hidden) {
        revealCtrl.setHidden(true);
      }
      cancellationRegistryRef.current.register(sessionId, binding.runId, localAbortCtrl);
      revealControllersByRunRef.current.set(binding.runId, revealCtrl);
      // Align ref and currentSessionIdRef synchronously for immediate Stop/navigation safety
      activeStreamRunIdRef.current = binding.runId;
      currentSessionIdRef.current = sessionId;

      const mainLatencyTracker = new ClientLatencyTracker({
        generationId: binding.generationId,
        sessionId: binding.sessionId,
        assistantMessageId: binding.assistantMessageId,
      });
      latencyTrackersByRunRef.current.set(binding.runId, mainLatencyTracker);
      registerLatencyTracker(mainLatencyTracker);

      let mainTerminalOutcome: 'completed' | 'stopped' | 'interrupted' | 'failed' | null = null;
      try {
        transparencyLogger.clear();
        mainActionId = transparencyLogger.log(
          "Analysis",
          `Generation started for model: ${snapshot.model}`,
          {
            model: snapshot.model,
            provider: snapshot.provider,
            useSearch,
            thinkingLevel:
              thinkingMode !== "none"
                ? (thinkingMode as any)
                : undefined,
          },
          "active",
          "lifecycle",
        );

        if (useSearch) {
          transparencyLogger.log(
            "Research/Retrieval",
            "Authorized external Google Search access requested",
            { domains: ["*.google.com"] },
            "completed",
            "status",
          );
        }

        setMessages((prev) => [
          ...prev.filter((m) => m.id !== assistantMessage.id),
          { ...assistantMessage, generationId: binding.generationId, generationPhase: 'connecting' },
        ]);

        const history = newMessages
          .filter((m) => m && m.role && m.content)
          .map((m, index) => {
            const parts: any[] = [{ text: m.content }];
            const existingAttachmentNames = new Set<string>();
            const cleanAttachments = stripInternalMetaAttachments<Attachment>(m.attachments);
            for (const a of cleanAttachments) {
              existingAttachmentNames.add(a.name);
              parts.push(geminiService.attachmentToPart(a));
            }
            if (index === newMessages.length - 1 && m.role === "user") {
              const repoAttachments = finalAttachments.filter(
                (a) => a.type === "repo" && !existingAttachmentNames.has(a.name),
              );
              parts.push(
                ...repoAttachments.map((a) =>
                  geminiService.attachmentToPart(a),
                ),
              );
            }
            return {
              role: m.role,
              parts: parts,
            };
          });

        await geminiService.generateResponse(
          effectivePrompt,
          activeSkillIds,
          customSkills,
          history,
          {
            sessionId: binding.sessionId,
            userMessageId: binding.userMessageId,
            assistantMessageId: binding.assistantMessageId,
            generationId: binding.generationId,
            latencyTracker: mainLatencyTracker,
            interactionType: 'CHAT',
            surface: 'CHAT',
            model: snapshot.model,
            useSearch,
            session: sessionsRef.current.find((s) => s.id === binding.sessionId),
            isAutoCompact,
            executionMode,
            thinkingLevel:
              thinkingMode !== "none"
                ? (thinkingMode as any)
                : undefined,
            signal: localAbortCtrl.signal,
            attachments: userMessage.attachments,
            customKey: snapshot.customKey || undefined,
            keyId: snapshot.keyId || undefined,
            provider: snapshot.provider as any,
            customBaseUrl: snapshot.customBaseUrl,
            customInstructions: (user || {}).customInstructions,
            githubToken: (user || {}).githubToken,
            onPhase: (phase) => {
              if (!coordinatorRef.current.isActive(binding.runId)) return;
              if (phase === 'thinking' && !thinkingStartedAtByRunRef.current.has(binding.runId)) {
                thinkingStartedAtByRunRef.current.set(binding.runId, Date.now());
              }
              coordinatorRef.current.setPhase(binding.runId, phase);
              if (currentSessionIdRef.current === binding.sessionId) {
                setMessages((prev) => {
                  const idx = prev.findIndex((m) => m.id === binding.assistantMessageId);
                  if (idx === -1 || prev[idx].generationPhase === phase) return prev;
                  const next = [...prev];
                  next[idx] = { ...next[idx], generationPhase: phase };
                  return next;
                });
              }
            },
            onModelSwitch: (newModel, isFallback) => {
              if (!coordinatorRef.current.isActive(binding.runId)) return;
              try {
                console.log('[useChatSessions] onModelSwitch to:', newModel, 'isFallback:', isFallback);
                if (!isFallback) {
                  setCurrentModel(newModel);
                }
                const switchedLabel = `${newModel}${activeKey ? ` (${activeKey.name})` : ""}`;
                coordinatorRef.current.recordModelSwitch(binding.runId, switchedLabel, isFallback !== false);
                if (currentSessionIdRef.current === binding.sessionId) {
                  setMessages((prev) => {
                    const last = [...prev];
                    const msgIdx = last.findIndex((m) => m.id === binding.assistantMessageId);
                    if (msgIdx > -1) {
                      last[msgIdx] = {
                        ...last[msgIdx],
                        modelName: switchedLabel,
                        isFallback: isFallback !== false,
                      };
                    }
                    return last;
                  });
                }
              } catch (e) {
                console.error("Model switch handling failed", e);
              }
            },
          },
          (fullContent) => {
            if (!coordinatorRef.current.isActive(binding.runId)) return;
            const currentEffective =
              snapshot.model === ModelId.HYBRID
                ? modelQueueManager.getCurrentModel()
                : snapshot.model;
            const label = `${currentEffective}${activeKey ? ` (${activeKey.name})` : ""}`;
            const currentThought = thinkingStore.get().text;
            coordinatorRef.current.recordChunk(binding.runId, fullContent, currentThought, label);
            const activeReveal = revealControllersByRunRef.current.get(binding.runId);
            if (activeReveal) {
              activeReveal.setReceivedText(fullContent);
              const snap = activeReveal.getSnapshot();
              if (snap.displayedText.length === 0 && fullContent.length > 0) {
                // Instant first visible text without frame delay
                activeReveal.step(16.67);
                updateDisplayedMessageForRun(
                  binding.runId,
                  activeReveal.getSnapshot().displayedText,
                  label,
                  'streaming',
                );
              } else if (snap.isDrained || (typeof document !== 'undefined' && document.hidden)) {
                updateDisplayedMessageForRun(binding.runId, snap.displayedText, label, 'streaming');
              }
              ensureRevealLoop();
            } else {
              updateDisplayedMessageForRun(binding.runId, fullContent, label, 'streaming');
            }
          },
        );

        if (!coordinatorRef.current.isActive(binding.runId)) {
          mainTerminalOutcome = 'stopped';
          return;
        }
        mainTerminalOutcome = 'completed';
        finalizeGenerationRun(binding.runId, 'completed');
      } catch (error: any) {
        const isAborted =
          localAbortCtrl.signal.aborted ||
          error?.name === "AbortError" ||
          error?.message === "Operation aborted";
        const isInterrupted =
          error instanceof ChatStreamInterruptedError ||
          error?.name === "ChatStreamInterruptedError";
        mainTerminalOutcome = isAborted ? 'stopped' : isInterrupted ? 'interrupted' : 'failed';
        if (mainActionId && !isAborted) {
          transparencyLogger.updateAction(mainActionId, { status: "failed" });
        }
        if (isAborted) {
          const activeReveal = revealControllersByRunRef.current.get(binding.runId);
          const frozenVisible = activeReveal
            ? activeReveal.stop()
            : coordinatorRef.current.getProgress(binding.runId)?.displayedContent ?? '';
          finalizeGenerationRun(binding.runId, 'stopped', {
            displayedContent: frozenVisible,
            skipDrain: true,
          });
        } else if (isInterrupted) {
          const activeReveal = revealControllersByRunRef.current.get(binding.runId);
          const frozenVisible = activeReveal
            ? activeReveal.stop()
            : (error?.partialText || coordinatorRef.current.getProgress(binding.runId)?.displayedContent || '');
          finalizeGenerationRun(binding.runId, 'interrupted', {
            displayedContent: frozenVisible,
            skipDrain: true,
          });
        } else if (!coordinatorRef.current.isFinalized(binding.runId) && coordinatorRef.current.isActive(binding.runId)) {
          const diag = diagnoseAgentError(error);
          const errStatus = typeof error?.status === 'number' ? error.status : undefined;
          const errorMsg: Message = {
            id: binding.assistantMessageId,
            role: "model",
            content: `⚠️ **AI Service Notice: ${diag.title}** \`[${diag.badge}]\`\n\n${diag.description}\n\n💡 **Action:** ${diag.suggestion}`,
            error: diag.description || String(error?.message || 'Service error'),
            errorStatus: errStatus,
            modelName: coordinatorRef.current.getProgress(binding.runId)?.modelName || initialModelLabel,
            interactionType: 'CHAT',
            messageRole: 'ASSISTANT',
            messageKind: 'CHAT_RESPONSE',
            responseCode: 'CHAT_ERROR',
            surface: 'CHAT',
          };
          finalizeGenerationRun(binding.runId, 'error', { errorMessage: errorMsg, skipDrain: true });
          if (addNotification) {
            addNotification(`[${diag.badge}] ${diag.title}`, "error");
          }
        }
      } finally {
        // R4-11 / R6-04 / R6-05: Update lifecycle label truthfully for every terminal outcome
        // so "Generation started" never remains active across the entire response duration.
        if (mainActionId && mainTerminalOutcome === 'completed') {
          transparencyLogger.updateAction(mainActionId, {
            status: "completed",
            description: `Generation completed (${snapshot.model})`,
          });
        } else if (mainActionId && mainTerminalOutcome === 'stopped') {
          transparencyLogger.updateAction(mainActionId, {
            status: "completed",
            description: `Generation stopped (${snapshot.model})`,
          });
        } else if (mainActionId && mainTerminalOutcome === 'interrupted') {
          transparencyLogger.updateAction(mainActionId, {
            status: "failed",
            description: `Generation interrupted (${snapshot.model})`,
          });
        } else if (mainActionId && mainTerminalOutcome === 'failed') {
          transparencyLogger.updateAction(mainActionId, {
            status: "failed",
            description: `Generation failed (${snapshot.model})`,
          });
        }
        cancellationRegistryRef.current.release(binding.sessionId, binding.runId, localAbortCtrl);
        if (currentSessionIdRef.current === binding.sessionId && coordinatorRef.current.getRunForSession(binding.sessionId) === undefined) {
          setIsLoading(false);
        }
        if (abortControllerRef.current === localAbortCtrl) {
          abortControllerRef.current = null;
        }
      }
    } else {
      // Handle overrideMessages (edit case)
      // Similar logic but don't clear input
      let mainRetryActionId: string | undefined;
      let sessionId = currentSessionId;
      const runId = ++activeStreamRunIdRef.current;
      const localAbortCtrl = new AbortController();
      abortControllerRef.current = localAbortCtrl;
      const snapshot = captureRequestExecutionSnapshot({
        userId: user?.id,
        activeKey,
        model: currentModel,
        defaultModel:
          currentModel === ModelId.HYBRID
            ? modelQueueManager.getCurrentModel()
            : currentModel,
      });

      const assistantMessageId = `msg-${Date.now() + 1}`;
      if (!sessionId) {
        sessionId = `session-${Date.now()}`;
        setCurrentSessionId(sessionId);
      }
      const targetUserMsg = overrideMessages[overrideMessages.length - 1];
      const effectiveModel =
        snapshot.model === ModelId.HYBRID
          ? modelQueueManager.getCurrentModel()
          : snapshot.model;
      const initialModelLabel = `${effectiveModel}${activeKey ? ` (${activeKey.name})` : ""}`;
      const assistantMessage: Message = {
        id: assistantMessageId,
        role: "model",
        content: "",
        modelName: initialModelLabel,
        interactionType: 'CHAT',
        messageRole: 'ASSISTANT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        surface: 'CHAT',
        ...(targetUserMsg?.id ? { parentMessageId: targetUserMsg.id } : {}),
        ...(retryContext && targetUserMsg?.id && retryContext.parentUserMessageId === targetUserMsg.id
          ? {
              retryOfMessageId: retryContext.targetAssistantId,
              retryAttemptAt: retryContext.retryAttemptAt,
            }
          : {}),
      };
      const retryBinding = coordinatorRef.current.start({
        sessionId,
        userMessageId: targetUserMsg?.id || `retry-user-${Date.now()}`,
        assistantMessageId,
        baseMessages: overrideMessages,
        modelName: initialModelLabel,
        userId: user?.id,
        provider: snapshot.provider,
        keyId: snapshot.keyId || undefined,
        ...(retryContext && targetUserMsg?.id && retryContext.parentUserMessageId === targetUserMsg.id
          ? {
              retryOfMessageId: retryContext.targetAssistantId,
              retryAttemptAt: retryContext.retryAttemptAt,
            }
          : {}),
      });
      if (retryContext && retryContext.parentUserMessageId === retryBinding.userMessageId) {
        runSupersessionTrackerRef.current.registerForRun({
          runId: retryBinding.runId,
          sessionId: retryBinding.sessionId,
          targetAssistantId: retryContext.targetAssistantId,
          parentUserMessageId: retryContext.parentUserMessageId,
          generationId: retryBinding.generationId,
          registeredAt: retryContext.retryAttemptAt,
        });
      }
      const retryRevealCtrl = createAdaptiveRevealController({
        reducedMotion: getPrefersReducedMotion(),
      });
      if (typeof document !== 'undefined' && document.hidden) {
        retryRevealCtrl.setHidden(true);
      }
      cancellationRegistryRef.current.register(sessionId, retryBinding.runId, localAbortCtrl);
      revealControllersByRunRef.current.set(retryBinding.runId, retryRevealCtrl);
      activeStreamRunIdRef.current = retryBinding.runId;
      currentSessionIdRef.current = sessionId;

      const retryLatencyTracker = new ClientLatencyTracker({
        generationId: retryBinding.generationId,
        sessionId: retryBinding.sessionId,
        assistantMessageId: retryBinding.assistantMessageId,
      });
      latencyTrackersByRunRef.current.set(retryBinding.runId, retryLatencyTracker);
      registerLatencyTracker(retryLatencyTracker);

      let retryTerminalOutcome: 'completed' | 'stopped' | 'interrupted' | 'failed' | null = null;
      try {
        mainRetryActionId = transparencyLogger.log(
          "Analysis",
          `Generation retry started (${snapshot.model})`,
          { model: snapshot.model, provider: snapshot.provider },
          "active",
          "lifecycle",
        );
        const processedInput = targetInput;

        setMessages([
          ...deduplicateSessionMessages(overrideMessages),
          { ...assistantMessage, generationId: retryBinding.generationId, generationPhase: 'connecting' },
        ]);

        const history = overrideMessages
          .filter((m) => m && m.role && m.content)
          .map((m, index) => {
            const parts: any[] = [{ text: m.content }];
            const cleanAttachments = stripInternalMetaAttachments<Attachment>(m.attachments);
            parts.push(
              ...cleanAttachments.map((a) => geminiService.attachmentToPart(a)),
            );
            if (index === overrideMessages.length - 1 && m.role === "user") {
              const repoAttachments = attachments.filter(
                (a) => a.type === "repo",
              );
              parts.push(
                ...repoAttachments.map((a) =>
                  geminiService.attachmentToPart(a),
                ),
              );
            }
            return { role: m.role, parts: parts };
          });

        await geminiService.generateResponse(
          processedInput,
          activeSkillIds,
          customSkills,
          history,
          {
            sessionId: retryBinding.sessionId,
            userMessageId: retryBinding.userMessageId,
            assistantMessageId: retryBinding.assistantMessageId,
            generationId: retryBinding.generationId,
            ...(retryContext && retryContext.parentUserMessageId === retryBinding.userMessageId
              ? {
                  retryOfMessageId: retryContext.targetAssistantId,
                  retryAttemptAt: retryContext.retryAttemptAt,
                }
              : {}),
            latencyTracker: retryLatencyTracker,
            interactionType: 'CHAT',
            surface: 'CHAT',
            model: snapshot.model,
            useSearch,
            session: sessionsRef.current.find((s) => s.id === retryBinding.sessionId),
            isAutoCompact,
            executionMode,
            thinkingLevel:
              thinkingMode !== "none"
                ? (thinkingMode as any)
                : undefined,
            signal: localAbortCtrl.signal,
            customKey: snapshot.customKey || undefined,
            keyId: snapshot.keyId || undefined,
            provider: snapshot.provider as any,
            customBaseUrl: snapshot.customBaseUrl,
            customInstructions: (user || {}).customInstructions,
            githubToken: (user || {}).githubToken,
            onPhase: (phase) => {
              if (!coordinatorRef.current.isActive(retryBinding.runId)) return;
              if (phase === 'thinking' && !thinkingStartedAtByRunRef.current.has(retryBinding.runId)) {
                thinkingStartedAtByRunRef.current.set(retryBinding.runId, Date.now());
              }
              coordinatorRef.current.setPhase(retryBinding.runId, phase);
              if (currentSessionIdRef.current === retryBinding.sessionId) {
                setMessages((prev) => {
                  const idx = prev.findIndex((m) => m.id === retryBinding.assistantMessageId);
                  if (idx === -1 || prev[idx].generationPhase === phase) return prev;
                  const next = [...prev];
                  next[idx] = { ...next[idx], generationPhase: phase };
                  return next;
                });
              }
            },
            onModelSwitch: (newModel, isFallback) => {
              if (!coordinatorRef.current.isActive(retryBinding.runId)) return;
              try {
                console.log('[useChatSessions] retry onModelSwitch to:', newModel, 'isFallback:', isFallback);
                if (!isFallback) {
                  setCurrentModel(newModel);
                }
                const switchedLabel = `${newModel}${activeKey ? ` (${activeKey.name})` : ""}`;
                coordinatorRef.current.recordModelSwitch(retryBinding.runId, switchedLabel, isFallback !== false);
                if (currentSessionIdRef.current === retryBinding.sessionId) {
                  setMessages((prev) => {
                    const last = [...prev];
                    const msgIdx = last.findIndex((m) => m.id === retryBinding.assistantMessageId);
                    if (msgIdx > -1) {
                      last[msgIdx] = {
                        ...last[msgIdx],
                        modelName: switchedLabel,
                        isFallback: isFallback !== false,
                      };
                    }
                    return last;
                  });
                }
              } catch (e) {
                console.error("Model switch handling failed", e);
              }
            },
          },
          (fullContent) => {
            if (!coordinatorRef.current.isActive(retryBinding.runId)) return;
            const currentEffective =
              snapshot.model === ModelId.HYBRID
                ? modelQueueManager.getCurrentModel()
                : snapshot.model;
            const label = `${currentEffective}${activeKey ? ` (${activeKey.name})` : ""}`;
            const currentThought = thinkingStore.get().text;
            coordinatorRef.current.recordChunk(retryBinding.runId, fullContent, currentThought, label);
            const activeReveal = revealControllersByRunRef.current.get(retryBinding.runId);
            if (activeReveal) {
              activeReveal.setReceivedText(fullContent);
              const snap = activeReveal.getSnapshot();
              if (snap.displayedText.length === 0 && fullContent.length > 0) {
                activeReveal.step(16.67);
                updateDisplayedMessageForRun(
                  retryBinding.runId,
                  activeReveal.getSnapshot().displayedText,
                  label,
                  'streaming',
                );
              } else if (snap.isDrained || (typeof document !== 'undefined' && document.hidden)) {
                updateDisplayedMessageForRun(retryBinding.runId, snap.displayedText, label, 'streaming');
              }
              ensureRevealLoop();
            } else {
              updateDisplayedMessageForRun(retryBinding.runId, fullContent, label, 'streaming');
            }
          },
        );

        if (!coordinatorRef.current.isActive(retryBinding.runId)) {
          retryTerminalOutcome = 'stopped';
          return;
        }
        retryTerminalOutcome = 'completed';
        finalizeGenerationRun(retryBinding.runId, 'completed');
      } catch (error: any) {
        const isAborted =
          localAbortCtrl.signal.aborted ||
          error?.name === "AbortError" ||
          error?.message === "Operation aborted";
        const isInterrupted =
          error instanceof ChatStreamInterruptedError ||
          error?.name === "ChatStreamInterruptedError";
        retryTerminalOutcome = isAborted ? 'stopped' : isInterrupted ? 'interrupted' : 'failed';
        if (mainRetryActionId && !isAborted) {
          transparencyLogger.updateAction(mainRetryActionId, {
            status: "failed",
          });
        }
        if (isAborted) {
          const activeReveal = revealControllersByRunRef.current.get(retryBinding.runId);
          const frozenVisible = activeReveal
            ? activeReveal.stop()
            : coordinatorRef.current.getProgress(retryBinding.runId)?.displayedContent ?? '';
          finalizeGenerationRun(retryBinding.runId, 'stopped', {
            displayedContent: frozenVisible,
            skipDrain: true,
          });
        } else if (isInterrupted) {
          const activeReveal = revealControllersByRunRef.current.get(retryBinding.runId);
          const frozenVisible = activeReveal
            ? activeReveal.stop()
            : (error?.partialText || coordinatorRef.current.getProgress(retryBinding.runId)?.displayedContent || '');
          finalizeGenerationRun(retryBinding.runId, 'interrupted', {
            displayedContent: frozenVisible,
            skipDrain: true,
          });
        } else if (!coordinatorRef.current.isFinalized(retryBinding.runId) && coordinatorRef.current.isActive(retryBinding.runId)) {
          const diag = diagnoseAgentError(error);
          const errStatus = typeof error?.status === 'number' ? error.status : undefined;
          const errorMsg: Message = {
            id: retryBinding.assistantMessageId,
            role: "model",
            content: `⚠️ **AI Service Notice: ${diag.title}** \`[${diag.badge}]\`\n\n${diag.description}\n\n💡 **Action:** ${diag.suggestion}`,
            error: diag.description || String(error?.message || 'Service error'),
            errorStatus: errStatus,
            modelName: coordinatorRef.current.getProgress(retryBinding.runId)?.modelName || initialModelLabel,
            interactionType: 'CHAT',
            messageRole: 'ASSISTANT',
            messageKind: 'CHAT_RESPONSE',
            responseCode: 'CHAT_ERROR',
            surface: 'CHAT',
          };
          finalizeGenerationRun(retryBinding.runId, 'error', { errorMessage: errorMsg, skipDrain: true });
          if (addNotification) {
            addNotification(`[${diag.badge}] ${diag.title}`, "error");
          }
        }
      } finally {
        // R4-11 / R6-04 / R6-05: Update retry lifecycle status & label truthfully.
        if (mainRetryActionId && retryTerminalOutcome === 'completed') {
          transparencyLogger.updateAction(mainRetryActionId, {
            status: "completed",
            description: `Generation retry completed (${snapshot.model})`,
          });
        } else if (mainRetryActionId && retryTerminalOutcome === 'stopped') {
          transparencyLogger.updateAction(mainRetryActionId, {
            status: "completed",
            description: `Generation retry stopped (${snapshot.model})`,
          });
        } else if (mainRetryActionId && retryTerminalOutcome === 'interrupted') {
          transparencyLogger.updateAction(mainRetryActionId, {
            status: "failed",
            description: `Generation retry interrupted (${snapshot.model})`,
          });
        } else if (mainRetryActionId && retryTerminalOutcome === 'failed') {
          transparencyLogger.updateAction(mainRetryActionId, {
            status: "failed",
            description: `Generation retry failed (${snapshot.model})`,
          });
        }
        cancellationRegistryRef.current.release(retryBinding.sessionId, retryBinding.runId, localAbortCtrl);
        if (currentSessionIdRef.current === retryBinding.sessionId && coordinatorRef.current.getRunForSession(retryBinding.sessionId) === undefined) {
          setIsLoading(false);
        }
        if (abortControllerRef.current === localAbortCtrl) {
          abortControllerRef.current = null;
        }
      }
    }
  };


  return {
    handleStop,
    handleEditMessage,
    handleRevertMessage,
    handleRegenerateMessage,
    handleRetryMessage,
    handleRateMessage,
    handleToggleRepoModal,
    handleStartEditingSession,
    handleSaveSessionTitle,
    handleImageGen,
    handleVideoGen,
    handlePaste, removeAttachment,
    handleAddRepo,
    handleEnhancePrompt,
    handleSummarizeChat,
    handleSubmit,
    getRootProps, getInputProps, isDragActive
  };
}

export function useDevEngineEffects(options: any) {
  const {
    input, setIsCommandListDismissed, setSelectedCommandIndex,
    showSettings, settingsTab, fetchKnowledgeData,
    addNotification, currentSessionId, sessions, user,
    setAdminLogs, isStateLoaded, apiKeys, customSkills,
    activeKeyId, currentModel, showSkillSuggestions,
    globalEnabledModels, view, autoScroll, scrollRef,
    isLoading, messages, setMetrics, activeSkillIds, setSuggestedSkills,
    setAutocompleteSuggestion, setApiKeys, setCustomSkills, setUser, setIsStateLoaded, setGlobalModelCatalog,

    setTheme, setCurrentModel, modelQueueManager, setActiveKeyId,
    setShowSkillSuggestions, setGlobalEnabledModels, setSessions,
    setModelCatalog, theme, showCommands, filteredCommands,
    syncUserStateRef, explicitModelIntentRef: providedExplicitModelIntentRef,
  } = options;

  const fallbackExplicitModelIntentRef = React.useRef<ExplicitModelIntentTracker>(createExplicitModelIntentTracker());
  const explicitModelIntentRef = providedExplicitModelIntentRef ?? fallbackExplicitModelIntentRef;

  const latestSyncPayloadRef = React.useRef({
    theme,
    currentModel,
    activeKeyId,
    showSkillSuggestions,
    globalEnabledModels,
    apiKeys,
    customSkills,
    sessions,
    isStateLoaded,
  });
  const pendingSyncRevisionRef = React.useRef(0);
  const syncedRevisionRef = React.useRef(0);

  useEffect(() => {
    latestSyncPayloadRef.current = {
      theme,
      currentModel,
      activeKeyId,
      showSkillSuggestions,
      globalEnabledModels,
      apiKeys,
      customSkills,
      sessions,
      isStateLoaded,
    };
  }, [
    theme,
    currentModel,
    activeKeyId,
    showSkillSuggestions,
    globalEnabledModels,
    apiKeys,
    customSkills,
    sessions,
    isStateLoaded,
  ]);

  const lastKeepaliveRevisionRef = React.useRef(-1);
  const lastDispatchedPrefsSnapshotRef = React.useRef<PreferenceSnapshotForDispatch | null>(null);
  const lastObservedPrefsTupleRef = React.useRef<{ userId: string | null; activeKeyId: string; modelId: string; epoch: number } | null>(null);
  const keepaliveDedupRef = React.useRef(createKeepaliveDeduplicationTracker());
  const syncTrackerRef = React.useRef(getSharedSessionSyncTracker());
  const syncQueueRef = React.useRef(
    createSerializedStateSyncQueue<Record<string, any> & { clientRevision: number }>(
      (payload, signal) => apiClient.put<StateSyncResponse>("/api/user/state", payload, { signal }),
    ),
  );

  const flushUserState = React.useCallback(async (override?: Partial<{
    partial: boolean;
    operationType: PersistenceOperationType;
    preferences: Record<string, any>;
    apiKeys: any[];
    customSkills: any[];
    sessions: any[];
    activeKeyId: string;
    deletedSessionIds: string[];
    authoritativeDelete: boolean;
    targetSessionIds: string[];
    timeoutMs: number;
  }>): Promise<boolean> => {
    const token = storageService.getItem("session");
    if (!token) return false;
    const snap = latestSyncPayloadRef.current;
    const scheduledEpoch = syncTrackerRef.current.getCurrentEpoch();
    const myRevision = ++pendingSyncRevisionRef.current;

    const hasExplicitSessions = override?.sessions !== undefined;
    const hasExplicitPrefs = override?.preferences !== undefined || override?.activeKeyId !== undefined;
    const hasExplicitSkills = override?.customSkills !== undefined;
    const hasExplicitKeys = override?.apiKeys !== undefined;
    const hasExplicitDelete = Boolean(override?.deletedSessionIds && override.deletedSessionIds.length > 0);
    // R7-02: Respect explicit `partial: true` OR auto-narrow targeted session/delete/preference writes
    // so unrelated preferences, customSkills, and unchanged sessions are NEVER re-sent.
    const isNarrowPartial =
      override?.partial === true ||
      (!hasExplicitKeys && !hasExplicitSkills && (hasExplicitDelete || (hasExplicitSessions && !hasExplicitPrefs)));

    const body: Record<string, any> = {
      clientRevision: myRevision,
      ...(isNarrowPartial ? { partial: true } : {}),
      ...(override?.operationType ? { operationType: override.operationType } : {}),
      ...(!isNarrowPartial || hasExplicitPrefs
        ? {
            preferences: isNarrowPartial
              ? {
                  ...(override?.activeKeyId !== undefined ? { activeKeyId: override.activeKeyId } : {}),
                  ...(override?.preferences || {}),
                }
              : {
                  theme: snap.theme,
                  currentModel: snap.currentModel,
                  activeKeyId: override?.activeKeyId !== undefined ? override.activeKeyId : snap.activeKeyId,
                  showSkillSuggestions: snap.showSkillSuggestions,
                  enabledModels: snap.globalEnabledModels,
                  ...(override?.preferences || {}),
                },
          }
        : {}),
      ...(!isNarrowPartial || hasExplicitSkills
        ? { customSkills: override?.customSkills !== undefined ? override.customSkills : snap.customSkills }
        : {}),
      ...(!isNarrowPartial || hasExplicitSessions
        ? { sessions: override?.sessions !== undefined ? override.sessions : snap.sessions }
        : {}),
      // R2-11.4 / R2-12: Only transmit apiKeys when explicitly requested so session writes
      // can never erase or race with credentials registered via /api/user/keys.
      ...(hasExplicitKeys ? { apiKeys: override!.apiKeys } : {}),
      ...(hasExplicitDelete
        ? {
            deletedSessionIds: override!.deletedSessionIds,
            ...(override!.authoritativeDelete === true ? { authoritativeDelete: true } : {}),
          }
        : {}),
    };
    const targetSessionIds =
      override?.targetSessionIds && override.targetSessionIds.length > 0
        ? override.targetSessionIds
        : [];
    const result = await syncQueueRef.current.enqueue(body as any, {
      targetSessionIds,
      ...(override?.timeoutMs ? { timeoutMs: override.timeoutMs } : {}),
      submittedDomains: {
        prefsDirty: Boolean(body.preferences),
        skillsDirty: Boolean(body.customSkills),
        hasAuthoritativeDelete: Boolean(body.authoritativeDelete && Array.isArray(body.deletedSessionIds) && body.deletedSessionIds.length > 0),
        hasApiKeys: Boolean(body.apiKeys),
        isFullSync: !isNarrowPartial,
      },
    });
    if (scheduledEpoch === syncTrackerRef.current.getCurrentEpoch() && result.ackOutcome !== 'OBSOLETE_RESPONSE') {
      recordSyncDiagnostic({
        event: "SYNC_FLUSH_STATE_RESULT",
        source: "client_hook",
        epoch: scheduledEpoch,
        clientRev: myRevision,
        serverRevAfter: result.revision,
        correlationId: result.correlationId,
        outcome: result.ackOutcome,
        prefsAck: result.prefsAck,
        skillsAck: result.skillsAck,
        reason: classifyClientStaleReason(result),
        stalenessCategory: classifyClientStalenessCategory(result),
        evidenceLevel: "client_observed",
        globalAcceptedWrite: result.globalAcceptedWrite,
        noOp: result.noOp,
        partial: result.partial,
      });
    }
    if (result.accepted && result.ackOutcome === 'ACCEPTED') {
      if (typeof result.revision === 'number' && Number.isFinite(result.revision)) {
        const serverSyncedRev = syncQueueRef.current.getSyncedRevision();
        syncedRevisionRef.current = Math.max(syncedRevisionRef.current, result.revision, serverSyncedRev);
        pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, serverSyncedRev);
      }
      if (result.timingsMs && typeof result.timingsMs === 'object') {
        const tm = result.timingsMs as Record<string, unknown>;
        recordPersistenceDiagnostics({
          correlationId: result.correlationId,
          operationType: (tm.operationType as PersistenceOperationType) || override?.operationType || 'unknown',
          lockScope: tm.lockScope === 'none' || tm.lockScope === 'session_rows' || tm.lockScope === 'user_row' ? tm.lockScope : 'user_row',
          syncOutcome: result.partial ? 'partial' : result.noOp ? 'no_op' : 'committed',
          payloadBytes: typeof tm.payloadBytes === 'number' ? tm.payloadBytes : undefined,
          payloadBytesSource: typeof tm.payloadBytes === 'number' ? 'measured' : 'unavailable',
          changedSessionCount: typeof tm.changedSessionCount === 'number' ? tm.changedSessionCount : result.appliedSessionIds.length,
          submittedMessageCount: typeof tm.submittedMessageCount === 'number' ? tm.submittedMessageCount : 0,
          queryCount: typeof tm.queryCount === 'number' ? tm.queryCount : undefined,
          affectedRowCount: typeof tm.affectedRowCount === 'number' ? tm.affectedRowCount : undefined,
          lockAcquisitionMs: typeof tm.lockAcquisitionMs === 'number' ? tm.lockAcquisitionMs : undefined,
          ownershipValidationMs: typeof tm.ownershipValidationMs === 'number' ? tm.ownershipValidationMs : undefined,
          sessionReadMs: typeof tm.sessionReadMs === 'number' ? tm.sessionReadMs : undefined,
          messageReadMs: typeof tm.messageReadMs === 'number' ? tm.messageReadMs : undefined,
          sessionWriteMs: typeof tm.sessionWriteMs === 'number' ? tm.sessionWriteMs : undefined,
          messageWriteMs: typeof tm.messageWriteMs === 'number' ? tm.messageWriteMs : undefined,
          transactionDurationMs: typeof tm.transactionDurationMs === 'number' ? tm.transactionDurationMs : undefined,
          totalMs: typeof tm.totalMs === 'number' ? tm.totalMs : undefined,
          timingSource: 'measured',
        });
      }
      return true;
    }
    if (result.ackOutcome === 'OBSOLETE_RESPONSE') {
      return false;
    }
    if (result.error) {
      console.warn("Immediate state sync failed:", (result.error as Error)?.message || 'unknown error');
    } else if (result.staleIgnored) {
      console.warn("State sync ignored as stale by server; server revision:", result.revision);
      if (typeof result.revision === 'number' && Number.isFinite(result.revision)) {
        pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, result.revision);
      }
    } else if (result.ackOutcome === 'AMBIGUOUS') {
      console.warn("State sync returned an ambiguous acknowledgement; baseline was not advanced.");
    }
    return false;
  }, []);

  useEffect(() => {
    const onSessionDeleted = (evt: Event) => {
      const detail = (evt as CustomEvent<{ sessionId?: string; sessions?: ChatSession[] }>).detail;
      if (detail?.sessionId) {
        // R7-02: Send ONLY the deleted session ID (never the full remaining sessions array).
        void flushUserState({
          partial: true,
          operationType: 'session_delete',
          deletedSessionIds: [detail.sessionId],
          authoritativeDelete: true,
        });
      }
    };
    window.addEventListener('devgenie:session-deleted', onSessionDeleted);
    return () => window.removeEventListener('devgenie:session-deleted', onSessionDeleted);
  }, [flushUserState]);

  useEffect(() => {
    if (syncUserStateRef) {
      syncUserStateRef.current = flushUserState;
      return () => {
        if (syncUserStateRef.current === flushUserState) {
          syncUserStateRef.current = null;
        }
      };
    }
  }, [syncUserStateRef, flushUserState]);

  const findSkillSuggestions = (text: string, skills: any[]) => {
    if (!text.trim() || text.length < 3) return [];
    const textLower = text.toLowerCase();
    return skills.filter(s =>
      s.trigger.toLowerCase().includes(textLower) ||
      s.name.toLowerCase().includes(textLower) ||
      s.description.toLowerCase().includes(textLower)
    );
  };

  const currentSession = sessions.find((s: any) => s.id === currentSessionId);
  const lastStatesRef = React.useRef<Record<string, { status?: string; description?: string }>>({});

  useEffect(() => {
    if (!input.startsWith("/")) {
      setIsCommandListDismissed(false);
      setSelectedCommandIndex(0);
    }
  }, [input]);

useEffect(() => {
    if (showSettings && settingsTab === "knowledge") {
      fetchKnowledgeData();
    }
  }, [showSettings, settingsTab]);

useEffect(() => {
    const handleInteraction = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && detail.message) {
        addNotification(
          detail.message,
          detail.action === "query" ? "info" : "success",
        );
        // Automatically sync knowledge details when any new proposal or query interaction occurs
        fetchKnowledgeData();
      }
    };
    const handleKnowledgeUpdate = () => fetchKnowledgeData();

    window.addEventListener("knowledge-interaction", handleInteraction);
    window.addEventListener("knowledge_update_needed", handleKnowledgeUpdate);
    return () => {
      window.removeEventListener("knowledge-interaction", handleInteraction);
      window.removeEventListener(
        "knowledge_update_needed",
        handleKnowledgeUpdate,
      );
    };
  }, []);

useEffect(() => {
    if (currentSessionId && sessions.length > 0) {
      if (currentSession && currentSession.title) {
        document.title = `${currentSession.title} | DevEngine`;
        return;
      }
    }
    document.title = "Dashboard | DevEngine";
  }, [currentSessionId, sessions]);

useEffect(() => {
    document.title = "Dashboard | DevEngine";
    const fetchUserAndState = async () => {
      const hydrationToken = storageService.getItem("session");
      if (!hydrationToken) {
        setIsStateLoaded(true);
        return;
      }
      const hydrationEpoch = syncTrackerRef.current.getCurrentEpoch();
      const isStaleHydration = () =>
        storageService.getItem("session") !== hydrationToken ||
        syncTrackerRef.current.getCurrentEpoch() !== hydrationEpoch;

      try {
        const data = await apiClient.get<any>("/api/auth/me");
        if (isStaleHydration()) return;
        setUser(data);

        // Now fetch state
        const stateData = await apiClient.get<any>("/api/user/state");
        if (isStaleHydration()) return;
        if (typeof stateData.revision === 'number' && Number.isFinite(stateData.revision)) {
          pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, stateData.revision);
          syncedRevisionRef.current = Math.max(syncedRevisionRef.current, stateData.revision);
          syncQueueRef.current.syncFromServer(stateData.revision);
        }
        const hydratedKeys = Array.isArray(stateData.apiKeys) ? stateData.apiKeys : [];
        const hydratedActiveKeyId = stateData.preferences?.activeKeyId || "";
        const hydratedEnabledModels = Array.isArray(stateData.preferences?.enabledModels)
          ? stateData.preferences.enabledModels
          : [];

        // Fetch model catalog before selecting initial model so compatibility checks are exact
        let hydratedCatalog: any[] = [];
        try {
          const modelsData = await apiClient.get<any[]>("/api/models/info");
          if (isStaleHydration()) return;
          if (Array.isArray(modelsData) && modelsData.length > 0) {
            hydratedCatalog = modelsData;
            setModelCatalog(modelsData);
            setGlobalModelCatalog(modelsData);
          }
        } catch (e) {
          console.warn("Failed to fetch model catalog", e);
        }
        if (isStaleHydration()) return;

        if (stateData.preferences) {
          setTheme(stateData.preferences.theme || "midnight");
          setActiveKeyId(hydratedActiveKeyId);
          setShowSkillSuggestions(
            stateData.preferences.showSkillSuggestions ?? true,
          );
          if (hydratedEnabledModels.length > 0) {
            setGlobalEnabledModels(hydratedEnabledModels);
          }
        } else {
          setActiveKeyId("");
        }

        // R2-11.4: Preserve any credentials registered locally while hydration was in flight.
        setApiKeys((prevKeys: any[]) => {
          if (!Array.isArray(prevKeys) || prevKeys.length === 0) return hydratedKeys;
          const byId = new Map<string, any>();
          for (const k of hydratedKeys) {
            if (k?.id) byId.set(k.id, k);
          }
          for (const k of prevKeys) {
            if (k?.id && !byId.has(k.id)) byId.set(k.id, k);
          }
          return Array.from(byId.values());
        });
        clearLegacyGlobalModelPreference();

        const activeKeyObj = hydratedKeys.find((k: any) => k?.id === hydratedActiveKeyId) || null;
        const resolvedProvider = activeKeyObj ? normalizeProviderName(activeKeyObj.provider) : "google";
        const scopedPref = readScopedModelPreference(
          data?.id,
          resolvedProvider,
          hydratedActiveKeyId || "system",
          activeKeyObj?.models,
          hydratedCatalog,
        );
        const preferredCandidate = stateData.preferences?.currentModel || scopedPref;
        const resolvedModel = pickBestModelForContext({
          preferredModel: preferredCandidate,
          provider: resolvedProvider,
          activeKey: activeKeyObj,
          globalEnabledModels: hydratedEnabledModels,
          modelCatalog: hydratedCatalog,
        });
        if (resolvedModel) {
          setCurrentModel(resolvedModel);
          modelQueueManager.promoteToCurrent(resolvedModel);
          writeScopedModelPreference(resolvedModel, data?.id, resolvedProvider, hydratedActiveKeyId || "system");
        }

        if (stateData.customSkills) {
          setCustomSkills(Array.isArray(stateData.customSkills) ? stateData.customSkills : []);
        }
        if (stateData.sessions) {
          const userSessions = Array.isArray(stateData.sessions) ? stateData.sessions : [];
          const tracker = syncTrackerRef.current;
          // R2-08 / R6-02: Never let a late hydration response overwrite a locally mutated
          // or strictly newer local session snapshot.
          setSessions((prevSessions: any[]) => {
            const merged = new Map<string, any>();
            for (const s of userSessions) {
              if (s?.id) merged.set(s.id, s);
            }
            if (Array.isArray(prevSessions)) {
              for (const localS of prevSessions) {
                if (!localS?.id) continue;
                const serverS = merged.get(localS.id);
                const localTs = new Date(localS.updatedAt || 0).getTime();
                const serverTs = serverS ? new Date(serverS.updatedAt || 0).getTime() : 0;
                const hasPendingLocal = tracker.hasPendingLocalMutation(localS.id);
                if (!serverS || hasPendingLocal || localTs > serverTs) {
                  merged.set(localS.id, localS);
                }
              }
            }
            return Array.from(merged.values()).sort((a: any, b: any) => {
              const tB = new Date(b.updatedAt || 0).getTime();
              const tA = new Date(a.updatedAt || 0).getTime();
              return tB - tA;
            });
          });
        }
      } catch (e) {
        if (isStaleHydration()) return;
        console.error("Failed to fetch user context", e);
        sharedRecoveryVersionBySession.clear();
        clearChatDiagnostics();
        clearPersistenceDiagnostics();
        clearSyncDiagnostics();
        setUser(null);
      } finally {
        if (!isStaleHydration()) {
          setIsStateLoaded(true);
        }
      }
    };
    fetchUserAndState();
  }, []);

useEffect(() => {
    if (user?.role !== "ADMIN") return;

    const handleGlobalError = (event: ErrorEvent) => {
      setAdminLogs((prev) => [
        ...prev,
        `[RUNTIME_ERROR] ${event.message} (Position: ${event.filename?.split("/").pop() || "unknown"}:${event.lineno}:${event.colno})`,
      ]);
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      setAdminLogs((prev) => [
        ...prev,
        `[REJECTION] Unresolved promise: ${event.reason?.message || event.reason}`,
      ]);
    };
    
    // Connect to Backend System Logs
    const token = storageService.getItem('session');
    let evtSource: EventSource | null = null;
    if (token) {
      evtSource = new EventSource(`/api/admin/logs?token=${token}`);
      evtSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'history') {
            setAdminLogs(prev => [...prev, ...data.logs]);
          } else if (data.type === 'log') {
            setAdminLogs(prev => [...prev, data.log]);
          }
        } catch(e) {}
      };
      evtSource.onerror = () => {
         // silently close/reconnect
      };
    }

    // Intercept console logs to pipe to System CLI Console
    const origLog = console.log;
    const origInfo = console.info;
    const origWarn = console.warn;
    const origError = console.error;
    
    const stringifyArgs = (args: any[]) => args.map(a => {
      if (a instanceof Error) {
        return `${a.name}: ${a.message}`;
      }
      if (typeof a === 'object' && a !== null) {
        try {
          // If object has no keys (like some custom error instances Event etc), try to read its properties
          const str = JSON.stringify(a);
          if (str === '{}' && a.message) return a.message;
          return str;
        } catch (e) {
          return String(a);
        }
      }
      return String(a);
    }).join(' ');

    console.log = (...args) => {
      origLog(...args);
      setAdminLogs(prev => [...prev, `[LOG] ${stringifyArgs(args)}`]);
    };
    console.info = (...args) => {
      origInfo(...args);
      setAdminLogs(prev => [...prev, `[INFO] ${stringifyArgs(args)}`]);
    };
    console.warn = (...args) => {
      origWarn(...args);
      setAdminLogs(prev => [...prev, `[WARN] ${stringifyArgs(args)}`]);
    };
    console.error = (...args) => {
      origError(...args);
      setAdminLogs(prev => [...prev, `[ERROR] ${stringifyArgs(args)}`]);
    };

    window.addEventListener("error", handleGlobalError);
    window.addEventListener("unhandledrejection", handleUnhandledRejection);

    return () => {
      if (evtSource) {
        evtSource.close();
        evtSource = null;
      }
      console.log = origLog;
      console.info = origInfo;
      console.warn = origWarn;
      console.error = origError;
      window.removeEventListener("error", handleGlobalError);
      window.removeEventListener(
        "unhandledrejection",
        handleUnhandledRejection,
      );
    };
  }, [user]);

useEffect(() => {
    if (user?.role !== "ADMIN") return;

    const unsubscribe = transparencyLogger.subscribe((actions) => {
      // Process from oldest to newest (chronological order)
      const reversed = [...actions].reverse();
      const newLogs: string[] = [];
      const updatedStates = { ...lastStatesRef.current };

      for (const action of reversed) {
        const lastState = lastStatesRef.current[action.id];
        const currentStatus = action.status || "pending";

        if (!lastState) {
          // Entirely new action
          newLogs.push(
            `[SYSTEM] RUNNING: ${action.category} - ${action.description}`,
          );
          updatedStates[action.id] = {
            status: currentStatus,
            description: action.description,
          };
        } else if (lastState.status !== currentStatus) {
          // Transitioned state
          if (currentStatus === "completed") {
            newLogs.push(
              `[SUCCESS] Task "${action.description}" completed successfully.`,
            );
          } else if (currentStatus === "failed") {
            let errorMsg = "";
            const payload = action.outputPayload;
            if (payload) {
              if (payload.error) {
                errorMsg =
                  typeof payload.error === "object"
                    ? JSON.stringify(payload.error)
                    : String(payload.error);
              } else {
                errorMsg = JSON.stringify(payload);
              }
            }
            newLogs.push(
              `[API_FAILURE] Task "${action.description}" failed: ${errorMsg || "Unknown integration error arose."}`,
            );
          }
          updatedStates[action.id] = {
            status: currentStatus,
            description: action.description,
          };
        }
      }

      if (newLogs.length > 0) {
        setAdminLogs((prev) => [...prev, ...newLogs]);
      }
      lastStatesRef.current = updatedStates;
    });

    return unsubscribe;
  }, [user]);

useEffect(() => {
    const activeUserId = user?.id ?? null;
    const tracker = syncTrackerRef.current;
    const trackerUserId = tracker.getCurrentUserId();
    // Reset baseline & sync queue cleanly on account change/logout, WITHOUT wiping
    // pre-hydration local mutations made before initial /api/auth/me returned (R5-04 / R6-02).
    const didResetForAccount = tracker.isSeeded()
      ? tracker.ensureUser(activeUserId)
      : (trackerUserId !== null && trackerUserId !== activeUserId
          ? (tracker.reset(activeUserId), true)
          : false);
    if (didResetForAccount) {
      syncQueueRef.current.resetForAccountSwitch();
      sharedRecoveryVersionBySession.clear();
      clearChatDiagnostics();
      clearPersistenceDiagnostics();
      clearSyncDiagnostics();
      pendingSyncRevisionRef.current = 0;
      syncedRevisionRef.current = 0;
      lastKeepaliveRevisionRef.current = -1;
      lastDispatchedPrefsSnapshotRef.current = null;
      lastObservedPrefsTupleRef.current = null;
      keepaliveDedupRef.current.reset();
      explicitModelIntentRef.current.clear();
    }
    if (!isStateLoaded) return;
    const token = storageService.getItem("session");
    if (!token) return;

    const scheduledEpoch = tracker.getCurrentEpoch();
    const prefsSnapshot = {
      theme,
      currentModel,
      activeKeyId,
      showSkillSuggestions,
      enabledModels: globalEnabledModels,
    };
    const prefsHash = tracker.hashSnapshot(prefsSnapshot);
    const skillsHash = tracker.hashSnapshot(customSkills || []);

    // Seed baselines on initial hydration without triggering a redundant full PUT (R4-07/R4-08/R5-04).
    // If local mutations occurred BEFORE hydration completed, fall through immediately to dispatch them (R6-02).
    if (!tracker.isSeeded()) {
      tracker.seedBaseline(sessions || [], prefsHash, skillsHash, activeUserId);
      lastDispatchedPrefsSnapshotRef.current = prefsSnapshot;
      lastObservedPrefsTupleRef.current = {
        userId: activeUserId,
        activeKeyId,
        modelId: currentModel,
        epoch: scheduledEpoch,
      };
      if (!tracker.hasAnyPendingLocalMutations()) {
        return;
      }
    }

    const currentTuple = {
      userId: activeUserId,
      activeKeyId,
      modelId: currentModel,
      epoch: scheduledEpoch,
    };
    const prevTuple = lastObservedPrefsTupleRef.current;
    if (
      prevTuple &&
      (prevTuple.userId !== currentTuple.userId ||
        prevTuple.activeKeyId !== currentTuple.activeKeyId ||
        prevTuple.modelId !== currentTuple.modelId ||
        prevTuple.epoch !== currentTuple.epoch)
    ) {
      explicitModelIntentRef.current.invalidateIfMismatch(currentTuple);
    }
    lastObservedPrefsTupleRef.current = currentTuple;

    const diff = tracker.computeDiff(sessions || [], prefsHash, skillsHash);

    // Skip network PUT completely when nothing changed (0 redundant writes!).
    // Also retire any obsolete explicit intent matching this unchanged selection.
    if (!diff.hasChanges) {
      explicitModelIntentRef.current.invalidateMatching(currentTuple);
      return;
    }

    const runBoundedSessionRescue = async (
      batch: ReturnType<typeof tracker.beginDispatch>,
      serverRev: number,
      isReconcile: boolean,
      appliedIds: readonly string[],
      staleOnlyIds: readonly string[] | null,
    ): Promise<void> => {
      if (!isReconcile && scheduledEpoch === tracker.getCurrentEpoch() && batch.sessionFingerprints.size > 0) {
        // Proceed with bounded single session-only rescue.
      } else {
        return;
      }
      const rescueSnap = latestSyncPayloadRef.current;
      if (!rescueSnap.isStateLoaded) return;
      const rescuePrefsHash = tracker.hashSnapshot({
        theme: rescueSnap.theme,
        currentModel: rescueSnap.currentModel,
        activeKeyId: rescueSnap.activeKeyId,
        showSkillSuggestions: rescueSnap.showSkillSuggestions,
        enabledModels: rescueSnap.globalEnabledModels,
      });
      const rescueSkillsHash = tracker.hashSnapshot(rescueSnap.customSkills || []);
      const rescueFullDiff = tracker.computeDiff(rescueSnap.sessions || [], rescuePrefsHash, rescueSkillsHash);
      const appliedSet = new Set(appliedIds);
      const staleFilter = staleOnlyIds ? new Set(staleOnlyIds) : null;
      const stillDirtySessions = rescueFullDiff.dirtySessions.filter((s: any) =>
        batch.sessionFingerprints.has(s.id) &&
        !appliedSet.has(s.id) &&
        (staleFilter === null || staleFilter.has(s.id)),
      );
      if (stillDirtySessions.length === 0 || scheduledEpoch !== tracker.getCurrentEpoch()) {
        return;
      }
      const sessionOnlyDiff = {
        ...rescueFullDiff,
        prefsDirty: false,
        skillsDirty: false,
        dirtySessions: stillDirtySessions,
        hasChanges: true,
      };
      const rescueBatch = tracker.beginDispatch(sessionOnlyDiff, rescuePrefsHash, rescueSkillsHash);
      const rescueRev = Math.max(++pendingSyncRevisionRef.current, serverRev);
      pendingSyncRevisionRef.current = rescueRev;
      const rescueResult = await syncQueueRef.current.enqueue(
        {
          clientRevision: rescueRev,
          partial: true,
          operationType: 'autosave',
          sessions: stillDirtySessions,
        },
        {
          targetSessionIds: stillDirtySessions.map((s: any) => s.id),
          coalesceKey: 'debounced-session-rescue',
          submittedDomains: { prefsDirty: false, skillsDirty: false },
        },
      );
      if (
        scheduledEpoch === tracker.getCurrentEpoch() &&
        (rescueResult.ackOutcome === 'ACCEPTED' || rescueResult.ackOutcome === 'PARTIAL_ACCEPTED')
      ) {
        if (typeof rescueResult.revision === 'number' && Number.isFinite(rescueResult.revision)) {
          syncedRevisionRef.current = Math.max(syncedRevisionRef.current, rescueResult.revision);
          pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, rescueResult.revision);
        }
        tracker.acknowledge(rescueBatch, {
          accepted: true,
          appliedSessionIds: rescueResult.hasAppliedSessionIdsContract ? rescueResult.appliedSessionIds : undefined,
          ackPreferences: false,
          ackSkills: false,
        });
      } else {
        tracker.acknowledge(rescueBatch, { accepted: false });
      }
    };

    const dispatchAutoSync = async (isReconcile = false, scheduledIntentSeq?: number): Promise<void> => {
      if (scheduledEpoch !== tracker.getCurrentEpoch()) {
        return;
      }
      const snap = latestSyncPayloadRef.current;
      if (!snap.isStateLoaded) return;
      const livePrefsSnapshot = {
        theme: snap.theme,
        currentModel: snap.currentModel,
        activeKeyId: snap.activeKeyId,
        showSkillSuggestions: snap.showSkillSuggestions,
        enabledModels: snap.globalEnabledModels,
      };
      const livePrefsHash = tracker.hashSnapshot(livePrefsSnapshot);
      const liveSkillsHash = tracker.hashSnapshot(snap.customSkills || []);
      const rawLiveDiff = tracker.computeDiff(snap.sessions || [], livePrefsHash, liveSkillsHash);
      const isPrefsOnlyRaw = shouldDispatchPreferenceSyncImmediately(rawLiveDiff);
      const hasSurvivingPrefsOwner = isPrefsOnlyRaw
        ? tracker.hasLatestInFlightPrefsMatching(livePrefsHash)
        : tracker.hasSurvivingPrefsOwnerForCoalesceKey(livePrefsHash, 'debounced-auto-sync');
      const liveDiff =
        rawLiveDiff.prefsDirty && hasSurvivingPrefsOwner
          ? {
              ...rawLiveDiff,
              prefsDirty: false,
              hasChanges: rawLiveDiff.skillsDirty || rawLiveDiff.dirtySessions.length > 0,
            }
          : rawLiveDiff;
      if (!liveDiff.hasChanges) {
        if (scheduledIntentSeq !== undefined) {
          explicitModelIntentRef.current.consumeMatching({
            userId: activeUserId,
            activeKeyId: livePrefsSnapshot.activeKeyId,
            modelId: livePrefsSnapshot.currentModel,
            epoch: scheduledEpoch,
            seq: scheduledIntentSeq,
          });
        }
        return;
      }
      if (isReconcile && !liveDiff.prefsDirty) {
        return;
      }
      const isPrefsOnlyLive = shouldDispatchPreferenceSyncImmediately(liveDiff);
      const batch = tracker.beginDispatch(liveDiff, livePrefsHash, liveSkillsHash, {
        coalesceKey: isPrefsOnlyLive ? 'immediate-preference-sync' : 'debounced-auto-sync',
        initialDispatchPhase: 'queued',
      });
      if (liveDiff.prefsDirty) {
        lastDispatchedPrefsSnapshotRef.current = livePrefsSnapshot;
        if (scheduledIntentSeq !== undefined) {
          explicitModelIntentRef.current.consumeMatching({
            userId: activeUserId,
            activeKeyId: livePrefsSnapshot.activeKeyId,
            modelId: livePrefsSnapshot.currentModel,
            epoch: scheduledEpoch,
            seq: scheduledIntentSeq,
          });
        }
      }
      const myRevision = ++pendingSyncRevisionRef.current;
      const opType: PersistenceOperationType = liveDiff.dirtySessions.length > 0
        ? 'autosave'
        : liveDiff.prefsDirty
        ? 'preference_update'
        : 'skills_update';
      const body: Record<string, any> & { clientRevision: number } = {
        clientRevision: myRevision,
        partial: true,
        operationType: opType,
        ...(liveDiff.prefsDirty ? { preferences: livePrefsSnapshot } : {}),
        ...(liveDiff.skillsDirty ? { customSkills: snap.customSkills } : {}),
        ...(liveDiff.dirtySessions.length > 0 ? { sessions: liveDiff.dirtySessions } : {}),
      };
      // Omit apiKeys; separate coalesceKey prevents dropping queued session writes.
      const autoSubmittedDomains = { prefsDirty: liveDiff.prefsDirty, skillsDirty: liveDiff.skillsDirty };
      const onBeforeDispatch = () => {
        tracker.markBatchDispatched(batch);
      };
      const result = await syncQueueRef.current.enqueue(
        body,
        isPrefsOnlyLive
          ? { targetSessionIds: liveDiff.dirtySessions.map((s: any) => s.id), coalesceKey: 'immediate-preference-sync', submittedDomains: autoSubmittedDomains, onBeforeDispatch }
          : { targetSessionIds: liveDiff.dirtySessions.map((s: any) => s.id), coalesceKey: 'debounced-auto-sync', submittedDomains: autoSubmittedDomains, onBeforeDispatch },
      );
      if (scheduledEpoch !== tracker.getCurrentEpoch() || result.ackOutcome === 'OBSOLETE_RESPONSE') {
        tracker.acknowledge(batch, { accepted: false });
        return;
      }
      if ((result.accepted && result.ackOutcome === 'ACCEPTED') || result.ackOutcome === 'PARTIAL_ACCEPTED') {
        if (typeof result.revision === 'number' && Number.isFinite(result.revision)) {
          const serverSyncedRev = syncQueueRef.current.getSyncedRevision();
          syncedRevisionRef.current = Math.max(syncedRevisionRef.current, result.revision, serverSyncedRev);
          pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, serverSyncedRev);
        }
        tracker.acknowledge(batch, {
          accepted: true,
          appliedSessionIds: result.hasAppliedSessionIdsContract ? result.appliedSessionIds : undefined,
          ackPreferences: result.prefsAck === 'confirmed',
          ackSkills: result.skillsAck === 'confirmed',
        });
        if (result.ackOutcome === 'PARTIAL_ACCEPTED') {
          if (result.staleIgnored) {
            console.warn("State sync ignored as stale by server; server revision:", result.revision);
          } else if (result.staleSessionIds.length > 0) {
            console.warn("State sync partially accepted; stale session count:", result.staleSessionIds.length);
          }
          if (typeof result.revision === 'number' && Number.isFinite(result.revision) && result.staleSessionIds.length > 0) {
            await runBoundedSessionRescue(batch, result.revision, isReconcile, result.appliedSessionIds, result.staleSessionIds);
          }
        }
        if (!isReconcile && scheduledEpoch === tracker.getCurrentEpoch()) {
          const postSnap = latestSyncPayloadRef.current;
          const postPrefsHash = tracker.hashSnapshot({
            theme: postSnap.theme,
            currentModel: postSnap.currentModel,
            activeKeyId: postSnap.activeKeyId,
            showSkillSuggestions: postSnap.showSkillSuggestions,
            enabledModels: postSnap.globalEnabledModels,
          });
          if (postPrefsHash !== batch.prefsHash && tracker.needsPrefsReconcile(postPrefsHash) && !tracker.hasLatestInFlightPrefsMatching(postPrefsHash)) {
            recordSyncDiagnostic({ event: 'SYNC_RECONCILE_EVALUATED', source: 'client_hook', epoch: scheduledEpoch, batchToken: batch.token, reason: 'prefs_changed_in_flight' });
            void dispatchAutoSync(true);
          }
        }
      } else if (result.staleIgnored) {
        tracker.acknowledge(batch, { accepted: false });
        console.warn("State sync ignored as stale by server; server revision:", result.revision);
        const hasFiniteServerRev = typeof result.revision === 'number' && Number.isFinite(result.revision);
        if (hasFiniteServerRev) {
          pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, result.revision);
        }
        if (hasFiniteServerRev && (batch.prefsDirty || batch.skillsDirty)) {
          recordSyncDiagnostic({ event: 'SYNC_STALE_OBSERVED', source: 'client_hook', epoch: scheduledEpoch, batchToken: batch.token, clientRev: myRevision, serverRevAfter: result.revision, correlationId: result.correlationId, prefsDirty: batch.prefsDirty, skillsDirty: batch.skillsDirty, outcome: result.ackOutcome, reason: 'stale_unspecified', stalenessCategory: 'stale_unspecified', evidenceLevel: 'client_observed' });
          recordSyncDiagnostic({ event: 'SYNC_RESCUE_EVALUATED', source: 'client_hook', epoch: scheduledEpoch, batchToken: batch.token, serverRevAfter: result.revision, prefsDirty: batch.prefsDirty, skillsDirty: batch.skillsDirty, reason: 'session_rescue_dispatched' });
          await runBoundedSessionRescue(batch, result.revision!, isReconcile, [], null);
        } else {
          recordSyncDiagnostic({ event: 'SYNC_STALE_OBSERVED', source: 'client_hook', epoch: scheduledEpoch, batchToken: batch.token, clientRev: myRevision, serverRevAfter: result.revision, correlationId: result.correlationId, prefsDirty: batch.prefsDirty, skillsDirty: batch.skillsDirty, outcome: result.ackOutcome, reason: 'stale_unspecified', stalenessCategory: 'stale_unspecified', evidenceLevel: 'client_observed' });
        }
      } else if (result.ackOutcome === 'AMBIGUOUS') {
        tracker.acknowledge(batch, { accepted: false });
        console.warn("State sync returned an ambiguous acknowledgement; baseline was not advanced.");
      } else {
        tracker.acknowledge(batch, { accepted: false });
        if (result.error) {
          console.warn("Failed to sync state, will retry on next update", result.error);
        }
      }
    };

    const matchedIntent = explicitModelIntentRef.current.getMatching(currentTuple);
    const scheduledIntentSeq = matchedIntent?.seq;

    // PRC-02.8-F01 / PRC-02.11-F01 / PRC-02.12-F02 / PREF-01A-F01: Dispatch preference-only
    // updates promptly. Explicit user-initiated model-only switches on the same key/theme/
    // enabledModels dispatch immediately (0ms) with causal seq ownership; automatic model
    // changes (fallback, hydration, catalog reconciliation) and chained key->model switches
    // retain the 50ms coalesce window.
    if (shouldDispatchPreferenceSyncImmediately(diff)) {
      const hasMatchingExplicitIntent = Boolean(matchedIntent);
      if (
        shouldDispatchModelSyncImmediately({
          prev: lastDispatchedPrefsSnapshotRef.current,
          next: prefsSnapshot,
          hasMatchingExplicitIntent,
        })
      ) {
        void dispatchAutoSync(false, scheduledIntentSeq);
        return;
      }
      const prefTimer = setTimeout(() => {
        void dispatchAutoSync(false, scheduledIntentSeq);
      }, 50);
      return () => clearTimeout(prefTimer);
    }

    const timer = setTimeout(() => {
      void dispatchAutoSync(false, scheduledIntentSeq);
    }, 300); // Debounce
    return () => clearTimeout(timer);
  }, [
    user?.id,
    sessions,
    customSkills,
    activeKeyId,
    theme,
    currentModel,
    showSkillSuggestions,
    globalEnabledModels,
    isStateLoaded,
  ]);

  useEffect(() => {
    const flushWithKeepalive = () => {
      const snap = latestSyncPayloadRef.current;
      if (!snap.isStateLoaded) return;
      const dirtyIds = syncTrackerRef.current.getPendingLocalMutationIds();
      // R7-02 / PRC-02.8-F02: Fail closed unconditionally when zero local session mutations are dirty.
      // Never convert empty dirtyIds into an unfiltered historical session keepalive payload.
      if (dirtyIds.length === 0) return;
      const token = storageService.getItem("session");
      if (!token) return;
      const currentEpoch = syncTrackerRef.current.getCurrentEpoch();
      const plan = resolveKeepaliveFlushPlan({
        isStateLoaded: snap.isStateLoaded,
        hasToken: Boolean(token),
        dirtyIds,
        sessions: snap.sessions,
        maxBytes: MAX_KEEPALIVE_PAYLOAD_BYTES,
        pendingRevision: pendingSyncRevisionRef.current,
        syncedRevision: syncedRevisionRef.current,
        lastKeepaliveBody: keepaliveDedupRef.current.getSuppressedBody(currentEpoch, token),
      });
      if (!plan) return;
      const attemptHandle = keepaliveDedupRef.current.beginAttempt(currentEpoch, plan.payload.body, token);
      if (!attemptHandle) return;
      let expectedSessionIds: string[] = [];
      try {
        const parsed = JSON.parse(plan.payload.body);
        if (Array.isArray(parsed?.sessions)) {
          expectedSessionIds = parsed.sessions
            .map((s: any) => (typeof s?.id === "string" ? s.id : ""))
            .filter(Boolean);
        }
      } catch {
        expectedSessionIds = [];
      }
      const recordOutcome = (outcome: "accepted" | "failed" | "auth_rejected") => {
        if (syncTrackerRef.current.getCurrentEpoch() !== currentEpoch) return;
        if (outcome === "accepted") {
          if (keepaliveDedupRef.current.markAccepted(attemptHandle)) {
            lastKeepaliveRevisionRef.current = Math.max(lastKeepaliveRevisionRef.current, plan.effectiveRev);
          }
        } else if (outcome === "auth_rejected") {
          keepaliveDedupRef.current.markAuthRejected(attemptHandle);
        } else {
          keepaliveDedupRef.current.markFailed(attemptHandle);
        }
      };
      try {
        const reqPromise = fetch("/api/user/state", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: plan.payload.body,
          keepalive: true,
        });
        void reqPromise
          .then(async (res) => {
            if (syncTrackerRef.current.getCurrentEpoch() !== currentEpoch) return;
            if (res.status === 401 || res.status === 403) {
              recordOutcome("auth_rejected");
              return;
            }
            if (!res.ok) {
              recordOutcome("failed");
              return;
            }
            if (res.status === 204) {
              recordOutcome("accepted");
              return;
            }
            let body: StateSyncResponse | null = null;
            try {
              body = (await res.json()) as StateSyncResponse;
            } catch {
              body = null;
            }
            if (syncTrackerRef.current.getCurrentEpoch() !== currentEpoch) return;
            recordOutcome(classifyKeepaliveResponse(res.status, res.ok, body, expectedSessionIds));
          })
          .catch(() => {
            recordOutcome("failed");
          });
      } catch {
        // Synchronous fetch throw must never poison deduplication for future lifecycle events.
        recordOutcome("failed");
      }
    };
    window.addEventListener("pagehide", flushWithKeepalive);
    window.addEventListener("beforeunload", flushWithKeepalive);
    return () => {
      window.removeEventListener("pagehide", flushWithKeepalive);
      window.removeEventListener("beforeunload", flushWithKeepalive);
      // Cancel any queued/in-flight normal sync tasks and invalidate keepalive state when /app unmounts
      // so a previous account's queued write or late callback can never affect a new account.
      keepaliveDedupRef.current.reset();
      syncQueueRef.current.resetForAccountSwitch();
      explicitModelIntentRef.current.clear();
    };
  }, []);

  useEffect(() => {
    // Legacy reset handler removed
  }, []);

useEffect(() => {
    if (view === "knowledge") {
      fetchKnowledgeData();
    }
  }, [view]);

useEffect(() => {
    if (autoScroll && scrollRef.current) {
      // Only auto-scroll if user is still near bottom (never yank user away from reading history)
      const el = scrollRef.current;
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distanceFromBottom < 180 || !isLoading) {
        el.scrollTo({
          top: el.scrollHeight,
          behavior: isLoading ? "auto" : "smooth",
        });
      }
    }
  }, [messages, autoScroll, isLoading]);

useEffect(() => {
    const interval = setInterval(() => {
      setMetrics(geminiService.getAllMetrics());
    }, 2000);
    return () => clearInterval(interval);
  }, []);

useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const allAvailableSkills = [...DEFAULT_SKILLS, ...customSkills];
        const matches = findSkillSuggestions(input, allAvailableSkills);
        setSuggestedSkills(
          matches.filter((s) => !activeSkillIds.includes(s.id)),
        );
      } catch (e) {
        setSuggestedSkills([]);
      }
    }, 100);
    return () => clearTimeout(timer);
  }, [input, customSkills, activeSkillIds]);

useEffect(() => {
    const trimmed = input.trim();
    if (trimmed.length < 3 || trimmed.startsWith('/')) {
      setAutocompleteSuggestion("");
      return;
    }
    const activeKey = apiKeys.find((k) => k.id === activeKeyId);
    if (activeKey && String(activeKey.provider || 'google').toLowerCase() !== 'google') {
      setAutocompleteSuggestion("");
      return;
    }

    let isMounted = true;
    const abortController = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const suggestion = await geminiService.generateAutocomplete(
          input,
          toUsableCustomKey(activeKey?.key),
          abortController.signal,
        );
        if (isMounted && !abortController.signal.aborted) {
          setAutocompleteSuggestion(suggestion);
        }
      } catch (e) {
        if (isMounted && !abortController.signal.aborted) {
          setAutocompleteSuggestion("");
        }
      }
    }, 800);
    return () => {
      isMounted = false;
      abortController.abort();
      clearTimeout(timer);
    };
  }, [input, activeKeyId, apiKeys]);

useEffect(() => {
    if (showCommands) {
      setSelectedCommandIndex((prev) => {
        if (prev >= filteredCommands.length) return 0;
        return prev;
      });
    }
  }, [showCommands, filteredCommands.length]);

}
