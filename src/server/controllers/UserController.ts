import crypto from 'node:crypto';
import express from 'express';
import { and, eq, sql, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users, userPreferences, apiKeys, customSkills, sessions, messages } from '../db/schema.js';
import { CredentialDecryptionError, encryptKey, decryptKey } from '../lib/encryption.js';
import { isAuthConfigError, txWithUser, verifyControllerJwt } from './utils.js';
import {
  decodeMessageMetaFromAttachments,
  encodeMessageMetaIntoAttachments,
  extractKeyLastFour,
  isMaskedApiKey,
  maskApiKey,
  mergePersistedMessageMeta,
  sortMessagesDeterministically,
  stripInternalMetaAttachments,
  type GenerationPhase,
  type MessageEditEntry,
  type StoppedReason,
} from '../../shared/streamingProtocol.js';
import { sanitizePublicErrorMessage } from '../../shared/errorSanitizer.js';
import {
  DIAGNOSTICS_SCOPE,
  evaluateGenerationFinality,
  getLatestPersistenceDiagnostics,
  getRecentPersistenceDiagnostics,
  measureUtf8PayloadBytes,
  normalizeOperationType,
  recordPersistenceDiagnostics,
  selectValidatedSupersededIds,
  type PersistenceOperationType,
  type SyncOutcome,
} from '../../shared/persistenceDiagnostics.js';
import {
  classifyServerSyncDiagnostic,
  classifyServerTxFailureDiagnostic,
  classifySyncDomain,
  formatSyncDiagnosticLogLine,
  sanitizeSyncDiagnosticEvent,
  type SyncDiagnosticInput,
  type SyncDiagnosticTxPhase,
} from '../../shared/syncDiagnostics.js';
import { appendSystemLog } from '../logInterceptor.js';

// R7.1-03: Process-local random salt for opaque per-account diagnostics scoping.
// Raw userId is NEVER used as a bucket key or returned from diagnostics endpoints.
const diagHmacSalt = crypto.randomBytes(32);

// PREF-01A.5-F03: Ephemeral process-local tag for correlating warm/cold serverless instances
// strictly in ADMIN server logs. NEVER stored in DB or returned in HTTP response payloads.
const serverProcessInstanceTag = `proc-${crypto.randomBytes(3).toString('hex')}`;

function emitServerSyncLog(input: Omit<SyncDiagnosticInput, 'source' | 'instanceTag'>): void {
  try {
    const evt = sanitizeSyncDiagnosticEvent(
      { ...input, source: 'server_controller', instanceTag: serverProcessInstanceTag },
      0,
    );
    if (evt) {
      appendSystemLog('SYNC_SERVER', formatSyncDiagnosticLogLine(evt));
    }
  } catch {
    // Purely observational: never affect HTTP responses or persistence.
  }
}

function deriveServerDiagScope(userId: string): string {
  return `acct_${crypto.createHmac('sha256', diagHmacSalt).update(userId).digest('hex').slice(0, 24)}`;
}

export const router = express.Router();

export const USER_STATE_ROUTE = '/api/user/state';
export const USER_KEYS_ROUTE = '/api/user/keys';
export const USER_SESSIONS_ROUTE = '/api/user/sessions';

/**
 * Shared router mounting helper used by production verification and integration tests
 * so test mounts never drift from the real `/api` application prefix (R2-01).
 */
export function mountUserController(app: express.Express): void {
  app.use('/api', router);
}

// Best-effort monotonic client revision tracker per user to ignore delayed out-of-order PUTs.
// LIMITATION (R56.2 / R2-06): Process-local until the additive `users.state_revision` column migration
// (documented in docs/engineering/BATCH_A_CORRECTIONS_R1.md / R2.md) is approved and executed.
// On real PostgreSQL, the `FOR NO KEY UPDATE` row lock on `users` below serializes concurrent
// state writes within the database transaction without blocking concurrent `api_keys` FK checks (`FOR KEY SHARE`).
const userStateRevisions = new Map<string, number>();

export function _resetUserStateRevisionsForTest(): void {
  userStateRevisions.clear();
}

export function _getUserStateRevisionForTest(userId: string): number {
  return userStateRevisions.get(userId) || 0;
}

const VALID_CREDENTIAL_PROVIDERS = new Set([
  'google',
  'openai',
  'anthropic',
  'xai',
  'groq',
  'nvidia',
  'openrouter',
  'together',
  'cerebras',
  'deepseek',
  'perplexity',
  'mistral',
  'ollama',
  'huggingface',
  'github',
  'custom',
]);

function makeCorrelationId(req: express.Request): string {
  const incoming = req.headers['x-correlation-id'];
  if (typeof incoming === 'string' && /^[a-zA-Z0-9._-]{4,64}$/.test(incoming.trim())) {
    return incoming.trim();
  }
  return `corr-${crypto.randomBytes(6).toString('hex')}`;
}

function sendSanitizedError(
  res: express.Response,
  status: number,
  code: string,
  message: string,
  correlationId: string,
) {
  return res.status(status).json({
    success: false,
    code,
    correlationId,
    error: sanitizePublicErrorMessage(message, 'Request could not be completed.'),
  });
}

function toSafeMaskedKeyDto(row: {
  id: string;
  name: string;
  key: string;
  provider: string;
  baseUrl?: string | null;
  models?: string[] | null;
  createdAt?: Date | string | null;
}) {
  const decrypted = row.key ? decryptKey(row.key) : '';
  const source = decrypted || '';
  const masked = source ? maskApiKey(source) : '••••••••••••';
  const lastFour = source ? extractKeyLastFour(source) : '';
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    baseUrl: row.baseUrl ?? undefined,
    models: Array.isArray(row.models) ? row.models : [],
    key: masked,
    maskedKey: masked,
    lastFour,
    hasKey: Boolean(row.key && row.key.trim().length > 0),
    createdAt: row.createdAt ? new Date(row.createdAt).getTime() : undefined,
  };
}

async function requireAuthenticatedUser(
  req: express.Request,
  res: express.Response,
  correlationId: string,
): Promise<string | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    sendSanitizedError(res, 401, 'AUTH_REQUIRED', 'Authentication required.', correlationId);
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    sendSanitizedError(res, 401, 'AUTH_REQUIRED', 'Authentication required.', correlationId);
    return null;
  }
  const { payload } = await verifyControllerJwt(token);
  if (!payload || typeof payload.id !== 'string' || !payload.id.trim()) {
    sendSanitizedError(res, 401, 'INVALID_TOKEN', 'Your session has expired. Please sign in again.', correlationId);
    return null;
  }
  return payload.id;
}

function normalizeProvider(raw: unknown): string {
  const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return VALID_CREDENTIAL_PROVIDERS.has(normalized) ? normalized : 'custom';
}

function sanitizeModelsList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return Array.from(
    new Set(
      raw
        .filter((m): m is string => typeof m === 'string')
        .map((m) => m.trim())
        .filter((m) => m.length > 0 && m.length <= 200),
    ),
  ).slice(0, 500);
}

interface IncomingMessagePayload {
  id?: string;
  role?: string;
  content?: string;
  modelName?: string;
  modelUsed?: string;
  imageUrl?: string | null;
  videoUrl?: string | null;
  attachments?: unknown;
  rating?: number | null;
  interactionType?: string;
  messageRole?: string;
  messageKind?: string;
  responseCode?: string;
  surface?: string;
  executionId?: string | null;
  planId?: string | null;
  toolCallId?: string | null;
  parentMessageId?: string | null;
  createdAt?: string | number | Date;
  editHistory?: MessageEditEntry[] | null;
  activeVersionIndex?: number | null;
  stopped?: boolean | null;
  stoppedReason?: StoppedReason | null;
  error?: string | null;
  errorStatus?: number | null;
  thoughtDurationSeconds?: number | null;
  isFallback?: boolean | null;
  generationId?: string | null;
  generationPhase?: GenerationPhase | null;
  clearMetaFields?: string[];
}

class CrossSessionMessageConflictError extends Error {
  public readonly messageId: string;
  constructor(messageId: string) {
    super(`Message ID '${messageId}' already belongs to another session.`);
    this.name = 'CrossSessionMessageConflictError';
    this.messageId = messageId;
  }
}

class CredentialConflictError extends Error {
  constructor() {
    super('Credential identifier is unavailable.');
    this.name = 'CredentialConflictError';
  }
}

function isJwtAuthError(err: unknown): boolean {
  const name = (err as { name?: string })?.name || '';
  const code = (err as { code?: string })?.code || '';
  return (
    name === 'JWTExpired' ||
    name === 'JWSInvalid' ||
    name === 'JWSSignatureVerificationFailed' ||
    name === 'JWTClaimValidationFailed' ||
    code.startsWith('ERR_JWT') ||
    code.startsWith('ERR_JWS')
  );
}

export function extractPgErrorCode(err: unknown): string {
  const direct = (err as { code?: unknown })?.code;
  if (typeof direct === 'string' && direct) return direct;
  const cause = (err as { cause?: { code?: unknown; errors?: Array<{ code?: unknown }> } })?.cause;
  if (typeof cause?.code === 'string' && cause.code) return cause.code;
  const nestedErrors = (err as { errors?: Array<{ code?: unknown }> })?.errors;
  if (Array.isArray(nestedErrors)) {
    const found = nestedErrors.find((e) => typeof e?.code === 'string' && e.code);
    if (found && typeof found.code === 'string') return found.code;
  }
  if (Array.isArray(cause?.errors)) {
    const found = cause.errors.find((e) => typeof e?.code === 'string' && e.code);
    if (found && typeof found.code === 'string') return found.code;
  }
  return '';
}

export function classifyDbError(err: unknown): { status: number; code: string; message: string } | null {
  const pgCode = extractPgErrorCode(err);
  const cause = (err as { cause?: { message?: unknown; errors?: Array<{ message?: unknown }> } })?.cause;
  const messageParts = [
    String((err as { message?: unknown })?.message || ''),
    String(cause?.message || ''),
    ...(Array.isArray((err as { errors?: Array<{ message?: unknown }> })?.errors)
      ? (err as { errors: Array<{ message?: unknown }> }).errors.map((e) => String(e?.message || ''))
      : []),
    ...(Array.isArray(cause?.errors) ? cause.errors.map((e) => String(e?.message || '')) : []),
  ];
  const rawMessage = messageParts.join(' ').toLowerCase();

  if (
    pgCode === '55P03' || // lock_not_available / lock_timeout
    rawMessage.includes('lock timeout') ||
    rawMessage.includes('canceling statement due to lock timeout')
  ) {
    return {
      status: 503,
      code: 'DB_LOCK_TIMEOUT',
      message: 'Database lock timed out while processing the request. Please try again.',
    };
  }

  if (
    pgCode === '57014' || // query_canceled / statement_timeout
    rawMessage.includes('query read timeout') ||
    rawMessage.includes('statement timeout')
  ) {
    return {
      status: 503,
      code: 'DB_TIMEOUT',
      message: 'Database timed out while processing the request. Please try again.',
    };
  }

  if (
    pgCode === 'ETIMEDOUT' ||
    rawMessage.includes('connection timeout') ||
    rawMessage.includes('timeout exceeded when trying to connect')
  ) {
    return {
      status: 503,
      code: 'DB_CONNECTION_TIMEOUT',
      message: 'Timed out connecting to the database. Please try again.',
    };
  }

  if (
    pgCode === 'ECONNREFUSED' ||
    pgCode === 'ENOTFOUND' ||
    pgCode === 'ECONNRESET' ||
    pgCode === '53300' || // too_many_connections
    pgCode === '08000' ||
    pgCode === '08001' ||
    pgCode === '08006' ||
    rawMessage.includes('connection terminated')
  ) {
    return {
      status: 503,
      code: 'DB_UNAVAILABLE',
      message: 'Database is temporarily unavailable. Please try again.',
    };
  }

  if (pgCode === '23503') {
    return {
      status: 401,
      code: 'ACCOUNT_NOT_FOUND',
      message: 'Your session account could not be found. Please sign in again.',
    };
  }

  return null;
}

