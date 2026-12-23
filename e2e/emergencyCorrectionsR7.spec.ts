import { test, expect, type Page } from '@playwright/test';

/**
 * R7 Mocked-Backend Browser Regression Suite (PW-R7-01 through PW-R7-04).
 *
 * Verifies against deterministic mocked API/SSE routes in Chromium:
 * - PW-R7-01: Single-session incremental PUT payloads (partial:true, 1 session out of 100).
 * - PW-R7-02: Failed session PUT on new message leaves app stable without crashing.
 * - PW-R7-03: Stopped partial response preserves exact stopped text and badge across reload.
 * - PW-R7-04: History navigation & active chat session never emit full-history PUT arrays.
 *
 * NOTE: Real PostgreSQL browser verification lives in e2e/liveDbRecoveryR7.spec.ts (LIVE-R7-PW01–10).
 */

const SYNTHETIC_TOKEN = 'e2e-r7-synthetic-jwt';
const SYNTHETIC_USER = {
  id: 'e2e-r7-user',
  email: 'r7-tester@example.test',
  name: 'R7 Tester',
  role: 'ADMIN',
};

function makeSeedSessions(count: number) {
  const baseTs = Date.now() - count * 1000;
  return Array.from({ length: count }, (_, idx) => ({
    id: `r7-sess-${idx}`,
    title: idx === count - 1 ? 'Active R7 Chat' : `Archived Chat ${idx}`,
    pinned: false,
    updatedAt: baseTs + idx * 1000,
    messages: [
      { id: `r7-u-${idx}`, role: 'user', content: idx === count - 1 ? '13+9' : `Question ${idx}` },
      { id: `r7-a-${idx}`, role: 'model', content: idx === count - 1 ? '22' : `Answer ${idx}` },
    ],
  }));
}

async function openSessionFromHistory(page: Page, titleOrText: string) {
  const historyBtn = page.getByRole('button', { name: /history archive/i });
  await expect(historyBtn).toBeVisible({ timeout: 10_000 });
  const target = page.locator('aside').getByText(titleOrText, { exact: false }).first();
  if (!(await target.isVisible().catch(() => false))) {
    await historyBtn.click();
  }
  try {
    await expect(target).toBeVisible({ timeout: 2500 });
    await target.click({ timeout: 2500 });
  } catch {
    await historyBtn.click();
    await expect(page.locator('aside').getByText(titleOrText, { exact: false }).first()).toBeVisible({ timeout: 5000 });
    await page.locator('aside').getByText(titleOrText, { exact: false }).first().click();
  }
}

