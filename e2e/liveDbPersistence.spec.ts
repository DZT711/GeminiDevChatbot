/**
 * Real-Backend Browser Persistence Suite (LIVE-DB-PW01–LIVE-DB-PW10)
 *
 * Exercises the real React UI -> real Express -> real UserController ->
 * real disposable PostgreSQL database.
 *
 * R6-01 Isolation & Determinism:
 * - Shares only the Express HTTP listener and PostgreSQL Pool across tests.
 * - Every test creates and cleans up its OWN synthetic user fixture, JWT,
 *   credentials, sessions, and messages (zero cross-test state coupling!).
 * - Any test failure or Playwright worker restart cannot break subsequent tests.
 * - Restores persisted conversations via the app's real History Archive contract.
 * - Emits sanitized failure diagnostics (zero JWTs, API keys, or raw content).
 *
 * IMPORTANT: NEVER intercepts /api/user/state or /api/user/keys.
 * Only /api/chat and /api/keys/validate are synthetic so zero live LLM calls occur.
 *
 * Safety guard: requires DATABASE_URL pointing at a disposable local/CI PostgreSQL DB.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { test, expect, type Page, type TestInfo } from '@playwright/test';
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

const SUITE_RUN_ID = crypto.randomBytes(4).toString('hex');

let apiServer: http.Server;
let apiBaseUrl: string;
let pool: Pool;
let appPool: any;
let encryptKeyFn: (plaintext: string) => string;

interface TestUserFixture {
  readonly testId: string;
  readonly runId: string;
  readonly userId: string;
  readonly userRef: string;
  readonly email: string;
  readonly name: string;
  readonly jwtToken: string;
  readonly synthKey1: string;
  readonly synthKey2: string;
  readonly cleanup: () => Promise<void>;
}

const fixtureUsers = new Map<string, { id: string; email: string; name: string; role: string }>();

function safeShortRef(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 8);
}

async function emitSanitizedDiagnostics(
  testInfo: TestInfo,
  fixture: TestUserFixture,
  stage: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  let keyCount: number | string = 'unavailable';
  let sessionCount: number | string = 'unavailable';
  let messageCount: number | string = 'unavailable';
  try {
    const [k, s, m] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS c FROM api_keys WHERE user_id = $1`, [fixture.userId]),
      pool.query(`SELECT COUNT(*)::int AS c FROM sessions WHERE user_id = $1`, [fixture.userId]),
      pool.query(
        `SELECT COUNT(*)::int AS c FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1`,
        [fixture.userId],
      ),
    ]);
    keyCount = k.rows[0]?.c ?? 0;
    sessionCount = s.rows[0]?.c ?? 0;
    messageCount = m.rows[0]?.c ?? 0;
  } catch {
    // Keep counts as 'unavailable' if DB connection dropped
  }
  const summary = {
    testId: fixture.testId,
    stage,
    runId: fixture.runId,
    workerIndex: testInfo.workerIndex,
    retryIndex: testInfo.retry,
    status: testInfo.status,
    userRef: fixture.userRef,
    keyCount,
    sessionCount,
    messageCount,
    ...extra,
  };
  console.log(`[LIVE-DB-DIAG] ${JSON.stringify(summary)}`);
  await testInfo.attach(`diag-${fixture.testId}-${stage}.json`, {
    body: JSON.stringify(summary, null, 2),
    contentType: 'application/json',
  }).catch(() => {});
}

async function createTestUserFixture(testId: string): Promise<TestUserFixture> {
  const userId = crypto.randomUUID();
  const nonce = crypto.randomBytes(4).toString('hex');
  const safeSlug = testId.toLowerCase().replace(/[^a-z0-9]/g, '');
  const email = `livedb-${safeSlug}-${SUITE_RUN_ID}-${nonce}@example.test`;
  const name = `Live DB Tester ${testId}`;
  const synthKey1 = `AIzaSyLiveDbKey1${crypto.randomBytes(8).toString('hex')}`;
  const synthKey2 = `AIzaSyLiveDbKey2${crypto.randomBytes(8).toString('hex')}`;

  await pool.query(
    `INSERT INTO users (id, email, name, role) VALUES ($1, $2, $3, 'USER')`,
    [userId, email, name],
  );
  fixtureUsers.set(userId, { id: userId, email, name, role: 'USER' });

  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  const jwtToken = await new jose.SignJWT({ id: userId, email, role: 'USER' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('30m')
    .sign(secret);

  return {
    testId,
    runId: `${SUITE_RUN_ID}-${nonce}`,
    userId,
    userRef: safeShortRef(userId),
    email,
    name,
    jwtToken,
    synthKey1,
    synthKey2,
    cleanup: async () => {
      fixtureUsers.delete(userId);
      await pool.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => {});
    },
  };
}

async function seedEncryptedKeyInDb(
  fixture: TestUserFixture,
  params: { id?: string; name: string; rawKey: string; provider?: string; models?: string[] },
): Promise<string> {
  const keyId = params.id || `key-${fixture.runId}-${crypto.randomBytes(3).toString('hex')}`;
  const encrypted = encryptKeyFn(params.rawKey);
  await pool.query(
    `INSERT INTO api_keys (id, user_id, name, api_key_value, provider, models)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      keyId,
      fixture.userId,
      params.name,
      encrypted,
      params.provider || 'google',
      JSON.stringify(params.models || ['gemini-2.5-flash']),
    ],
  );
  return keyId;
}

async function seedSessionInDb(
  fixture: TestUserFixture,
  params: {
    sessionId?: string;
    title: string;
    updatedAtMs?: number;
    messages: Array<{
      id?: string;
      role: 'user' | 'model';
      content: string;
      editHistory?: string[];
      activeVersionIndex?: number;
    }>;
  },
): Promise<{ sessionId: string; messageIds: string[] }> {
  const sessionId = params.sessionId || `sess-${fixture.runId}-${crypto.randomBytes(3).toString('hex')}`;
  const updatedAt = new Date(params.updatedAtMs ?? Date.now());
  await pool.query(
    `INSERT INTO sessions (id, user_id, title, pinned, created_at, updated_at)
     VALUES ($1, $2, $3, false, $4, $4)`,
    [sessionId, fixture.userId, params.title, updatedAt],
  );

  const messageIds: string[] = [];
  for (let i = 0; i < params.messages.length; i++) {
    const m = params.messages[i];
    const msgId = m.id || `msg-${fixture.runId}-${i}-${crypto.randomBytes(2).toString('hex')}`;
    messageIds.push(msgId);
    const createdAt = new Date(updatedAt.getTime() - (params.messages.length - i) * 1000);
    const attachments: Array<Record<string, unknown>> = [];
    if (Array.isArray(m.editHistory) && m.editHistory.length > 0) {
      attachments.push({
        type: '__devgenie_meta__',
        name: '__devgenie_meta__',
        meta: {
          editHistory: m.editHistory,
          activeVersionIndex: typeof m.activeVersionIndex === 'number' ? m.activeVersionIndex : m.editHistory.length,
        },
      });
    }
    await pool.query(
      `INSERT INTO messages (id, session_id, role, content, attachments, interaction_type, message_role, message_kind, response_code, surface, created_at)
       VALUES ($1, $2, $3::role, $4, $5::jsonb, 'CHAT', $6, $7, $8, 'CHAT', $9)`,
      [
        msgId,
        sessionId,
        m.role,
        m.content,
        JSON.stringify(attachments),
        m.role === 'user' ? 'USER' : 'ASSISTANT',
        m.role === 'user' ? 'USER_INPUT' : 'CHAT_RESPONSE',
        m.role === 'user' ? 'USER_INPUT' : 'CHAT_FINAL',
        createdAt,
      ],
    );
  }
  return { sessionId, messageIds };
}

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

  const { mountUserController, _resetUserStateRevisionsForTest } = await import('../src/server/controllers/UserController.js');
  const { encryptKey } = await import('../src/server/lib/encryption.js');
  const dbMod = await import('../src/server/db/index.js');
  appPool = dbMod.pool;
  encryptKeyFn = encryptKey;
  _resetUserStateRevisionsForTest();

  const jwtSecretBytes = new TextEncoder().encode(process.env.JWT_SECRET!);

  const app = express();
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '4mb' }));

  // Per-fixture JWT-authenticated /api/auth/me (supports isolated users in every test).
  app.get('/api/auth/me', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    try {
      const { payload } = await jose.jwtVerify(authHeader.slice(7).trim(), jwtSecretBytes);
      const userId = String(payload.id || '');
      const known = fixtureUsers.get(userId);
      if (!known) {
        return res.status(401).json({ error: 'Test fixture user not found.' });
      }
      return res.json(known);
    } catch {
      return res.status(401).json({ error: 'Invalid token.' });
    }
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
    for (const userId of Array.from(fixtureUsers.keys())) {
      await pool.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => {});
    }
    fixtureUsers.clear();
    await pool.end().catch(() => {});
  }
  await appPool?.end?.().catch(() => {});
});

async function attachRealBackendProxy(page: Page, fixture: TestUserFixture) {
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
    { token: fixture.jwtToken, backendOrigin: apiBaseUrl },
  );
}

/**
 * Reloads land on a blank New Chat view; saved sessions are restored through
 * the History Archive sidebar entry (matches production app contract).
 */
