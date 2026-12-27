/**
 * Shared privacy-safe persistence diagnostics & generation finality helpers (R7-01 / R7-03 / R7-09).
 *
 * Pure module (zero Node/DOM-only APIs) safe for server controllers, client hooks,
 * AdminDebugView, and deterministic Node unit tests.
 *
 * SECURITY / PRIVACY:
 * - Never stores message content, prompts, API keys, credentials, emails, tokens, or SQL parameters.
 * - Strictly distinguishes measured timings (numeric >= 0), estimated values, and unavailable (`undefined`).
 */

import { decodeMessageMetaFromAttachments, type PersistedMessageMeta } from './streamingProtocol.js';

export type PersistenceOperationType =
  | 'chat_completion'
  | 'chat_stop'
  | 'edit'
  | 'revert'
  | 'regenerate'
  | 'autosave'
  | 'preference_update'
  | 'skills_update'
  | 'session_delete'
  | 'recovery'
  | 'unload'
  | 'credential_registration'
  | 'full_sync'
  | 'unknown';

export const VALID_PERSISTENCE_OPERATIONS: ReadonlySet<string> = new Set<PersistenceOperationType>([
  'chat_completion',
  'chat_stop',
  'edit',
  'revert',
  'regenerate',
  'autosave',
  'preference_update',
  'skills_update',
  'session_delete',
  'recovery',
  'unload',
  'credential_registration',
  'full_sync',
  'unknown',
]);

export function normalizeOperationType(raw: unknown, fallback: PersistenceOperationType = 'unknown'): PersistenceOperationType {
  if (typeof raw === 'string' && VALID_PERSISTENCE_OPERATIONS.has(raw)) {
    return raw as PersistenceOperationType;
  }
  return fallback;
}

export type SyncOutcome =
  | 'committed'
  | 'no_op'
  | 'stale_ignored'
  | 'partial'
  | 'persistence_pending'
  | 'persistence_failed'
  | 'conflict'
  | 'lock_timeout'
  | 'db_timeout';

export type RecoveryOutcome =
  | 'none'
  | 'saved_local_draft'
  | 'preserved_previous'
  | 'reconciled_server'
  | 'recovered_from_db'
  | 'cleared_after_ack';

export type PersistenceTimingSource = 'measured' | 'estimated' | 'unavailable';

export interface PersistenceTimingSummary {
  correlationId?: string;
  operationType: PersistenceOperationType;
  lockScope: 'none' | 'session_rows' | 'user_row';
  syncOutcome: SyncOutcome;
  recoveryOutcome?: RecoveryOutcome;
  payloadBytes?: number;
  payloadBytesSource?: PersistenceTimingSource;
  changedSessionCount: number;
  submittedMessageCount: number;
  queryCount?: number;
  affectedRowCount?: number;
  poolAcquireMs?: number;
  lockAcquisitionMs?: number;
  ownershipValidationMs?: number;
  sessionReadMs?: number;
  messageReadMs?: number;
  sessionWriteMs?: number;
  messageWriteMs?: number;
  transactionDurationMs?: number;
  commitMs?: number;
  totalMs?: number;
  timingSource: PersistenceTimingSource;
  recordedAt: string;
}

export const DIAGNOSTICS_SCOPE = 'account_instance_local' as const;
export const DEFAULT_LOCAL_DIAG_SCOPE = '__local__';
export const MAX_DIAGNOSTIC_ACCOUNTS = 100;
export const MAX_RECENT_DIAGNOSTICS = 25;

/**
 * Pure deterministic session write ordering policy matching the atomic PostgreSQL
 * `ON CONFLICT (id) DO UPDATE ... WHERE` predicate in UserController.
 *
 * Equal-timestamp policy (`>=`): allows idempotent same-timestamp updates/appends
 * while strictly rejecting older (`incomingUpdatedMs < existingUpdatedMs`) writes
 * and foreign-owner collisions.
 */
export function evaluateSessionWriteOrdering(params: {
  incomingUpdatedMs: number;
  existingUpdatedMs?: number | null;
  existingOwnerId?: string | null;
  callerUserId: string;
}): { action: 'apply' | 'skip_stale' | 'skip_foreign'; reason: 'new_session' | 'newer_or_equal' | 'stale_timestamp' | 'foreign_owner' } {
  const { incomingUpdatedMs, existingUpdatedMs, existingOwnerId, callerUserId } = params;
  if (typeof existingOwnerId === 'string' && existingOwnerId.length > 0 && existingOwnerId !== callerUserId) {
    return { action: 'skip_foreign', reason: 'foreign_owner' };
  }
  if (typeof existingUpdatedMs !== 'number' || !Number.isFinite(existingUpdatedMs)) {
    return { action: 'apply', reason: 'new_session' };
  }
  if (Number.isFinite(incomingUpdatedMs) && incomingUpdatedMs < existingUpdatedMs) {
    return { action: 'skip_stale', reason: 'stale_timestamp' };
  }
  return { action: 'apply', reason: 'newer_or_equal' };
}

