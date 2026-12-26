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
      generationId?: string;
      stopped?: boolean;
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
        m.role === 'model' &&
        (m.messageRole === undefined || m.messageRole === 'ASSISTANT') &&
        (m.interactionType === undefined || m.interactionType === 'CHAT') &&
        m.stopped !== true &&
        m.generationId === entry.generationId,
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

export interface SupersessionValidationResult {
  targetIds: string[];
  rejected: Array<{ id?: string; reason: string }>;
}

const MAX_SUPERSEDED_TARGETS_PER_REQUEST = 20;

/**
 * Fail-closed server-side validation for retry supersession deletion requests (PRC-02-F01).
 *
 * Treats all client-supplied IDs as untrusted intent. Only allows deleting persisted
 * CHAT ASSISTANT rows inside the exact locked session when:
 * - The request is an explicit non-keepalive `chat_completion` write.
 * - Target ID is structured (`SupersededTargetDescriptor`), NOT in the incoming snapshot,
 *   exists in the same session, and has `role='model'`, `messageRole='ASSISTANT'`, `interactionType='CHAT'`.
 * - Target's persisted `parentMessageId` matches `parentUserMessageId` (or if legacy null,
 *   target sits directly after `parentUserMessageId` with no intervening user message).
 * - Target is NOT the same generation as the incoming replacement.
 * - Replacement message exists in the incoming snapshot with matching `replacementAssistantId`,
 *   `generationId`, `role='model'`, `messageRole='ASSISTANT'`, `interactionType='CHAT'`, `stopped !== true`,
 *   and matching `parentMessageId` when supplied.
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
    parentMessageId?: string | null;
    generationId?: string | null;
    stopped?: boolean | null;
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

  if (params.isKeepalive || params.operationType !== 'chat_completion') {
    rejected.push({ reason: 'disallowed_operation_type' });
    return { targetIds: [], rejected };
  }

  const existingById = new Map(params.existingMsgs.map((m) => [m.id, m]));
  const incomingById = new Map(params.incomingMsgs.map((m) => [m.id, m]));
  const incomingIds = new Set(incomingById.keys());

  const sortedExisting = [...params.existingMsgs].sort((a, b) => {
    const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return (Number.isFinite(tA) ? tA : 0) - (Number.isFinite(tB) ? tB : 0);
  });

  const approved = new Set<string>();
  const boundedTargets = params.rawTargets.slice(0, MAX_SUPERSEDED_TARGETS_PER_REQUEST);

  for (const raw of boundedTargets) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      rejected.push({ reason: 'invalid_descriptor' });
      continue;
    }
    const rec = raw as Record<string, unknown>;
    const targetId = typeof rec.targetAssistantId === 'string' ? rec.targetAssistantId.trim() : '';
    const parentId = typeof rec.parentUserMessageId === 'string' ? rec.parentUserMessageId.trim() : '';
    const replacementId = typeof rec.replacementAssistantId === 'string' ? rec.replacementAssistantId.trim() : '';
    const generationId = typeof rec.generationId === 'string' ? rec.generationId.trim() : '';

    if (!targetId || !parentId || !replacementId || !generationId) {
      rejected.push({ id: targetId || undefined, reason: 'missing_required_fields' });
      continue;
    }
    if (targetId === replacementId || targetId === parentId || replacementId === parentId) {
      rejected.push({ id: targetId, reason: 'self_or_parent_target' });
      continue;
    }
    if (incomingIds.has(targetId)) {
      rejected.push({ id: targetId, reason: 'target_present_in_incoming' });
      continue;
    }

    const existingTarget = existingById.get(targetId);
    if (!existingTarget) {
      rejected.push({ id: targetId, reason: 'target_not_found' });
      continue;
    }
    if (existingTarget.sessionId !== params.sessionId) {
      rejected.push({ id: targetId, reason: 'cross_session_target' });
      continue;
    }
    if (
      existingTarget.role !== 'model' ||
      existingTarget.messageRole !== 'ASSISTANT' ||
      existingTarget.interactionType !== 'CHAT'
    ) {
      rejected.push({ id: targetId, reason: 'target_not_chat_assistant' });
      continue;
    }

    const targetMeta = decodeMessageMetaFromAttachments(existingTarget.attachments);
    if (targetMeta.generationId && targetMeta.generationId === generationId) {
      rejected.push({ id: targetId, reason: 'target_matches_replacement_generation' });
      continue;
    }

    // Verify parent user message exists in the session (incoming or existing).
    const parentRow = incomingById.get(parentId) || existingById.get(parentId);
    if (!parentRow || parentRow.role !== 'user') {
      rejected.push({ id: targetId, reason: 'parent_user_message_not_found' });
      continue;
    }

    // Validate persisted parent binding (or strict adjacency when legacy parentMessageId is null).
    if (existingTarget.parentMessageId) {
      if (existingTarget.parentMessageId !== parentId) {
        rejected.push({ id: targetId, reason: 'parent_message_mismatch' });
        continue;
      }
    } else {
      const parentIdx = sortedExisting.findIndex((m) => m.id === parentId);
      const targetIdx = sortedExisting.findIndex((m) => m.id === targetId);
      if (parentIdx === -1 || targetIdx <= parentIdx) {
        rejected.push({ id: targetId, reason: 'legacy_parent_unverifiable' });
        continue;
      }
      const hasInterveningUser = sortedExisting
        .slice(parentIdx + 1, targetIdx)
        .some((m) => m.role === 'user');
      if (hasInterveningUser) {
        rejected.push({ id: targetId, reason: 'cross_turn_target_rejected' });
        continue;
      }
    }

    // Validate matching replacement assistant row in the incoming snapshot.
    const replacement = incomingById.get(replacementId);
    if (
      !replacement ||
      replacement.role !== 'model' ||
      (replacement.messageRole && replacement.messageRole !== 'ASSISTANT') ||
      (replacement.interactionType && replacement.interactionType !== 'CHAT') ||
      replacement.stopped === true ||
      replacement.generationId !== generationId ||
      (replacement.parentMessageId && replacement.parentMessageId !== parentId)
    ) {
      rejected.push({ id: targetId, reason: 'invalid_or_missing_replacement' });
      continue;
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
  retryAttemptAt?: number | null;
  createdAtMs?: number | null;
}

/**
 * Semantic ordering policy for non-stopped CHAT_FINAL siblings sharing (sessionId, parentMessageId) (PRC-02-F02).
 *
 * Strictly rejects BOTH naive first-writer-wins (which lets an old response block an authorized retry)
 * AND naive last-writer-wins (which lets a late stale response overwrite an authorized newer retry).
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

  const existingGen = typeof existing.generationId === 'string' && existing.generationId.length > 0
    ? existing.generationId
    : undefined;
  const incomingGen = typeof incoming.generationId === 'string' && incoming.generationId.length > 0
    ? incoming.generationId
    : undefined;
  const existingRetryOf = typeof existing.retryOfMessageId === 'string' && existing.retryOfMessageId.length > 0
    ? existing.retryOfMessageId
    : undefined;
  const incomingRetryOf = typeof incoming.retryOfMessageId === 'string' && incoming.retryOfMessageId.length > 0
    ? incoming.retryOfMessageId
    : undefined;
  const existingAttemptAt = typeof existing.retryAttemptAt === 'number' && Number.isFinite(existing.retryAttemptAt) && existing.retryAttemptAt > 0
    ? existing.retryAttemptAt
    : undefined;
  const incomingAttemptAt = typeof incoming.retryAttemptAt === 'number' && Number.isFinite(incoming.retryAttemptAt) && incoming.retryAttemptAt > 0
    ? incoming.retryAttemptAt
    : undefined;

  // Case A: Existing row is already the authorized retry that superseded incoming.
  if (existingRetryOf === incoming.id) {
    return { action: 'reject_stale_sibling', reason: 'existing_retry_supersedes_incoming' };
  }

  // Case B: Incoming explicitly supersedes the existing sibling (retry wrote after old row).
  if (incomingRetryOf === existing.id) {
    if (
      existingAttemptAt !== undefined &&
      incomingAttemptAt !== undefined &&
      existingAttemptAt > incomingAttemptAt
    ) {
      return { action: 'reject_stale_sibling', reason: 'existing_attempt_newer' };
    }
    return { action: 'replace_existing_with_retry', reason: 'incoming_explicit_retry_of_existing' };
  }

  // Distinct retryAttemptAt timestamps (explicit retry ordering metadata present on BOTH).
  if (existingAttemptAt !== undefined && incomingAttemptAt !== undefined) {
    if (incomingAttemptAt > existingAttemptAt && incomingGen && existingGen && incomingGen !== existingGen) {
      return { action: 'replace_existing_with_retry', reason: 'incoming_newer_retry_attempt' };
    }
    if (existingAttemptAt > incomingAttemptAt) {
      return { action: 'reject_stale_sibling', reason: 'existing_attempt_newer' };
    }
  }

  // Existing is an explicit retry while incoming carries NO retry authorization -> stale old attempt loses.
  if ((existingRetryOf || existingAttemptAt !== undefined) && !incomingRetryOf && incomingAttemptAt === undefined) {
    return { action: 'reject_stale_sibling', reason: 'existing_is_authorized_retry_incoming_untagged' };
  }

  // Incoming is an explicit retry for the same turn targeting an untagged older row with a different generationId.
  if (
    incomingRetryOf &&
    incomingAttemptAt !== undefined &&
    !existingRetryOf &&
    existingAttemptAt === undefined &&
    incomingGen &&
    (!existingGen || existingGen !== incomingGen)
  ) {
    return { action: 'replace_existing_with_retry', reason: 'incoming_authorized_retry_beats_untagged' };
  }

  // Fail closed when ordering proof is missing or ambiguous (never naive last-writer-wins).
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
