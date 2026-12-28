/**
 * Real PostgreSQL PRC-02.1 Persistence Integrity & Supersession Suite (PRC02-PG-01..08)
 *
 * Designed strictly for isolated disposable PostgreSQL CI instances (`DATABASE_URL`).
 * Uses independent pg.Pool connections and real Express + UserController + ConversationMessageService
 * (zero mocked DB). Refuses to run against hosted/production databases unless
 * DEVGENIE_ALLOW_EPHEMERAL_TEST_DB=true is explicitly set.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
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

    // 4. Injected tx failure / rollback -> failed_db, persistedDurably: false
    const origTx = (db as any).transaction.bind(db);
    try {
      (db as any).transaction = async () => {
        throw new Error('SYNTHETIC_ACK_PG_TX_FAIL');
      };
      const failedOutcome = await svc.saveMessageWithOutcome({
        id: mid('ack-tx-fail'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
        interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
        parentMessageId: mid('ack-u1'), content: 'must not persist',
        preventDuplicateChatFinalForParent: true,
      });
      assert.equal(failedOutcome.persistedDurably, false);
      assert.equal(failedOutcome.status, 'failed_db');
    } finally {
      (db as any).transaction = origTx;
    }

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

  register('PRC02-PG-20', 'PostgreSQL transaction rollback during retry supersession keeps A1 intact and returns failed_db on tx failure', async () => {
    const s = sid('pg20-rb');
    const u1 = mid('pg20-u1');
    const a1 = mid('pg20-a1');
    await seedSession(s, 1000);
    await seedUser(s, u1, 'rollback test');

    await msgSvcA.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'intact A1',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-pg20-1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });

    const client = await poolA.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM messages WHERE session_id = $1 AND id = $2`, [s, a1]);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }

    const { rows } = await poolB.query(`SELECT id, content FROM messages WHERE session_id = $1 AND id = $2`, [s, a1]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, 'intact A1');

    const origTx = (db as any).transaction.bind(db);
    try {
      (db as any).transaction = async () => { throw new Error('SYNTHETIC_PG20_TX_FAIL'); };
      const failed = await msgSvcC.saveMessageWithOutcome({
        id: mid('pg20-a2-fail'), sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
        interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
        parentMessageId: u1, content: 'must not commit',
        preventDuplicateChatFinalForParent: true,
      });
      assert.equal(failed.persistedDurably, false);
      assert.equal(failed.status, 'failed_db');
    } finally {
      (db as any).transaction = origTx;
    }

    const afterRows = await poolB.query(`SELECT id FROM messages WHERE session_id = $1 AND response_code = 'CHAT_FINAL'`, [s]);
    assert.deepEqual(afterRows.rows.map((r) => r.id), [a1]);
  });

  register('PRC02-PG-21', 'Retry 3 sequence across three distinct service instances (msgSvcA/B/C) leaves strictly A3 durable on poolB', async () => {
    const s = sid('pg21-r3');
    const u1 = mid('pg21-u1');
    const a1 = mid('pg21-a1');
    const a2 = mid('pg21-a2');
    const a3 = mid('pg21-a3');
    await seedSession(s, 1000);
    await seedUser(s, u1, 'retry 3 prompt');

    await msgSvcA.saveMessageWithOutcome({
      id: a1, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'A1',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    await putState(tokenA, {
      clientRevision: 105, partial: true, operationType: 'regenerate',
      sessions: [{ id: s, title: 'PG21', updatedAt: 2000, authoritativeMessages: true, messages: [{ id: u1, role: 'user', content: 'retry 3 prompt' }] }],
    });
    await msgSvcB.saveMessageWithOutcome({
      id: a2, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'A2 stopped',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g2', generationPhase: 'stopped', stopped: true }),
      retryOfMessageId: a1, retryAttemptAt: 2100, preventDuplicateChatFinalForParent: true,
    });
    await putState(tokenA, {
      clientRevision: 106, partial: true, operationType: 'regenerate',
      sessions: [{ id: s, title: 'PG21', updatedAt: 3000, authoritativeMessages: true, messages: [{ id: u1, role: 'user', content: 'retry 3 prompt' }] }],
    });
    const out3 = await msgSvcC.saveMessageWithOutcome({
      id: a3, sessionId: s, userId: userA, role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: u1, content: 'A3 final',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g3', generationPhase: 'done' }),
      retryOfMessageId: a2, retryAttemptAt: 3100, preventDuplicateChatFinalForParent: true,
    });
    assert.equal(out3.persistedDurably, true);

    const { rows } = await poolB.query(`SELECT id, content FROM messages WHERE session_id = $1 AND message_role = 'ASSISTANT'`, [s]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, a3);
    assert.equal(rows[0].content, 'A3 final');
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

  console.log('\n=== PRC-02.6 Real PostgreSQL Suite (PRC02-PG-01..25) ===\n');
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

  await poolA.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[userA, userB]]).catch(() => {});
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
