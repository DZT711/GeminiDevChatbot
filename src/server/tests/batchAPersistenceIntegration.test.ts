/**
 * Real PostgreSQL Persistence Integration Suite (R58.2 / DB01–DB20)
 *
 * Validates actual Express UserController + Drizzle + pg persistence semantics
 * against an ephemeral PostgreSQL database.
 *
 * NOTE: Unless executed under a dedicated non-superuser PostgreSQL role, this
 * suite verifies API/SQL persistence and ownership enforcement semantics rather
 * than full PostgreSQL Row-Level Security (RLS) policy enforcement.
 *
 * Safety guard: refuses to run when DATABASE_URL is missing OR points at a
 * non-local / hosted / production-looking database unless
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
      'BLOCKED: DATABASE_URL is not set. Set DATABASE_URL to a disposable PostgreSQL test database (e.g., postgres://...127.0.0.1:5432/devgenie_test) to execute DB01–DB20.',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(dbUrl);
  } catch {
    throw new Error('BLOCKED: DATABASE_URL is not a valid URL.');
  }
  const host = parsed.hostname.toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'postgres';
  const isHostedSuspicious =
    host.includes('supabase') ||
    host.includes('neon.tech') ||
    host.includes('rds.amazonaws.com') ||
    host.includes('vercel') ||
    host.includes('prod');

  if (isHostedSuspicious && process.env.DEVGENIE_ALLOW_EPHEMERAL_TEST_DB !== 'true') {
    throw new Error(`BLOCKED: Refusing to run destructive test fixtures against non-test host "${host}".`);
  }
  if (!isLocalHost && process.env.DEVGENIE_ALLOW_EPHEMERAL_TEST_DB !== 'true') {
    throw new Error(
      `BLOCKED: Refusing to run persistence integration tests against host "${host}" without DEVGENIE_ALLOW_EPHEMERAL_TEST_DB=true.`,
    );
  }
  return dbUrl;
}

const validatedDbUrl = validateSafeTestDatabaseUrl();

if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
}
if (!process.env.ENCRYPTION_MASTER_KEY) {
  process.env.ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
}
process.env.NODE_ENV = 'test';
process.env.ALLOW_SHARED_SERVER_GEMINI_KEY = 'false';
process.env.USE_EXECUTION_TOOLS = 'false';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

async function initSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    DO $$ BEGIN
      CREATE TYPE role AS ENUM ('user', 'model', 'system', 'tool');
    EXCEPTION
      WHEN duplicate_object THEN null;
    END $$;

    CREATE TABLE IF NOT EXISTS users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email varchar(255) NOT NULL UNIQUE,
      password_hash text,
      name varchar(255),
      avatar_url varchar(2048),
      role varchar(50) NOT NULL DEFAULT 'USER',
      custom_instructions text,
      created_at timestamp NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id varchar(255) PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE cascade,
      title varchar(255),
      pinned boolean NOT NULL DEFAULT false,
      summary text,
      workspace_id varchar(255),
      execution_id varchar(255),
      goal_id varchar(255),
      plan_id varchar(255),
      active_model varchar(255),
      status varchar(50) DEFAULT 'IDLE',
      metadata jsonb DEFAULT '{}',
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS messages (
      id varchar(255) PRIMARY KEY,
      session_id varchar(255) NOT NULL REFERENCES sessions(id) ON DELETE cascade,
      role role NOT NULL,
      content text NOT NULL,
      model_used varchar(255),
      image_url text,
      video_url text,
      attachments jsonb DEFAULT '[]',
      rating integer,
      interaction_type varchar(50) NOT NULL DEFAULT 'UNKNOWN',
      message_role varchar(50) NOT NULL DEFAULT 'UNKNOWN',
      message_kind varchar(50) NOT NULL DEFAULT 'UNKNOWN',
      response_code varchar(50) DEFAULT 'UNKNOWN',
      surface varchar(50) DEFAULT 'UNKNOWN',
      execution_id varchar(255),
      plan_id varchar(255),
      tool_call_id varchar(255),
      parent_message_id varchar(255),
      created_at timestamp NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id varchar(255) PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE cascade,
      name varchar(255) NOT NULL,
      api_key_value varchar(1024) NOT NULL,
      provider varchar(255) NOT NULL,
      base_url varchar(1024),
      models jsonb,
      created_at timestamp NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS custom_skills (
      id varchar(255) PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE cascade,
      name varchar(255) NOT NULL,
      description text NOT NULL,
      system_prompt text NOT NULL,
      model varchar(255),
      is_custom boolean DEFAULT true,
      created_at timestamp NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE cascade,
      theme varchar(50) DEFAULT 'midnight',
      current_model varchar(255),
      active_key_id varchar(255),
      show_skill_suggestions boolean DEFAULT true,
      enabled_models jsonb,
      updated_at timestamp NOT NULL DEFAULT now()
    );
  `);
}

async function seedUsers(pool: Pool): Promise<void> {
  await pool.query(
    `DELETE FROM messages WHERE session_id LIKE 'dbtest-%'`,
  );
  await pool.query(
    `DELETE FROM sessions WHERE id LIKE 'dbtest-%'`,
  );
  await pool.query(
    `INSERT INTO users (id, email, name, role) VALUES
      ($1, 'dbtest-a@example.test', 'Test User A', 'USER'),
      ($2, 'dbtest-b@example.test', 'Test User B', 'USER')
     ON CONFLICT (id) DO NOTHING`,
    [USER_A, USER_B],
  );
}

async function signJwt(userId: string): Promise<string> {
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  return await new jose.SignJWT({ id: userId, email: `${userId}@example.test`, role: 'USER' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('15m')
    .sign(secret);
}

async function putState(baseUrl: string, token: string, body: Record<string, unknown>) {
  const resp = await fetch(`${baseUrl}/api/user/state`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  const json = await resp.json().catch(() => ({}));
  return { status: resp.status, body: json as any };
}

async function getState(baseUrl: string, token: string) {
  const resp = await fetch(`${baseUrl}/api/user/state`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = await resp.json().catch(() => ({}));
  return { status: resp.status, body: json as any };
}

async function main() {
  const pool = new Pool({ connectionString: validatedDbUrl });
  await initSchema(pool);
  await seedUsers(pool);

  const { router: userRouter, _resetUserStateRevisionsForTest } = await import('../controllers/UserController.js');
  const { pool: appPool } = await import('../db/index.js');
  _resetUserStateRevisionsForTest();

  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api/user', userRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const tokenA = await signJwt(USER_A);
  const tokenB = await signJwt(USER_B);

  let passed = 0;
  const run = async (name: string, fn: () => Promise<void>) => {
    await fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  };

  try {
    // DB01: Create & read sessions + messages
    await run('DB01: create and read sessions and messages', async () => {
      const put = await putState(baseUrl, tokenA, {
        clientRevision: 1,
        sessions: [{
          id: 'dbtest-s1',
          title: 'First Session',
          updatedAt: 1000,
          pinned: false,
          messages: [
            { id: 'dbtest-m1', role: 'user', content: 'Hello DB' },
            { id: 'dbtest-m2', role: 'model', content: 'Hello User', modelName: 'gemini-2.5-flash' },
          ],
        }],
      });
      assert.equal(put.status, 200);
      assert.equal(put.body.revision, 1);

      const get = await getState(baseUrl, tokenA);
      assert.equal(get.status, 200);
      const s1 = get.body.sessions.find((s: any) => s.id === 'dbtest-s1');
      assert.ok(s1);
      assert.equal(s1.messages.length, 2);
      assert.equal(s1.messages[1].content, 'Hello User');
    });

    // DB02: Stopped-before-text persisted honestly
    await run('DB02: stopped-before-text assistant turn persists cleanly', async () => {
      const put = await putState(baseUrl, tokenA, {
        clientRevision: 2,
        sessions: [{
          id: 'dbtest-s2',
          title: 'Stopped Early',
          updatedAt: 2000,
          messages: [
            { id: 'dbtest-s2-u1', role: 'user', content: 'Explain quantum' },
            {
              id: 'dbtest-s2-a1',
              role: 'model',
              content: 'Stopped before any visible text was generated.',
              stopped: true,
              stoppedReason: 'user_before_text',
            },
          ],
        }],
      });
      assert.equal(put.status, 200);
      const s2 = (await getState(baseUrl, tokenA)).body.sessions.find((s: any) => s.id === 'dbtest-s2');
      assert.equal(s2.messages[1].stopped, true);
      assert.equal(s2.messages[1].stoppedReason, 'user_before_text');
    });

    // DB03: DGA54 partial 34-item stopped response persists cleanly
    await run('DB03: DGA54 partial 34-item stopped response persists and survives reload', async () => {
      const partial34 = Array.from({ length: 34 }, (_, i) => `${i + 1}. Item ${i + 1}`).join('\n');
      const put = await putState(baseUrl, tokenA, {
        clientRevision: 3,
        sessions: [{
          id: 'dbtest-dga54',
          title: 'DGA54',
          updatedAt: 3000,
          messages: [
            { id: 'dbtest-dga54-u', role: 'user', content: 'List 80 items' },
            {
              id: 'dbtest-dga54-a',
              role: 'model',
              content: partial34,
              stopped: true,
              stoppedReason: 'user_partial',
              modelName: 'gemini-2.5-flash',
            },
          ],
        }],
      });
      assert.equal(put.status, 200);
      const s = (await getState(baseUrl, tokenA)).body.sessions.find((x: any) => x.id === 'dbtest-dga54');
      assert.equal(s.messages[1].content, partial34);
      assert.equal(s.messages[1].stoppedReason, 'user_partial');
    });

    // DB04: Edit 2+3 -> 2+4 stores editHistory & activeVersionIndex
    await run('DB04: edit 2+3 -> 2+4 persists editHistory and activeVersionIndex', async () => {
      await putState(baseUrl, tokenA, {
        clientRevision: 4,
        sessions: [{
          id: 'dbtest-dga56',
          title: 'Math',
          updatedAt: 4000,
          messages: [
            { id: 'dbtest-dga56-u', role: 'user', content: '2+3' },
            { id: 'dbtest-dga56-a', role: 'model', content: '5' },
          ],
        }],
      });
      const editPut = await putState(baseUrl, tokenA, {
        clientRevision: 5,
        sessions: [{
          id: 'dbtest-dga56',
          title: 'Math',
          updatedAt: 4500,
          messages: [
            {
              id: 'dbtest-dga56-u',
              role: 'user',
              content: '2+4',
              editHistory: ['2+3'],
              activeVersionIndex: 1,
            },
          ],
        }],
      });
      assert.equal(editPut.status, 200);
      const s = (await getState(baseUrl, tokenA)).body.sessions.find((x: any) => x.id === 'dbtest-dga56');
      assert.equal(s.messages.length, 1);
      assert.equal(s.messages[0].content, '2+4');
      assert.deepEqual(s.messages[0].editHistory, ['2+3']);
      assert.equal(s.messages[0].activeVersionIndex, 1);
    });

    // DB05: DGA56 failed edit preserves 2+4 and does NOT resurrect old 5
    await run('DB05: DGA56 failed edit preserves 2+4 and error turn without duplicating old 5', async () => {
      const failPut = await putState(baseUrl, tokenA, {
        clientRevision: 6,
        sessions: [{
          id: 'dbtest-dga56',
          title: 'Math',
          updatedAt: 5000,
          messages: [
            {
              id: 'dbtest-dga56-u',
              role: 'user',
              content: '2+4',
              editHistory: ['2+3'],
              activeVersionIndex: 1,
            },
            {
              id: 'dbtest-dga56-err',
              role: 'model',
              content: 'Service temporarily unavailable.',
              error: 'High demand',
              errorStatus: 503,
            },
          ],
        }],
      });
      assert.equal(failPut.status, 200);
      const s = (await getState(baseUrl, tokenA)).body.sessions.find((x: any) => x.id === 'dbtest-dga56');
      assert.equal(s.messages.length, 2);
      assert.equal(s.messages[0].content, '2+4');
      assert.equal(s.messages[1].errorStatus, 503);
      assert.equal(s.messages.some((m: any) => m.id === 'dbtest-dga56-a'), false);
    });

    // DB06: Successful edit 2+4 -> 6 + revert to 2+3
    await run('DB06: retry edited prompt produces 6 and revert restores 2+3 with history', async () => {
      await putState(baseUrl, tokenA, {
        clientRevision: 7,
        sessions: [{
          id: 'dbtest-dga56',
          title: 'Math',
          updatedAt: 5500,
          messages: [
            { id: 'dbtest-dga56-u', role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 },
            { id: 'dbtest-dga56-a2', role: 'model', content: '6' },
          ],
        }],
      });
      await putState(baseUrl, tokenA, {
        clientRevision: 8,
        sessions: [{
          id: 'dbtest-dga56',
          title: 'Math',
          updatedAt: 6000,
          messages: [
            { id: 'dbtest-dga56-u', role: 'user', content: '2+3', editHistory: ['2+4'], activeVersionIndex: 1 },
            { id: 'dbtest-dga56-a3', role: 'model', content: '5' },
          ],
        }],
      });
      const s = (await getState(baseUrl, tokenA)).body.sessions.find((x: any) => x.id === 'dbtest-dga56');
      assert.equal(s.messages[0].content, '2+3');
      assert.deepEqual(s.messages[0].editHistory, ['2+4']);
      assert.equal(s.messages[1].content, '5');
    });

    // DB07: Multi-edit history cap enforced (<=50)
    await run('DB07: editHistory capped at 50 entries', async () => {
      const longHist = Array.from({ length: 65 }, (_, i) => `v${i}`);
      await putState(baseUrl, tokenA, {
        clientRevision: 9,
        sessions: [{
          id: 'dbtest-cap',
          title: 'Cap Test',
          updatedAt: 7000,
          messages: [{ id: 'dbtest-cap-u', role: 'user', content: 'latest', editHistory: longHist }],
        }],
      });
      const s = (await getState(baseUrl, tokenA)).body.sessions.find((x: any) => x.id === 'dbtest-cap');
      assert.ok(s.messages[0].editHistory.length <= 50);
    });

    // DB08: Monotonic guard rejects older updatedAt even with higher clientRevision
    await run('DB08: older incomingUpdatedMs rejected even when clientRevision is higher', async () => {
      await putState(baseUrl, tokenA, {
        clientRevision: 10,
        sessions: [{
          id: 'dbtest-mono',
          title: 'Newer',
          updatedAt: 10000,
          messages: [
            { id: 'dbtest-mono-u', role: 'user', content: 'Q' },
            { id: 'dbtest-mono-a', role: 'model', content: 'Complete Answer' },
          ],
        }],
      });
      await putState(baseUrl, tokenA, {
        clientRevision: 99,
        sessions: [{
          id: 'dbtest-mono',
          title: 'Stale Older',
          updatedAt: 9000,
          messages: [
            { id: 'dbtest-mono-u', role: 'user', content: 'Q' },
          ],
        }],
      });
      const s = (await getState(baseUrl, tokenA)).body.sessions.find((x: any) => x.id === 'dbtest-mono');
      assert.equal(s.messages.length, 2);
      assert.equal(s.messages[1].content, 'Complete Answer');
    });

    // DB09: Stale clientRevision returns staleIgnored:true without overwriting DB
    await run('DB09: stale clientRevision returns staleIgnored:true', async () => {
      const stale = await putState(baseUrl, tokenA, {
        clientRevision: 1,
        sessions: [{ id: 'dbtest-mono', title: 'Ancient', updatedAt: 12000, messages: [] }],
      });
      assert.equal(stale.status, 200);
      assert.equal(stale.body.staleIgnored, true);
      const s = (await getState(baseUrl, tokenA)).body.sessions.find((x: any) => x.id === 'dbtest-mono');
      assert.equal(s.title, 'Newer');
    });

    // DB10: Concurrent PUT serialization via FOR UPDATE row lock
    await run('DB10: concurrent PUTs serialize cleanly without losing updates', async () => {
      const [r1, r2] = await Promise.all([
        putState(baseUrl, tokenA, {
          partial: true,
          sessions: [{ id: 'dbtest-conc-1', title: 'C1', updatedAt: 11000, messages: [{ id: 'dbtest-c1-u', role: 'user', content: 'one' }] }],
        }),
        putState(baseUrl, tokenA, {
          partial: true,
          sessions: [{ id: 'dbtest-conc-2', title: 'C2', updatedAt: 11001, messages: [{ id: 'dbtest-c2-u', role: 'user', content: 'two' }] }],
        }),
      ]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      const all = (await getState(baseUrl, tokenA)).body.sessions;
      assert.ok(all.some((s: any) => s.id === 'dbtest-conc-1'));
      assert.ok(all.some((s: any) => s.id === 'dbtest-conc-2'));
    });

    // DB11–DB12: Partial/keepalive PUT preserves omitted attachments/media and unrelated sessions
    await run('DB11–DB12: partial/keepalive PUT preserves omitted attachments/imageUrl/videoUrl and unrelated sessions', async () => {
      await putState(baseUrl, tokenA, {
        partial: true,
        sessions: [{
          id: 'dbtest-media',
          title: 'Media Session',
          updatedAt: 12000,
          messages: [{
            id: 'dbtest-media-m1',
            role: 'user',
            content: 'Look at this',
            imageUrl: 'https://example.test/img.png',
            videoUrl: 'https://example.test/vid.mp4',
            attachments: [{ name: 'doc.txt', type: 'text/plain', content: 'secret-free' }],
            rating: 1,
          }],
        }],
      });
      await putState(baseUrl, tokenA, {
        partial: true,
        keepalive: true,
        sessions: [{
          id: 'dbtest-media',
          title: 'Media Session',
          updatedAt: 12500,
          messages: [{ id: 'dbtest-media-m1', role: 'user', content: 'Look at this' }],
        }],
      });
      const all = (await getState(baseUrl, tokenA)).body.sessions;
      assert.ok(all.some((s: any) => s.id === 'dbtest-s1'), 'Unrelated session must survive keepalive');
      const m = all.find((s: any) => s.id === 'dbtest-media').messages[0];
      assert.equal(m.imageUrl, 'https://example.test/img.png');
      assert.equal(m.videoUrl, 'https://example.test/vid.mp4');
      assert.equal(m.rating, 1);
      assert.equal(m.attachments[0].name, 'doc.txt');
    });

    // DB13: Explicit deletedSessionIds deletes only targeted owned session
    await run('DB13: deletedSessionIds removes targeted owned session only', async () => {
      await putState(baseUrl, tokenA, {
        partial: true,
        deletedSessionIds: ['dbtest-conc-1'],
        sessions: [],
      });
      const all = (await getState(baseUrl, tokenA)).body.sessions;
      assert.equal(all.some((s: any) => s.id === 'dbtest-conc-1'), false);
      assert.ok(all.some((s: any) => s.id === 'dbtest-conc-2'));
    });

    // DB14–DB15: Cross-user session isolation & cross-session message ID collision returns 409
    await run('DB14–DB15: cross-user isolation and 409 MESSAGE_ID_CONFLICT', async () => {
      await putState(baseUrl, tokenB, {
        partial: true,
        sessions: [{
          id: 'dbtest-userb-s1',
          title: 'User B Private',
          updatedAt: 13000,
          messages: [{ id: 'dbtest-userb-m1', role: 'user', content: 'B only' }],
        }],
      });
      // User A cannot delete User B's session
      await putState(baseUrl, tokenA, {
        partial: true,
        deletedSessionIds: ['dbtest-userb-s1'],
        sessions: [],
      });
      const bSessions = (await getState(baseUrl, tokenB)).body.sessions;
      assert.ok(bSessions.some((s: any) => s.id === 'dbtest-userb-s1'));

      // User A attempting to write User B's message ID into User A's session gets 409
      const collision = await putState(baseUrl, tokenA, {
        partial: true,
        sessions: [{
          id: 'dbtest-s1',
          title: 'Collide',
          updatedAt: 13500,
          messages: [{ id: 'dbtest-userb-m1', role: 'user', content: 'hijack' }],
        }],
      });
      assert.equal(collision.status, 409);
      assert.equal(collision.body.code, 'MESSAGE_ID_CONFLICT');
    });

    // DB16–DB17: Zero raw thinkingContent persisted or returned (including legacy row scrub)
    await run('DB16–DB17: zero raw thinkingContent in SQL rows or GET response (even legacy seeded row)', async () => {
      await putState(baseUrl, tokenA, {
        partial: true,
        sessions: [{
          id: 'dbtest-think',
          title: 'Thinking Privacy',
          updatedAt: 14000,
          messages: [{
            id: 'dbtest-think-m1',
            role: 'model',
            content: 'Answer',
            thinkingContent: 'SECRET_REASONING_TRACE_DO_NOT_STORE',
            thoughtDurationSeconds: 2.3,
          }],
        }],
      });
      const rawRow = await pool.query(`SELECT attachments::text AS att FROM messages WHERE id = 'dbtest-think-m1'`);
      assert.equal(rawRow.rows[0].att.includes('SECRET_REASONING_TRACE_DO_NOT_STORE'), false);

      // Simulate legacy row containing raw thinkingContent
      await pool.query(
        `UPDATE messages SET attachments = $1::jsonb WHERE id = 'dbtest-think-m1'`,
        [JSON.stringify([{ __dgMeta: 1, thinkingContent: 'LEGACY_SECRET_THOUGHT', thoughtDurationSeconds: 2.3 }])],
      );
      const get = await getState(baseUrl, tokenA);
      const m = get.body.sessions.find((s: any) => s.id === 'dbtest-think').messages[0];
      assert.equal(m.thinkingContent, undefined);
      assert.equal(m.thoughtDurationSeconds, 2.3);
      assert.equal(JSON.stringify(get.body).includes('LEGACY_SECRET_THOUGHT'), false);
    });

    // DB18–DB19: Interrupted outcome & error metadata round-trip
    await run('DB18–DB19: interrupted outcome and error metadata survive SQL round-trip', async () => {
      await putState(baseUrl, tokenA, {
        partial: true,
        sessions: [{
          id: 'dbtest-int',
          title: 'Interrupted',
          updatedAt: 15000,
          messages: [{
            id: 'dbtest-int-m1',
            role: 'model',
            content: 'Partial before drop',
            stopped: true,
            stoppedReason: 'interrupted',
            generationPhase: 'interrupted',
          }],
        }],
      });
      const m = (await getState(baseUrl, tokenA)).body.sessions.find((s: any) => s.id === 'dbtest-int').messages[0];
      assert.equal(m.stopped, true);
      assert.equal(m.stoppedReason, 'interrupted');
      assert.equal(m.generationPhase, 'interrupted');
    });

    // DB20: Fresh PostgreSQL pool reload confirms durability
    await run('DB20: fresh pg Pool connection sees durable committed rows', async () => {
      const freshPool = new Pool({ connectionString: validatedDbUrl });
      try {
        const res = await freshPool.query(`SELECT id, title FROM sessions WHERE user_id = $1 AND id LIKE 'dbtest-%'`, [USER_A]);
        assert.ok(res.rows.length >= 6);
        assert.ok(res.rows.some((r: any) => r.id === 'dbtest-dga54'));
        assert.ok(res.rows.some((r: any) => r.id === 'dbtest-dga56'));
      } finally {
        await freshPool.end();
      }
    });

    console.log(`\n[BATCH-A-PERSISTENCE-INT] ${passed}/18 suites (DB01–DB20) passed against PostgreSQL.`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.query(`DELETE FROM messages WHERE session_id LIKE 'dbtest-%'`).catch(() => {});
    await pool.query(`DELETE FROM sessions WHERE id LIKE 'dbtest-%'`).catch(() => {});
    await pool.query(`DELETE FROM users WHERE id IN ($1, $2)`, [USER_A, USER_B]).catch(() => {});
    await pool.end();
    await appPool?.end?.().catch(() => {});
  }
}

main().catch((err) => {
  console.error('[BATCH-A-PERSISTENCE-INT] FAILED:', err);
  process.exit(1);
});
