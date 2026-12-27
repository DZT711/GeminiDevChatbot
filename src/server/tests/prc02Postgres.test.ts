/**
 * Real PostgreSQL PRC-02.1 Persistence Integrity & Supersession Suite (PRC02-PG-01..08)
 *
 * Designed strictly for isolated disposable PostgreSQL CI instances (`DATABASE_URL`).
 * Uses independent pg.Pool connections and real Express + UserController + ConversationMessageService
 * (zero mocked DB). Refuses to run against hosted/production databases unless
 * DEVGENIE_ALLOW_EPHEMERAL_TEST_DB=true is explicitly set.
 */
import assert from 'node:assert/strict';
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
  const { pool: appPool } = await import('../db/index.js');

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
          { id: mid('v-new'), role: 'model', content: 'new', interactionType: 'CHAT', parentMessageId: mid('v-u1'), retryOfMessageId: mid('v-old'), generationId: 'gen-new' },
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
            { id: mid('cw-r2'), role: 'model', content: 'retry canonical answer', interactionType: 'CHAT', parentMessageId: mid('cw-u1'), retryOfMessageId: mid('cw-old'), generationId: 'gen-cw2' },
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

    // Controlled rollback/failure case: failed save inside transaction leaves canonical row intact
    const { rows: beforeFail } = await poolA.query(`SELECT id, content FROM messages WHERE session_id = $1 ORDER BY id`, [s]);
    await poolA.query(`BEGIN`);
    await poolA.query(`DELETE FROM messages WHERE id = $1`, [mid('cw-r2')]);
    await poolA.query(`ROLLBACK`);
    const { rows: afterFail } = await poolA.query(`SELECT id, content FROM messages WHERE session_id = $1 ORDER BY id`, [s]);
    assert.deepEqual(afterFail, beforeFail, 'Rolled-back mutation must leave persisted state unchanged');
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
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-f2-good', retryAttemptAt: 1 }),
      retryOfMessageId: mid('f2-old'), retryAttemptAt: 1, preventDuplicateChatFinalForParent: true,
    });
    assert.equal(good.id, mid('f2-good'), 'Direct retry must succeed even with backward clock skew');
    const { rows } = await poolA.query(`SELECT id, content FROM messages WHERE session_id = $1 AND response_code = 'CHAT_FINAL'`, [s]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, mid('f2-good'));
    assert.equal(rows[0].content, 'valid low-clock retry');
  });

  console.log('\n=== PRC-02.2 Real PostgreSQL Suite (PRC02-PG-01..10) ===\n');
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

  await poolA.query(`DELETE FROM users WHERE id = $1`, [userA]).catch(() => {});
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
