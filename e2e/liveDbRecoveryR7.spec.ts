/**
 * Real-Backend Fresh Browser Context Recovery Suite (LIVE-R7-PW01–LIVE-R7-PW10)
 *
 * Uses completely isolated BrowserContexts against the real Express + UserController +
 * ConversationMessageService + disposable PostgreSQL database:
 * - Context A performs real UI actions on `/app` (send, stop, edit, regenerate, history).
 * - Context B opens completely fresh with ONLY the auth JWT (zero localStorage/sessionStorage
 *   copied from Context A), verifying true PostgreSQL durability and cross-device recovery!
 *
 * IMPORTANT:
 * - NEVER mocks `/api/user/state`, `/api/user/state/diagnostics`, or `/api/user/keys`.
 * - Only `/api/chat` uses a controlled in-browser SSE stream so zero live LLM calls occur.
 * - Safety guard: requires `DATABASE_URL` pointing at a disposable local/CI PostgreSQL DB
 *   enforced inside `test.beforeAll` (allows Playwright `--list` discovery while failing
 *   closed on execution without a disposable DB).
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { test, expect, type Browser, type Page } from '@playwright/test';
import express from 'express';
import * as jose from 'jose';
import { Pool } from 'pg';
import {
  SUPPORTED_CHAT_SSE_EVENT_TYPES,
  installControlledChatFetchInBrowser,
} from './helpers/controlledChatStream';
import {
  createLiveDbDiagTracker,
  type LiveDbDiagContext,
} from './helpers/liveDbDiagnostics';

function requireDisposableDbUrl(): string {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    throw new Error('BLOCKED: DATABASE_URL is required to execute LIVE-R7-PW01–LIVE-R7-PW10.');
  }
  const parsed = new URL(dbUrl);
  const host = parsed.hostname.toLowerCase();
  const isSafe = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'postgres';
  if (!isSafe && process.env.DEVGENIE_ALLOW_EPHEMERAL_TEST_DB !== 'true') {
    throw new Error(`BLOCKED: Refusing to run live R7 recovery suite against non-local host "${host}".`);
  }
  return dbUrl;
}

process.env.NODE_ENV = 'test';
process.env.DEVGENIE_SKIP_AUTO_MIGRATIONS = 'true';
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
if (!process.env.ENCRYPTION_MASTER_KEY) process.env.ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');

let apiServer: http.Server;
let apiBaseUrl: string;
let pool: Pool;
let appPool: any;
let encryptKeyFn: (plaintext: string) => string;
let ConversationMessageServiceCtor: any;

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
  const dbUrl = requireDisposableDbUrl();
  pool = new Pool({ connectionString: dbUrl, max: 6 });
  const dbMod = await import('../src/server/db/index.js');
  appPool = dbMod.pool;
  const encMod = await import('../src/server/lib/encryption.js');
  encryptKeyFn = encMod.encryptKey;
  const msgMod = await import('../src/server/services/message/ConversationMessageService.js');
  ConversationMessageServiceCtor = msgMod.ConversationMessageService;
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
      {
        id: 'gemini-4-helium',
        name: 'Gemini 4 Helium',
        provider: 'google',
        contextLength: 128000,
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
  await appPool?.end?.().catch(() => {});
});

interface Fixture {
  userId: string;
  tag: string;
  email: string;
  jwt: string;
  keyId: string;
  cleanup: () => Promise<void>;
}

async function createUserFixture(label: string, withKey = true): Promise<Fixture> {
  const userId = crypto.randomUUID();
  const tag = crypto.randomBytes(4).toString('hex');
  const email = `live-r7-${label}-${tag}@example.test`;
  const name = `R7 Live ${label}`;
  await pool.query(
    `INSERT INTO users (id, email, name, role) VALUES ($1, $2, $3, 'USER')`,
    [userId, email, name],
  );
  fixtureUsers.set(userId, { id: userId, email, name, role: 'USER' });

  const keyId = `key-r7-${tag}`;
  if (withKey) {
    const encrypted = encryptKeyFn(`AIzaSyLiveR7Synth${crypto.randomBytes(8).toString('hex')}`);
    await pool.query(
      `INSERT INTO api_keys (id, user_id, name, api_key_value, provider, models)
       VALUES ($1, $2, $3, $4, 'google', $5::jsonb)`,
      [keyId, userId, 'Owner Key', encrypted, JSON.stringify(['gemini-3.1-flash-lite', 'gemini-4-helium'])],
    );
    await pool.query(
      `INSERT INTO user_preferences (user_id, active_key_id, current_model, theme)
       VALUES ($1, $2, 'gemini-3.1-flash-lite', 'dark')
       ON CONFLICT (user_id) DO UPDATE SET active_key_id = excluded.active_key_id, current_model = excluded.current_model`,
      [userId, keyId],
    );
  }

  const jwt = await makeJwt(userId, email);
  return {
    userId,
    tag,
    email,
    jwt,
    keyId,
    cleanup: async () => {
      fixtureUsers.delete(userId);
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

interface AttachBackendOptions {
  failStatePutPredicate?: (body: Record<string, unknown> | null) => boolean;
  failOnce?: { active: boolean };
  diag?: LiveDbDiagContext;
}

async function attachRealBackend(
  page: Page,
  jwt: string,
  opts: AttachBackendOptions = {},
) {
  await page.addInitScript(installControlledChatFetchInBrowser, {
    token: jwt,
    supportedEvents: [...SUPPORTED_CHAT_SSE_EVENT_TYPES],
    globalPrefix: '__liveR7',
  });

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const rawData = req.postData();
    let parsedBody: Record<string, unknown> | null = null;
    if (rawData) {
      try {
        parsedBody = JSON.parse(rawData);
      } catch {
        parsedBody = null;
      }
    }
    const reqStarted = Date.now();
    if (
      opts.failOnce?.active &&
      url.pathname === '/api/user/state' &&
      req.method() === 'PUT'
    ) {
      const matchesTarget = opts.failStatePutPredicate
        ? opts.failStatePutPredicate(parsedBody)
        : true;
      if (matchesTarget) {
        opts.failOnce.active = false;
        const stubBody = JSON.stringify({ error: 'Transient test outage', code: 'DB_TIMEOUT' });
        opts.diag?.recordStatePut(rawData || '', parsedBody, 503, stubBody, Date.now() - reqStarted);
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: stubBody,
        });
      }
    }
    const headers: Record<string, string> = {};
    const auth = req.headers()['authorization'];
    if (auth) headers['Authorization'] = auth;
    const contentType = req.headers()['content-type'];
    if (contentType) headers['Content-Type'] = contentType;
    const resp = await fetch(`${apiBaseUrl}${url.pathname}${url.search}`, {
      method: req.method(),
      headers,
      body: rawData || undefined,
    });
    const text = await resp.text();
    const elapsedMs = Date.now() - reqStarted;
    if (url.pathname === '/api/auth/me' && req.method() === 'GET') {
      opts.diag?.recordAuthResponse(resp.status, elapsedMs);
    } else if (url.pathname === '/api/user/state' && req.method() === 'GET') {
      opts.diag?.recordHydrationResponse(resp.status, text, elapsedMs);
    } else if (url.pathname === '/api/user/state' && req.method() === 'PUT') {
      opts.diag?.recordStatePut(rawData || '', parsedBody, resp.status, text, elapsedMs);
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
  const target = page.locator('aside').getByText(titleSnippet, { exact: false }).first();
  if (!(await target.isVisible().catch(() => false))) {
    await historyBtn.click();
  }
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

test('LIVE-R7-PW01: Context A sends chat via real /app and fresh Context B recovers it from PostgreSQL', async ({ browser }, testInfo) => {
  const fx = await createUserFixture('pw01');
  const diag = createLiveDbDiagTracker({
    testId: 'LIVE-R7-PW01',
    workerIndex: testInfo.workerIndex,
    userId: fx.userId,
    hasActiveKey: true,
  });
  const ctxA = await browser.newContext();
  let activePage: Page | null = null;
  let ctxB: Awaited<ReturnType<Browser['newContext']>> | null = null;
  try {
    const pageA = await ctxA.newPage();
    activePage = pageA;
    await attachRealBackend(pageA, fx.jwt, { diag });
    await gotoHydratedApp(pageA, diag);

    diag.setStage('send_prompt');
    const composer = pageA.locator('textarea').first();
    await expect(composer).toBeVisible({ timeout: 15_000 });
    await composer.fill('Xin chào R7 live DB');
    await pageA.keyboard.press('Enter');

    await pageA.waitForFunction(() => (window as any).__liveR7Streams?.length >= 1, null, { timeout: 10_000 });
    diag.setStage('emit_stream_complete');
    await pageA.evaluate(() => {
      (window as any).__liveR7Emit(0, 'text', 'Trả lời được lưu PostgreSQL thật.');
      (window as any).__liveR7Close(0);
    });
    await expect(pageA.getByText('Trả lời được lưu PostgreSQL thật.')).toBeVisible({ timeout: 10_000 });

    diag.setStage('poll_sql');
    await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT COUNT(*)::int AS c FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 AND m.content LIKE '%Trả lời được lưu PostgreSQL thật.%'`,
          [fx.userId],
        );
        return res.rows[0]?.c ?? 0;
      }, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1);

    diag.setStage('context_b_recovery');
    const openedB = await openFreshContextB(browser, fx.jwt, diag);
    ctxB = openedB.ctxB;
    activePage = openedB.pageB;
    await openHistorySession(openedB.pageB, 'Xin chào R7 live DB');
    await expect(openedB.pageB.getByText('Trả lời được lưu PostgreSQL thật.')).toBeVisible({ timeout: 10_000 });
  } catch (err) {
    await diag.emitOnFailure({
      error: err,
      pool,
      userId: fx.userId,
      page: activePage,
      globalPrefix: '__liveR7',
    });
    throw err;
  } finally {
    await ctxB?.close().catch(() => {});
    await ctxA.close();
    await fx.cleanup();
  }
});

test('LIVE-R7-PW02: Context A clicks Stop mid-stream and fresh Context B preserves exact partial text & STOPPED badge', async ({ browser }, testInfo) => {
  const fx = await createUserFixture('pw02');
  const diag = createLiveDbDiagTracker({
    testId: 'LIVE-R7-PW02',
    workerIndex: testInfo.workerIndex,
    userId: fx.userId,
    hasActiveKey: true,
  });
  const ctxA = await browser.newContext();
  let activePage: Page | null = null;
  let ctxB: Awaited<ReturnType<Browser['newContext']>> | null = null;
  try {
    const pageA = await ctxA.newPage();
    activePage = pageA;
    await attachRealBackend(pageA, fx.jwt, { diag });
    await gotoHydratedApp(pageA, diag);

    diag.setStage('send_prompt');
    const composer = pageA.locator('textarea').first();
    await expect(composer).toBeVisible({ timeout: 15_000 });
    await composer.fill('Generate numbered list EN VI');
    await pageA.keyboard.press('Enter');

    await pageA.waitForFunction(() => (window as any).__liveR7Streams?.length >= 1, null, { timeout: 10_000 });
    const partial = '1. First line. 2. Second line. Stopped cleanly.';
    diag.setStage('emit_partial_text');
    await pageA.evaluate((text) => {
      (window as any).__liveR7Emit(0, 'text', text);
    }, partial);
    await expect(pageA.getByText(partial)).toBeVisible({ timeout: 10_000 });

    diag.setStage('click_stop');
    const stopBtn = pageA.getByTestId('stop-generation-btn');
    await expect(stopBtn).toBeVisible({ timeout: 10_000 });
    diag.markStopInvoked();
    await stopBtn.click();
    await expect.poll(() => pageA.evaluate(() => (window as any).__liveR7WasAborted(0)), { timeout: 5_000 }).toBe(true);
    await expect(pageA.getByTestId('message-stopped-badge').first()).toHaveText('STOPPED', { timeout: 10_000 });

    diag.setStage('poll_sql_stopped');
    await expect
      .poll(async () => {
        const res = await pool.query(
          `SELECT m.content, m.attachments FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 AND m.role = 'model'`,
          [fx.userId],
        );
        const row = res.rows[0];
        if (!row) return null;
        const meta = Array.isArray(row.attachments) ? row.attachments.find((a: any) => a?.__dgMeta === 1) : null;
        return { stopped: meta?.stopped === true, content: row.content };
      }, { timeout: 10_000 })
      .toEqual({ stopped: true, content: partial });

    diag.setStage('context_b_recovery');
    const openedB = await openFreshContextB(browser, fx.jwt, diag);
    ctxB = openedB.ctxB;
    activePage = openedB.pageB;
    await openHistorySession(openedB.pageB, 'Generate numbered list');
    // R7.3-03: Once stopped and recovered, ReactMarkdown renders `"1. First line. 2. Second line. Stopped cleanly."`
    // as semantic `<ol><li>First line. 2. Second line. Stopped cleanly.</li></ol>` where the `"1. "` marker is a CSS
    // `::marker` pseudo-element (not a DOM text node). Assert strictly within the stopped assistant message card.
    const assistantCardB = openedB.pageB
      .locator('div.rounded-2xl')
      .filter({ has: openedB.pageB.getByTestId('message-stopped-badge') })
      .last();
    await expect(assistantCardB.getByTestId('message-stopped-badge')).toHaveText('STOPPED', { timeout: 10_000 });
    const orderedItems = assistantCardB.locator('ol > li');
    await expect(orderedItems).toHaveCount(1, { timeout: 10_000 });
    await expect(orderedItems.first()).toHaveText('First line. 2. Second line. Stopped cleanly.');
    const rawRowB = (
      await pool.query(
        `SELECT m.content FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = $1 AND m.role = 'model'`,
        [fx.userId],
      )
    ).rows[0];
    expect(rawRowB?.content).toBe(partial);
  } catch (err) {
    await diag.emitOnFailure({
      error: err,
      pool,
      userId: fx.userId,
      page: activePage,
      globalPrefix: '__liveR7',
    });
    throw err;
  } finally {
    await ctxB?.close().catch(() => {});
    await ctxA.close();
    await fx.cleanup();
  }
});

test('LIVE-R7-PW03: Late server saveMessage flush after stopped PUT cannot overwrite stopped row in PG or Context B', async ({ browser }) => {
  const fx = await createUserFixture('pw03');
  try {
    const sessId = `r7-pw03-${fx.tag}`;
    const msgId = `r7-pw03-a-${fx.tag}`;
    const partial = 'Visible before stop item 50.';
    await putState(fx.jwt, {
      partial: true,
      operationType: 'chat_stop',
      sessions: [{
        id: sessId,
        title: 'Finality Guard Session',
        updatedAt: Date.now(),
        messages: [
          { id: `r7-pw03-u-${fx.tag}`, role: 'user', content: 'Long output' },
          {
            id: msgId,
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

    const svc = new ConversationMessageServiceCtor();
    await svc.saveMessage({
      id: msgId,
      sessionId: sessId,
      userId: fx.userId,
      role: 'model',
      interactionType: 'CHAT',
      messageRole: 'ASSISTANT',
      messageKind: 'CHAT_RESPONSE',
      content: 'LATE FULL 200 ITEMS OVERWRITE ATTEMPT',
      attachments: [],
    });

    const { ctxB, pageB } = await openFreshContextB(browser, fx.jwt);
    await openHistorySession(pageB, 'Finality Guard Session');
    await expect(pageB.getByText(partial)).toBeVisible({ timeout: 10_000 });
    await expect(pageB.getByText('LATE FULL 200 ITEMS')).toHaveCount(0);
    await expect(pageB.getByText('STOPPED', { exact: true }).first()).toBeVisible({ timeout: 10_000 });
    await ctxB.close();
  } finally {
    await fx.cleanup();
  }
});

test('LIVE-R7-PW04: Authoritative edit truncates old assistant answer and persists editHistory to PG & Context B', async ({ browser }) => {
  const fx = await createUserFixture('pw04');
  try {
    const sessId = `r7-pw04-${fx.tag}`;
    const uId = `r7-pw04-u-${fx.tag}`;
    const aOld = `r7-pw04-aold-${fx.tag}`;
    const aNew = `r7-pw04-anew-${fx.tag}`;
    await putState(fx.jwt, {
      partial: true,
      sessions: [{
        id: sessId,
        title: 'Math Edit Check',
        updatedAt: 10_000,
        messages: [
          { id: uId, role: 'user', content: '13+9' },
          { id: aOld, role: 'model', content: '22' },
        ],
      }],
    });
    await putState(fx.jwt, {
      partial: true,
      operationType: 'edit',
      sessions: [{
        id: sessId,
        title: 'Math Edit Check',
        updatedAt: 10_001,
        authoritativeMessages: true,
        messages: [
          { id: uId, role: 'user', content: '13+10', editHistory: ['13+9'], activeVersionIndex: 1 },
          { id: aNew, role: 'model', content: '23' },
        ],
      }],
    });

    const rows = (await pool.query(`SELECT id, content FROM messages WHERE session_id = $1 ORDER BY created_at`, [sessId])).rows;
    expect(rows.map((r) => r.content)).toEqual(['13+10', '23']);

    const { ctxB, pageB } = await openFreshContextB(browser, fx.jwt);
    await openHistorySession(pageB, 'Math Edit Check');
    await expect(pageB.getByText('13+10')).toBeVisible({ timeout: 10_000 });
    await expect(pageB.getByText('23', { exact: true })).toBeVisible({ timeout: 10_000 });
    await ctxB.close();
  } finally {
    await fx.cleanup();
  }
});

test('LIVE-R7-PW05: Concurrent partial writes to distinct sessions use lockScope session_rows without blocking', async () => {
  const fx = await createUserFixture('pw05');
  try {
    const [r1, r2] = await Promise.all([
      putState(fx.jwt, {
        partial: true,
        operationType: 'chat_completion',
        sessions: [{ id: `r7-pw05-a-${fx.tag}`, title: 'Sess A', updatedAt: 20_001, messages: [{ id: `m-a-${fx.tag}`, role: 'user', content: 'A' }] }],
      }),
      putState(fx.jwt, {
        partial: true,
        operationType: 'chat_completion',
        sessions: [{ id: `r7-pw05-b-${fx.tag}`, title: 'Sess B', updatedAt: 20_002, messages: [{ id: `m-b-${fx.tag}`, role: 'user', content: 'B' }] }],
      }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r1.body.timingsMs?.lockScope).toBe('session_rows');
    expect(r2.body.timingsMs?.lockScope).toBe('session_rows');
  } finally {
    await fx.cleanup();
  }
});

test('LIVE-R7-PW06: Concurrent creation of same absent session preserves strictly newer updatedAt row atomically', async () => {
  const fx = await createUserFixture('pw06');
  try {
    const sId = `r7-pw06-same-${fx.tag}`;
    const [r1, r2] = await Promise.all([
      putState(fx.jwt, {
        partial: true,
        sessions: [{ id: sId, title: 'Older A', updatedAt: 30_001, messages: [{ id: `m-pw06-${fx.tag}`, role: 'user', content: 'Base' }] }],
      }),
      putState(fx.jwt, {
        partial: true,
        sessions: [{ id: sId, title: 'Newer B', updatedAt: 30_002, messages: [{ id: `m-pw06-${fx.tag}`, role: 'user', content: 'Base' }] }],
      }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const row = (await pool.query(`SELECT title FROM sessions WHERE id = $1`, [sId])).rows[0];
    expect(row?.title).toBe('Newer B');
  } finally {
    await fx.cleanup();
  }
});

test('LIVE-R7-PW07: Key alias suffix in modelUsed survives bare-model server save and fresh Context B load', async ({ browser }) => {
  const fx = await createUserFixture('pw07');
  try {
    const sessId = `r7-pw07-${fx.tag}`;
    const msgId = `r7-pw07-a-${fx.tag}`;
    await putState(fx.jwt, {
      partial: true,
      sessions: [{
        id: sessId,
        title: 'Alias Preservation Check',
        updatedAt: Date.now(),
        messages: [
          { id: `r7-pw07-u-${fx.tag}`, role: 'user', content: 'Check alias' },
          { id: msgId, role: 'model', content: 'Alias preserved answer', modelName: 'gemini-3.1-flash-lite (Owner Key)' },
        ],
      }],
    });

    const svc = new ConversationMessageServiceCtor();
    await svc.saveMessage({
      id: msgId,
      sessionId: sessId,
      userId: fx.userId,
      role: 'model',
      interactionType: 'CHAT',
      messageRole: 'ASSISTANT',
      messageKind: 'CHAT_RESPONSE',
      content: 'Alias preserved answer',
      modelUsed: 'gemini-3.1-flash-lite',
    });

    const dbRow = (await pool.query(`SELECT model_used FROM messages WHERE id = $1`, [msgId])).rows[0];
    expect(dbRow?.model_used).toBe('gemini-3.1-flash-lite (Owner Key)');

    const { ctxB, pageB } = await openFreshContextB(browser, fx.jwt);
    await openHistorySession(pageB, 'Alias Preservation Check');
    await expect(pageB.getByText('OWNER KEY', { exact: false }).first()).toBeVisible({ timeout: 10_000 });
    await ctxB.close();
  } finally {
    await fx.cleanup();
  }
});

test('LIVE-R7-PW08: Failed Stop PUT shows honest local-recovery notice without wiping stopped text', async ({ browser }) => {
  const fx = await createUserFixture('pw08');
  const ctxA = await browser.newContext();
  try {
    const failOnce = { active: false };
    const pageA = await ctxA.newPage();
    await attachRealBackend(pageA, fx.jwt, {
      failOnce,
      failStatePutPredicate: (body) => body?.operationType === 'chat_stop',
    });
    await pageA.goto('/app');

    const composer = pageA.locator('textarea').first();
    await expect(composer).toBeVisible({ timeout: 15_000 });
    await composer.fill('Stream then fail save');
    await pageA.keyboard.press('Enter');
    await pageA.waitForFunction(() => (window as any).__liveR7Streams?.length >= 1, null, { timeout: 10_000 });

    const partial = 'Kept locally during 503 stop save.';
    await pageA.evaluate((text) => (window as any).__liveR7Emit(0, 'text', text), partial);
    await expect(pageA.getByText(partial)).toBeVisible({ timeout: 10_000 });

    failOnce.active = true;
    await pageA.getByTestId('stop-generation-btn').click();
    await expect(pageA.getByText(/server save could not be confirmed/i)).toBeVisible({ timeout: 10_000 });
    await expect(pageA.getByText(partial)).toBeVisible();
  } finally {
    await ctxA.close();
    await fx.cleanup();
  }
});

test('LIVE-R7-PW09: Diagnostics and sessions remain strictly isolated between two verified accounts', async () => {
  const fxA = await createUserFixture('pw09a');
  const fxB = await createUserFixture('pw09b');
  try {
    await putState(fxA.jwt, {
      partial: true,
      operationType: 'chat_stop',
      sessions: [{ id: `r7-pw09-a-${fxA.tag}`, title: 'Private A', updatedAt: 40_000, messages: [{ id: `ma-${fxA.tag}`, role: 'user', content: 'Secret A' }] }],
    });
    await putState(fxB.jwt, {
      partial: true,
      operationType: 'preference_update',
      preferences: { theme: 'light' },
    });

    const diagB = await (
      await fetch(`${apiBaseUrl}/api/user/state/diagnostics?userId=${encodeURIComponent(fxA.userId)}`, {
        headers: {
          Authorization: `Bearer ${fxB.jwt}`,
          'x-user-id': fxA.userId,
        },
      })
    ).json();
    expect(diagB.success).toBe(true);
    expect(diagB.scope).toBe('account_instance_local');
    expect(diagB.latest?.operationType).toBe('preference_update');
    expect(JSON.stringify(diagB)).not.toContain('chat_stop');
    expect(JSON.stringify(diagB)).not.toContain(fxA.userId);

    const hijack = await putState(fxB.jwt, {
      partial: true,
      sessions: [{ id: `r7-pw09-a-${fxA.tag}`, title: 'HIJACKED', updatedAt: 99_999 }],
    });
    expect(hijack.body.appliedSessionIds).toEqual([]);
    const ownerRow = (await pool.query(`SELECT title FROM sessions WHERE id = $1`, [`r7-pw09-a-${fxA.tag}`])).rows[0];
    expect(ownerRow?.title).toBe('Private A');
  } finally {
    await fxA.cleanup();
    await fxB.cleanup();
  }
});

test('LIVE-R7-PW10: Preference-only write uses lockScope none and session deletion leaves unrelated sessions intact in Context B', async ({ browser }) => {
  const fx = await createUserFixture('pw10');
  try {
    const keepId = `r7-pw10-keep-${fx.tag}`;
    const dropId = `r7-pw10-drop-${fx.tag}`;
    await putState(fx.jwt, {
      partial: true,
      sessions: [{ id: keepId, title: 'Keep Me', updatedAt: 50_000, messages: [{ id: `mk-${fx.tag}`, role: 'user', content: 'Survives delete' }] }],
    });
    await putState(fx.jwt, {
      partial: true,
      sessions: [{ id: dropId, title: 'Delete Me', updatedAt: 50_001, messages: [{ id: `md-${fx.tag}`, role: 'user', content: 'Gone' }] }],
    });
    await putState(fx.jwt, {
      partial: true,
      operationType: 'session_delete',
      deletedSessionIds: [dropId],
      authoritativeDelete: true,
    });
    const prefRes = await putState(fx.jwt, {
      partial: true,
      operationType: 'preference_update',
      preferences: { theme: 'dark' },
    });
    expect(prefRes.body.timingsMs?.lockScope).toBe('none');

    const { ctxB, pageB } = await openFreshContextB(browser, fx.jwt);
    await openHistorySession(pageB, 'Keep Me');
    await expect(pageB.getByText('Survives delete')).toBeVisible({ timeout: 10_000 });
    await expect(pageB.locator('aside').getByText('Delete Me')).toHaveCount(0);
    await ctxB.close();
  } finally {
    await fx.cleanup();
  }
});
