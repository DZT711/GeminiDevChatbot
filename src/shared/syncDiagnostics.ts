/**
 * Bounded, privacy-safe sync lifecycle diagnostics module (PREF-01A.5-F03).
 *
 * Pure module (zero Node/DOM-only APIs) safe for server controllers, client hooks,
 * coordinators, AdminDebugView, and deterministic Node unit tests.
 *
 * STRICT SECURITY & OBSERVABILITY GUARANTEES:
 * - Purely observational: NEVER alters control flow, revisions, ACKs, queue ordering,
 *   retry timing, or persistence behavior. All sink/subscriber failures are swallowed.
 * - Strict closed allowlist of primitive enums, booleans, finite non-negative numbers,
 *   and validated opaque correlation IDs.
 * - NEVER stores or logs API keys, tokens, cookies, auth headers, passwords, secrets,
 *   raw userId/sessionId/activeKeyId, emails, raw preferences/models, prompts, responses,
 *   hidden reasoning, SQL queries/parameters, raw DB errors, or URLs with query strings.
 * - Bounded in-memory ring buffer only (zero browser storage, zero network beacons).
 */

export const MAX_SYNC_DIAGNOSTIC_EVENTS = 60;
export const SYNC_DIAGNOSTICS_SCOPE = 'account_instance_local' as const;

export type SyncDiagnosticEventName =
  | 'PREF_INTENT_RECORDED'
  | 'PREF_INTENT_INVALIDATED'
  | 'PREF_INTENT_CONSUMED'
  | 'PREF_INTENT_CLEARED'
  | 'SYNC_HYDRATION_BASELINE_SEEDED'
  | 'SYNC_BATCH_REGISTERED'
  | 'SYNC_BATCH_ENQUEUED'
  | 'SYNC_BATCH_SUPERSEDED'
  | 'SYNC_BATCH_DISPATCHED'
  | 'SYNC_ACK_CLASSIFIED'
  | 'SYNC_TRACKER_ACK_APPLIED'
  | 'SYNC_STALE_REVISION_OBSERVED'
  | 'SYNC_RECONCILE_EVALUATED'
  | 'SYNC_RESCUE_EVALUATED'
  | 'SYNC_FLUSH_STATE_RESULT'
  | 'SYNC_ACCOUNT_RESET'
  | 'SYNC_SERVER_STATE_READ'
  | 'SYNC_SERVER_REVISION_CHECK'
  | 'SYNC_SERVER_WRITE_REJECTED'
  | 'SYNC_SERVER_TRANSACTION_COMMITTED'
  | 'SYNC_SERVER_TRANSACTION_ROLLED_BACK';

const VALID_EVENT_NAMES: ReadonlySet<string> = new Set<SyncDiagnosticEventName>([
  'PREF_INTENT_RECORDED',
  'PREF_INTENT_INVALIDATED',
  'PREF_INTENT_CONSUMED',
  'PREF_INTENT_CLEARED',
  'SYNC_HYDRATION_BASELINE_SEEDED',
  'SYNC_BATCH_REGISTERED',
  'SYNC_BATCH_ENQUEUED',
  'SYNC_BATCH_SUPERSEDED',
  'SYNC_BATCH_DISPATCHED',
  'SYNC_ACK_CLASSIFIED',
  'SYNC_TRACKER_ACK_APPLIED',
  'SYNC_STALE_REVISION_OBSERVED',
  'SYNC_RECONCILE_EVALUATED',
  'SYNC_RESCUE_EVALUATED',
  'SYNC_FLUSH_STATE_RESULT',
  'SYNC_ACCOUNT_RESET',
  'SYNC_SERVER_STATE_READ',
  'SYNC_SERVER_REVISION_CHECK',
  'SYNC_SERVER_WRITE_REJECTED',
  'SYNC_SERVER_TRANSACTION_COMMITTED',
  'SYNC_SERVER_TRANSACTION_ROLLED_BACK',
]);

export type SyncDiagnosticSource = 'client_tracker' | 'client_intent' | 'client_queue' | 'client_hook' | 'server_controller';

const VALID_SOURCES: ReadonlySet<string> = new Set<SyncDiagnosticSource>([
  'client_tracker',
  'client_intent',
  'client_queue',
  'client_hook',
  'server_controller',
]);

export type SyncDiagnosticDomain =
  | 'prefs_only'
  | 'skills_only'
  | 'sessions_only'
  | 'mixed'
  | 'delete'
  | 'full_sync'
  | 'none'
  | 'unknown';

