import express from 'express';
import { and, eq, sql, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users, userPreferences, apiKeys, customSkills, sessions, messages } from '../db/schema.js';
import { encryptKey, decryptKey } from '../lib/encryption.js';
import { isAuthConfigError, txWithUser, verifyControllerJwt } from './utils.js';
import {
  decodeMessageMetaFromAttachments,
  encodeMessageMetaIntoAttachments,
  stripInternalMetaAttachments,
  type GenerationPhase,
  type MessageEditEntry,
  type StoppedReason,
} from '../../shared/streamingProtocol.js';

export const router = express.Router();

// Best-effort monotonic client revision tracker per user to ignore delayed out-of-order PUTs.
// LIMITATION (R56.2): Process-local until the additive `users.state_revision` column migration
// (documented in docs/engineering/BATCH_A_CORRECTIONS_R1.md) is approved and executed.
// On real PostgreSQL, the `FOR UPDATE` row lock on `users` below serializes concurrent writes
// within the database transaction regardless of instance count.
const userStateRevisions = new Map<string, number>();

export function _resetUserStateRevisionsForTest(): void {
  userStateRevisions.clear();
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
  rating?: number;
  interactionType?: string;
  messageRole?: string;
  messageKind?: string;
  responseCode?: string;
  surface?: string;
  executionId?: string;
  planId?: string;
  toolCallId?: string;
  parentMessageId?: string;
  createdAt?: string | number | Date;
  editHistory?: MessageEditEntry[];
  activeVersionIndex?: number;
  stopped?: boolean;
  stoppedReason?: StoppedReason;
  error?: string;
  errorStatus?: number;
  thoughtDurationSeconds?: number;
  isFallback?: boolean;
  generationId?: string;
  generationPhase?: GenerationPhase;
}

class CrossSessionMessageConflictError extends Error {
  public readonly messageId: string;
  constructor(messageId: string) {
    super(`Message ID '${messageId}' already belongs to another session.`);
    this.name = 'CrossSessionMessageConflictError';
    this.messageId = messageId;
  }
}

router.get('/user/state', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'No token' });
    const token = authHeader.split(' ')[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) return res.status(401).json({ error: 'Invalid token' });
    const userId = payload.id as string;

    const { userPrefs, userKeys, userSkills, formattedSessions } = await txWithUser(userId, async (tx) => {
      const [prefs] = await tx.select().from(userPreferences).where(eq(userPreferences.userId, userId));
      const keys = await tx.select().from(apiKeys).where(eq(apiKeys.userId, userId));
      const skills = await tx.select().from(customSkills).where(eq(customSkills.userId, userId));

      // Fetch sessions and messages
      const sessionsList = await tx.select().from(sessions).where(eq(sessions.userId, userId));
      const ids = sessionsList.map(s => s.id);
      const messagesList = ids.length > 0
        ? await tx.select().from(messages).where(inArray(messages.sessionId, ids))
        : [];

      const formatted = sessionsList.map(s => ({
        ...s,
        updatedAt: s.updatedAt ? new Date(s.updatedAt).getTime() : Date.now(),
        createdAt: s.createdAt ? new Date(s.createdAt).getTime() : Date.now(),
        messages: messagesList.filter(m => m.sessionId === s.id).map(m => {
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
        }).sort((a, b) => a.createdAt - b.createdAt),
      }));

      return { userPrefs: prefs, userKeys: keys, userSkills: skills, formattedSessions: formatted };
    });

    res.json({
      preferences: userPrefs,
      apiKeys: userKeys.map(k => ({ ...k, key: decryptKey(k.key) })),
      customSkills: userSkills,
      sessions: formattedSessions,
      revision: userStateRevisions.get(userId) || 0,
    });
  } catch (e: any) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});


