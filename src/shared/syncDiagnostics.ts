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
  | 'SYNC_STALE_OBSERVED'
  | 'SYNC_RECONCILE_EVALUATED'
  | 'SYNC_RESCUE_EVALUATED'
  | 'SYNC_FLUSH_STATE_RESULT'
  | 'SYNC_ACCOUNT_RESET'
  | 'SYNC_SERVER_STATE_READ'
  | 'SYNC_SERVER_REVISION_CHECK'
  | 'SYNC_SERVER_WRITE_REJECTED'
  | 'SYNC_SERVER_MIXED_ACCEPTED_WITH_STALE_SESSIONS'
  | 'SYNC_SERVER_PARTIAL_ACCEPTED'
  | 'SYNC_SERVER_NO_MUTATION'
  | 'SYNC_SERVER_TRANSACTION_COMMITTED'
  | 'SYNC_SERVER_PRE_TRANSACTION_FAILURE'
  | 'SYNC_SERVER_TRANSACTION_FAILED'
  | 'SYNC_SERVER_TRANSACTION_OUTCOME_UNKNOWN'
  | 'SYNC_SERVER_RESPONSE_FAILURE_AFTER_COMMIT'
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
  'SYNC_STALE_OBSERVED',
  'SYNC_RECONCILE_EVALUATED',
  'SYNC_RESCUE_EVALUATED',
  'SYNC_FLUSH_STATE_RESULT',
  'SYNC_ACCOUNT_RESET',
  'SYNC_SERVER_STATE_READ',
  'SYNC_SERVER_REVISION_CHECK',
  'SYNC_SERVER_WRITE_REJECTED',
  'SYNC_SERVER_MIXED_ACCEPTED_WITH_STALE_SESSIONS',
  'SYNC_SERVER_PARTIAL_ACCEPTED',
  'SYNC_SERVER_NO_MUTATION',
  'SYNC_SERVER_TRANSACTION_COMMITTED',
  'SYNC_SERVER_PRE_TRANSACTION_FAILURE',
  'SYNC_SERVER_TRANSACTION_FAILED',
  'SYNC_SERVER_TRANSACTION_OUTCOME_UNKNOWN',
  'SYNC_SERVER_RESPONSE_FAILURE_AFTER_COMMIT',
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
  | 'rolled_back'
  | 'failed_before_tx'
  | 'unconfirmed_rollback'
  | 'outcome_unknown'
  | 'committed_response_failed';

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
  'failed_before_tx',
  'unconfirmed_rollback',
  'outcome_unknown',
  'committed_response_failed',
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
  | 'stale_unspecified'
  | 'all_sessions_skipped'
  | 'all_sessions_skipped_ownership'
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
  | 'encryption_unavailable'
  | 'pre_transaction_error'
  | 'transaction_callback_failed'
  | 'commit_outcome_unknown'
  | 'response_error_after_commit'
  | 'unconfirmed_rollback';

const VALID_REASONS: ReadonlySet<string> = new Set<SyncDiagnosticReason>([
  'none',
  'revision_stale',
  'session_timestamp_stale',
  'stale_unspecified',
  'all_sessions_skipped',
  'all_sessions_skipped_ownership',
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
  'pre_transaction_error',
  'transaction_callback_failed',
  'commit_outcome_unknown',
  'response_error_after_commit',
  'unconfirmed_rollback',
]);

export type SyncDiagnosticLockScope = 'none' | 'session_rows' | 'user_row';
const VALID_LOCK_SCOPES: ReadonlySet<string> = new Set<SyncDiagnosticLockScope>([
  'none',
  'session_rows',
  'user_row',
]);

export type SyncDiagnosticTxPhase =
  | 'BEFORE_TRANSACTION'
  | 'TRANSACTION_CALLBACK_ENTERED'
  | 'TRANSACTION_CALLBACK_COMPLETED'
  | 'COMMIT_CONFIRMED'
  | 'RESPONSE_ATTEMPTED'
  | 'RESPONSE_COMPLETED'
  | 'OUTCOME_UNKNOWN';

const VALID_TX_PHASES: ReadonlySet<string> = new Set<SyncDiagnosticTxPhase>([
  'BEFORE_TRANSACTION',
  'TRANSACTION_CALLBACK_ENTERED',
  'TRANSACTION_CALLBACK_COMPLETED',
  'COMMIT_CONFIRMED',
  'RESPONSE_ATTEMPTED',
  'RESPONSE_COMPLETED',
  'OUTCOME_UNKNOWN',
]);

export type SyncDiagnosticEvidenceLevel = 'server_verified' | 'client_observed' | 'unknown';

const VALID_EVIDENCE_LEVELS: ReadonlySet<string> = new Set<SyncDiagnosticEvidenceLevel>([
  'server_verified',
  'client_observed',
  'unknown',
]);

export type SyncDiagnosticStalenessCategory =
  | 'global_revision_rejected'
  | 'session_timestamp_stale'
  | 'mixed_accepted_with_stale_sessions'
  | 'partial_acceptance'
  | 'all_sessions_skipped'
  | 'no_mutation'
  | 'stale_unspecified'
  | 'none';