/**
 * Preserves an existing safe `model (key alias)` label when a later server-side
 * save supplies the same bare base model ID without the alias suffix (R7.1-02).
 */
export function mergePreservingModelAlias(
  existingModelUsed: string | null | undefined,
  incomingModelUsed: string | null | undefined,
): string | null {
  const incoming = typeof incomingModelUsed === 'string' ? incomingModelUsed.trim() : '';
  const existing = typeof existingModelUsed === 'string' ? existingModelUsed.trim() : '';
  if (!incoming) {
    return existing || null;
  }
  if (!existing) {
    return incoming;
  }
  const existingAliasIdx = existing.indexOf(' (');
  const incomingAliasIdx = incoming.indexOf(' (');
  if (existingAliasIdx > 0 && incomingAliasIdx === -1) {
    const existingBase = existing.slice(0, existingAliasIdx).trim();
    if (existingBase === incoming) {
      return existing;
    }
  }
  return incoming;
}

export function roundDiagMs(value: number | undefined | null): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.max(0, Math.round(value * 100) / 100);
}

export function formatDiagMs(value: number | undefined | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 'unavailable';
  return `${Math.round(value * 100) / 100}ms`;
}

export function measureUtf8PayloadBytes(value: unknown): number {
  try {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(serialized).byteLength;
    }
    return serialized.length;
  } catch {
    return 0;
  }
}

/**
 * Determines whether an incoming message update must be blocked from overwriting
 * an existing durably stopped message (R7-03).
 *
 * Rules:
 * - If existing DB row has `stopped: true` and the incoming payload is NOT `stopped: true`:
 *   - If `generationId` matches (or incoming omits `generationId`), REJECT overwrite (stopped wins).
 *   - An explicit new `generationId` (e.g., user regenerated/retried with a different run ID)
 *     or explicit `editHistory` change on a user message is allowed.
 * - If existing row is a completed message (`generationPhase === 'done'`) and incoming tries
 *   to downgrade it to `stopped: true` with a DIFFERENT `generationId`, reject stale stop.
 */
export function evaluateGenerationFinality(
  existingMeta: PersistedMessageMeta | undefined,
  incomingMeta: {
    stopped?: boolean | null;
    generationId?: string | null;
    generationPhase?: string | null;
    content?: string;
  },
  options?: { isAuthoritativeEdit?: boolean },
): { allowOverwrite: boolean; reason?: 'stopped_finality_protected' | 'stale_stop_rejected' } {
  if (!existingMeta) {
    return { allowOverwrite: true };
  }

  const existingStopped = existingMeta.stopped === true || existingMeta.generationPhase === 'stopped';
  const incomingStopped = incomingMeta.stopped === true || incomingMeta.generationPhase === 'stopped';
  const existingGenId = typeof existingMeta.generationId === 'string' && existingMeta.generationId.length > 0
    ? existingMeta.generationId
    : undefined;
  const incomingGenId = typeof incomingMeta.generationId === 'string' && incomingMeta.generationId.length > 0
    ? incomingMeta.generationId
    : undefined;

  if (options?.isAuthoritativeEdit) {
    return { allowOverwrite: true };
  }

  if (existingStopped && !incomingStopped) {
    // Late completion / server stream flush without stopped flag must NEVER overwrite a stopped row
    // for the same generation (or an untagged completion racing against stop).
    if (!incomingGenId || !existingGenId || incomingGenId === existingGenId) {
      return { allowOverwrite: false, reason: 'stopped_finality_protected' };
    }
  }

  if (
    !existingStopped &&
    existingMeta.generationPhase === 'done' &&
    incomingStopped &&
    existingGenId &&
    incomingGenId &&
    existingGenId !== incomingGenId
  ) {
    return { allowOverwrite: false, reason: 'stale_stop_rejected' };
  }

  return { allowOverwrite: true };
}

/**
 * Helper for checking whether an existing `attachments` JSONB array carries a durable stopped flag.
 */
export function hasDurableStoppedFlag(attachments: unknown): boolean {
  const meta = decodeMessageMetaFromAttachments(attachments);
  return meta.stopped === true || meta.generationPhase === 'stopped';
}

export interface SupersededTargetDescriptor {
  targetAssistantId: string;
  parentUserMessageId: string;
  replacementAssistantId: string;
  generationId: string;
}

export interface TrackedRunSupersession {
  runId: number;
  sessionId: string;
  targetAssistantId: string;
  parentUserMessageId: string;
  generationId: string;
  registeredAt: number;
}

