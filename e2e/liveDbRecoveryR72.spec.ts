/**
 * Supplemental Real-Backend Browser Recovery Suite (LIVE-R72-PW01–LIVE-R72-PW08)
 *
 * Exercises real user-visible UI flows against real Express + UserController +
 * ConversationMessageService + disposable PostgreSQL + `/app` + History Archive +
 * fresh BrowserContext B (inheriting ONLY the auth JWT, zero caches/recovery state).
 *
 * Uses the shared typed SSE fixture helper (`e2e/helpers/controlledChatStream.ts`)
 * so fixtures stay strictly locked to the production SSE contract (no unsupported event drift).
 *
 * Safety guard: requires `DATABASE_URL` pointing at a disposable local/CI PostgreSQL DB
 * inside `test.beforeAll` so Playwright `--list` discovers all 8 tests while execution
 * fails closed when no disposable database is configured.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { type Browser, type Page } from '@playwright/test';
import express from 'express';
import * as jose from 'jose';
import { Pool } from 'pg';
import { test, expect, requireDisposableDbUrl } from './fixtures/liveDbWorkerFixture';
import {
  SUPPORTED_CHAT_SSE_EVENT_TYPES,
  installControlledChatFetchInBrowser,
} from './helpers/controlledChatStream';
import {
  createLiveDbDiagTracker,
  runSafeCleanup,
  type LiveDbDiagContext,
} from './helpers/liveDbDiagnostics';

process.env.NODE_ENV = 'test';
process.env.DEVGENIE_SKIP_AUTO_MIGRATIONS = 'true';
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
if (!process.env.ENCRYPTION_MASTER_KEY) process.env.ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');

let apiServer: http.Server;
let apiBaseUrl: string;
let pool: Pool;
let encryptKeyFn: (plaintext: string) => string;

const fixtureUsers = new Map<string, { id: string; email: string; name: string; role: string }>();

async function makeJwt(userId: string, email: string): Promise<string> {
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  return await new jose.SignJWT({ id: userId, email, role: 'USER' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('30m')
    .sign(secret);
}

test.beforeAll(async () => {
  const dbUrl = requireDisposableDbUrl('LIVE-R72-PW01–LIVE-R72-PW08');
  pool = new Pool({ connectionString: dbUrl, max: 6 });
  const encMod = await import('../src/server/lib/encryption.js');
  encryptKeyFn = encMod.encryptKey;
  const { mountUserController } = await import('../src/server/controllers/UserController.js');

  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.get('/api/auth/me', async (req, res) => {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
      const { payload } = await jose.jwtVerify(auth.slice(7), secret);
      const id = String(payload.id || '');
      const u = fixtureUsers.get(id);
      if (!u) return res.status(401).json({ error: 'Unknown user' });
      return res.json({ id: u.id, email: u.email, name: u.name, role: u.role });
    } catch {
      return res.status(401).json({ error: 'Invalid token' });
    }
  });
  app.get('/api/models/info', (_req, res) =>
    res.json([
      {
        id: 'gemini-3.1-flash-lite',
        name: 'Gemini 3.1 Flash Lite',
        provider: 'google',
        contextLength: 1000000,
        pricing: { prompt: '0', completion: '0' },
      },
    ]),
  );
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
  // R7.4-01: Shared app singleton pool is torn down once at worker scope by appPoolLifecycle.
});

interface Fixture {
  userId: string;
  tag: string;
  email: string;
  jwt: string;
  keyId: string;
  rawKeySecret: string;
  cleanup: () => Promise<void>;
}

async function createUserFixture(label: string): Promise<Fixture> {
  const userId = crypto.randomUUID();
  const tag = crypto.randomBytes(4).toString('hex');
  const email = `live-r72-${label}-${tag}@example.test`;
  const name = `R72 Live ${label}`;
  await pool.query(
    `INSERT INTO users (id, email, name, role) VALUES ($1, $2, $3, 'USER')`,
    [userId, email, name],
  );
  fixtureUsers.set(userId, { id: userId, email, name, role: 'USER' });

  const keyId = `key-r72-${tag}`;
  const rawKeySecret = `AIzaSyLiveR72Synth${crypto.randomBytes(8).toString('hex')}`;
  const encrypted = encryptKeyFn(rawKeySecret);
  await pool.query(
    `INSERT INTO api_keys (id, user_id, name, api_key_value, provider, models)
     VALUES ($1, $2, $3, $4, 'google', $5::jsonb)`,
    [keyId, userId, 'Synth Key', encrypted, JSON.stringify(['gemini-3.1-flash-lite'])],
  );
  await pool.query(
    `INSERT INTO user_preferences (user_id, active_key_id, current_model, theme)
     VALUES ($1, $2, 'gemini-3.1-flash-lite', 'dark')
     ON CONFLICT (user_id) DO UPDATE SET active_key_id = excluded.active_key_id, current_model = excluded.current_model`,
    [userId, keyId],
  );

  const jwt = await makeJwt(userId, email);
  return {
    userId,
    tag,
    email,
    jwt,
    keyId,
    rawKeySecret,
    cleanup: async () => {
      fixtureUsers.delete(userId);
      await pool.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => {});
    },
  };
}

interface StatePutObservation {
  method: string;
  path: string;
  bodyText: string;
  body: Record<string, unknown> | null;
  status: number;
}

interface AttachOpts {
  failOnce?: { active: boolean };
  failPredicate?: (body: Record<string, unknown> | null) => boolean;
  dropAckAfterCommitOnce?: { active: boolean };
  dropAckPredicate?: (body: Record<string, unknown> | null) => boolean;
  onStatePut?: (obs: StatePutObservation) => void;
  diag?: LiveDbDiagContext;
}

async function attachRealBackend(page: Page, jwt: string, opts: AttachOpts = {}) {
  await page.addInitScript(installControlledChatFetchInBrowser, {
    token: jwt,
    supportedEvents: [...SUPPORTED_CHAT_SSE_EVENT_TYPES],
    globalPrefix: '__liveR72',
  });

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const rawBody = req.postData() || '';
    let parsedBody: Record<string, unknown> | null = null;
    if (rawBody) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody = null;
      }
    }

    const reqStarted = Date.now();
    if (
      opts.failOnce?.active &&
      url.pathname === '/api/user/state' &&
      req.method() === 'PUT' &&
      (opts.failPredicate ? opts.failPredicate(parsedBody) : true)
    ) {
      opts.failOnce.active = false;
      const stubBody = JSON.stringify({ error: 'Simulated prerequisite failure', code: 'DB_TIMEOUT' });
      opts.diag?.recordStatePut(rawBody, parsedBody, 503, stubBody, Date.now() - reqStarted);
      opts.onStatePut?.({ method: req.method(), path: url.pathname, bodyText: rawBody, body: parsedBody, status: 503 });
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: stubBody,
      });
    }

    const headers: Record<string, string> = {};
    const auth = req.headers()['authorization'];
    if (auth) headers['Authorization'] = auth;
    const contentType = req.headers()['content-type'];
    if (contentType) headers['Content-Type'] = contentType;
    const resp = await fetch(`${apiBaseUrl}${url.pathname}${url.search}`, {
      method: req.method(),
      headers,
      body: rawBody || undefined,
    });
    const text = await resp.text();
    const elapsedMs = Date.now() - reqStarted;
    if (url.pathname === '/api/auth/me' && req.method() === 'GET') {
      opts.diag?.recordAuthResponse(resp.status, elapsedMs);
    } else if (url.pathname === '/api/user/state' && req.method() === 'GET') {
      opts.diag?.recordHydrationResponse(resp.status, text, elapsedMs);
    } else if (url.pathname === '/api/user/state' && req.method() === 'PUT') {
      opts.diag?.recordStatePut(rawBody, parsedBody, resp.status, text, elapsedMs);
      opts.onStatePut?.({
        method: req.method(),
        path: url.pathname,
        bodyText: rawBody,
        body: parsedBody,
        status: resp.status,
      });
    }

    // LIVE-R72-PW04: let the REAL PostgreSQL transaction commit first, then abort/drop HTTP ack!
    if (
      opts.dropAckAfterCommitOnce?.active &&
      url.pathname === '/api/user/state' &&
      req.method() === 'PUT' &&
      resp.status >= 200 &&
      resp.status < 300 &&
      (opts.dropAckPredicate ? opts.dropAckPredicate(parsedBody) : true)
    ) {
      opts.dropAckAfterCommitOnce.active = false;
      return route.abort('connectionreset');
    }

    await route.fulfill({
      status: resp.status,
      contentType: resp.headers.get('content-type') || 'application/json',
      body: text,
    });
  });
}

async function gotoHydratedApp(page: Page, diag?: LiveDbDiagContext) {
  diag?.setStage('navigate_and_hydrate');
  const authOk = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/auth/me' && r.request().method() === 'GET' && r.status() === 200,
    { timeout: 15_000 },
  );
  const stateOk = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/user/state' && r.request().method() === 'GET' && r.status() === 200,
    { timeout: 15_000 },
  );
  await page.goto('/app');
  await Promise.all([authOk, stateOk]);
  diag?.setStage('hydrated');
}

async function openHistorySession(page: Page, titleSnippet: string) {
  const historyBtn = page.getByRole('button', { name: /history archive/i });
  await expect(historyBtn).toBeVisible({ timeout: 15_000 });
  if ((await historyBtn.getAttribute('aria-expanded')) !== 'true') {
    await historyBtn.click();
  }
  await expect(historyBtn).toHaveAttribute('aria-expanded', 'true');
  const drawer = page.locator('#sidebar-history-archive');
  await expect(drawer).toBeVisible({ timeout: 10_000 });
  const target = drawer.getByText(titleSnippet, { exact: false }).first();
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible({ timeout: 10_000 });
  await target.click();
}

async function openFreshContextB(browser: Browser, jwt: string, diag?: LiveDbDiagContext) {
  const ctxB = await browser.newContext();
  const pageB = await ctxB.newPage();
  await attachRealBackend(pageB, jwt, { diag });
  await gotoHydratedApp(pageB, diag);
  return { ctxB, pageB };
}

async function sendPrompt(page: Page, text: string) {
  const composer = page.locator('textarea').first();
  await expect(composer).toBeVisible({ timeout: 15_000 });
  await composer.fill(text);
  await page.keyboard.press('Enter');
}

test('LIVE-R72-PW01: Real UI edit 13+9 -> 13+10 persists editHistory, single continuation, and recovers in Context B', async ({ browser, appPoolLifecycle }, testInfo) => {
  const fx = await createUserFixture('pw01');
  const diag = createLiveDbDiagTracker({
    testId: 'LIVE-R72-PW01',
    workerIndex: testInfo.workerIndex,
    userId: fx.userId,
    hasActiveKey: true,
    poolMetaProvider: () => appPoolLifecycle.getDiagMeta(),
  });
  const ctxA = await browser.newContext();
  let activePage: Page | null = null;
  try {
    const pageA = await ctxA.newPage();
    activePage = pageA;
    await attachRealBackend(pageA, fx.jwt, { diag });
    await gotoHydratedApp(pageA, diag);

    diag.setStage('send_initial_prompt');
    await sendPrompt(pageA, '13+9');
    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 1, null, { timeout: 10_000 });
    diag.setStage('emit_initial_complete');
    await pageA.evaluate(() => {
      (window as any).__liveR72Emit(0, 'text', '22');
      (window as any).__liveR72Close(0, true);
    });
    await expect(pageA.getByText('22', { exact: true }).first()).toBeVisible({ timeout: 10_000 });

    diag.setStage('poll_initial_sql');
    await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT m.role, m.content FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 ORDER BY m.created_at, CASE m.role WHEN 'user' THEN 0 ELSE 1 END, m.id`,
          [fx.userId],
        );
        return res.rows.map((r) => `${r.role}:${r.content}`);
      }, { timeout: 10_000 })
      .toEqual(['user:13+9', 'model:22']);
    diag.setStage('edit_prompt');

    await pageA.getByRole('button', { name: 'Edit message' }).first().click();
    const editArea = pageA.locator('textarea').first();
    await editArea.fill('13+10');
    await pageA.getByRole('button', { name: 'Send', exact: true }).click();

    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 2, null, { timeout: 10_000 });
    await pageA.evaluate(() => {
      (window as any).__liveR72Emit(1, 'text', '23');
      (window as any).__liveR72Close(1, true);
    });
    await expect(pageA.getByText('13+10').first()).toBeVisible({ timeout: 10_000 });
    await expect(pageA.getByText('23', { exact: true }).first()).toBeVisible({ timeout: 10_000 });
    await expect(pageA.getByTestId('message-history-btn')).toBeVisible({ timeout: 10_000 });

    await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT m.role, m.content, m.attachments FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 ORDER BY m.created_at, CASE m.role WHEN 'user' THEN 0 ELSE 1 END, m.id`,
          [fx.userId],
        );
        const userRow = res.rows.find((r) => r.role === 'user');
        const meta = Array.isArray(userRow?.attachments)
          ? userRow.attachments.find((a: any) => a?.__dgMeta === 1)
          : null;
        return {
          rows: res.rows.map((r) => `${r.role}:${r.content}`),
          hasEditHistory: Array.isArray(meta?.editHistory) && meta.editHistory.length >= 1,
        };
      }, { timeout: 10_000 })
      .toEqual({ rows: ['user:13+10', 'model:23'], hasEditHistory: true });

    const { ctxB, pageB } = await openFreshContextB(browser, fx.jwt);
    await openHistorySession(pageB, '13+9');
    await expect(pageB.getByText('13+10').first()).toBeVisible({ timeout: 10_000 });
    await expect(pageB.getByText('23', { exact: true }).first()).toBeVisible({ timeout: 10_000 });
    await expect(pageB.getByText('22', { exact: true })).toHaveCount(0);
    await expect(pageB.getByTestId('message-history-btn')).toBeVisible({ timeout: 10_000 });
    await ctxB.close();
  } catch (err) {
    await diag.emitOnFailure({
      error: err,
      pool,
      userId: fx.userId,
      page: activePage,
      globalPrefix: '__liveR72',
    });
    throw err;
  } finally {
    await ctxA.close();
    await fx.cleanup();
  }
});

test('LIVE-R72-PW02: Real UI Regenerate replaces answer without duplicating prompt and recovers in Context B', async ({ browser }) => {
  const fx = await createUserFixture('pw02');
  const ctxA = await browser.newContext();
  try {
    const pageA = await ctxA.newPage();
    await attachRealBackend(pageA, fx.jwt);
    await pageA.goto('/app');

    await sendPrompt(pageA, 'UNIQUE_REGEN_PROMPT_R72');
    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 1, null, { timeout: 10_000 });
    await pageA.evaluate(() => {
      (window as any).__liveR72Emit(0, 'text', 'INITIAL_ANSWER_V1');
      (window as any).__liveR72Close(0, true);
    });
    await expect(pageA.getByText('INITIAL_ANSWER_V1')).toBeVisible({ timeout: 10_000 });

    await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT m.content FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 AND m.role = 'model'`,
          [fx.userId],
        );
        return res.rows.map((r) => r.content);
      }, { timeout: 10_000 })
      .toEqual(['INITIAL_ANSWER_V1']);

    await pageA.getByTestId('message-regenerate-btn').first().click();
    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 2, null, { timeout: 10_000 });
    await pageA.evaluate(() => {
      (window as any).__liveR72Emit(1, 'text', 'REGENERATED_ANSWER_V2');
      (window as any).__liveR72Close(1, true);
    });
    await expect(pageA.getByText('REGENERATED_ANSWER_V2')).toBeVisible({ timeout: 10_000 });
    await expect(pageA.getByText('UNIQUE_REGEN_PROMPT_R72')).toHaveCount(1);

    await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT m.role, m.content FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 ORDER BY m.created_at, CASE m.role WHEN 'user' THEN 0 ELSE 1 END, m.id`,
          [fx.userId],
        );
        return res.rows.map((r) => `${r.role}:${r.content}`);
      }, { timeout: 10_000 })
      .toEqual(['user:UNIQUE_REGEN_PROMPT_R72', 'model:REGENERATED_ANSWER_V2']);

    const { ctxB, pageB } = await openFreshContextB(browser, fx.jwt);
    await openHistorySession(pageB, 'UNIQUE_REGEN_PROMPT_R72');
    await expect(pageB.getByText('REGENERATED_ANSWER_V2')).toBeVisible({ timeout: 10_000 });
    await expect(pageB.getByText('INITIAL_ANSWER_V1')).toHaveCount(0);
    await expect(pageB.getByText('UNIQUE_REGEN_PROMPT_R72')).toHaveCount(1);
    await ctxB.close();
  } finally {
    await ctxA.close();
    await fx.cleanup();
  }
});

test('LIVE-R72-PW03: Failed regenerate prerequisite persistence preserves previous answer with single error and zero extra LLM calls', async ({ browser }) => {
  const fx = await createUserFixture('pw03');
  const ctxA = await browser.newContext();
  try {
    const failOnce = { active: false };
    const pageA = await ctxA.newPage();
    await attachRealBackend(pageA, fx.jwt, {
      failOnce,
      failPredicate: (body) => body?.operationType === 'regenerate',
    });
    await pageA.goto('/app');

    await sendPrompt(pageA, 'KEEP_ME_SAFE_PROMPT');
    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 1, null, { timeout: 10_000 });
    await pageA.evaluate(() => {
      (window as any).__liveR72Emit(0, 'text', 'STABLE_ORIGINAL_ANSWER');
      (window as any).__liveR72Close(0, true);
    });
    await expect(pageA.getByText('STABLE_ORIGINAL_ANSWER')).toBeVisible({ timeout: 10_000 });

    await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT COUNT(*)::int AS c FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 AND m.content = 'STABLE_ORIGINAL_ANSWER'`,
          [fx.userId],
        );
        return res.rows[0]?.c ?? 0;
      }, { timeout: 10_000 })
      .toBe(1);

    failOnce.active = true;
    await pageA.getByTestId('message-regenerate-btn').first().click();

    await expect(pageA.getByText(/Regeneration could not start/i)).toHaveCount(1, { timeout: 10_000 });
    await expect(pageA.getByText('STABLE_ORIGINAL_ANSWER')).toBeVisible();
    // No unintended extra /api/chat provider invocation
    expect(await pageA.evaluate(() => (window as any).__liveR72StreamCount())).toBe(1);

    const dbRows = (
      await pool.query(
        `SELECT m.role, m.content FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 ORDER BY m.created_at, CASE m.role WHEN 'user' THEN 0 ELSE 1 END, m.id`,
        [fx.userId],
      )
    ).rows;
    expect(dbRows.map((r) => `${r.role}:${r.content}`)).toEqual([
      'user:KEEP_ME_SAFE_PROMPT',
      'model:STABLE_ORIGINAL_ANSWER',
    ]);
  } finally {
    await ctxA.close();
    await fx.cleanup();
  }
});

test('LIVE-R72-PW04: Lost HTTP acknowledgement after real PG commit causes zero duplicates and recovers in Context B', async ({ browser }) => {
  const fx = await createUserFixture('pw04');
  const ctxA = await browser.newContext();
  try {
    const dropAck = { active: false };
    const pageA = await ctxA.newPage();
    await attachRealBackend(pageA, fx.jwt, {
      dropAckAfterCommitOnce: dropAck,
      dropAckPredicate: (body) => body?.operationType === 'chat_completion',
    });
    await pageA.goto('/app');

    dropAck.active = true;
    await sendPrompt(pageA, 'LOST_ACK_PROMPT_R72');
    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 1, null, { timeout: 10_000 });
    await pageA.evaluate(() => {
      (window as any).__liveR72Emit(0, 'text', 'COMMITTED_DESPITE_DROPPED_ACK');
      (window as any).__liveR72Close(0, true);
    });
    await expect(pageA.getByText('COMMITTED_DESPITE_DROPPED_ACK')).toBeVisible({ timeout: 10_000 });

    // Confirm real commit landed and HTTP ack drop actually triggered
    await expect.poll(() => dropAck.active, { timeout: 10_000 }).toBe(false);
    // Zero duplicate provider invocations
    expect(await pageA.evaluate(() => (window as any).__liveR72StreamCount())).toBe(1);

    await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT m.role, m.content FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 ORDER BY m.created_at, CASE m.role WHEN 'user' THEN 0 ELSE 1 END, m.id`,
          [fx.userId],
        );
        return res.rows.map((r) => `${r.role}:${r.content}`);
      }, { timeout: 10_000 })
      .toEqual(['user:LOST_ACK_PROMPT_R72', 'model:COMMITTED_DESPITE_DROPPED_ACK']);

    const { ctxB, pageB } = await openFreshContextB(browser, fx.jwt);
    await openHistorySession(pageB, 'LOST_ACK_PROMPT_R72');
    await expect(pageB.getByText('COMMITTED_DESPITE_DROPPED_ACK')).toBeVisible({ timeout: 10_000 });
    await expect(pageB.getByText('COMMITTED_DESPITE_DROPPED_ACK')).toHaveCount(1);
    await ctxB.close();
  } finally {
    await ctxA.close();
    await fx.cleanup();
  }
});

test('LIVE-R72-PW05: Concurrent streaming conversations A and B remain isolated in UI, SQL, History Archive, and Context B', async ({ browser, appPoolLifecycle }, testInfo) => {
  const fx = await createUserFixture('pw05');
  const diag = createLiveDbDiagTracker({
    testId: 'LIVE-R72-PW05',
    workerIndex: testInfo.workerIndex,
    userId: fx.userId,
    hasActiveKey: true,
    poolMetaProvider: () => appPoolLifecycle.getDiagMeta(),
  });
  const ctxA = await browser.newContext();
  let pageA: Page | null = null;
  let ctxB: Awaited<ReturnType<Browser['newContext']>> | null = null;
  let activePage: Page | null = null;
  let primaryError: unknown = null;
  try {
    pageA = await ctxA.newPage();
    activePage = pageA;
    await attachRealBackend(pageA, fx.jwt, { diag });
    await gotoHydratedApp(pageA, diag);

    diag.setStage('send_conv_a');
    await sendPrompt(pageA, 'CONV_A_TITLE');
    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 1, null, { timeout: 10_000 });
    diag.setStage('emit_and_hold_conv_a');
    await pageA.evaluate(() => {
      (window as any).__liveR72Emit(0, 'text', 'PARTIAL_ALPHA_A ');
      (window as any).__liveR72Hold(0);
    });
    await expect(pageA.getByText('PARTIAL_ALPHA_A')).toBeVisible({ timeout: 10_000 });

    // Switch to a brand new conversation B via real UI while stream A is held open
    diag.setStage('switch_to_new_conv_b');
    await pageA.getByRole('heading', { name: 'DevGenie AI' }).click();
    await expect(pageA.getByText('PARTIAL_ALPHA_A')).toHaveCount(0);

    diag.setStage('send_conv_b');
    await sendPrompt(pageA, 'CONV_B_TITLE');
    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 2, null, { timeout: 10_000 });
    diag.setStage('complete_conv_b');
    await pageA.evaluate(() => {
      (window as any).__liveR72Emit(1, 'text', 'COMPLETE_BETA_B');
      (window as any).__liveR72Close(1, true);
    });
    await expect(pageA.getByText('COMPLETE_BETA_B')).toBeVisible({ timeout: 10_000 });

    // Now release and finish stream A in the background
    diag.setStage('release_and_complete_conv_a');
    await pageA.evaluate(() => {
      (window as any).__liveR72Release(0);
      (window as any).__liveR72Emit(0, 'text', 'DONE_ALPHA_A');
      (window as any).__liveR72Close(0, true);
    });
    await expect(pageA.getByText('DONE_ALPHA_A')).toHaveCount(0);
    await expect(pageA.getByText('COMPLETE_BETA_B')).toBeVisible();

    diag.setStage('poll_sql_both_model_rows');
    await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT s.title, m.content FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 AND m.role = 'model'`,
          [fx.userId],
        );
        return res.rows.length;
      }, { timeout: 10_000 })
      .toBe(2);

    diag.setStage('open_context_b');
    const openedB = await openFreshContextB(browser, fx.jwt, diag);
    ctxB = openedB.ctxB;
    activePage = openedB.pageB;

    diag.setStage('verify_conv_b_history');
    await openHistorySession(openedB.pageB, 'CONV_B_TITLE');
    await expect(openedB.pageB.getByText('COMPLETE_BETA_B')).toBeVisible({ timeout: 10_000 });
    await expect(openedB.pageB.getByText('PARTIAL_ALPHA_A')).toHaveCount(0);

    diag.setStage('verify_conv_a_history');
    await openHistorySession(openedB.pageB, 'CONV_A_TITLE');
    await expect(openedB.pageB.getByText('PARTIAL_ALPHA_A DONE_ALPHA_A')).toBeVisible({ timeout: 10_000 });
    await expect(openedB.pageB.getByText('COMPLETE_BETA_B')).toHaveCount(0);
  } catch (err) {
    primaryError = err;
    await diag.emitOnFailure({
      error: primaryError,
      pool,
      userId: fx.userId,
      page: activePage,
      globalPrefix: '__liveR72',
    });
    throw err;
  } finally {
    const cleanupRes = await runSafeCleanup(
      primaryError,
      [
        async () => {
          if (pageA && !pageA.isClosed()) {
            await pageA.evaluate(() => (window as any).__liveR72CleanupAll?.());
          }
        },
        async () => {
          if (ctxB) {
            await ctxB.close();
            ctxB = null;
          }
        },
        async () => {
          await ctxA.close();
        },
        async () => {
          await fx.cleanup();
        },
      ],
      diag,
    );
    if (primaryError !== null && cleanupRes.secondaryErrors.length > 0) {
      console.log(
        `[LIVE-DB-R74-DIAG] ${JSON.stringify({
          testId: 'LIVE-R72-PW05',
          lifecycleStage: 'cleanup',
          primaryFailureCategory: diag.stage,
          secondaryCleanupFailureCategory: cleanupRes.secondaryErrors.join(','),
        })}`,
      );
    }
  }
});

test('LIVE-R72-PW06: With 100 seeded historical sessions, sending a message emits minimal single-session PUT without raw secrets', async ({ browser }) => {
  const fx = await createUserFixture('pw06');
  const ctxA = await browser.newContext();
  try {
    const baseTs = Date.now() - 500_000;
    const histSessionIds: string[] = [];
    for (let i = 0; i < 100; i++) {
      const sid = `hist-r72-${fx.tag}-${String(i).padStart(3, '0')}`;
      histSessionIds.push(sid);
      await pool.query(
        `INSERT INTO sessions (id, user_id, title, updated_at) VALUES ($1, $2, $3, to_timestamp($4 / 1000.0))`,
        [sid, fx.userId, `Historical Chat ${i}`, baseTs + i * 1000],
      );
      await pool.query(
        `INSERT INTO messages (id, session_id, role, content, created_at)
         VALUES ($1, $2, 'user', $3, to_timestamp($4 / 1000.0))`,
        [`hm-r72-${fx.tag}-${i}`, sid, `Historical message body ${i}`, baseTs + i * 1000],
      );
    }

    const capturedPuts: StatePutObservation[] = [];
    const pageA = await ctxA.newPage();
    await attachRealBackend(pageA, fx.jwt, {
      onStatePut: (obs) => capturedPuts.push(obs),
    });
    await pageA.goto('/app');

    await sendPrompt(pageA, 'NEW_SINGLE_SESSION_PROMPT');
    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 1, null, { timeout: 10_000 });
    await pageA.evaluate(() => {
      (window as any).__liveR72Emit(0, 'text', 'MINIMAL_PAYLOAD_REPLY');
      (window as any).__liveR72Close(0, true);
    });
    await expect(pageA.getByText('MINIMAL_PAYLOAD_REPLY')).toBeVisible({ timeout: 10_000 });

    await expect.poll(() => capturedPuts.filter((p) => Array.isArray(p.body?.sessions)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);

    for (const put of capturedPuts) {
      expect(put.body?.partial).toBe(true);
      expect(put.bodyText).not.toContain(fx.rawKeySecret);
      expect(put.body).not.toHaveProperty('apiKeys');
      if (Array.isArray(put.body?.sessions)) {
        expect(put.body.sessions.length).toBe(1);
        for (const histId of histSessionIds) {
          expect(put.bodyText).not.toContain(histId);
        }
      }
    }

    const survivingCount = (
      await pool.query(`SELECT COUNT(*)::int AS c FROM sessions WHERE user_id = $1 AND id LIKE $2`, [
        fx.userId,
        `hist-r72-${fx.tag}-%`,
      ])
    ).rows[0]?.c;
    expect(survivingCount).toBe(100);
  } finally {
    await ctxA.close();
    await fx.cleanup();
  }
});

test('LIVE-R72-PW07: Stop followed by follow-up question keeps earlier stopped turn immutable in PG and Context B', async ({ browser }) => {
  const fx = await createUserFixture('pw07');
  const ctxA = await browser.newContext();
  try {
    const pageA = await ctxA.newPage();
    await attachRealBackend(pageA, fx.jwt);
    await pageA.goto('/app');

    await sendPrompt(pageA, 'FIRST_LONG_PROMPT');
    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 1, null, { timeout: 10_000 });
    const partial = 'STOPPED_FIRST_PARTIAL_TEXT';
    await pageA.evaluate((t) => (window as any).__liveR72Emit(0, 'text', t), partial);
    await expect(pageA.getByText(partial)).toBeVisible({ timeout: 10_000 });

    await pageA.getByTestId('stop-generation-btn').click();
    await expect(pageA.getByText('STOPPED', { exact: true }).first()).toBeVisible({ timeout: 10_000 });

    await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT m.content, m.attachments FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 AND m.role = 'model'`,
          [fx.userId],
        );
        const row = res.rows[0];
        if (!row) return null;
        const meta = Array.isArray(row.attachments) ? row.attachments.find((a: any) => a?.__dgMeta === 1) : null;
        return { content: row.content, stopped: meta?.stopped === true };
      }, { timeout: 10_000 })
      .toEqual({ content: partial, stopped: true });

    await sendPrompt(pageA, 'SECOND_FOLLOWUP_PROMPT');
    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 2, null, { timeout: 10_000 });
    await pageA.evaluate(() => {
      (window as any).__liveR72Emit(1, 'text', 'COMPLETED_FOLLOWUP_REPLY');
      (window as any).__liveR72Close(1, true);
    });
    await expect(pageA.getByText('COMPLETED_FOLLOWUP_REPLY')).toBeVisible({ timeout: 10_000 });

    await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT m.content, m.attachments FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 AND m.role = 'model' ORDER BY m.created_at, m.id`,
          [fx.userId],
        );
        return res.rows.map((r) => {
          const meta = Array.isArray(r.attachments) ? r.attachments.find((a: any) => a?.__dgMeta === 1) : null;
          return { content: r.content, stopped: meta?.stopped === true };
        });
      }, { timeout: 10_000 })
      .toEqual([
        { content: partial, stopped: true },
        { content: 'COMPLETED_FOLLOWUP_REPLY', stopped: false },
      ]);

    const { ctxB, pageB } = await openFreshContextB(browser, fx.jwt);
    await openHistorySession(pageB, 'FIRST_LONG_PROMPT');
    await expect(pageB.getByText(partial)).toBeVisible({ timeout: 10_000 });
    await expect(pageB.getByText('COMPLETED_FOLLOWUP_REPLY')).toBeVisible({ timeout: 10_000 });
    await expect(pageB.getByText('STOPPED', { exact: true })).toHaveCount(1);
    await ctxB.close();
  } finally {
    await ctxA.close();
    await fx.cleanup();
  }
});

test('LIVE-R72-PW08: Stop after provider transport completion records truthful user_after_provider_complete reason in PG and Context B', async ({ browser, appPoolLifecycle }, testInfo) => {
  const fx = await createUserFixture('pw08');
  const diag = createLiveDbDiagTracker({
    testId: 'LIVE-R72-PW08',
    workerIndex: testInfo.workerIndex,
    userId: fx.userId,
    hasActiveKey: true,
    poolMetaProvider: () => appPoolLifecycle.getDiagMeta(),
  });
  const ctxA = await browser.newContext();
  let activePage: Page | null = null;
  let ctxB: Awaited<ReturnType<Browser['newContext']>> | null = null;
  try {
    const pageA = await ctxA.newPage();
    activePage = pageA;
    await attachRealBackend(pageA, fx.jwt, { diag });
    await gotoHydratedApp(pageA, diag);

    // Large buffered completion so adaptiveReveal stays in `draining` briefly after transport EOF.
    const longBuffered = Array.from({ length: 159 }, (_, idx) => `${idx + 2}. Sample sentence for post-transport drain verification item ${idx + 2}.`).join('\n');

    diag.setStage('send_prompt');
    await sendPrompt(pageA, 'POST_COMPLETE_STOP_PROMPT');
    await pageA.waitForFunction(() => (window as any).__liveR72StreamCount() >= 1, null, { timeout: 10_000 });
    diag.setStage('emit_buffered_and_close');
    await pageA.evaluate((text) => {
      (window as any).__liveR72Emit(0, 'text', '1. Initial visible sentence.\n');
      (window as any).__liveR72Emit(0, 'text', text);
      (window as any).__liveR72Close(0, true);
    }, longBuffered);

    // Immediately click real Stop button while adaptiveReveal is draining the buffered tail (~700ms window).
    diag.setStage('click_stop_after_complete');
    const stopBtn = pageA.getByTestId('stop-generation-btn');
    await expect(stopBtn).toBeVisible({ timeout: 5_000 });
    diag.markStopInvoked();
    await stopBtn.click();

    await expect(pageA.getByText('STOPPED', { exact: true }).first()).toBeVisible({ timeout: 10_000 });
    await expect(pageA.getByText('Display stopped after provider response had already finished.')).toBeVisible({ timeout: 10_000 });

    diag.setStage('poll_sql_stopped_reason');
    const saved = await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT m.content, m.attachments FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 AND m.role = 'model'`,
          [fx.userId],
        );
        const row = res.rows[0];
        if (!row) return null;
        const meta = Array.isArray(row.attachments) ? row.attachments.find((a: any) => a?.__dgMeta === 1) : null;
        return { stopped: meta?.stopped === true, stoppedReason: meta?.stoppedReason, length: String(row.content || '').length };
      }, { timeout: 10_000 })
      .toMatchObject({ stopped: true, stoppedReason: 'user_after_provider_complete' });
    void saved;

    const dbRow = (
      await pool.query(
        `SELECT m.content, m.attachments FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 AND m.role = 'model'`,
        [fx.userId],
      )
    ).rows[0];
    expect(String(dbRow.content).length).toBeGreaterThan(0);

    diag.setStage('context_b_recovery');
    const openedB = await openFreshContextB(browser, fx.jwt, diag);
    ctxB = openedB.ctxB;
    activePage = openedB.pageB;
    await openHistorySession(openedB.pageB, 'POST_COMPLETE_STOP_PROMPT');
    await expect(openedB.pageB.getByText('STOPPED', { exact: true }).first()).toBeVisible({ timeout: 10_000 });
    await expect(openedB.pageB.getByText('Display stopped after provider response had already finished.')).toBeVisible({ timeout: 10_000 });
  } catch (err) {
    await diag.emitOnFailure({
      error: err,
      pool,
      userId: fx.userId,
      page: activePage,
      globalPrefix: '__liveR72',
    });
    throw err;
  } finally {
    await ctxB?.close().catch(() => {});
    await ctxA.close();
    await fx.cleanup();
  }
});
