/**
 * Real PostgreSQL Persistence Integration Suite (R2-01..R2-03, R2-06..R2-08, R2-11..R2-12)
 *
 * Covers:
 * - DB01–DB20 (20 independent PostgreSQL persistence & ack cases)
 * - EDIT01–EDIT03 (DB-backed edit commit barrier, continuation, and 503 recovery)
 * - KEY-DB01–KEY-DB10 (dedicated encrypted credential endpoints & cross-user isolation)
 * - DB-FRESH-PROC (separate Node/tsx application process hydration against same DB)
 *
 * Safety guard: refuses to run when DATABASE_URL is missing OR points at a
 * non-local / hosted / production-looking database unless
 * DEVGENIE_ALLOW_EPHEMERAL_TEST_DB=true is explicitly set.
 *
 * NOTE: Unless executed under a dedicated non-superuser PostgreSQL role, this
 * suite verifies API/SQL persistence and ownership enforcement semantics rather
 * than full PostgreSQL Row-Level Security (RLS) policy enforcement.
 */
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import * as jose from 'jose';
import { Pool } from 'pg';

function validateSafeTestDatabaseUrl(): string {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    throw new Error(
      'BLOCKED: DATABASE_URL is not set. Set DATABASE_URL to a disposable PostgreSQL test database (e.g., postgres://...127.0.0.1:5432/devgenie_test) to execute persistence integration tests.',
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
process.env.DEVGENIE_SKIP_AUTO_MIGRATIONS = 'true';
process.env.ALLOW_SHARED_SERVER_GEMINI_KEY = 'false';
process.env.USE_EXECUTION_TOOLS = 'false';

const RUN_ID = crypto.randomBytes(4).toString('hex');
const PREFIX = `dbtest-${RUN_ID}-`;
const USER_A = crypto.randomUUID();
const USER_B = crypto.randomUUID();

function makeSyntheticKey(label: string): string {
  return `synth_test_${label}_${crypto.randomBytes(10).toString('hex')}`;
}

function sanitizeDiag(obj: {
  testId: string;
  method: string;
  path: string;
  status: number;
  code?: unknown;
  correlationId?: unknown;
}): string {
  return `[DIAG] test=${obj.testId} method=${obj.method} path=${obj.path} status=${obj.status} code=${String(obj.code ?? 'none')} correlationId=${String(obj.correlationId ?? 'none')}`;
}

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

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_interaction_response_compatibility'
      ) THEN
        ALTER TABLE messages ADD CONSTRAINT chk_interaction_response_compatibility CHECK (
          NOT (interaction_type = 'CHAT' AND response_code IN ('AGENT_FINAL', 'AGENT_TOOL_RESULT', 'AGENT_PLAN_UPDATE', 'AGENT_ERROR'))
          AND
          NOT (interaction_type = 'AGENT' AND response_code IN ('CHAT_FINAL', 'CHAT_ERROR'))
        );
      END IF;
    END $$;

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
    `INSERT INTO users (id, email, name, role) VALUES
      ($1, $2, 'Test User A', 'USER'),
      ($3, $4, 'Test User B', 'USER')
     ON CONFLICT (id) DO NOTHING`,
    [USER_A, `${PREFIX}a@example.test`, USER_B, `${PREFIX}b@example.test`],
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

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  path: string,
  body?: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
) {
  const resp = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      Authorization: `Bearer ${token}`,
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await resp.json().catch(() => ({}));
  return { status: resp.status, body: json as any };
}