/**
 * Pure run-scoped retry supersession tracker (PRC-02-F01).
 * Replaces unsafe session-wide Maps so failed, cancelled, stopped, or unrelated
 * prompts can NEVER inherit an earlier retry's superseded assistant message ID.
 */
export class RunScopedSupersessionTracker {
  private readonly byRunId = new Map<number, TrackedRunSupersession>();

  public registerForRun(params: {
    runId: number;
    sessionId: string;
    targetAssistantId: string;
    parentUserMessageId: string;
    generationId: string;
    registeredAt?: number;
  }): boolean {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
    const targetAssistantId = typeof params.targetAssistantId === 'string' ? params.targetAssistantId.trim() : '';
    const parentUserMessageId = typeof params.parentUserMessageId === 'string' ? params.parentUserMessageId.trim() : '';
    const generationId = typeof params.generationId === 'string' ? params.generationId.trim() : '';
    if (
      !Number.isFinite(params.runId) ||
      !sessionId ||
      !targetAssistantId ||
      !parentUserMessageId ||
      !generationId ||
      targetAssistantId === parentUserMessageId
    ) {
      return false;
    }
    this.byRunId.set(params.runId, {
      runId: params.runId,
      sessionId,
      targetAssistantId,
      parentUserMessageId,
      generationId,
      registeredAt: typeof params.registeredAt === 'number' && Number.isFinite(params.registeredAt)
        ? Math.floor(params.registeredAt)
        : Date.now(),
    });
    return true;
  }

  public getForRun(runId: number): TrackedRunSupersession | undefined {
    const entry = this.byRunId.get(runId);
    return entry ? { ...entry } : undefined;
  }

  /**
   * Consumes and ALWAYS clears the run's supersession binding on any terminal outcome.
   * Returns a structured descriptor strictly when the retry completed cleanly with a
   * matching replacement assistant message and parent user message.
   */
  public consumeForTerminal(params: {
    runId: number;
    sessionId: string;
    generationId: string;
    outcome: 'completed' | 'stopped' | 'interrupted' | 'error';
    messages: ReadonlyArray<{
      id?: string;
      role?: string;
      messageRole?: string;
      interactionType?: string;
      messageKind?: string;
      responseCode?: string;
      generationPhase?: string | null;
      parentMessageId?: string;
      retryOfMessageId?: string;
      generationId?: string;
      stopped?: boolean | null;
      stoppedReason?: string | null;
      error?: string | null;
      errorStatus?: number | null;
    }>;
  }): SupersededTargetDescriptor | undefined {
    const entry = this.byRunId.get(params.runId);
    if (!entry) return undefined;
    // Always remove on any terminal state so stale retry targets can never leak.
    this.byRunId.delete(params.runId);

    if (params.outcome !== 'completed') return undefined;
    if (entry.sessionId !== params.sessionId) return undefined;
    if (entry.generationId !== params.generationId) return undefined;
    if (!Array.isArray(params.messages) || params.messages.length === 0) return undefined;

    // Never emit a supersession descriptor if the old target is still in the snapshot.
    if (params.messages.some((m) => m?.id === entry.targetAssistantId)) {
      return undefined;
    }

    const parentExists = params.messages.some(
      (m) => m?.id === entry.parentUserMessageId && m?.role === 'user',
    );
    if (!parentExists) return undefined;

    const replacement = params.messages.find(
      (m) =>
        m?.id &&
        m.id !== entry.targetAssistantId &&
        m.generationId === entry.generationId &&
        (m.parentMessageId === undefined || m.parentMessageId === entry.parentUserMessageId) &&
        (m.retryOfMessageId === undefined || m.retryOfMessageId === entry.targetAssistantId) &&
        isSuccessfulCompletedTerminalReplacement(m).ok,
    );
    if (!replacement || !replacement.id) return undefined;

    return {
      targetAssistantId: entry.targetAssistantId,
      parentUserMessageId: entry.parentUserMessageId,
      replacementAssistantId: replacement.id,
      generationId: entry.generationId,
    };
  }

  public clearForSession(sessionId: string): number {
    let cleared = 0;
    for (const [runId, entry] of this.byRunId.entries()) {
      if (entry.sessionId === sessionId) {
        this.byRunId.delete(runId);
        cleared += 1;
      }
    }
    return cleared;
  }

  public clearAll(): void {
    this.byRunId.clear();
  }

  public size(): number {
    return this.byRunId.size;
  }
}

export interface TerminalReplacementCandidate {
  role?: string | null;
  messageRole?: string | null;
  interactionType?: string | null;
  messageKind?: string | null;
  responseCode?: string | null;
  generationPhase?: string | null;
  stopped?: boolean | null;
  stoppedReason?: string | null;
  error?: string | null;
  errorStatus?: number | null;
}