const VALID_DOMAINS: ReadonlySet<string> = new Set<SyncDiagnosticDomain>([
  'prefs_only',
  'skills_only',
  'sessions_only',
  'mixed',
  'delete',
  'full_sync',
  'none',
  'unknown',
]);

export type SyncDiagnosticCoalesceKey =
  | 'immediate-preference-sync'
  | 'debounced-auto-sync'
  | 'debounced-session-rescue'
  | 'none';

const VALID_COALESCE_KEYS: ReadonlySet<string> = new Set<SyncDiagnosticCoalesceKey>([
  'immediate-preference-sync',
  'debounced-auto-sync',
  'debounced-session-rescue',
  'none',
]);

export type SyncDiagnosticPhase = 'queued' | 'dispatched' | 'settled';
const VALID_PHASES: ReadonlySet<string> = new Set<SyncDiagnosticPhase>(['queued', 'dispatched', 'settled']);

export type SyncDiagnosticAckOutcome =
  | 'ACCEPTED'
  | 'PARTIAL_ACCEPTED'
  | 'STALE_IGNORED'
  | 'REJECTED'
  | 'NO_OP'
  | 'AMBIGUOUS'
  | 'TRANSPORT_FAILURE'
  | 'OBSOLETE_RESPONSE'
  | 'committed'
  | 'no_op'
  | 'stale_ignored'
  | 'partial'
  | 'conflict'
  | 'rolled_back';

const VALID_OUTCOMES: ReadonlySet<string> = new Set<SyncDiagnosticAckOutcome>([
  'ACCEPTED',
  'PARTIAL_ACCEPTED',
  'STALE_IGNORED',
  'REJECTED',
  'NO_OP',
  'AMBIGUOUS',
  'TRANSPORT_FAILURE',
  'OBSOLETE_RESPONSE',
  'committed',
  'no_op',
  'stale_ignored',
  'partial',
  'conflict',
  'rolled_back',
]);

export type SyncDiagnosticDomainAck =
  | 'confirmed'
  | 'unconfirmed'
  | 'stale_ignored'
  | 'rejected'
  | 'not_submitted';

const VALID_DOMAIN_ACKS: ReadonlySet<string> = new Set<SyncDiagnosticDomainAck>([
  'confirmed',
  'unconfirmed',
  'stale_ignored',
  'rejected',
  'not_submitted',
]);

export type SyncDiagnosticReason =
  | 'none'
  | 'revision_stale'
  | 'session_timestamp_stale'
  | 'all_sessions_skipped'
  | 'no_diff'
  | 'wrong_account'
  | 'stale_epoch'
  | 'unknown_batch'
  | 'failed'
  | 'superseded_same_key'
  | 'account_switch'
  | 'mismatch'
  | 'matching_consume'
  | 'matching_invalidate'
  | 'explicit_clear'
  | 'prefs_changed_in_flight'
  | 'prefs_still_dirty'
  | 'no_prefs_reconcile'
  | 'session_rescue_skipped'
  | 'session_rescue_dispatched'
  | 'db_conflict'
  | 'db_timeout'
  | 'db_error'
  | 'encryption_unavailable';

const VALID_REASONS: ReadonlySet<string> = new Set<SyncDiagnosticReason>([
  'none',
  'revision_stale',
  'session_timestamp_stale',
  'all_sessions_skipped',
  'no_diff',
  'wrong_account',
  'stale_epoch',
  'unknown_batch',
  'failed',
  'superseded_same_key',
  'account_switch',
  'mismatch',
  'matching_consume',
  'matching_invalidate',
  'explicit_clear',
  'prefs_changed_in_flight',
  'prefs_still_dirty',
  'no_prefs_reconcile',
  'session_rescue_skipped',
  'session_rescue_dispatched',
  'db_conflict',
  'db_timeout',
  'db_error',
  'encryption_unavailable',
]);

export type SyncDiagnosticLockScope = 'none' | 'session_rows' | 'user_row';
const VALID_LOCK_SCOPES: ReadonlySet<string> = new Set<SyncDiagnosticLockScope>([
  'none',
  'session_rows',
  'user_row',
]);

