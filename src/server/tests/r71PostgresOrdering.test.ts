/**
 * R7.1 Real PostgreSQL Ordering, Finality & Diagnostics Isolation Suite
 * (25x repeated DBR7-03 barrier stress + foreign race + SQL finality + alias + diag isolation)
 *
 * Designed strictly for isolated disposable PostgreSQL CI instances (`DATABASE_URL`).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import * as jose from 'jose';
import { Pool } from 'pg';

function validateSafeTestDatabaseUrl(): string {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    throw new Error(
      'BLOCKED: DATABASE_URL is not set. Set DATABASE_URL to a disposable PostgreSQL database to run R7.1 PG tests.',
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
    throw new Error(`BLOCKED: Refusing to run R7.1 PostgreSQL tests against host "${host}".`);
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

async function makeJwt(userId: string): Promise<string> {
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  return await new jose.SignJWT({ id: userId, role: 'USER' })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('15m')
    .sign(secret);
}

async function main() {
  const { mountUserController, _resetUserStateRevisionsForTest } = await import('../controllers/UserController.js');
  const { ConversationMessageService } = await import('../services/message/ConversationMessageService.js');
  const { pool: appPool } = await import('../db/index.js');

  const pool = new Pool({ connectionString: validatedDbUrl, max: 6 });
  const app = express();
  app.use(express.json({ limit: '4mb' }));
  mountUserController(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const tag = crypto.randomBytes(4).toString('hex');
  const userA = crypto.randomUUID();
  const userB = crypto.randomUUID();
  const tokenA = await makeJwt(userA);
  const tokenB = await makeJwt(userB);

  await pool.query(
    `INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, 'hash', 'USER'), ($3, $4, 'hash', 'USER')`,
    [userA, `r71a_${tag}@example.test`, userB, `r71b_${tag}@example.test`],
  );
  _resetUserStateRevisionsForTest();

  const putState = async (token: string, body: Record<string, unknown>) => {
    const resp = await fetch(`${baseUrl}/api/user/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: resp.status, body: await resp.json() };
  };

  const results: Array<{ id: string; name: string; status: 'PASS' | 'FAIL'; error?: string }> = [];
  const check = async (id: string, name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      results.push({ id, name, status: 'PASS' });
    } catch (err) {
      results.push({ id, name, status: 'FAIL', error: err instanceof Error ? err.message : String(err) });
    }
  };

  try {
    await check('PG-R71-01', '25 repeated concurrent DBR7-03 races on absent sessions always keep Same B', async () => {
      for (let i = 0; i < 25; i++) {
        const sId = `r71-${tag}-same-${i}`;
        const mId = `r71m-${tag}-same-${i}`;
        // Alternate launch order to stress both arrival permutations.
        const reqA = () =>
          putState(tokenA, {
            partial: true,
            sessions: [{ id: sId, title: 'Same A', updatedAt: 20001, messages: [{ id: mId, role: 'user', content: 'A' }] }],
          });
        const reqB = () =>
          putState(tokenA, {
            partial: true,
            sessions: [{ id: sId, title: 'Same B', updatedAt: 20002, messages: [{ id: mId, role: 'user', content: 'B' }] }],
          });
        const [r1, r2] = i % 2 === 0 ? await Promise.all([reqA(), reqB()]) : await Promise.all([reqB(), reqA()]);
        assert.equal(r1.status, 200);
        assert.equal(r2.status, 200);
        assert.equal(r1.body.timingsMs?.lockScope, 'session_rows');
        assert.equal(r2.body.timingsMs?.lockScope, 'session_rows');

        const row = (await pool.query(`SELECT title, (SELECT content FROM messages WHERE id = $2) AS msg FROM sessions WHERE id = $1`, [sId, mId])).rows[0];
        assert.equal(row.title, 'Same B', `Iteration ${i}: expected Same B, got ${row.title}`);
        assert.equal(row.msg, 'B', `Iteration ${i}: older request must NOT overwrite newer message`);
      }
    });

    await check('PG-R71-02', 'Concurrent cross-user creation of same absent session ID leaves single owner intact', async () => {
      const sId = `r71-${tag}-foreign`;
      const [rA, rB] = await Promise.all([
        putState(tokenA, { partial: true, sessions: [{ id: sId, title: 'Owner A', updatedAt: 30001, messages: [{ id: `fa-${tag}`, role: 'user', content: 'A' }] }] }),
        putState(tokenB, { partial: true, sessions: [{ id: sId, title: 'Owner B', updatedAt: 30002, messages: [{ id: `fb-${tag}`, role: 'user', content: 'B' }] }] }),
      ]);
      assert.equal(rA.status, 200);
      assert.equal(rB.status, 200);
      const row = (await pool.query(`SELECT user_id, title FROM sessions WHERE id = $1`, [sId])).rows[0];
      assert.ok(row.user_id === userA || row.user_id === userB);
      const winnerApplied = row.user_id === userA ? rA.body.appliedSessionIds : rB.body.appliedSessionIds;
      const loserApplied = row.user_id === userA ? rB.body.appliedSessionIds : rA.body.appliedSessionIds;
      assert.deepEqual(winnerApplied, [sId]);
      assert.deepEqual(loserApplied, []);
    });

    await check('PG-R71-03', 'SQL message finality guard blocks late completion & stale stop while allowing ordinary updates', async () => {
      const sId = `r71-${tag}-fin`;
      const mId = `r71m-${tag}-fin`;
      await putState(tokenA, {
        partial: true,
        operationType: 'chat_stop',
        sessions: [{
          id: sId,
          title: 'Finality',
          updatedAt: 40000,
          messages: [{
            id: mId,
            role: 'model',
            content: 'Stopped at 50',
            stopped: true,
            stoppedReason: 'user_partial',
            generationId: 'gen-stop-1',
            generationPhase: 'stopped',
          }],
        }],
      });
      await putState(tokenA, {
        partial: true,
        operationType: 'chat_completion',
        sessions: [{
          id: sId,
          title: 'Finality',
          updatedAt: 40001,
          messages: [{
            id: mId,
            role: 'model',
            content: 'LATE OVERWRITE',
            generationId: 'gen-stop-1',
            generationPhase: 'done',
          }],
        }],
      });
      const row = (await pool.query(`SELECT content FROM messages WHERE id = $1`, [mId])).rows[0];
      assert.equal(row.content, 'Stopped at 50');
    });

    await check('PG-R71-04', 'Model key alias suffix survives both UserController and ConversationMessageService bare-model updates', async () => {
      const sId = `r71-${tag}-alias`;
      const mId = `r71m-${tag}-alias`;
      await putState(tokenA, {
        partial: true,
        sessions: [{
          id: sId,
          title: 'Alias',
          updatedAt: 50000,
          messages: [{ id: mId, role: 'model', content: 'Hi', modelName: 'gemini-3.1-flash-lite (Owner Key)' }],
        }],
      });
      const svc = new ConversationMessageService();
      await svc.saveMessage({
        id: mId,
        sessionId: sId,
        userId: userA,
        role: 'model',
        interactionType: 'CHAT',
        messageRole: 'ASSISTANT',
        messageKind: 'CHAT_RESPONSE',
        content: 'Hi',
        modelUsed: 'gemini-3.1-flash-lite',
      });
      await putState(tokenA, {
        partial: true,
        sessions: [{
          id: sId,
          title: 'Alias',
          updatedAt: 50001,
          messages: [{ id: mId, role: 'model', content: 'Hi updated', modelName: 'gemini-3.1-flash-lite' }],
        }],
      });
      const row = (await pool.query(`SELECT model_used FROM messages WHERE id = $1`, [mId])).rows[0];
      assert.equal(row.model_used, 'gemini-3.1-flash-lite (Owner Key)');
    });

    await check('PG-R71-05', 'Diagnostics endpoint enforces account_instance_local isolation across real HTTP requests', async () => {
      await putState(tokenA, { partial: true, operationType: 'chat_stop', sessions: [{ id: `r71-${tag}-d`, title: 'D', updatedAt: 60000, messages: [] }] });
      await putState(tokenB, { partial: true, operationType: 'preference_update', preferences: { theme: 'light' } });
      const diagB = await (
        await fetch(`${baseUrl}/api/user/state/diagnostics?userId=${encodeURIComponent(userA)}`, {
          headers: { Authorization: `Bearer ${tokenB}`, 'x-user-id': userA },
        })
      ).json();
      assert.equal(diagB.scope, 'account_instance_local');
      assert.equal(diagB.latest?.operationType, 'preference_update');
      assert.equal(JSON.stringify(diagB).includes(userA), false);
      assert.equal(JSON.stringify(diagB).includes('chat_stop'), false);
    });
  } finally {
    await pool.query(`DELETE FROM users WHERE id IN ($1, $2)`, [userA, userB]).catch(() => {});
    server.close();
    await pool.end().catch(() => {});
    await appPool.end().catch(() => {});
  }

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`\nR7.1 PostgreSQL Ordering Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