/**
 * Strict fail-closed check verifying that an assistant message represents a
 * successfully completed, non-stopped, non-errored canonical CHAT_FINAL response
 * before it may authorize destructive supersession of a durable assistant row.
 *
 * Missing, null, empty, unknown, or non-'done' `generationPhase`, missing or
 * mismatched `messageKind`/`responseCode`, `stopped === true`, or any
 * contradictory `stoppedReason`/`error`/`errorStatus` all return `false`.
 */
export function isSuccessfulCompletedTerminalReplacement(
  candidate: TerminalReplacementCandidate | null | undefined,
): { ok: boolean; reason?: string } {
  if (!candidate || typeof candidate !== 'object') {
    return { ok: false, reason: 'missing_replacement' };
  }
  if (candidate.role !== 'model') {
    return { ok: false, reason: 'replacement_not_model' };
  }
  if (candidate.messageRole !== 'ASSISTANT') {
    return { ok: false, reason: 'replacement_not_assistant' };
  }
  if (candidate.interactionType !== 'CHAT') {
    return { ok: false, reason: 'replacement_not_chat' };
  }
  if (candidate.messageKind !== 'CHAT_RESPONSE') {
    return { ok: false, reason: 'replacement_invalid_message_kind' };
  }
  if (candidate.responseCode !== 'CHAT_FINAL') {
    return { ok: false, reason: 'replacement_invalid_response_code' };
  }
  if (candidate.stopped === true) {
    return { ok: false, reason: 'replacement_stopped' };
  }
  if (candidate.stoppedReason !== undefined && candidate.stoppedReason !== null && String(candidate.stoppedReason).trim().length > 0) {
    return { ok: false, reason: 'replacement_has_stopped_reason' };
  }
  if (candidate.error !== undefined && candidate.error !== null && String(candidate.error).trim().length > 0) {
    return { ok: false, reason: 'replacement_has_error' };
  }
  if (candidate.errorStatus !== undefined && candidate.errorStatus !== null) {
    return { ok: false, reason: 'replacement_has_error_status' };
  }
  if (candidate.generationPhase !== 'done') {
    return { ok: false, reason: 'replacement_not_completed' };
  }
  return { ok: true };
}

export interface SupersessionValidationResult {
  targetIds: string[];
  rejected: Array<{ id?: string; reason: string }>;
}

const MAX_SUPERSEDED_TARGETS_PER_REQUEST = 20;

/**
 * Fail-closed server-side validation for retry supersession deletion requests (PRC-02-F01 / PRC-02.1-F01 / PRC-02.2-F01).
 *
 * Treats all client-supplied IDs and descriptors as untrusted intent. Validates the entire batch
 * atomically (no prefix truncation, no partial subset execution when any entry is invalid or
 * conflicting) and only allows deleting persisted CHAT ASSISTANT rows inside the exact locked
 * session when:
 * - The request is an explicit non-keepalive `chat_completion` write.
 * - Bare `supersededMessageIds` are rejected.
 * - Total descriptors do not exceed `MAX_SUPERSEDED_TARGETS_PER_REQUEST` (20); oversized batches
 *   fail closed as a whole rather than executing a prefix.
 * - Identical duplicate tuples are deduplicated idempotently, while any conflicting or many-to-one
 *   target/replacement mapping rejects the entire batch atomically.
 * - Target row exists in `existingMsgs` (pre-write DB state) within `sessionId`, is NOT in
 *   `incomingMsgs`, has `role='model'`, `messageRole='ASSISTANT'`, `interactionType='CHAT'`,
 *   and has a persisted non-empty `parentMessageId` strictly equal to `parentUserMessageId`
 *   (legacy null/missing parent binding fails closed rather than guessing from adjacency/timestamps).
 * - Target is NOT the same generation as the incoming replacement and does NOT claim to be a
 *   retry of the replacement.
 * - Replacement message exists in `incomingMsgs` with `role='model'`, `messageRole='ASSISTANT'`,
 *   `interactionType='CHAT'`, `messageKind='CHAT_RESPONSE'`, `responseCode='CHAT_FINAL'`,
 *   explicit `generationPhase='done'`, `stopped !== true`, no `stoppedReason`/`error`/`errorStatus`,
 *   matching `generationId`, required non-empty `parentMessageId === parentUserMessageId`, and
 *   matching `retryOfMessageId === targetAssistantId`.
 */