function nowPerfMs(): number {
  return Number(process.hrtime.bigint() / 1_000_000n);
}

function elapsedPerfMs(startedAt: number): number {
  return Math.max(0, nowPerfMs() - startedAt);
}

function stableJsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null && b == null) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function areStringArraysEqual(a: unknown, b: unknown): boolean {
  const arrA = Array.isArray(a) ? a : [];
  const arrB = Array.isArray(b) ? b : [];
  if (arrA.length !== arrB.length) return false;
  for (let i = 0; i < arrA.length; i++) {
    if (arrA[i] !== arrB[i]) return false;
  }
  return true;
}

export interface ComparableMessageRow {
  id: string;
  sessionId: string;
  role: string;
  content: string;
  modelUsed?: string | null;
  imageUrl?: string | null;
  videoUrl?: string | null;
  attachments?: unknown;
  rating?: number | null;
  interactionType?: string | null;
  messageRole?: string | null;
  messageKind?: string | null;
  responseCode?: string | null;
  surface?: string | null;
  executionId?: string | null;
  planId?: string | null;
  toolCallId?: string | null;
  parentMessageId?: string | null;
  createdAt: Date | string | number;
}

function toTimestampMs(value: Date | string | number | null | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function isPersistedMessageRowEqual(
  existing: ComparableMessageRow,
  candidate: ComparableMessageRow,
): boolean {
  return (
    existing.id === candidate.id &&
    existing.sessionId === candidate.sessionId &&
    existing.role === candidate.role &&
    existing.content === candidate.content &&
    (existing.modelUsed ?? null) === (candidate.modelUsed ?? null) &&
    (existing.imageUrl ?? null) === (candidate.imageUrl ?? null) &&
    (existing.videoUrl ?? null) === (candidate.videoUrl ?? null) &&
    (existing.rating ?? 0) === (candidate.rating ?? 0) &&
    (existing.interactionType ?? 'UNKNOWN') === (candidate.interactionType ?? 'UNKNOWN') &&
    (existing.messageRole ?? 'UNKNOWN') === (candidate.messageRole ?? 'UNKNOWN') &&
    (existing.messageKind ?? 'UNKNOWN') === (candidate.messageKind ?? 'UNKNOWN') &&
    (existing.responseCode ?? 'UNKNOWN') === (candidate.responseCode ?? 'UNKNOWN') &&
    (existing.surface ?? 'UNKNOWN') === (candidate.surface ?? 'UNKNOWN') &&
    (existing.executionId ?? null) === (candidate.executionId ?? null) &&
    (existing.planId ?? null) === (candidate.planId ?? null) &&
    (existing.toolCallId ?? null) === (candidate.toolCallId ?? null) &&
    (existing.parentMessageId ?? null) === (candidate.parentMessageId ?? null) &&
    toTimestampMs(existing.createdAt) === toTimestampMs(candidate.createdAt) &&
    stableJsonEqual(existing.attachments ?? [], candidate.attachments ?? [])
  );
}

export function diffChangedMessageRows<T extends ComparableMessageRow>(
  existingById: Map<string, ComparableMessageRow>,
  candidates: T[],
): T[] {
  const changed: T[] = [];
  for (const candidate of candidates) {
    const existing = existingById.get(candidate.id);
    if (!existing || !isPersistedMessageRowEqual(existing, candidate)) {
      changed.push(candidate);
    }
  }
  return changed;
}

function sanitizePreferencesPatch(raw: unknown): Partial<typeof userPreferences.$inferInsert> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const input = raw as Record<string, unknown>;
  const patch: Partial<typeof userPreferences.$inferInsert> = {};
  if (typeof input.theme === 'string') patch.theme = input.theme;
  if (typeof input.currentModel === 'string') {
    patch.currentModel = input.currentModel;
  } else if (input.currentModel === null) {
    patch.currentModel = null;
  }
  if (typeof input.activeKeyId === 'string') {
    patch.activeKeyId = input.activeKeyId;
  } else if (input.activeKeyId === null) {
    patch.activeKeyId = null;
  }
  if (typeof input.showSkillSuggestions === 'boolean') {
    patch.showSkillSuggestions = input.showSkillSuggestions;
  }
  if (Array.isArray(input.enabledModels)) {
    patch.enabledModels = input.enabledModels.filter((m): m is string => typeof m === 'string');
  } else if (input.enabledModels === null) {
    patch.enabledModels = null;
  }
  return patch;
}

type UserPreferencesPatch = Partial<typeof userPreferences.$inferInsert>;
type MutableUserPreferenceKey = 'theme' | 'currentModel' | 'activeKeyId' | 'showSkillSuggestions' | 'enabledModels';

function buildUserPreferencesConflictUpdate(
  prefKeys: Array<keyof UserPreferencesPatch>,
): {
  set: Partial<Record<MutableUserPreferenceKey, ReturnType<typeof sql>>>;
  setWhere: ReturnType<typeof sql> | null;
} {
  const set: Partial<Record<MutableUserPreferenceKey, ReturnType<typeof sql>>> = {};
  const distinctChecks: Array<ReturnType<typeof sql>> = [];

  for (const key of prefKeys) {
    if (key === 'theme') {
      set.theme = sql`excluded.theme`;
      distinctChecks.push(sql`${userPreferences.theme} IS DISTINCT FROM excluded.theme`);
    } else if (key === 'currentModel') {
      set.currentModel = sql`excluded.current_model`;
      distinctChecks.push(sql`${userPreferences.currentModel} IS DISTINCT FROM excluded.current_model`);
    } else if (key === 'activeKeyId') {
      set.activeKeyId = sql`excluded.active_key_id`;
      distinctChecks.push(sql`${userPreferences.activeKeyId} IS DISTINCT FROM excluded.active_key_id`);
    } else if (key === 'showSkillSuggestions') {
      set.showSkillSuggestions = sql`excluded.show_skill_suggestions`;
      distinctChecks.push(sql`${userPreferences.showSkillSuggestions} IS DISTINCT FROM excluded.show_skill_suggestions`);
    } else if (key === 'enabledModels') {
      set.enabledModels = sql`excluded.enabled_models`;
      distinctChecks.push(sql`${userPreferences.enabledModels} IS DISTINCT FROM excluded.enabled_models`);
    }
  }

  return {
    set,
    setWhere: distinctChecks.length > 0 ? sql.join(distinctChecks, sql` OR `) : null,
  };
}

function toSafeDate(value: unknown, fallbackMs: number): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const ms = new Date(value).getTime();
    if (Number.isFinite(ms)) return new Date(ms);
  }
  return new Date(fallbackMs);
}

function logSanitizedControllerError(
  routeLabel: string,
  correlationId: string,
  err: unknown,
  dbErrorCode?: string,
): void {
  const e = err as { name?: unknown; code?: unknown; cause?: { name?: unknown; code?: unknown } } | null;
  console.error(`[UserController] ${routeLabel} failed`, {
    correlationId,
    name: typeof e?.name === 'string' ? e.name : 'Error',
    code: typeof e?.code === 'string' ? e.code : undefined,
    pgCode: extractPgErrorCode(err) || undefined,
    ...(typeof e?.cause?.name === 'string' ? { causeName: e.cause.name } : {}),
    ...(typeof e?.cause?.code === 'string' ? { causeCode: e.cause.code } : {}),
    ...(dbErrorCode ? { dbErrorCode } : {}),
  });
}

async function applyTransactionTimeouts(
  tx: any,
  lockTimeoutMs = 3000,
  statementTimeoutMs = 8000,
): Promise<void> {
  const lockSql = `${Math.max(500, Math.min(10000, Math.floor(lockTimeoutMs)))}ms`;
  const stmtSql = `${Math.max(1000, Math.min(20000, Math.floor(statementTimeoutMs)))}ms`;
  await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${lockSql}'`));
  await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${stmtSql}'`));
}

router.get('/user/state', async (req, res) => {
  const correlationId = makeCorrelationId(req);
  try {
    const userId = await requireAuthenticatedUser(req, res, correlationId);
    if (!userId) return;

    const { userPrefs, userKeys, userSkills, formattedSessions } = await txWithUser(userId, async (tx) => {
      await applyTransactionTimeouts(tx, 4000, 10000);
      const [prefs] = await tx.select().from(userPreferences).where(eq(userPreferences.userId, userId));
      const keys = await tx.select().from(apiKeys).where(eq(apiKeys.userId, userId));
      const skills = await tx.select().from(customSkills).where(eq(customSkills.userId, userId));

      // Fetch sessions and messages
      const sessionsList = await tx.select().from(sessions).where(eq(sessions.userId, userId));
      const ids = sessionsList.map((s) => s.id);
      const messagesList = ids.length > 0
        ? await tx.select().from(messages).where(inArray(messages.sessionId, ids))
        : [];

      const formatted = sessionsList.map((s) => ({
        ...s,
        updatedAt: s.updatedAt ? new Date(s.updatedAt).getTime() : Date.now(),
        createdAt: s.createdAt ? new Date(s.createdAt).getTime() : Date.now(),
        messages: sortMessagesDeterministically(
          messagesList
            .filter((m) => m.sessionId === s.id)
            .map((m) => {
              // NOTE (R56.3): decodeMessageMetaFromAttachments strips legacy raw `thinkingContent`
              // and unknown fields so private reasoning is never re-exported.
              const meta = decodeMessageMetaFromAttachments(m.attachments);
              return {
                id: m.id,
                role: m.role,
                content: m.content,
                modelName: m.modelUsed,
                imageUrl: m.imageUrl,
                videoUrl: m.videoUrl,
                attachments: stripInternalMetaAttachments(m.attachments),
                rating: m.rating,
                interactionType: m.interactionType || 'UNKNOWN',
                messageRole: m.messageRole || (m.role === 'model' ? 'ASSISTANT' : m.role === 'user' ? 'USER' : 'UNKNOWN'),
                messageKind: m.messageKind || 'UNKNOWN',
                responseCode: m.responseCode || 'UNKNOWN',
                surface: m.surface || 'UNKNOWN',
                executionId: m.executionId,
                planId: m.planId,
                toolCallId: m.toolCallId,
                parentMessageId: m.parentMessageId,
                createdAt: new Date(m.createdAt).getTime(),
                ...(meta.editHistory ? { editHistory: meta.editHistory } : {}),
                ...(typeof meta.activeVersionIndex === 'number' ? { activeVersionIndex: meta.activeVersionIndex } : {}),
                ...(meta.stopped === true ? { stopped: true } : {}),
                ...(meta.stoppedReason ? { stoppedReason: meta.stoppedReason } : {}),
                ...(meta.error ? { error: meta.error } : {}),
                ...(typeof meta.errorStatus === 'number' ? { errorStatus: meta.errorStatus } : {}),
                ...(typeof meta.thoughtDurationSeconds === 'number' ? { thoughtDurationSeconds: meta.thoughtDurationSeconds } : {}),
                ...(meta.isFallback === true ? { isFallback: true } : {}),
                ...(meta.generationId ? { generationId: meta.generationId } : {}),
                ...(meta.generationPhase ? { generationPhase: meta.generationPhase } : {}),
              };
            }),
        ),
      })).sort((a, b) => b.updatedAt - a.updatedAt);

      return { userPrefs: prefs, userKeys: keys, userSkills: skills, formattedSessions: formatted };
    });

    const stateReadRev = userStateRevisions.get(userId) || 0;
    emitServerSyncLog({
      event: 'SYNC_SERVER_STATE_READ',
      correlationId,
      serverRevAfter: stateReadRev,
      httpStatus: 200,
    });
    // R2-12: NEVER return decrypted API key plaintext or ciphertext on state hydration.
    res.json({
      preferences: userPrefs,
      apiKeys: userKeys.map(toSafeMaskedKeyDto),
      customSkills: userSkills,
      sessions: formattedSessions,
      revision: stateReadRev,
    });
  } catch (e: any) {
    if (isJwtAuthError(e)) {
      return sendSanitizedError(res, 401, 'INVALID_TOKEN', 'Your session has expired. Please sign in again.', correlationId);
    }
    if (isAuthConfigError(e)) {
      return sendSanitizedError(res, 503, 'AUTH_CONFIG_UNAVAILABLE', e.message, correlationId);
    }
    const dbErr = classifyDbError(e);
    logSanitizedControllerError('GET /user/state', correlationId, e);
    if (dbErr) {
      return sendSanitizedError(res, dbErr.status, dbErr.code, dbErr.message, correlationId);
    }
    return sendSanitizedError(res, 500, 'STATE_READ_FAILED', 'Unable to load account state.', correlationId);
  }
});

