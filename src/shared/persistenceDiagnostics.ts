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

const MAX_RECENT_DIAGNOSTICS = 25;
const recentPersistenceDiagnostics: PersistenceTimingSummary[] = [];
const listeners = new Set<(latest: PersistenceTimingSummary | null) => void>();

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
): PersistenceTimingSummary {
  const clean = sanitizePersistenceTimingSummary(entry);
  recentPersistenceDiagnostics.push(clean);
  if (recentPersistenceDiagnostics.length > MAX_RECENT_DIAGNOSTICS) {
    recentPersistenceDiagnostics.shift();
  }
  for (const fn of listeners) {
    try {
      fn(clean);
    } catch {
      // ignore subscriber errors
    }
  }
  return clean;
}

export function getLatestPersistenceDiagnostics(): PersistenceTimingSummary | null {
  return recentPersistenceDiagnostics.length > 0
    ? recentPersistenceDiagnostics[recentPersistenceDiagnostics.length - 1]
    : null;
}

export function getRecentPersistenceDiagnostics(): PersistenceTimingSummary[] {
  return [...recentPersistenceDiagnostics];
}

export function resetPersistenceDiagnosticsForTest(): void {
  recentPersistenceDiagnostics.length = 0;
}

export function subscribePersistenceDiagnostics(
  listener: (latest: PersistenceTimingSummary | null) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