export interface SyncDiagnosticInput {
  event: SyncDiagnosticEventName;
  source: SyncDiagnosticSource;
  correlationId?: string;
  instanceTag?: string;
  epoch?: number;
  batchToken?: number;
  intentSeq?: number;
  clientRev?: number | null;
  serverRevBefore?: number | null;
  serverRevAfter?: number | null;
  domain?: SyncDiagnosticDomain;
  coalesceKey?: string;
  phase?: SyncDiagnosticPhase;
  outcome?: SyncDiagnosticAckOutcome;
  prefsAck?: SyncDiagnosticDomainAck;
  skillsAck?: SyncDiagnosticDomainAck;
  reason?: SyncDiagnosticReason;
  lockScope?: SyncDiagnosticLockScope;
  prefsDirty?: boolean;
  skillsDirty?: boolean;
  sessionCount?: number;
  appliedSessionCount?: number;
  staleSessionCount?: number;
  ignoredStaleCount?: number;
  ignoredDeletedCount?: number;
  ignoredPrefsStale?: boolean;
  ignoredSkillsStale?: boolean;
  pendingPrefWrites?: number;
  hasInFlightConflict?: boolean;
  isReconcile?: boolean;
  httpStatus?: number;
}

export interface SyncDiagnosticEvent {
  readonly seq: number;
  readonly recordedAt: string;
  readonly scope: typeof SYNC_DIAGNOSTICS_SCOPE;
  readonly event: SyncDiagnosticEventName;
  readonly source: SyncDiagnosticSource;
  readonly correlationId?: string;
  readonly instanceTag?: string;
  readonly epoch?: number;
  readonly batchToken?: number;
  readonly intentSeq?: number;
  readonly clientRev?: number;
  readonly serverRevBefore?: number;
  readonly serverRevAfter?: number;
  readonly domain?: SyncDiagnosticDomain;
  readonly coalesceKey?: SyncDiagnosticCoalesceKey;
  readonly phase?: SyncDiagnosticPhase;
  readonly outcome?: SyncDiagnosticAckOutcome;
  readonly prefsAck?: SyncDiagnosticDomainAck;
  readonly skillsAck?: SyncDiagnosticDomainAck;
  readonly reason?: SyncDiagnosticReason;
  readonly lockScope?: SyncDiagnosticLockScope;
  readonly prefsDirty?: boolean;
  readonly skillsDirty?: boolean;
  readonly sessionCount?: number;
  readonly appliedSessionCount?: number;
  readonly staleSessionCount?: number;
  readonly ignoredStaleCount?: number;
  readonly ignoredDeletedCount?: number;
  readonly ignoredPrefsStale?: boolean;
  readonly ignoredSkillsStale?: boolean;
  readonly pendingPrefWrites?: number;
  readonly hasInFlightConflict?: boolean;
  readonly isReconcile?: boolean;
  readonly httpStatus?: number;
}

const SAFE_CORRELATION_ID_RE = /^[A-Za-z0-9._-]{3,64}$/;
const SAFE_INSTANCE_TAG_RE = /^proc-[a-f0-9]{4,12}$/;

function safeNonNegInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

function safeHttpStatus(value: unknown): number | undefined {
  const n = safeNonNegInt(value);
  if (n === undefined || n < 100 || n > 599) return undefined;
  return n;
}

function safeBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function safeEnum<T extends string>(value: unknown, allowlist: ReadonlySet<string>): T | undefined {
  return typeof value === 'string' && allowlist.has(value) ? (value as T) : undefined;
}

function safeCorrelationId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return SAFE_CORRELATION_ID_RE.test(trimmed) ? trimmed : undefined;
}

function safeInstanceTag(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return SAFE_INSTANCE_TAG_RE.test(trimmed) ? trimmed : undefined;
}

export function classifySyncDomain(input: {
  prefsDirty?: boolean;
  skillsDirty?: boolean;
  sessionCount?: number;
  hasAuthoritativeDelete?: boolean;
  isFullSync?: boolean;
}): SyncDiagnosticDomain {
  if (input.isFullSync) return 'full_sync';
  if (input.hasAuthoritativeDelete) return 'delete';
  const hasPrefs = Boolean(input.prefsDirty);
  const hasSkills = Boolean(input.skillsDirty);
  const hasSessions = (input.sessionCount ?? 0) > 0;
  const activeCount = (hasPrefs ? 1 : 0) + (hasSkills ? 1 : 0) + (hasSessions ? 1 : 0);
  if (activeCount === 0) return 'none';
  if (activeCount > 1) return 'mixed';
  if (hasPrefs) return 'prefs_only';
  if (hasSkills) return 'skills_only';
  return 'sessions_only';
}

