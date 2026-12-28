import { eq, and, sql, asc, inArray } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { messages, sessions, users } from '../../db/schema.js';
import { decodeMessageMetaFromAttachments, encodeMessageMetaIntoAttachments, isInternalMetaAttachment } from '../../../shared/streamingProtocol.js';
import {
  evaluateChatFinalSiblingWrite,
  evaluateGenerationFinality,
  isSuccessfulCompletedTerminalReplacement,
  mergePreservingModelAlias,
} from '../../../shared/persistenceDiagnostics.js';

export type InteractionType = 'CHAT' | 'AGENT' | 'UNKNOWN';
export type MessageRole = 'USER' | 'ASSISTANT' | 'SYSTEM' | 'TOOL' | 'UNKNOWN';
export type MessageKind =
  | 'USER_INPUT'
  | 'CHAT_RESPONSE'
  | 'AGENT_RESPONSE'
  | 'TOOL_CALL'
  | 'TOOL_RESULT'
  | 'PLAN_UPDATE'
  | 'EXECUTION_UPDATE'
  | 'ERROR'
  | 'UNKNOWN';

export type ResponseCode =
  | 'USER_INPUT'
  | 'CHAT_FINAL'
  | 'AGENT_FINAL'
  | 'AGENT_TOOL_RESULT'
  | 'AGENT_PLAN_UPDATE'
  | 'AGENT_ERROR'
  | 'CHAT_ERROR'
  | 'UNKNOWN';

export type Surface = 'CHAT' | 'AGENT' | 'TERMINAL' | 'PLANNING' | 'UNKNOWN';

export interface CanonicalMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'model' | 'system' | 'tool';
  content: string;
  modelUsed?: string | null;
  imageUrl?: string | null;
  videoUrl?: string | null;
  attachments?: unknown;
  rating?: number | null;
  interactionType: InteractionType;
  messageRole: MessageRole;
  messageKind: MessageKind;
  responseCode: ResponseCode;
  surface: Surface;
  executionId?: string | null;
  planId?: string | null;
  toolCallId?: string | null;
  parentMessageId?: string | null;
  createdAt: Date;
}

export interface CanonicalMessageEnvelope {
  messageId: string;
  sessionId: string;
  interactionType: InteractionType;
  role: MessageRole;
  kind: MessageKind;
  responseCode: ResponseCode;
  surface: Surface;
  content: string;
  modelUsed?: string | null;
  executionId?: string | null;
  planId?: string | null;
  toolCallId?: string | null;
  parentMessageId?: string | null;
  createdAt: string;
}

export function toCanonicalEnvelope(msg: CanonicalMessage): CanonicalMessageEnvelope {
  return {
    messageId: msg.id,
    sessionId: msg.sessionId,
    interactionType: msg.interactionType,
    role: msg.messageRole,
    kind: msg.messageKind,
    responseCode: msg.responseCode,
    surface: msg.surface,
    content: msg.content,
    modelUsed: msg.modelUsed,
    executionId: msg.executionId,
    planId: msg.planId,
    toolCallId: msg.toolCallId,
    parentMessageId: msg.parentMessageId,
    createdAt: msg.createdAt instanceof Date ? msg.createdAt.toISOString() : new Date(msg.createdAt).toISOString()
  };
}

export interface CanonicalMessageInput {
  id?: string;
  sessionId: string;
  userId?: string;
  role?: 'user' | 'model' | 'system' | 'tool';
  content: string;
  modelUsed?: string;
  imageUrl?: string;
  videoUrl?: string;
  attachments?: unknown;
  rating?: number;
  interactionType: InteractionType;
  messageRole: MessageRole;
  messageKind: MessageKind;
  responseCode?: ResponseCode;
  surface?: Surface;
  executionId?: string;
  planId?: string;
  toolCallId?: string;
  parentMessageId?: string;
  createdAt?: Date;
  preventDuplicateChatFinalForParent?: boolean;
  retryOfMessageId?: string;
  retryAttemptAt?: number;
}

export interface GetSessionMessagesOptions {
  interactionType?: InteractionType;
  surface?: Surface;
  limit?: number;
}

export type MessagePersistenceStatus =
  | 'persisted_db'
  | 'rejected_sibling'
  | 'rejected_finality'
  | 'memory_only_unavailable'
  | 'failed_db';

export interface MessagePersistenceResult {
  message: CanonicalMessage;
  persistedDurably: boolean;
  status: MessagePersistenceStatus;
  errorMessage?: string;
}

export type PersistenceDiagnosticEvent =
  | 'db_message_persist_failed'
  | 'unauthorized_session_access'
  | 'db_message_query_fallback'
  | 'session_check_failed'
  | 'db_message_delete_failed'
  | 'message_saved_ack_suppressed';

export type PersistenceDiagnosticOperation =
  | 'save_message'
  | 'get_session_messages'
  | 'ensure_session_exists'
  | 'delete_session_messages';

export type PersistenceFailureCategory =
  | 'connection_error'
  | 'timeout'
  | 'foreign_key_violation'
  | 'unique_violation'
  | 'constraint_violation'
  | 'auth_denied'
  | 'query_error'
  | 'unknown_db_error'
  | 'rejected_finality'
  | 'rejected_sibling'
  | 'memory_only_unavailable'
  | 'unverified_override'
  | 'failed_db';

export interface SafePersistenceDiagnostic {
  event: PersistenceDiagnosticEvent;
  operation: PersistenceDiagnosticOperation;
  retry?: boolean;
  failureCategory: PersistenceFailureCategory;
  sqlState?: string;
}