const VALID_STALENESS_CATEGORIES: ReadonlySet<string> = new Set<SyncDiagnosticStalenessCategory>([
  'global_revision_rejected',
  'session_timestamp_stale',
  'mixed_accepted_with_stale_sessions',
  'partial_acceptance',
  'all_sessions_skipped',
  'no_mutation',
  'stale_unspecified',
  'none',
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
  txPhase?: SyncDiagnosticTxPhase;
  evidenceLevel?: SyncDiagnosticEvidenceLevel;
  stalenessCategory?: SyncDiagnosticStalenessCategory;
  globalAcceptedWrite?: boolean;
  noOp?: boolean;
  partial?: boolean;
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
  readonly txPhase?: SyncDiagnosticTxPhase;
  readonly evidenceLevel?: SyncDiagnosticEvidenceLevel;
  readonly stalenessCategory?: SyncDiagnosticStalenessCategory;
  readonly globalAcceptedWrite?: boolean;
  readonly noOp?: boolean;
  readonly partial?: boolean;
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
  const txPhase = safeEnum<SyncDiagnosticTxPhase>(input.txPhase, VALID_TX_PHASES);
  const evidenceLevel = safeEnum<SyncDiagnosticEvidenceLevel>(input.evidenceLevel, VALID_EVIDENCE_LEVELS);
  const stalenessCategory = safeEnum<SyncDiagnosticStalenessCategory>(input.stalenessCategory, VALID_STALENESS_CATEGORIES);
  const globalAcceptedWrite = safeBool(input.globalAcceptedWrite);
  const noOp = safeBool(input.noOp);
  const partial = safeBool(input.partial);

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
    ...(txPhase !== undefined ? { txPhase } : {}),
    ...(evidenceLevel !== undefined ? { evidenceLevel } : {}),
    ...(stalenessCategory !== undefined ? { stalenessCategory } : {}),
    ...(globalAcceptedWrite !== undefined ? { globalAcceptedWrite } : {}),
    ...(noOp !== undefined ? { noOp } : {}),
    ...(partial !== undefined ? { partial } : {}),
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
  if (event.stalenessCategory) parts.push(`cat=${event.stalenessCategory}`);
  if (event.txPhase) parts.push(`txPhase=${event.txPhase}`);
  if (event.evidenceLevel) parts.push(`ev=${event.evidenceLevel}`);
  if (event.globalAcceptedWrite !== undefined) parts.push(`acceptedWrite=${event.globalAcceptedWrite}`);
  if (event.noOp !== undefined) parts.push(`noOp=${event.noOp}`);
  if (event.partial !== undefined) parts.push(`partial=${event.partial}`);
  if (event.appliedSessionCount !== undefined) parts.push(`applied=${event.appliedSessionCount}`);
  if (event.staleSessionCount !== undefined) parts.push(`stale=${event.staleSessionCount}`);
  if (event.httpStatus !== undefined) parts.push(`status=${event.httpStatus}`);
  return parts.join(' ');
}

/**
 * Pure server-side sync outcome diagnostic classifier (PREF-01A.5.1-F01).
 * Separates global revision rejection, mixed accepted+stale sessions, session timestamp
 * staleness, partial acceptance, all-sessions-skipped, no-mutation, and accepted writes.
 * Never infers preference acceptance on mixed payloads.
 */
export function classifyServerSyncDiagnostic(input: {
  acceptedWrite: boolean;
  staleIgnored: boolean;
  noOp: boolean;
  partial: boolean;
  staleReason: SyncDiagnosticReason;
  staleSessionCount: number;
  skippedForeignSessionCount?: number;
}): {
  event: SyncDiagnosticEventName;
  outcome: SyncDiagnosticAckOutcome;
  reason: SyncDiagnosticReason;
  stalenessCategory: SyncDiagnosticStalenessCategory;
  evidenceLevel: SyncDiagnosticEvidenceLevel;
} {
  const skippedForeign = input.skippedForeignSessionCount ?? 0;

  if (input.staleReason === 'revision_stale' && !input.acceptedWrite) {
    return {
      event: 'SYNC_SERVER_WRITE_REJECTED',
      outcome: 'stale_ignored',
      reason: 'revision_stale',
      stalenessCategory: 'global_revision_rejected',
      evidenceLevel: 'server_verified',
    };
  }

  if (input.acceptedWrite && input.staleIgnored) {
    return {
      event: 'SYNC_SERVER_MIXED_ACCEPTED_WITH_STALE_SESSIONS',
      outcome: 'partial',
      reason: 'session_timestamp_stale',
      stalenessCategory: 'mixed_accepted_with_stale_sessions',
      evidenceLevel: 'server_verified',
    };
  }

  if (!input.acceptedWrite && input.staleIgnored) {
    return {
      event: 'SYNC_SERVER_WRITE_REJECTED',
      outcome: 'stale_ignored',
      reason: 'session_timestamp_stale',
      stalenessCategory: 'session_timestamp_stale',
      evidenceLevel: 'server_verified',
    };
  }

  if (input.acceptedWrite && (input.partial || skippedForeign > 0 || input.staleSessionCount > 0)) {
    const reason: SyncDiagnosticReason =
      input.staleSessionCount > 0
        ? 'session_timestamp_stale'
        : skippedForeign > 0
        ? 'all_sessions_skipped_ownership'
        : 'none';
    return {
      event: 'SYNC_SERVER_PARTIAL_ACCEPTED',
      outcome: 'partial',
      reason,
      stalenessCategory: 'partial_acceptance',
      evidenceLevel: 'server_verified',
    };
  }

  if (!input.acceptedWrite && input.staleReason === 'all_sessions_skipped') {
    return {
      event: 'SYNC_SERVER_WRITE_REJECTED',
      outcome: 'no_op',
      reason: skippedForeign > 0 ? 'all_sessions_skipped_ownership' : 'all_sessions_skipped',
      stalenessCategory: 'all_sessions_skipped',
      evidenceLevel: 'server_verified',
    };
  }

  if (!input.acceptedWrite && input.noOp) {
    return {
      event: 'SYNC_SERVER_NO_MUTATION',
      outcome: 'no_op',
      reason: 'no_diff',
      stalenessCategory: 'no_mutation',
      evidenceLevel: 'server_verified',
    };
  }

  return {
    event: 'SYNC_SERVER_TRANSACTION_COMMITTED',
    outcome: 'committed',
    reason: 'none',
    stalenessCategory: 'none',
    evidenceLevel: 'server_verified',
  };
}

/**
 * Pure server-side transaction failure classifier (PREF-01A.5.1-F02).
 * NEVER emits SYNC_SERVER_TRANSACTION_ROLLED_BACK without independent rollback proof.
 */
export function classifyServerTxFailureDiagnostic(
  txPhase: SyncDiagnosticTxPhase,
  errorCategory: 'db_conflict' | 'db_timeout' | 'db_error' | 'encryption_unavailable',
): {
  event: SyncDiagnosticEventName;
  outcome: SyncDiagnosticAckOutcome;
  reason: SyncDiagnosticReason;
  txPhase: SyncDiagnosticTxPhase;
  evidenceLevel: SyncDiagnosticEvidenceLevel;
} {
  if (txPhase === 'COMMIT_CONFIRMED' || txPhase === 'RESPONSE_ATTEMPTED' || txPhase === 'RESPONSE_COMPLETED') {
    return {
      event: 'SYNC_SERVER_RESPONSE_FAILURE_AFTER_COMMIT',
      outcome: 'committed_response_failed',
      reason: 'response_error_after_commit',
      txPhase,
      evidenceLevel: 'server_verified',
    };
  }

  if (txPhase === 'BEFORE_TRANSACTION') {
    return {
      event: 'SYNC_SERVER_PRE_TRANSACTION_FAILURE',
      outcome: 'failed_before_tx',
      reason: errorCategory === 'encryption_unavailable' ? 'encryption_unavailable' : 'pre_transaction_error',
      txPhase,
      evidenceLevel: 'server_verified',
    };
  }

  if (txPhase === 'TRANSACTION_CALLBACK_COMPLETED') {
    return {
      event: 'SYNC_SERVER_TRANSACTION_OUTCOME_UNKNOWN',
      outcome: 'outcome_unknown',
      reason: 'commit_outcome_unknown',
      txPhase,
      evidenceLevel: 'unknown',
    };
  }

  return {
    event: 'SYNC_SERVER_TRANSACTION_FAILED',
    outcome: errorCategory === 'db_conflict' ? 'conflict' : 'unconfirmed_rollback',
    reason: errorCategory,
    txPhase: txPhase === 'TRANSACTION_CALLBACK_ENTERED' ? txPhase : 'OUTCOME_UNKNOWN',
    evidenceLevel: 'unknown',
  };
}

/**
 * Pure client-side stale reason classifier (PREF-01A.5.1-F01).
 * The PUT /api/user/state contract does NOT disclose whether staleIgnored originated from
 * global revision rejection or session timestamp staleness; therefore the client NEVER
 * fabricates server-specific 'revision_stale'.
 */
export function classifyClientStaleReason(result: {
  staleIgnored?: boolean;
}): SyncDiagnosticReason {
  return result.staleIgnored ? 'stale_unspecified' : 'none';
}

export function classifyClientStalenessCategory(result: {
  ackOutcome?: string;
  staleIgnored?: boolean;
  globalAcceptedWrite?: boolean;
  noOp?: boolean;
  partial?: boolean;
}): SyncDiagnosticStalenessCategory {
  if (result.staleIgnored && result.globalAcceptedWrite) {
    return 'mixed_accepted_with_stale_sessions';
  }
  if (result.staleIgnored) {
    return 'stale_unspecified';
  }
  if (result.ackOutcome === 'PARTIAL_ACCEPTED' || result.partial) {
    return 'partial_acceptance';
  }
  if (result.ackOutcome === 'NO_OP' || result.noOp) {
    return 'no_mutation';
  }
  return 'none';
}