export function sanitizeSyncDiagnosticEvent(
  input: SyncDiagnosticInput,
  seq: number,
  nowIso: string = new Date().toISOString(),
): SyncDiagnosticEvent | null {
  if (!input || typeof input !== 'object') return null;
  const event = safeEnum<SyncDiagnosticEventName>(input.event, VALID_EVENT_NAMES);
  const source = safeEnum<SyncDiagnosticSource>(input.source, VALID_SOURCES);
  if (!event || !source) return null;

  const correlationId = safeCorrelationId(input.correlationId);
  const instanceTag = safeInstanceTag(input.instanceTag);
  const epoch = safeNonNegInt(input.epoch);
  const batchToken = safeNonNegInt(input.batchToken);
  const intentSeq = safeNonNegInt(input.intentSeq);
  const clientRev = safeNonNegInt(input.clientRev);
  const serverRevBefore = safeNonNegInt(input.serverRevBefore);
  const serverRevAfter = safeNonNegInt(input.serverRevAfter);
  const domain = safeEnum<SyncDiagnosticDomain>(input.domain, VALID_DOMAINS);
  const coalesceKey = input.coalesceKey !== undefined
    ? safeEnum<SyncDiagnosticCoalesceKey>(input.coalesceKey, VALID_COALESCE_KEYS)
    : undefined;
  const phase = safeEnum<SyncDiagnosticPhase>(input.phase, VALID_PHASES);
  const outcome = safeEnum<SyncDiagnosticAckOutcome>(input.outcome, VALID_OUTCOMES);
  const prefsAck = safeEnum<SyncDiagnosticDomainAck>(input.prefsAck, VALID_DOMAIN_ACKS);
  const skillsAck = safeEnum<SyncDiagnosticDomainAck>(input.skillsAck, VALID_DOMAIN_ACKS);
  const reason = safeEnum<SyncDiagnosticReason>(input.reason, VALID_REASONS);
  const lockScope = safeEnum<SyncDiagnosticLockScope>(input.lockScope, VALID_LOCK_SCOPES);
  const prefsDirty = safeBool(input.prefsDirty);
  const skillsDirty = safeBool(input.skillsDirty);
  const sessionCount = safeNonNegInt(input.sessionCount);
  const appliedSessionCount = safeNonNegInt(input.appliedSessionCount);
  const staleSessionCount = safeNonNegInt(input.staleSessionCount);
  const ignoredStaleCount = safeNonNegInt(input.ignoredStaleCount);
  const ignoredDeletedCount = safeNonNegInt(input.ignoredDeletedCount);
  const ignoredPrefsStale = safeBool(input.ignoredPrefsStale);
  const ignoredSkillsStale = safeBool(input.ignoredSkillsStale);
  const pendingPrefWrites = safeNonNegInt(input.pendingPrefWrites);
  const hasInFlightConflict = safeBool(input.hasInFlightConflict);
  const isReconcile = safeBool(input.isReconcile);
  const httpStatus = safeHttpStatus(input.httpStatus);

  return Object.freeze({
    seq,
    recordedAt: nowIso,
    scope: SYNC_DIAGNOSTICS_SCOPE,
    event,
    source,
    ...(correlationId !== undefined ? { correlationId } : {}),
    ...(instanceTag !== undefined ? { instanceTag } : {}),
    ...(epoch !== undefined ? { epoch } : {}),
    ...(batchToken !== undefined ? { batchToken } : {}),
    ...(intentSeq !== undefined ? { intentSeq } : {}),
    ...(clientRev !== undefined ? { clientRev } : {}),
    ...(serverRevBefore !== undefined ? { serverRevBefore } : {}),
    ...(serverRevAfter !== undefined ? { serverRevAfter } : {}),
    ...(domain !== undefined ? { domain } : {}),
    ...(coalesceKey !== undefined ? { coalesceKey } : {}),
    ...(phase !== undefined ? { phase } : {}),
    ...(outcome !== undefined ? { outcome } : {}),
    ...(prefsAck !== undefined ? { prefsAck } : {}),
    ...(skillsAck !== undefined ? { skillsAck } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(lockScope !== undefined ? { lockScope } : {}),
    ...(prefsDirty !== undefined ? { prefsDirty } : {}),
    ...(skillsDirty !== undefined ? { skillsDirty } : {}),
    ...(sessionCount !== undefined ? { sessionCount } : {}),
    ...(appliedSessionCount !== undefined ? { appliedSessionCount } : {}),
    ...(staleSessionCount !== undefined ? { staleSessionCount } : {}),
    ...(ignoredStaleCount !== undefined ? { ignoredStaleCount } : {}),
    ...(ignoredDeletedCount !== undefined ? { ignoredDeletedCount } : {}),
    ...(ignoredPrefsStale !== undefined ? { ignoredPrefsStale } : {}),
    ...(ignoredSkillsStale !== undefined ? { ignoredSkillsStale } : {}),
    ...(pendingPrefWrites !== undefined ? { pendingPrefWrites } : {}),
    ...(hasInFlightConflict !== undefined ? { hasInFlightConflict } : {}),
    ...(isReconcile !== undefined ? { isReconcile } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
  });
}

let eventSeq = 0;
let buffer: SyncDiagnosticEvent[] = [];
let diagnosticsEnabled = true;
const listeners = new Set<(events: readonly SyncDiagnosticEvent[]) => void>();
let externalSink: ((event: SyncDiagnosticEvent) => void) | null = null;

export function setSyncDiagnosticsEnabled(enabled: boolean): void {
  diagnosticsEnabled = Boolean(enabled);
}

export function isSyncDiagnosticsEnabled(): boolean {
  return diagnosticsEnabled;
}

export function setSyncDiagnosticsSink(sink: ((event: SyncDiagnosticEvent) => void) | null): void {
  externalSink = sink;
}

function notifyListeners(): void {
  const snapshot = buffer.slice();
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // Never allow subscriber errors to affect persistence or sync control flow.
    }
  }
}