const REVIEWED_PG_SQLSTATES: ReadonlySet<string> = new Set([
  // Class 08 — Connection Exception
  '08000', '08001', '08003', '08004', '08006', '08007', '08P01',
  // Class 22 — Data Exception
  '22000', '22001', '22003', '22007', '22008', '22012', '22P02',
  // Class 23 — Integrity Constraint Violation
  '23000', '23001', '23502', '23503', '23505', '23514', '23P01',
  // Class 25 — Invalid Transaction State
  '25000', '25001', '25006', '25P02',
  // Class 28 — Invalid Authorization Specification
  '28000', '28P01',
  // Class 40 — Transaction Rollback
  '40001', '40002', '40003', '40P01',
  // Class 42 — Syntax Error or Access Rule Violation
  '42501', '42601', '42702', '42703', '42P01', '42P02',
  // Class 53 — Insufficient Resources
  '53100', '53200', '53300',
  // Class 54 — Program Limit Exceeded
  '54000', '54001', '54011', '54023',
  // Class 55 — Object Not In Prerequisite State
  '55P03',
  // Class 57 — Operator Intervention
  '57014', '57P01', '57P02', '57P03',
]);

const ALLOWED_FAILURE_CATEGORIES: ReadonlySet<string> = new Set<PersistenceFailureCategory>([
  'connection_error',
  'timeout',
  'foreign_key_violation',
  'unique_violation',
  'constraint_violation',
  'auth_denied',
  'query_error',
  'unknown_db_error',
  'rejected_finality',
  'rejected_sibling',
  'memory_only_unavailable',
  'unverified_override',
  'failed_db',
]);

/**
 * Extracts strictly a reviewed PostgreSQL SQLSTATE code from the error or its immediate cause.
 * Rejects Node.js transport error codes (e.g. EPIPE) and arbitrary 5-character codes (e.g. X9Q7Z).
 * Never returns raw error messages, details, queries, params, or connection strings.
 */
export function extractSafeSqlState(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const rec = err as { code?: unknown; cause?: unknown };
  if (typeof rec.code === 'string' && REVIEWED_PG_SQLSTATES.has(rec.code)) {
    return rec.code;
  }
  if (rec.cause && typeof rec.cause === 'object' && rec.cause !== err) {
    const causeCode = (rec.cause as { code?: unknown }).code;
    if (typeof causeCode === 'string' && REVIEWED_PG_SQLSTATES.has(causeCode)) {
      return causeCode;
    }
  }
  return undefined;
}

/**
 * Maps an arbitrary database/runtime error to a bounded allowlisted failure category
 * without ever propagating raw messages, identifiers, SQL, or secrets.
 */
export function classifyPersistenceFailure(err: unknown): PersistenceFailureCategory {
  const sqlState = extractSafeSqlState(err);
  if (sqlState) {
    if (sqlState.startsWith('08')) return 'connection_error';
    if (sqlState === '57014') return 'timeout';
    if (sqlState === '23503') return 'foreign_key_violation';
    if (sqlState === '23505') return 'unique_violation';
    if (sqlState.startsWith('23')) return 'constraint_violation';
    if (sqlState === '42501' || sqlState === '28P01' || sqlState === '28000') return 'auth_denied';
    if (sqlState.startsWith('42') || sqlState.startsWith('22')) return 'query_error';
  }
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; name?: unknown; cause?: unknown };
    const code = typeof rec.code === 'string'
      ? rec.code
      : rec.cause && typeof rec.cause === 'object' && typeof (rec.cause as { code?: unknown }).code === 'string'
        ? (rec.cause as { code: string }).code
        : '';
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ECONNRESET' || code === 'EPIPE') {
      return 'connection_error';
    }
    if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || rec.name === 'TimeoutError' || rec.name === 'AbortError') {
      return 'timeout';
    }
  }
  return 'unknown_db_error';
}

export function sanitizePersistenceErrorCode(
  rawErrorMessage: unknown,
  fallbackStatus?: string,
): PersistenceFailureCategory {
  if (typeof rawErrorMessage === 'string') {
    const trimmed = rawErrorMessage.trim();
    if (ALLOWED_FAILURE_CATEGORIES.has(trimmed)) {
      return trimmed as PersistenceFailureCategory;
    }
    const prefixMatch = /^db_persistence_(?:retry_)?failed:([a-z_]+)$/.exec(trimmed);
    if (prefixMatch && ALLOWED_FAILURE_CATEGORIES.has(prefixMatch[1])) {
      return prefixMatch[1] as PersistenceFailureCategory;
    }
  }
  if (typeof fallbackStatus === 'string' && ALLOWED_FAILURE_CATEGORIES.has(fallbackStatus)) {
    return fallbackStatus as PersistenceFailureCategory;
  }
  return 'unknown_db_error';
}

export function formatSafePersistenceErrorCode(
  failureCategory: PersistenceFailureCategory,
  retry: boolean,
): string {
  const safeCategory = ALLOWED_FAILURE_CATEGORIES.has(failureCategory) ? failureCategory : 'unknown_db_error';
  return retry ? `db_persistence_retry_failed:${safeCategory}` : `db_persistence_failed:${safeCategory}`;
}

/**
 * Builds a flat, strictly allowlisted diagnostic object safe for server logs (PRC-02.5 F01).
 */
export function buildSafePersistenceDiagnostic(params: {
  event: PersistenceDiagnosticEvent;
  operation: PersistenceDiagnosticOperation;
  retry?: boolean;
  failureCategory: PersistenceFailureCategory;
  err?: unknown;
}): SafePersistenceDiagnostic {
  const sqlState = params.err !== undefined ? extractSafeSqlState(params.err) : undefined;
  return {
    event: params.event,
    operation: params.operation,
    ...(typeof params.retry === 'boolean' ? { retry: params.retry } : {}),
    failureCategory: ALLOWED_FAILURE_CATEGORIES.has(params.failureCategory) ? params.failureCategory : 'unknown_db_error',
    ...(sqlState ? { sqlState } : {}),
  };
}

