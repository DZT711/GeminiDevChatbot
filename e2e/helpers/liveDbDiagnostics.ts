/**
 * Sanitized Real-DB Browser Failure Diagnostics Helper (R7.3-04 / R7.4-04)
 *
 * Test-only helper (NEVER imported by src/client/ or src/server/).
 * Emits structured, redacted JSON diagnostics to stdout on real PostgreSQL
 * Playwright failure so hosted GitHub Actions logs contain root-cause evidence
 * without leaking credentials, JWTs, API keys, DATABASE_URL, emails, raw
 * conversation content, raw SQL parameters, or full HTML dumps.
 */
import crypto from 'node:crypto';
import type { Page } from '@playwright/test';
import type { Pool } from 'pg';

const SAFE_STOPPED_REASONS = new Set<string>([
  'user_before_text',
  'user_partial',
  'interrupted',
  'user_after_provider_complete',
]);

const SAFE_API_ERROR_CODES = new Set<string>([
  'DB_TIMEOUT',
  'LOCK_TIMEOUT',
  'SERIALIZATION_FAILURE',
  'DEADLOCK_DETECTED',
  'DB_UNAVAILABLE',
  'PAYLOAD_TOO_LARGE',
  'INVALID_STATE',
  'STATE_READ_FAILED',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'STALE_REVISION',
  'CLIENT_OFFLINE',
]);

function sanitizeErrorCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  if (!upper) return null;
  if (SAFE_API_ERROR_CODES.has(upper)) return upper;
  return /^[A-Z0-9_]{2,48}$/.test(upper) ? upper : 'REDACTED_CODE';
}

function sanitizeOpType(value: unknown): string {
  if (typeof value !== 'string') return 'unknown';
  const cleaned = value.trim().toLowerCase();
  return /^[a-z0-9_-]{1,32}$/.test(cleaned) ? cleaned : 'redacted';
}

function shortRef(rawId: string): string {
  return crypto.createHash('sha256').update(rawId).digest('hex').slice(0, 12);
}

/**
 * Classifies an arbitrary thrown error into a bounded, redacted category string
 * that never leaks URLs, credentials, SQL statements, emails, or raw content.
 */