export function selectValidatedSupersededIds(params: {
  operationType: PersistenceOperationType;
  isKeepalive: boolean;
  sessionId: string;
  rawTargets: unknown;
  rawBareIds?: unknown;
  existingMsgs: ReadonlyArray<{
    id: string;
    sessionId: string;
    role?: string | null;
    messageRole?: string | null;
    interactionType?: string | null;
    parentMessageId?: string | null;
    attachments?: unknown;
    createdAt?: Date | string | number | null;
  }>;
  incomingMsgs: ReadonlyArray<{
    id: string;
    role?: string | null;
    messageRole?: string | null;
    interactionType?: string | null;
    messageKind?: string | null;
    responseCode?: string | null;
    parentMessageId?: string | null;
    retryOfMessageId?: string | null;
    generationId?: string | null;
    generationPhase?: string | null;
    stopped?: boolean | null;
    stoppedReason?: string | null;
    error?: string | null;
    errorStatus?: number | null;
  }>;
}): SupersessionValidationResult {
  const rejected: Array<{ id?: string; reason: string }> = [];

  const hasBareIds = Array.isArray(params.rawBareIds) && params.rawBareIds.length > 0;
  if (!Array.isArray(params.rawTargets) || params.rawTargets.length === 0) {
    if (hasBareIds) {
      rejected.push({ reason: 'bare_superseded_ids_rejected' });
    }
    return { targetIds: [], rejected };
  }

  if (hasBareIds) {
    rejected.push({ reason: 'bare_superseded_ids_rejected' });
    return { targetIds: [], rejected };
  }

  if (params.isKeepalive || params.operationType !== 'chat_completion') {
    rejected.push({ reason: 'disallowed_operation_type' });
    return { targetIds: [], rejected };
  }

  // Validate batch size BEFORE slicing so an invalid/conflicting tail can never be dropped silently.
  if (params.rawTargets.length > MAX_SUPERSEDED_TARGETS_PER_REQUEST) {
    rejected.push({ reason: 'batch_limit_exceeded' });
    return { targetIds: [], rejected };
  }

  const existingById = new Map(params.existingMsgs.map((m) => [m.id, m]));
  const incomingById = new Map(params.incomingMsgs.map((m) => [m.id, m]));
  const incomingIds = new Set(incomingById.keys());

  const trimNonEmpty = (value: unknown): string =>
    typeof value === 'string' ? value.trim() : '';

  const approved = new Set<string>();
  const targetBinding = new Map<string, string>();
  const replacementBinding = new Map<string, string>();

  for (const raw of params.rawTargets) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      rejected.push({ reason: 'invalid_descriptor' });
      return { targetIds: [], rejected };
    }
    const rec = raw as Record<string, unknown>;
    const targetId = trimNonEmpty(rec.targetAssistantId);
    const parentId = trimNonEmpty(rec.parentUserMessageId);
    const replacementId = trimNonEmpty(rec.replacementAssistantId);
    const generationId = trimNonEmpty(rec.generationId);

    if (!targetId || !parentId || !replacementId || !generationId) {
      rejected.push({ id: targetId || undefined, reason: 'missing_required_fields' });
      return { targetIds: [], rejected };
    }
    if (targetId === replacementId || targetId === parentId || replacementId === parentId) {
      rejected.push({ id: targetId, reason: 'self_or_parent_target' });
      return { targetIds: [], rejected };
    }

    // Strict one-to-one mapping: identical duplicate tuples are idempotent; any conflict rejects atomically.
    const tupleSignature = `${targetId}\0${parentId}\0${replacementId}\0${generationId}`;
    const existingTargetSig = targetBinding.get(targetId);
    if (existingTargetSig !== undefined && existingTargetSig !== tupleSignature) {
      rejected.push({ id: targetId, reason: 'conflicting_target_mapping' });
      return { targetIds: [], rejected };
    }
    const existingReplSig = replacementBinding.get(replacementId);
    if (existingReplSig !== undefined && existingReplSig !== tupleSignature) {
      rejected.push({ id: targetId, reason: 'conflicting_replacement_mapping' });
      return { targetIds: [], rejected };
    }
    if (existingTargetSig === tupleSignature) {
      continue;
    }
    targetBinding.set(targetId, tupleSignature);
    replacementBinding.set(replacementId, tupleSignature);

    if (incomingIds.has(targetId)) {
      rejected.push({ id: targetId, reason: 'target_present_in_incoming' });
      return { targetIds: [], rejected };
    }

    const existingTarget = existingById.get(targetId);
    if (!existingTarget) {
      rejected.push({ id: targetId, reason: 'target_not_found' });
      return { targetIds: [], rejected };
    }
    if (existingTarget.sessionId !== params.sessionId) {
      rejected.push({ id: targetId, reason: 'cross_session_target' });
      return { targetIds: [], rejected };
    }
    if (
      existingTarget.role !== 'model' ||
      existingTarget.messageRole !== 'ASSISTANT' ||
      existingTarget.interactionType !== 'CHAT'
    ) {
      rejected.push({ id: targetId, reason: 'target_not_chat_assistant' });
      return { targetIds: [], rejected };
    }

    const targetMeta = decodeMessageMetaFromAttachments(existingTarget.attachments);
    if (targetMeta.generationId && targetMeta.generationId === generationId) {
      rejected.push({ id: targetId, reason: 'target_matches_replacement_generation' });
      return { targetIds: [], rejected };
    }
    if (targetMeta.retryOfMessageId && targetMeta.retryOfMessageId === replacementId) {
      rejected.push({ id: targetId, reason: 'reverse_retry_lineage_rejected' });
      return { targetIds: [], rejected };
    }

    // Verify parent user message exists in the session and is strictly role='user'.
    const existingParent = existingById.get(parentId);
    const incomingParent = incomingById.get(parentId);
    if (
      (existingParent && (existingParent.sessionId !== params.sessionId || existingParent.role !== 'user')) ||
      (incomingParent && incomingParent.role !== 'user')
    ) {
      rejected.push({ id: targetId, reason: 'parent_user_message_invalid' });
      return { targetIds: [], rejected };
    }
    const parentRow = existingParent || incomingParent;
    if (!parentRow || parentRow.role !== 'user') {
      rejected.push({ id: targetId, reason: 'parent_user_message_not_found' });
      return { targetIds: [], rejected };
    }

    // Require persisted parent binding on the target row (never infer deletion authority from adjacency/timestamps).
    const existingTargetParent = trimNonEmpty(existingTarget.parentMessageId);
    if (!existingTargetParent) {
      rejected.push({ id: targetId, reason: 'missing_target_parent_binding' });
      return { targetIds: [], rejected };
    }
    if (existingTargetParent !== parentId) {
      rejected.push({ id: targetId, reason: 'parent_message_mismatch' });
      return { targetIds: [], rejected };
    }

    // Validate matching replacement assistant row in the incoming snapshot.
    const replacement = incomingById.get(replacementId);
    const replacementTerminal = isSuccessfulCompletedTerminalReplacement(replacement);
    if (!replacementTerminal.ok) {
      rejected.push({ id: targetId, reason: replacementTerminal.reason });
      return { targetIds: [], rejected };
    }
    const replacementParent = trimNonEmpty(replacement?.parentMessageId);
    const replacementRetryOf = trimNonEmpty(replacement?.retryOfMessageId);
    const replacementGen = trimNonEmpty(replacement?.generationId);
    if (
      replacementGen !== generationId ||
      !replacementParent ||
      replacementParent !== parentId ||
      !replacementRetryOf ||
      replacementRetryOf !== targetId
    ) {
      rejected.push({ id: targetId, reason: 'invalid_or_missing_replacement' });
      return { targetIds: [], rejected };
    }

    approved.add(targetId);
  }

  return { targetIds: Array.from(approved), rejected };
}