// ============================================================================
// Dedicated Credential Mutation Endpoints (R2-11.3 / R2-11.4 / R2-12)
// Decouples API key registration from full user-state/session replacement queues.
// ============================================================================

router.get('/user/keys', async (req, res) => {
  const correlationId = makeCorrelationId(req);
  try {
    const userId = await requireAuthenticatedUser(req, res, correlationId);
    if (!userId) return;

    const result = await txWithUser(userId, async (tx) => {
      await applyTransactionTimeouts(tx, 3000, 8000);
      const rows = await tx.select().from(apiKeys).where(eq(apiKeys.userId, userId));
      const [prefs] = await tx.select({ activeKeyId: userPreferences.activeKeyId })
        .from(userPreferences)
        .where(eq(userPreferences.userId, userId));
      return { rows, activeKeyId: prefs?.activeKeyId || '' };
    });

    return res.json({
      success: true,
      keys: result.rows.map(toSafeMaskedKeyDto),
      activeKeyId: result.activeKeyId,
    });
  } catch (e: any) {
    if (isJwtAuthError(e)) {
      return sendSanitizedError(res, 401, 'INVALID_TOKEN', 'Your session has expired. Please sign in again.', correlationId);
    }
    if (isAuthConfigError(e)) {
      return sendSanitizedError(res, 503, 'AUTH_CONFIG_UNAVAILABLE', e.message, correlationId);
    }
    const dbErr = classifyDbError(e);
    logSanitizedControllerError('GET /user/keys', correlationId, e);
    if (dbErr) {
      return sendSanitizedError(res, dbErr.status, dbErr.code, dbErr.message, correlationId);
    }
    return sendSanitizedError(res, 500, 'KEYS_READ_FAILED', 'Credential storage is temporarily unavailable.', correlationId);
  }
});

router.post('/user/keys', async (req, res) => {
  const correlationId = makeCorrelationId(req);
  const reqStartedAt = nowPerfMs();
  let authMs = 0;
  let encryptMs = 0;
  let txConnectMs = 0;
  let insertMs = 0;
  let activateMs = 0;
  let commitMs = 0;
  try {
    const authStartedAt = nowPerfMs();
    const userId = await requireAuthenticatedUser(req, res, correlationId);
    authMs = elapsedPerfMs(authStartedAt);
    if (!userId) return;

    const body = req.body || {};
    const rawKey = typeof body.key === 'string' ? body.key.trim() : '';
    const rawName = typeof body.name === 'string' ? body.name.trim() : '';
    const rawProvider = body.provider;
    const rawBaseUrl = typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : null;
    const rawModels = sanitizeModelsList(body.models) || [];
    const setActive = body.setActive === true;

    const idempotencyHeader = typeof req.headers['idempotency-key'] === 'string'
      ? req.headers['idempotency-key'].trim()
      : '';
    const rawId = typeof body.id === 'string' && body.id.trim()
      ? body.id.trim()
      : (typeof body.operationId === 'string' && body.operationId.trim()
          ? body.operationId.trim()
          : (idempotencyHeader || `key-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`));

    if (!/^[a-zA-Z0-9._:-]{3,200}$/.test(rawId)) {
      return sendSanitizedError(res, 400, 'INVALID_KEY_ID', 'Invalid credential identifier.', correlationId);
    }
    if (!rawKey || isMaskedApiKey(rawKey)) {
      return sendSanitizedError(res, 400, 'INVALID_KEY_VALUE', 'Please enter a valid API key.', correlationId);
    }
    if (rawKey.length > 512) {
      return sendSanitizedError(res, 400, 'INVALID_KEY_VALUE', 'API key exceeds maximum allowed length.', correlationId);
    }

    const provider = normalizeProvider(rawProvider);
    const name = (rawName || `${provider.toUpperCase()} Key`).slice(0, 200);

    // Fail closed if dedicated encryption configuration is missing or insecure (never JWT_SECRET or plaintext).
    const encryptStartedAt = nowPerfMs();
    let encryptedValue: string;
    try {
      encryptedValue = encryptKey(rawKey);
    } catch (encErr) {
      encryptMs = elapsedPerfMs(encryptStartedAt);
      if (encErr instanceof CredentialDecryptionError) {
        return sendSanitizedError(
          res,
          503,
          'ENCRYPTION_UNAVAILABLE',
          'Credential storage encryption is temporarily unavailable.',
          correlationId,
        );
      }
      throw encErr;
    }
    encryptMs = elapsedPerfMs(encryptStartedAt);

    // Stage 1: Short bounded transaction that commits ONLY the api_keys insert.
    // Activating user_preferences happens in a separate post-commit transaction (R3-01 / LOCK06)
    // so contention on user_preferences can never roll back a saved credential.
    const txStartedAt = nowPerfMs();
    let commitStartedAt = txStartedAt;
    const savedResult = await db.transaction(async (tx) => {
      txConnectMs = elapsedPerfMs(txStartedAt);
      await applyTransactionTimeouts(tx, 3000, 8000);
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);

      const insertStartedAt = nowPerfMs();
      const insertedRows = await tx
        .insert(apiKeys)
        .values({
          id: rawId,
          userId,
          name,
          key: encryptedValue,
          provider,
          baseUrl: rawBaseUrl,
          models: rawModels,
        })
        .onConflictDoNothing({ target: apiKeys.id })
        .returning();

      let targetRow = insertedRows[0];
      let alreadyExists = false;

      if (!targetRow) {
        const existingRows = await tx
          .select()
          .from(apiKeys)
          .where(eq(apiKeys.id, rawId));
        if (existingRows.length === 0) {
          throw new Error('Failed to persist credential record.');
        }
        const existing = existingRows[0];
        if (existing.userId !== userId) {
          throw new CredentialConflictError();
        }
        targetRow = existing;
        alreadyExists = true;
      }

      insertMs = elapsedPerfMs(insertStartedAt);
      commitStartedAt = nowPerfMs();
      return { row: targetRow, alreadyExists };
    });
    commitMs = elapsedPerfMs(commitStartedAt);

    // Stage 2: Optional post-commit activation in a short separate bounded transaction.
    let activationSucceeded = true;
    let activationWarning: string | undefined;
    if (setActive && savedResult.row) {
      const activateStartedAt = nowPerfMs();
      try {
        await db.transaction(async (tx) => {
          await applyTransactionTimeouts(tx, 1500, 3000);
          await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
          await tx
            .insert(userPreferences)
            .values({ userId, activeKeyId: savedResult.row.id })
            .onConflictDoUpdate({
              target: userPreferences.userId,
              set: { activeKeyId: savedResult.row.id, updatedAt: new Date() },
            });
        });
      } catch (actErr) {
        activationSucceeded = false;
        activationWarning = 'Key was saved, but setting it as active timed out. Select it manually or refresh.';
        console.warn('[UserController] POST /user/keys activation skipped', {
          correlationId,
          pgCode: extractPgErrorCode(actErr) || undefined,
          activateMs: elapsedPerfMs(activateStartedAt),
        });
      }
      activateMs = elapsedPerfMs(activateStartedAt);
    }

    const totalMs = elapsedPerfMs(reqStartedAt);
    const timingsMs = {
      authMs,
      encryptMs,
      txConnectMs,
      insertMs,
      activateMs,
      commitMs,
      totalMs,
    };
    const status = savedResult.alreadyExists ? 200 : 201;
    console.info('[UserController] POST /user/keys timing', {
      correlationId,
      status,
      alreadyExists: savedResult.alreadyExists,
      activationSucceeded: setActive ? activationSucceeded : undefined,
      timingsMs,
    });

    const safeKey = toSafeMaskedKeyDto(savedResult.row);
    return res.status(status).json({
      success: true,
      alreadyExists: savedResult.alreadyExists,
      key: safeKey,
      activeKeyId: setActive && activationSucceeded ? safeKey.id : undefined,
      ...(setActive
        ? {
            activationSucceeded,
            ...(activationWarning ? { activationWarning } : {}),
          }
        : {}),
      correlationId,
      timingsMs,
    });
  } catch (e: any) {
    if (e instanceof CredentialConflictError) {
      return sendSanitizedError(res, 409, 'KEY_ID_CONFLICT', 'Credential identifier is unavailable.', correlationId);
    }
    if (isJwtAuthError(e)) {
      return sendSanitizedError(res, 401, 'INVALID_TOKEN', 'Your session has expired. Please sign in again.', correlationId);
    }
    if (isAuthConfigError(e)) {
      return sendSanitizedError(res, 503, 'AUTH_CONFIG_UNAVAILABLE', e.message, correlationId);
    }
    const dbErr = classifyDbError(e);
    logSanitizedControllerError('POST /user/keys', correlationId, e);
    if (dbErr) {
      return sendSanitizedError(res, dbErr.status, dbErr.code, dbErr.message, correlationId);
    }
    return sendSanitizedError(res, 500, 'KEY_SAVE_FAILED', 'Credential storage is temporarily unavailable.', correlationId);
  }
});

router.patch('/user/keys/:id', async (req, res) => {
  const correlationId = makeCorrelationId(req);
  try {
    const userId = await requireAuthenticatedUser(req, res, correlationId);
    if (!userId) return;

    const targetId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!targetId) {
      return sendSanitizedError(res, 400, 'INVALID_KEY_ID', 'Credential identifier is required.', correlationId);
    }

    const body = req.body || {};
    const updates: Partial<typeof apiKeys.$inferInsert> = {};

    if (Object.prototype.hasOwnProperty.call(body, 'name') && typeof body.name === 'string' && body.name.trim()) {
      updates.name = body.name.trim().slice(0, 200);
    }
    if (Object.prototype.hasOwnProperty.call(body, 'baseUrl')) {
      updates.baseUrl = typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : null;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'models')) {
      const sanitized = sanitizeModelsList(body.models);
      if (sanitized !== undefined) {
        updates.models = sanitized;
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'key') && typeof body.key === 'string' && body.key.trim() && !isMaskedApiKey(body.key)) {
      try {
        updates.key = encryptKey(body.key.trim());
      } catch (encErr) {
        if (encErr instanceof CredentialDecryptionError) {
          return sendSanitizedError(
            res,
            503,
            'ENCRYPTION_UNAVAILABLE',
            'Credential storage encryption is temporarily unavailable.',
            correlationId,
          );
        }
        throw encErr;
      }
    }

    const updated = await db.transaction(async (tx) => {
      await applyTransactionTimeouts(tx, 3000, 8000);
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
      const [existing] = await tx
        .select()
        .from(apiKeys)
        .where(and(eq(apiKeys.id, targetId), eq(apiKeys.userId, userId)));
      if (!existing) return null;

      if (Object.keys(updates).length === 0) {
        return existing;
      }
      const [row] = await tx
        .update(apiKeys)
        .set(updates)
        .where(and(eq(apiKeys.id, targetId), eq(apiKeys.userId, userId)))
        .returning();
      return row;
    });

    if (!updated) {
      return sendSanitizedError(res, 404, 'KEY_NOT_FOUND', 'API key not found.', correlationId);
    }

    return res.json({
      success: true,
      key: toSafeMaskedKeyDto(updated),
      correlationId,
    });
  } catch (e: any) {
    if (isJwtAuthError(e)) {
      return sendSanitizedError(res, 401, 'INVALID_TOKEN', 'Your session has expired. Please sign in again.', correlationId);
    }
    if (isAuthConfigError(e)) {
      return sendSanitizedError(res, 503, 'AUTH_CONFIG_UNAVAILABLE', e.message, correlationId);
    }
    const dbErr = classifyDbError(e);
    logSanitizedControllerError('PATCH /user/keys/:id', correlationId, e);
    if (dbErr) {
      return sendSanitizedError(res, dbErr.status, dbErr.code, dbErr.message, correlationId);
    }
    return sendSanitizedError(res, 500, 'KEY_UPDATE_FAILED', 'Credential storage is temporarily unavailable.', correlationId);
  }
});

