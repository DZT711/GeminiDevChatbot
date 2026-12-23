/**
 * Real PostgreSQL Multi-Connection Concurrency & Finality Suite (R7-01 / R7-03, DBR7-01–DBR7-10)
 *
 * Designed strictly for isolated disposable PostgreSQL CI instances (`DATABASE_URL`).
 * Uses independent pg.Pool connections and real Express + UserController + ConversationMessageService
 * HTTP requests (zero mocked DB). Refuses to run against hosted/production databases unless
 * DEVGENIE_ALLOW_EPHEMERAL_TEST_DB=true is explicitly set.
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
      'BLOCKED: DATABASE_URL is not set. Set DATABASE_URL to a disposable PostgreSQL test database to execute DBR7-01–DBR7-10.',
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
    throw new Error(`BLOCKED: Refusing to run R7 PostgreSQL concurrency tests against host "${host}".`);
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

function register(id: string, name: string, fn: () => Promise<void>) {
  tests.push({ id, name, fn });
}

const tests: Array<{ id: string; name: string; fn: () => Promise<void> }> = [];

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
  const userB = crypto.randomUUID();
  const tokenA = await makeJwt(userA);
  const tokenB = await makeJwt(userB);

  const putState = async (token: string, body: Record<string, unknown>) => {
    const resp = await fetch(`${baseUrl}/api/user/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: resp.status, body: await resp.json() };
  };

  const getState = async (token: string) => {
    const resp = await fetch(`${baseUrl}/api/user/state`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return { status: resp.status, body: await resp.json() };
  };

  const getDiag = async (token: string) => {
    const resp = await fetch(`${baseUrl}/api/user/state/diagnostics`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return { status: resp.status, body: await resp.json() };
  };

  await poolA.query(
    `INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, 'hash', 'USER'), ($3, $4, 'hash', 'USER')`,
    [userA, `r7a_${runTag}@example.test`, userB, `r7b_${runTag}@example.test`],
  );
  _resetUserStateRevisionsForTest();

  const sid = (name: string) => `r7-${runTag}-${name}`;
  const mid = (name: string) => `r7m-${runTag}-${name}`;

  register('DBR7-01', 'Partial session-only writes use lockScope: session_rows and run concurrently on different sessions', async () => {
    const clientHold = await poolB.connect();
    try {
      await clientHold.query('BEGIN');
      await clientHold.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userA]);

      // Because partial session-only writes no longer lock `users`, this MUST commit promptly
      // even while poolB holds `users FOR NO KEY UPDATE`!
      const [r1, r2] = await Promise.all([
        putState(tokenA, {
          partial: true,
          operationType: 'chat_completion',
          sessions: [{ id: sid('s1'), title: 'S1', updatedAt: 10000, messages: [{ id: mid('s1-u'), role: 'user', content: 'Hello 1' }] }],
        }),
        putState(tokenA, {
          partial: true,
          operationType: 'chat_completion',
          sessions: [{ id: sid('s2'), title: 'S2', updatedAt: 10001, messages: [{ id: mid('s2-u'), role: 'user', content: 'Hello 2' }] }],
        }),
      ]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(r1.body.timingsMs?.lockScope, 'session_rows');
      assert.equal(r2.body.timingsMs?.lockScope, 'session_rows');
    } finally {
      await clientHold.query('ROLLBACK').catch(() => {});
      clientHold.release();
    }
  });

  register('DBR7-02', 'Preference-only partial write uses lockScope: none and commits independently of session locks', async () => {
    const resp = await putState(tokenA, {
      partial: true,
      operationType: 'preference_update',
      preferences: { theme: 'dark', currentModel: 'gemini-2.5-flash-lite' },
    });
    assert.equal(resp.status, 200);
    assert.equal(resp.body.acceptedWrite, true);
    assert.equal(resp.body.timingsMs?.lockScope, 'none');
  });

  register('DBR7-03', 'Two overlapping session-only writes to the same session serialize cleanly without deadlock', async () => {
    const sId = sid('same');
    const [r1, r2] = await Promise.all([
      putState(tokenA, {
        partial: true,
        sessions: [{ id: sId, title: 'Same A', updatedAt: 20001, messages: [{ id: mid('same-u'), role: 'user', content: 'Base' }] }],
      }),
      putState(tokenA, {
        partial: true,
        sessions: [{ id: sId, title: 'Same B', updatedAt: 20002, messages: [{ id: mid('same-u'), role: 'user', content: 'Base' }] }],
      }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const loaded = (await getState(tokenA)).body.sessions.find((s: any) => s.id === sId);
    assert.equal(loaded.title, 'Same B');
  });

  register('DBR7-04', 'Multi-session partial writes in opposite order avoid deadlock via deterministic ID ordering', async () => {
    const [r1, r2] = await Promise.all([
      putState(tokenA, {
        partial: true,
        sessions: [
          { id: sid('ord-z'), title: 'Z1', updatedAt: 21001, messages: [{ id: mid('oz'), role: 'user', content: 'z' }] },
          { id: sid('ord-a'), title: 'A1', updatedAt: 21001, messages: [{ id: mid('oa'), role: 'user', content: 'a' }] },
        ],
      }),
      putState(tokenA, {
        partial: true,
        sessions: [
          { id: sid('ord-a'), title: 'A2', updatedAt: 21002, messages: [{ id: mid('oa'), role: 'user', content: 'a' }] },
          { id: sid('ord-z'), title: 'Z2', updatedAt: 21002, messages: [{ id: mid('oz'), role: 'user', content: 'z' }] },
        ],
      }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
  });

  register('DBR7-05', 'Stopped 140-sentence message survives late ConversationMessageService.saveMessage(300 sentences, [])', async () => {
    const sId = sid('stop-race');
    const aId = mid('stop-asst');
    const partial140 = Array.from({ length: 140 }, (_, i) => `Sentence ${i + 1}.`).join(' ');
    const full300 = Array.from({ length: 300 }, (_, i) => `Sentence ${i + 1}.`).join(' ');

    const stopRes = await putState(tokenA, {
      partial: true,
      operationType: 'chat_stop',
      sessions: [{
        id: sId,
        title: 'Stop Race',
        updatedAt: 30000,
        messages: [
          { id: mid('stop-u'), role: 'user', content: 'Write 300 sentences' },
          {
            id: aId,
            role: 'model',
            content: partial140,
            stopped: true,
            stoppedReason: 'user_partial',
            generationId: 'gen-r7-stop',
            generationPhase: 'stopped',
          },
        ],
      }],
    });
    assert.equal(stopRes.status, 200);

    // Late server completion flush trying to overwrite stopped row with full 300 sentences and empty attachments []
    const svc = new ConversationMessageService();
    await svc.saveMessage({
      id: aId,
      sessionId: sId,
      userId: userA,
      role: 'model',
      interactionType: 'CHAT',
      messageRole: 'ASSISTANT',
      messageKind: 'CHAT_RESPONSE',
      content: full300,
      attachments: [],
    });

    const row = (await poolA.query(`SELECT content, attachments FROM messages WHERE id = $1`, [aId])).rows[0];
    assert.equal(row.content, partial140, 'Stopped content MUST remain 140 sentences in PostgreSQL');
    const meta = Array.isArray(row.attachments) ? row.attachments.find((a: any) => a?.__dgMeta === 1) : null;
    assert.equal(meta?.stopped, true, 'Durable stopped flag MUST survive late server flush');
    assert.equal(meta?.generationPhase, 'stopped');
  });

  register('DBR7-06', 'Late PUT /api/user/state completion for same generationId cannot overwrite stopped DB row', async () => {
    const sId = sid('stop-race');
    const aId = mid('stop-asst');
    await putState(tokenA, {
      partial: true,
      operationType: 'chat_completion',
      sessions: [{
        id: sId,
        title: 'Stop Race',
        updatedAt: 30500,
        messages: [
          { id: mid('stop-u'), role: 'user', content: 'Write 300 sentences' },
          { id: aId, role: 'model', content: 'OVERWRITE ATTEMPT', generationId: 'gen-r7-stop', generationPhase: 'done' },
        ],
      }],
    });
    const row = (await poolA.query(`SELECT content FROM messages WHERE id = $1`, [aId])).rows[0];
    assert.notEqual(row.content, 'OVERWRITE ATTEMPT');
  });

  register('DBR7-07', 'Authoritative edit truncates old assistant answer atomically and saves editHistory', async () => {
    const sId = sid('edit');
    const uId = mid('edit-u');
    const oldAsst = mid('edit-a-old');
    await putState(tokenA, {
      partial: true,
      sessions: [{
        id: sId,
        title: 'Math',
        updatedAt: 40000,
        messages: [
          { id: uId, role: 'user', content: '13+9' },
          { id: oldAsst, role: 'model', content: '22' },
        ],
      }],
    });
    const edited = await putState(tokenA, {
      partial: true,
      operationType: 'edit',
      sessions: [{
        id: sId,
        title: 'Math',
        updatedAt: 40001,
        authoritativeMessages: true,
        messages: [{ id: uId, role: 'user', content: '13+10', editHistory: ['13+9'], activeVersionIndex: 1 }],
      }],
    });
    assert.equal(edited.status, 200);
    const msgs = (await poolA.query(`SELECT id, content FROM messages WHERE session_id = $1`, [sId])).rows;
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].content, '13+10');
  });

  register('DBR7-08', 'Cross-user partial session write is rejected without leaking or modifying owner row', async () => {
    const target = sid('edit');
    const res = await putState(tokenB, {
      partial: true,
      sessions: [{ id: target, title: 'HIJACK', updatedAt: 99999, messages: [{ id: mid('hijack'), role: 'user', content: 'evil' }] }],
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.appliedSessionIds, []);
    const owner = (await poolA.query(`SELECT title FROM sessions WHERE id = $1`, [target])).rows[0];
    assert.equal(owner.title, 'Math');
  });

  register('DBR7-09', 'Partial session write omits unrelated sessions from being deleted or loaded', async () => {
    const keepId = sid('s1');
    const res = await putState(tokenA, {
      partial: true,
      operationType: 'autosave',
      sessions: [{ id: sid('only-one'), title: 'Only One', updatedAt: 50000, messages: [{ id: mid('oo'), role: 'user', content: 'single' }] }],
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.timingsMs?.changedSessionCount, 1);
    const kept = (await poolA.query(`SELECT id FROM sessions WHERE id = $1`, [keepId])).rows;
    assert.equal(kept.length, 1, 'Unrelated session must remain untouched');
  });

  register('DBR7-10', 'GET /api/user/state/diagnostics returns sanitized measured timings with zero content/secrets', async () => {
    const diag = await getDiag(tokenA);
    assert.equal(diag.status, 200);
    assert.equal(diag.body.success, true);
    assert.ok(diag.body.latest);
    assert.equal(diag.body.latest.timingSource, 'measured');
    const raw = JSON.stringify(diag.body);
    assert.equal(raw.includes('Write 300 sentences'), false);
    assert.equal(raw.includes('13+10'), false);
  });

  try {
    for (const t of tests) {
      try {
        await t.fn();
        results.push({ id: t.id, name: t.name, status: 'PASS' });
      } catch (err) {
        results.push({ id: t.id, name: t.name, status: 'FAIL', error: err instanceof Error ? err.message : String(err) });
      }
    }
  } finally {
    await poolA.query(`DELETE FROM users WHERE id IN ($1, $2)`, [userA, userB]).catch(() => {});
    server.close();
    await poolA.end().catch(() => {});
    await poolB.end().catch(() => {});
    await appPool.end().catch(() => {});
  }

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`\nR7 PostgreSQL Concurrency Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