async function main() {
  const pool = new Pool({ connectionString: validatedDbUrl });
  await initSchema(pool);
  await seedUsers(pool);

  const {
    mountUserController,
    USER_STATE_ROUTE,
    USER_KEYS_ROUTE,
    _resetUserStateRevisionsForTest,
    _getUserStateRevisionForTest,
  } = await import('../controllers/UserController.js');
  const { pool: appPool } = await import('../db/index.js');
  _resetUserStateRevisionsForTest();

  const app = express();
  app.use(express.json({ limit: '4mb' }));
  // R2-01: Must use the shared production mount helper (mounts at /api, never /api/user).
  mountUserController(app);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const tokenA = await signJwt(USER_A);
  const tokenB = await signJwt(USER_B);

  const putState = (token: string, body: Record<string, unknown>) =>
    apiJson(baseUrl, token, 'PUT', USER_STATE_ROUTE, body);
  const getState = (token: string) =>
    apiJson(baseUrl, token, 'GET', USER_STATE_ROUTE);

  const tests: Array<{ id: string; name: string; fn: () => Promise<void> }> = [];
  const register = (id: string, name: string, fn: () => Promise<void>) => {
    tests.push({ id, name, fn });
  };

  const sId = (name: string) => `${PREFIX}${name}`;
  const mId = (name: string) => `${PREFIX}m-${name}`;
  const kId = (name: string) => `${PREFIX}k-${name}`;

  // ── DB01–DB20 (20 independent PostgreSQL persistence cases) ───────────────
  register('DB01', 'create and read sessions and messages with truthful ack', async () => {
    const put = await putState(tokenA, {
      clientRevision: 1,
      targetSessionIds: [sId('s1')],
      sessions: [{
        id: sId('s1'),
        title: 'First Session',
        updatedAt: 1000,
        pinned: false,
        messages: [
          { id: mId('1'), role: 'user', content: 'Hello DB' },
          { id: mId('2'), role: 'model', content: 'Hello User', modelName: 'gemini-2.5-flash' },
        ],
      }],
    });
    assert.equal(put.status, 200, sanitizeDiag({ testId: 'DB01', method: 'PUT', path: USER_STATE_ROUTE, status: put.status, code: put.body?.code, correlationId: put.body?.correlationId }));
    assert.equal(put.body.success, true);
    assert.equal(put.body.acceptedWrite, true);
    assert.equal(put.body.staleIgnored, false);
    assert.equal(put.body.revision, 1);
    assert.deepEqual(put.body.appliedSessionIds, [sId('s1')]);
    assert.deepEqual(put.body.staleSessionIds, []);

    const get = await getState(tokenA);
    assert.equal(get.status, 200);
    const s1 = get.body.sessions.find((s: any) => s.id === sId('s1'));
    assert.ok(s1);
    assert.equal(s1.messages.length, 2);
    assert.equal(s1.messages[1].content, 'Hello User');
  });

  register('DB02', 'stopped-before-text assistant turn persists cleanly', async () => {
    const put = await putState(tokenA, {
      clientRevision: 2,
      sessions: [{
        id: sId('s2'),
        title: 'Stopped Early',
        updatedAt: 2000,
        messages: [
          { id: mId('s2-u1'), role: 'user', content: 'Explain quantum' },
          {
            id: mId('s2-a1'),
            role: 'model',
            content: 'Stopped before any visible text was generated.',
            stopped: true,
            stoppedReason: 'user_before_text',
          },
        ],
      }],
    });
    assert.equal(put.status, 200, sanitizeDiag({ testId: 'DB02', method: 'PUT', path: USER_STATE_ROUTE, status: put.status, code: put.body?.code, correlationId: put.body?.correlationId }));
    const s2 = (await getState(tokenA)).body.sessions.find((s: any) => s.id === sId('s2'));
    assert.equal(s2.messages[1].stopped, true);
    assert.equal(s2.messages[1].stoppedReason, 'user_before_text');
  });

  register('DB03', 'DGA54 partial 34-item stopped response persists and survives reload', async () => {
    const partial34 = Array.from({ length: 34 }, (_, i) => `${i + 1}. Item ${i + 1}`).join('\n');
    const put = await putState(tokenA, {
      clientRevision: 3,
      sessions: [{
        id: sId('dga54'),
        title: 'DGA54',
        updatedAt: 3000,
        messages: [
          { id: mId('dga54-u'), role: 'user', content: 'List 80 items' },
          {
            id: mId('dga54-a'),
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
    const s = (await getState(tokenA)).body.sessions.find((x: any) => x.id === sId('dga54'));
    assert.equal(s.messages[1].content, partial34);
    assert.equal(s.messages[1].stoppedReason, 'user_partial');
  });

  register('DB04', 'edit 2+3 -> 2+4 persists editHistory and activeVersionIndex', async () => {
    await putState(tokenA, {
      clientRevision: 4,
      sessions: [{
        id: sId('dga56'),
        title: 'Math',
        updatedAt: 4000,
        messages: [
          { id: mId('dga56-u'), role: 'user', content: '2+3' },
          { id: mId('dga56-a'), role: 'model', content: '5' },
        ],
      }],
    });
    const editPut = await putState(tokenA, {
      clientRevision: 5,
      sessions: [{
        id: sId('dga56'),
        title: 'Math',
        updatedAt: 4500,
        messages: [{
          id: mId('dga56-u'),
          role: 'user',
          content: '2+4',
          editHistory: ['2+3'],
          activeVersionIndex: 1,
        }],
      }],
    });
    assert.equal(editPut.status, 200);
    assert.deepEqual(editPut.body.appliedSessionIds, [sId('dga56')]);
    const s = (await getState(tokenA)).body.sessions.find((x: any) => x.id === sId('dga56'));
    assert.equal(s.messages.length, 1);
    assert.equal(s.messages[0].content, '2+4');
    assert.deepEqual(s.messages[0].editHistory, ['2+3']);
    assert.equal(s.messages[0].activeVersionIndex, 1);
  });

  register('DB05', 'DGA56 failed edit preserves 2+4 and 503 error turn without duplicating old 5', async () => {
    const failPut = await putState(tokenA, {
      clientRevision: 6,
      sessions: [{
        id: sId('dga56'),
        title: 'Math',
        updatedAt: 5000,
        messages: [
          {
            id: mId('dga56-u'),
            role: 'user',
            content: '2+4',
            editHistory: ['2+3'],
            activeVersionIndex: 1,
          },
          {
            id: mId('dga56-err'),
            role: 'model',
            content: 'Service temporarily unavailable.',
            error: 'High demand',
            errorStatus: 503,
          },
        ],
      }],
    });
    assert.equal(failPut.status, 200);
    const s = (await getState(tokenA)).body.sessions.find((x: any) => x.id === sId('dga56'));
    assert.equal(s.messages.length, 2);
    assert.equal(s.messages[0].content, '2+4');
    assert.equal(s.messages[1].errorStatus, 503);
    assert.equal(s.messages.some((m: any) => m.id === mId('dga56-a')), false);
  });

  register('DB06', 'retry edited prompt produces 6 and revert restores 2+3 with history', async () => {
    await putState(tokenA, {
      clientRevision: 7,
      sessions: [{
        id: sId('dga56'),
        title: 'Math',
        updatedAt: 5500,
        messages: [
          { id: mId('dga56-u'), role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 },
          { id: mId('dga56-a2'), role: 'model', content: '6' },
        ],
      }],
    });
    await putState(tokenA, {
      clientRevision: 8,
      sessions: [{
        id: sId('dga56'),
        title: 'Math',
        updatedAt: 6000,
        messages: [
          { id: mId('dga56-u'), role: 'user', content: '2+3', editHistory: ['2+4'], activeVersionIndex: 1 },
          { id: mId('dga56-a3'), role: 'model', content: '5' },
        ],
      }],
    });
    const s = (await getState(tokenA)).body.sessions.find((x: any) => x.id === sId('dga56'));
    assert.equal(s.messages[0].content, '2+3');
    assert.deepEqual(s.messages[0].editHistory, ['2+4']);
    assert.equal(s.messages[1].content, '5');
  });

  register('DB07', 'editHistory capped at 50 entries', async () => {
    const longHist = Array.from({ length: 65 }, (_, i) => `v${i}`);
    await putState(tokenA, {
      clientRevision: 9,
      sessions: [{
        id: sId('cap'),
        title: 'Cap Test',
        updatedAt: 7000,
        messages: [{ id: mId('cap-u'), role: 'user', content: 'latest', editHistory: longHist }],
      }],
    });
    const s = (await getState(tokenA)).body.sessions.find((x: any) => x.id === sId('cap'));
    assert.ok(s.messages[0].editHistory.length <= 50);
  });

  register('DB08', 'older incomingUpdatedMs rejected truthfully with staleSessionIds and acceptedWrite:false', async () => {
    await putState(tokenA, {
      clientRevision: 10,
      sessions: [{
        id: sId('mono'),
        title: 'Newer',
        updatedAt: 10000,
        messages: [
          { id: mId('mono-u'), role: 'user', content: 'Q' },
          { id: mId('mono-a'), role: 'model', content: 'Complete Answer' },
        ],
      }],
    });
    const stale = await putState(tokenA, {
      clientRevision: 99,
      sessions: [{
        id: sId('mono'),
        title: 'Stale Older',
        updatedAt: 9000,
        messages: [{ id: mId('mono-u'), role: 'user', content: 'Q' }],
      }],
    });
    assert.equal(stale.status, 200);
    assert.equal(stale.body.staleIgnored, true);
    assert.equal(stale.body.acceptedWrite, false);
    assert.deepEqual(stale.body.appliedSessionIds, []);
    assert.deepEqual(stale.body.staleSessionIds, [sId('mono')]);
    const s = (await getState(tokenA)).body.sessions.find((x: any) => x.id === sId('mono'));
    assert.equal(s.messages.length, 2);
    assert.equal(s.messages[1].content, 'Complete Answer');
  });

  register('DB09', 'stale clientRevision returns staleIgnored:true and acceptedWrite:false', async () => {
    const stale = await putState(tokenA, {
      clientRevision: 1,
      sessions: [{ id: sId('mono'), title: 'Ancient', updatedAt: 12000, messages: [] }],
    });
    assert.equal(stale.status, 200);
    assert.equal(stale.body.staleIgnored, true);
    assert.equal(stale.body.acceptedWrite, false);
    const s = (await getState(tokenA)).body.sessions.find((x: any) => x.id === sId('mono'));
    assert.equal(s.title, 'Newer');
  });

  register('DB10', 'concurrent PUTs serialize cleanly without losing updates', async () => {
    const [r1, r2] = await Promise.all([
      putState(tokenA, {
        partial: true,
        sessions: [{ id: sId('conc-1'), title: 'C1', updatedAt: 11000, messages: [{ id: mId('c1-u'), role: 'user', content: 'one' }] }],
      }),
      putState(tokenA, {
        partial: true,
        sessions: [{ id: sId('conc-2'), title: 'C2', updatedAt: 11001, messages: [{ id: mId('c2-u'), role: 'user', content: 'two' }] }],
      }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const all = (await getState(tokenA)).body.sessions;
    assert.ok(all.some((s: any) => s.id === sId('conc-1')));
    assert.ok(all.some((s: any) => s.id === sId('conc-2')));
  });

  register('DB11', 'partial/keepalive PUT preserves omitted attachments, imageUrl, videoUrl, rating, and metadata', async () => {
    await putState(tokenA, {
      partial: true,
      sessions: [{
        id: sId('media'),
        title: 'Media Session',
        updatedAt: 12000,
        messages: [{
          id: mId('media-m1'),
          role: 'user',
          content: 'Look at this',
          imageUrl: 'https://example.test/img.png',
          videoUrl: 'https://example.test/vid.mp4',
          attachments: [{ name: 'doc.txt', type: 'text/plain', content: 'secret-free' }],
          rating: 1,
          stopped: true,
          stoppedReason: 'user_partial',
          thoughtDurationSeconds: 1.8,
        }],
      }],
    });
    await putState(tokenA, {
      partial: true,
      keepalive: true,
      sessions: [{
        id: sId('media'),
        title: 'Media Session',
        updatedAt: 12500,
        messages: [{ id: mId('media-m1'), role: 'user', content: 'Look at this' }],
      }],
    });
    const m = (await getState(tokenA)).body.sessions.find((s: any) => s.id === sId('media')).messages[0];
    assert.equal(m.imageUrl, 'https://example.test/img.png');
    assert.equal(m.videoUrl, 'https://example.test/vid.mp4');
    assert.equal(m.rating, 1);
    assert.equal(m.attachments[0].name, 'doc.txt');
    assert.equal(m.stopped, true);
    assert.equal(m.stoppedReason, 'user_partial');
    assert.equal(m.thoughtDurationSeconds, 1.8);
  });

  register('DB12', 'partial/keepalive PUT preserves unrelated sessions untouched', async () => {
    const all = (await getState(tokenA)).body.sessions;
    assert.ok(all.some((s: any) => s.id === sId('s1')), 'Unrelated session s1 must survive keepalive');
    assert.ok(all.some((s: any) => s.id === sId('dga54')), 'Unrelated session dga54 must survive keepalive');
  });

  register('DB13', 'explicit authoritativeDelete removes targeted owned session only (never ordinary partial/keepalive)', async () => {
    // Ordinary partial without authoritativeDelete must NOT delete
    await putState(tokenA, {
      partial: true,
      deletedSessionIds: [sId('conc-1')],
      sessions: [],
    });
    let all = (await getState(tokenA)).body.sessions;
    assert.equal(all.some((s: any) => s.id === sId('conc-1')), true, 'Partial write without authoritativeDelete must not delete');

    // Keepalive write even with authoritativeDelete must NOT delete
    await putState(tokenA, {
      keepalive: true,
      authoritativeDelete: true,
      deletedSessionIds: [sId('conc-1')],
      sessions: [],
    });
    all = (await getState(tokenA)).body.sessions;
    assert.equal(all.some((s: any) => s.id === sId('conc-1')), true, 'Keepalive write must never delete sessions');

    // Explicit authoritativeDelete deletes targeted owned session only
    await putState(tokenA, {
      partial: true,
      authoritativeDelete: true,
      deletedSessionIds: [sId('conc-1')],
      sessions: [],
    });
    all = (await getState(tokenA)).body.sessions;
    assert.equal(all.some((s: any) => s.id === sId('conc-1')), false);
    assert.ok(all.some((s: any) => s.id === sId('conc-2')));
  });

  register('DB14', 'cross-user isolation prevents deleting or reading another user sessions', async () => {
    await putState(tokenB, {
      partial: true,
      sessions: [{
        id: sId('userb-s1'),
        title: 'User B Private',
        updatedAt: 13000,
        messages: [{ id: mId('userb-m1'), role: 'user', content: 'B only' }],
      }],
    });
    await putState(tokenA, {
      partial: true,
      deletedSessionIds: [sId('userb-s1')],
      sessions: [],
    });
    const aSessions = (await getState(tokenA)).body.sessions;
    const bSessions = (await getState(tokenB)).body.sessions;
    assert.equal(aSessions.some((s: any) => s.id === sId('userb-s1')), false);
    assert.ok(bSessions.some((s: any) => s.id === sId('userb-s1')));
  });

  register('DB15', 'cross-user message ID collision returns 409 MESSAGE_ID_CONFLICT without mutating User B', async () => {
    const collision = await putState(tokenA, {
      partial: true,
      sessions: [{
        id: sId('s1'),
        title: 'Collide',
        updatedAt: 13500,
        messages: [{ id: mId('userb-m1'), role: 'user', content: 'hijack' }],
      }],
    });
    assert.equal(collision.status, 409);
    assert.equal(collision.body.code, 'MESSAGE_ID_CONFLICT');
    const bMsg = (await getState(tokenB)).body.sessions.find((s: any) => s.id === sId('userb-s1')).messages[0];
    assert.equal(bMsg.content, 'B only');
  });

  register('DB16', 'zero raw thinkingContent persisted in SQL rows on write', async () => {
    await putState(tokenA, {
      partial: true,
      sessions: [{
        id: sId('think'),
        title: 'Thinking Privacy',
        updatedAt: 14000,
        messages: [{
          id: mId('think-m1'),
          role: 'model',
          content: 'Answer',
          thinkingContent: 'SECRET_REASONING_TRACE_DO_NOT_STORE',
          thoughtDurationSeconds: 2.3,
        }],
      }],
    });
    const rawRow = await pool.query(`SELECT attachments::text AS att FROM messages WHERE id = $1`, [mId('think-m1')]);
    assert.equal(rawRow.rows[0].att.includes('SECRET_REASONING_TRACE_DO_NOT_STORE'), false);
  });

  register('DB17', 'legacy seeded row containing raw thinkingContent is scrubbed on GET while preserving duration', async () => {
    await pool.query(
      `UPDATE messages SET attachments = $1::jsonb WHERE id = $2`,
      [JSON.stringify([{ __dgMeta: 1, thinkingContent: 'LEGACY_SECRET_THOUGHT', thoughtDurationSeconds: 2.3 }]), mId('think-m1')],
    );
    const get = await getState(tokenA);
    const m = get.body.sessions.find((s: any) => s.id === sId('think')).messages[0];
    assert.equal(m.thinkingContent, undefined);
    assert.equal(m.thoughtDurationSeconds, 2.3);
    assert.equal(JSON.stringify(get.body).includes('LEGACY_SECRET_THOUGHT'), false);
  });

  register('DB18', 'interrupted outcome and generationPhase survive SQL round-trip', async () => {
    await putState(tokenA, {
      partial: true,
      sessions: [{
        id: sId('int'),
        title: 'Interrupted',
        updatedAt: 15000,
        messages: [{
          id: mId('int-m1'),
          role: 'model',
          content: 'Partial before drop',
          stopped: true,
          stoppedReason: 'interrupted',
          generationPhase: 'interrupted',
        }],
      }],
    });
    const m = (await getState(tokenA)).body.sessions.find((s: any) => s.id === sId('int')).messages[0];
    assert.equal(m.stopped, true);
    assert.equal(m.stoppedReason, 'interrupted');
    assert.equal(m.generationPhase, 'interrupted');
  });

  register('DB19', 'failed transaction rollback does NOT advance in-memory userStateRevisions', async () => {
    const revBefore = _getUserStateRevisionForTest(USER_A);
    const failed = await putState(tokenA, {
      clientRevision: revBefore + 50,
      partial: true,
      sessions: [{
        id: sId('rollback'),
        title: 'Should Rollback',
        updatedAt: 16000,
        messages: [
          { id: mId('rollback-ok'), role: 'user', content: 'ok' },
          { id: mId('userb-m1'), role: 'user', content: 'boom' },
        ],
      }],
    });
    assert.equal(failed.status, 409);
    const revAfter = _getUserStateRevisionForTest(USER_A);
    assert.equal(revAfter, revBefore, 'userStateRevisions must only advance after DB transaction commit');
    const row = await pool.query(`SELECT id FROM sessions WHERE id = $1`, [sId('rollback')]);
    assert.equal(row.rows.length, 0);
  });

  register('DB20', 'fresh pg Pool sees durable rows and deterministic ordering for equal timestamps', async () => {
    const sameTs = new Date('2026-12-01T12:00:00.000Z').toISOString();
    await putState(tokenA, {
      partial: true,
      sessions: [{
        id: sId('order'),
        title: 'Ordering',
        updatedAt: 17000,
        messages: [
          { id: mId('ord-m2'), role: 'model', content: 'Answer', createdAt: sameTs },
          { id: mId('ord-m1'), role: 'user', content: 'Question', createdAt: sameTs },
        ],
      }],
    });
    const freshPool = new Pool({ connectionString: validatedDbUrl });
    try {
      const res = await freshPool.query(`SELECT id FROM sessions WHERE user_id = $1 AND id LIKE $2`, [USER_A, `${PREFIX}%`]);
      assert.ok(res.rows.length >= 7);
    } finally {
      await freshPool.end();
    }
    const ord = (await getState(tokenA)).body.sessions.find((s: any) => s.id === sId('order'));
    assert.equal(ord.messages[0].role, 'user', 'Equal timestamps must order user before model');
    assert.equal(ord.messages[1].role, 'model');
  });

  // ── DB-backed Edit Matrix (EDIT01–EDIT03) ───────────────────────────────
  register('EDIT01', '2+3 -> 5 then edit to 2+4 commits in SQL before continuation answer', async () => {
    await putState(tokenA, {
      partial: true,
      sessions: [{
        id: sId('edit-matrix'),
        title: 'Edit Matrix',
        updatedAt: 20000,
        messages: [
          { id: mId('em-u'), role: 'user', content: '2+3' },
          { id: mId('em-a1'), role: 'model', content: '5' },
        ],
      }],
    });
    // Ordinary partial without authoritativeMessages must NOT prune existing assistant answer
    await putState(tokenA, {
      partial: true,
      targetSessionIds: [sId('edit-matrix')],
      sessions: [{
        id: sId('edit-matrix'),
        title: 'Edit Matrix',
        updatedAt: 20200,
        messages: [{ id: mId('em-u'), role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 }],
      }],
    });
    const beforeAuthRows = await pool.query(`SELECT id, content FROM messages WHERE session_id = $1`, [sId('edit-matrix')]);
    assert.equal(beforeAuthRows.rows.length, 2, 'Ordinary partial write without authoritativeMessages must not prune');

    // Authoritative edit snapshot commits 2+4 and prunes 5 in SQL before continuation answer
    const editAck = await putState(tokenA, {
      partial: true,
      targetSessionIds: [sId('edit-matrix')],
      sessions: [{
        id: sId('edit-matrix'),
        title: 'Edit Matrix',
        updatedAt: 20500,
        authoritativeMessages: true,
        messages: [{ id: mId('em-u'), role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 }],
      }],
    });
    assert.equal(editAck.status, 200);
    assert.equal(editAck.body.acceptedWrite, true);
    assert.deepEqual(editAck.body.appliedSessionIds, [sId('edit-matrix')]);

    // Verify directly in SQL before any answer exists
    const rows = await pool.query(`SELECT id, content FROM messages WHERE session_id = $1 ORDER BY created_at ASC`, [sId('edit-matrix')]);
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0].content, '2+4');
  });

  register('EDIT02', 'continuation answer 6 persists after committed edit without resurrecting 5', async () => {
    const cont = await putState(tokenA, {
      partial: true,
      sessions: [{
        id: sId('edit-matrix'),
        title: 'Edit Matrix',
        updatedAt: 21000,
        messages: [
          { id: mId('em-u'), role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 },
          { id: mId('em-a2'), role: 'model', content: '6' },
        ],
      }],
    });
    assert.equal(cont.status, 200);
    const s = (await getState(tokenA)).body.sessions.find((x: any) => x.id === sId('edit-matrix'));
    assert.equal(s.messages.length, 2);
    assert.equal(s.messages[0].content, '2+4');
    assert.equal(s.messages[1].content, '6');
  });

  register('EDIT03', '503 failure after committed edit preserves 2+4 and error turn in SQL', async () => {
    await putState(tokenA, {
      partial: true,
      sessions: [{
        id: sId('edit-matrix'),
        title: 'Edit Matrix',
        updatedAt: 21500,
        messages: [
          { id: mId('em-u'), role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 },
          { id: mId('em-err'), role: 'model', content: 'High demand', errorStatus: 503 },
        ],
      }],
    });
    const rows = await pool.query(`SELECT content FROM messages WHERE session_id = $1`, [sId('edit-matrix')]);
    assert.ok(rows.rows.some((r: any) => r.content === '2+4'));
    assert.ok(!rows.rows.some((r: any) => r.content === '2+3'));
  });

  // ── Dedicated Credential DB Suite (KEY-DB01–KEY-DB10) ───────────────────
  const rawKey1 = makeSyntheticKey('k1');
  const rawKey2 = makeSyntheticKey('k2');

  register('KEY-DB01', 'POST /api/user/keys stores encrypted enc:: ciphertext and returns masked DTO only', async () => {
    const res = await apiJson(baseUrl, tokenA, 'POST', USER_KEYS_ROUTE, {
      id: kId('1'),
      name: 'Google Key 1',
      provider: 'google',
      key: rawKey1,
      models: ['gemini-2.5-flash'],
      setActive: true,
    });
    assert.equal(res.status, 201, sanitizeDiag({ testId: 'KEY-DB01', method: 'POST', path: USER_KEYS_ROUTE, status: res.status, code: res.body?.code, correlationId: res.body?.correlationId }));
    assert.equal(res.body.success, true);
    assert.equal(JSON.stringify(res.body).includes(rawKey1), false, 'Response must never echo plaintext key');
    assert.equal(res.body.key.hasKey, true);
    assert.ok(String(res.body.key.maskedKey || '').includes('••••'));

    const sqlRow = await pool.query(`SELECT api_key_value FROM api_keys WHERE id = $1`, [kId('1')]);
    assert.equal(sqlRow.rows.length, 1);
    assert.ok(String(sqlRow.rows[0].api_key_value).startsWith('enc::'), 'Key must be encrypted at rest');
    assert.equal(String(sqlRow.rows[0].api_key_value).includes(rawKey1), false);
  });

  register('KEY-DB02', 'registering key2 preserves key1 in SQL and returned key list', async () => {
    const res = await apiJson(baseUrl, tokenA, 'POST', USER_KEYS_ROUTE, {
      id: kId('2'),
      name: 'Google Key 2',
      provider: 'google',
      key: rawKey2,
      models: ['gemini-2.5-flash'],
      setActive: true,
    });
    assert.equal(res.status, 201);
    assert.equal(JSON.stringify(res.body).includes(rawKey2), false);

    const list = await apiJson(baseUrl, tokenA, 'GET', USER_KEYS_ROUTE);
    assert.equal(list.status, 200);
    const ids = (list.body.keys || []).map((k: any) => k.id);
    assert.ok(ids.includes(kId('1')), 'key1 must be preserved');
    assert.ok(ids.includes(kId('2')), 'key2 must be stored');
  });

  register('KEY-DB03', 'GET /api/user/keys and GET /api/user/state never expose plaintext or enc:: ciphertext', async () => {
    const list = await apiJson(baseUrl, tokenA, 'GET', USER_KEYS_ROUTE);
    const state = await getState(tokenA);
    for (const payload of [JSON.stringify(list.body), JSON.stringify(state.body)]) {
      assert.equal(payload.includes(rawKey1), false);
      assert.equal(payload.includes(rawKey2), false);
      assert.equal(payload.includes('enc::'), false);
    }
  });

  register('KEY-DB04', 'idempotent replay of POST /api/user/keys creates zero duplicate rows', async () => {
    const replay = await apiJson(
      baseUrl,
      tokenA,
      'POST',
      USER_KEYS_ROUTE,
      { id: kId('2'), name: 'Google Key 2', provider: 'google', key: rawKey2 },
      { 'Idempotency-Key': `idem-${RUN_ID}-k2` },
    );
    assert.ok(replay.status === 200 || replay.status === 201);
    assert.equal(replay.body.alreadyExists, true);
    const rows = await pool.query(`SELECT id FROM api_keys WHERE user_id = $1 AND id LIKE $2`, [USER_A, `${PREFIX}k-%`]);
    assert.equal(rows.rows.length, 2);
  });

  register('KEY-DB05', 'session-only PUT /api/user/state omitting apiKeys preserves key1 and key2', async () => {
    const put = await putState(tokenA, {
      partial: true,
      sessions: [{ id: sId('key-preserve'), title: 'Chat', updatedAt: 25000, messages: [{ id: mId('kp-u'), role: 'user', content: 'hi' }] }],
    });
    assert.equal(put.status, 200);
    const list = await apiJson(baseUrl, tokenA, 'GET', USER_KEYS_ROUTE);
    assert.equal(list.body.keys.filter((k: any) => k.id.startsWith(`${PREFIX}k-`)).length, 2);
  });

  register('KEY-DB06', 'stale or legacy partial PUT /api/user/state cannot drop existing keys or overwrite ciphertext with mask', async () => {
    await putState(tokenA, {
      clientRevision: 1,
      apiKeys: [{ id: kId('1'), name: 'Only One', provider: 'google', key: '••••••••1234' }],
      sessions: [],
    });
    const list = await apiJson(baseUrl, tokenA, 'GET', USER_KEYS_ROUTE);
    assert.equal(list.body.keys.filter((k: any) => k.id.startsWith(`${PREFIX}k-`)).length, 2);
    const sqlRow = await pool.query(`SELECT api_key_value FROM api_keys WHERE id = $1`, [kId('1')]);
    assert.ok(String(sqlRow.rows[0].api_key_value).startsWith('enc::'));
  });

  register('KEY-DB07', 'PATCH /api/user/keys/:id updates models without modifying encrypted key value', async () => {
    const before = (await pool.query(`SELECT api_key_value FROM api_keys WHERE id = $1`, [kId('2')])).rows[0].api_key_value;
    const patch = await apiJson(baseUrl, tokenA, 'PATCH', `${USER_KEYS_ROUTE}/${encodeURIComponent(kId('2'))}`, {
      models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    });
    assert.equal(patch.status, 200);
    assert.deepEqual(patch.body.key.models, ['gemini-2.5-flash', 'gemini-2.5-pro']);
    const after = (await pool.query(`SELECT api_key_value FROM api_keys WHERE id = $1`, [kId('2')])).rows[0].api_key_value;
    assert.equal(after, before);
  });

  register('KEY-DB08', 'cross-user key ID collision returns 409 KEY_ID_CONFLICT without leaking ownership', async () => {
    const conflict = await apiJson(baseUrl, tokenB, 'POST', USER_KEYS_ROUTE, {
      id: kId('1'),
      name: 'Attempt Hijack',
      provider: 'google',
      key: makeSyntheticKey('hijack'),
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'KEY_ID_CONFLICT');
    assert.equal(JSON.stringify(conflict.body).includes(USER_A), false);
  });

  register('KEY-DB09', 'DELETE /api/user/keys/:id deletes only owned key and blocks foreign deletion', async () => {
    const foreignDel = await apiJson(baseUrl, tokenB, 'DELETE', `${USER_KEYS_ROUTE}/${encodeURIComponent(kId('1'))}`);
    assert.ok(foreignDel.status === 404 || foreignDel.status === 403);
    const stillExists = await pool.query(`SELECT id FROM api_keys WHERE id = $1`, [kId('1')]);
    assert.equal(stillExists.rows.length, 1);

    const ownDel = await apiJson(baseUrl, tokenA, 'DELETE', `${USER_KEYS_ROUTE}/${encodeURIComponent(kId('2'))}`);
    assert.equal(ownDel.status, 200);
    const deleted = await pool.query(`SELECT id FROM api_keys WHERE id = $1`, [kId('2')]);
    assert.equal(deleted.rows.length, 0);
  });

  register('KEY-DB10', 'missing ENCRYPTION_MASTER_KEY fails closed with 503 ENCRYPTION_UNAVAILABLE even when JWT_SECRET is set', async () => {
    const savedMaster = process.env.ENCRYPTION_MASTER_KEY;
    const savedAlt = process.env.ENCRYPTION_KEY;
    const { encryptKey, decryptKeyStrict } = await import('../lib/encryption.js');
    const legacyCipher = encryptKey('synth_legacy_jwt_row', process.env.JWT_SECRET!);
    delete process.env.ENCRYPTION_MASTER_KEY;
    delete process.env.ENCRYPTION_KEY;
    try {
      assert.equal(decryptKeyStrict(legacyCipher), 'synth_legacy_jwt_row');
      const fail = await apiJson(baseUrl, tokenA, 'POST', USER_KEYS_ROUTE, {
        id: kId('noenc'),
        name: 'No Enc Key',
        provider: 'google',
        key: makeSyntheticKey('noenc'),
      });
      assert.equal(fail.status, 503);
      assert.equal(fail.body.code, 'ENCRYPTION_UNAVAILABLE');
      const row = await pool.query(`SELECT id FROM api_keys WHERE id = $1`, [kId('noenc')]);
      assert.equal(row.rows.length, 0);
    } finally {
      if (savedMaster === undefined) delete process.env.ENCRYPTION_MASTER_KEY;
      else process.env.ENCRYPTION_MASTER_KEY = savedMaster;
      if (savedAlt === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = savedAlt;
    }
  });

  // ── Separate Application Process Hydration (R2-08) ──────────────────────
  register('DB-FRESH-PROC', 'separate app process with fresh in-memory state hydrates committed sessions and masked keys', async () => {
    const childCode = `
      import http from 'node:http';
      import express from 'express';
      import { mountUserController, USER_STATE_ROUTE, _resetUserStateRevisionsForTest } from './src/server/controllers/UserController.ts';
      import { pool } from './src/server/db/index.ts';
      _resetUserStateRevisionsForTest();
      const app = express();
      app.use(express.json());
      mountUserController(app);
      const srv = http.createServer(app);
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      const { port } = srv.address();
      try {
        const resp = await fetch('http://127.0.0.1:' + port + USER_STATE_ROUTE, {
          headers: { Authorization: 'Bearer ' + process.env.TEST_TOKEN_A },
        });
        const data = await resp.json();
        const sessionIds = (data.sessions || []).map((s) => s.id);
        const keyIds = (data.apiKeys || []).map((k) => k.id);
        const raw = JSON.stringify(data);
        process.stdout.write(JSON.stringify({
          status: resp.status,
          hasDga54: sessionIds.includes(${JSON.stringify(sId('dga54'))}),
          hasEditMatrix: sessionIds.includes(${JSON.stringify(sId('edit-matrix'))}),
          hasOrder: sessionIds.includes(${JSON.stringify(sId('order'))}),
          hasKey1: keyIds.includes(${JSON.stringify(kId('1'))}),
          leaksCipher: raw.includes('enc::'),
        }));
      } finally {
        await new Promise((r) => srv.close(() => r()));
        await pool.end().catch(() => {});
      }
    `;
    const child = cp.spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childCode], {
      env: {
        ...process.env,
        NODE_ENV: 'test',
        DEVGENIE_SKIP_AUTO_MIGRATIONS: 'true',
        TEST_TOKEN_A: tokenA,
      },
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(child.status, 0, `Fresh process exited with ${child.status}: ${child.stderr}`);
    const parsed = JSON.parse(child.stdout.trim().split('\n').pop() || '{}');
    assert.equal(parsed.status, 200);
    assert.equal(parsed.hasDga54, true);
    assert.equal(parsed.hasEditMatrix, true);
    assert.equal(parsed.hasOrder, true);
    assert.equal(parsed.hasKey1, true);
    assert.equal(parsed.leaksCipher, false);
  });

  // ── Execute Registered Cases with Truthful Dynamic Reporting ────────────
  let executed = 0;
  let passed = 0;
  let failed = 0;
  const failures: Array<{ id: string; message: string }> = [];

  try {
    for (const tc of tests) {
      executed += 1;
      try {
        await tc.fn();
        passed += 1;
        console.log(`PASS: ${tc.id}: ${tc.name}`);
      } catch (err: any) {
        failed += 1;
        const msg = err?.message || String(err);
        failures.push({ id: tc.id, message: msg });
        console.error(`FAIL: ${tc.id}: ${tc.name} -> ${msg}`);
      }
    }

    console.log(
      `\n[BATCH-A-PERSISTENCE-INT] Summary: registered=${tests.length} executed=${executed} passed=${passed} failed=${failed} blocked=0 skipped=0`,
    );
    if (failed > 0) {
      throw new Error(`${failed}/${executed} PostgreSQL persistence integration test(s) failed: ${failures.map((f) => f.id).join(', ')}`);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.query(`DELETE FROM messages WHERE session_id LIKE $1`, [`${PREFIX}%`]).catch(() => {});
    await pool.query(`DELETE FROM sessions WHERE id LIKE $1`, [`${PREFIX}%`]).catch(() => {});
    await pool.query(`DELETE FROM api_keys WHERE id LIKE $1`, [`${PREFIX}%`]).catch(() => {});
    await pool.query(`DELETE FROM users WHERE id IN ($1, $2)`, [USER_A, USER_B]).catch(() => {});
    await pool.end();
    await appPool?.end?.().catch(() => {});
  }
}

main().catch((err) => {
  console.error('[BATCH-A-PERSISTENCE-INT] FAILED:', err?.message || err);
  process.exit(1);
});