/**
 * Canonical Conversation Message Service
 * Single authoritative persistence and retrieval service for all conversational
 * interactions across both normal Chat and Workspace Agent representations.
 */
export class ConversationMessageService {
  private inMemoryMessages: Map<string, CanonicalMessage[]> = new Map();
  private dbAvailable: boolean = true;
  private lastDbCheck: number = 0;

  private isDbUsable(): boolean {
    if (!this.dbAvailable && Date.now() - this.lastDbCheck < 30000) {
      return false;
    }
    return true;
  }

  /**
   * Persists a canonical message idempotently with durable in-memory caching and database sync.
   * Backward-compatible wrapper returning only the canonical message record.
   */
  public async saveMessage(input: CanonicalMessageInput): Promise<CanonicalMessage> {
    const outcome = await this.saveMessageWithOutcome(input);
    return outcome.message;
  }

  /**
   * Persists a canonical message and reports truthful PostgreSQL durability status.
   * Callers that emit durable persistence acknowledgements (e.g. SSE `message_saved`)
   * MUST check `persistedDurably === true && status === 'persisted_db' && message.id === expectedId`.
   */
  public async saveMessageWithOutcome(input: CanonicalMessageInput): Promise<MessagePersistenceResult> {
    if (!input.sessionId) {
      throw new Error('sessionId is required to persist a conversation message');
    }

    const messageId = input.id || `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let role: 'user' | 'model' | 'system' | 'tool' = 'user';
    if (input.role === 'model' || (input.role as string) === 'assistant' || input.messageRole === 'ASSISTANT') {
      role = 'model';
    } else if (input.role === 'system' || input.messageRole === 'SYSTEM') {
      role = 'system';
    } else if (input.role === 'tool' || input.messageRole === 'TOOL') {
      role = 'tool';
    } else {
      role = 'user';
    }

    const interactionType: InteractionType = input.interactionType || 'UNKNOWN';
    const messageRole: MessageRole = input.messageRole || (role === 'model' ? 'ASSISTANT' : 'USER');
    const messageKind: MessageKind = input.messageKind || (messageRole === 'USER' ? 'USER_INPUT' : interactionType === 'AGENT' ? 'AGENT_RESPONSE' : 'CHAT_RESPONSE');
    let responseCode: ResponseCode = input.responseCode || (messageRole === 'USER' ? 'USER_INPUT' : interactionType === 'AGENT' ? 'AGENT_FINAL' : 'CHAT_FINAL');

    // Enforce compatibility with DB check constraint chk_interaction_response_compatibility
    if (interactionType === 'CHAT' && (responseCode === 'AGENT_FINAL' || responseCode === 'AGENT_TOOL_RESULT' || responseCode === 'AGENT_PLAN_UPDATE' || responseCode === 'AGENT_ERROR')) {
      responseCode = responseCode === 'AGENT_ERROR' ? 'CHAT_ERROR' : 'CHAT_FINAL';
    } else if (interactionType === 'AGENT' && (responseCode === 'CHAT_FINAL' || responseCode === 'CHAT_ERROR')) {
      responseCode = responseCode === 'CHAT_ERROR' ? 'AGENT_ERROR' : 'AGENT_FINAL';
    }

    const surface: Surface = input.surface || (interactionType === 'AGENT' ? 'AGENT' : 'CHAT');
    const createdAt = input.createdAt || new Date();

    // Encode optional retry lineage metadata inside existing __dgMeta attachments JSONB (zero schema migration).
    const baseIncomingAttachments = Array.isArray(input.attachments) ? input.attachments : [];
    const baseIncomingMeta = decodeMessageMetaFromAttachments(baseIncomingAttachments);
    const hasRetryMetaOverride =
      (typeof input.retryOfMessageId === 'string' && input.retryOfMessageId.trim().length > 0 && !baseIncomingMeta.retryOfMessageId) ||
      (typeof input.retryAttemptAt === 'number' && Number.isFinite(input.retryAttemptAt) && input.retryAttemptAt > 0 && !baseIncomingMeta.retryAttemptAt);
    const normalizedAttachments = hasRetryMetaOverride
      ? encodeMessageMetaIntoAttachments(baseIncomingAttachments, {
          ...baseIncomingMeta,
          ...(typeof input.retryOfMessageId === 'string' && input.retryOfMessageId.trim().length > 0
            ? { retryOfMessageId: input.retryOfMessageId.trim().slice(0, 255) }
            : {}),
          ...(typeof input.retryAttemptAt === 'number' && Number.isFinite(input.retryAttemptAt) && input.retryAttemptAt > 0
            ? { retryAttemptAt: Math.floor(input.retryAttemptAt) }
            : {}),
        })
      : baseIncomingAttachments;

    const canonicalMsg: CanonicalMessage = {
      id: messageId,
      sessionId: input.sessionId,
      role,
      content: input.content || '',
      modelUsed: input.modelUsed || null,
      imageUrl: input.imageUrl || null,
      videoUrl: input.videoUrl || null,
      attachments: normalizedAttachments,
      rating: typeof input.rating === 'number' ? input.rating : null,
      interactionType,
      messageRole,
      messageKind,
      responseCode,
      surface,
      executionId: input.executionId || null,
      planId: input.planId || null,
      toolCallId: input.toolCallId || null,
      parentMessageId: input.parentMessageId || null,
      createdAt
    };

    const incomingMeta = decodeMessageMetaFromAttachments(normalizedAttachments);
    const shouldCheckChatFinalSibling =
      input.preventDuplicateChatFinalForParent === true &&
      interactionType === 'CHAT' &&
      messageRole === 'ASSISTANT' &&
      responseCode === 'CHAT_FINAL' &&
      Boolean(input.parentMessageId);

    const isStoppedMessage = (attachments: unknown): boolean => {
      const meta = decodeMessageMetaFromAttachments(attachments);
      return meta.stopped === true || meta.generationPhase === 'stopped';
    };

    const applyInMemoryCommit = (replacedSiblingId?: string): CanonicalMessage => {
      const existingList = this.inMemoryMessages.get(input.sessionId) || [];
      const sessionList = replacedSiblingId
        ? existingList.filter((m) => m.id !== replacedSiblingId)
        : [...existingList];
      const existingIndex = sessionList.findIndex((m) => m.id === messageId);
      if (existingIndex >= 0) {
        const existingInMem = sessionList[existingIndex];
        const existingMeta = decodeMessageMetaFromAttachments(existingInMem.attachments);
        const finality = evaluateGenerationFinality(existingMeta, {
          stopped: incomingMeta.stopped,
          generationId: incomingMeta.generationId,
          generationPhase: incomingMeta.generationPhase,
        });
        if (!finality.allowOverwrite) {
          return existingInMem;
        }
        const preservedMeta = normalizedAttachments.some((a) => isInternalMetaAttachment(a))
          ? normalizedAttachments
          : (Array.isArray(existingInMem.attachments) ? existingInMem.attachments : []);
        const mergedMessage: CanonicalMessage = {
          ...existingInMem,
          ...canonicalMsg,
          modelUsed: mergePreservingModelAlias(existingInMem.modelUsed, canonicalMsg.modelUsed),
          attachments: normalizedAttachments.length > 0 ? normalizedAttachments : preservedMeta,
        };
        sessionList[existingIndex] = mergedMessage;
        this.inMemoryMessages.set(input.sessionId, sessionList);
        return mergedMessage;
      }
      sessionList.push(canonicalMsg);
      this.inMemoryMessages.set(input.sessionId, sessionList);
      return canonicalMsg;
    };

    const mapDbRowToCanonical = (row: any): CanonicalMessage => ({
      id: row.id,
      sessionId: row.sessionId,
      role: row.role,
      content: row.content,
      modelUsed: row.modelUsed,
      imageUrl: row.imageUrl,
      videoUrl: row.videoUrl,
      attachments: row.attachments,
      rating: row.rating,
      interactionType: (row.interactionType || 'UNKNOWN') as InteractionType,
      messageRole: (row.messageRole || 'ASSISTANT') as MessageRole,
      messageKind: (row.messageKind || 'UNKNOWN') as MessageKind,
      responseCode: (row.responseCode || 'UNKNOWN') as ResponseCode,
      surface: (row.surface || 'UNKNOWN') as Surface,
      executionId: row.executionId,
      planId: row.planId,
      toolCallId: row.toolCallId,
      parentMessageId: row.parentMessageId,
      createdAt: row.createdAt ? new Date(row.createdAt) : new Date(),
    });

    // Offline / DB-unavailable fallback mode: evaluate sibling policy and finality directly in memory.
    if (!this.isDbUsable()) {
      const memList = this.inMemoryMessages.get(input.sessionId) || [];
      const existingIndex = memList.findIndex((m) => m.id === messageId);
      if (shouldCheckChatFinalSibling && existingIndex === -1) {
        const existingSibling = memList.find(
          (m) =>
            m.id !== messageId &&
            m.interactionType === 'CHAT' &&
            m.messageRole === 'ASSISTANT' &&
            m.responseCode === 'CHAT_FINAL' &&
            m.parentMessageId === input.parentMessageId &&
            !isStoppedMessage(m.attachments),
        );
        if (existingSibling) {
          const existingSiblingMeta = decodeMessageMetaFromAttachments(existingSibling.attachments);
          const decision = evaluateChatFinalSiblingWrite(
            {
              id: existingSibling.id,
              generationId: existingSiblingMeta.generationId,
              retryOfMessageId: existingSiblingMeta.retryOfMessageId,
              retryAttemptAt: existingSiblingMeta.retryAttemptAt,
              createdAtMs: existingSibling.createdAt ? new Date(existingSibling.createdAt).getTime() : null,
            },
            {
              id: messageId,
              generationId: incomingMeta.generationId,
              retryOfMessageId: incomingMeta.retryOfMessageId ?? input.retryOfMessageId ?? null,
              retryAttemptAt: incomingMeta.retryAttemptAt ?? input.retryAttemptAt ?? null,
              generationPhase: incomingMeta.generationPhase ?? null,
              stopped: incomingMeta.stopped === true || incomingMeta.generationPhase === 'stopped',
              stoppedReason: incomingMeta.stoppedReason ?? null,
              error: incomingMeta.error ?? null,
              errorStatus: typeof incomingMeta.errorStatus === 'number' ? incomingMeta.errorStatus : null,
              messageKind,
              responseCode,
              createdAtMs: createdAt.getTime(),
            },
          );
          if (decision.action === 'replace_existing_with_retry') {
            const terminalCheck = isSuccessfulCompletedTerminalReplacement({
              role,
              messageRole,
              interactionType,
              messageKind,
              responseCode,
              generationPhase: incomingMeta.generationPhase ?? null,
              stopped: incomingMeta.stopped === true || incomingMeta.generationPhase === 'stopped',
              stoppedReason: incomingMeta.stoppedReason ?? null,
              error: incomingMeta.error ?? null,
              errorStatus: typeof incomingMeta.errorStatus === 'number' ? incomingMeta.errorStatus : null,
            });
            if (!terminalCheck.ok) {
              return {
                message: existingSibling,
                persistedDurably: false,
                status: 'memory_only_unavailable',
              };
            }
            return {
              message: applyInMemoryCommit(existingSibling.id),
              persistedDurably: false,
              status: 'memory_only_unavailable',
            };
          }
          return {
            message: existingSibling,
            persistedDurably: false,
            status: 'memory_only_unavailable',
          };
        }
      }
      return {
        message: applyInMemoryCommit(),
        persistedDurably: false,
        status: 'memory_only_unavailable',
      };
    }

    // DB-usable path: persist to PostgreSQL FIRST and only mutate in-memory cache strictly
    // after the transaction commits (never leave rejected/rolled-back writes in cache).
    const hasExplicitIncomingAttachments = normalizedAttachments.length > 0;
    const rowValues = {
      id: messageId,
      sessionId: input.sessionId,
      role,
      content: input.content || '',
      modelUsed: input.modelUsed || null,
      imageUrl: input.imageUrl || null,
      videoUrl: input.videoUrl || null,
      attachments: normalizedAttachments,
      rating: typeof input.rating === 'number' ? input.rating : null,
      interactionType,
      messageRole,
      messageKind,
      responseCode,
      surface,
      executionId: input.executionId || null,
      planId: input.planId || null,
      toolCallId: input.toolCallId || null,
      parentMessageId: input.parentMessageId || null,
      createdAt
    };

    // R7-03 (Incident D): Guard ON CONFLICT DO UPDATE so a server-side completion flush:
    // 1. NEVER reassigns a message across sessions (`messages.session_id = excluded.session_id`).
    // 2. NEVER overwrites a row that already carries durable stopped metadata (`__dgMeta.stopped = true`
    //    or `generationPhase = 'stopped'`).
    // 3. NEVER wipes existing `messages.attachments` metadata with an empty `[]` array.
    const notStoppedGuardSql = sql`${messages.sessionId} = excluded.session_id AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(COALESCE(${messages.attachments}, '[]'::jsonb)) = 'array'
             THEN COALESCE(${messages.attachments}, '[]'::jsonb)
             ELSE '[]'::jsonb
        END
      ) AS elem
      WHERE (elem->>'__dgMeta') = '1'
        AND ((elem->>'stopped') = 'true' OR (elem->>'generationPhase') = 'stopped')
    )`;
    const attachmentsUpdateSql = hasExplicitIncomingAttachments
      ? sql`excluded.attachments`
      : sql`CASE WHEN jsonb_typeof(COALESCE(${messages.attachments}, '[]'::jsonb)) = 'array' AND jsonb_array_length(COALESCE(${messages.attachments}, '[]'::jsonb)) > 0 THEN ${messages.attachments} ELSE excluded.attachments END`;

    const modelUsedUpdateSql = sql`CASE
      WHEN excluded.model_used IS NULL OR excluded.model_used = '' THEN ${messages.modelUsed}
      WHEN ${messages.modelUsed} IS NOT NULL
           AND position(' (' in ${messages.modelUsed}) > 0
           AND position(' (' in excluded.model_used) = 0
           AND split_part(${messages.modelUsed}, ' (', 1) = excluded.model_used
      THEN ${messages.modelUsed}
      ELSE excluded.model_used
    END`;

    try {
      await this.ensureSessionExists(input.sessionId, input.userId);
      if (shouldCheckChatFinalSibling && input.parentMessageId) {
        const siblingLockKey = `${input.sessionId}:${input.parentMessageId}`;
        const txOutcome = await db.transaction(async (tx) => {
          // Lock the session row FIRST to match UserController lock ordering (prevents cross-writer deadlocks),
          // then take the scoped advisory lock for this (sessionId, parentMessageId) turn.
          await tx.execute(sql`SELECT id FROM sessions WHERE id = ${input.sessionId} FOR NO KEY UPDATE`);
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${siblingLockKey}))`);
          const existingRows = await tx
            .select()
            .from(messages)
            .where(
              and(
                eq(messages.sessionId, input.sessionId),
                eq(messages.parentMessageId, input.parentMessageId!),
                eq(messages.interactionType, 'CHAT'),
                eq(messages.responseCode, 'CHAT_FINAL'),
                sql`${messages.id} <> ${messageId}`,
                sql`NOT EXISTS (
                  SELECT 1 FROM jsonb_array_elements(
                    CASE WHEN jsonb_typeof(COALESCE(${messages.attachments}, '[]'::jsonb)) = 'array'
                         THEN COALESCE(${messages.attachments}, '[]'::jsonb)
                         ELSE '[]'::jsonb
                    END
                  ) AS elem
                  WHERE (elem->>'__dgMeta') = '1'
                    AND ((elem->>'stopped') = 'true' OR (elem->>'generationPhase') = 'stopped')
                )`,
              ),
            );
          const replacedIds: string[] = [];
          for (const existingRow of existingRows) {
            const existingRowMeta = decodeMessageMetaFromAttachments(existingRow.attachments);
            const decision = evaluateChatFinalSiblingWrite(
              {
                id: existingRow.id,
                generationId: existingRowMeta.generationId,
                retryOfMessageId: existingRowMeta.retryOfMessageId,
                retryAttemptAt: existingRowMeta.retryAttemptAt,
                createdAtMs: existingRow.createdAt ? new Date(existingRow.createdAt).getTime() : null,
              },
              {
                id: messageId,
                generationId: incomingMeta.generationId,
                retryOfMessageId: incomingMeta.retryOfMessageId ?? input.retryOfMessageId ?? null,
                retryAttemptAt: incomingMeta.retryAttemptAt ?? input.retryAttemptAt ?? null,
                generationPhase: incomingMeta.generationPhase ?? null,
                stopped: incomingMeta.stopped === true || incomingMeta.generationPhase === 'stopped',
                stoppedReason: incomingMeta.stoppedReason ?? null,
                error: incomingMeta.error ?? null,
                errorStatus: typeof incomingMeta.errorStatus === 'number' ? incomingMeta.errorStatus : null,
                messageKind,
                responseCode,
                createdAtMs: createdAt.getTime(),
              },
            );
            if (decision.action === 'replace_existing_with_retry') {
              const terminalCheck = isSuccessfulCompletedTerminalReplacement({
                role,
                messageRole,
                interactionType,
                messageKind,
                responseCode,
                generationPhase: incomingMeta.generationPhase ?? null,
                stopped: incomingMeta.stopped === true || incomingMeta.generationPhase === 'stopped',
                stoppedReason: incomingMeta.stoppedReason ?? null,
                error: incomingMeta.error ?? null,
                errorStatus: typeof incomingMeta.errorStatus === 'number' ? incomingMeta.errorStatus : null,
              });
              if (!terminalCheck.ok) {
                return { kind: 'rejected' as const, winner: existingRow };
              }
              replacedIds.push(existingRow.id);
            } else {
              return { kind: 'rejected' as const, winner: existingRow };
            }
          }
          if (replacedIds.length > 0) {
            await tx
              .delete(messages)
              .where(
                and(
                  eq(messages.sessionId, input.sessionId),
                  inArray(messages.id, replacedIds),
                  eq(messages.role, 'model'),
                  eq(messages.messageRole, 'ASSISTANT'),
                  eq(messages.interactionType, 'CHAT'),
                ),
              );
          }
          const upsertedRows = await tx.insert(messages).values(rowValues).onConflictDoUpdate({
            target: messages.id,
            set: {
              content: sql`excluded.content`,
              modelUsed: modelUsedUpdateSql,
              imageUrl: sql`COALESCE(excluded.image_url, messages.image_url)`,
              videoUrl: sql`COALESCE(excluded.video_url, messages.video_url)`,
              attachments: attachmentsUpdateSql,
              rating: sql`COALESCE(excluded.rating, messages.rating)`,
              interactionType: sql`excluded.interaction_type`,
              messageRole: sql`excluded.message_role`,
              messageKind: sql`excluded.message_kind`,
              responseCode: sql`excluded.response_code`,
              surface: sql`COALESCE(excluded.surface, messages.surface)`,
              executionId: sql`COALESCE(excluded.execution_id, messages.execution_id)`,
              planId: sql`COALESCE(excluded.plan_id, messages.plan_id)`,
              toolCallId: sql`COALESCE(excluded.tool_call_id, messages.tool_call_id)`,
              parentMessageId: sql`COALESCE(excluded.parent_message_id, messages.parent_message_id)`
            },
            setWhere: notStoppedGuardSql,
          }).returning({ id: messages.id });
          const upsertedMatched = Array.isArray(upsertedRows) && upsertedRows.some((r) => r?.id === messageId);
          if (!upsertedMatched && replacedIds.length > 0) {
            throw new Error('RETRY_UPSERT_BLOCKED_BY_FINALITY');
          }
          const [persisted] = await tx
            .select()
            .from(messages)
            .where(and(eq(messages.id, messageId), eq(messages.sessionId, input.sessionId)))
            .limit(1);
          return {
            kind: 'committed' as const,
            replacedIds,
            persisted: persisted || null,
            upsertedMatched,
          };
        });

        this.dbAvailable = true;
        if (txOutcome.kind === 'rejected') {
          const winner = mapDbRowToCanonical(txOutcome.winner);
          const list = (this.inMemoryMessages.get(input.sessionId) || []).filter((m) => m.id !== messageId);
          if (!list.some((m) => m.id === winner.id)) list.push(winner);
          this.inMemoryMessages.set(input.sessionId, list);
          return {
            message: winner,
            persistedDurably: false,
            status: 'rejected_sibling',
          };
        }
        if (!txOutcome.upsertedMatched || !txOutcome.persisted || txOutcome.persisted.id !== messageId) {
          const existingCanonical = txOutcome.persisted ? mapDbRowToCanonical(txOutcome.persisted) : null;
          if (existingCanonical) {
            const list = (this.inMemoryMessages.get(input.sessionId) || []).filter((m) => m.id !== messageId);
            list.push(existingCanonical);
            this.inMemoryMessages.set(input.sessionId, list);
          }
          return {
            message: existingCanonical || canonicalMsg,
            persistedDurably: false,
            status: txOutcome.upsertedMatched ? 'failed_db' : 'rejected_finality',
          };
        }
        const replacedSet = new Set(txOutcome.replacedIds);
        const committed = mapDbRowToCanonical(txOutcome.persisted);
        const filtered = (this.inMemoryMessages.get(input.sessionId) || []).filter(
          (m) => !replacedSet.has(m.id) && m.id !== messageId,
        );
        filtered.push(committed);
        this.inMemoryMessages.set(input.sessionId, filtered);
        return {
          message: committed,
          persistedDurably: true,
          status: 'persisted_db',
        };
      }

      const upsertedRows = await db.insert(messages).values(rowValues).onConflictDoUpdate({
        target: messages.id,
        set: {
          content: sql`excluded.content`,
          modelUsed: modelUsedUpdateSql,
          imageUrl: sql`COALESCE(excluded.image_url, messages.image_url)`,
          videoUrl: sql`COALESCE(excluded.video_url, messages.video_url)`,
          attachments: attachmentsUpdateSql,
          rating: sql`COALESCE(excluded.rating, messages.rating)`,
          interactionType: sql`excluded.interaction_type`,
          messageRole: sql`excluded.message_role`,
          messageKind: sql`excluded.message_kind`,
          responseCode: sql`excluded.response_code`,
          surface: sql`COALESCE(excluded.surface, messages.surface)`,
          executionId: sql`COALESCE(excluded.execution_id, messages.execution_id)`,
          planId: sql`COALESCE(excluded.plan_id, messages.plan_id)`,
          toolCallId: sql`COALESCE(excluded.tool_call_id, messages.tool_call_id)`,
          parentMessageId: sql`COALESCE(excluded.parent_message_id, messages.parent_message_id)`
        },
        setWhere: notStoppedGuardSql,
      }).returning({ id: messages.id });
      this.dbAvailable = true;
      if (!Array.isArray(upsertedRows) || !upsertedRows.some((r) => r?.id === messageId)) {
        const existingInMem = (this.inMemoryMessages.get(input.sessionId) || []).find((m) => m.id === messageId);
        return {
          message: existingInMem || canonicalMsg,
          persistedDurably: false,
          status: 'rejected_finality',
        };
      }
      return {
        message: applyInMemoryCommit(),
        persistedDurably: true,
        status: 'persisted_db',
      };
    } catch (insertErr: any) {
      if (insertErr instanceof Error && insertErr.message === 'RETRY_UPSERT_BLOCKED_BY_FINALITY') {
        this.dbAvailable = true;
        return {
          message: canonicalMsg,
          persistedDurably: false,
          status: 'rejected_finality',
        };
      }
      // If error is foreign key violation on session_id, re-ensure session and retry once
      if (insertErr?.code === '23503' && String(insertErr?.detail || insertErr?.message).includes('sessions')) {
        try {
          await this.ensureSessionExists(input.sessionId, input.userId);
          const retryRows = await db.insert(messages).values(rowValues).onConflictDoUpdate({
            target: messages.id,
            set: {
              content: sql`excluded.content`,
              modelUsed: modelUsedUpdateSql,
              attachments: attachmentsUpdateSql,
              interactionType: sql`excluded.interaction_type`,
              messageRole: sql`excluded.message_role`,
              messageKind: sql`excluded.message_kind`,
              responseCode: sql`excluded.response_code`
            },
            setWhere: notStoppedGuardSql,
          }).returning({ id: messages.id });
          this.dbAvailable = true;
          if (!Array.isArray(retryRows) || !retryRows.some((r) => r?.id === messageId)) {
            const existingInMem = (this.inMemoryMessages.get(input.sessionId) || []).find((m) => m.id === messageId);
            return {
              message: existingInMem || canonicalMsg,
              persistedDurably: false,
              status: 'rejected_finality',
            };
          }
          return {
            message: applyInMemoryCommit(),
            persistedDurably: true,
            status: 'persisted_db',
          };
        } catch (retryErr: any) {
          this.dbAvailable = false;
          this.lastDbCheck = Date.now();
          const failureCategory = classifyPersistenceFailure(retryErr);
          console.warn(
            '[ConversationMessageService] Persistence diagnostic:',
            buildSafePersistenceDiagnostic({
              event: 'db_message_persist_failed',
              operation: 'save_message',
              retry: true,
              failureCategory,
              err: retryErr,
            }),
          );
          return {
            message: canonicalMsg,
            persistedDurably: false,
            status: 'failed_db',
            errorMessage: formatSafePersistenceErrorCode(failureCategory, true),
          };
        }
      }
      this.dbAvailable = false;
      this.lastDbCheck = Date.now();
      const failureCategory = classifyPersistenceFailure(insertErr);
      console.warn(
        '[ConversationMessageService] Persistence diagnostic:',
        buildSafePersistenceDiagnostic({
          event: 'db_message_persist_failed',
          operation: 'save_message',
          retry: false,
          failureCategory,
          err: insertErr,
        }),
      );
      return {
        message: canonicalMsg,
        persistedDurably: false,
        status: 'failed_db',
        errorMessage: formatSafePersistenceErrorCode(failureCategory, false),
      };
    }
  }

  /**
   * Retrieves messages for a session in chronological order, with optional user scoping.
   */
  public async getSessionMessages(
    sessionId: string,
    userId?: string,
    options?: GetSessionMessagesOptions
  ): Promise<CanonicalMessage[]> {
    if (!sessionId) return [];

    let dbMessages: CanonicalMessage[] = [];
    let dbReadSucceeded = false;

    if (this.isDbUsable()) {
      try {
        // Optional user isolation check
        if (userId && userId !== 'default_user') {
          const sessionRow = await db.select({ userId: sessions.userId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
          if (sessionRow.length > 0 && sessionRow[0].userId !== userId && sessionRow[0].userId !== '00000000-0000-0000-0000-000000000000') {
            console.warn(
              '[ConversationMessageService] Persistence diagnostic:',
              buildSafePersistenceDiagnostic({
                event: 'unauthorized_session_access',
                operation: 'get_session_messages',
                failureCategory: 'auth_denied',
              }),
            );
            return [];
          }
        }

        const conditions = [eq(messages.sessionId, sessionId)];
        if (options?.interactionType) {
          conditions.push(eq(messages.interactionType, options.interactionType));
        }
        if (options?.surface) {
          conditions.push(eq(messages.surface, options.surface));
        }

        let query = db
          .select()
          .from(messages)
          .where(and(...conditions))
          .orderBy(asc(messages.createdAt));

        if (options?.limit && options.limit > 0) {
          query = query.limit(options.limit) as any;
        }

        const rows = await query;
        this.dbAvailable = true;
        dbReadSucceeded = true;

        dbMessages = rows.map((r) => ({
          id: r.id,
          sessionId: r.sessionId,
          role: r.role,
          content: r.content,
          modelUsed: r.modelUsed,
          imageUrl: r.imageUrl,
          videoUrl: r.videoUrl,
          attachments: r.attachments,
          rating: r.rating,
          interactionType: (r.interactionType || 'UNKNOWN') as InteractionType,
          messageRole: (r.messageRole || (r.role === 'model' ? 'ASSISTANT' : 'USER')) as MessageRole,
          messageKind: (r.messageKind || 'UNKNOWN') as MessageKind,
          responseCode: (r.responseCode || 'UNKNOWN') as ResponseCode,
          surface: (r.surface || 'UNKNOWN') as Surface,
          executionId: r.executionId,
          planId: r.planId,
          toolCallId: r.toolCallId,
          parentMessageId: r.parentMessageId,
          createdAt: r.createdAt ? new Date(r.createdAt) : new Date()
        }));
      } catch (dbErr) {
        this.dbAvailable = false;
        this.lastDbCheck = Date.now();
        console.warn(
          '[ConversationMessageService] Persistence diagnostic:',
          buildSafePersistenceDiagnostic({
            event: 'db_message_query_fallback',
            operation: 'get_session_messages',
            failureCategory: classifyPersistenceFailure(dbErr),
            err: dbErr,
          }),
        );
      }
    }

    // When PostgreSQL read succeeded, treat DB as authoritative so deleted/superseded rows
    // can NEVER be resurrected or overwritten by stale in-memory cache entries (PRC-02-F02).
    if (dbReadSucceeded) {
      if (!options?.interactionType && !options?.surface && !options?.limit) {
        this.inMemoryMessages.set(sessionId, dbMessages);
      }
      return dbMessages;
    }

    let allMessages = [...(this.inMemoryMessages.get(sessionId) || [])].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );

    if (options?.interactionType) {
      allMessages = allMessages.filter((m) => m.interactionType === options.interactionType);
    }
    if (options?.surface) {
      allMessages = allMessages.filter((m) => m.surface === options.surface);
    }
    if (options?.limit && options.limit > 0) {
      allMessages = allMessages.slice(0, options.limit);
    }

    return allMessages;
  }

  /**
   * Ensures that a session record exists in the database to satisfy foreign key constraints.
   */
  public async ensureSessionExists(sessionId: string, userId?: string): Promise<string> {
    if (!sessionId) return '00000000-0000-0000-0000-000000000000';
    try {
      const existingSession = await db.select({ id: sessions.id, userId: sessions.userId })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .limit(1);

      if (existingSession.length > 0) {
        return existingSession[0].userId;
      }

      // Session does not exist in DB yet. Resolve a valid user ID that exists in users table.
      let validUserId = '00000000-0000-0000-0000-000000000000';
      const isCandidateUuid = userId && typeof userId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId);

      if (isCandidateUuid) {
        try {
          const userFound = await db.select({ id: users.id })
            .from(users)
            .where(eq(users.id, userId))
            .limit(1);

          if (userFound.length > 0) {
            validUserId = userId;
          } else {
            // User does not exist yet; insert guest user record
            await db.insert(users).values({
              id: userId,
              email: `user_${userId.slice(0, 8)}@devgenie.local`,
              passwordHash: '$2a$10$defaultguestfallbackhash0000000000000000000000000000',
              role: 'USER'
            }).onConflictDoNothing();
            validUserId = userId;
          }
        } catch {
          // Fall through to resolve existing user
        }
      }

      // If validUserId is still default or candidate wasn't valid UUID
      if (validUserId === '00000000-0000-0000-0000-000000000000') {
        try {
          const guestFound = await db.select({ id: users.id })
            .from(users)
            .where(eq(users.id, '00000000-0000-0000-0000-000000000000'))
            .limit(1);

          if (guestFound.length > 0) {
            validUserId = guestFound[0].id;
          } else {
            // Try to find ANY user in the DB
            const anyUser = await db.select({ id: users.id }).from(users).limit(1);
            if (anyUser.length > 0) {
              validUserId = anyUser[0].id;
            } else {
              // No user exists at all, insert system guest user
              await db.insert(users).values({
                id: '00000000-0000-0000-0000-000000000000',
                email: 'system_guest@devgenie.local',
                passwordHash: '$2a$10$defaultguestfallbackhash0000000000000000000000000000',
                role: 'USER'
              }).onConflictDoNothing();
            }
          }
        } catch {
          try {
            const anyUser = await db.select({ id: users.id }).from(users).limit(1);
            if (anyUser.length > 0) {
              validUserId = anyUser[0].id;
            }
          } catch {}
        }
      }

      // Insert the session so messages foreign key constraint succeeds
      await db.insert(sessions).values({
        id: sessionId,
        userId: validUserId,
        title: 'Agent Session',
        status: 'IDLE',
        createdAt: new Date(),
        updatedAt: new Date()
      }).onConflictDoNothing();

      return validUserId;
    } catch (sessionCheckErr) {
      console.warn(
        '[ConversationMessageService] Persistence diagnostic:',
        buildSafePersistenceDiagnostic({
          event: 'session_check_failed',
          operation: 'ensure_session_exists',
          failureCategory: classifyPersistenceFailure(sessionCheckErr),
          err: sessionCheckErr,
        }),
      );
      return '00000000-0000-0000-0000-000000000000';
    }
  }

  /**
   * Deletes all messages belonging to a session.
   */
  public async deleteSessionMessages(sessionId: string, userId?: string): Promise<void> {
    if (!sessionId) return;
    this.inMemoryMessages.delete(sessionId);
    if (this.isDbUsable()) {
      try {
        if (userId && userId !== 'default_user') {
          const sessionRow = await db.select({ userId: sessions.userId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
          if (sessionRow.length > 0 && sessionRow[0].userId !== userId) {
            return;
          }
        }
        await db.delete(messages).where(eq(messages.sessionId, sessionId));
      } catch (err) {
        console.warn(
          '[ConversationMessageService] Persistence diagnostic:',
          buildSafePersistenceDiagnostic({
            event: 'db_message_delete_failed',
            operation: 'delete_session_messages',
            failureCategory: classifyPersistenceFailure(err),
            err,
          }),
        );
      }
    }
  }
}

export const globalConversationMessageService = new ConversationMessageService();
