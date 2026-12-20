import express from 'express';
import bcrypt from 'bcryptjs';
import * as jose from 'jose';
import crypto from 'crypto';
import { eq, sql, inArray } from 'drizzle-orm';
import path from 'path';
import { db } from '../db/index.js';
import { users, accounts, userPreferences, apiKeys, customSkills, sessions, messages, modelInformation } from '../db/schema.js';
import { encryptKey, decryptKey } from '../lib/encryption.js';
import { CLASSIFICATION_MODEL, EMBEDDING_MODEL } from '../agent/agent.config.js';
import { di } from "../di.js";
import { isAuthConfigError, txWithUser, verifyControllerJwt } from './utils.js';
import {
  decodeMessageMetaFromAttachments,
  encodeMessageMetaIntoAttachments,
  stripInternalMetaAttachments,
} from '../../shared/streamingProtocol.js';

export const router = express.Router();

// Best-effort monotonic client revision tracker per user to ignore delayed out-of-order PUTs.
// Note: In multi-instance serverless deployments, per-session updatedAt guards below also prevent stale overwrites.
const userStateRevisions = new Map<string, number>();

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
            ...(meta.thinkingContent ? { thinkingContent: meta.thinkingContent } : {}),
            ...(typeof meta.thoughtDurationSeconds === 'number' ? { thoughtDurationSeconds: meta.thoughtDurationSeconds } : {}),
            ...(meta.isFallback === true ? { isFallback: true } : {}),
            ...(meta.generationId ? { generationId: meta.generationId } : {}),
            ...(meta.generationPhase ? { generationPhase: meta.generationPhase } : {}),
          };
        }).sort((a, b) => a.createdAt - b.createdAt)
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

    const { preferences, apiKeys: newKeys, customSkills: newSkills, sessions: newSessions, clientRevision } = req.body;
    const parsedClientRevision =
      typeof clientRevision === 'number' && Number.isFinite(clientRevision) && clientRevision >= 0
        ? Math.floor(clientRevision)
        : null;
    const currentRevision = userStateRevisions.get(userId) || 0;

    if (parsedClientRevision !== null && parsedClientRevision < currentRevision) {
      return res.json({
        success: true,
        staleIgnored: true,
        revision: currentRevision,
      });
    }

    const acceptedRevision = parsedClientRevision !== null
      ? Math.max(currentRevision, parsedClientRevision)
      : currentRevision;

    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
      // Preferences
      if (preferences) {
        const exist = await tx.select().from(userPreferences).where(eq(userPreferences.userId, userId));
        if (exist.length > 0) {
          await tx.update(userPreferences).set(preferences).where(eq(userPreferences.userId, userId));
        } else {
          await tx.insert(userPreferences).values({ userId, ...preferences });
        }
      }

      // API Keys
      if (newKeys && Array.isArray(newKeys)) {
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
      if (newSkills && Array.isArray(newSkills)) {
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

      // Sessions — revision-safe diff/upsert so concurrent/delayed writes cannot wipe newer edits
      if (newSessions && Array.isArray(newSessions)) {
        const existingSessions = await tx.select({
          id: sessions.id,
          updatedAt: sessions.updatedAt,
        }).from(sessions).where(eq(sessions.userId, userId));
        const existingUpdatedMap = new Map<string, number>();
        for (const es of existingSessions) {
          existingUpdatedMap.set(es.id, es.updatedAt ? new Date(es.updatedAt).getTime() : 0);
        }

        // Deduplicate sessions by ID in case client sent duplicate session objects
        const uniqueSessionsMap = new Map<string, any>();
        for (const s of newSessions) {
          if (s && s.id) {
            uniqueSessionsMap.set(s.id, s);
          }
        }

        // Only delete sessions removed by an explicit non-stale client revision
        const incomingIds = new Set(uniqueSessionsMap.keys());
        const removedIds = existingSessions
          .map(es => es.id)
          .filter(id => !incomingIds.has(id));
        if (removedIds.length > 0 && (parsedClientRevision === null || parsedClientRevision >= currentRevision)) {
          await tx.delete(sessions).where(inArray(sessions.id, removedIds));
        }

        const validRoles = new Set(['user', 'model', 'system', 'tool']);
        const seenMessageIds = new Set<string>();

        for (const s of uniqueSessionsMap.values()) {
          const incomingUpdatedMs = s.updatedAt ? new Date(s.updatedAt).getTime() : Date.now();
          const existingUpdatedMs = existingUpdatedMap.get(s.id);
          // Skip overwriting a session if the database already holds a strictly newer snapshot
          if (
            typeof existingUpdatedMs === 'number' &&
            Number.isFinite(incomingUpdatedMs) &&
            incomingUpdatedMs < existingUpdatedMs &&
            (parsedClientRevision === null || parsedClientRevision <= currentRevision)
          ) {
            continue;
          }

          await tx.insert(sessions).values({
            id: s.id,
            userId,
            title: s.title || 'Chat Session',
            pinned: s.pinned || false,
            updatedAt: Number.isFinite(incomingUpdatedMs) ? new Date(incomingUpdatedMs) : new Date(),
            createdAt: s.createdAt ? new Date(s.createdAt) : new Date(),
          }).onConflictDoUpdate({
            target: sessions.id,
            set: {
              title: sql`excluded.title`,
              pinned: sql`excluded.pinned`,
              updatedAt: sql`excluded.updated_at`,
            }
          });

          if (s.messages && Array.isArray(s.messages)) {
            const incomingMessageIds: string[] = [];
            const msgsToInsert = s.messages.map((m: {
              id?: string;
              role?: string;
              content?: string;
              modelName?: string;
              modelUsed?: string;
              imageUrl?: string;
              videoUrl?: string;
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
              editHistory?: Array<string | { content: string; timestamp: number; attachments?: unknown[] }>;
              activeVersionIndex?: number;
              stopped?: boolean;
              stoppedReason?: 'user_before_text' | 'user_partial' | 'interrupted';
              error?: string;
              errorStatus?: number;
              thinkingContent?: string;
              thoughtDurationSeconds?: number;
              isFallback?: boolean;
              generationId?: string;
              generationPhase?: 'connecting' | 'waiting' | 'thinking' | 'streaming' | 'tool' | 'stopping' | 'done' | 'stopped' | 'error';
            }, idx: number) => {
              let msgId = m.id || `msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
              if (seenMessageIds.has(msgId)) {
                msgId = `${msgId}-${s.id.slice(-6)}-${idx}`;
              }
              seenMessageIds.add(msgId);
              incomingMessageIds.push(msgId);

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
              const encodedAttachments = encodeMessageMetaIntoAttachments(m.attachments, {
                editHistory: m.editHistory,
                activeVersionIndex: m.activeVersionIndex,
                stopped: m.stopped,
                stoppedReason: m.stoppedReason,
                error: m.error,
                errorStatus: m.errorStatus,
                thinkingContent: m.thinkingContent,
                thoughtDurationSeconds: m.thoughtDurationSeconds,
                isFallback: m.isFallback,
                generationId: m.generationId,
                generationPhase: m.generationPhase,
              });

              return {
                id: msgId,
                sessionId: s.id,
                role,
                content: m.content || '',
                modelUsed: m.modelName || m.modelUsed,
                imageUrl: m.imageUrl,
                videoUrl: m.videoUrl,
                attachments: encodedAttachments,
                rating: typeof m.rating === 'number' ? m.rating : 0,
                interactionType,
                messageRole,
                messageKind,
                responseCode,
                surface,
                executionId: m.executionId || null,
                planId: m.planId || null,
                toolCallId: m.toolCallId || null,
                parentMessageId: m.parentMessageId || null,
                createdAt: m.createdAt ? new Date(m.createdAt) : new Date(),
              };
            });

            if (msgsToInsert.length > 0) {
              await tx.insert(messages).values(msgsToInsert).onConflictDoUpdate({
                target: messages.id,
                set: {
                  sessionId: sql`excluded.session_id`,
                  role: sql`excluded.role`,
                  content: sql`excluded.content`,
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
                  executionId: sql`COALESCE(excluded.execution_id, messages.execution_id)`,
                  planId: sql`COALESCE(excluded.plan_id, messages.plan_id)`,
                  toolCallId: sql`COALESCE(excluded.tool_call_id, messages.tool_call_id)`,
                  parentMessageId: sql`COALESCE(excluded.parent_message_id, messages.parent_message_id)`,
                  createdAt: sql`excluded.created_at`,
                }
              });
            }

            // Remove messages that were explicitly truncated/deleted in this newer session snapshot
            const existingMsgs = await tx.select({ id: messages.id }).from(messages).where(eq(messages.sessionId, s.id));
            const incomingMsgIdSet = new Set(incomingMessageIds);
            const removedMsgIds = existingMsgs.map(em => em.id).filter(id => !incomingMsgIdSet.has(id));
            if (removedMsgIds.length > 0) {
              await tx.delete(messages).where(inArray(messages.id, removedMsgIds));
            }
          }
        }
      }

      if (parsedClientRevision !== null) {
        userStateRevisions.set(userId, acceptedRevision);
      }

      res.json({ success: true, revision: acceptedRevision });
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


