import { eq, and, sql, asc, inArray } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { messages, sessions, users } from '../../db/schema.js';
import { decodeMessageMetaFromAttachments, isInternalMetaAttachment } from '../../../shared/streamingProtocol.js';
import { evaluateGenerationFinality, mergePreservingModelAlias } from '../../../shared/persistenceDiagnostics.js';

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
}

export interface GetSessionMessagesOptions {
  interactionType?: InteractionType;
  surface?: Surface;
  limit?: number;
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
   */
  public async saveMessage(input: CanonicalMessageInput): Promise<CanonicalMessage> {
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

    const canonicalMsg: CanonicalMessage = {
      id: messageId,
      sessionId: input.sessionId,
      role,
      content: input.content || '',
      modelUsed: input.modelUsed || null,
      imageUrl: input.imageUrl || null,
      videoUrl: input.videoUrl || null,
      attachments: input.attachments || [],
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

    // Store in-memory immediately for guaranteed availability, honoring stopped finality (R7-03).
    const sessionList = this.inMemoryMessages.get(input.sessionId) || [];
    const existingIndex = sessionList.findIndex((m) => m.id === messageId);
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

    if (shouldCheckChatFinalSibling && existingIndex === -1) {
      const existingSibling = sessionList.find(
        (m) =>
          m.id !== messageId &&
          m.interactionType === 'CHAT' &&
          m.messageRole === 'ASSISTANT' &&
          m.responseCode === 'CHAT_FINAL' &&
          m.parentMessageId === input.parentMessageId &&
          !isStoppedMessage(m.attachments),
      );
      if (existingSibling) {
        return existingSibling;
      }
    }

    let resultMessage: CanonicalMessage = canonicalMsg;
    if (existingIndex >= 0) {
      const existingInMem = sessionList[existingIndex];
      const existingMeta = decodeMessageMetaFromAttachments(existingInMem.attachments);
      const incomingMeta = decodeMessageMetaFromAttachments(input.attachments);
      const finality = evaluateGenerationFinality(existingMeta, {
        stopped: incomingMeta.stopped,
        generationId: incomingMeta.generationId,
        generationPhase: incomingMeta.generationPhase,
      });
      if (!finality.allowOverwrite) {
        return existingInMem;
      }
      const incomingAttachments = Array.isArray(input.attachments) ? input.attachments : [];
      const preservedMeta = incomingAttachments.some((a) => isInternalMetaAttachment(a))
        ? incomingAttachments
        : (Array.isArray(existingInMem.attachments) ? existingInMem.attachments : []);
      const mergedMessage: CanonicalMessage = {
        ...existingInMem,
        ...canonicalMsg,
        modelUsed: mergePreservingModelAlias(existingInMem.modelUsed, canonicalMsg.modelUsed),
        attachments: incomingAttachments.length > 0 ? incomingAttachments : preservedMeta,
      };
      sessionList[existingIndex] = mergedMessage;
      resultMessage = mergedMessage;
    } else {
      sessionList.push(canonicalMsg);
    }
    this.inMemoryMessages.set(input.sessionId, sessionList);

    // Persist to database if usable
    if (this.isDbUsable()) {
      const incomingAttachments = Array.isArray(input.attachments) ? input.attachments : [];
      const hasExplicitIncomingAttachments = incomingAttachments.length > 0;
      const rowValues = {
        id: messageId,
        sessionId: input.sessionId,
        role,
        content: input.content || '',
        modelUsed: input.modelUsed || null,
        imageUrl: input.imageUrl || null,
        videoUrl: input.videoUrl || null,
        attachments: incomingAttachments,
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
          const dbSibling = await db.transaction(async (tx) => {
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
              )
              .limit(1);
            if (existingRows.length > 0) {
              return existingRows[0];
            }
            await tx.insert(messages).values(rowValues).onConflictDoUpdate({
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
            });
            return null;
          });
          if (dbSibling) {
            const list = this.inMemoryMessages.get(input.sessionId) || [];
            this.inMemoryMessages.set(
              input.sessionId,
              list.filter((m) => m.id !== messageId),
            );
            this.dbAvailable = true;
            return {
              id: dbSibling.id,
              sessionId: dbSibling.sessionId,
              role: dbSibling.role,
              content: dbSibling.content,
              modelUsed: dbSibling.modelUsed,
              imageUrl: dbSibling.imageUrl,
              videoUrl: dbSibling.videoUrl,
              attachments: dbSibling.attachments,
              rating: dbSibling.rating,
              interactionType: (dbSibling.interactionType || 'UNKNOWN') as InteractionType,
              messageRole: (dbSibling.messageRole || 'ASSISTANT') as MessageRole,
              messageKind: (dbSibling.messageKind || 'UNKNOWN') as MessageKind,
              responseCode: (dbSibling.responseCode || 'UNKNOWN') as ResponseCode,
              surface: (dbSibling.surface || 'UNKNOWN') as Surface,
              executionId: dbSibling.executionId,
              planId: dbSibling.planId,
              toolCallId: dbSibling.toolCallId,
              parentMessageId: dbSibling.parentMessageId,
              createdAt: dbSibling.createdAt ? new Date(dbSibling.createdAt) : new Date(),
            };
          }
        } else {
          await db.insert(messages).values(rowValues).onConflictDoUpdate({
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
          });
        }
        this.dbAvailable = true;
      } catch (insertErr: any) {
        // If error is foreign key violation on session_id, re-ensure session and retry once
        if (insertErr?.code === '23503' && String(insertErr?.detail || insertErr?.message).includes('sessions')) {
          try {
            await this.ensureSessionExists(input.sessionId, input.userId);
            await db.insert(messages).values(rowValues).onConflictDoUpdate({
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
            });
            this.dbAvailable = true;
          } catch (retryErr: any) {
            this.dbAvailable = false;
            this.lastDbCheck = Date.now();
            console.warn(`[ConversationMessageService] DB message persistence retry notice for ${input.sessionId}:`, retryErr?.message || retryErr);
          }
        } else {
          this.dbAvailable = false;
          this.lastDbCheck = Date.now();
          console.warn(`[ConversationMessageService] DB message persistence notice for ${input.sessionId}:`, insertErr?.message || insertErr);
        }
      }
    }