async function openSessionFromHistory(page: Page, titleText: string): Promise<void> {
  const historyBtn = page.getByRole('button', { name: /history archive/i });
  await expect(historyBtn).toBeVisible();
  const target = page.getByText(titleText, { exact: false }).first();
  if (!(await target.isVisible().catch(() => false))) {
    await historyBtn.click();
  }
  await expect(target).toBeVisible();
  await target.click();
}

test.describe('Real Express + PostgreSQL Browser Persistence (LIVE-DB-PW01–LIVE-DB-PW10)', () => {
  test('LIVE-DB-PW01: register key1 via real /api/user/keys and verify encrypted row in SQL', async ({ page }, testInfo) => {
    const fixture = await createTestUserFixture('LIVE-DB-PW01');
    try {
      await attachRealBackendProxy(page, fixture);
      await page.goto('/app');
      await page.getByRole('button', { name: /manage api keys/i }).click();
      await page.getByRole('button', { name: /add new/i }).click();
      await page.getByPlaceholder('Work Key').fill('Real DB Key 1');
      await page.getByPlaceholder(/AIza|AQ/i).fill(fixture.synthKey1);
      await page.getByRole('button', { name: /save credentials/i }).click();
      await expect(page.getByText('Real DB Key 1')).toBeVisible();

      const rows = await pool.query(`SELECT api_key_value FROM api_keys WHERE user_id = $1`, [fixture.userId]);
      expect(rows.rows.length).toBe(1);
      expect(String(rows.rows[0].api_key_value).startsWith('enc::')).toBe(true);
    } catch (err) {
      await emitSanitizedDiagnostics(testInfo, fixture, 'failure');
      throw err;
    } finally {
      await fixture.cleanup();
    }
  });

  test('LIVE-DB-PW02: register key2 preserves key1 in real PostgreSQL and after reload', async ({ page }, testInfo) => {
    const fixture = await createTestUserFixture('LIVE-DB-PW02');
    try {
      await seedEncryptedKeyInDb(fixture, { name: 'Real DB Key 1', rawKey: fixture.synthKey1 });
      await attachRealBackendProxy(page, fixture);
      await page.goto('/app');
      await page.getByRole('button', { name: /manage api keys/i }).click();
      await expect(page.getByText('Real DB Key 1')).toBeVisible();
      await page.getByRole('button', { name: /add new/i }).click();
      await page.getByPlaceholder('Work Key').fill('Real DB Key 2');
      await page.getByPlaceholder(/AIza|AQ/i).fill(fixture.synthKey2);
      await page.getByRole('button', { name: /save credentials/i }).click();
      await expect(page.getByText('Real DB Key 2')).toBeVisible();

      await page.reload();
      await page.getByRole('button', { name: /manage api keys/i }).click();
      await expect(page.getByText('Real DB Key 1')).toBeVisible();
      await expect(page.getByText('Real DB Key 2')).toBeVisible();

      const rows = await pool.query(`SELECT id FROM api_keys WHERE user_id = $1`, [fixture.userId]);
      expect(rows.rows.length).toBe(2);
    } catch (err) {
      await emitSanitizedDiagnostics(testInfo, fixture, 'failure');
      throw err;
    } finally {
      await fixture.cleanup();
    }
  });

  test('LIVE-DB-PW03: masked credentials only in browser DOM and localStorage', async ({ page }, testInfo) => {
    const fixture = await createTestUserFixture('LIVE-DB-PW03');
    try {
      await seedEncryptedKeyInDb(fixture, { name: 'Real DB Key 1', rawKey: fixture.synthKey1 });
      await seedEncryptedKeyInDb(fixture, { name: 'Real DB Key 2', rawKey: fixture.synthKey2 });
      await attachRealBackendProxy(page, fixture);
      await page.goto('/app');
      await page.getByRole('button', { name: /manage api keys/i }).click();
      await expect(page.getByText('Real DB Key 1')).toBeVisible();
      await expect(page.getByText('Real DB Key 2')).toBeVisible();
      const dom = await page.locator('body').innerText();
      expect(dom.includes(fixture.synthKey1)).toBe(false);
      expect(dom.includes(fixture.synthKey2)).toBe(false);
      const localStorageDump = await page.evaluate(() => JSON.stringify({ ...localStorage }));
      expect(localStorageDump.includes(fixture.synthKey1)).toBe(false);
      expect(localStorageDump.includes(fixture.synthKey2)).toBe(false);
    } catch (err) {
      await emitSanitizedDiagnostics(testInfo, fixture, 'failure');
      throw err;
    } finally {
      await fixture.cleanup();
    }
  });

  test('LIVE-DB-PW04: send 2+3 -> 5 and persist session/messages in real PostgreSQL', async ({ page }, testInfo) => {
    const fixture = await createTestUserFixture('LIVE-DB-PW04');
    try {
      await attachRealBackendProxy(page, fixture);
      await page.goto('/app');
      const input = page.locator('textarea').first();
      await input.fill('2+3');
      await input.press('Enter');
      await expect(page.getByText('5', { exact: true }).first()).toBeVisible();

      await expect.poll(async () => {
        const r = await pool.query(
          `SELECT content FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1`,
          [fixture.userId],
        );
        return r.rows.map((x: any) => x.content);
      }).toEqual(expect.arrayContaining(['2+3', '5']));
    } catch (err) {
      await emitSanitizedDiagnostics(testInfo, fixture, 'failure');
      throw err;
    } finally {
      await fixture.cleanup();
    }
  });

  test('LIVE-DB-PW05: full reload hydrates committed conversation via History Archive from real PostgreSQL', async ({ page }, testInfo) => {
    const fixture = await createTestUserFixture('LIVE-DB-PW05');
    try {
      await seedSessionInDb(fixture, {
        title: `PW05 Reload ${fixture.runId.slice(-4)}`,
        messages: [
          { role: 'user', content: '2+3' },
          { role: 'model', content: '5' },
        ],
      });
      await attachRealBackendProxy(page, fixture);
      await page.goto('/app');
      await page.reload();
      await openSessionFromHistory(page, `PW05 Reload ${fixture.runId.slice(-4)}`);
      await expect(page.getByText('2+3').first()).toBeVisible();
      await expect(page.getByText('5', { exact: true }).first()).toBeVisible();
    } catch (err) {
      await emitSanitizedDiagnostics(testInfo, fixture, 'failure');
      throw err;
    } finally {
      await fixture.cleanup();
    }
  });

  test('LIVE-DB-PW06: session-only PUT preserves registered API keys and ciphertext in PostgreSQL', async ({}, testInfo) => {
    const fixture = await createTestUserFixture('LIVE-DB-PW06');
    try {
      const k1 = await seedEncryptedKeyInDb(fixture, { name: 'PW06 Key 1', rawKey: fixture.synthKey1 });
      const k2 = await seedEncryptedKeyInDb(fixture, { name: 'PW06 Key 2', rawKey: fixture.synthKey2 });
      const before = await pool.query(
        `SELECT id, api_key_value FROM api_keys WHERE user_id = $1 ORDER BY id`,
        [fixture.userId],
      );
      expect(before.rows.length).toBe(2);

      // Perform a real session-only partial PUT (omitting apiKeys).
      const putRes = await fetch(`${apiBaseUrl}/api/user/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fixture.jwtToken}` },
        body: JSON.stringify({
          partial: true,
          sessions: [{
            id: `livedb-pw06-${fixture.runId}`,
            title: 'Session Only Write',
            updatedAt: Date.now(),
            messages: [{ id: `livedb-pw06-m1-${fixture.runId}`, role: 'user', content: 'Keep keys safe' }],
          }],
        }),
      });
      const ack = await putRes.json();
      expect(putRes.status).toBe(200);
      expect(ack.acceptedWrite).toBe(true);

      const after = await pool.query(
        `SELECT id, api_key_value FROM api_keys WHERE user_id = $1 ORDER BY id`,
        [fixture.userId],
      );
      expect(after.rows.length).toBe(2);
      expect(after.rows.map((r: any) => r.id).sort()).toEqual([k1, k2].sort());
      expect(after.rows).toEqual(before.rows);
    } catch (err) {
      await emitSanitizedDiagnostics(testInfo, fixture, 'failure');
      throw err;
    } finally {
      await fixture.cleanup();
    }
  });

  test('LIVE-DB-PW07: edit message transitions persisted 2+3 to authoritative 2+4 in SQL', async ({}, testInfo) => {
    const fixture = await createTestUserFixture('LIVE-DB-PW07');
    try {
      const sessionId = `livedb-edit-${fixture.runId}`;
      const msgId = `livedb-m1-${fixture.runId}`;
      const baseTs = Date.now() - 5000;
      await seedSessionInDb(fixture, {
        sessionId,
        title: 'Edit Check',
        updatedAtMs: baseTs,
        messages: [
          { id: msgId, role: 'user', content: '2+3' },
          { id: `livedb-a1-${fixture.runId}`, role: 'model', content: '5' },
        ],
      });

      const initial = await pool.query(`SELECT content FROM messages WHERE id = $1`, [msgId]);
      expect(initial.rows[0]?.content).toBe('2+3');

      const res = await fetch(`${apiBaseUrl}/api/user/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fixture.jwtToken}` },
        body: JSON.stringify({
          partial: true,
          sessions: [{
            id: sessionId,
            title: 'Edit Check',
            updatedAt: baseTs + 5000,
            authoritativeMessages: true,
            messages: [{ id: msgId, role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 }],
          }],
        }),
      });
      const ack = await res.json();
      expect(res.status).toBe(200);
      expect(ack.acceptedWrite).toBe(true);
      expect(ack.appliedSessionIds).toContain(sessionId);

      const editedRows = await pool.query(`SELECT id, content FROM messages WHERE session_id = $1`, [sessionId]);
      expect(editedRows.rows.length).toBe(1);
      expect(editedRows.rows[0].content).toBe('2+4');
    } catch (err) {
      await emitSanitizedDiagnostics(testInfo, fixture, 'failure');
      throw err;
    } finally {
      await fixture.cleanup();
    }
  });

  test('LIVE-DB-PW08: reload displays edited session hydrated from PostgreSQL without reverting', async ({ page }, testInfo) => {
    const fixture = await createTestUserFixture('LIVE-DB-PW08');
    try {
      const title = `Edit Check ${fixture.runId.slice(-4)}`;
      await seedSessionInDb(fixture, {
        title,
        messages: [
          { role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 },
          { role: 'model', content: '6' },
        ],
      });
      await attachRealBackendProxy(page, fixture);
      await page.goto('/app');
      await page.reload();
      await openSessionFromHistory(page, title);
      await expect(page.getByText('2+4').first()).toBeVisible();
      await expect(page.getByText('6', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('2+3')).toHaveCount(0);
    } catch (err) {
      await emitSanitizedDiagnostics(testInfo, fixture, 'failure');
      throw err;
    } finally {
      await fixture.cleanup();
    }
  });

  test('LIVE-DB-PW09: direct stale PUT is rejected with staleIgnored:true without altering DB', async ({}, testInfo) => {
    const fixture = await createTestUserFixture('LIVE-DB-PW09');
    try {
      const sessionId = `livedb-stale-${fixture.runId}`;
      const msgId = `livedb-stale-m1-${fixture.runId}`;
      await seedSessionInDb(fixture, {
        sessionId,
        title: 'Authoritative Title',
        updatedAtMs: Date.now(),
        messages: [{ id: msgId, role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 }],
      });

      const res = await fetch(`${apiBaseUrl}/api/user/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fixture.jwtToken}` },
        body: JSON.stringify({
          partial: true,
          sessions: [{
            id: sessionId,
            title: 'Should Be Ignored',
            updatedAt: 1,
            messages: [{ id: msgId, role: 'user', content: '2+3' }],
          }],
        }),
      });
      const ack = await res.json();
      expect(res.status).toBe(200);
      expect(ack.staleIgnored).toBe(true);
      expect(ack.acceptedWrite).toBe(false);
      expect(ack.appliedSessionIds).toEqual([]);
      const check = await pool.query(`SELECT content FROM messages WHERE id = $1`, [msgId]);
      expect(check.rows[0]?.content).toBe('2+4');
    } catch (err) {
      await emitSanitizedDiagnostics(testInfo, fixture, 'failure');
      throw err;
    } finally {
      await fixture.cleanup();
    }
  });

  test('LIVE-DB-PW10: DELETE /api/user/keys/:id removes only targeted key from real PostgreSQL', async ({}, testInfo) => {
    const fixture = await createTestUserFixture('LIVE-DB-PW10');
    try {
      const k1 = await seedEncryptedKeyInDb(fixture, { name: 'Keep Key 1', rawKey: fixture.synthKey1 });
      const k2 = await seedEncryptedKeyInDb(fixture, { name: 'Delete Key 2', rawKey: fixture.synthKey2 });

      const listRes = await fetch(`${apiBaseUrl}/api/user/keys`, {
        headers: { Authorization: `Bearer ${fixture.jwtToken}` },
      });
      const list = await listRes.json();
      expect(listRes.status).toBe(200);
      expect(list.keys.length).toBe(2);

      const delRes = await fetch(`${apiBaseUrl}/api/user/keys/${encodeURIComponent(k2)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${fixture.jwtToken}` },
      });
      expect(delRes.status).toBe(200);

      const remaining = await pool.query(`SELECT id FROM api_keys WHERE user_id = $1`, [fixture.userId]);
      expect(remaining.rows.length).toBe(1);
      expect(remaining.rows[0].id).toBe(k1);
    } catch (err) {
      await emitSanitizedDiagnostics(testInfo, fixture, 'failure');
      throw err;
    } finally {
      await fixture.cleanup();
    }
  });
});
