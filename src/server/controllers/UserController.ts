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

export const router = express.Router();

export const USER_STATE_ROUTE = '/api/user/state';
export const USER_KEYS_ROUTE = '/api/user/keys';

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
// On real PostgreSQL, the `FOR UPDATE` row lock on `users` below serializes concurrent writes
// within the database transaction regardless of instance count.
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

function extractPgErrorCode(err: unknown): string {
  const direct = (err as { code?: unknown })?.code;
  if (typeof direct === 'string' && direct) return direct;
  const cause = (err as { cause?: { code?: unknown } })?.cause?.code;
  return typeof cause === 'string' ? cause : '';
}

function classifyDbError(err: unknown): { status: number; code: string; message: string } | null {
  const pgCode = extractPgErrorCode(err);
  const rawMessage = String((err as { message?: unknown })?.message || '').toLowerCase();

  if (
    pgCode === '57014' || // query_canceled / statement_timeout
    pgCode === '55P03' || // lock_not_available / lock_timeout
    rawMessage.includes('query read timeout') ||
    rawMessage.includes('statement timeout') ||
    rawMessage.includes('lock timeout')
  ) {
    return {
      status: 503,
      code: 'DB_TIMEOUT',
      message: 'Database timed out while processing the request. Please try again.',
    };
  }

  if (
    pgCode === 'ECONNREFUSED' ||
    pgCode === 'ETIMEDOUT' ||
    pgCode === 'ENOTFOUND' ||
    pgCode === 'ECONNRESET' ||
    pgCode === '53300' || // too_many_connections
    pgCode === '08000' ||
    pgCode === '08001' ||
    pgCode === '08006' ||
    rawMessage.includes('connection terminated') ||
    rawMessage.includes('connection timeout') ||
    rawMessage.includes('timeout exceeded when trying to connect')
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

function logSanitizedControllerError(routeLabel: string, correlationId: string, err: unknown): void {
  const e = err as { name?: unknown; code?: unknown } | null;
  console.error(`[UserController] ${routeLabel} failed`, {
    correlationId,
    name: typeof e?.name === 'string' ? e.name : 'Error',
    code: typeof e?.code === 'string' ? e.code : undefined,
    pgCode: extractPgErrorCode(err) || undefined,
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

    // R2-12: NEVER return decrypted API key plaintext or ciphertext on state hydration.
    res.json({
      preferences: userPrefs,
      apiKeys: userKeys.map(toSafeMaskedKeyDto),
      customSkills: userSkills,
      sessions: formattedSessions,
      revision: userStateRevisions.get(userId) || 0,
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
  try {
    const userId = await requireAuthenticatedUser(req, res, correlationId);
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

    // Fail closed if encryption configuration is missing or insecure (never plaintext fallback).
    let encryptedValue: string;
    try {
      encryptedValue = encryptKey(rawKey);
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

    const savedResult = await db.transaction(async (tx) => {
      await applyTransactionTimeouts(tx, 3000, 8000);
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);

      // Avoid locking the `users` row FOR UPDATE here so credential saves can never
      // stall or deadlock behind concurrent session/state PUT transactions.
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

      if (setActive && targetRow) {
        await tx
          .insert(userPreferences)
          .values({ userId, activeKeyId: targetRow.id })
          .onConflictDoUpdate({
            target: userPreferences.userId,
            set: { activeKeyId: targetRow.id, updatedAt: new Date() },
          });
      }

      return { row: targetRow, alreadyExists };
    });

    const safeKey = toSafeMaskedKeyDto(savedResult.row);
    return res.status(savedResult.alreadyExists ? 200 : 201).json({
      success: true,
      alreadyExists: savedResult.alreadyExists,
      key: safeKey,
      activeKeyId: setActive ? safeKey.id : undefined,
      correlationId,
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

router.put('/user/state', async (req, res) => {
  const correlationId = makeCorrelationId(req);
  try {
    const userId = await requireAuthenticatedUser(req, res, correlationId);
    if (!userId) return;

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
    } = req.body || {};

    const isPartialWrite = partial === true || keepalive === true;
    const isExplicitFullSync = fullSync === true && !isPartialWrite;
    const explicitDeletedIds: string[] = Array.isArray(deletedSessionIds)
      ? deletedSessionIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];

    const parsedClientRevision =
      typeof clientRevision === 'number' && Number.isFinite(clientRevision) && clientRevision >= 0
        ? Math.floor(clientRevision)
        : null;

    const txResult = await db.transaction(async (tx) => {
      await applyTransactionTimeouts(tx, 4000, 10000);
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
      // Serialize concurrent state writes for the same user inside PostgreSQL.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');

      const currentRevision = userStateRevisions.get(userId) || 0;

      if (parsedClientRevision !== null && parsedClientRevision < currentRevision) {
        const attemptedIds = Array.isArray(newSessions)
          ? newSessions
              .filter((s: any) => s && typeof s.id === 'string')
              .map((s: any) => s.id as string)
          : [];
        return {
          status: 200,
          commitRevision: null as number | null,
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

      // Preferences
      if (preferences && !isPartialWrite) {
        const exist = await tx.select().from(userPreferences).where(eq(userPreferences.userId, userId));
        if (exist.length > 0) {
          await tx.update(userPreferences).set(preferences).where(eq(userPreferences.userId, userId));
        } else {
          await tx.insert(userPreferences).values({ userId, ...preferences });
        }
        nonSessionMutated = true;
      }

      // API Keys (legacy full-list sync preserved for backward compatibility).
      // R2-11.4 / R2-12: Session-only & partial writes NEVER touch api_keys.
      // Masked values echoed back from hydrated client preserve existing encrypted ciphertext.
      if (newKeys && Array.isArray(newKeys) && !isPartialWrite) {
        const existingKeyRows = await tx
          .select()
          .from(apiKeys)
          .where(eq(apiKeys.userId, userId));
        const existingById = new Map(existingKeyRows.map((k) => [k.id, k]));

        const incomingIds = new Set<string>();
        const rowsToUpsert: Array<typeof apiKeys.$inferInsert> = [];
        for (const k of newKeys) {
          if (!k || typeof k.id !== 'string' || !k.id.trim()) continue;
          const id = k.id.trim();
          incomingIds.add(id);
          const existingOwned = existingById.get(id);

          let encryptedVal = '';
          if (typeof k.key === 'string' && k.key.trim() && !isMaskedApiKey(k.key)) {
            encryptedVal = encryptKey(k.key.trim());
          } else if (existingOwned?.key) {
            encryptedVal = existingOwned.key;
          } else {
            // Skip entries with no real secret and no existing stored record
            continue;
          }

          rowsToUpsert.push({
            id,
            userId,
            name: typeof k.name === 'string' && k.name.trim() ? k.name.trim().slice(0, 200) : (existingOwned?.name || 'API Key'),
            key: encryptedVal,
            provider: normalizeProvider(k.provider ?? existingOwned?.provider),
            baseUrl: k.baseUrl ?? existingOwned?.baseUrl ?? null,
            models: sanitizeModelsList(k.models) ?? existingOwned?.models ?? [],
          });
        }

        // Cross-user key ID collision guard (never overwrite another user's credential)
        const upsertIds = rowsToUpsert.map((r) => r.id);
        if (upsertIds.length > 0) {
          const allMatching = await tx
            .select({ id: apiKeys.id, userId: apiKeys.userId })
            .from(apiKeys)
            .where(inArray(apiKeys.id, upsertIds));
          for (const row of allMatching) {
            if (row.userId !== userId) {
              throw new CredentialConflictError();
            }
          }
        }

        await tx.delete(apiKeys).where(eq(apiKeys.userId, userId));
        if (rowsToUpsert.length > 0) {
          await tx.insert(apiKeys).values(rowsToUpsert);
        }
        nonSessionMutated = true;
      }

      // Custom Skills
      if (newSkills && Array.isArray(newSkills) && !isPartialWrite) {
        await tx.delete(customSkills).where(eq(customSkills.userId, userId));
        if (newSkills.length > 0) {
          await tx.insert(customSkills).values(newSkills.map((s: any) => ({
            id: s.id,
            userId,
            name: s.name,
            description: s.description,
            systemPrompt: s.systemPrompt,
            model: s.model || null,
            isCustom: true,
          })));
        }
        nonSessionMutated = true;
      }

      // Explicit session deletions (user-scoped, allowed even without fullSync)
      if (explicitDeletedIds.length > 0 && !isPartialWrite) {
        await tx.delete(sessions).where(and(eq(sessions.userId, userId), inArray(sessions.id, explicitDeletedIds)));
        nonSessionMutated = true;
      }

      const appliedSessionIds: string[] = [];
      const staleSessionIds: string[] = [];
      let skippedForeignSessionCount = 0;

      // Sessions — revision-safe diff/upsert so concurrent/delayed/partial writes cannot wipe newer edits
      if (newSessions && Array.isArray(newSessions)) {
        const existingSessions = await tx.select({
          id: sessions.id,
          userId: sessions.userId,
          updatedAt: sessions.updatedAt,
        }).from(sessions).where(eq(sessions.userId, userId));
        const existingUpdatedMap = new Map<string, number>();
        for (const es of existingSessions) {
          existingUpdatedMap.set(es.id, es.updatedAt ? new Date(es.updatedAt).getTime() : 0);
        }

        // Deduplicate sessions by ID in case client sent duplicate session objects
        const uniqueSessionsMap = new Map<string, any>();
        for (const s of newSessions) {
          if (s && s.id && typeof s.id === 'string') {
            uniqueSessionsMap.set(s.id, s);
          }
        }

        // Never delete unrelated sessions on partial/keepalive writes.
        // Only delete omitted sessions on explicit fullSync with non-stale client revision.
        const incomingIds = new Set(uniqueSessionsMap.keys());
        if (isExplicitFullSync && parsedClientRevision !== null && parsedClientRevision >= currentRevision) {
          const removedIds = existingSessions
            .map((es) => es.id)
            .filter((id) => !incomingIds.has(id));
          if (removedIds.length > 0) {
            await tx.delete(sessions).where(and(eq(sessions.userId, userId), inArray(sessions.id, removedIds)));
            nonSessionMutated = true;
          }
        }

        const validRoles = new Set(['user', 'model', 'system', 'tool']);
        const seenMessageIds = new Set<string>();

        for (const s of uniqueSessionsMap.values()) {
          const incomingUpdatedMs = s.updatedAt ? new Date(s.updatedAt).getTime() : Date.now();
          const existingUpdatedMs = existingUpdatedMap.get(s.id);

          // Skip overwriting a session if the database already holds a strictly newer snapshot
          // (regardless of clientRevision, so an older snapshot with a bumped revision never clobbers newer edits).
          if (
            typeof existingUpdatedMs === 'number' &&
            Number.isFinite(incomingUpdatedMs) &&
            incomingUpdatedMs < existingUpdatedMs
          ) {
            staleSessionIds.push(s.id);
            continue;
          }

          // Cross-user session ownership check (defense in depth alongside RLS).
          // Do NOT echo foreign session IDs back in staleSessionIds/appliedSessionIds.
          const existingOwnerRows = await tx
            .select({ userId: sessions.userId })
            .from(sessions)
            .where(eq(sessions.id, s.id));
          if (existingOwnerRows.length > 0 && existingOwnerRows[0].userId !== userId) {
            skippedForeignSessionCount += 1;
            continue;
          }

          await tx.insert(sessions).values({
            id: s.id,
            userId,
            title: s.title || 'Chat Session',
            pinned: Boolean(s.pinned),
            updatedAt: Number.isFinite(incomingUpdatedMs) ? new Date(incomingUpdatedMs) : new Date(),
            createdAt: s.createdAt ? new Date(s.createdAt) : new Date(),
          }).onConflictDoUpdate({
            target: sessions.id,
            set: {
              title: sql`excluded.title`,
              pinned: sql`excluded.pinned`,
              updatedAt: sql`excluded.updated_at`,
            },
            setWhere: sql`${sessions.userId} = excluded.user_id`,
          });

          if (s.messages && Array.isArray(s.messages)) {
            // Load existing messages for this session to preserve omitted fields/metadata on partial/keepalive writes.
            const existingMsgs = await tx
              .select()
              .from(messages)
              .where(eq(messages.sessionId, s.id));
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

            // Cross-session message ID collision check: never reassign a message ID to another session or user.
            if (incomingMessageIds.length > 0) {
              const existingOwners = await tx
                .select({ id: messages.id, sessionId: messages.sessionId })
                .from(messages)
                .where(inArray(messages.id, incomingMessageIds));
              for (const row of existingOwners) {
                if (row.sessionId !== s.id) {
                  throw new CrossSessionMessageConflictError(row.id);
                }
              }
            }

            const baseBatchTimestampMs = Number.isFinite(incomingUpdatedMs) ? incomingUpdatedMs : Date.now();

            const msgsToInsert = rawCandidates.map(({ msgId, raw: m, hasAttachments, hasImageUrl, hasVideoUrl, hasModelUsed, hasRating }, idx) => {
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
              const mergedMeta = mergePersistedMessageMeta(
                existingMeta,
                m as unknown as Record<string, unknown>,
                { preserveOmitted: isPartialWrite },
              );

              // NOTE (R56.3): raw `thinkingContent` is NEVER persisted via encodeMessageMetaIntoAttachments.
              const encodedAttachments = encodeMessageMetaIntoAttachments(effectiveUserAttachments, mergedMeta);

              // Guarantee strictly monotonic per-message timestamps when omitted so ordering is deterministic.
              const createdAt = m.createdAt
                ? new Date(m.createdAt)
                : (existingMsg?.createdAt ? new Date(existingMsg.createdAt) : new Date(baseBatchTimestampMs + idx));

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

            if (msgsToInsert.length > 0) {
              await tx.insert(messages).values(msgsToInsert).onConflictDoUpdate({
                target: messages.id,
                set: {
                  // NEVER reassign sessionId on conflict (defense in depth against cross-session/user collision).
                  role: sql`excluded.role`,
                  content: sql`excluded.content`,
                  // Because existingMsg is loaded inside the FOR UPDATE transaction,
                  // omitted values are already merged and explicit null clears are honored.
                  modelUsed: sql`excluded.model_used`,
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
                setWhere: sql`${messages.sessionId} = excluded.session_id`,
              });
            }

            // Remove messages that were explicitly truncated/deleted in this newer authoritative session snapshot.
            // Never delete messages during partial/keepalive writes unless explicitly marked authoritative.
            const shouldPruneSessionMessages = !isPartialWrite || s.authoritativeMessages === true;
            if (shouldPruneSessionMessages) {
              const incomingMsgIdSet = new Set(incomingMessageIds);
              const removedMsgIds = existingMsgs.map((em) => em.id).filter((id) => !incomingMsgIdSet.has(id));
              if (removedMsgIds.length > 0) {
                await tx.delete(messages).where(and(eq(messages.sessionId, s.id), inArray(messages.id, removedMsgIds)));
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

      return {
        status: 200,
        // R2-06: Advance revision ONLY after transaction commit succeeds (returned to outer scope).
        commitRevision: parsedClientRevision !== null && acceptedWrite ? acceptedRevision : null,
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

    // R2-06: Update in-memory revision tracker STRICTLY AFTER PostgreSQL transaction commits.
    if (txResult.commitRevision !== null) {
      const prev = userStateRevisions.get(userId) || 0;
      if (txResult.commitRevision > prev) {
        userStateRevisions.set(userId, txResult.commitRevision);
      }
    }

    return res.status(txResult.status).json(txResult.body);
  } catch (e: any) {
    if (e instanceof CrossSessionMessageConflictError) {
      return sendSanitizedError(res, 409, 'MESSAGE_ID_CONFLICT', e.message, correlationId);
    }
    if (e instanceof CredentialConflictError) {
      return sendSanitizedError(res, 409, 'KEY_ID_CONFLICT', 'Credential identifier is unavailable.', correlationId);
    }
    if (e instanceof CredentialDecryptionError) {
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
    logSanitizedControllerError('PUT /user/state', correlationId, e);
    if (dbErr) {
      return sendSanitizedError(res, dbErr.status, dbErr.code, dbErr.message, correlationId);
    }
    return sendSanitizedError(res, 500, 'STATE_WRITE_FAILED', 'Unable to save state changes.', correlationId);
  }
});