router.put('/user/state', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'No token' });
    const token = authHeader.split(' ')[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) return res.status(401).json({ error: 'Invalid token' });
    const userId = payload.id as string;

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

    const outcome = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
      // Serialize concurrent state writes for the same user inside PostgreSQL.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');

      const currentRevision = userStateRevisions.get(userId) || 0;

      if (parsedClientRevision !== null && parsedClientRevision < currentRevision) {
        return {
          status: 200,
          body: {
            success: true,
            staleIgnored: true,
            revision: currentRevision,
          },
        };
      }

      const acceptedRevision = parsedClientRevision !== null
        ? Math.max(currentRevision, parsedClientRevision)
        : currentRevision;

      // Preferences
      if (preferences && !isPartialWrite) {
        const exist = await tx.select().from(userPreferences).where(eq(userPreferences.userId, userId));
        if (exist.length > 0) {
          await tx.update(userPreferences).set(preferences).where(eq(userPreferences.userId, userId));
        } else {
          await tx.insert(userPreferences).values({ userId, ...preferences });
        }
      }

      // API Keys
      if (newKeys && Array.isArray(newKeys) && !isPartialWrite) {
        await tx.delete(apiKeys).where(eq(apiKeys.userId, userId));
        if (newKeys.length > 0) {
          await tx.insert(apiKeys).values(newKeys.map((k: any) => ({
            id: k.id,
            userId,
            name: k.name,
            key: encryptKey(k.key),
            provider: k.provider,
            baseUrl: k.baseUrl,
            models: k.models,
          })));
        }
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
      }

      // Explicit session deletions (user-scoped, allowed even without fullSync)
      if (explicitDeletedIds.length > 0 && !isPartialWrite) {
        await tx.delete(sessions).where(and(eq(sessions.userId, userId), inArray(sessions.id, explicitDeletedIds)));
      }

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
            .map(es => es.id)
            .filter(id => !incomingIds.has(id));
          if (removedIds.length > 0) {
            await tx.delete(sessions).where(and(eq(sessions.userId, userId), inArray(sessions.id, removedIds)));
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
            continue;
          }

          // Cross-user session ownership check (defense in depth alongside RLS)
          const existingOwnerRows = await tx
            .select({ userId: sessions.userId })
            .from(sessions)
            .where(eq(sessions.id, s.id));
          if (existingOwnerRows.length > 0 && existingOwnerRows[0].userId !== userId) {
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
            // Load existing messages for this session to preserve omitted fields on partial/keepalive writes.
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
              rawCandidates.push({
                msgId,
                raw: m || {},
                hasAttachments: m !== null && typeof m === 'object' && Object.prototype.hasOwnProperty.call(m, 'attachments') && m.attachments !== undefined,
                hasImageUrl: m !== null && typeof m === 'object' && Object.prototype.hasOwnProperty.call(m, 'imageUrl') && m.imageUrl !== undefined,
                hasVideoUrl: m !== null && typeof m === 'object' && Object.prototype.hasOwnProperty.call(m, 'videoUrl') && m.videoUrl !== undefined,
                hasModelUsed: m !== null && typeof m === 'object' && ((Object.prototype.hasOwnProperty.call(m, 'modelName') && m.modelName !== undefined) || (Object.prototype.hasOwnProperty.call(m, 'modelUsed') && m.modelUsed !== undefined)),
                hasRating: m !== null && typeof m === 'object' && Object.prototype.hasOwnProperty.call(m, 'rating') && typeof m.rating === 'number',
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

            const msgsToInsert = rawCandidates.map(({ msgId, raw: m, hasAttachments, hasImageUrl, hasVideoUrl, hasModelUsed, hasRating }) => {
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

              // On partial/keepalive writes, preserve existing user attachments when omitted.
              const effectiveUserAttachments = hasAttachments
                ? m.attachments
                : (isPartialWrite && existingMsg ? stripInternalMetaAttachments(existingMsg.attachments) : m.attachments);

              // NOTE (R56.3): raw `thinkingContent` is NEVER persisted via encodeMessageMetaIntoAttachments.
              const encodedAttachments = encodeMessageMetaIntoAttachments(effectiveUserAttachments, {
                editHistory: m.editHistory,
                activeVersionIndex: m.activeVersionIndex,
                stopped: m.stopped,
                stoppedReason: m.stoppedReason,
                error: m.error,
                errorStatus: m.errorStatus,
                thoughtDurationSeconds: m.thoughtDurationSeconds,
                isFallback: m.isFallback,
                generationId: m.generationId,
                generationPhase: m.generationPhase,
              });

              return {
                id: msgId,
                sessionId: s.id,
                role,
                content: typeof m.content === 'string' ? m.content : '',
                modelUsed: hasModelUsed ? (m.modelName || m.modelUsed) : (isPartialWrite ? existingMsg?.modelUsed : (m.modelName || m.modelUsed)),
                imageUrl: hasImageUrl ? m.imageUrl : (isPartialWrite ? existingMsg?.imageUrl : m.imageUrl),
                videoUrl: hasVideoUrl ? m.videoUrl : (isPartialWrite ? existingMsg?.videoUrl : m.videoUrl),
                attachments: encodedAttachments,
                rating: hasRating ? m.rating! : (isPartialWrite && typeof existingMsg?.rating === 'number' ? existingMsg.rating : (typeof m.rating === 'number' ? m.rating : 0)),
                interactionType,
                messageRole,
                messageKind,
                responseCode,
                surface,
                executionId: m.executionId || null,
                planId: m.planId || null,
                toolCallId: m.toolCallId || null,
                parentMessageId: m.parentMessageId || null,
                createdAt: m.createdAt ? new Date(m.createdAt) : (existingMsg?.createdAt ? new Date(existingMsg.createdAt) : new Date()),
              };
            });

            if (msgsToInsert.length > 0) {
              await tx.insert(messages).values(msgsToInsert).onConflictDoUpdate({
                target: messages.id,
                set: {
                  // NEVER reassign sessionId on conflict (defense in depth against cross-session/user collision).
                  role: sql`excluded.role`,
                  content: sql`excluded.content`,
                  modelUsed: isPartialWrite ? sql`COALESCE(excluded.model_used, messages.model_used)` : sql`excluded.model_used`,
                  imageUrl: isPartialWrite ? sql`COALESCE(excluded.image_url, messages.image_url)` : sql`excluded.image_url`,
                  videoUrl: isPartialWrite ? sql`COALESCE(excluded.video_url, messages.video_url)` : sql`excluded.video_url`,
                  attachments: sql`excluded.attachments`,
                  rating: sql`excluded.rating`,
                  interactionType: sql`COALESCE(NULLIF(excluded.interaction_type, 'UNKNOWN'), messages.interaction_type, excluded.interaction_type)`,
                  messageRole: sql`COALESCE(NULLIF(excluded.message_role, 'UNKNOWN'), messages.message_role, excluded.message_role)`,
                  messageKind: sql`COALESCE(NULLIF(excluded.message_kind, 'UNKNOWN'), messages.message_kind, excluded.message_kind)`,
                  responseCode: sql`COALESCE(NULLIF(excluded.response_code, 'UNKNOWN'), messages.response_code, excluded.response_code)`,
                  surface: sql`COALESCE(NULLIF(excluded.surface, 'UNKNOWN'), messages.surface, excluded.surface)`,
                  executionId: sql`COALESCE(excluded.execution_id, messages.execution_id)`,
                  planId: sql`COALESCE(excluded.plan_id, messages.plan_id)`,
                  toolCallId: sql`COALESCE(excluded.tool_call_id, messages.tool_call_id)`,
                  parentMessageId: sql`COALESCE(excluded.parent_message_id, messages.parent_message_id)`,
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
              const removedMsgIds = existingMsgs.map(em => em.id).filter(id => !incomingMsgIdSet.has(id));
              if (removedMsgIds.length > 0) {
                await tx.delete(messages).where(and(eq(messages.sessionId, s.id), inArray(messages.id, removedMsgIds)));
              }
            }
          }
        }
      }

      if (parsedClientRevision !== null) {
        userStateRevisions.set(userId, acceptedRevision);
      }

      return {
        status: 200,
        body: { success: true, revision: acceptedRevision },
      };
    });

    return res.status(outcome.status).json(outcome.body);
  } catch (e: any) {
    if (e instanceof CrossSessionMessageConflictError) {
      return res.status(409).json({
        code: 'MESSAGE_ID_CONFLICT',
        error: e.message,
      });
    }
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});