router.delete('/user/keys/:id', async (req, res) => {
  const correlationId = makeCorrelationId(req);
  try {
    const userId = await requireAuthenticatedUser(req, res, correlationId);
    if (!userId) return;

    const targetId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!targetId) {
      return sendSanitizedError(res, 400, 'INVALID_KEY_ID', 'Credential identifier is required.', correlationId);
    }

    const deletedRows = await db.transaction(async (tx) => {
      await applyTransactionTimeouts(tx, 3000, 8000);
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
      return await tx
        .delete(apiKeys)
        .where(and(eq(apiKeys.id, targetId), eq(apiKeys.userId, userId)))
        .returning({ id: apiKeys.id });
    });

    if (deletedRows.length === 0) {
      return sendSanitizedError(res, 404, 'KEY_NOT_FOUND', 'API key not found.', correlationId);
    }

    return res.json({
      success: true,
      deletedId: targetId,
      correlationId,
    });
  } catch (e: any) {
    if (isJwtAuthError(e)) {
      return sendSanitizedError(res, 401, 'INVALID_TOKEN', 'Your session has expired. Please sign in again.', correlationId);
    }
    if (isAuthConfigError(e)) {
      return sendSanitizedError(res, 503, 'AUTH_CONFIG_UNAVAILABLE', e.message, correlationId);
    }
    const dbErr = classifyDbError(e);
    logSanitizedControllerError('DELETE /user/keys/:id', correlationId, e);
    if (dbErr) {
      return sendSanitizedError(res, dbErr.status, dbErr.code, dbErr.message, correlationId);
    }
    return sendSanitizedError(res, 500, 'KEY_DELETE_FAILED', 'Credential storage is temporarily unavailable.', correlationId);
  }
});

// Dedicated explicit session delete endpoint (R3-06 / DB13).
router.delete('/user/sessions/:id', async (req, res) => {
  const correlationId = makeCorrelationId(req);
  try {
    const userId = await requireAuthenticatedUser(req, res, correlationId);
    if (!userId) return;

    const targetId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!targetId) {
      return sendSanitizedError(res, 400, 'INVALID_SESSION_ID', 'Session identifier is required.', correlationId);
    }

    const deletedRows = await db.transaction(async (tx) => {
      await applyTransactionTimeouts(tx, 3000, 8000);
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
      return await tx
        .delete(sessions)
        .where(and(eq(sessions.id, targetId), eq(sessions.userId, userId)))
        .returning({ id: sessions.id });
    });

    if (deletedRows.length === 0) {
      return sendSanitizedError(res, 404, 'SESSION_NOT_FOUND', 'Session not found.', correlationId);
    }

    return res.json({
      success: true,
      deletedId: targetId,
      correlationId,
    });
  } catch (e: any) {
    if (isJwtAuthError(e)) {
      return sendSanitizedError(res, 401, 'INVALID_TOKEN', 'Your session has expired. Please sign in again.', correlationId);
    }
    if (isAuthConfigError(e)) {
      return sendSanitizedError(res, 503, 'AUTH_CONFIG_UNAVAILABLE', e.message, correlationId);
    }
    const dbErr = classifyDbError(e);
    logSanitizedControllerError('DELETE /user/sessions/:id', correlationId, e);
    if (dbErr) {
      return sendSanitizedError(res, dbErr.status, dbErr.code, dbErr.message, correlationId);
    }
    return sendSanitizedError(res, 500, 'SESSION_DELETE_FAILED', 'Unable to delete session.', correlationId);
  }
});

// R7-09 / R7.1-03: Privacy-safe, account-isolated persistence diagnostics endpoint.
// Strictly scoped to verified server JWT userId; ignores any client-supplied account identifiers.
router.get('/user/state/diagnostics', async (req, res) => {
  const correlationId = makeCorrelationId(req);
  try {
    const userId = await requireAuthenticatedUser(req, res, correlationId);
    if (!userId) return;
    const diagScope = deriveServerDiagScope(userId);
    return res.json({
      success: true,
      scope: DIAGNOSTICS_SCOPE,
      latest: getLatestPersistenceDiagnostics(diagScope),
      recent: getRecentPersistenceDiagnostics(diagScope),
      correlationId,
    });
  } catch (e: any) {
    if (isJwtAuthError(e)) {
      return sendSanitizedError(res, 401, 'INVALID_TOKEN', 'Your session has expired. Please sign in again.', correlationId);
    }
    if (isAuthConfigError(e)) {
      return sendSanitizedError(res, 503, 'AUTH_CONFIG_UNAVAILABLE', e.message, correlationId);
    }
    return sendSanitizedError(res, 500, 'DIAGNOSTICS_UNAVAILABLE', 'Diagnostics unavailable.', correlationId);
  }
});