export type ChatFinalSiblingAction =
  | 'insert'
  | 'replace_existing_with_retry'
  | 'reject_stale_sibling'
  | 'reject_ambiguous_sibling';

export interface ChatFinalSiblingCandidate {
  id: string;
  generationId?: string | null;
  retryOfMessageId?: string | null;
  generationPhase?: string | null;
  stopped?: boolean | null;
  stoppedReason?: string | null;
  error?: string | null;
  errorStatus?: number | null;
  messageKind?: string | null;
  responseCode?: string | null;
  /** Diagnostic metadata only; never used as mutation or ordering authority. */
  retryAttemptAt?: number | null;
  /** Diagnostic metadata only; never used as mutation or ordering authority. */
  createdAtMs?: number | null;
}

/**
 * Strict causal semantic ordering policy for non-stopped CHAT_FINAL siblings sharing
 * (sessionId, parentMessageId) (PRC-02-F02 / PRC-02.1-F02 / PRC-02.2-F01).
 *
 * Client wall-clock timestamps (`retryAttemptAt`, `createdAtMs`) are NEVER used as mutation
 * authority. Only explicit predecessor lineage (`retryOfMessageId`) authorizes replacement
 * or stale rejection; all unrelated, competing, cyclic, or untagged pairs fail closed.
 * If terminal-state fields are provided on `incoming`, any non-'done', stopped, errored, or
 * non-CHAT_FINAL state refuses destructive replacement (`reject_ambiguous_sibling`).
 */
