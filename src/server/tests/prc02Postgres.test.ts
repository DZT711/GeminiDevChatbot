/**
 * Real PostgreSQL PRC-02.1 Persistence Integrity & Supersession Suite (PRC02-PG-01..08)
 *
 * Designed strictly for isolated disposable PostgreSQL CI instances (`DATABASE_URL`).
 * Uses independent pg.Pool connections and real Express + UserController + ConversationMessageService
 * (zero mocked DB). Refuses to run against hosted/production databases unless
 * DEVGENIE_ALLOW_EPHEMERAL_TEST_DB=true is explicitly set.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import express from 'express';
import * as jose from 'jose';
import { Pool } from 'pg';
import { encodeMessageMetaIntoAttachments } from '../../shared/streamingProtocol.js';

function validateSafeTestDatabaseUrl(): string {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    throw new Error(
      'BLOCKED: DATABASE_URL is not set. Set DATABASE_URL to a disposable PostgreSQL test database to execute PRC02-PG-01..08.',
    );
  }
  const parsed = new URL(dbUrl);
  const host = parsed.hostname.toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'postgres';
  const isHostedSuspicious =
    host.includes('supabase') ||
    host.includes('neon.tech') ||
    host.includes('rds.amazonaws.com') ||
    host.includes('vercel') ||
    host.includes('prod');
  if ((isHostedSuspicious || !isLocalHost) && process.env.DEVGENIE_ALLOW_EPHEMERAL_TEST_DB !== 'true') {
    throw new Error(`BLOCKED: Refusing to run PRC-02.1 PostgreSQL tests against host "${host}".`);
  }
  return dbUrl;
}

const validatedDbUrl = validateSafeTestDatabaseUrl();

if (!process.env.JWT_SECRET) process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
if (!process.env.ENCRYPTION_MASTER_KEY) process.env.ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.NODE_ENV = 'test';
process.env.DEVGENIE_SKIP_AUTO_MIGRATIONS = 'true';
process.env.ALLOW_SHARED_SERVER_GEMINI_KEY = 'false';
process.env.USE_EXECUTION_TOOLS = 'false';

const results: Array<{ id: string; name: string; status: 'PASS' | 'FAIL'; error?: string }> = [];
const tests: Array<{ id: string; name: string; fn: () => Promise<void> }> = [];

function register(id: string, name: string, fn: () => Promise<void>) {
  tests.push({ id, name, fn });
}

async function makeJwt(userId: string): Promise<string> {
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  return await new jose.SignJWT({ id: userId, role: 'USER' })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('10m')
    .sign(secret);
}

async function main() {
  const { mountUserController, _resetUserStateRevisionsForTest } = await import('../controllers/UserController.js');
  const { ConversationMessageService } = await import('../services/message/ConversationMessageService.js');
  const { db, pool: appPool } = await import('../db/index.js');

  const poolA = new Pool({ connectionString: validatedDbUrl, max: 4 });
  const poolB = new Pool({ connectionString: validatedDbUrl, max: 4 });

  const app = express();
  app.use(express.json({ limit: '4mb' }));
  mountUserController(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const runTag = crypto.randomBytes(4).toString('hex');
  const userA = crypto.randomUUID();
  const tokenA = await makeJwt(userA);

  const putState = async (token: string, body: Record<string, unknown>) => {
    const resp = await fetch(`${baseUrl}/api/user/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: resp.status, body: await resp.json() };
  };

  await poolA.query(
    `INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, 'hash', 'USER')`,
    [userA, `prc02_${runTag}@example.test`],
  );
  _resetUserStateRevisionsForTest();

  const sid = (name: string) => `prc02-${runTag}-${name}`;
  const mid = (name: string) => `prc02m-${runTag}-${name}`;
  const msgSvcA = new ConversationMessageService();
  const msgSvcB = new ConversationMessageService();

  const seedSession = async (sessionId: string, updatedAt: number) => {
    await poolA.query(
      `INSERT INTO sessions (id, user_id, title, status, created_at, updated_at)
       VALUES ($1, $2, 'PRC02 Test', 'IDLE', to_timestamp($3 / 1000.0), to_timestamp($3 / 1000.0))
       ON CONFLICT (id) DO NOTHING`,
      [sessionId, userA, updatedAt],
    );
  };

  register('PRC02-PG-01', 'Case A: Retry committed first -> late stale old attempt rejected in real PostgreSQL', async () => {
    const s = sid('case-a');
    await seedSession(s, 1000);
    await msgSvcA.saveMessage({
      id: mid('a-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER',
      interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'prompt',
    });
    const retry = await msgSvcA.saveMessage({
      id: mid('a-r2'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('a-u1'), content: 'retry answer',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-r2', generationPhase: 'done' }),
      retryOfMessageId: mid('a-old1'), retryAttemptAt: 2000, preventDuplicateChatFinalForParent: true,
    });
    assert.equal(retry.id, mid('a-r2'));

    const late = await msgSvcB.saveMessage({
      id: mid('a-old1'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('a-u1'), content: 'stale old answer',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-old1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(late.id, mid('a-r2'));

    const { rows } = await poolA.query(
      `SELECT id FROM messages WHERE session_id = $1 AND response_code = 'CHAT_FINAL'`,
      [s],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, mid('a-r2'));
  });

  register('PRC02-PG-02', 'Case B: Old committed first -> authorized retry atomically replaces old row in PostgreSQL', async () => {
    const s = sid('case-b');
    await seedSession(s, 1000);
    await msgSvcA.saveMessage({
      id: mid('b-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER',
      interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'prompt',
    });
    await msgSvcA.saveMessage({
      id: mid('b-old1'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('b-u1'), content: 'stale old',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-old1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });

    const retry = await msgSvcB.saveMessage({
      id: mid('b-r2'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('b-u1'), content: 'fresh retry',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-r2', generationPhase: 'done' }),
      retryOfMessageId: mid('b-old1'), retryAttemptAt: 3000, preventDuplicateChatFinalForParent: true,
    });
    assert.equal(retry.id, mid('b-r2'));

    const { rows } = await poolA.query(
      `SELECT id, content FROM messages WHERE session_id = $1 AND response_code = 'CHAT_FINAL'`,
      [s],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, mid('b-r2'));
    assert.equal(rows[0].content, 'fresh retry');
  });

  register('PRC02-PG-03', 'Durably stopped sibling survives while authorized retry inserts cleanly', async () => {
    const s = sid('case-d');
    await seedSession(s, 1000);
    await msgSvcA.saveMessage({
      id: mid('d-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER',
      interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'prompt',
    });
    await msgSvcA.saveMessage({
      id: mid('d-stop'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('d-u1'), content: 'stopped partial',
      attachments: encodeMessageMetaIntoAttachments([], { stopped: true, generationPhase: 'stopped', generationId: 'gen-stop' }),
      preventDuplicateChatFinalForParent: true,
    });
    await msgSvcB.saveMessage({
      id: mid('d-r2'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('d-u1'), content: 'retry answer',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-r2', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    const { rows } = await poolA.query(
      `SELECT id FROM messages WHERE session_id = $1 AND response_code = 'CHAT_FINAL' ORDER BY id`,
      [s],
    );
    assert.equal(rows.length, 2);
  });

  register('PRC02-PG-04', 'UserController accepts valid structured supersededTargets on chat_completion', async () => {
    const s = sid('uc-valid');
    await seedSession(s, 1000);
    await msgSvcA.saveMessage({
      id: mid('v-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER',
      interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'hi',
    });
    await msgSvcA.saveMessage({
      id: mid('v-old'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('v-u1'), content: 'old',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-old' }),
    });
    const res = await putState(tokenA, {
      partial: true,
      operationType: 'chat_completion',
      sessions: [{
        id: s,
        title: 'PRC02 Test',
        updatedAt: 2000,
        messages: [
          { id: mid('v-u1'), role: 'user', content: 'hi', interactionType: 'CHAT' },
          { id: mid('v-new'), role: 'model', content: 'new', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', parentMessageId: mid('v-u1'), retryOfMessageId: mid('v-old'), generationId: 'gen-new', generationPhase: 'done' },
        ],
        supersededTargets: [{
          targetAssistantId: mid('v-old'),
          parentUserMessageId: mid('v-u1'),
          replacementAssistantId: mid('v-new'),
          generationId: 'gen-new',
        }],
      }],
    });
    assert.equal(res.status, 200);
    const { rows } = await poolA.query(`SELECT id FROM messages WHERE session_id = $1 AND role = 'model'`, [s]);
    assert.deepEqual(rows.map((r) => r.id), [mid('v-new')]);
  });

  register('PRC02-PG-05', 'UserController rejects bare supersededMessageIds, user, AGENT, cross-turn, and wrong-op deletes', async () => {
    const s = sid('uc-reject');
    await seedSession(s, 1000);
    await msgSvcA.saveMessage({ id: mid('x-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER', interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'u1' });
    await msgSvcA.saveMessage({ id: mid('x-a1'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', parentMessageId: mid('x-u1'), content: 'a1' });
    await msgSvcA.saveMessage({ id: mid('x-agent'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT', interactionType: 'AGENT', messageKind: 'AGENT_RESPONSE', responseCode: 'AGENT_FINAL', parentMessageId: mid('x-u1'), content: 'agent' });

    const r1 = await putState(tokenA, {
      partial: true,
      operationType: 'chat_completion',
      sessions: [{
        id: s, title: 'PRC02 Test', updatedAt: 2000,
        messages: [{ id: mid('x-u1'), role: 'user', content: 'u1', interactionType: 'CHAT' }],
        supersededMessageIds: [mid('x-a1'), mid('x-u1'), mid('x-agent')],
      }],
    });
    assert.equal(r1.status, 200);

    const r2 = await putState(tokenA, {
      partial: true,
      operationType: 'autosave',
      sessions: [{
        id: s, title: 'PRC02 Test', updatedAt: 3000,
        messages: [
          { id: mid('x-u1'), role: 'user', content: 'u1', interactionType: 'CHAT' },
          { id: mid('x-new'), role: 'model', content: 'new', interactionType: 'CHAT', parentMessageId: mid('x-u1'), generationId: 'gen-new' },
        ],
        supersededTargets: [{
          targetAssistantId: mid('x-agent'),
          parentUserMessageId: mid('x-u1'),
          replacementAssistantId: mid('x-new'),
          generationId: 'gen-new',
        }],
      }],
    });
    assert.equal(r2.status, 200);

    const { rows } = await poolA.query(`SELECT id FROM messages WHERE session_id = $1`, [s]);
    const ids = new Set(rows.map((r) => r.id));
    assert.ok(ids.has(mid('x-u1')), 'User message must never be deleted');
    assert.ok(ids.has(mid('x-a1')), 'Bare supersededMessageIds must never delete');
    assert.ok(ids.has(mid('x-agent')), 'AGENT message must never be deleted');
  });

  register('PRC02-PG-06', 'getSessionMessages treats PostgreSQL as authoritative and never resurrects deleted rows', async () => {
    const s = sid('no-resurrect');
    await seedSession(s, 1000);
    await msgSvcA.saveMessage({ id: mid('nr-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER', interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'hi' });
    await msgSvcA.saveMessage({ id: mid('nr-old'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', parentMessageId: mid('nr-u1'), content: 'cached old' });

    await poolA.query(`DELETE FROM messages WHERE id = $1`, [mid('nr-old')]);
    const fetched = await msgSvcA.getSessionMessages(s, userA);
    assert.deepEqual(fetched.map((m) => m.id), [mid('nr-u1')]);
  });

  register('PRC02-PG-07', 'Concurrent retry + stale save serialize cleanly under session lock without deadlock or duplicates', async () => {
    const s = sid('concurrent');
    await seedSession(s, 1000);
    await msgSvcA.saveMessage({ id: mid('c-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER', interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'hi' });

    await Promise.all([
      msgSvcA.saveMessage({
        id: mid('c-old'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
        interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
        parentMessageId: mid('c-u1'), content: 'old concurrent',
        attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-old', generationPhase: 'done' }),
        preventDuplicateChatFinalForParent: true,
      }),
      msgSvcB.saveMessage({
        id: mid('c-retry'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
        interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
        parentMessageId: mid('c-u1'), content: 'retry concurrent',
        attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-retry', generationPhase: 'done' }),
        retryOfMessageId: mid('c-old'), retryAttemptAt: 9000, preventDuplicateChatFinalForParent: true,
      }),
    ]);

    const { rows } = await poolA.query(
      `SELECT id FROM messages WHERE session_id = $1 AND response_code = 'CHAT_FINAL'`,
      [s],
    );
    assert.equal(rows.length, 1, 'Concurrent write must produce exactly one CHAT_FINAL row');
    assert.equal(rows[0].id, mid('c-retry'), 'Authorized retry must win regardless of arrival order');
  });

  register('PRC02-PG-08', 'Cross-writer serialization verifies final DB rows, parent binding, unrelated branch survival, rollback, and independent hydration', async () => {
    const s = sid('cross-writer');
    await seedSession(s, 1000);
    await msgSvcA.saveMessage({ id: mid('cw-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER', interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'hi' });
    await msgSvcA.saveMessage({ id: mid('cw-u2'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER', interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'unrelated prompt' });
    await msgSvcA.saveMessage({
      id: mid('cw-a2'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('cw-u2'), content: 'unrelated branch survives',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-cw-unrelated', generationPhase: 'done' }),
    });

    // Race UserController retry write (with valid structured supersession) against late stale ConversationMessageService write
    const [putRes] = await Promise.all([
      putState(tokenA, {
        partial: true,
        operationType: 'chat_completion',
        sessions: [{
          id: s, title: 'PRC02 Test', updatedAt: 4000,
          messages: [
            { id: mid('cw-u1'), role: 'user', content: 'hi', interactionType: 'CHAT' },
            { id: mid('cw-r2'), role: 'model', content: 'retry canonical answer', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', parentMessageId: mid('cw-u1'), retryOfMessageId: mid('cw-old'), generationId: 'gen-cw2', generationPhase: 'done' },
            { id: mid('cw-u2'), role: 'user', content: 'unrelated prompt', interactionType: 'CHAT' },
            { id: mid('cw-a2'), role: 'model', content: 'unrelated branch survives', interactionType: 'CHAT', parentMessageId: mid('cw-u2'), generationId: 'gen-cw-unrelated' },
          ],
          supersededTargets: [{
            targetAssistantId: mid('cw-old'),
            parentUserMessageId: mid('cw-u1'),
            replacementAssistantId: mid('cw-r2'),
            generationId: 'gen-cw2',
          }],
        }],
      }),
      msgSvcB.saveMessage({
        id: mid('cw-old'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
        interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
        parentMessageId: mid('cw-u1'), content: 'late old',
        attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-cw1', generationPhase: 'done' }),
        preventDuplicateChatFinalForParent: true,
      }),
    ]);
    assert.equal(putRes.status, 200);
    assert.equal(putRes.body.acceptedWrite, true);

    // Assert exact persisted rows for turn 1 AND unrelated turn 2
    const { rows: turn1Rows } = await poolA.query(
      `SELECT id, content, parent_message_id FROM messages WHERE session_id = $1 AND parent_message_id = $2 AND role = 'model'`,
      [s, mid('cw-u1')],
    );
    assert.equal(turn1Rows.length, 1, 'Turn 1 must have exactly one canonical assistant row');
    assert.equal(turn1Rows[0].id, mid('cw-r2'), 'Authorized retry cw-r2 must be the canonical winner');
    assert.equal(turn1Rows[0].content, 'retry canonical answer');
    assert.equal(turn1Rows[0].parent_message_id, mid('cw-u1'));

    const { rows: turn2Rows } = await poolA.query(
      `SELECT id, content FROM messages WHERE session_id = $1 AND parent_message_id = $2 AND role = 'model'`,
      [s, mid('cw-u2')],
    );
    assert.equal(turn2Rows.length, 1, 'Unrelated branch must survive untouched');
    assert.equal(turn2Rows[0].id, mid('cw-a2'));
    assert.equal(turn2Rows[0].content, 'unrelated branch survives');

    // Independent service hydration matches raw PostgreSQL rows
    const freshSvc = new ConversationMessageService();
    const hydrated = await freshSvc.getSessionMessages(s, userA);
    assert.deepEqual(
      hydrated.map((m) => m.id).sort(),
      [mid('cw-u1'), mid('cw-r2'), mid('cw-u2'), mid('cw-a2')].sort(),
    );

    // Supplementary pinned-client SQL rollback sanity check (real app tx rollback is tested exhaustively in PRC02-PG-11)
    const { rows: beforeFail } = await poolA.query(`SELECT id, content FROM messages WHERE session_id = $1 ORDER BY id`, [s]);
    const pinnedClient = await poolA.connect();
    try {
      await pinnedClient.query(`BEGIN`);
      await pinnedClient.query(`DELETE FROM messages WHERE id = $1`, [mid('cw-r2')]);
      await pinnedClient.query(`ROLLBACK`);
    } finally {
      pinnedClient.release();
    }
    const { rows: afterFail } = await poolA.query(`SELECT id, content FROM messages WHERE session_id = $1 ORDER BY id`, [s]);
    assert.deepEqual(afterFail, beforeFail, 'Pinned-client rolled-back mutation must leave persisted state unchanged');
  });

  register('PRC02-PG-09', 'F01 real-PG: rejects missing replacement parent, multi-target replacement, and legacy null target parent atomically', async () => {
    const s = sid('f01-strict');
    await seedSession(s, 1000);
    await msgSvcA.saveMessage({ id: mid('f1-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER', interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'u1' });
    await msgSvcA.saveMessage({ id: mid('f1-a1'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', parentMessageId: mid('f1-u1'), content: 'a1' });
    await msgSvcA.saveMessage({ id: mid('f1-a2'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', parentMessageId: mid('f1-u1'), content: 'a2' });
    await msgSvcA.saveMessage({ id: mid('f1-leg'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', parentMessageId: null, content: 'legacy' });

    const rMulti = await putState(tokenA, {
      partial: true,
      operationType: 'chat_completion',
      sessions: [{
        id: s, title: 'PRC02 Test', updatedAt: 2000,
        messages: [
          { id: mid('f1-u1'), role: 'user', content: 'u1', interactionType: 'CHAT' },
          { id: mid('f1-r1'), role: 'model', content: 'r1', interactionType: 'CHAT', parentMessageId: mid('f1-u1'), retryOfMessageId: mid('f1-a1'), generationId: 'gen-f1-r1' },
        ],
        supersededTargets: [
          { targetAssistantId: mid('f1-a1'), parentUserMessageId: mid('f1-u1'), replacementAssistantId: mid('f1-r1'), generationId: 'gen-f1-r1' },
          { targetAssistantId: mid('f1-a2'), parentUserMessageId: mid('f1-u1'), replacementAssistantId: mid('f1-r1'), generationId: 'gen-f1-r1' },
        ],
      }],
    });
    assert.equal(rMulti.status, 200);

    const rLeg = await putState(tokenA, {
      partial: true,
      operationType: 'chat_completion',
      sessions: [{
        id: s, title: 'PRC02 Test', updatedAt: 3000,
        messages: [
          { id: mid('f1-u1'), role: 'user', content: 'u1', interactionType: 'CHAT' },
          { id: mid('f1-r2'), role: 'model', content: 'r2', interactionType: 'CHAT', parentMessageId: mid('f1-u1'), retryOfMessageId: mid('f1-leg'), generationId: 'gen-f1-r2' },
        ],
        supersededTargets: [
          { targetAssistantId: mid('f1-leg'), parentUserMessageId: mid('f1-u1'), replacementAssistantId: mid('f1-r2'), generationId: 'gen-f1-r2' },
        ],
      }],
    });
    assert.equal(rLeg.status, 200);

    const { rows } = await poolA.query(`SELECT id FROM messages WHERE session_id = $1`, [s]);
    const ids = new Set(rows.map((r) => r.id));
    assert.ok(ids.has(mid('f1-a1')), 'f1-a1 must survive rejected multi-target batch');
    assert.ok(ids.has(mid('f1-a2')), 'f1-a2 must survive rejected multi-target batch');
    assert.ok(ids.has(mid('f1-leg')), 'legacy null-parent row must survive fail-closed validation');
  });

  register('PRC02-PG-10', 'F02 real-PG: backward clock skew does not block valid retry and unrelated tagged retry cannot replace untagged sibling', async () => {
    const s = sid('f02-strict');
    await seedSession(s, 1000);
    await msgSvcA.saveMessage({ id: mid('f2-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER', interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'u1' });
    await msgSvcA.saveMessage({
      id: mid('f2-old'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('f2-u1'), content: 'old high clock',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-f2-old', retryAttemptAt: 999999 }),
      preventDuplicateChatFinalForParent: true,
    });

    // Unrelated retryOfMessageId MUST NOT replace f2-old
    const bad = await msgSvcB.saveMessage({
      id: mid('f2-bad'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('f2-u1'), content: 'unrelated retry',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-f2-bad', retryAttemptAt: 1000000 }),
      retryOfMessageId: mid('some-other-id'), retryAttemptAt: 1000000, preventDuplicateChatFinalForParent: true,
    });
    assert.equal(bad.id, mid('f2-old'), 'Unrelated retryOfMessageId must NOT replace f2-old');

    // Valid direct retry with LOWER retryAttemptAt (backward clock skew) MUST replace f2-old
    const good = await msgSvcB.saveMessage({
      id: mid('f2-good'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('f2-u1'), content: 'valid low-clock retry',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-f2-good', generationPhase: 'done', retryAttemptAt: 1 }),
      retryOfMessageId: mid('f2-old'), retryAttemptAt: 1, preventDuplicateChatFinalForParent: true,
    });
    assert.equal(good.id, mid('f2-good'), 'Direct retry must succeed even with backward clock skew');
    const { rows } = await poolA.query(`SELECT id, content FROM messages WHERE session_id = $1 AND response_code = 'CHAT_FINAL'`, [s]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, mid('f2-good'));
    assert.equal(rows[0].content, 'valid low-clock retry');
  });

  register('PRC02-PG-11', 'PG-RB01..PG-RB10: real ConversationMessageService.saveMessage db.transaction rollback preserves durable rows and cache cleanly', async () => {
    const s = sid('app-tx-rollback');
    await seedSession(s, 1000);
    const svc = new ConversationMessageService();

    // Seed turn 1 (target) and turn 2 (unrelated branch)
    await svc.saveMessage({ id: mid('rb-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER', interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'rb prompt 1' });
    await svc.saveMessage({
      id: mid('rb-orig'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('rb-u1'), content: 'durable original rb',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-rb-orig', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    await svc.saveMessage({ id: mid('rb-u2'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER', interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'rb prompt 2' });
    await svc.saveMessage({
      id: mid('rb-unrelated'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('rb-u2'), content: 'unrelated survives rb',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-rb-unrel', generationPhase: 'done' }),
    });

    const snapshotDb = async () =>
      (await poolA.query(
        `SELECT id, role, content, parent_message_id, attachments FROM messages WHERE session_id = $1 ORDER BY id`,
        [s],
      )).rows;
    const baselineRows = await snapshotDb();

    const origTx = (db as any).transaction.bind(db);
    let deleteExecutedBeforeFail = false;
    let injectedFailCount = 0;

    // PG-RB02: Fail BEFORE mutation (inside real db.transaction before tx.delete executes)
    try {
      (db as any).transaction = async (cb: any, cfg?: any) =>
        origTx(async (tx: any) => {
          const wrappedTx = new Proxy(tx, {
            get(target, prop, receiver) {
              if (prop === 'delete') {
                return () => {
                  injectedFailCount += 1;
                  throw new Error('SYNTHETIC_FAIL_BEFORE_DELETE');
                };
              }
              return Reflect.get(target, prop, receiver);
            },
          });
          return cb(wrappedTx);
        }, cfg);

      await svc.saveMessage({
        id: mid('rb-fail-before'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
        interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
        parentMessageId: mid('rb-u1'), content: 'must not commit before',
        attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-rb-fb', generationPhase: 'done' }),
        retryOfMessageId: mid('rb-orig'), preventDuplicateChatFinalForParent: true,
      });
    } finally {
      (db as any).transaction = origTx;
    }
    assert.equal(injectedFailCount, 1, 'PG-RB02 must trigger before tx.delete');
    assert.deepEqual(await snapshotDb(), baselineRows, 'PG-RB02 must leave DB unchanged');

    // PG-RB03..PG-RB06: Fail AFTER real PostgreSQL tx.delete executes and BEFORE commit (forces real ROLLBACK on same client)
    (svc as any).dbAvailable = true;
    (svc as any).lastDbCheck = 0;
    let sawZeroRowsInsideTx = false;
    injectedFailCount = 0;
    try {
      (db as any).transaction = async (cb: any, cfg?: any) =>
        origTx(async (tx: any) => {
          const wrappedTx = new Proxy(tx, {
            get(target, prop, receiver) {
              if (prop === 'delete') {
                const realDelete = Reflect.get(target, prop, receiver).bind(target);
                return (...args: any[]) => {
                  const qb = realDelete(...args);
                  const origWhere = qb.where.bind(qb);
                  qb.where = async (...wArgs: any[]) => {
                    const out = await origWhere(...wArgs);
                    deleteExecutedBeforeFail = true;
                    // Verify inside the active transaction that the DELETE genuinely executed before we fail the insert
                    const check = await tx.execute(
                      (await import('drizzle-orm')).sql`SELECT id FROM messages WHERE id = ${mid('rb-orig')}`,
                    );
                    sawZeroRowsInsideTx = (check.rows?.length ?? 0) === 0;
                    return out;
                  };
                  return qb;
                };
              }
              if (prop === 'insert') {
                return () => {
                  injectedFailCount += 1;
                  throw new Error('SYNTHETIC_FAIL_AFTER_DELETE_BEFORE_COMMIT');
                };
              }
              return Reflect.get(target, prop, receiver);
            },
          });
          return cb(wrappedTx);
        }, cfg);

      await svc.saveMessage({
        id: mid('rb-fail-after'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
        interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
        parentMessageId: mid('rb-u1'), content: 'must not commit after',
        attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-rb-fa', generationPhase: 'done' }),
        retryOfMessageId: mid('rb-orig'), preventDuplicateChatFinalForParent: true,
      });
    } finally {
      (db as any).transaction = origTx;
    }

    assert.equal(deleteExecutedBeforeFail, true, 'PG-RB03 real tx.delete must execute before failure injection');
    assert.equal(sawZeroRowsInsideTx, true, 'PG-RB03 row must be deleted inside active tx before rollback');
    assert.equal(injectedFailCount, 1, 'PG-RB03 failure must fire on tx.insert before commit');

    // PG-RB04/05/06: Original row preserved with exact fields, replacement absent, unrelated branch intact
    assert.deepEqual(await snapshotDb(), baselineRows, 'PG-RB04..06 DB rows must match pre-failure snapshot exactly after rollback');

    // PG-RB07: In-memory cache MUST NOT contain the rolled-back replacement
    const memRows: any[] = (svc as any).inMemoryMessages.get(s) || [];
    assert.equal(memRows.some((m) => m.id === mid('rb-fail-after')), false, 'PG-RB07 cache must not contain rolled-back replacement');

    // PG-RB08: Fresh ConversationMessageService hydration matches PostgreSQL exactly
    const freshSvc = new ConversationMessageService();
    const hydrated = await freshSvc.getSessionMessages(s, userA);
    assert.deepEqual(hydrated.map((m) => m.id).sort(), baselineRows.map((r: any) => r.id).sort(), 'PG-RB08 fresh hydration must match DB');

    // PG-RB01/09: Subsequent valid retry transaction succeeds cleanly (positive control + recovery)
    const recovered = await freshSvc.saveMessage({
      id: mid('rb-valid-after'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('rb-u1'), content: 'recovered retry committed',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-rb-ok', generationPhase: 'done' }),
      retryOfMessageId: mid('rb-orig'), preventDuplicateChatFinalForParent: true,
    });
    assert.equal(recovered.id, mid('rb-valid-after'), 'PG-RB09 subsequent valid tx must succeed');
    const afterRecovery = await snapshotDb();
    const idsAfterRecovery = afterRecovery.map((r: any) => r.id).sort();
    assert.deepEqual(idsAfterRecovery, [mid('rb-u1'), mid('rb-u2'), mid('rb-unrelated'), mid('rb-valid-after')].sort());
    assert.equal(afterRecovery.find((r: any) => r.id === mid('rb-valid-after'))?.content, 'recovered retry committed');
    assert.equal(afterRecovery.find((r: any) => r.id === mid('rb-unrelated'))?.content, 'unrelated survives rb');

    // PG-RB10: Pool checkout health check (no leaked idle-in-transaction connections)
    const checkClient = await poolA.connect();
    try {
      const { rows } = await checkClient.query(`SELECT 1 AS ok`);
      assert.equal(rows[0].ok, 1);
    } finally {
      checkClient.release();
    }
  });

  register('PRC02-PG-12', 'PRC-02.3-01 real-PG: rejects non-done, stopped, errored, missing-phase, and mixed-batch supersession without deleting durable rows', async () => {
    const s = sid('terminal-pg');
    await seedSession(s, 1000);
    await msgSvcA.saveMessage({ id: mid('tm-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER', interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'tm u1' });
    await msgSvcA.saveMessage({
      id: mid('tm-orig'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('tm-u1'), content: 'durable tm orig',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-tm-orig', generationPhase: 'done' }),
    });

    const badPayloads: Array<{ label: string; msg: Record<string, unknown> }> = [
      { label: 'streaming', msg: { generationPhase: 'streaming' } },
      { label: 'error', msg: { generationPhase: 'error' } },
      { label: 'failed', msg: { generationPhase: 'failed' } },
      { label: 'interrupted', msg: { generationPhase: 'interrupted' } },
      { label: 'stopped', msg: { generationPhase: 'stopped', stopped: true } },
      { label: 'missing_phase', msg: {} },
      { label: 'done_plus_error', msg: { generationPhase: 'done', error: 'upstream boom' } },
      { label: 'done_plus_stopped', msg: { generationPhase: 'done', stopped: true } },
      { label: 'chat_error_code', msg: { generationPhase: 'done', responseCode: 'CHAT_ERROR' } },
    ];

    for (let i = 0; i < badPayloads.length; i++) {
      const bp = badPayloads[i];
      const replId = mid(`tm-bad-${i}`);
      const genId = `gen-tm-bad-${i}`;
      const res = await putState(tokenA, {
        partial: true,
        operationType: 'chat_completion',
        sessions: [{
          id: s, title: 'PRC02 Test', updatedAt: 2000 + i,
          messages: [
            { id: mid('tm-u1'), role: 'user', content: 'tm u1', interactionType: 'CHAT' },
            { id: replId, role: 'model', content: `bad ${bp.label}`, interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', parentMessageId: mid('tm-u1'), retryOfMessageId: mid('tm-orig'), generationId: genId, ...bp.msg },
          ],
          supersededTargets: [{
            targetAssistantId: mid('tm-orig'),
            parentUserMessageId: mid('tm-u1'),
            replacementAssistantId: replId,
            generationId: genId,
          }],
        }],
      });
      assert.equal(res.status, 200, `${bp.label} PUT must respond 200`);
    }

    // Confirm durable original row survived ALL invalid supersession attempts
    const { rows: afterInvalid } = await poolA.query(
      `SELECT id, content, parent_message_id FROM messages WHERE session_id = $1 AND id = $2`,
      [s, mid('tm-orig')],
    );
    assert.equal(afterInvalid.length, 1, 'tm-orig must survive every non-done/invalid supersession attempt');
    assert.equal(afterInvalid[0].content, 'durable tm orig');
    assert.equal(afterInvalid[0].parent_message_id, mid('tm-u1'));

    // Positive control: explicit generationPhase='done' replaces tm-orig cleanly
    const goodRes = await putState(tokenA, {
      partial: true,
      operationType: 'chat_completion',
      sessions: [{
        id: s, title: 'PRC02 Test', updatedAt: 5000,
        messages: [
          { id: mid('tm-u1'), role: 'user', content: 'tm u1', interactionType: 'CHAT' },
          { id: mid('tm-good'), role: 'model', content: 'clean done replacement', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', parentMessageId: mid('tm-u1'), retryOfMessageId: mid('tm-orig'), generationId: 'gen-tm-good', generationPhase: 'done' },
        ],
        supersededTargets: [{
          targetAssistantId: mid('tm-orig'),
          parentUserMessageId: mid('tm-u1'),
          replacementAssistantId: mid('tm-good'),
          generationId: 'gen-tm-good',
        }],
      }],
    });
    assert.equal(goodRes.status, 200);
    const { rows: afterGood } = await poolA.query(
      `SELECT id, content FROM messages WHERE session_id = $1 AND id IN ($2, $3)`,
      [s, mid('tm-orig'), mid('tm-good')],
    );
    assert.deepEqual(afterGood.map((r) => r.id), [mid('tm-good')]);
    assert.equal(afterGood[0].content, 'clean done replacement');
  });

  register('PRC02-PG-13', 'PRC-02.4-03 real-PG: saveMessageWithOutcome reports truthful persistedDurably across commit, rejected_finality, rejected_sibling, and tx failure', async () => {
    const s = sid('ack-pg');
    await seedSession(s, 1000);
    const svc = new ConversationMessageService();

    // 1. Real commit -> persistedDurably: true, status: 'persisted_db'
    const u1 = await svc.saveMessageWithOutcome({
      id: mid('ack-u1'), sessionId: s, userId: userA, role: 'user', messageRole: 'USER',
      interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'ack prompt',
    });
    assert.equal(u1.persistedDurably, true);
    assert.equal(u1.status, 'persisted_db');
    assert.equal(u1.message.id, mid('ack-u1'));

    const stoppedCommit = await svc.saveMessageWithOutcome({
      id: mid('ack-stop'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('ack-u1'), content: 'durable stopped partial',
      attachments: encodeMessageMetaIntoAttachments([], { stopped: true, generationPhase: 'stopped', generationId: 'gen-ack-stop' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(stoppedCommit.persistedDurably, true);
    assert.equal(stoppedCommit.status, 'persisted_db');

    // 2. Overwrite attempt against stopped row -> rejected_finality, persistedDurably: false
    const blockedOverwrite = await svc.saveMessageWithOutcome({
      id: mid('ack-stop'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('ack-u1'), content: 'late overwrite must fail',
      attachments: encodeMessageMetaIntoAttachments([], { generationPhase: 'done', generationId: 'gen-ack-late' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(blockedOverwrite.persistedDurably, false);
    assert.equal(blockedOverwrite.status, 'rejected_finality');
    assert.equal(blockedOverwrite.message.content, 'durable stopped partial');

    // Non-sibling blocked overwrite against stopped row -> rejected_finality, persistedDurably: false
    const blockedNonSibling = await svc.saveMessageWithOutcome({
      id: mid('ack-stop'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'ERROR', responseCode: 'CHAT_ERROR',
      content: 'late error must not overwrite stopped',
    });
    assert.equal(blockedNonSibling.persistedDurably, false);
    assert.equal(blockedNonSibling.status, 'rejected_finality');

    // 3. Stale sibling losing to committed winner -> rejected_sibling, persistedDurably: false
    const winner = await svc.saveMessageWithOutcome({
      id: mid('ack-win'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('ack-u1'), content: 'winner ack',
      attachments: encodeMessageMetaIntoAttachments([], { generationPhase: 'done', generationId: 'gen-ack-win' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(winner.persistedDurably, true);
    assert.equal(winner.status, 'persisted_db');

    const staleLoser = await svc.saveMessageWithOutcome({
      id: mid('ack-stale'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: mid('ack-u1'), content: 'stale ack',
      attachments: encodeMessageMetaIntoAttachments([], { generationPhase: 'done', generationId: 'gen-ack-stale' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(staleLoser.persistedDurably, false);
    assert.equal(staleLoser.status, 'rejected_sibling');
    assert.equal(staleLoser.message.id, mid('ack-win'));

    // 4. Injected tx failure / rollback -> failed_db, persistedDurably: false (isolated instance + exact descriptor restore)
    const ackFailSvc = new ConversationMessageService();
    const hasOwnTx13 = Object.prototype.hasOwnProperty.call(db, 'transaction');
    const origTx13 = (db as any).transaction;
    try {
      (db as any).transaction = async () => {
        throw new Error('SYNTHETIC_ACK_PG_TX_FAIL');
      };
      const failedOutcome = await ackFailSvc.saveMessageWithOutcome({
        id: mid('ack-tx-fail'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
        interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
        parentMessageId: mid('ack-u1'), content: 'must not persist',
        preventDuplicateChatFinalForParent: true,
      });
      assert.equal(failedOutcome.persistedDurably, false);
      assert.equal(failedOutcome.status, 'failed_db');
    } finally {
      if (hasOwnTx13) {
        (db as any).transaction = origTx13;
      } else {
        delete (db as any).transaction;
      }
    }
    assert.equal((db as any).transaction, origTx13);
    assert.equal(Object.prototype.hasOwnProperty.call(db, 'transaction'), hasOwnTx13);

    const { rows } = await poolA.query(`SELECT id, content FROM messages WHERE session_id = $1 ORDER BY id`, [s]);
    assert.deepEqual(rows.map((r) => r.id), [mid('ack-stop'), mid('ack-u1'), mid('ack-win')].sort());
    assert.equal(rows.find((r) => r.id === mid('ack-stop'))?.content, 'durable stopped partial');
  });

  // --- PRC-02.6 F02: Real PostgreSQL A05 Qualification Tests (PRC02-PG-14..25) ---
  // TESTS AND EVIDENCE ONLY — zero runtime changes, zero migrations, zero JSONB fencing, zero R7-05 changes.

  const msgSvcC = new ConversationMessageService();
  const userB = crypto.randomUUID();
  const tokenB = await makeJwt(userB);
  await poolA.query(
    `INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, 'hash', 'USER')`,
    [userB, `prc02b_${runTag}@example.test`],
  );

  const seedUser = async (sessionId: string, userMsgId: string, content = 'prompt') => {
    await msgSvcA.saveMessageWithOutcome({
      id: userMsgId, sessionId, userId: userA, role: 'user', messageRole: 'USER',
      interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content,
    });
  };

  register('PRC02-PG-14', 'H1: Legitimate first assistant write persists durably and is visible from independent poolB & service instance', async () => {
    const s = sid('pg14-h1');
    const u1 = mid('pg14-u1');
    const a1 = mid('pg14-a1');
    await seedSession(s, 1000);
    await seedUser(s, u1, 'h1 prompt');

    const outcome = await msgSvcA.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'h1 legitimate reply',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg14-1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(outcome.persistedDurably, true);
    assert.equal(outcome.status, 'persisted_db');
    assert.equal(outcome.message.id, a1);

    const { rows } = await poolB.query(
      `SELECT id, content, response_code, parent_message_id FROM messages WHERE session_id = $1 AND id = $2`,
      [s, a1],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, 'h1 legitimate reply');
    assert.equal(rows[0].response_code, 'CHAT_FINAL');
    assert.equal(rows[0].parent_message_id, u1);

    const fromSvcB = await msgSvcB.getSessionMessages(s, userA);
    assert.ok(fromSvcB.some((m) => m.id === a1 && m.content === 'h1 legitimate reply'));
  });

  register('PRC02-PG-15', 'Successful R7-05 retry replacement deletes A1 visibly on poolB and leaves strictly A2 as CHAT_FINAL', async () => {
    const s = sid('pg15-repl');
    const u1 = mid('pg15-u1');
    const a1 = mid('pg15-a1');
    const a2 = mid('pg15-a2');
    await seedSession(s, 1000);
    await seedUser(s, u1, 'replace prompt');

    const first = await msgSvcA.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'old answer A1',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg15-1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(first.persistedDurably, true);

    // R7-05 authoritativeMessages prune before Retry 2 starts
    const pruneResp = await putState(tokenA, {
      clientRevision: 100,
      partial: true,
      operationType: 'regenerate',
      sessions: [{
        id: s, title: 'PG15', updatedAt: 2000, authoritativeMessages: true,
        messages: [{ id: u1, role: 'user', content: 'replace prompt' }],
      }],
    });
    assert.equal(pruneResp.status, 200);
    assert.equal(pruneResp.body.acceptedWrite, true);

    const afterDelete = await poolB.query(`SELECT id FROM messages WHERE session_id = $1 AND id = $2`, [s, a1]);
    assert.equal(afterDelete.rows.length, 0, 'R7-05 delete of A1 must be visible from independent poolB');

    const second = await msgSvcB.saveMessageWithOutcome({
      id: a2, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'retry answer A2',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg15-2', generationPhase: 'done' }),
      retryOfMessageId: a1, retryAttemptAt: 2100, preventDuplicateChatFinalForParent: true,
    });
    assert.equal(second.persistedDurably, true);
    assert.equal(second.message.id, a2);

    const { rows } = await poolB.query(
      `SELECT id FROM messages WHERE session_id = $1 AND response_code = 'CHAT_FINAL'`,
      [s],
    );
    assert.deepEqual(rows.map((r) => r.id), [a2]);
  });

  register('PRC02-PG-16', '[CHARACTERIZATION / KNOWN_GAP] Late A1 arriving after R7-05 delete and after A2 commits is blocked; before A2 commits is unprotected', async () => {
    const sAfter = sid('pg16-after');
    const uAfter = mid('pg16-ua');
    const a1After = mid('pg16-a1a');
    const a2After = mid('pg16-a2a');
    await seedSession(sAfter, 1000);
    await seedUser(sAfter, uAfter);
    await msgSvcA.saveMessageWithOutcome({
      id: a2After, sessionId: sAfter, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: uAfter, content: 'committed A2',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg16-2', generationPhase: 'done' }),
      retryOfMessageId: a1After, retryAttemptAt: 2000, preventDuplicateChatFinalForParent: true,
    });

    const lateBlocked = await msgSvcB.saveMessageWithOutcome({
      id: a1After, sessionId: sAfter, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: uAfter, content: 'late A1 after A2',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg16-1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(lateBlocked.persistedDurably, false);
    assert.equal(lateBlocked.status, 'rejected_sibling');
    assert.equal(lateBlocked.message.id, a2After);

    const sDuring = sid('pg16-during');
    const uDuring = mid('pg16-ud');
    const a1During = mid('pg16-a1d');
    await seedSession(sDuring, 1000);
    await seedUser(sDuring, uDuring);
    await msgSvcA.saveMessageWithOutcome({
      id: a1During, sessionId: sDuring, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: uDuring, content: 'initial A1',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg16-d1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    await putState(tokenA, {
      clientRevision: 101,
      partial: true,
      operationType: 'regenerate',
      sessions: [{ id: sDuring, title: 'PG16D', updatedAt: 2000, authoritativeMessages: true, messages: [{ id: uDuring, role: 'user', content: 'prompt' }] }],
    });
    // KNOWN_GAP: No durable fence exists while Retry 2 has not yet committed A2
    const lateDuring = await msgSvcC.saveMessageWithOutcome({
      id: a1During, sessionId: sDuring, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: uDuring, content: 'late A1 during Retry 2',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg16-d1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    const { rows } = await poolB.query(`SELECT id, content FROM messages WHERE session_id = $1 AND response_code = 'CHAT_FINAL'`, [sDuring]);
    assert.equal(lateDuring.persistedDurably, true, '[KNOWN_GAP] Characterizes current lack of durable fence during open Retry 2 window');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, a1During);
  });

  register('PRC02-PG-17', '[CHARACTERIZATION / KNOWN_GAP] H2 cancel before first token: after R7-05 delete of A1 and no A2, late A1 resurrects in PostgreSQL', async () => {
    const s = sid('pg17-h2-pre');
    const u1 = mid('pg17-u1');
    const a1 = mid('pg17-a1');
    await seedSession(s, 1000);
    await seedUser(s, u1, 'h2 pre-token');

    await msgSvcA.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'committed A1 before retry',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg17-1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    await putState(tokenA, {
      clientRevision: 102,
      partial: true,
      operationType: 'regenerate',
      sessions: [{ id: s, title: 'PG17', updatedAt: 2000, authoritativeMessages: true, messages: [{ id: u1, role: 'user', content: 'h2 pre-token' }] }],
    });
    const emptyAfterDelete = await poolB.query(
      `SELECT id FROM messages WHERE session_id = $1 AND message_role = 'ASSISTANT'`,
      [s],
    );
    assert.equal(emptyAfterDelete.rows.length, 0, 'Pre-token cancel leaves zero assistant rows after R7-05 delete');

    // Simulate late Run 1 arriving from another service instance/connection after Run 2 cancelled before first token
    const lateA1 = await msgSvcB.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'resurrected late A1',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg17-1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    const { rows } = await poolB.query(`SELECT id, content FROM messages WHERE session_id = $1 AND id = $2`, [s, a1]);
    // Characterization ONLY: documents unresolved A05 defect under current schema + R7-05 (NOT asserting this is desired!)
    assert.equal(lateA1.persistedDurably, true, '[KNOWN_GAP/UNRESOLVED A05] No durable fence prevents late A1 resurrection after pre-token cancel');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, 'resurrected late A1');
  });

  register('PRC02-PG-18', 'H2 cancel after partial output: stopped A2 row presence characterizes current sibling fence behavior in PostgreSQL', async () => {
    const s = sid('pg18-h2-part');
    const u1 = mid('pg18-u1');
    const a1 = mid('pg18-a1');
    const a2 = mid('pg18-a2');
    await seedSession(s, 1000);
    await seedUser(s, u1, 'h2 partial');

    await msgSvcA.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'old A1',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg18-1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    await putState(tokenA, {
      clientRevision: 103,
      partial: true,
      operationType: 'regenerate',
      sessions: [{ id: s, title: 'PG18', updatedAt: 2000, authoritativeMessages: true, messages: [{ id: u1, role: 'user', content: 'h2 partial' }] }],
    });
    const partialA2 = await msgSvcA.saveMessageWithOutcome({
      id: a2, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'partial stopped A2',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg18-2', generationPhase: 'stopped', stopped: true }),
      retryOfMessageId: a1, retryAttemptAt: 2100, preventDuplicateChatFinalForParent: true,
    });
    assert.equal(partialA2.persistedDurably, true);

    const lateA1 = await msgSvcB.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'late A1 against stopped A2',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg18-1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    const { rows } = await poolB.query(
      `SELECT id, content FROM messages WHERE session_id = $1 AND message_role = 'ASSISTANT' ORDER BY id`,
      [s],
    );
    // Records exact DB reality (stopped rows are excluded from non-stopped sibling query in ConversationMessageService)
    assert.ok(rows.some((r) => r.id === a2 && r.content === 'partial stopped A2'), 'Stopped A2 must remain persisted');
    assert.equal(
      lateA1.persistedDurably,
      rows.some((r) => r.id === a1),
      'saveMessageWithOutcome persistedDurably must truthfully match actual PostgreSQL row existence',
    );
  });

  register('PRC02-PG-19', 'Provider failure during Retry 2 persists ERROR row without falsely claiming CHAT_FINAL durability', async () => {
    const s = sid('pg19-err');
    const u1 = mid('pg19-u1');
    const a1 = mid('pg19-a1');
    const a2Err = mid('pg19-a2e');
    await seedSession(s, 1000);
    await seedUser(s, u1, 'provider fail');

    await msgSvcA.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'old A1',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg19-1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    await putState(tokenA, {
      clientRevision: 104,
      partial: true,
      operationType: 'regenerate',
      sessions: [{ id: s, title: 'PG19', updatedAt: 2000, authoritativeMessages: true, messages: [{ id: u1, role: 'user', content: 'provider fail' }] }],
    });
    const errOutcome = await msgSvcB.saveMessageWithOutcome({
      id: a2Err, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'ERROR', responseCode: 'CHAT_ERROR',
      parentMessageId: u1, content: 'Provider unavailable',
    });
    assert.equal(errOutcome.persistedDurably, true);
    assert.equal(errOutcome.status, 'persisted_db');

    const { rows } = await poolB.query(`SELECT id, message_kind, response_code FROM messages WHERE session_id = $1 AND message_role = 'ASSISTANT'`, [s]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, a2Err);
    assert.equal(rows[0].response_code, 'CHAT_ERROR');
  });

  register('PRC02-PG-20', 'RB01..RB18: real saveMessageWithOutcome db.transaction rollback after SQL delete preserves A1 and isolates PG-21', async () => {
    const s = sid('pg20-rb');
    const u1 = mid('pg20-u1');
    const a1 = mid('pg20-a1');
    const u2 = mid('pg20-u2');
    const b1 = mid('pg20-b1-unrelated');
    const a2Fail = mid('pg20-a2-fail');
    const a2Ok = mid('pg20-a2-ok');
    const faultCanary = 'SYNTHETIC_PG20_CANARY_DO_NOT_LEAK_9F2A';

    await seedSession(s, 1000);
    const seedSvc = new ConversationMessageService();
    const rbSvc = new ConversationMessageService();
    const freshHydrateSvc = new ConversationMessageService();
    const recoverySvc = new ConversationMessageService();

    // RB01: Seed target turn (u1 -> a1) and unrelated branch (u2 -> b1) cleanly
    await seedSvc.saveMessageWithOutcome({
      id: u1, sessionId: s, userId: userA, role: 'user', messageRole: 'USER',
      interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'rollback test',
    });
    const seedA1 = await seedSvc.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'intact A1',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg20-1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(seedA1.persistedDurably, true);
    assert.equal(seedA1.status, 'persisted_db');

    await seedSvc.saveMessageWithOutcome({
      id: u2, sessionId: s, userId: userA, role: 'user', messageRole: 'USER',
      interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'unrelated branch prompt',
    });
    const seedB1 = await seedSvc.saveMessageWithOutcome({
      id: b1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u2, content: 'unrelated B1 survives rollback',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg20-b1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(seedB1.persistedDurably, true);

    const snapshotPoolB = async () =>
      (await poolB.query(
        `SELECT id, role, content, parent_message_id, response_code, attachments FROM messages WHERE session_id = $1 ORDER BY id`,
        [s],
      )).rows;

    const baselineRows = await snapshotPoolB();
    assert.equal(baselineRows.length, 4, 'RB01 baseline must include u1, a1, u2, b1 on independent poolB');
    assert.equal(baselineRows.find((r: any) => r.id === a1)?.content, 'intact A1');
    assert.equal(baselineRows.find((r: any) => r.id === b1)?.content, 'unrelated B1 survives rollback');

    // Warm rbSvc cache with A1 to prove rollback does not corrupt or evict committed state
    const warmed = await rbSvc.getSessionMessages(s, userA);
    assert.ok(warmed.some((m) => m.id === a1), 'RB10 precondition: rbSvc cache warmed with A1');

    // RB02..RB05: Reuse PG-11 Proxy-based real db.transaction instrumentation against saveMessageWithOutcome.
    // The real SQL tx.delete executes inside the active transaction; we verify A1 is gone inside the tx,
    // then throw a synthetic fault strictly AFTER mutation and BEFORE commit so PostgreSQL executes ROLLBACK.
    const hasOwnTx = Object.prototype.hasOwnProperty.call(db, 'transaction');
    const origTxRef = (db as any).transaction;
    const origTxBound = origTxRef.bind(db);
    const { sql: drizzleSql } = await import('drizzle-orm');

    let enteredRealTx = false;
    let deleteExecuted = false;
    let sawA1DeletedInsideTx = false;
    let injectedPostDeleteFault = false;
    let deleteExecError: unknown = null;

    const origWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: any[]) => {
      warnings.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };

    let failed: Awaited<ReturnType<typeof rbSvc.saveMessageWithOutcome>>;
    try {
      (db as any).transaction = async (cb: any, cfg?: any) =>
        origTxBound(async (tx: any) => {
          enteredRealTx = true;
          const wrappedTx = new Proxy(tx, {
            get(target, prop, receiver) {
              if (prop === 'delete') {
                const realDelete = Reflect.get(target, prop, receiver).bind(target);
                return (...args: any[]) => {
                  const qb = realDelete(...args);
                  const origWhere = qb.where.bind(qb);
                  qb.where = async (...wArgs: any[]) => {
                    try {
                      const out = await origWhere(...wArgs);
                      deleteExecuted = true;
                      const check = await tx.execute(
                        drizzleSql`SELECT id FROM messages WHERE id = ${a1}`,
                      );
                      sawA1DeletedInsideTx = (check.rows?.length ?? 0) === 0;
                      return out;
                    } catch (err) {
                      deleteExecError = err;
                      throw err;
                    }
                  };
                  return qb;
                };
              }
              if (prop === 'insert') {
                return () => {
                  assert.equal(deleteExecuted, true, 'RB05 synthetic fault must fire strictly AFTER real tx.delete');
                  injectedPostDeleteFault = true;
                  throw new Error(faultCanary);
                };
              }
              return Reflect.get(target, prop, receiver);
            },
          });
          return cb(wrappedTx);
        }, cfg);

      failed = await rbSvc.saveMessageWithOutcome({
        id: a2Fail, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
        interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
        parentMessageId: u1, content: 'must not commit after rollback',
        attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg20-fail', generationPhase: 'done' }),
        retryOfMessageId: a1, retryAttemptAt: 2100, preventDuplicateChatFinalForParent: true,
      });
    } finally {
      console.warn = origWarn;
      if (hasOwnTx) {
        (db as any).transaction = origTxRef;
      } else {
        delete (db as any).transaction;
      }
    }

    // RB02..RB08: Verify real transaction entry, intermediate delete, post-delete fault, truthful outcome, exact restore
    assert.equal(deleteExecError, null, `RB03 tx.delete must succeed before fault injection: ${String(deleteExecError)}`);
    assert.equal(enteredRealTx, true, 'RB02 must enter real db.transaction');
    assert.equal(deleteExecuted, true, 'RB03 real tx.delete must execute inside active PostgreSQL transaction');
    assert.equal(sawA1DeletedInsideTx, true, 'RB04 A1 must be visibly deleted inside the active transaction before rollback');
    assert.equal(injectedPostDeleteFault, true, 'RB05 fault must inject after delete and before commit');
    assert.equal(failed.persistedDurably, false, 'RB06 failed rollback outcome must report persistedDurably=false');
    assert.equal(failed.status, 'failed_db', 'RB07 failed rollback outcome must report status=failed_db');
    assert.equal((db as any).transaction, origTxRef, 'RB08 db.transaction must restore exact original reference');
    assert.equal(Object.prototype.hasOwnProperty.call(db, 'transaction'), hasOwnTx, 'RB08 db.transaction ownership flag must match');

    // RB09: Independent poolB confirms committed rows match baseline exactly (A1 intact, a2Fail absent, B1 intact)
    const afterRollbackRows = await snapshotPoolB();
    assert.deepEqual(afterRollbackRows, baselineRows, 'RB09 poolB committed rows must match baseline byte-for-byte after rollback');

    // RB10: rbSvc cache must NOT contain rolled-back replacement and must retain A1
    const rbMemRows: any[] = (rbSvc as any).inMemoryMessages.get(s) || [];
    assert.equal(rbMemRows.some((m) => m.id === a2Fail), false, 'RB10 cache must never hold rolled-back replacement');
    assert.equal(rbMemRows.some((m) => m.id === a1), true, 'RB10 cache must preserve committed A1');

    // RB11: Fresh ConversationMessageService hydration matches poolB exactly
    const hydrated = await freshHydrateSvc.getSessionMessages(s, userA);
    assert.deepEqual(
      hydrated.map((m) => m.id).sort(),
      baselineRows.map((r: any) => r.id).sort(),
      'RB11 fresh service hydration must match committed DB rows',
    );
    assert.equal(hydrated.some((m) => m.id === a2Fail), false);
    assert.equal(hydrated.find((m) => m.id === a1)?.content, 'intact A1');

    // RB12..RB14: Zero canary leakage in returned errorMessage or console warnings; ACK predicate strictly false
    assert.equal(String(failed.errorMessage || '').includes(faultCanary), false, 'RB12 errorMessage must not leak raw fault canary');
    assert.match(String(failed.errorMessage || ''), /^db_persistence_failed:[a-z_]+$/, 'RB12 errorMessage must be allowlisted code');
    const isDurableAckEligible = (outcome: { persistedDurably: boolean; status: string; message: { id: string } }, expectedId: string) =>
      outcome.persistedDurably === true && outcome.status === 'persisted_db' && outcome.message.id === expectedId;
    assert.equal(
      isDurableAckEligible(failed, a2Fail),
      false,
      'RB13 durable ACK predicate must be strictly false after rollback',
    );
    assert.equal(warnings.join('\n').includes(faultCanary), false, 'RB14 console warnings must not leak raw fault canary');

    // RB15: Pool checkout health check on independent poolB
    const checkClient = await poolB.connect();
    try {
      const { rows: okRows } = await checkClient.query(`SELECT 1 AS ok`);
      assert.equal(okRows[0].ok, 1, 'RB15 poolB must stay healthy with no leaked tx state');
    } finally {
      checkClient.release();
    }

    // RB16..RB17: rbSvc naturally entered production cooldown (not bypassed); fresh recoverySvc commits valid retry cleanly
    assert.equal((rbSvc as any).dbAvailable, false, 'RB17 poisoned rbSvc should naturally remain in cooldown');
    assert.equal((recoverySvc as any).dbAvailable, true, 'RB17 fresh recoverySvc must be isolated from rbSvc cooldown');

    const recovered = await recoverySvc.saveMessageWithOutcome({
      id: a2Ok, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'recovered A2 committed',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg20-ok', generationPhase: 'done' }),
      retryOfMessageId: a1, retryAttemptAt: 2200, preventDuplicateChatFinalForParent: true,
    });
    assert.equal(recovered.persistedDurably, true, 'RB16 positive control replacement must commit durably');
    assert.equal(recovered.status, 'persisted_db');
    assert.equal(recovered.message.id, a2Ok);

    const afterRecoveryRows = await snapshotPoolB();
    assert.deepEqual(
      afterRecoveryRows.map((r: any) => r.id).sort(),
      [u1, u2, b1, a2Ok].sort(),
      'RB16 poolB must contain strictly u1, u2, b1, and recovered a2Ok (no a1, no a2Fail)',
    );
    assert.equal(afterRecoveryRows.find((r: any) => r.id === a2Ok)?.content, 'recovered A2 committed');
    assert.equal(afterRecoveryRows.find((r: any) => r.id === b1)?.content, 'unrelated B1 survives rollback');
  });

  register('PRC02-PG-21', 'Retry 3 sequence across three fresh isolated service instances (svc1/svc2/svc3) leaves strictly A3 durable on poolB', async () => {
    const s = sid('pg21-r3');
    const u1 = mid('pg21-u1');
    const a1 = mid('pg21-a1');
    const a2 = mid('pg21-a2');
    const a3 = mid('pg21-a3');

    // Fresh isolated instances — never reuse shared msgSvcC that may carry prior cooldown state
    const svc1 = new ConversationMessageService();
    const svc2 = new ConversationMessageService();
    const svc3 = new ConversationMessageService();
    const hydrateSvc = new ConversationMessageService();

    await seedSession(s, 1000);
    await seedUser(s, u1, 'retry 3 prompt');

    // 1. A1 commits cleanly on svc1 and is visible on independent poolB
    const out1 = await svc1.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'A1',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(out1.persistedDurably, true, 'PG21[1] A1 must persist durably');
    assert.equal(out1.status, 'persisted_db', 'PG21[1] A1 status must be persisted_db');
    assert.equal(out1.message.id, a1, 'PG21[1] A1 id mismatch');
    const afterA1 = await poolB.query(`SELECT id, content FROM messages WHERE session_id = $1 AND message_role = 'ASSISTANT'`, [s]);
    assert.deepEqual(afterA1.rows.map((r) => ({ id: r.id, content: r.content })), [{ id: a1, content: 'A1' }]);

    // 2. First R7-05 authoritative prune removes A1 visibly on poolB
    const prune1 = await putState(tokenA, {
      clientRevision: 105, partial: true, operationType: 'regenerate',
      sessions: [{ id: s, title: 'PG21', updatedAt: 2000, authoritativeMessages: true, messages: [{ id: u1, role: 'user', content: 'retry 3 prompt' }] }],
    });
    assert.equal(prune1.status, 200, 'PG21[2] first R7-05 prune HTTP status must be 200');
    assert.equal(prune1.body.acceptedWrite, true, 'PG21[2] first R7-05 prune must be accepted');
    const afterPrune1 = await poolB.query(`SELECT id FROM messages WHERE session_id = $1 AND message_role = 'ASSISTANT'`, [s]);
    assert.equal(afterPrune1.rows.length, 0, 'PG21[2] A1 must be absent on poolB after first prune');

    // 3. A2 (stopped) commits cleanly on svc2 and is visible on independent poolB
    const out2 = await svc2.saveMessageWithOutcome({
      id: a2, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'A2 stopped',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g2', generationPhase: 'stopped', stopped: true }),
      retryOfMessageId: a1, retryAttemptAt: 2100, preventDuplicateChatFinalForParent: true,
    });
    assert.equal(out2.persistedDurably, true, 'PG21[3] A2 must persist durably');
    assert.equal(out2.status, 'persisted_db', 'PG21[3] A2 status must be persisted_db');
    assert.equal(out2.message.id, a2, 'PG21[3] A2 id mismatch');
    const afterA2 = await poolB.query(`SELECT id, content FROM messages WHERE session_id = $1 AND message_role = 'ASSISTANT'`, [s]);
    assert.deepEqual(afterA2.rows.map((r) => ({ id: r.id, content: r.content })), [{ id: a2, content: 'A2 stopped' }]);

    // 4. Second R7-05 authoritative prune removes A2 visibly on poolB
    const prune2 = await putState(tokenA, {
      clientRevision: 106, partial: true, operationType: 'regenerate',
      sessions: [{ id: s, title: 'PG21', updatedAt: 3000, authoritativeMessages: true, messages: [{ id: u1, role: 'user', content: 'retry 3 prompt' }] }],
    });
    assert.equal(prune2.status, 200, 'PG21[4] second R7-05 prune HTTP status must be 200');
    assert.equal(prune2.body.acceptedWrite, true, 'PG21[4] second R7-05 prune must be accepted');
    const afterPrune2 = await poolB.query(`SELECT id FROM messages WHERE session_id = $1 AND message_role = 'ASSISTANT'`, [s]);
    assert.equal(afterPrune2.rows.length, 0, 'PG21[4] A2 must be absent on poolB after second prune');

    // 5..8. A3 commits durably on fresh svc3 with exact status, id, and content
    const out3 = await svc3.saveMessageWithOutcome({
      id: a3, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'A3 final',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g3', generationPhase: 'done' }),
      retryOfMessageId: a2, retryAttemptAt: 3100, preventDuplicateChatFinalForParent: true,
    });
    assert.equal(out3.persistedDurably, true, 'PG21[5] A3 must persist durably');
    assert.equal(out3.status, 'persisted_db', 'PG21[6] A3 status must be persisted_db');
    assert.equal(out3.message.id, a3, 'PG21[7] A3 id mismatch');
    assert.equal(out3.message.content, 'A3 final', 'PG21[8] A3 content mismatch');

    // 9. poolB confirms exact 1 surviving assistant row, parent binding, ownership, and zero A1/A2
    const { rows } = await poolB.query(
      `SELECT id, content, parent_message_id, response_code, message_role FROM messages WHERE session_id = $1 AND message_role = 'ASSISTANT'`,
      [s],
    );
    assert.equal(rows.length, 1, 'PG21[9] strictly one assistant row must survive');
    assert.equal(rows[0].id, a3);
    assert.equal(rows[0].content, 'A3 final');
    assert.equal(rows[0].parent_message_id, u1);
    assert.equal(rows[0].response_code, 'CHAT_FINAL');
    assert.equal(rows.some((r) => r.id === a1 || r.id === a2), false);

    // 10. Fresh service hydration reads [u1, a3] cleanly with zero duplicates and zero A1/A2
    const hydrated = await hydrateSvc.getSessionMessages(s, userA);
    assert.deepEqual(hydrated.map((m) => m.id).sort(), [u1, a3].sort(), 'PG21[10] fresh hydration must contain strictly u1 and a3');
    assert.equal(hydrated.find((m) => m.id === a3)?.content, 'A3 final');
  });

  register('PRC02-PG-22', 'Distinguishes committed-and-deleted A1 vs never-committed Run 1: both leave zero rows and zero metadata fence keys', async () => {
    const s = sid('pg22-dist');
    const u1 = mid('pg22-u1');
    const a1CommittedDeleted = mid('pg22-a1-del');
    const a1NeverCommitted = mid('pg22-a1-never');
    await seedSession(s, 1000);
    await seedUser(s, u1, 'distinguish');

    await msgSvcA.saveMessageWithOutcome({
      id: a1CommittedDeleted, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'committed then deleted',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-del', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    await putState(tokenA, {
      clientRevision: 107, partial: true, operationType: 'regenerate',
      sessions: [{ id: s, title: 'PG22', updatedAt: 2000, authoritativeMessages: true, messages: [{ id: u1, role: 'user', content: 'distinguish' }] }],
    });

    const msgRows = await poolB.query(
      `SELECT id FROM messages WHERE session_id = $1 AND id = ANY($2::text[])`,
      [s, [a1CommittedDeleted, a1NeverCommitted]],
    );
    assert.equal(msgRows.rows.length, 0, 'Both committed-and-deleted A1 and never-committed A1 leave zero DB rows');

    const metaRow = await poolB.query(`SELECT metadata FROM sessions WHERE id = $1`, [s]);
    const meta = (metaRow.rows[0]?.metadata || {}) as Record<string, unknown>;
    assert.equal(Object.prototype.hasOwnProperty.call(meta, '__dgMeta'), false, 'No JSONB __dgMeta fencing allowed');
    assert.equal(JSON.stringify(meta).includes('tombstone'), false, 'No tombstone metadata allowed');
  });

  register('PRC02-PG-23', 'Real fresh-process / cold-start hydration reads committed PostgreSQL rows with empty module globals', async () => {
    const s = sid('pg23-cold');
    const u1 = mid('pg23-u1');
    const a1 = mid('pg23-a1');
    await seedSession(s, 1000);
    await seedUser(s, u1, 'cold start');
    await msgSvcA.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'durable across child process',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-cold', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });

    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import pg from 'pg';
         const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
         const res = await pool.query('SELECT id, content FROM messages WHERE session_id = $1 AND id = $2', [process.argv[1], process.argv[2]]);
         await pool.end();
         console.log(JSON.stringify(res.rows));`,
        s,
        a1,
      ],
      { env: { ...process.env, DATABASE_URL: validatedDbUrl }, encoding: 'utf8' },
    );
    assert.equal(child.status, 0, `Child process hydration failed: ${child.stderr}`);
    const parsed = JSON.parse(child.stdout.trim());
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, a1);
    assert.equal(parsed[0].content, 'durable across child process');
  });

  register('PRC02-PG-24', 'Cross-user and cross-session controls prevent userB from reading or deleting userA committed rows', async () => {
    const sA = sid('pg24-usera');
    const uA = mid('pg24-ua');
    const aA = mid('pg24-aa');
    await seedSession(sA, 1000);
    await seedUser(sA, uA, 'private userA prompt');
    await msgSvcA.saveMessageWithOutcome({
      id: aA, sessionId: sA, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: uA, content: 'private userA answer',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-ua', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });

    // User B tries to overwrite/prune user A's session via /api/user/state
    const crossPut = await putState(tokenB, {
      clientRevision: 1, partial: true, operationType: 'regenerate',
      sessions: [{ id: sA, title: 'Hijack', updatedAt: 99999, authoritativeMessages: true, messages: [] }],
    });
    assert.equal(crossPut.body.appliedSessionIds?.includes(sA) ?? false, false);

    // User B tries to read user A's messages via ConversationMessageService
    const leaked = await msgSvcB.getSessionMessages(sA, userB);
    assert.equal(leaked.length, 0, 'userB must not read userA session messages');

    // Confirm row untouched on poolB
    const { rows } = await poolB.query(`SELECT id, content FROM messages WHERE session_id = $1 AND id = $2`, [sA, aA]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, 'private userA answer');
  });

  register('PRC02-PG-25', 'R7-05 deletion visibility & false-ACK truthfulness matrix on real PostgreSQL', async () => {
    const s = sid('pg25-ack');
    const u1 = mid('pg25-u1');
    const aWin = mid('pg25-win');
    const aLose = mid('pg25-lose');
    await seedSession(s, 1000);
    await seedUser(s, u1, 'ack matrix');

    const win = await msgSvcA.saveMessageWithOutcome({
      id: aWin, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'durable winner',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-win', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(win.persistedDurably === true && win.status === 'persisted_db' && win.message.id === aWin, true);

    const lose = await msgSvcB.saveMessageWithOutcome({
      id: aLose, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'rejected loser',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-lose', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(lose.persistedDurably, false);
    assert.equal(lose.status, 'rejected_sibling');
    assert.equal(lose.message.id === aLose, false, 'Suppressed ACK condition must reject mismatched message.id');

    const { rows } = await poolB.query(`SELECT id FROM messages WHERE session_id = $1 AND message_role = 'ASSISTANT'`, [s]);
    assert.deepEqual(rows.map((r) => r.id), [aWin]);
  });

  // =========================================================================
  // PREF-01A.5.1 — Real Multi-Process PostgreSQL Revision Qualification (PG01..PG08)
  // Uses separate Node child processes mounting the real production UserController
  // with independent process-local `userStateRevisions` Maps against real PostgreSQL.
  // =========================================================================
  const spawnWorker = async (): Promise<{
    baseUrl: string;
    pid: number;
    stop: () => Promise<void>;
  }> => {
    const workerScript = path.resolve('src/server/tests/fixtures/pref01a51RevisionWorker.ts');
    const child: ChildProcess = spawn(
      process.execPath,
      ['--import', 'tsx', workerScript],
      {
        env: {
          ...process.env,
          DATABASE_URL: validatedDbUrl,
          JWT_SECRET: process.env.JWT_SECRET,
          ENCRYPTION_MASTER_KEY: process.env.ENCRYPTION_MASTER_KEY,
          DEVGENIE_SKIP_AUTO_MIGRATIONS: 'true',
          ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
          USE_EXECUTION_TOOLS: 'false',
          NODE_ENV: 'test',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const rl = readline.createInterface({ input: child.stdout! });
    const ready = await new Promise<{ port: number; pid: number }>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error('pref01a51RevisionWorker timed out waiting for ready'));
      }, 10000);
      rl.on('line', (line) => {
        try {
          const parsed = JSON.parse(line);
          if (parsed?.ready && typeof parsed.port === 'number') {
            clearTimeout(timer);
            resolve({ port: parsed.port, pid: parsed.pid });
          }
        } catch {
          // ignore non-JSON boot logs
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`pref01a51RevisionWorker exited prematurely with code ${code}`));
      });
    });
    const stop = async () => {
      rl.close();
      if (child.exitCode === null) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 3000);
          child.once('exit', () => {
            clearTimeout(t);
            resolve();
          });
          child.kill('SIGTERM');
        });
      }
    };
    return { baseUrl: `http://127.0.0.1:${ready.port}`, pid: ready.pid, stop };
  };

  const fetchStateAt = async (url: string, token: string) => {
    const resp = await fetch(`${url}/api/user/state`, { headers: { Authorization: `Bearer ${token}` } });
    return { status: resp.status, body: (await resp.json()) as any };
  };

  const putStateAt = async (url: string, token: string, body: Record<string, unknown>) => {
    const resp = await fetch(`${url}/api/user/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: resp.status, body: (await resp.json()) as any };
  };

  const pgUsersToCleanup: string[] = [];
  const createDisposableUser = async (label: string) => {
    const id = crypto.randomUUID();
    pgUsersToCleanup.push(id);
    await poolA.query(
      `INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, 'hash', 'USER')`,
      [id, `pref01a51_${label}_${runTag}@example.test`],
    );
    return { id, token: await makeJwt(id) };
  };

  register('PREF01A51-PG01', '[REAL_MULTIPROCESS_WITH_REAL_PG] Warm proc rev 32 rejects cold proc rev 1 OpenRouter->NVIDIA switch', async () => {
    const wA = await spawnWorker();
    const wB = await spawnWorker();
    try {
      assert.notEqual(wA.pid, wB.pid);
      const u = await createDisposableUser('pg01');
      const warmSeed = await putStateAt(wA.baseUrl, u.token, {
        clientRevision: 32, partial: true, operationType: 'preference_update',
        preferences: { activeKeyId: 'key-or', currentModel: 'flint' },
      });
      assert.equal(warmSeed.body.acceptedWrite, true);
      assert.equal(warmSeed.body.revision, 32);

      // Cold worker B reads revision 0 despite PostgreSQL having persisted prefs
      const coldRead = await fetchStateAt(wB.baseUrl, u.token);
      assert.equal(coldRead.body.revision, 0);
      assert.equal(coldRead.body.preferences?.activeKeyId, 'key-or');

      // Client sends clientRevision 1 to warm worker A -> rejected as staleIgnored at rev 32
      const stalePut = await putStateAt(wA.baseUrl, u.token, {
        clientRevision: 1, partial: true, operationType: 'preference_update',
        preferences: { activeKeyId: 'key-nv', currentModel: 'nano' },
      });
      assert.equal(stalePut.status, 200);
      assert.equal(stalePut.body.acceptedWrite, false);
      assert.equal(stalePut.body.staleIgnored, true);
      assert.equal(stalePut.body.revision, 32);
      const { rows } = await poolA.query(`SELECT active_key_id FROM user_preferences WHERE user_id = $1`, [u.id]);
      assert.equal(rows[0]?.active_key_id, 'key-or');
    } finally {
      await Promise.all([wA.stop(), wB.stop()]);
    }
  });

  register('PREF01A51-PG02', '[REAL_MULTIPROCESS_WITH_REAL_PG] Reverse routing: stale clientRevision 1 commits on cold proc B and overwrites warm proc A prefs', async () => {
    const wA = await spawnWorker();
    const wB = await spawnWorker();
    try {
      const u = await createDisposableUser('pg02');
      await putStateAt(wA.baseUrl, u.token, {
        clientRevision: 10, partial: true, operationType: 'preference_update',
        preferences: { activeKeyId: 'key-or', theme: 'midnight' },
      });
      const rB = await putStateAt(wB.baseUrl, u.token, {
        clientRevision: 1, partial: true, operationType: 'preference_update',
        preferences: { activeKeyId: 'key-nv', theme: 'obsidian' },
      });
      assert.equal(rB.body.acceptedWrite, true);
      assert.equal(rB.body.revision, 1);
      const { rows } = await poolA.query(`SELECT active_key_id FROM user_preferences WHERE user_id = $1`, [u.id]);
      assert.equal(rows[0]?.active_key_id, 'key-nv');
    } finally {
      await Promise.all([wA.stop(), wB.stop()]);
    }
  });

  register('PREF01A51-PG03', '[REAL_MULTIPROCESS_WITH_REAL_PG] Process restart resets GET revision to 0 while PostgreSQL keeps persisted preferences', async () => {
    const u = await createDisposableUser('pg03');
    const w1 = await spawnWorker();
    try {
      await putStateAt(w1.baseUrl, u.token, {
        clientRevision: 15, partial: true, operationType: 'preference_update',
        preferences: { activeKeyId: 'key-or', currentModel: 'flint' },
      });
    } finally {
      await w1.stop();
    }
    const w2 = await spawnWorker();
    try {
      const r = await fetchStateAt(w2.baseUrl, u.token);
      assert.equal(r.body.revision, 0);
      assert.equal(r.body.preferences?.activeKeyId, 'key-or');
    } finally {
      await w2.stop();
    }
  });

  register('PREF01A51-PG04', '[REAL_MULTIPROCESS_WITH_REAL_PG] Session-only partial write bypasses revision gate without blocking or advancing prefs', async () => {
    const wA = await spawnWorker();
    try {
      const u = await createDisposableUser('pg04');
      await putStateAt(wA.baseUrl, u.token, {
        clientRevision: 20, partial: true, operationType: 'preference_update',
        preferences: { activeKeyId: 'key-or' },
      });
      const sessId = `pref01a51-s-${runTag}`;
      const r = await putStateAt(wA.baseUrl, u.token, {
        clientRevision: 1, partial: true, operationType: 'autosave',
        sessions: [{ id: sessId, title: 'PG04', updatedAt: 5000, messages: [] }],
      });
      assert.equal(r.body.acceptedWrite, true);
      assert.deepEqual(r.body.appliedSessionIds, [sessId]);
      const getAfter = await fetchStateAt(wA.baseUrl, u.token);
      assert.equal(getAfter.body.revision, 20);
    } finally {
      await wA.stop();
    }
  });

  // Strict DB-03 / DB-12 single-shot transaction fault-injection helper.
  const assertJsonBody = (res: { status: number; body: any }, expectedStatus: number, label: string) => {
    assert.equal(res.status, expectedStatus, `${label}: expected HTTP ${expectedStatus}, got ${res.status}`);
    assert.ok(res.body && typeof res.body === 'object' && !Array.isArray(res.body), `${label}: expected JSON object body`);
  };

  const restoreTxDescriptor = (
    target: any,
    origDesc: PropertyDescriptor | undefined,
    origRef: unknown,
  ) => {
    if (origDesc) {
      Object.defineProperty(target, 'transaction', origDesc);
    } else {
      delete target.transaction;
    }
    const afterDesc = Object.getOwnPropertyDescriptor(target, 'transaction');
    assert.equal(Boolean(afterDesc), Boolean(origDesc), 'DB-03: own-property presence mismatch after restoration');
    assert.equal(target.transaction, origRef, 'DB-03: db.transaction reference mismatch after restoration');
  };

  const withSingleShotTxFault = async <T>(
    mode: 'pre_callback' | 'in_callback_before_body' | 'after_callback',
    makeError: () => Error,
    runFaultedAction: () => Promise<T>,
  ): Promise<{ result: T; faultCalls: number; injectedErrorThrown: boolean; origHasOwn: boolean }> => {
    const origDesc = Object.getOwnPropertyDescriptor(db, 'transaction');
    const origHasOwn = Boolean(origDesc);
    const origTx = (db as any).transaction;
    let faultCalls = 0;
    let injectedErrorThrown = false;
    let fired = false;

    const proxy = new Proxy(origTx, {
      apply(target, thisArg, args) {
        if (fired) {
          return Reflect.apply(target, thisArg, args);
        }
        fired = true;
        faultCalls += 1;
        if (mode === 'pre_callback') {
          injectedErrorThrown = true;
          return Promise.reject(makeError());
        }
        const cb = args[0];
        return Reflect.apply(target, thisArg, [async (tx: any) => {
          if (mode === 'in_callback_before_body') {
            injectedErrorThrown = true;
            throw makeError();
          }
          await cb(tx);
          injectedErrorThrown = true;
          throw makeError();
        }]);
      },
    });

    (db as any).transaction = proxy;
    let result: T;
    try {
      result = await runFaultedAction();
    } finally {
      restoreTxDescriptor(db, origDesc, origTx);
    }
    return { result, faultCalls, injectedErrorThrown, origHasOwn };
  };

  register('PREF01A51-PG05', '[REAL_MULTIPROCESS_WITH_REAL_PG] Concurrent preference PUTs serialize cleanly on PostgreSQL without 5xx errors', async () => {
    const wA = await spawnWorker();
    const wB = await spawnWorker();
    try {
      const u = await createDisposableUser('pg05');
      // Verify brand-new user has NO pre-existing user_preferences row (DB-05: first-write concurrency).
      const pre = await poolA.query(`SELECT user_id FROM user_preferences WHERE user_id = $1`, [u.id]);
      assert.equal(pre.rows.length, 0, 'DB-05: PG05 must test unseeded first-write concurrency');

      const [r1, r2] = await Promise.all([
        putStateAt(wA.baseUrl, u.token, {
          clientRevision: 2, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'key-a', theme: 'midnight' },
        }),
        putStateAt(wB.baseUrl, u.token, {
          clientRevision: 3, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'key-b', theme: 'obsidian' },
        }),
      ]);
      assertJsonBody(r1, 200, 'PG05 r1');
      assertJsonBody(r2, 200, 'PG05 r2');
      assert.equal(r1.body.acceptedWrite, true);
      assert.equal(r2.body.acceptedWrite, true);
      const { rows } = await poolA.query(`SELECT active_key_id, theme FROM user_preferences WHERE user_id = $1`, [u.id]);
      assert.equal(rows.length, 1);
      const coherentA = rows[0].active_key_id === 'key-a' && rows[0].theme === 'midnight';
      const coherentB = rows[0].active_key_id === 'key-b' && rows[0].theme === 'obsidian';
      assert.ok(coherentA || coherentB, `Expected coherent (key, theme) pair, got ${JSON.stringify(rows[0])}`);
    } finally {
      await Promise.all([wA.stop(), wB.stop()]);
    }
  });

  register('PREF01A51-PG06', '[REAL_MULTIPROCESS_WITH_REAL_PG] Per-account revision isolation: user 1 rev 32 does not reject user 2 rev 1', async () => {
    const wA = await spawnWorker();
    try {
      const u1 = await createDisposableUser('pg06a');
      const u2 = await createDisposableUser('pg06b');
      await putStateAt(wA.baseUrl, u1.token, {
        clientRevision: 32, partial: true, operationType: 'preference_update',
        preferences: { activeKeyId: 'key-u1' },
      });
      const r2 = await putStateAt(wA.baseUrl, u2.token, {
        clientRevision: 1, partial: true, operationType: 'preference_update',
        preferences: { activeKeyId: 'key-u2' },
      });
      assert.equal(r2.body.acceptedWrite, true);
      assert.equal(r2.body.staleIgnored, false);
      assert.equal(r2.body.revision, 1);
    } finally {
      await wA.stop();
    }
  });

  register('PREF01A51-PG07', '[REAL_MULTIPROCESS_WITH_REAL_PG] Mixed accepted pref + stale session persists pref and returns acceptedWrite:true + staleIgnored:true', async () => {
    const wA = await spawnWorker();
    try {
      const u = await createDisposableUser('pg07');
      const sessId = `pref01a51-stale-${runTag}`;
      await poolA.query(
        `INSERT INTO sessions (id, user_id, title, status, created_at, updated_at)
         VALUES ($1, $2, 'Newer', 'IDLE', to_timestamp(1000 / 1000.0), to_timestamp(9000 / 1000.0))`,
        [sessId, u.id],
      );
      const r = await putStateAt(wA.baseUrl, u.token, {
        clientRevision: 4,
        preferences: { activeKeyId: 'key-mixed-nv', theme: 'midnight' },
        sessions: [{ id: sessId, title: 'Older', updatedAt: 2000, messages: [] }],
      });
      assert.equal(r.status, 200);
      assert.equal(r.body.acceptedWrite, true);
      assert.equal(r.body.staleIgnored, true);
      assert.equal(r.body.noOp, false);
      const { rows } = await poolA.query(`SELECT active_key_id FROM user_preferences WHERE user_id = $1`, [u.id]);
      assert.equal(rows[0]?.active_key_id, 'key-mixed-nv');
    } finally {
      await wA.stop();
    }
  });

  register('PREF01A51-PG08', '[REAL_CONTROLLER_WITH_REAL_PG] Synthetic 55P03 tx failure restores db.transaction before readback, keeps rev 5 and persisted prefs', async () => {
    const u = await createDisposableUser('pg08');
    const seedRes = await putState(u.token, {
      clientRevision: 5, partial: true, operationType: 'preference_update',
      preferences: { activeKeyId: 'key-before' },
    });
    assertJsonBody(seedRes, 200, 'PG08 seed');
    assert.equal(seedRes.body.acceptedWrite, true);
    assert.equal(seedRes.body.revision, 5);

    // Fault window covers ONLY the failing PUT; db.transaction is restored in finally BEFORE any readback (DB-03).
    const { result: failRes, faultCalls, injectedErrorThrown } = await withSingleShotTxFault(
      'after_callback',
      () => Object.assign(new Error('synthetic PG lock timeout'), { code: '55P03' }),
      () => putState(u.token, {
        clientRevision: 6, partial: true, operationType: 'preference_update',
        preferences: { activeKeyId: 'key-should-rollback' },
      }),
    );

    assert.equal(faultCalls, 1, 'Synthetic 55P03 fault must fire exactly once');
    assert.equal(injectedErrorThrown, true);
    assertJsonBody(failRes, 503, 'PG08 failRes');
    assert.equal(failRes.body.code, 'DB_LOCK_TIMEOUT');

    // Independent GET readback strictly AFTER db.transaction restoration (DB-03, DB-04, DB-12).
    const getAfter = await fetchStateAt(baseUrl, u.token);
    assertJsonBody(getAfter, 200, 'PG08 getAfter');
    assert.equal(getAfter.body.revision, 5);
    assert.equal(getAfter.body.preferences?.activeKeyId, 'key-before');

    // Direct PostgreSQL readback confirms rollback independently (DB-08 ROLLBACK_CONFIRMED).
    const { rows } = await poolA.query(`SELECT active_key_id FROM user_preferences WHERE user_id = $1`, [u.id]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].active_key_id, 'key-before');
  });

  // =========================================================================
  // PREF-01A.5.2 — Atomic user_preferences First-Write & Fault-Injection Suites
  // (PREF01A52-PG01..PG12 + PREF01A52-FI01..FI08)
  // =========================================================================

  register('PREF01A52-PG01', '[REAL_MULTIPROCESS_WITH_REAL_PG] Concurrent unseeded first writes across 5 fresh users succeed with coherent single rows', async () => {
    const wA = await spawnWorker();
    const wB = await spawnWorker();
    try {
      for (let i = 0; i < 5; i++) {
        const u = await createDisposableUser(`a52_pg01_${i}`);
        const pre = await poolA.query(`SELECT user_id FROM user_preferences WHERE user_id = $1`, [u.id]);
        assert.equal(pre.rows.length, 0);
        const [r1, r2] = await Promise.all([
          putStateAt(wA.baseUrl, u.token, {
            clientRevision: 1, partial: true, operationType: 'preference_update',
            preferences: { activeKeyId: `k-a-${i}`, theme: 'midnight' },
          }),
          putStateAt(wB.baseUrl, u.token, {
            clientRevision: 2, partial: true, operationType: 'preference_update',
            preferences: { activeKeyId: `k-b-${i}`, theme: 'obsidian' },
          }),
        ]);
        assertJsonBody(r1, 200, `PG01[${i}] r1`);
        assertJsonBody(r2, 200, `PG01[${i}] r2`);
        assert.equal(r1.body.acceptedWrite, true);
        assert.equal(r2.body.acceptedWrite, true);
        const { rows } = await poolA.query(`SELECT active_key_id, theme FROM user_preferences WHERE user_id = $1`, [u.id]);
        assert.equal(rows.length, 1);
        const matchA = rows[0].active_key_id === `k-a-${i}` && rows[0].theme === 'midnight';
        const matchB = rows[0].active_key_id === `k-b-${i}` && rows[0].theme === 'obsidian';
        assert.ok(matchA || matchB, `Unexpected row state: ${JSON.stringify(rows[0])}`);
      }
    } finally {
      await Promise.all([wA.stop(), wB.stop()]);
    }
  });

  register('PREF01A52-PG02', '[REAL_MULTIPROCESS_WITH_REAL_PG] Concurrent updates on existing user_preferences row serialize cleanly without 5xx', async () => {
    const wA = await spawnWorker();
    const wB = await spawnWorker();
    try {
      const u = await createDisposableUser('a52_pg02');
      const seed = await putStateAt(wA.baseUrl, u.token, {
        clientRevision: 1, partial: true, operationType: 'preference_update',
        preferences: { activeKeyId: 'k-init', theme: 'midnight' },
      });
      assertJsonBody(seed, 200, 'PG02 seed');
      const before = await poolA.query(`SELECT updated_at FROM user_preferences WHERE user_id = $1`, [u.id]);
      assert.equal(before.rows.length, 1);
      const [r1, r2] = await Promise.all([
        putStateAt(wA.baseUrl, u.token, {
          clientRevision: 2, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k-upd-a', theme: 'light' },
        }),
        putStateAt(wB.baseUrl, u.token, {
          clientRevision: 3, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k-upd-b', theme: 'obsidian' },
        }),
      ]);
      assertJsonBody(r1, 200, 'PG02 r1');
      assertJsonBody(r2, 200, 'PG02 r2');
      assert.equal(r1.body.acceptedWrite, true);
      assert.equal(r2.body.acceptedWrite, true);
      const after = await poolA.query(`SELECT active_key_id, theme, updated_at FROM user_preferences WHERE user_id = $1`, [u.id]);
      assert.equal(after.rows.length, 1);
      assert.ok(
        (after.rows[0].active_key_id === 'k-upd-a' && after.rows[0].theme === 'light') ||
        (after.rows[0].active_key_id === 'k-upd-b' && after.rows[0].theme === 'obsidian'),
      );
      assert.equal(new Date(after.rows[0].updated_at).getTime(), new Date(before.rows[0].updated_at).getTime());
    } finally {
      await Promise.all([wA.stop(), wB.stop()]);
    }
  });

  register('PREF01A52-PG03', '[REAL_MULTIPROCESS_WITH_REAL_PG] Concurrent disjoint partial first writes preserve both supplied columns', async () => {
    const wA = await spawnWorker();
    const wB = await spawnWorker();
    try {
      const u = await createDisposableUser('a52_pg03');
      const [r1, r2] = await Promise.all([
        putStateAt(wA.baseUrl, u.token, {
          clientRevision: 1, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k-disjoint-a', theme: 'obsidian' },
        }),
        putStateAt(wB.baseUrl, u.token, {
          clientRevision: 2, partial: true, operationType: 'preference_update',
          preferences: { currentModel: 'm-disjoint-b', showSkillSuggestions: false },
        }),
      ]);
      assertJsonBody(r1, 200, 'PG03 r1');
      assertJsonBody(r2, 200, 'PG03 r2');
      assert.equal(r1.body.acceptedWrite, true);
      assert.equal(r2.body.acceptedWrite, true);
      const { rows } = await poolA.query(
        `SELECT active_key_id, theme, current_model, show_skill_suggestions FROM user_preferences WHERE user_id = $1`,
        [u.id],
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].active_key_id, 'k-disjoint-a');
      assert.equal(rows[0].theme, 'obsidian');
      assert.equal(rows[0].current_model, 'm-disjoint-b');
      assert.equal(rows[0].show_skill_suggestions, false);
    } finally {
      await Promise.all([wA.stop(), wB.stop()]);
    }
  });

  register('PREF01A52-PG04', '[REAL_MULTIPROCESS_WITH_REAL_PG] Concurrent disjoint partial updates on existing row preserve all columns', async () => {
    const wA = await spawnWorker();
    const wB = await spawnWorker();
    try {
      const u = await createDisposableUser('a52_pg04');
      await putStateAt(wA.baseUrl, u.token, {
        clientRevision: 1, partial: true, operationType: 'preference_update',
        preferences: { theme: 'obsidian', showSkillSuggestions: false },
      });
      const [r1, r2] = await Promise.all([
        putStateAt(wA.baseUrl, u.token, {
          clientRevision: 2, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k-ex-a' },
        }),
        putStateAt(wB.baseUrl, u.token, {
          clientRevision: 3, partial: true, operationType: 'preference_update',
          preferences: { currentModel: 'm-ex-b' },
        }),
      ]);
      assertJsonBody(r1, 200, 'PG04 r1');
      assertJsonBody(r2, 200, 'PG04 r2');
      assert.equal(r1.body.acceptedWrite, true);
      assert.equal(r2.body.acceptedWrite, true);
      const { rows } = await poolA.query(
        `SELECT theme, show_skill_suggestions, active_key_id, current_model FROM user_preferences WHERE user_id = $1`,
        [u.id],
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].theme, 'obsidian');
      assert.equal(rows[0].show_skill_suggestions, false);
      assert.equal(rows[0].active_key_id, 'k-ex-a');
      assert.equal(rows[0].current_model, 'm-ex-b');
    } finally {
      await Promise.all([wA.stop(), wB.stop()]);
    }
  });

  register('PREF01A52-PG05', '[REAL_MULTIPROCESS_WITH_REAL_PG] Concurrent identical first writes produce one accepted write and one no-op without 5xx', async () => {
    const wA = await spawnWorker();
    const wB = await spawnWorker();
    try {
      const u = await createDisposableUser('a52_pg05');
      const [r1, r2] = await Promise.all([
        putStateAt(wA.baseUrl, u.token, {
          clientRevision: 1, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k-same', theme: 'light' },
        }),
        putStateAt(wB.baseUrl, u.token, {
          clientRevision: 1, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k-same', theme: 'light' },
        }),
      ]);
      assertJsonBody(r1, 200, 'PG05 identical r1');
      assertJsonBody(r2, 200, 'PG05 identical r2');
      const acceptedCount = (r1.body.acceptedWrite ? 1 : 0) + (r2.body.acceptedWrite ? 1 : 0);
      const noOpCount = (r1.body.noOp ? 1 : 0) + (r2.body.noOp ? 1 : 0);
      assert.equal(acceptedCount, 1, `Expected exactly 1 accepted write, got r1=${JSON.stringify(r1.body)}, r2=${JSON.stringify(r2.body)}`);
      assert.equal(noOpCount, 1);
      const { rows } = await poolA.query(`SELECT active_key_id, theme FROM user_preferences WHERE user_id = $1`, [u.id]);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].active_key_id, 'k-same');
      assert.equal(rows[0].theme, 'light');
    } finally {
      await Promise.all([wA.stop(), wB.stop()]);
    }
  });

  register('PREF01A52-PG06', '[REAL_CONTROLLER_WITH_REAL_PG] Sequential unchanged preference write returns noOp without advancing revision or updated_at', async () => {
    const u = await createDisposableUser('a52_pg06');
    const r1 = await putState(u.token, {
      clientRevision: 4, partial: true, operationType: 'preference_update',
      preferences: { activeKeyId: 'k-seq', theme: 'obsidian', enabledModels: ['m1', 'm2'] },
    });
    assertJsonBody(r1, 200, 'PG06 r1');
    assert.equal(r1.body.acceptedWrite, true);
    assert.equal(r1.body.revision, 4);
    const before = await poolA.query(`SELECT updated_at FROM user_preferences WHERE user_id = $1`, [u.id]);

    const r2 = await putState(u.token, {
      clientRevision: 5, partial: true, operationType: 'preference_update',
      preferences: { activeKeyId: 'k-seq', theme: 'obsidian', enabledModels: ['m1', 'm2'] },
    });
    assertJsonBody(r2, 200, 'PG06 r2');
    assert.equal(r2.body.acceptedWrite, false);
    assert.equal(r2.body.noOp, true);
    assert.equal(r2.body.revision, 4);
    const after = await poolA.query(`SELECT updated_at FROM user_preferences WHERE user_id = $1`, [u.id]);
    assert.equal(new Date(after.rows[0].updated_at).getTime(), new Date(before.rows[0].updated_at).getTime());
  });

  register('PREF01A52-PG07', '[REAL_CONTROLLER_WITH_REAL_PG] Sequential single-column patches preserve all 5 allowlisted columns', async () => {
    const u = await createDisposableUser('a52_pg07');
    const patches: Array<Record<string, unknown>> = [
      { theme: 'light' },
      { currentModel: 'flint-v1' },
      { activeKeyId: 'key-5col' },
      { showSkillSuggestions: false },
      { enabledModels: ['flint-v1', 'nano-v2'] },
    ];
    for (let i = 0; i < patches.length; i++) {
      const r = await putState(u.token, {
        clientRevision: i + 1, partial: true, operationType: 'preference_update',
        preferences: patches[i],
      });
      assertJsonBody(r, 200, `PG07 step ${i}`);
      assert.equal(r.body.acceptedWrite, true);
    }
    const { rows } = await poolA.query(
      `SELECT theme, current_model, active_key_id, show_skill_suggestions, enabled_models FROM user_preferences WHERE user_id = $1`,
      [u.id],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].theme, 'light');
    assert.equal(rows[0].current_model, 'flint-v1');
    assert.equal(rows[0].active_key_id, 'key-5col');
    assert.equal(rows[0].show_skill_suggestions, false);
    assert.deepEqual(rows[0].enabled_models, ['flint-v1', 'nano-v2']);
  });

  register('PREF01A52-PG08', '[REAL_CONTROLLER_WITH_REAL_PG] Value semantics: false/true, [] vs order vs null, unknown keys, empty patch', async () => {
    const u = await createDisposableUser('a52_pg08');
    // Empty patch & unknown-only patch on unseeded user must NOT create a row.
    const rEmpty = await putState(u.token, { clientRevision: 1, partial: true, operationType: 'preference_update', preferences: {} });
    assertJsonBody(rEmpty, 200, 'PG08 empty');
    assert.equal(rEmpty.body.acceptedWrite, false);
    assert.equal(rEmpty.body.noOp, true);

    const rUnknown = await putState(u.token, {
      clientRevision: 1, partial: true, operationType: 'preference_update',
      preferences: { bogusKey: 'nope', updatedAt: '1999-01-01T00:00:00Z' },
    });
    assertJsonBody(rUnknown, 200, 'PG08 unknown');
    assert.equal(rUnknown.body.acceptedWrite, false);
    assert.equal(rUnknown.body.noOp, true);
    assert.equal((await poolA.query(`SELECT user_id FROM user_preferences WHERE user_id = $1`, [u.id])).rows.length, 0);

    // false and [] persisted explicitly
    const rSet = await putState(u.token, {
      clientRevision: 2, partial: true, operationType: 'preference_update',
      preferences: { showSkillSuggestions: false, enabledModels: [], currentModel: 'm1', activeKeyId: 'k1' },
    });
    assertJsonBody(rSet, 200, 'PG08 set');
    assert.equal(rSet.body.acceptedWrite, true);

    // Array order change mutates
    const rArr1 = await putState(u.token, { clientRevision: 3, partial: true, operationType: 'preference_update', preferences: { enabledModels: ['a', 'b'] } });
    assertJsonBody(rArr1, 200, 'PG08 arr1');
    assert.equal(rArr1.body.acceptedWrite, true);
    const rArr2 = await putState(u.token, { clientRevision: 4, partial: true, operationType: 'preference_update', preferences: { enabledModels: ['b', 'a'] } });
    assertJsonBody(rArr2, 200, 'PG08 arr2');
    assert.equal(rArr2.body.acceptedWrite, true);

    // Explicit null clears nullable columns without touching omitted columns
    const rNull = await putState(u.token, {
      clientRevision: 5, partial: true, operationType: 'preference_update',
      preferences: { currentModel: null, activeKeyId: null, enabledModels: null },
    });
    assertJsonBody(rNull, 200, 'PG08 null');
    assert.equal(rNull.body.acceptedWrite, true);
    const { rows } = await poolA.query(
      `SELECT show_skill_suggestions, current_model, active_key_id, enabled_models FROM user_preferences WHERE user_id = $1`,
      [u.id],
    );
    assert.equal(rows[0].show_skill_suggestions, false);
    assert.equal(rows[0].current_model, null);
    assert.equal(rows[0].active_key_id, null);
    assert.equal(rows[0].enabled_models, null);

    // Repeating null is a noOp
    const rNullSame = await putState(u.token, {
      clientRevision: 6, partial: true, operationType: 'preference_update',
      preferences: { currentModel: null, activeKeyId: null, enabledModels: null },
    });
    assertJsonBody(rNullSame, 200, 'PG08 null same');
    assert.equal(rNullSame.body.acceptedWrite, false);
    assert.equal(rNullSame.body.noOp, true);
  });

  register('PREF01A52-PG09', '[REAL_CONTROLLER_WITH_REAL_PG] Tenant isolation: forged preferences.userId cannot mutate another user row', async () => {
    const uOwner = await createDisposableUser('a52_pg09_owner');
    const uOther = await createDisposableUser('a52_pg09_other');
    const rOwner = await putState(uOwner.token, {
      clientRevision: 1, partial: true, operationType: 'preference_update',
      preferences: { activeKeyId: 'owner-key', theme: 'midnight' },
    });
    assertJsonBody(rOwner, 200, 'PG09 owner');

    const rAttack = await putState(uOther.token, {
      clientRevision: 1, partial: true, operationType: 'preference_update',
      preferences: { userId: uOwner.id, activeKeyId: 'other-key', theme: 'obsidian' },
    });
    assertJsonBody(rAttack, 200, 'PG09 other');
    assert.equal(rAttack.body.acceptedWrite, true);

    const ownerRow = await poolA.query(`SELECT active_key_id, theme FROM user_preferences WHERE user_id = $1`, [uOwner.id]);
    const otherRow = await poolA.query(`SELECT active_key_id, theme FROM user_preferences WHERE user_id = $1`, [uOther.id]);
    assert.equal(ownerRow.rows[0].active_key_id, 'owner-key');
    assert.equal(ownerRow.rows[0].theme, 'midnight');
    assert.equal(otherRow.rows[0].active_key_id, 'other-key');
    assert.equal(otherRow.rows[0].theme, 'obsidian');
  });

  register('PREF01A52-PG10', '[REAL_CONTROLLER_WITH_REAL_PG] Keepalive and session-only writes never mutate user_preferences', async () => {
    const u = await createDisposableUser('a52_pg10');
    const rSeed = await putState(u.token, {
      clientRevision: 1, partial: true, operationType: 'preference_update',
      preferences: { activeKeyId: 'k-stay', theme: 'midnight' },
    });
    assertJsonBody(rSeed, 200, 'PG10 seed');

    const rKeepalive = await putState(u.token, {
      clientRevision: 2, partial: true, keepalive: true, operationType: 'unload',
      preferences: { activeKeyId: 'k-should-ignore', theme: 'light' },
      sessions: [{ id: `a52-pg10-s-${runTag}`, title: 'Keepalive', updatedAt: 5000, messages: [] }],
    });
    assertJsonBody(rKeepalive, 200, 'PG10 keepalive');
    assert.equal(rKeepalive.body.acceptedWrite, true);

    const rSessOnly = await putState(u.token, {
      clientRevision: 3, partial: true, operationType: 'autosave',
      sessions: [{ id: `a52-pg10-s2-${runTag}`, title: 'Autosave', updatedAt: 6000, messages: [] }],
    });
    assertJsonBody(rSessOnly, 200, 'PG10 sessOnly');

    const { rows } = await poolA.query(`SELECT active_key_id, theme FROM user_preferences WHERE user_id = $1`, [u.id]);
    assert.equal(rows[0].active_key_id, 'k-stay');
    assert.equal(rows[0].theme, 'midnight');
  });

  register('PREF01A52-PG11', '[REAL_CONTROLLER_WITH_REAL_PG] Mixed-domain pref + session write persists both atomically', async () => {
    const u = await createDisposableUser('a52_pg11');
    const sId = `a52-pg11-s-${runTag}`;
    const r = await putState(u.token, {
      clientRevision: 3,
      preferences: { activeKeyId: 'k-atom', currentModel: 'm-atom' },
      sessions: [{ id: sId, title: 'Atomic', updatedAt: 7000, messages: [] }],
    });
    assertJsonBody(r, 200, 'PG11 mixed');
    assert.equal(r.body.acceptedWrite, true);
    assert.equal(r.body.noOp, false);
    assert.deepEqual(r.body.appliedSessionIds, [sId]);

    const prefRow = await poolA.query(`SELECT active_key_id, current_model FROM user_preferences WHERE user_id = $1`, [u.id]);
    const sessRow = await poolA.query(`SELECT id, title FROM sessions WHERE id = $1 AND user_id = $2`, [sId, u.id]);
    assert.equal(prefRow.rows[0].active_key_id, 'k-atom');
    assert.equal(prefRow.rows[0].current_model, 'm-atom');
    assert.equal(sessRow.rows.length, 1);
    assert.equal(sessRow.rows[0].title, 'Atomic');
  });

  register('PREF01A52-PG12', '[REAL_CONTROLLER_WITH_REAL_PG] Unrelated DB error inside tx is NOT swallowed, propagates cleanly, and rolls back', async () => {
    const u = await createDisposableUser('a52_pg12');
    const seed = await putState(u.token, {
      clientRevision: 2, partial: true, operationType: 'preference_update',
      preferences: { activeKeyId: 'k-stable' },
    });
    assertJsonBody(seed, 200, 'PG12 seed');
    const { result: errRes, faultCalls } = await withSingleShotTxFault(
      'after_callback',
      () => Object.assign(new Error('synthetic statement timeout'), { code: '57014' }),
      () => putState(u.token, {
        clientRevision: 3, partial: true, operationType: 'preference_update',
        preferences: { activeKeyId: 'k-uncommitted' },
      }),
    );
    assert.equal(faultCalls, 1);
    assertJsonBody(errRes, 503, 'PG12 errRes');
    assert.equal(errRes.body.code, 'DB_TIMEOUT');

    const { rows } = await poolA.query(`SELECT active_key_id FROM user_preferences WHERE user_id = $1`, [u.id]);
    assert.equal(rows[0].active_key_id, 'k-stable');
    const getAfter = await fetchStateAt(baseUrl, u.token);
    assertJsonBody(getAfter, 200, 'PG12 getAfter');
    assert.equal(getAfter.body.revision, 2);
  });

  register('PREF01A52-FI01', '[REAL_CONTROLLER_WITH_REAL_PG] Fault restoration completes before independent readback after 55P03 rejection', async () => {
    const u = await createDisposableUser('a52_fi01');
    const origTxRef = (db as any).transaction;
    let txRefDuringReadback: unknown = null;
    const { result, faultCalls } = await withSingleShotTxFault(
      'after_callback',
      () => Object.assign(new Error('synthetic 55P03'), { code: '55P03' }),
      () => putState(u.token, { clientRevision: 1, partial: true, operationType: 'preference_update', preferences: { activeKeyId: 'k-fi1' } }),
    );
    txRefDuringReadback = (db as any).transaction;
    assert.equal(faultCalls, 1);
    assert.equal(txRefDuringReadback, origTxRef);
    assertJsonBody(result, 503, 'FI01 result');
    const getAfter = await fetchStateAt(baseUrl, u.token);
    assertJsonBody(getAfter, 200, 'FI01 getAfter');
  });

  register('PREF01A52-FI02', '[REAL_CONTROLLER_WITH_REAL_PG] Fault restoration executes even when test body throws assertion error', async () => {
    const origDesc = Object.getOwnPropertyDescriptor(db, 'transaction');
    const origRef = (db as any).transaction;
    await assert.rejects(
      () => withSingleShotTxFault(
        'pre_callback',
        () => new Error('unused'),
        async () => {
          throw new assert.AssertionError({ message: 'intentional test failure' });
        },
      ),
      assert.AssertionError,
    );
    assert.equal(Boolean(Object.getOwnPropertyDescriptor(db, 'transaction')), Boolean(origDesc));
    assert.equal((db as any).transaction, origRef);
  });

  register('PREF01A52-FI03', '[REAL_CONTROLLER_WITH_REAL_PG] Own-property vs inherited descriptor restoration fidelity verified', async () => {
    const proto = { transaction: () => 'proto-tx' };
    const inheritedTarget: any = Object.create(proto);
    const origInheritedDesc = Object.getOwnPropertyDescriptor(inheritedTarget, 'transaction');
    assert.equal(origInheritedDesc, undefined);
    inheritedTarget.transaction = () => 'patched';
    restoreTxDescriptor(inheritedTarget, origInheritedDesc, proto.transaction);
    assert.equal(Object.prototype.hasOwnProperty.call(inheritedTarget, 'transaction'), false);
    assert.equal(inheritedTarget.transaction, proto.transaction);

    const ownTarget: any = { transaction: () => 'own-tx' };
    const origOwnDesc = Object.getOwnPropertyDescriptor(ownTarget, 'transaction');
    const origOwnRef = ownTarget.transaction;
    ownTarget.transaction = () => 'patched-own';
    restoreTxDescriptor(ownTarget, origOwnDesc, origOwnRef);
    assert.equal(Object.prototype.hasOwnProperty.call(ownTarget, 'transaction'), true);
    assert.equal(ownTarget.transaction, origOwnRef);
  });

  register('PREF01A52-FI04', '[REAL_CONTROLLER_WITH_REAL_PG] Post-fault clean readback succeeds over both HTTP and direct PostgreSQL', async () => {
    const u = await createDisposableUser('a52_fi04');
    await putState(u.token, { clientRevision: 2, partial: true, operationType: 'preference_update', preferences: { activeKeyId: 'k-fi4' } });
    const { result } = await withSingleShotTxFault(
      'in_callback_before_body',
      () => Object.assign(new Error('synthetic lock timeout'), { code: '55P03' }),
      () => putState(u.token, { clientRevision: 3, partial: true, operationType: 'preference_update', preferences: { activeKeyId: 'k-fi4-bad' } }),
    );
    assertJsonBody(result, 503, 'FI04 fail');
    const getAfter = await fetchStateAt(baseUrl, u.token);
    assertJsonBody(getAfter, 200, 'FI04 getAfter');
    assert.equal(getAfter.body.preferences?.activeKeyId, 'k-fi4');
    const { rows } = await poolA.query(`SELECT active_key_id FROM user_preferences WHERE user_id = $1`, [u.id]);
    assert.equal(rows[0].active_key_id, 'k-fi4');
  });

  register('PREF01A52-FI05', '[REAL_CONTROLLER_WITH_REAL_PG] Single-shot fault fires exactly once; second call invokes real unpatched transaction', async () => {
    const u = await createDisposableUser('a52_fi05');
    const { result, faultCalls } = await withSingleShotTxFault(
      'pre_callback',
      () => Object.assign(new Error('synthetic 55P03'), { code: '55P03' }),
      async () => {
        const first = await putState(u.token, { clientRevision: 1, partial: true, operationType: 'preference_update', preferences: { activeKeyId: 'k-first' } });
        const second = await putState(u.token, { clientRevision: 2, partial: true, operationType: 'preference_update', preferences: { activeKeyId: 'k-second' } });
        return { first, second };
      },
    );
    assert.equal(faultCalls, 1);
    assertJsonBody(result.first, 503, 'FI05 first');
    assertJsonBody(result.second, 200, 'FI05 second');
    assert.equal(result.second.body.acceptedWrite, true);
    const { rows } = await poolA.query(`SELECT active_key_id FROM user_preferences WHERE user_id = $1`, [u.id]);
    assert.equal(rows[0].active_key_id, 'k-second');
  });

  register('PREF01A52-FI06', '[REAL_CONTROLLER_WITH_REAL_PG] Fault phase isolation distinguishes pre_callback, in_callback_before_body, and after_callback', async () => {
    const u = await createDisposableUser('a52_fi06');
    for (const mode of ['pre_callback', 'in_callback_before_body', 'after_callback'] as const) {
      const { result, faultCalls, injectedErrorThrown } = await withSingleShotTxFault(
        mode,
        () => Object.assign(new Error(`synthetic ${mode}`), { code: '55P03' }),
        () => putState(u.token, { clientRevision: 1, partial: true, operationType: 'preference_update', preferences: { activeKeyId: `k-${mode}` } }),
      );
      assert.equal(faultCalls, 1, `mode=${mode}`);
      assert.equal(injectedErrorThrown, true, `mode=${mode}`);
      assertJsonBody(result, 503, `FI06 ${mode}`);
      assert.equal(result.body.code, 'DB_LOCK_TIMEOUT');
    }
    const { rows } = await poolA.query(`SELECT active_key_id FROM user_preferences WHERE user_id = $1`, [u.id]);
    assert.equal(rows.length, 0);
  });

  register('PREF01A52-FI07', '[REAL_CONTROLLER_WITH_REAL_PG] Zero fault leak into subsequent independent test requests', async () => {
    const u = await createDisposableUser('a52_fi07');
    const rGet = await fetchStateAt(baseUrl, u.token);
    assertJsonBody(rGet, 200, 'FI07 GET');
    const rPut = await putState(u.token, { clientRevision: 1, partial: true, operationType: 'preference_update', preferences: { activeKeyId: 'k-fi7' } });
    assertJsonBody(rPut, 200, 'FI07 PUT');
    assert.equal(rPut.body.acceptedWrite, true);
  });

  register('PREF01A52-FI08', '[REAL_CONTROLLER_WITH_REAL_PG] Unrelated non-timeout DB error propagates without suppression and restores wrapper', async () => {
    const u = await createDisposableUser('a52_fi08');
    const { result, faultCalls } = await withSingleShotTxFault(
      'in_callback_before_body',
      () => Object.assign(new Error('synthetic undefined column'), { code: '42703' }),
      () => putState(u.token, { clientRevision: 1, partial: true, operationType: 'preference_update', preferences: { activeKeyId: 'k-fi8' } }),
    );
    assert.equal(faultCalls, 1);
    assertJsonBody(result, 500, 'FI08 result');
    const rGet = await fetchStateAt(baseUrl, u.token);
    assertJsonBody(rGet, 200, 'FI08 post-restore GET');
  });

  console.log('\n=== PRC-02.6 + PREF-01A.5.1 + PREF-01A.5.2 Real PostgreSQL Suite (PRC02-PG-01..25 + PREF01A51-PG01..08 + PREF01A52-PG01..12 + PREF01A52-FI01..08) ===\n');
  for (const t of tests) {
    try {
      await t.fn();
      results.push({ id: t.id, name: t.name, status: 'PASS' });
      console.log(`  ✓ [${t.id}] ${t.name}`);
    } catch (err: any) {
      results.push({ id: t.id, name: t.name, status: 'FAIL', error: err?.message || String(err) });
      console.error(`  ✗ [${t.id}] ${t.name}: ${err?.message || err}`);
    }
  }

  await poolA.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[userA, userB, ...pgUsersToCleanup]]).catch(() => {});
  await poolA.end();
  await poolB.end();
  await appPool.end();
  server.close();

  const failedCount = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\n=== Summary: ${results.length - failedCount} passed, ${failedCount} failed ===\n`);
  if (failedCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Unhandled error in PRC-02.1 PostgreSQL suite:', err);
  process.exit(1);
});