export function classifyFailureCategory(error: unknown): string | null {
  if (!error) return null;
  const name = error instanceof Error ? error.name : typeof error;
  const msg = error instanceof Error ? error.message : String(error);
  if (/Cannot use a pool after calling end/i.test(msg)) return 'pool_closed_reuse';
  if (/TimeoutError/i.test(name) || /timed out|timeout/i.test(msg)) return 'timeout';
  if (/Target page, context or browser has been closed/i.test(msg)) return 'context_already_closed';
  if (/ECONNREFUSED|connectionreset|ENOTFOUND/i.test(msg)) return 'connection_error';
  if (/expect\(|toEqual|toBe|toHaveCount|toBeVisible/i.test(msg)) return 'assertion_failed';
  if (/STATE_READ_FAILED|status 500|HTTP 500/i.test(msg)) return 'server_500';
  if (/DATABASE_URL|BLOCKED:/i.test(msg)) return 'db_guard_blocked';
  const safeName = /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(name) ? name : 'Error';
  return `error:${safeName}`;
}

export interface PoolDiagMeta {
  appPoolId: string | null;
  poolOwnerScope: 'worker' | 'spec' | 'unknown';
  poolInitCount: number;
  poolEndCount: number;
  poolClosed: boolean;
}

export interface PrefDiagMeta {
  latestPrefMutationVersion: number | null;
  latestAckedPrefVersion: number | null;
  pendingPrefWrites: number | null;
}

export interface AuthReadinessRecord {
  status: number;
  ok: boolean;
  elapsedMs: number;
}

export interface HydrationReadinessRecord {
  status: number;
  ok: boolean;
  sessionCount: number | null;
  elapsedMs: number;
}

export interface PutStateDiagRecord {
  seq: number;
  operationType: string;
  payloadBytes: number;
  submittedSessionCount: number | null;
  submittedMessageCount: number | null;
  clientRevision: number | null;
  partial: boolean | null;
  status: number;
  acceptedWrite: boolean | null;
  staleIgnored: boolean | null;
  appliedSessionCount: number | null;
  staleSessionCount: number | null;
  errorCode: string | null;
  elapsedMs: number;
}

export interface SqlDiagSummary {
  queried: boolean;
  queryOk: boolean;
  sessionRowCount: number | null;
  messageRowCount: number | null;
  roleCounts: Record<string, number> | null;
  stoppedMessageCount: number | null;
  stoppedReasons: string[];
  hasError?: boolean;
}

export interface BrowserDiagSnapshot {
  streamCount: number | null;
  activeControlledStreams: number | null;
  streamOpened: number | null;
  streamCompleted: number | null;
  streamAborted: number | null;
  textEventCount: number | null;
  transportCompleted: boolean | null;
  transportAborted: boolean | null;
  transportClosed: boolean | null;
  generationLifecycleState: string | null;
  domCounts: {
    textarea: number;
    ol: number;
    li: number;
    stoppedBadge: number;
    historyBtn: number;
  } | null;
}

export interface LiveDbDiagContext {
  testId: string;
  workerIndex: number;
  fixtureRef: string;
  hasActiveKey: boolean;
  startedAtMs: number;
  stage: string;
  stopInvoked: boolean;
  putDispatched: number;
  putAcked: number;
  secondaryCleanupFailureCategory: string | null;
  authChecks: AuthReadinessRecord[];
  hydrationChecks: HydrationReadinessRecord[];
  statePuts: PutStateDiagRecord[];
  setStage: (stage: string) => void;
  markStopInvoked: () => void;
  setPoolMetaProvider: (provider: () => PoolDiagMeta) => void;
  setPrefMeta: (meta: Partial<PrefDiagMeta>) => void;
  recordSecondaryCleanupFailure: (error: unknown) => void;
  recordAuthResponse: (status: number, elapsedMs: number) => void;
  recordHydrationResponse: (status: number, rawResponseText: string, elapsedMs: number) => void;
  recordPutDispatched: () => void;
  recordStatePut: (
    rawRequestBody: string,
    parsedRequestBody: Record<string, unknown> | null,
    status: number,
    rawResponseText: string,
    elapsedMs: number,
  ) => void;
  emitOnFailure: (opts: {
    error: unknown;
    pool?: Pool | null;
    userId?: string;
    page?: Page | null;
    globalPrefix?: string;
    poolMeta?: PoolDiagMeta;
  }) => Promise<void>;
}

/**
 * Safely runs cleanup steps while preserving any primary test failure.
 * Returns the primary error to rethrow (or null if none occurred).
 */
export async function runSafeCleanup(
  primaryError: unknown,
  cleanupSteps: Array<() => Promise<void> | void>,
  diag?: Pick<LiveDbDiagContext, 'recordSecondaryCleanupFailure'>,
): Promise<{ secondaryErrors: string[] }> {
  const secondaryErrors: string[] = [];
  for (const step of cleanupSteps) {
    try {
      await step();
    } catch (cleanupErr) {
      const cat = classifyFailureCategory(cleanupErr) || 'cleanup_error';
      secondaryErrors.push(cat);
      if (primaryError !== null && primaryError !== undefined) {
        diag?.recordSecondaryCleanupFailure(cleanupErr);
      } else {
        diag?.recordSecondaryCleanupFailure(cleanupErr);
      }
    }
  }
  return { secondaryErrors };
}

export function createLiveDbDiagTracker(params: {
  testId: string;
  workerIndex: number;
  userId: string;
  hasActiveKey?: boolean;
  poolMetaProvider?: () => PoolDiagMeta;
}): LiveDbDiagContext {
  const startedAtMs = Date.now();
  let poolMetaProvider: (() => PoolDiagMeta) | undefined = params.poolMetaProvider;
  const prefMeta: PrefDiagMeta = {
    latestPrefMutationVersion: null,
    latestAckedPrefVersion: null,
    pendingPrefWrites: null,
  };

  const tracker: LiveDbDiagContext = {
    testId: params.testId,
    workerIndex: params.workerIndex,
    fixtureRef: shortRef(params.userId),
    hasActiveKey: Boolean(params.hasActiveKey ?? true),
    startedAtMs,
    stage: 'init',
    stopInvoked: false,
    putDispatched: 0,
    putAcked: 0,
    secondaryCleanupFailureCategory: null,
    authChecks: [],
    hydrationChecks: [],
    statePuts: [],
    setStage(stage: string) {
      tracker.stage = stage;
    },
    markStopInvoked() {
      tracker.stopInvoked = true;
    },
    setPoolMetaProvider(provider: () => PoolDiagMeta) {
      poolMetaProvider = provider;
    },
    setPrefMeta(meta: Partial<PrefDiagMeta>) {
      if (meta.latestPrefMutationVersion !== undefined) {
        prefMeta.latestPrefMutationVersion = meta.latestPrefMutationVersion;
      }
      if (meta.latestAckedPrefVersion !== undefined) {
        prefMeta.latestAckedPrefVersion = meta.latestAckedPrefVersion;
      }
      if (meta.pendingPrefWrites !== undefined) {
        prefMeta.pendingPrefWrites = meta.pendingPrefWrites;
      }
    },
    recordSecondaryCleanupFailure(error: unknown) {
      tracker.secondaryCleanupFailureCategory = classifyFailureCategory(error) || 'cleanup_error';
    },
    recordAuthResponse(status: number, elapsedMs: number) {
      tracker.authChecks.push({ status, ok: status >= 200 && status < 300, elapsedMs });
    },
    recordHydrationResponse(status: number, rawResponseText: string, elapsedMs: number) {
      let sessionCount: number | null = null;
      if (status >= 200 && status < 300 && rawResponseText) {
        try {
          const parsed = JSON.parse(rawResponseText);
          if (Array.isArray(parsed?.sessions)) sessionCount = parsed.sessions.length;
        } catch {
          sessionCount = null;
        }
      }
      tracker.hydrationChecks.push({
        status,
        ok: status >= 200 && status < 300,
        sessionCount,
        elapsedMs,
      });
    },
    recordPutDispatched() {
      tracker.putDispatched += 1;
    },
    recordStatePut(
      rawRequestBody: string,
      parsedRequestBody: Record<string, unknown> | null,
      status: number,
      rawResponseText: string,
      elapsedMs: number,
    ) {
      if (status >= 200 && status < 300) {
        tracker.putAcked += 1;
      }
      const payloadBytes = rawRequestBody ? Buffer.byteLength(rawRequestBody, 'utf8') : 0;
      const sessions = Array.isArray(parsedRequestBody?.sessions)
        ? (parsedRequestBody!.sessions as Array<Record<string, unknown>>)
        : null;
      const submittedSessionCount = sessions ? sessions.length : null;
      const submittedMessageCount = sessions
        ? sessions.reduce(
            (sum, s) => sum + (Array.isArray(s?.messages) ? s.messages.length : 0),
            0,
          )
        : null;
      const clientRevision =
        typeof parsedRequestBody?.clientRevision === 'number' &&
        Number.isFinite(parsedRequestBody.clientRevision)
          ? parsedRequestBody.clientRevision
          : null;
      const partial =
        typeof parsedRequestBody?.partial === 'boolean' ? parsedRequestBody.partial : null;

      let acceptedWrite: boolean | null = null;
      let staleIgnored: boolean | null = null;
      let appliedSessionCount: number | null = null;
      let staleSessionCount: number | null = null;
      let errorCode: string | null = null;

      if (rawResponseText) {
        try {
          const resp = JSON.parse(rawResponseText) as Record<string, unknown>;
          if (typeof resp.acceptedWrite === 'boolean') acceptedWrite = resp.acceptedWrite;
          if (typeof resp.staleIgnored === 'boolean') staleIgnored = resp.staleIgnored;
          if (Array.isArray(resp.appliedSessionIds)) {
            appliedSessionCount = resp.appliedSessionIds.length;
          }
          if (Array.isArray(resp.staleSessionIds)) {
            staleSessionCount = resp.staleSessionIds.length;
          }
          errorCode = sanitizeErrorCode(resp.code);
        } catch {
          errorCode = null;
        }
      }

      tracker.statePuts.push({
        seq: tracker.statePuts.length + 1,
        operationType: sanitizeOpType(parsedRequestBody?.operationType),
        payloadBytes,
        submittedSessionCount,
        submittedMessageCount,
        clientRevision,
        partial,
        status,
        acceptedWrite,
        staleIgnored,
        appliedSessionCount,
        staleSessionCount,
        errorCode,
        elapsedMs,
      });
    },
    async emitOnFailure({ error, pool, userId, page, globalPrefix, poolMeta }) {
      const sqlSummary: SqlDiagSummary = {
        queried: false,
        queryOk: false,
        sessionRowCount: null,
        messageRowCount: null,
        roleCounts: null,
        stoppedMessageCount: null,
        stoppedReasons: [],
      };
      if (pool && userId) {
        sqlSummary.queried = true;
        try {
          const sRes = await pool.query(
            `SELECT COUNT(*)::int AS c FROM sessions WHERE user_id = $1`,
            [userId],
          );
          const mRes = await pool.query(
            `SELECT m.role, m.attachments
             FROM messages m
             JOIN sessions s ON s.id = m.session_id
             WHERE s.user_id = $1`,
            [userId],
          );
          const roleCounts: Record<string, number> = {};
          let stoppedMessageCount = 0;
          const stoppedReasonSet = new Set<string>();
          for (const row of mRes.rows) {
            const role = typeof row.role === 'string' && /^[a-z]{1,16}$/.test(row.role) ? row.role : 'other';
            roleCounts[role] = (roleCounts[role] || 0) + 1;
            const meta = Array.isArray(row.attachments)
              ? row.attachments.find((a: any) => a?.__dgMeta === 1)
              : null;
            if (meta?.stopped === true) stoppedMessageCount += 1;
            if (typeof meta?.stoppedReason === 'string' && SAFE_STOPPED_REASONS.has(meta.stoppedReason)) {
              stoppedReasonSet.add(meta.stoppedReason);
            }
          }
          sqlSummary.queryOk = true;
          sqlSummary.sessionRowCount = sRes.rows[0]?.c ?? 0;
          sqlSummary.messageRowCount = mRes.rows.length;
          sqlSummary.roleCounts = roleCounts;
          sqlSummary.stoppedMessageCount = stoppedMessageCount;
          sqlSummary.stoppedReasons = [...stoppedReasonSet];
        } catch {
          sqlSummary.hasError = true;
        }
      }

      let browserSnapshot: BrowserDiagSnapshot | null = null;
      if (page && !page.isClosed()) {
        try {
          browserSnapshot = await page.evaluate((prefix) => {
            const win = window as any;
            const statsFn = prefix ? win[`${prefix}Stats`] : null;
            const stats = typeof statsFn === 'function' ? statsFn() : null;
            const streamCount =
              stats && typeof stats.streamCount === 'number'
                ? stats.streamCount
                : Array.isArray(win[`${prefix}Streams`])
                  ? win[`${prefix}Streams`].length
                  : null;
            const lifecycleEl = document.querySelector('[data-testid="stop-generation-btn"]');
            const generationLifecycleState = lifecycleEl ? 'active_or_draining' : 'idle_or_settled';
            return {
              streamCount,
              activeControlledStreams:
                stats && typeof stats.activeCount === 'number' ? stats.activeCount : null,
              streamOpened: stats && typeof stats.opened === 'number' ? stats.opened : streamCount,
              streamCompleted:
                stats && typeof stats.completedCount === 'number' ? stats.completedCount : null,
              streamAborted:
                stats && typeof stats.abortedCount === 'number' ? stats.abortedCount : null,
              textEventCount: stats && typeof stats.textEventCount === 'number' ? stats.textEventCount : null,
              transportCompleted: stats && typeof stats.completed === 'boolean' ? stats.completed : null,
              transportAborted: stats && typeof stats.aborted === 'boolean' ? stats.aborted : null,
              transportClosed: stats && typeof stats.closed === 'boolean' ? stats.closed : null,
              generationLifecycleState,
              domCounts: {
                textarea: document.querySelectorAll('textarea').length,
                ol: document.querySelectorAll('ol').length,
                li: document.querySelectorAll('li').length,
                stoppedBadge: document.querySelectorAll('[data-testid="message-stopped-badge"]').length,
                historyBtn: Array.from(document.querySelectorAll('button')).filter((b) =>
                  /history archive/i.test(b.getAttribute('aria-label') || b.textContent || ''),
                ).length,
              },
            };
          }, globalPrefix || '');
        } catch {
          browserSnapshot = null;
        }
      }

      const resolvedPoolMeta: PoolDiagMeta = poolMeta ??
        (poolMetaProvider ? poolMetaProvider() : {
          appPoolId: null,
          poolOwnerScope: 'unknown',
          poolInitCount: 0,
          poolEndCount: 0,
          poolClosed: false,
        });

      const payload = {
        testId: tracker.testId,
        workerIndex: tracker.workerIndex,
        fixtureRef: tracker.fixtureRef,
        hasActiveKey: tracker.hasActiveKey,
        lifecycleStage: tracker.stage,
        elapsedMs: Date.now() - tracker.startedAtMs,
        stopInvoked: tracker.stopInvoked,
        appPoolId: resolvedPoolMeta.appPoolId,
        poolOwnerScope: resolvedPoolMeta.poolOwnerScope,
        poolInitCount: resolvedPoolMeta.poolInitCount,
        poolEndCount: resolvedPoolMeta.poolEndCount,
        poolClosed: resolvedPoolMeta.poolClosed,
        hydrationComplete: tracker.hydrationChecks.some((c) => c.ok),
        activeControlledStreams: browserSnapshot?.activeControlledStreams ?? null,
        streamOpened: browserSnapshot?.streamOpened ?? null,
        streamCompleted: browserSnapshot?.streamCompleted ?? null,
        streamAborted: browserSnapshot?.streamAborted ?? null,
        putDispatched: Math.max(tracker.putDispatched, tracker.statePuts.length),
        putAcked: tracker.putAcked,
        latestPrefMutationVersion: prefMeta.latestPrefMutationVersion,
        latestAckedPrefVersion: prefMeta.latestAckedPrefVersion,
        pendingPrefWrites: prefMeta.pendingPrefWrites,
        primaryFailureCategory: classifyFailureCategory(error),
        secondaryCleanupFailureCategory: tracker.secondaryCleanupFailureCategory,
        authReadiness: {
          checks: tracker.authChecks.length,
          lastStatus: tracker.authChecks.at(-1)?.status ?? null,
          anyOk: tracker.authChecks.some((c) => c.ok),
          history: tracker.authChecks,
        },
        hydrationReadiness: {
          checks: tracker.hydrationChecks.length,
          lastStatus: tracker.hydrationChecks.at(-1)?.status ?? null,
          anyOk: tracker.hydrationChecks.some((c) => c.ok),
          lastSessionCount: tracker.hydrationChecks.at(-1)?.sessionCount ?? null,
          history: tracker.hydrationChecks,
        },
        statePuts: tracker.statePuts,
        sqlSummary,
        browserSnapshot,
        errorName: error instanceof Error ? error.name : typeof error,
      };
      console.log(`[LIVE-DB-R74-DIAG] ${JSON.stringify(payload)}`);
    },
  };
  return tracker;
}
