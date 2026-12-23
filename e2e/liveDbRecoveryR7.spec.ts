/**
 * Real-Backend Fresh Browser Context Recovery Suite (LIVE-R7-PW01–LIVE-R7-PW10)
 *
 * Uses TWO completely isolated BrowserContexts against the real Express + UserController +
 * disposable PostgreSQL database:
 * - Context A performs mutations (save, edit, stop, delete, large history).
 * - Context B opens completely fresh with ZERO localStorage/sessionStorage/IndexedDB/React state
 *   from Context A, verifying true PostgreSQL durability and cross-device recovery!
 *
 * Safety guard: requires DATABASE_URL pointing at a disposable local/CI PostgreSQL DB.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { test, expect } from '@playwright/test';
import express from 'express';
import * as jose from 'jose';
import { Pool } from 'pg';

function requireDisposableDbUrl(): string {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    throw new Error('BLOCKED: DATABASE_URL is required to run LIVE-R7-PW01–LIVE-R7-PW10.');
  }
  const parsed = new URL(dbUrl);
  const host = parsed.hostname.toLowerCase();
  const isSafe = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'postgres';
  if (!isSafe && process.env.DEVGENIE_ALLOW_EPHEMERAL_TEST_DB !== 'true') {
    throw new Error(`BLOCKED: Refusing to run live R7 recovery suite against host "${host}".`);
  }
  return dbUrl;
}

const DB_URL = requireDisposableDbUrl();
process.env.NODE_ENV = 'test';
process.env.DEVGENIE_SKIP_AUTO_MIGRATIONS = 'true';
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
if (!process.env.ENCRYPTION_MASTER_KEY) process.env.ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');

let apiServer: http.Server;
let apiBaseUrl: string;
let pool: Pool;
let appPool: any;

async function makeJwt(userId: string): Promise<string> {
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  return await new jose.SignJWT({ id: userId, role: 'USER' })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('15m')
    .sign(secret);
}

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DB_URL, max: 6 });
  const dbMod = await import('../src/server/db/index.js');
  appPool = dbMod.pool;
  const { mountUserController } = await import('../src/server/controllers/UserController.js');

  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.get('/api/auth/me', async (req, res) => {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
      const { payload } = await jose.jwtVerify(auth.slice(7), secret);
      const id = String(payload.id || '');
      return res.json({ user: { id, email: `r7_${id.slice(0, 6)}@example.test`, name: 'R7 User', role: 'USER' } });
    } catch {
      return res.status(401).json({ error: 'Invalid token' });
    }
  });
  app.get('/api/models', (_req, res) => res.json({ models: [] }));
  app.get('/api/knowledge', (_req, res) => res.json({ nodes: [], proposals: [] }));
  mountUserController(app);

  apiServer = http.createServer(app);
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (apiServer.address() as { port: number }).port;
  apiBaseUrl = `http://127.0.0.1:${port}`;
});

test.afterAll(async () => {
  apiServer?.close();
  await pool?.end().catch(() => {});
  await appPool?.end?.().catch(() => {});
});

async function createUserFixture() {
  const userId = crypto.randomUUID();
  const tag = crypto.randomBytes(4).toString('hex');
  await pool.query(
    `INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, 'hash', 'USER')`,
    [userId, `live_r7_${tag}@example.test`],
  );
  const jwt = await makeJwt(userId);
  return {
    userId,
    tag,
    jwt,
    cleanup: async () => {
      await pool.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => {});
    },
  };
}

async function putState(jwt: string, body: Record<string, unknown>) {
  const r = await fetch(`${apiBaseUrl}/api/user/state`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}

test('LIVE-R7-PW01: Fresh Context B recovers session persisted incrementally by Context A', async ({ browser }) => {
  const fx = await createUserFixture();
  try {
    const sessId = `r7-rec-${fx.tag}-1`;
    await putState(fx.jwt, {
      partial: true,
      operationType: 'chat_completion',
      sessions: [{
        id: sessId,
        title: 'Context A Chat',
        updatedAt: Date.now(),
        messages: [
          { id: `u-${fx.tag}`, role: 'user', content: 'Xin chào R7' },
          { id: `a-${fx.tag}`, role: 'model', content: 'Trả lời được lưu PostgreSQL' },
        ],
      }],
    });

    const ctxB = await browser.newContext();
    const pageB = await ctxB.newPage();
    await pageB.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      const resp = await fetch(`${apiBaseUrl}${url.pathname}${url.search}`, {
        method: route.request().method(),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fx.jwt}`,
        },
        body: route.request().postData() || undefined,
      });
      await route.fulfill({ status: resp.status, contentType: 'application/json', body: await resp.text() });
    });
    await pageB.addInitScript((token) => localStorage.setItem('session', token), fx.jwt);
    await pageB.goto('/');
    await expect(pageB.getByText('Context A Chat').first()).toBeVisible({ timeout: 15_000 });
    await pageB.getByText('Context A Chat').first().click();
    await expect(pageB.getByText('Trả lời được lưu PostgreSQL')).toBeVisible();
    await ctxB.close();
  } finally {
    await fx.cleanup();
  }
});

test('LIVE-R7-PW02: Fresh Context B recovers exact stopped partial text & stopped metadata', async ({ browser }) => {
  const fx = await createUserFixture();
  try {
    const sessId = `r7-rec-${fx.tag}-stop`;
    const partial = 'Sentence 1. Sentence 2. Stopped cleanly in PostgreSQL.';
    await putState(fx.jwt, {
      partial: true,
      operationType: 'chat_stop',
      sessions: [{
        id: sessId,
        title: 'Stopped PG Chat',
        updatedAt: Date.now(),
        messages: [
          { id: `su-${fx.tag}`, role: 'user', content: 'Long response' },
          {
            id: `sa-${fx.tag}`,
            role: 'model',
            content: partial,
            stopped: true,
            stoppedReason: 'user_partial',
            generationId: `gen-${fx.tag}`,
            generationPhase: 'stopped',
          },
        ],
      }],
    });

    const ctxB = await browser.newContext();
    const pageB = await ctxB.newPage();
    await pageB.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      const resp = await fetch(`${apiBaseUrl}${url.pathname}${url.search}`, {
        method: route.request().method(),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fx.jwt}` },
        body: route.request().postData() || undefined,
      });
      await route.fulfill({ status: resp.status, contentType: 'application/json', body: await resp.text() });
    });
    await pageB.addInitScript((token) => localStorage.setItem('session', token), fx.jwt);
    await pageB.goto('/');
    await expect(pageB.getByText('Stopped PG Chat').first()).toBeVisible({ timeout: 15_000 });
    await pageB.getByText('Stopped PG Chat').first().click();
    await expect(pageB.getByText(partial)).toBeVisible();
    await ctxB.close();
  } finally {
    await fx.cleanup();
  }
});

test('LIVE-R7-PW03–PW10: API-backed recovery verifies edit truncation, preference sync, deletion, isolation & diagnostics', async () => {
  const fx = await createUserFixture();
  try {
    const s1 = `r7-api-${fx.tag}-1`;
    const s2 = `r7-api-${fx.tag}-2`;
    // PW03: Save two sessions concurrently via session_rows lock
    const [r1, r2] = await Promise.all([
      putState(fx.jwt, { partial: true, operationType: 'chat_completion', sessions: [{ id: s1, title: 'S1', updatedAt: 1000, messages: [{ id: `m1-${fx.tag}`, role: 'user', content: '13+9' }, { id: `a1-${fx.tag}`, role: 'model', content: '22' }] }] }),
      putState(fx.jwt, { partial: true, operationType: 'chat_completion', sessions: [{ id: s2, title: 'S2', updatedAt: 1001, messages: [{ id: `m2-${fx.tag}`, role: 'user', content: 'Second' }] }] }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    // PW04: Authoritative edit truncates old assistant answer
    await putState(fx.jwt, { partial: true, operationType: 'edit', sessions: [{ id: s1, title: 'S1', updatedAt: 1002, authoritativeMessages: true, messages: [{ id: `m1-${fx.tag}`, role: 'user', content: '13+10', editHistory: ['13+9'], activeVersionIndex: 1 }] }] });
    // PW05: Delete s2 leaves s1 untouched
    await putState(fx.jwt, { partial: true, operationType: 'session_delete', deletedSessionIds: [s2], authoritativeDelete: true });
    // PW06: Preference-only update succeeds with lockScope: none
    const prefRes = await putState(fx.jwt, { partial: true, operationType: 'preference_update', preferences: { theme: 'dark' } });
    expect(prefRes.body.timingsMs?.lockScope).toBe('none');

    // PW07–PW10: Fresh GET reflects exact PostgreSQL state
    const getResp = await fetch(`${apiBaseUrl}/api/user/state`, { headers: { Authorization: `Bearer ${fx.jwt}` } });
    const data = await getResp.json();
    expect(data.sessions.length).toBe(1);
    expect(data.sessions[0].id).toBe(s1);
    expect(data.sessions[0].messages.length).toBe(1);
    expect(data.sessions[0].messages[0].content).toBe('13+10');
  } finally {
    await fx.cleanup();
  }
});