export function evaluateChatFinalSiblingWrite(
  existing: ChatFinalSiblingCandidate | null | undefined,
  incoming: ChatFinalSiblingCandidate,
): { action: ChatFinalSiblingAction; reason: string } {
  if (!existing) {
    return { action: 'insert', reason: 'no_existing_sibling' };
  }
  if (existing.id === incoming.id) {
    return { action: 'insert', reason: 'same_message_id' };
  }

  const norm = (value: unknown): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  };

  const existingGen = norm(existing.generationId);
  const incomingGen = norm(incoming.generationId);
  const existingRetryOf = norm(existing.retryOfMessageId);
  const incomingRetryOf = norm(incoming.retryOfMessageId);

  // Reject corrupted self-referential lineage explicitly (fail closed).
  if (existingRetryOf === existing.id) {
    return { action: 'reject_ambiguous_sibling', reason: 'corrupted_existing_retry_lineage' };
  }
  if (incomingRetryOf === incoming.id) {
    return { action: 'reject_ambiguous_sibling', reason: 'self_referential_retry' };
  }

  // Reject impossible mutual cycle (fail closed).
  if (existingRetryOf === incoming.id && incomingRetryOf === existing.id) {
    return { action: 'reject_ambiguous_sibling', reason: 'cyclic_retry_lineage' };
  }

  // Direct causal predecessor: existing row is already the authorized retry of incoming.
  if (existingRetryOf === incoming.id) {
    return { action: 'reject_stale_sibling', reason: 'existing_retry_supersedes_incoming' };
  }

  // Direct causal predecessor: incoming explicitly retries existing.
  // Clock skew in client-supplied retryAttemptAt never blocks a valid direct retry.
  if (incomingRetryOf === existing.id) {
    if (existingGen && incomingGen && existingGen === incomingGen) {
      return { action: 'reject_ambiguous_sibling', reason: 'same_generation_retry_rejected' };
    }
    if (
      incoming.stopped === true ||
      (incoming.stoppedReason !== undefined && incoming.stoppedReason !== null && String(incoming.stoppedReason).trim().length > 0) ||
      (incoming.error !== undefined && incoming.error !== null && String(incoming.error).trim().length > 0) ||
      (incoming.errorStatus !== undefined && incoming.errorStatus !== null) ||
      (incoming.generationPhase !== undefined && incoming.generationPhase !== 'done') ||
      (incoming.messageKind !== undefined && incoming.messageKind !== 'CHAT_RESPONSE') ||
      (incoming.responseCode !== undefined && incoming.responseCode !== 'CHAT_FINAL')
    ) {
      return { action: 'reject_ambiguous_sibling', reason: 'incoming_not_completed' };
    }
    return { action: 'replace_existing_with_retry', reason: 'incoming_explicit_retry_of_existing' };
  }

  // Incoming claims to retry some OTHER message X !== existing.id:
  // never replace an unrelated untagged sibling, competing retry, or unrelated retry chain.
  if (incomingRetryOf) {
    if (!existingRetryOf) {
      return { action: 'reject_ambiguous_sibling', reason: 'incoming_retry_target_mismatch' };
    }
    if (existingRetryOf === incomingRetryOf) {
      return { action: 'reject_ambiguous_sibling', reason: 'competing_retries_same_predecessor' };
    }
    return { action: 'reject_ambiguous_sibling', reason: 'unrelated_retry_chains' };
  }

  // Existing is an authorized retry while incoming carries NO retry lineage -> stale untagged attempt loses.
  if (existingRetryOf && !incomingRetryOf) {
    return { action: 'reject_stale_sibling', reason: 'existing_is_authorized_retry_incoming_untagged' };
  }

  // Same generationId across distinct sibling IDs with no causal link -> fail closed.
  if (existingGen && incomingGen && existingGen === incomingGen) {
    return { action: 'reject_ambiguous_sibling', reason: 'conflicting_same_generation_sibling' };
  }

  // Fail closed when causal lineage proof is absent or ambiguous (wall-clock never authorizes overwrite).
  return { action: 'reject_ambiguous_sibling', reason: 'insufficient_ordering_proof' };
}

const scopedDiagnosticsBuckets = new Map<string, PersistenceTimingSummary[]>();
const listeners = new Set<(latest: PersistenceTimingSummary | null) => void>();

function normalizeDiagScope(scope?: string): string {
  if (typeof scope === 'string' && scope.length > 0 && scope.length <= 64) {
    return scope;
  }
  return DEFAULT_LOCAL_DIAG_SCOPE;
}

function touchBucket(scopeKey: string, createIfMissing: boolean): PersistenceTimingSummary[] | undefined {
  const existing = scopedDiagnosticsBuckets.get(scopeKey);
  if (existing) {
    // Refresh insertion order for LRU eviction when account is active
    scopedDiagnosticsBuckets.delete(scopeKey);
    scopedDiagnosticsBuckets.set(scopeKey, existing);
    return existing;
  }
  if (!createIfMissing) return undefined;
  while (scopedDiagnosticsBuckets.size >= MAX_DIAGNOSTIC_ACCOUNTS) {
    const oldestKey = scopedDiagnosticsBuckets.keys().next().value;
    if (oldestKey === undefined) break;
    scopedDiagnosticsBuckets.delete(oldestKey);
  }
  const fresh: PersistenceTimingSummary[] = [];
  scopedDiagnosticsBuckets.set(scopeKey, fresh);
  return fresh;
}