    return resultMessage;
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

    if (this.isDbUsable()) {
      try {
        // Optional user isolation check
        if (userId && userId !== 'default_user') {
          const sessionRow = await db.select({ userId: sessions.userId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
          if (sessionRow.length > 0 && sessionRow[0].userId !== userId && sessionRow[0].userId !== '00000000-0000-0000-0000-000000000000') {
            console.warn(`[ConversationMessageService] Unauthorized session access attempt for ${sessionId} by user ${userId}`);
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
        console.warn(`[ConversationMessageService] DB message query fallback for ${sessionId}:`, dbErr instanceof Error ? dbErr.message : dbErr);
      }
    }

    // Merge DB rows with in-memory messages (deduplicated by message ID)
    const memList = this.inMemoryMessages.get(sessionId) || [];
    const mergedMap = new Map<string, CanonicalMessage>();
    for (const m of dbMessages) {
      mergedMap.set(m.id, m);
    }
    for (const m of memList) {
      if (!mergedMap.has(m.id)) {
        mergedMap.set(m.id, m);
      } else {
        mergedMap.set(m.id, { ...mergedMap.get(m.id)!, ...m });
      }
    }

    let allMessages = Array.from(mergedMap.values()).sort(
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
      console.warn(`[ConversationMessageService] Session check notice for ${sessionId}:`, sessionCheckErr);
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
        console.warn(`[ConversationMessageService] DB delete messages notice for ${sessionId}:`, err);
      }
    }
  }
}

export const globalConversationMessageService = new ConversationMessageService();
