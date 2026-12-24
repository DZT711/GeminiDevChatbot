/**
 * Sanitized Real-DB Browser Failure Diagnostics Helper (R7.3-04)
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
  authChecks: AuthReadinessRecord[];
  hydrationChecks: HydrationReadinessRecord[];
  statePuts: PutStateDiagRecord[];
  setStage: (stage: string) => void;
  markStopInvoked: () => void;
  recordAuthResponse: (status: number, elapsedMs: number) => void;
  recordHydrationResponse: (status: number, rawResponseText: string, elapsedMs: number) => void;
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
  }) => Promise<void>;
}

export function createLiveDbDiagTracker(params: {
  testId: string;
  workerIndex: number;
  userId: string;
  hasActiveKey?: boolean;
}): LiveDbDiagContext {
  const startedAtMs = Date.now();
  const tracker: LiveDbDiagContext = {
    testId: params.testId,
    workerIndex: params.workerIndex,
    fixtureRef: shortRef(params.userId),
    hasActiveKey: Boolean(params.hasActiveKey ?? true),
    startedAtMs,
    stage: 'init',
    stopInvoked: false,
    authChecks: [],
    hydrationChecks: [],
    statePuts: [],
    setStage(stage: string) {
      tracker.stage = stage;
    },
    markStopInvoked() {
      tracker.stopInvoked = true;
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
    recordStatePut(
      rawRequestBody: string,
      parsedRequestBody: Record<string, unknown> | null,
      status: number,
      rawResponseText: string,
      elapsedMs: number,
    ) {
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
    async emitOnFailure({ error, pool, userId, page, globalPrefix }) {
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

      const payload = {
        testId: tracker.testId,
        workerIndex: tracker.workerIndex,
        fixtureRef: tracker.fixtureRef,
        hasActiveKey: tracker.hasActiveKey,
        lifecycleStage: tracker.stage,
        elapsedMs: Date.now() - tracker.startedAtMs,
        stopInvoked: tracker.stopInvoked,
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
      console.log(`[LIVE-DB-R73-DIAG] ${JSON.stringify(payload)}`);
    },
  };
  return tracker;
}