export function sanitizePersistenceTimingSummary(
  input: Partial<PersistenceTimingSummary> & { operationType: PersistenceOperationType; syncOutcome: SyncOutcome },
): PersistenceTimingSummary {
  return {
    ...(typeof input.correlationId === 'string' && input.correlationId.length <= 64
      ? { correlationId: input.correlationId }
      : {}),
    operationType: normalizeOperationType(input.operationType),
    lockScope: input.lockScope === 'none' || input.lockScope === 'session_rows' || input.lockScope === 'user_row'
      ? input.lockScope
      : 'user_row',
    syncOutcome: input.syncOutcome,
    ...(input.recoveryOutcome ? { recoveryOutcome: input.recoveryOutcome } : {}),
    ...(typeof input.payloadBytes === 'number' && Number.isFinite(input.payloadBytes) && input.payloadBytes >= 0
      ? { payloadBytes: Math.round(input.payloadBytes) }
      : {}),
    ...(input.payloadBytesSource ? { payloadBytesSource: input.payloadBytesSource } : {}),
    changedSessionCount: Math.max(0, Math.floor(input.changedSessionCount ?? 0)),
    submittedMessageCount: Math.max(0, Math.floor(input.submittedMessageCount ?? 0)),
    ...(typeof input.queryCount === 'number' && Number.isFinite(input.queryCount) && input.queryCount >= 0
      ? { queryCount: Math.floor(input.queryCount) }
      : {}),
    ...(typeof input.affectedRowCount === 'number' && Number.isFinite(input.affectedRowCount) && input.affectedRowCount >= 0
      ? { affectedRowCount: Math.floor(input.affectedRowCount) }
      : {}),
    poolAcquireMs: roundDiagMs(input.poolAcquireMs),
    lockAcquisitionMs: roundDiagMs(input.lockAcquisitionMs),
    ownershipValidationMs: roundDiagMs(input.ownershipValidationMs),
    sessionReadMs: roundDiagMs(input.sessionReadMs),
    messageReadMs: roundDiagMs(input.messageReadMs),
    sessionWriteMs: roundDiagMs(input.sessionWriteMs),
    messageWriteMs: roundDiagMs(input.messageWriteMs),
    transactionDurationMs: roundDiagMs(input.transactionDurationMs),
    commitMs: roundDiagMs(input.commitMs),
    totalMs: roundDiagMs(input.totalMs),
    timingSource: input.timingSource === 'measured' || input.timingSource === 'estimated' ? input.timingSource : 'unavailable',
    recordedAt: typeof input.recordedAt === 'string' && input.recordedAt ? input.recordedAt : new Date().toISOString(),
  };
}

export function recordPersistenceDiagnostics(
  entry: Partial<PersistenceTimingSummary> & { operationType: PersistenceOperationType; syncOutcome: SyncOutcome },
  scope?: string,
): PersistenceTimingSummary {
  const clean = sanitizePersistenceTimingSummary(entry);
  const scopeKey = normalizeDiagScope(scope);
  const bucket = touchBucket(scopeKey, true)!;
  bucket.push(clean);
  if (bucket.length > MAX_RECENT_DIAGNOSTICS) {
    bucket.shift();
  }
  // Notify in-process UI subscribers strictly for client/local scope so server account
  // buckets never broadcast across subscribers.
  if (scopeKey === DEFAULT_LOCAL_DIAG_SCOPE) {
    for (const fn of listeners) {
      try {
        fn(clean);
      } catch {
        // ignore subscriber errors
      }
    }
  }
  return clean;
}

export function getLatestPersistenceDiagnostics(scope?: string): PersistenceTimingSummary | null {
  const scopeKey = normalizeDiagScope(scope);
  const bucket = touchBucket(scopeKey, false);
  return bucket && bucket.length > 0 ? bucket[bucket.length - 1] : null;
}

export function getRecentPersistenceDiagnostics(scope?: string): PersistenceTimingSummary[] {
  const scopeKey = normalizeDiagScope(scope);
  const bucket = touchBucket(scopeKey, false);
  return bucket ? [...bucket] : [];
}

export function clearPersistenceDiagnostics(scope?: string): void {
  const scopeKey = normalizeDiagScope(scope);
  scopedDiagnosticsBuckets.delete(scopeKey);
  if (scopeKey === DEFAULT_LOCAL_DIAG_SCOPE) {
    for (const fn of listeners) {
      try {
        fn(null);
      } catch {
        // ignore subscriber errors
      }
    }
  }
}

export function getDiagnosticsBucketCountForTest(): number {
  return scopedDiagnosticsBuckets.size;
}

export function resetPersistenceDiagnosticsForTest(): void {
  scopedDiagnosticsBuckets.clear();
  for (const fn of listeners) {
    try {
      fn(null);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function subscribePersistenceDiagnostics(
  listener: (latest: PersistenceTimingSummary | null) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