async function setupR7Backend(
  page: Page,
  options: {
    sessions?: Array<Record<string, unknown>>;
    failNextStatePut?: boolean;
  } = {},
) {
  let revision = 1;
  let failNext = Boolean(options.failNextStatePut);
  const putLog: Array<Record<string, unknown>> = [];
  const state = {
    apiKeys: [
      {
        id: 'key-r7-google',
        name: 'R7 Google Key',
        provider: 'google',
        key: 'AIzaSyR7SyntheticKeyValue123456',
        models: ['gemini-2.5-flash'],
      },
    ],
    activeKeyId: 'key-r7-google',
    sessions: JSON.parse(JSON.stringify(options.sessions ?? makeSeedSessions(5))) as Array<Record<string, unknown>>,
    globalEnabledModels: ['gemini-2.5-flash'],
  };

  await page.addInitScript(
    ({ token }) => {
      if (!localStorage.getItem('session')) {
        localStorage.setItem('session', token);
      }
      const win = window as any;
      win.__r7Streams = [];
      win.__r7Emit = (index: number, type: string, data: unknown) => {
        const s = win.__r7Streams[index];
        if (!s || s.closed || s.aborted) return false;
        s.send(`data: ${JSON.stringify({ type, data })}\n\n`);
        return true;
      };
      win.__r7Close = (index: number) => {
        const s = win.__r7Streams[index];
        if (!s || s.closed) return false;
        s.send('event: end\ndata: {}\n\n');
        s.close();
        return true;
      };
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (!urlStr.includes('/api/chat')) {
          return originalFetch(input, init);
        }
        const encoder = new TextEncoder();
        const entry: any = { aborted: false, closed: false, send: () => {}, close: () => {} };
        win.__r7Streams.push(entry);
        const readable = new ReadableStream<Uint8Array>({
          start(controller) {
            entry.send = (raw: string) => {
              if (entry.closed || entry.aborted) return;
              controller.enqueue(encoder.encode(raw));
            };
            entry.close = () => {
              if (entry.closed) return;
              entry.closed = true;
              try {
                controller.close();
              } catch {}
            };
            entry.send(': sse connected\n\n');
            init?.signal?.addEventListener('abort', () => {
              entry.aborted = true;
              entry.close();
            });
          },
        });
        return new Response(readable, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
          },
        });
      };
    },
    { token: SYNTHETIC_TOKEN },
  );

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method();

    if (url.includes('/api/auth/me')) {
      return route.fulfill({ json: SYNTHETIC_USER });
    }
    if (url.includes('/api/models/info')) {
      return route.fulfill({
        json: [
          {
            id: 'gemini-2.5-flash',
            name: 'Gemini 2.5 Flash',
            provider: 'google',
            contextLength: 1000000,
            pricing: { prompt: '0', completion: '0' },
          },
        ],
      });
    }
    if (url.includes('/api/models')) {
      return route.fulfill({
        json: {
          models: [
            {
              id: 'gemini-2.5-flash',
              name: 'Gemini 2.5 Flash',
              provider: 'google',
              contextLength: '1M',
              pricing: { prompt: '0', completion: '0' },
            },
          ],
        },
      });
    }
    if (url.includes('/api/user/keys')) {
      return route.fulfill({ json: { keys: state.apiKeys } });
    }
    if (url.includes('/api/user/state') && method === 'GET') {
      return route.fulfill({ json: { ...state, revision } });
    }
    if (url.includes('/api/user/state') && method === 'PUT') {
      const body = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
      putLog.push(body);
      if (failNext) {
        failNext = false;
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, code: 'DB_LOCK_TIMEOUT', error: 'Database lock timed out.' }),
        });
      }
      revision = Math.max(revision + 1, Number(body.clientRevision || 0));
      const applied: string[] = [];
      if (Array.isArray(body.sessions)) {
        for (const inc of body.sessions as Array<Record<string, unknown>>) {
          applied.push(String(inc.id));
          const idx = state.sessions.findIndex((s) => s.id === inc.id);
          if (idx >= 0) {
            state.sessions[idx] = { ...state.sessions[idx], ...inc };
          } else {
            state.sessions.unshift(inc);
          }
        }
      }
      return route.fulfill({
        json: {
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: Boolean(body.partial),
          revision,
          appliedSessionIds: applied,
          staleSessionIds: [],
          timingsMs: {
            lockScope: body.partial && body.sessions ? 'session_rows' : 'user_row',
            operationType: body.operationType || 'autosave',
            payloadBytes: (req.postData() || '').length,
            changedSessionCount: applied.length,
            submittedMessageCount: Array.isArray(body.sessions)
              ? (body.sessions as Array<{ messages?: unknown[] }>).reduce((a, s) => a + (s.messages?.length || 0), 0)
              : 0,
            timingSource: 'measured',
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  return { putLog, state, setFailNext: (v: boolean) => { failNext = v; } };
}

test('PW-R7-01: sending a message with 100 historical sessions sends partial:true with ONLY 1 session', async ({ page }) => {
  const { putLog } = await setupR7Backend(page, { sessions: makeSeedSessions(100) });
  await page.goto('/app');
  const textarea = page.locator('textarea').first();
  await expect(textarea).toBeVisible({ timeout: 15_000 });
  await textarea.fill('Single incremental message test');
  await textarea.press('Enter');

  await expect.poll(() => putLog.length, { timeout: 10_000 }).toBeGreaterThan(0);
  const firstSessionPut = putLog.find((p) => Array.isArray(p.sessions));
  expect(firstSessionPut).toBeTruthy();
  expect(firstSessionPut?.partial).toBe(true);
  expect((firstSessionPut?.sessions as unknown[]).length).toBe(1);
});

test('PW-R7-02: failed session PUT on new message leaves app stable without crashing', async ({ page }) => {
  const { putLog } = await setupR7Backend(page, { sessions: makeSeedSessions(3), failNextStatePut: true });
  await page.goto('/app');
  const textarea = page.locator('textarea').first();
  await expect(textarea).toBeVisible({ timeout: 15_000 });
  await textarea.fill('Resilience check');
  await textarea.press('Enter');

  await expect.poll(() => putLog.length, { timeout: 10_000 }).toBeGreaterThan(0);
  await expect(page.getByText('Resilience check').first()).toBeVisible();
});

test('PW-R7-03: stopped partial response preserves exact stopped text and badge across reload', async ({ page }) => {
  const stoppedText = 'Sentence 1. Sentence 2. Sentence 3 partial stopped.';
  await setupR7Backend(page, {
    sessions: [
      {
        id: 'r7-stopped-sess',
        title: 'Stopped Session',
        pinned: false,
        updatedAt: Date.now(),
        messages: [
          { id: 'r7-su', role: 'user', content: 'Write long story' },
          {
            id: 'r7-sa',
            role: 'model',
            content: stoppedText,
            stopped: true,
            stoppedReason: 'user_partial',
            generationId: 'gen-pw-stop-1',
            generationPhase: 'stopped',
          },
        ],
      },
    ],
  });
  await page.goto('/app');
  await openSessionFromHistory(page, 'Stopped Session');
  await expect(page.getByText(stoppedText)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('message-stopped-badge').first()).toBeVisible({ timeout: 5_000 });
  await page.reload();
  await openSessionFromHistory(page, 'Stopped Session');
  await expect(page.getByText(stoppedText)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('message-stopped-badge').first()).toBeVisible({ timeout: 5_000 });
});

test('PW-R7-04: History navigation & active session never send full history array', async ({ page }) => {
  const { putLog } = await setupR7Backend(page, { sessions: makeSeedSessions(15) });
  await page.goto('/app');
  await openSessionFromHistory(page, 'Active R7 Chat');
  await expect(page.getByText('22').first()).toBeVisible({ timeout: 10_000 });
  expect(putLog.every((p) => !Array.isArray(p.sessions) || p.sessions.length <= 1)).toBe(true);
});