router.put('/user/state', async (req, res) => {
  const requestStartedAt = nowPerfMs();
  const correlationId = makeCorrelationId(req);
  let diagOpType: PersistenceOperationType = 'unknown';
  let diagLockScope: 'none' | 'session_rows' | 'user_row' = 'user_row';
  let diagPayloadBytes = 0;
  let diagSubmittedMessages = 0;
  let diagIncomingSessionCount = 0;
  let diagScope: string | null = null;
  let diagTxPhase: SyncDiagnosticTxPhase = 'BEFORE_TRANSACTION';
  try {
    const userId = await requireAuthenticatedUser(req, res, correlationId);
    if (!userId) return;
    diagScope = deriveServerDiagScope(userId);

    const {
      preferences,
      apiKeys: newKeys,
      customSkills: newSkills,
      sessions: newSessions,
      clientRevision,
      partial,
      keepalive,
      fullSync,
      deletedSessionIds,
      authoritativeDelete,
      operationType: rawOperationType,
    } = req.body || {};

    diagPayloadBytes = measureUtf8PayloadBytes(req.body || {});
    const isKeepaliveWrite = keepalive === true;
    const isPartialWrite = partial === true || isKeepaliveWrite;
    const isExplicitFullSync = fullSync === true && !isPartialWrite;
    const isAuthoritativeDelete = !isKeepaliveWrite && (!isPartialWrite || authoritativeDelete === true);
    const explicitDeletedIds: string[] = Array.isArray(deletedSessionIds)
      ? deletedSessionIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];

    const parsedClientRevision =
      typeof clientRevision === 'number' && Number.isFinite(clientRevision) && clientRevision >= 0
        ? Math.floor(clientRevision)
        : null;

    // R3-04: Pre-normalize, deduplicate, and encrypt incoming plaintext secrets BEFORE opening DB transaction
    // so CPU/crypto work never holds PostgreSQL row locks.
    const preparedKeys: Array<{
      id: string;
      name?: string;
      encryptedNewSecret?: string;
      provider?: string;
      hasProvider: boolean;
      baseUrl?: string | null;
      hasBaseUrl: boolean;
      models?: string[];
    }> = [];
    if (newKeys && Array.isArray(newKeys) && !isPartialWrite) {
      const seenKeyIds = new Set<string>();
      for (const k of newKeys) {
        if (!k || typeof k.id !== 'string' || !k.id.trim()) continue;
        const id = k.id.trim();
        if (seenKeyIds.has(id)) continue;
        seenKeyIds.add(id);

        let encryptedNewSecret: string | undefined;
        if (typeof k.key === 'string' && k.key.trim() && !isMaskedApiKey(k.key)) {
          encryptedNewSecret = encryptKey(k.key.trim());
        }
        const hasProvider = Object.prototype.hasOwnProperty.call(k, 'provider') && k.provider !== undefined;
        const hasBaseUrl = Object.prototype.hasOwnProperty.call(k, 'baseUrl') && k.baseUrl !== undefined;
        preparedKeys.push({
          id,
          name: typeof k.name === 'string' && k.name.trim() ? k.name.trim().slice(0, 200) : undefined,
          encryptedNewSecret,
          provider: hasProvider ? normalizeProvider(k.provider) : undefined,
          hasProvider,
          baseUrl: hasBaseUrl ? (typeof k.baseUrl === 'string' && k.baseUrl.trim() ? k.baseUrl.trim() : null) : undefined,
          hasBaseUrl,
          models: sanitizeModelsList(k.models),
        });
      }
    }

    const preparedSkills = (newSkills && Array.isArray(newSkills) && !isKeepaliveWrite)
      ? newSkills
          .filter((s: any) => s && typeof s.id === 'string' && s.id.trim())
          .map((s: any) => ({
            id: s.id,
            userId,
            name: s.name,
            description: s.description,
            systemPrompt: s.systemPrompt,
            model: s.model || null,
            isCustom: true,
          }))
      : null;

    const uniqueSessionsMap = new Map<string, any>();
    if (newSessions && Array.isArray(newSessions)) {
      for (const s of newSessions) {
        if (s && s.id && typeof s.id === 'string') {
          uniqueSessionsMap.set(s.id, s);
          if (Array.isArray(s.messages)) {
            diagSubmittedMessages += s.messages.length;
          }
        }
      }
    }
    diagIncomingSessionCount = uniqueSessionsMap.size;

    const hasPrefsPayload = Boolean(preferences && typeof preferences === 'object' && !isKeepaliveWrite);
    const hasSkillsPayload = preparedSkills !== null && !isKeepaliveWrite;
    const hasKeysPayload = preparedKeys.length > 0 && !isPartialWrite;
    const hasDeletesPayload = explicitDeletedIds.length > 0 && isAuthoritativeDelete;

    // R7-01: Narrow lock scope for single/multi-session partial writes and pure preference writes.
    // Concurrent writes to DIFFERENT sessions of the same user no longer serialize on `users`.
    // Full-sync, explicit delete, mixed, and credential writes retain the `users` FOR NO KEY UPDATE lock.
    const isPreferenceOnlyPartialWrite =
      isPartialWrite && hasPrefsPayload && !hasSkillsPayload && !hasKeysPayload && !hasDeletesPayload && !isExplicitFullSync && uniqueSessionsMap.size === 0;
    const isSessionOnlyPartialWrite =
      isPartialWrite && !hasPrefsPayload && !hasSkillsPayload && !hasKeysPayload && !hasDeletesPayload && !isExplicitFullSync && uniqueSessionsMap.size > 0;
    const needsUserRowLock = !isSessionOnlyPartialWrite && !isPreferenceOnlyPartialWrite;
    diagLockScope = isPreferenceOnlyPartialWrite ? 'none' : isSessionOnlyPartialWrite ? 'session_rows' : 'user_row';

    const inferredOpType: PersistenceOperationType = isKeepaliveWrite
      ? 'unload'
      : hasDeletesPayload
      ? 'session_delete'
      : isPreferenceOnlyPartialWrite
      ? 'preference_update'
      : (hasSkillsPayload && !hasPrefsPayload && uniqueSessionsMap.size === 0)
      ? 'skills_update'
      : isExplicitFullSync
      ? 'full_sync'
      : isSessionOnlyPartialWrite
      ? 'autosave'
      : 'unknown';
    diagOpType = normalizeOperationType(rawOperationType, inferredOpType);

    // Deterministic sorted ID order prevents cross-session lock deadlocks (R7-01).
    const sortedIncomingSessionIds = Array.from(uniqueSessionsMap.keys()).sort();

    let lockAcquisitionMs = 0;
    let ownershipValidationMs = 0;
    let sessionReadMs = 0;
    let messageReadMs = 0;
    let sessionWriteMs = 0;
    let messageWriteMs = 0;
    let queryCount = 0;
    let affectedRowCount = 0;
    const txStartedAt = nowPerfMs();

    const txResult = await db.transaction(async (tx) => {
      diagTxPhase = 'TRANSACTION_CALLBACK_ENTERED';
      await applyTransactionTimeouts(tx, isSessionOnlyPartialWrite || isPreferenceOnlyPartialWrite ? 3000 : 4000, 10000);
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
      queryCount += 3;

      if (needsUserRowLock) {
        // R3-01: Serialize full-sync / delete / mixed / credential state writes for the same user
        // WITHOUT blocking PostgreSQL FK validation (`FOR KEY SHARE`) on concurrent `INSERT INTO api_keys`.
        const lockStart = nowPerfMs();
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
        lockAcquisitionMs = elapsedPerfMs(lockStart);
        queryCount += 1;
      }

      const currentRevision = userStateRevisions.get(userId) || 0;

      if (parsedClientRevision !== null && parsedClientRevision < currentRevision && !isSessionOnlyPartialWrite) {
        const attemptedIds = Array.from(uniqueSessionsMap.keys());
        diagTxPhase = 'TRANSACTION_CALLBACK_COMPLETED';
        return {
          status: 200,
          commitRevision: null as number | null,
          serverRevBefore: currentRevision,
          skippedForeignSessionCount: 0,
          staleReason: 'revision_stale' as const,
          body: {
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: currentRevision,
            appliedSessionIds: [] as string[],
            staleSessionIds: attemptedIds,
            correlationId,
          },
        };
      }

      const acceptedRevision = parsedClientRevision !== null
        ? Math.max(currentRevision, parsedClientRevision)
        : currentRevision;

      let nonSessionMutated = false;

      // Preferences (allowlisted columns only; skip write when empty or unchanged — R3-04 / R4-07)
      if (preferences && typeof preferences === 'object' && !isKeepaliveWrite) {
        const sanitizedPrefs = sanitizePreferencesPatch(preferences);
        const prefKeys = Object.keys(sanitizedPrefs) as Array<keyof typeof sanitizedPrefs>;
        if (prefKeys.length > 0) {
          const exist = await tx.select().from(userPreferences).where(eq(userPreferences.userId, userId));
          if (exist.length > 0) {
            const currentPrefs = exist[0] as Record<string, unknown>;
            const hasPrefDiff = prefKeys.some((key) => !stableJsonEqual(currentPrefs[key], sanitizedPrefs[key]));
            if (hasPrefDiff) {
              await tx.update(userPreferences).set(sanitizedPrefs).where(eq(userPreferences.userId, userId));
              nonSessionMutated = true;
            }
          } else {
            const { set, setWhere } = buildUserPreferencesConflictUpdate(prefKeys);
            if (setWhere) {
              const upserted = await tx
                .insert(userPreferences)
                .values({ userId, ...sanitizedPrefs })
                .onConflictDoUpdate({
                  target: userPreferences.userId,
                  set,
                  setWhere,
                })
                .returning({ userId: userPreferences.userId });
              if (upserted.length > 0) {
                nonSessionMutated = true;
              }
            }
          }
        }
      }

      // API Keys (R3-03: Targeted upsert-only compatibility path).
      // NEVER deletes omitted credentials, NEVER resets created_at, NEVER overwrites
      // ciphertext with masked values, and NEVER runs on partial/keepalive writes.
      if (preparedKeys.length > 0 && !isPartialWrite) {
        const incomingIds = preparedKeys.map((k) => k.id);
        const allMatching = await tx
          .select()
          .from(apiKeys)
          .where(inArray(apiKeys.id, incomingIds));

        const existingById = new Map<string, (typeof allMatching)[number]>();
        for (const row of allMatching) {
          if (row.userId !== userId) {
            throw new CredentialConflictError();
          }
          existingById.set(row.id, row);
        }

        const rowsToUpsert: Array<typeof apiKeys.$inferInsert> = [];
        for (const k of preparedKeys) {
          const existingOwned = existingById.get(k.id);
          const effectiveKey = k.encryptedNewSecret ?? existingOwned?.key ?? '';
          if (!effectiveKey) continue;

          const effectiveName = k.name ?? existingOwned?.name ?? 'API Key';
          const effectiveProvider = k.hasProvider ? k.provider! : (existingOwned?.provider || 'custom');
          const effectiveBaseUrl = k.hasBaseUrl ? (k.baseUrl ?? null) : (existingOwned?.baseUrl ?? null);
          const effectiveModels = k.models ?? existingOwned?.models ?? [];

          const isUnchanged = Boolean(
            existingOwned &&
            existingOwned.name === effectiveName &&
            existingOwned.key === effectiveKey &&
            existingOwned.provider === effectiveProvider &&
            (existingOwned.baseUrl ?? null) === effectiveBaseUrl &&
            areStringArraysEqual(existingOwned.models, effectiveModels),
          );
          if (isUnchanged) continue;

          rowsToUpsert.push({
            id: k.id,
            userId,
            name: effectiveName,
            key: effectiveKey,
            provider: effectiveProvider,
            baseUrl: effectiveBaseUrl,
            models: effectiveModels,
          });
        }

        if (rowsToUpsert.length > 0) {
          await tx
            .insert(apiKeys)
            .values(rowsToUpsert)
            .onConflictDoUpdate({
              target: apiKeys.id,
              set: {
                name: sql`excluded.name`,
                key: sql`excluded.api_key_value`,
                provider: sql`excluded.provider`,
                baseUrl: sql`excluded.base_url`,
                models: sql`excluded.models`,
              },
              setWhere: sql`${apiKeys.userId} = excluded.user_id`,
            });
          nonSessionMutated = true;
        }
      }

      // Custom Skills (skip delete+reinsert when identical — R3-04 / R4-07)
      if (preparedSkills !== null && !isKeepaliveWrite) {
        const existingSkills = await tx.select().from(customSkills).where(eq(customSkills.userId, userId));
        const sortById = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
        const normExisting = existingSkills
          .map((s) => ({
            id: s.id,
            name: s.name,
            description: s.description,
            systemPrompt: s.systemPrompt,
            model: s.model || null,
            isCustom: Boolean(s.isCustom),
          }))
          .sort(sortById);
        const normIncoming = preparedSkills
          .map((s) => ({
            id: s.id,
            name: s.name,
            description: s.description,
            systemPrompt: s.systemPrompt,
            model: s.model || null,
            isCustom: true,
          }))
          .sort(sortById);

        if (!stableJsonEqual(normExisting, normIncoming)) {
          await tx.delete(customSkills).where(eq(customSkills.userId, userId));
          if (preparedSkills.length > 0) {
            await tx.insert(customSkills).values(preparedSkills);
          }
          nonSessionMutated = true;
        }
      }

      // Explicit session deletions (R3-06 / DB13):
      // Never delete on keepalive writes or ordinary partial writes without authoritativeDelete: true.
      if (explicitDeletedIds.length > 0 && isAuthoritativeDelete) {
        await tx.delete(sessions).where(and(eq(sessions.userId, userId), inArray(sessions.id, explicitDeletedIds)));
        nonSessionMutated = true;
      }

      const appliedSessionIds: string[] = [];
      const staleSessionIds: string[] = [];
      let skippedForeignSessionCount = 0;

      // Sessions — revision-safe diff/upsert so concurrent/delayed/partial writes cannot wipe newer edits
      if (newSessions && Array.isArray(newSessions)) {
        const incomingIds = sortedIncomingSessionIds;
        const incomingIdSet = new Set(incomingIds);

        // R7-01: On partial/incremental writes, load ONLY the target sessions instead of ALL user sessions.
        const sessReadStart = nowPerfMs();
        let existingSessions: Array<{
          id: string;
          userId: string;
          title: string;
          pinned: boolean;
          updatedAt: Date | null;
        }> = [];
        if (isExplicitFullSync) {
          existingSessions = await tx.select({
            id: sessions.id,
            userId: sessions.userId,
            title: sessions.title,
            pinned: sessions.pinned,
            updatedAt: sessions.updatedAt,
          }).from(sessions).where(eq(sessions.userId, userId));
          queryCount += 1;
        } else if (incomingIds.length > 0) {
          if (isSessionOnlyPartialWrite) {
            // Deterministic ordered row lock ONLY on the target session rows (no `users` row lock contention).
            const lockStart = nowPerfMs();
            existingSessions = await tx.select({
              id: sessions.id,
              userId: sessions.userId,
              title: sessions.title,
              pinned: sessions.pinned,
              updatedAt: sessions.updatedAt,
            })
              .from(sessions)
              .where(inArray(sessions.id, incomingIds))
              .orderBy(sessions.id)
              .for('no key update');
            lockAcquisitionMs = elapsedPerfMs(lockStart);
            queryCount += 1;
          } else {
            existingSessions = await tx.select({
              id: sessions.id,
              userId: sessions.userId,
              title: sessions.title,
              pinned: sessions.pinned,
              updatedAt: sessions.updatedAt,
            }).from(sessions).where(and(eq(sessions.userId, userId), inArray(sessions.id, incomingIds)));
            queryCount += 1;
          }
        }
        sessionReadMs = elapsedPerfMs(sessReadStart);

        const existingSessionMap = new Map<string, (typeof existingSessions)[number]>();
        const ownerBySessionId = new Map<string, string>();
        for (const es of existingSessions) {
          ownerBySessionId.set(es.id, es.userId);
          if (es.userId === userId) {
            existingSessionMap.set(es.id, es);
          }
        }

        // Never delete unrelated sessions on partial/keepalive writes.
        // Only delete omitted sessions on explicit fullSync with non-stale client revision.
        if (isExplicitFullSync && parsedClientRevision !== null && parsedClientRevision >= currentRevision) {
          const removedIds = existingSessions
            .map((es) => es.id)
            .filter((id) => !incomingIdSet.has(id));
          if (removedIds.length > 0) {
            await tx.delete(sessions).where(and(eq(sessions.userId, userId), inArray(sessions.id, removedIds)));
            nonSessionMutated = true;
            queryCount += 1;
            affectedRowCount += removedIds.length;
          }
        }

        // R3-04 / R7-01: Batch cross-user session ownership lookup only when not already fetched above.
        const ownStart = nowPerfMs();
        if (incomingIds.length > 0 && !isSessionOnlyPartialWrite) {
          const ownerRows = await tx
            .select({ id: sessions.id, userId: sessions.userId })
            .from(sessions)
            .where(inArray(sessions.id, incomingIds));
          queryCount += 1;
          for (const row of ownerRows) {
            ownerBySessionId.set(row.id, row.userId);
          }
        }
        ownershipValidationMs = elapsedPerfMs(ownStart);

        // R7-01: Pre-filter eligible sessions and batch-load existing messages in ONE query
        // instead of issuing N sequential per-session SELECTs inside the loop.
        const eligibleSessions: Array<{
          s: any;
          incomingUpdatedMs: number;
          existingSession: (typeof existingSessions)[number] | undefined;
          existingUpdatedMs: number | undefined;
        }> = [];
        for (const sid of incomingIds) {
          const s = uniqueSessionsMap.get(sid);
          if (!s) continue;
          const incomingUpdatedMs = s.updatedAt ? new Date(s.updatedAt).getTime() : Date.now();
          const existingSession = existingSessionMap.get(s.id);
          const existingUpdatedMs = existingSession
            ? (existingSession.updatedAt ? new Date(existingSession.updatedAt).getTime() : 0)
            : undefined;

          if (
            typeof existingUpdatedMs === 'number' &&
            Number.isFinite(incomingUpdatedMs) &&
            incomingUpdatedMs < existingUpdatedMs
          ) {
            staleSessionIds.push(s.id);
            continue;
          }

          const ownerId = ownerBySessionId.get(s.id);
          if (ownerId && ownerId !== userId) {
            skippedForeignSessionCount += 1;
            continue;
          }
          eligibleSessions.push({ s, incomingUpdatedMs, existingSession, existingUpdatedMs });
        }

        const msgReadSessionIds = eligibleSessions
          .filter((entry) => Array.isArray(entry.s.messages))
          .map((entry) => String(entry.s.id));
        const existingMsgsBySession = new Map<string, Array<typeof messages.$inferSelect>>();
        if (msgReadSessionIds.length > 0) {
          const msgReadStart = nowPerfMs();
          const batchedMsgs = await tx
            .select()
            .from(messages)
            .where(inArray(messages.sessionId, msgReadSessionIds));
          queryCount += 1;
          messageReadMs = elapsedPerfMs(msgReadStart);
          for (const em of batchedMsgs) {
            let list = existingMsgsBySession.get(em.sessionId);
            if (!list) {
              list = [];
              existingMsgsBySession.set(em.sessionId, list);
            }
            list.push(em);
          }
        }

        const validRoles = new Set(['user', 'model', 'system', 'tool']);
        const seenMessageIds = new Set<string>();

        for (const { s, incomingUpdatedMs, existingSession, existingUpdatedMs } of eligibleSessions) {
          const effectiveTitle = s.title || 'Chat Session';
          const effectivePinned = Boolean(s.pinned);
          const sessionMetaChanged = !existingSession ||
            existingSession.title !== effectiveTitle ||
            Boolean(existingSession.pinned) !== effectivePinned ||
            (Number.isFinite(incomingUpdatedMs) && existingUpdatedMs !== incomingUpdatedMs);

          if (sessionMetaChanged) {
            const swStart = nowPerfMs();
            const upsertedSessions = await tx.insert(sessions).values({
              id: s.id,
              userId,
              title: effectiveTitle,
              pinned: effectivePinned,
              updatedAt: Number.isFinite(incomingUpdatedMs) ? new Date(incomingUpdatedMs) : new Date(),
              createdAt: toSafeDate(s.createdAt, Number.isFinite(incomingUpdatedMs) ? incomingUpdatedMs : Date.now()),
            }).onConflictDoUpdate({
              target: sessions.id,
              set: {
                title: sql`excluded.title`,
                pinned: sql`excluded.pinned`,
                updatedAt: sql`excluded.updated_at`,
              },
              // R7.1-01: Atomic conditional ordering inside PostgreSQL ON CONFLICT.
              // When two concurrent writes create an initially absent session ID, the initial
              // SELECT ... FOR NO KEY UPDATE locks 0 rows; this predicate ensures an older
              // write cannot overwrite a newer row created first. Equal timestamps (`>=`) allow
              // deterministic idempotent updates/appends while strictly rejecting older writes.
              setWhere: sql`${sessions.userId} = excluded.user_id AND (${sessions.updatedAt} IS NULL OR excluded.updated_at >= ${sessions.updatedAt})`,
            }).returning({ id: sessions.id });
            sessionWriteMs += elapsedPerfMs(swStart);
            queryCount += 1;

            if (upsertedSessions.length === 0) {
              const [existingOwner] = await tx
                .select({ userId: sessions.userId })
                .from(sessions)
                .where(eq(sessions.id, s.id))
                .limit(1);
              queryCount += 1;
              if (existingOwner && existingOwner.userId !== userId) {
                skippedForeignSessionCount += 1;
              } else {
                staleSessionIds.push(s.id);
              }
              continue;
            }
            affectedRowCount += 1;
          }

          if (s.messages && Array.isArray(s.messages)) {
            const existingMsgs = existingMsgsBySession.get(s.id) || [];
            const existingMsgById = new Map<string, (typeof existingMsgs)[number]>();
            for (const em of existingMsgs) {
              existingMsgById.set(em.id, em);
            }

            const incomingMessageIds: string[] = [];
            const rawCandidates: Array<{
              msgId: string;
              raw: IncomingMessagePayload;
              hasAttachments: boolean;
              hasImageUrl: boolean;
              hasVideoUrl: boolean;
              hasModelUsed: boolean;
              hasRating: boolean;
            }> = [];

            for (let idx = 0; idx < s.messages.length; idx++) {
              const m = s.messages[idx] as IncomingMessagePayload;
              let msgId = m?.id && typeof m.id === 'string'
                ? m.id
                : `msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
              if (seenMessageIds.has(msgId)) {
                msgId = `${msgId}-${s.id.slice(-6)}-${idx}`;
              }
              seenMessageIds.add(msgId);
              incomingMessageIds.push(msgId);
              const isObj = m !== null && typeof m === 'object';
              rawCandidates.push({
                msgId,
                raw: isObj ? m : {},
                hasAttachments: isObj && Object.prototype.hasOwnProperty.call(m, 'attachments') && m.attachments !== undefined,
                hasImageUrl: isObj && Object.prototype.hasOwnProperty.call(m, 'imageUrl') && m.imageUrl !== undefined,
                hasVideoUrl: isObj && Object.prototype.hasOwnProperty.call(m, 'videoUrl') && m.videoUrl !== undefined,
                hasModelUsed: isObj && (
                  (Object.prototype.hasOwnProperty.call(m, 'modelName') && m.modelName !== undefined) ||
                  (Object.prototype.hasOwnProperty.call(m, 'modelUsed') && m.modelUsed !== undefined)
                ),
                hasRating: isObj && Object.prototype.hasOwnProperty.call(m, 'rating') && (typeof m.rating === 'number' || m.rating === null),
              });
            }

            // Cross-session message ID collision check: skip querying IDs already confirmed owned by this session.
            const unknownOwnershipIds = incomingMessageIds.filter((id) => !existingMsgById.has(id));
            if (unknownOwnershipIds.length > 0) {
              const ownCheckStart = nowPerfMs();
              const existingOwners = await tx
                .select({ id: messages.id, sessionId: messages.sessionId })
                .from(messages)
                .where(inArray(messages.id, unknownOwnershipIds));
              ownershipValidationMs += elapsedPerfMs(ownCheckStart);
              queryCount += 1;
              for (const row of existingOwners) {
                if (row.sessionId !== s.id) {
                  throw new CrossSessionMessageConflictError(row.id);
                }
              }
            }

            const baseBatchTimestampMs = Number.isFinite(incomingUpdatedMs) ? incomingUpdatedMs : Date.now();
            const isAuthoritativeEditOp = diagOpType === 'edit' || diagOpType === 'revert';

            const preparedMessages = rawCandidates.map(({ msgId, raw: m, hasAttachments, hasImageUrl, hasVideoUrl, hasModelUsed, hasRating }, idx) => {
              const existingMsg = existingMsgById.get(msgId);
              const role = (m.role && validRoles.has(m.role)) ? (m.role as 'user' | 'model' | 'system' | 'tool') : 'user';
              const rawInteractionType = m.interactionType;
              const interactionType = (rawInteractionType === 'AGENT' || rawInteractionType === 'CHAT')
                ? rawInteractionType
                : (s.workspaceId || m.executionId || m.surface === 'AGENT') ? 'AGENT' : 'CHAT';
              const isAgent = interactionType === 'AGENT';
              const messageRole = m.messageRole || (role === 'model' ? 'ASSISTANT' : role === 'system' ? 'SYSTEM' : 'USER');
              const messageKind = m.messageKind || (messageRole === 'USER' ? 'USER_INPUT' : isAgent ? 'AGENT_RESPONSE' : 'CHAT_RESPONSE');
              let responseCode = m.responseCode || (messageRole === 'USER' ? 'USER_INPUT' : isAgent ? 'AGENT_FINAL' : 'CHAT_FINAL');

              // Enforce constraint compatibility
              if (interactionType === 'CHAT' && (responseCode === 'AGENT_FINAL' || responseCode === 'AGENT_ERROR' || responseCode === 'AGENT_TOOL_RESULT' || responseCode === 'AGENT_PLAN_UPDATE')) {
                responseCode = responseCode === 'AGENT_ERROR' ? 'CHAT_ERROR' : 'CHAT_FINAL';
              } else if (interactionType === 'AGENT' && (responseCode === 'CHAT_FINAL' || responseCode === 'CHAT_ERROR')) {
                responseCode = responseCode === 'CHAT_ERROR' ? 'AGENT_ERROR' : 'AGENT_FINAL';
              }

              const surface = m.surface || (isAgent ? 'AGENT' : 'CHAT');

              // R2-07: Preserve existing user attachments AND omitted metadata on partial/keepalive writes.
              const effectiveUserAttachments = hasAttachments
                ? stripInternalMetaAttachments(m.attachments)
                : (isPartialWrite && existingMsg ? stripInternalMetaAttachments(existingMsg.attachments) : []);

              const existingMeta = existingMsg ? decodeMessageMetaFromAttachments(existingMsg.attachments) : undefined;
              // R7-03: Honor generation finality so a late completion cannot clobber a durably stopped message
              // (and a stale stop from a different generation cannot downgrade a completed answer).
              const finality = evaluateGenerationFinality(existingMeta, {
                stopped: m.stopped,
                generationId: m.generationId,
                generationPhase: m.generationPhase,
              }, { isAuthoritativeEdit: isAuthoritativeEditOp && role === 'user' });
              if (!finality.allowOverwrite && existingMsg) {
                return {
                  id: existingMsg.id,
                  sessionId: existingMsg.sessionId,
                  role: existingMsg.role,
                  content: existingMsg.content,
                  modelUsed: existingMsg.modelUsed,
                  imageUrl: existingMsg.imageUrl,
                  videoUrl: existingMsg.videoUrl,
                  attachments: existingMsg.attachments,
                  rating: typeof existingMsg.rating === 'number' ? existingMsg.rating : 0,
                  interactionType: existingMsg.interactionType || interactionType,
                  messageRole: existingMsg.messageRole || messageRole,
                  messageKind: existingMsg.messageKind || messageKind,
                  responseCode: existingMsg.responseCode || responseCode,
                  surface: existingMsg.surface || surface,
                  executionId: existingMsg.executionId,
                  planId: existingMsg.planId,
                  toolCallId: existingMsg.toolCallId,
                  parentMessageId: existingMsg.parentMessageId,
                  createdAt: existingMsg.createdAt ? toSafeDate(existingMsg.createdAt, baseBatchTimestampMs + idx) : new Date(baseBatchTimestampMs + idx),
                };
              }

              const mergedMeta = mergePersistedMessageMeta(
                existingMeta,
                m as unknown as Record<string, unknown>,
                { preserveOmitted: isPartialWrite },
              );

              // NOTE (R56.3): raw `thinkingContent` is NEVER persisted via encodeMessageMetaIntoAttachments.
              const encodedAttachments = encodeMessageMetaIntoAttachments(effectiveUserAttachments, mergedMeta);

              // Guarantee strictly monotonic per-message timestamps when omitted so ordering is deterministic.
              const createdAt = m.createdAt
                ? toSafeDate(m.createdAt, baseBatchTimestampMs + idx)
                : (existingMsg?.createdAt ? toSafeDate(existingMsg.createdAt, baseBatchTimestampMs + idx) : new Date(baseBatchTimestampMs + idx));

              return {
                id: msgId,
                sessionId: s.id,
                role,
                content: typeof m.content === 'string' ? m.content : (isPartialWrite && existingMsg ? existingMsg.content : ''),
                modelUsed: hasModelUsed
                  ? (m.modelName ?? m.modelUsed ?? null)
                  : (isPartialWrite ? (existingMsg?.modelUsed ?? null) : (m.modelName ?? m.modelUsed ?? null)),
                imageUrl: hasImageUrl
                  ? m.imageUrl
                  : (isPartialWrite ? (existingMsg?.imageUrl ?? null) : (m.imageUrl ?? null)),
                videoUrl: hasVideoUrl
                  ? m.videoUrl
                  : (isPartialWrite ? (existingMsg?.videoUrl ?? null) : (m.videoUrl ?? null)),
                attachments: encodedAttachments,
                rating: hasRating
                  ? (m.rating === null ? 0 : m.rating!)
                  : (isPartialWrite && typeof existingMsg?.rating === 'number' ? existingMsg.rating : 0),
                interactionType,
                messageRole,
                messageKind,
                responseCode,
                surface,
                executionId: m.executionId !== undefined ? m.executionId : (isPartialWrite ? (existingMsg?.executionId ?? null) : null),
                planId: m.planId !== undefined ? m.planId : (isPartialWrite ? (existingMsg?.planId ?? null) : null),
                toolCallId: m.toolCallId !== undefined ? m.toolCallId : (isPartialWrite ? (existingMsg?.toolCallId ?? null) : null),
                parentMessageId: m.parentMessageId !== undefined ? m.parentMessageId : (isPartialWrite ? (existingMsg?.parentMessageId ?? null) : null),
                createdAt,
              };
            });

            // R3-04: Skip rewriting unchanged message rows (e.g., large historical responses).
            const msgsToInsert = diffChangedMessageRows(existingMsgById, preparedMessages);

            if (msgsToInsert.length > 0) {
              const mwStart = nowPerfMs();
              // R7.1-02: Preserve existing safe `model (key alias)` label if incoming supplies
              // only the bare matching base model ID, and enforce stopped-finality & stale-stop
              // rules atomically inside PostgreSQL ON CONFLICT DO UPDATE (matching evaluateGenerationFinality).
              const modelUsedUpdateSql = sql`CASE
                WHEN excluded.model_used IS NULL OR excluded.model_used = '' THEN ${messages.modelUsed}
                WHEN ${messages.modelUsed} IS NOT NULL
                     AND position(' (' in ${messages.modelUsed}) > 0
                     AND position(' (' in excluded.model_used) = 0
                     AND split_part(${messages.modelUsed}, ' (', 1) = excluded.model_used
                THEN ${messages.modelUsed}
                ELSE excluded.model_used
              END`;
              const existingMetaElemSql = (col: typeof messages.attachments) => sql`(
                SELECT elem FROM jsonb_array_elements(
                  CASE WHEN jsonb_typeof(COALESCE(${col}, '[]'::jsonb)) = 'array'
                       THEN COALESCE(${col}, '[]'::jsonb)
                       ELSE '[]'::jsonb
                  END
                ) AS elem
                WHERE (elem->>'__dgMeta') = '1'
                LIMIT 1
              )`;
              const messageFinalityGuardSql = isAuthoritativeEditOp
                ? sql`${messages.sessionId} = excluded.session_id AND (
                    excluded.role = 'user'
                    OR NOT COALESCE(
                      (((${existingMetaElemSql(messages.attachments)})->>'stopped') = 'true'
                       OR ((${existingMetaElemSql(messages.attachments)})->>'generationPhase') = 'stopped'),
                      false
                    )
                    OR COALESCE(
                      (((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'stopped') = 'true'
                       OR ((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'generationPhase') = 'stopped'),
                      false
                    )
                    OR COALESCE(
                      NULLIF((${existingMetaElemSql(messages.attachments)})->>'generationId', '') IS NOT NULL
                      AND NULLIF((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'generationId', '') IS NOT NULL
                      AND ((${existingMetaElemSql(messages.attachments)})->>'generationId') <> ((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'generationId'),
                      false
                    )
                  )`
                : sql`${messages.sessionId} = excluded.session_id AND (
                    NOT COALESCE(
                      COALESCE(
                        (((${existingMetaElemSql(messages.attachments)})->>'stopped') = 'true'
                         OR ((${existingMetaElemSql(messages.attachments)})->>'generationPhase') = 'stopped'),
                        false
                      )
                      AND NOT COALESCE(
                        (((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'stopped') = 'true'
                         OR ((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'generationPhase') = 'stopped'),
                        false
                      )
                      AND (
                        NULLIF((${existingMetaElemSql(messages.attachments)})->>'generationId', '') IS NULL
                        OR NULLIF((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'generationId', '') IS NULL
                        OR ((${existingMetaElemSql(messages.attachments)})->>'generationId') = ((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'generationId')
                      ),
                      false
                    )
                  ) AND (
                    NOT COALESCE(
                      NOT COALESCE(
                        (((${existingMetaElemSql(messages.attachments)})->>'stopped') = 'true'
                         OR ((${existingMetaElemSql(messages.attachments)})->>'generationPhase') = 'stopped'),
                        false
                      )
                      AND ((${existingMetaElemSql(messages.attachments)})->>'generationPhase') = 'done'
                      AND COALESCE(
                        (((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'stopped') = 'true'
                         OR ((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'generationPhase') = 'stopped'),
                        false
                      )
                      AND NULLIF((${existingMetaElemSql(messages.attachments)})->>'generationId', '') IS NOT NULL
                      AND NULLIF((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'generationId', '') IS NOT NULL
                      AND ((${existingMetaElemSql(messages.attachments)})->>'generationId') <> ((${existingMetaElemSql(sql`excluded.attachments` as any)})->>'generationId'),
                      false
                    )
                  )`;

              await tx.insert(messages).values(msgsToInsert).onConflictDoUpdate({
                target: messages.id,
                set: {
                  // NEVER reassign sessionId on conflict (defense in depth against cross-session/user collision).
                  role: sql`excluded.role`,
                  content: sql`excluded.content`,
                  modelUsed: modelUsedUpdateSql,
                  imageUrl: sql`excluded.image_url`,
                  videoUrl: sql`excluded.video_url`,
                  attachments: sql`excluded.attachments`,
                  rating: sql`excluded.rating`,
                  interactionType: sql`COALESCE(NULLIF(excluded.interaction_type, 'UNKNOWN'), messages.interaction_type, excluded.interaction_type)`,
                  messageRole: sql`COALESCE(NULLIF(excluded.message_role, 'UNKNOWN'), messages.message_role, excluded.message_role)`,
                  messageKind: sql`COALESCE(NULLIF(excluded.message_kind, 'UNKNOWN'), messages.message_kind, excluded.message_kind)`,
                  responseCode: sql`COALESCE(NULLIF(excluded.response_code, 'UNKNOWN'), messages.response_code, excluded.response_code)`,
                  surface: sql`COALESCE(NULLIF(excluded.surface, 'UNKNOWN'), messages.surface, excluded.surface)`,
                  executionId: sql`excluded.execution_id`,
                  planId: sql`excluded.plan_id`,
                  toolCallId: sql`excluded.tool_call_id`,
                  parentMessageId: sql`excluded.parent_message_id`,
                  createdAt: sql`excluded.created_at`,
                },
                setWhere: messageFinalityGuardSql,
              });
              messageWriteMs += elapsedPerfMs(mwStart);
              queryCount += 1;
              affectedRowCount += msgsToInsert.length;
            }

            // Remove messages that were explicitly truncated/deleted in this newer authoritative session snapshot.
            // Never delete messages during partial/keepalive writes unless explicitly marked authoritative.
            const shouldPruneSessionMessages = !isPartialWrite || s.authoritativeMessages === true;
            const incomingMsgIdSet = new Set(incomingMessageIds);
            if (shouldPruneSessionMessages) {
              const removedMsgIds = existingMsgs.map((em) => em.id).filter((id) => !incomingMsgIdSet.has(id));
              if (removedMsgIds.length > 0) {
                const delStart = nowPerfMs();
                await tx.delete(messages).where(and(eq(messages.sessionId, s.id), inArray(messages.id, removedMsgIds)));
                messageWriteMs += elapsedPerfMs(delStart);
                queryCount += 1;
                affectedRowCount += removedMsgIds.length;
              }
            } else if (
              (Array.isArray(s.supersededTargets) && s.supersededTargets.length > 0) ||
              (Array.isArray(s.supersededMessageIds) && s.supersededMessageIds.length > 0)
            ) {
              // PRC-02-F01: Treat client supersession metadata as untrusted intent.
              // Reject bare supersededMessageIds (fail closed) and validate every structured target
              // atomically inside this locked session transaction against persisted DB rows.
              const validation = selectValidatedSupersededIds({
                operationType: diagOpType,
                isKeepalive: isKeepaliveWrite,
                sessionId: s.id,
                rawTargets: s.supersededTargets,
                rawBareIds: s.supersededMessageIds,
                existingMsgs,
                incomingMsgs: preparedMessages.map((pm) => {
                  const pmMeta = decodeMessageMetaFromAttachments(pm.attachments);
                  return {
                    id: pm.id,
                    role: pm.role,
                    messageRole: pm.messageRole,
                    interactionType: pm.interactionType,
                    messageKind: pm.messageKind,
                    responseCode: pm.responseCode,
                    parentMessageId: pm.parentMessageId,
                    retryOfMessageId: pmMeta.retryOfMessageId ?? null,
                    generationId: pmMeta.generationId ?? null,
                    generationPhase: pmMeta.generationPhase ?? null,
                    stopped: pmMeta.stopped === true || pmMeta.generationPhase === 'stopped',
                    stoppedReason: pmMeta.stoppedReason ?? null,
                    error: pmMeta.error ?? null,
                    errorStatus: typeof pmMeta.errorStatus === 'number' ? pmMeta.errorStatus : null,
                  };
                }),
              });
              if (validation.rejected.length === 0 && validation.targetIds.length > 0) {
                const delStart = nowPerfMs();
                await tx
                  .delete(messages)
                  .where(
                    and(
                      eq(messages.sessionId, s.id),
                      inArray(messages.id, validation.targetIds),
                      eq(messages.role, 'model'),
                      eq(messages.messageRole, 'ASSISTANT'),
                      eq(messages.interactionType, 'CHAT'),
                      sql`${messages.parentMessageId} IS NOT NULL`,
                    ),
                  );
                messageWriteMs += elapsedPerfMs(delStart);
                queryCount += 1;
                affectedRowCount += validation.targetIds.length;
              }
            }
          }

          appliedSessionIds.push(s.id);
        }
      }

      const hadSessionAttempts = Array.isArray(newSessions) && newSessions.some((s: any) => s && typeof s.id === 'string');
      const allSessionsSkipped = hadSessionAttempts && appliedSessionIds.length === 0;
      const isPartialOutcome = appliedSessionIds.length > 0 && (staleSessionIds.length > 0 || skippedForeignSessionCount > 0);
      const staleIgnored = allSessionsSkipped && staleSessionIds.length > 0;
      const acceptedWrite = appliedSessionIds.length > 0 || nonSessionMutated;
      const noOp = !acceptedWrite;

      diagTxPhase = 'TRANSACTION_CALLBACK_COMPLETED';
      return {
        status: 200,
        // R2-06: Advance revision ONLY after transaction commit succeeds (returned to outer scope).
        commitRevision: parsedClientRevision !== null && acceptedWrite ? acceptedRevision : null,
        serverRevBefore: currentRevision,
        skippedForeignSessionCount,
        staleReason: staleIgnored
          ? ('session_timestamp_stale' as const)
          : allSessionsSkipped
          ? ('all_sessions_skipped' as const)
          : noOp
          ? ('no_diff' as const)
          : ('none' as const),
        body: {
          success: !allSessionsSkipped || nonSessionMutated,
          acceptedWrite,
          staleIgnored,
          noOp,
          partial: isPartialOutcome,
          revision: acceptedWrite ? acceptedRevision : currentRevision,
          appliedSessionIds,
          staleSessionIds,
          ...(skippedForeignSessionCount > 0 ? { skippedSessionCount: skippedForeignSessionCount } : {}),
          correlationId,
        },
      };
    });

    diagTxPhase = 'COMMIT_CONFIRMED';
    const transactionDurationMs = elapsedPerfMs(txStartedAt);
    const totalMs = elapsedPerfMs(requestStartedAt);
    const syncOutcome: SyncOutcome = txResult.body.staleIgnored
      ? 'stale_ignored'
      : txResult.body.partial
      ? 'partial'
      : txResult.body.noOp
      ? 'no_op'
      : 'committed';

    const diagSummary = recordPersistenceDiagnostics({
      correlationId,
      operationType: diagOpType,
      lockScope: diagLockScope,
      syncOutcome,
      payloadBytes: diagPayloadBytes,
      payloadBytesSource: 'measured',
      changedSessionCount: txResult.body.appliedSessionIds?.length ?? 0,
      submittedMessageCount: diagSubmittedMessages,
      queryCount,
      affectedRowCount,
      lockAcquisitionMs,
      ownershipValidationMs,
      sessionReadMs,
      messageReadMs,
      sessionWriteMs,
      messageWriteMs,
      transactionDurationMs,
      totalMs,
      timingSource: 'measured',
    }, diagScope);

    // R2-06: Update in-memory revision tracker STRICTLY AFTER PostgreSQL transaction commits.
    if (txResult.commitRevision !== null) {
      const prev = userStateRevisions.get(userId) || 0;
      if (txResult.commitRevision > prev) {
        userStateRevisions.set(userId, txResult.commitRevision);
      }
    }

    const serverDiagClass = classifyServerSyncDiagnostic({
      acceptedWrite: Boolean(txResult.body.acceptedWrite),
      staleIgnored: Boolean(txResult.body.staleIgnored),
      noOp: Boolean(txResult.body.noOp),
      partial: Boolean(txResult.body.partial),
      staleReason: txResult.staleReason,
      staleSessionCount: txResult.body.staleSessionIds?.length ?? 0,
      skippedForeignSessionCount: txResult.skippedForeignSessionCount ?? 0,
    });
    emitServerSyncLog({
      event: serverDiagClass.event,
      correlationId,
      domain: classifySyncDomain({
        prefsDirty: hasPrefsPayload,
        skillsDirty: hasSkillsPayload,
        sessionCount: diagIncomingSessionCount,
        hasAuthoritativeDelete: hasDeletesPayload,
        isFullSync: isExplicitFullSync,
      }),
      lockScope: diagLockScope,
      clientRev: parsedClientRevision,
      serverRevBefore: txResult.serverRevBefore,
      serverRevAfter: userStateRevisions.get(userId) || 0,
      outcome: serverDiagClass.outcome,
      reason: serverDiagClass.reason,
      stalenessCategory: serverDiagClass.stalenessCategory,
      evidenceLevel: serverDiagClass.evidenceLevel,
      txPhase: diagTxPhase,
      globalAcceptedWrite: Boolean(txResult.body.acceptedWrite),
      noOp: Boolean(txResult.body.noOp),
      partial: Boolean(txResult.body.partial),
      prefsDirty: hasPrefsPayload,
      skillsDirty: hasSkillsPayload,
      sessionCount: diagIncomingSessionCount,
      appliedSessionCount: txResult.body.appliedSessionIds?.length ?? 0,
      staleSessionCount: txResult.body.staleSessionIds?.length ?? 0,
      httpStatus: txResult.status,
    });

    diagTxPhase = 'RESPONSE_ATTEMPTED';
    return res.status(txResult.status).json({
      ...txResult.body,
      timingsMs: {
        lockScope: diagSummary.lockScope,
        operationType: diagSummary.operationType,
        payloadBytes: diagSummary.payloadBytes,
        changedSessionCount: diagSummary.changedSessionCount,
        submittedMessageCount: diagSummary.submittedMessageCount,
        queryCount: diagSummary.queryCount,
        affectedRowCount: diagSummary.affectedRowCount,
        lockAcquisitionMs: diagSummary.lockAcquisitionMs,
        ownershipValidationMs: diagSummary.ownershipValidationMs,
        sessionReadMs: diagSummary.sessionReadMs,
        messageReadMs: diagSummary.messageReadMs,
        sessionWriteMs: diagSummary.sessionWriteMs,
        messageWriteMs: diagSummary.messageWriteMs,
        transactionDurationMs: diagSummary.transactionDurationMs,
        totalMs: diagSummary.totalMs,
        timingSource: diagSummary.timingSource,
      },
    });
  } catch (e: any) {
    if (e instanceof CrossSessionMessageConflictError) {
      if (diagScope) {
        recordPersistenceDiagnostics({
          correlationId,
          operationType: diagOpType,
          lockScope: diagLockScope,
          syncOutcome: 'conflict',
          payloadBytes: diagPayloadBytes,
          payloadBytesSource: 'measured',
          changedSessionCount: diagIncomingSessionCount,
          submittedMessageCount: diagSubmittedMessages,
          totalMs: elapsedPerfMs(requestStartedAt),
          timingSource: 'measured',
        }, diagScope);
      }
      const failDiag = classifyServerTxFailureDiagnostic(diagTxPhase, 'db_conflict');
      emitServerSyncLog({
        event: failDiag.event,
        correlationId,
        lockScope: diagLockScope,
        outcome: failDiag.outcome,
        reason: failDiag.reason,
        txPhase: failDiag.txPhase,
        evidenceLevel: failDiag.evidenceLevel,
        httpStatus: 409,
      });
      return sendSanitizedError(res, 409, 'MESSAGE_ID_CONFLICT', e.message, correlationId);
    }
    if (e instanceof CredentialConflictError) {
      if (diagScope) {
        recordPersistenceDiagnostics({
          correlationId,
          operationType: diagOpType,
          lockScope: diagLockScope,
          syncOutcome: 'conflict',
          payloadBytes: diagPayloadBytes,
          payloadBytesSource: 'measured',
          changedSessionCount: diagIncomingSessionCount,
          submittedMessageCount: diagSubmittedMessages,
          totalMs: elapsedPerfMs(requestStartedAt),
          timingSource: 'measured',
        }, diagScope);
      }
      const failDiag = classifyServerTxFailureDiagnostic(diagTxPhase, 'db_conflict');
      emitServerSyncLog({
        event: failDiag.event,
        correlationId,
        lockScope: diagLockScope,
        outcome: failDiag.outcome,
        reason: failDiag.reason,
        txPhase: failDiag.txPhase,
        evidenceLevel: failDiag.evidenceLevel,
        httpStatus: 409,
      });
      return sendSanitizedError(res, 409, 'KEY_ID_CONFLICT', 'Credential identifier is unavailable.', correlationId);
    }
    if (e instanceof CredentialDecryptionError) {
      if (diagScope) {
        recordPersistenceDiagnostics({
          correlationId,
          operationType: diagOpType,
          lockScope: diagLockScope,
          syncOutcome: 'persistence_failed',
          payloadBytes: diagPayloadBytes,
          payloadBytesSource: 'measured',
          changedSessionCount: diagIncomingSessionCount,
          submittedMessageCount: diagSubmittedMessages,
          totalMs: elapsedPerfMs(requestStartedAt),
          timingSource: 'measured',
        }, diagScope);
      }
      const failDiag = classifyServerTxFailureDiagnostic(diagTxPhase, 'encryption_unavailable');
      emitServerSyncLog({
        event: failDiag.event,
        correlationId,
        lockScope: diagLockScope,
        outcome: failDiag.outcome,
        reason: failDiag.reason,
        txPhase: failDiag.txPhase,
        evidenceLevel: failDiag.evidenceLevel,
        httpStatus: 503,
      });
      return sendSanitizedError(
        res,
        503,
        'ENCRYPTION_UNAVAILABLE',
        'Credential storage encryption is temporarily unavailable.',
        correlationId,
      );
    }
    if (isJwtAuthError(e)) {
      return sendSanitizedError(res, 401, 'INVALID_TOKEN', 'Your session has expired. Please sign in again.', correlationId);
    }
    if (isAuthConfigError(e)) {
      return sendSanitizedError(res, 503, 'AUTH_CONFIG_UNAVAILABLE', e.message, correlationId);
    }
    const dbErr = classifyDbError(e);
    logSanitizedControllerError('PUT /user/state', correlationId, e, dbErr?.code);
    if (dbErr) {
      if (diagScope) {
        recordPersistenceDiagnostics({
          correlationId,
          operationType: diagOpType,
          lockScope: diagLockScope,
          syncOutcome: dbErr.code === 'DB_LOCK_TIMEOUT' ? 'lock_timeout' : dbErr.code === 'DB_TIMEOUT' ? 'db_timeout' : 'persistence_failed',
          payloadBytes: diagPayloadBytes,
          payloadBytesSource: 'measured',
          changedSessionCount: diagIncomingSessionCount,
          submittedMessageCount: diagSubmittedMessages,
          totalMs: elapsedPerfMs(requestStartedAt),
          timingSource: 'measured',
        }, diagScope);
      }
      const failDiag = classifyServerTxFailureDiagnostic(
        diagTxPhase,
        dbErr.code === 'DB_LOCK_TIMEOUT' || dbErr.code === 'DB_TIMEOUT' ? 'db_timeout' : 'db_error',
      );
      emitServerSyncLog({
        event: failDiag.event,
        correlationId,
        lockScope: diagLockScope,
        outcome: failDiag.outcome,
        reason: failDiag.reason,
        txPhase: failDiag.txPhase,
        evidenceLevel: failDiag.evidenceLevel,
        httpStatus: dbErr.status,
      });
      return sendSanitizedError(res, dbErr.status, dbErr.code, dbErr.message, correlationId);
    }
    if (diagScope) {
      recordPersistenceDiagnostics({
        correlationId,
        operationType: diagOpType,
        lockScope: diagLockScope,
        syncOutcome: 'persistence_failed',
        payloadBytes: diagPayloadBytes,
        payloadBytesSource: 'measured',
        changedSessionCount: diagIncomingSessionCount,
        submittedMessageCount: diagSubmittedMessages,
        totalMs: elapsedPerfMs(requestStartedAt),
        timingSource: 'measured',
      }, diagScope);
    }
    const failDiag = classifyServerTxFailureDiagnostic(diagTxPhase, 'db_error');
    emitServerSyncLog({
      event: failDiag.event,
      correlationId,
      lockScope: diagLockScope,
      outcome: failDiag.outcome,
      reason: failDiag.reason,
      txPhase: failDiag.txPhase,
      evidenceLevel: failDiag.evidenceLevel,
      httpStatus: 500,
    });
    return sendSanitizedError(res, 500, 'STATE_WRITE_FAILED', 'Unable to save state changes.', correlationId);
  }
});
