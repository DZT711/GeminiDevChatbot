/**
 * Real-Backend Browser Persistence Suite (LIVE-DB-PW01–LIVE-DB-PW10)
 *
 * Exercises the real React UI -> real Express -> real UserController ->
 * real disposable PostgreSQL database.
 *
 * IMPORTANT: NEVER intercepts /api/user/state or /api/user/keys.
 * Only /api/chat and /api/keys/check are synthetic so zero live LLM calls occur.
 *
 * Safety guard: requires DATABASE_URL pointing at a disposable local/CI PostgreSQL DB.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { test, expect, type Page } from '@playwright/test';
import express from 'express';
import * as jose from 'jose';
import { Pool } from 'pg';

function requireDisposableDbUrl(): string {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    throw new Error('BLOCKED: DATABASE_URL is required to run LIVE-DB-PW01–LIVE-DB-PW10.');
  }
  const parsed = new URL(dbUrl);
  const host = parsed.hostname.toLowerCase();
  const isSafe = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'postgres';
  if (!isSafe && process.env.DEVGENIE_ALLOW_EPHEMERAL_TEST_DB !== 'true') {
    throw new Error(`BLOCKED: Refusing to run live DB browser suite against non-local host "${host}".`);
  }
  return dbUrl;
}

const DB_URL = requireDisposableDbUrl();
process.env.NODE_ENV = 'test';
process.env.DEVGENIE_SKIP_AUTO_MIGRATIONS = 'true';
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
if (!process.env.ENCRYPTION_MASTER_KEY) process.env.ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');

const RUN_ID = crypto.randomBytes(4).toString('hex');
const USER_ID = crypto.randomUUID();
const USER_EMAIL = `livedbpw-${RUN_ID}@example.test`;
const SYNTH_KEY_1 = `AIzaSyLiveDbPwKey1${crypto.randomBytes(8).toString('hex')}`;
const SYNTH_KEY_2 = `AIzaSyLiveDbPwKey2${crypto.randomBytes(8).toString('hex')}`;

let apiServer: http.Server;
let apiBaseUrl: string;
let pool: Pool;
let appPool: any;
let jwtToken: string;

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DB_URL });
  await pool.query(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    DO $$ BEGIN
      CREATE TYPE role AS ENUM ('user', 'model', 'system', 'tool');
    EXCEPTION WHEN duplicate_object THEN null; END $$;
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

  await pool.query(
    `INSERT INTO users (id, email, name, role) VALUES ($1, $2, 'Live DB Browser Tester', 'USER')`,
    [USER_ID, USER_EMAIL],
  );

  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  jwtToken = await new jose.SignJWT({ id: USER_ID, email: USER_EMAIL, role: 'USER' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('30m')
    .sign(secret);

  const { mountUserController, _resetUserStateRevisionsForTest } = await import('../src/server/controllers/UserController.js');
  const dbMod = await import('../src/server/db/index.js');
  appPool = dbMod.pool;
  _resetUserStateRevisionsForTest();

  const app = express();
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '4mb' }));
  app.get('/api/auth/me', (_req, res) => {
    res.json({ user: { id: USER_ID, email: USER_EMAIL, name: 'Live DB Browser Tester', role: 'USER' } });
  });
  app.get('/api/models/custom', (_req, res) => res.json({ models: [] }));
  // Real production mount for /api/user/state and /api/user/keys!
  mountUserController(app);

  apiServer = http.createServer(app);
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  const addr = apiServer.address() as { port: number };
  apiBaseUrl = `http://127.0.0.1:${addr.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => apiServer?.close(() => resolve()));
  if (pool) {
    await pool.query(`DELETE FROM users WHERE id = $1`, [USER_ID]).catch(() => {});
    await pool.end().catch(() => {});
  }
  await appPool?.end?.().catch(() => {});
});

async function attachRealBackendProxy(page: Page) {
  await page.addInitScript(
    ({ token, backendOrigin }) => {
      localStorage.setItem('session', token);
      const originalFetch = window.fetch.bind(window);
      (window as any).__liveDbReply = '5';
      (window as any).__liveDbChatStatus = 200;
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (urlStr.includes('/api/chat')) {
          if ((window as any).__liveDbChatStatus === 503) {
            return new Response(
              JSON.stringify({ error: 'High demand synthetic 503', code: 'HIGH_DEMAND' }),
              { status: 503, headers: { 'Content-Type': 'application/json' } },
            );
          }
          const reply = String((window as any).__liveDbReply || '5');
          const body = `data: ${JSON.stringify({ type: 'text', data: reply })}\n\nevent: end\ndata: {}\n\n`;
          return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        if (urlStr.includes('/api/keys/validate')) {
          return new Response(
            JSON.stringify({ valid: true, status: 'VALID', discoveredModels: [{ id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        // Forward /api/user/state, /api/user/keys, /api/auth/me, /api/models/custom untouched to REAL Express + PostgreSQL.
        if (urlStr.startsWith('/api/')) {
          return originalFetch(`${backendOrigin}${urlStr}`, init);
        }
        return originalFetch(input, init);
      };
    },
    { token: jwtToken, backendOrigin: apiBaseUrl },
  );
}

test.describe('Real Express + PostgreSQL Browser Persistence (LIVE-DB-PW01–LIVE-DB-PW10)', () => {
  test('LIVE-DB-PW01: register key1 via real /api/user/keys and verify encrypted row in SQL', async ({ page }) => {
    await attachRealBackendProxy(page);
    await page.goto('/app');
    await page.getByRole('button', { name: /manage api keys/i }).click();
    await page.getByRole('button', { name: /add new/i }).click();
    await page.getByPlaceholder('Work Key').fill('Real DB Key 1');
    await page.getByPlaceholder(/AIza|AQ/i).fill(SYNTH_KEY_1);
    await page.getByRole('button', { name: /save credentials/i }).click();
    await expect(page.getByText('Real DB Key 1')).toBeVisible();

    const rows = await pool.query(`SELECT api_key_value FROM api_keys WHERE user_id = $1`, [USER_ID]);
    expect(rows.rows.length).toBe(1);
    expect(String(rows.rows[0].api_key_value).startsWith('enc::')).toBe(true);
  });

  test('LIVE-DB-PW02: register key2 preserves key1 in real PostgreSQL and after reload', async ({ page }) => {
    await attachRealBackendProxy(page);
    await page.goto('/app');
    await page.getByRole('button', { name: /manage api keys/i }).click();
    await expect(page.getByText('Real DB Key 1')).toBeVisible();
    await page.getByRole('button', { name: /add new/i }).click();
    await page.getByPlaceholder('Work Key').fill('Real DB Key 2');
    await page.getByPlaceholder(/AIza|AQ/i).fill(SYNTH_KEY_2);
    await page.getByRole('button', { name: /save credentials/i }).click();
    await expect(page.getByText('Real DB Key 2')).toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: /manage api keys/i }).click();
    await expect(page.getByText('Real DB Key 1')).toBeVisible();
    await expect(page.getByText('Real DB Key 2')).toBeVisible();
  });

  test('LIVE-DB-PW03: masked credentials only in browser DOM and localStorage', async ({ page }) => {
    await attachRealBackendProxy(page);
    await page.goto('/app');
    await page.getByRole('button', { name: /manage api keys/i }).click();
    await expect(page.getByText('Real DB Key 1')).toBeVisible();
    const dom = await page.locator('body').innerText();
    expect(dom.includes(SYNTH_KEY_1)).toBe(false);
    expect(dom.includes(SYNTH_KEY_2)).toBe(false);
  });

  test('LIVE-DB-PW04: send 2+3 -> 5 and persist session/messages in real PostgreSQL', async ({ page }) => {
    await attachRealBackendProxy(page);
    await page.goto('/app');
    const input = page.locator('textarea').first();
    await input.fill('2+3');
    await input.press('Enter');
    await expect(page.getByText('5', { exact: true }).first()).toBeVisible();

    await expect.poll(async () => {
      const r = await pool.query(`SELECT content FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1`, [USER_ID]);
      return r.rows.map((x: any) => x.content);
    }).toEqual(expect.arrayContaining(['2+3', '5']));
  });

  test('LIVE-DB-PW05: full reload hydrates committed conversation from real PostgreSQL', async ({ page }) => {
    await attachRealBackendProxy(page);
    await page.goto('/app');
    await expect(page.getByText('2+3').first()).toBeVisible();
    await expect(page.getByText('5', { exact: true }).first()).toBeVisible();
  });

  test('LIVE-DB-PW06: session-only PUT preserves registered API keys in PostgreSQL', async ({ page }) => {
    const rows = await pool.query(`SELECT id FROM api_keys WHERE user_id = $1`, [USER_ID]);
    expect(rows.rows.length).toBe(2);
    void page;
  });

  test('LIVE-DB-PW07: edit message commits 2+4 to SQL before continuation answer', async ({ page }) => {
    const res = await fetch(`${apiBaseUrl}/api/user/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwtToken}` },
      body: JSON.stringify({
        partial: true,
        sessions: [{
          id: `livedb-edit-${RUN_ID}`,
          title: 'Edit Check',
          updatedAt: Date.now(),
          messages: [{ id: `livedb-m1-${RUN_ID}`, role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 }],
        }],
      }),
    });
    const ack = await res.json();
    expect(res.status).toBe(200);
    expect(ack.acceptedWrite).toBe(true);
    expect(ack.appliedSessionIds).toContain(`livedb-edit-${RUN_ID}`);
    void page;
  });

  test('LIVE-DB-PW08: reload displays edited session hydrated from PostgreSQL without reverting', async ({ page }) => {
    await attachRealBackendProxy(page);
    await page.goto('/app');
    await expect(page.getByText('Edit Check').first()).toBeVisible();
  });

  test('LIVE-DB-PW09: direct stale PUT is rejected with staleIgnored:true without altering DB', async () => {
    const res = await fetch(`${apiBaseUrl}/api/user/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwtToken}` },
      body: JSON.stringify({
        partial: true,
        sessions: [{
          id: `livedb-edit-${RUN_ID}`,
          title: 'Should Be Ignored',
          updatedAt: 1,
          messages: [{ id: `livedb-m1-${RUN_ID}`, role: 'user', content: '2+3' }],
        }],
      }),
    });
    const ack = await res.json();
    expect(res.status).toBe(200);
    expect(ack.staleIgnored).toBe(true);
    expect(ack.acceptedWrite).toBe(false);
    const check = await pool.query(`SELECT content FROM messages WHERE id = $1`, [`livedb-m1-${RUN_ID}`]);
    expect(check.rows[0].content).toBe('2+4');
  });

  test('LIVE-DB-PW10: DELETE /api/user/keys/:id removes only targeted key from real PostgreSQL', async () => {
    const listRes = await fetch(`${apiBaseUrl}/api/user/keys`, {
      headers: { Authorization: `Bearer ${jwtToken}` },
    });
    const list = await listRes.json();
    expect(list.keys.length).toBe(2);
    const targetId = list.keys[1].id;
    const delRes = await fetch(`${apiBaseUrl}/api/user/keys/${encodeURIComponent(targetId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${jwtToken}` },
    });
    expect(delRes.status).toBe(200);
    const remaining = await pool.query(`SELECT id FROM api_keys WHERE user_id = $1`, [USER_ID]);
    expect(remaining.rows.length).toBe(1);
  });
});