export function recordSyncDiagnostic(input: SyncDiagnosticInput): SyncDiagnosticEvent | null {
  if (!diagnosticsEnabled) return null;
  try {
    const sanitized = sanitizeSyncDiagnosticEvent(input, ++eventSeq);
    if (!sanitized) return null;

    buffer.push(sanitized);
    if (buffer.length > MAX_SYNC_DIAGNOSTIC_EVENTS) {
      buffer = buffer.slice(buffer.length - MAX_SYNC_DIAGNOSTIC_EVENTS);
    }

    if (externalSink) {
      try {
        externalSink(sanitized);
      } catch {
        // Strictly swallow external sink errors so observability can never alter behavior.
      }
    }

    notifyListeners();
    return sanitized;
  } catch {
    return null;
  }
}

export function getSyncDiagnosticEvents(): readonly SyncDiagnosticEvent[] {
  return buffer.slice();
}

export function getLatestSyncDiagnostic(): SyncDiagnosticEvent | null {
  return buffer.length > 0 ? buffer[buffer.length - 1] : null;
}

export function clearSyncDiagnostics(): void {
  buffer = [];
  notifyListeners();
}

export function subscribeSyncDiagnostics(
  listener: (events: readonly SyncDiagnosticEvent[]) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Formats a sanitized sync diagnostic event as a compact single-line string for
 * server-side Admin Console SSE (`appendSystemLog`). Contains zero PII/secrets/IDs.
 */
export function formatSyncDiagnosticLogLine(event: SyncDiagnosticEvent): string {
  const parts: string[] = [event.event];
  if (event.instanceTag) parts.push(`inst=${event.instanceTag}`);
  if (event.correlationId) parts.push(`corr=${event.correlationId}`);
  if (event.domain) parts.push(`domain=${event.domain}`);
  if (event.lockScope) parts.push(`lock=${event.lockScope}`);
  if (event.clientRev !== undefined) parts.push(`cRev=${event.clientRev}`);
  if (event.serverRevBefore !== undefined) parts.push(`sRevBefore=${event.serverRevBefore}`);
  if (event.serverRevAfter !== undefined) parts.push(`sRevAfter=${event.serverRevAfter}`);
  if (event.outcome) parts.push(`outcome=${event.outcome}`);
  if (event.reason) parts.push(`reason=${event.reason}`);
  if (event.appliedSessionCount !== undefined) parts.push(`applied=${event.appliedSessionCount}`);
  if (event.staleSessionCount !== undefined) parts.push(`stale=${event.staleSessionCount}`);
  if (event.httpStatus !== undefined) parts.push(`status=${event.httpStatus}`);
  return parts.join(' ');
}
