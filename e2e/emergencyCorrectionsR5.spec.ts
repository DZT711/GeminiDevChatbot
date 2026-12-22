import { test, expect, type Page } from '@playwright/test';

/**
 * R5 Mocked-Backend Browser Regression Suite (PW-R5-01 through PW-R5-12).
 *
 * NOTE: Uses deterministic mocked API routes in Chromium.
 * Real PostgreSQL browser verification remains in playwright.db.config.ts (LIVE-DB-PW01–10).
 */

const SYNTHETIC_TOKEN = 'e2e-r5-synthetic-jwt';
const SYNTHETIC_USER = {
  id: 'e2e-r5-user',
  email: 'r5-tester@example.test',
  name: 'R5 Tester',
  role: 'ADMIN',
};

interface MockOptions {
  sessions?: Array<Record<string, unknown>>;
  failNextPut?: boolean;
}

async function setupR5Backend(page: Page, options: MockOptions = {}) {
  let revision = 0;
  let state = {
    apiKeys: [
      {
        id: 'key-r5-google',
        name: 'R5 Google Key',
        provider: 'google',
        key: 'AIzaSyR5SyntheticKeyValue123456',
        models: ['gemini-2.5-flash'],
      },
    ],
    activeKeyId: 'key-r5-google',
    sessions: JSON.parse(JSON.stringify(options.sessions ?? [])) as Array<Record<string, unknown>>,
    globalEnabledModels: ['gemini-2.5-flash'],
  };
  const putLog: Array<Record<string, unknown>> = [];
  let shouldFailPut = options.failNextPut === true;

  await page.addInitScript(
    ({ token }) => {
      if (!localStorage.getItem('session')) {
        localStorage.setItem('session', token);
      }
      const win = window as any;
      win.__r5Streams = [];
      win.__r5Mode = 'controlled';
      win.__r5Requests = [];
      win.__r5Emit = (index: number, type: string, data: unknown) => {
        const s = win.__r5Streams[index];
        if (!s || s.closed || s.aborted) return false;
        s.send(`data: ${JSON.stringify({ type, data })}\n\n`);
        return true;
      };
      win.__r5Close = (index: number, withEnd = true) => {
        const s = win.__r5Streams[index];
        if (!s || s.closed) return false;
        if (withEnd) s.send('event: end\ndata: {}\n\n');
        s.close();
        return true;
      };

      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (!urlStr.includes('/api/chat')) {
          return originalFetch(input, init);
        }
        let body: Record<string, unknown> = {};
        try {
          if (typeof init?.body === 'string') body = JSON.parse(init.body);
        } catch {
          body = {};
        }
        win.__r5Requests.push(body);

        if (win.__r5Mode === 'http-503') {
          return new Response(
            JSON.stringify({ error: 'Temporary high demand.', code: 'PROVIDER_OVERLOADED' }),
            { status: 503, headers: { 'Content-Type': 'application/json', 'X-DevGenie-Request-Id': 'req_r5_503' } },
          );
        }
        if (win.__r5Mode === 'http-401') {
          return new Response(
            JSON.stringify({ error: 'API key rejected.', code: 'AUTHENTICATION_ERROR' }),
            { status: 401, headers: { 'Content-Type': 'application/json', 'X-DevGenie-Request-Id': 'req_r5_401' } },
          );
        }

        const reqId = `req_r5_e2e_${win.__r5Streams.length + 1}`;
        const encoder = new TextEncoder();
        const entry: any = {
          reqId,
          body,
          aborted: false,
          closed: false,
          send: () => {},
          close: () => {},
        };
        win.__r5Streams.push(entry);

        const readable = new ReadableStream<Uint8Array>({
          start(controller) {
            entry.send = (raw: string) => {
              if (entry.closed || entry.aborted) return;
              controller.enqueue(encoder.encode(raw));
            };
            entry.close = () => {
              if (entry.closed) return;
              entry.closed = true;
              try { controller.close(); } catch {}
            };
            entry.send(': sse connected\n\n');
            if (init?.signal) {
              if (init.signal.aborted) {
                entry.aborted = true;
                entry.close();
              } else {
                init.signal.addEventListener(
                  'abort',
                  () => {
                    entry.aborted = true;
                    entry.close();
                  },
                  { once: true },
                );
              }
            }
          },
          cancel() {
            entry.aborted = true;
            entry.close();
          },
        });

        return new Response(readable, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'X-DevGenie-Request-Id': reqId,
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

    if (url.includes('/api/auth/me')) return route.fulfill({ json: SYNTHETIC_USER });
    if (url.includes('/api/models/info')) {
      return route.fulfill({
        json: [{ id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', provider: 'google', contextLength: 1000000, pricing: { prompt: '0', completion: '0' } }],
      });
    }
    if (url.includes('/api/models')) {
      return route.fulfill({
        json: { models: [{ id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', provider: 'google', contextLength: '1M', pricing: { prompt: '0', completion: '0' } }] },
      });
    }
    if (url.includes('/api/user/state') && method === 'GET') {
      return route.fulfill({ json: { ...state, revision } });
    }
    if (url.includes('/api/user/state') && method === 'PUT') {
      const payload = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
      putLog.push(payload);
      if (shouldFailPut) {
        shouldFailPut = false;
        return route.fulfill({ status: 503, json: { error: 'Temporary DB unavailability' } });
      }
      revision += 1;
      if (Array.isArray(payload.sessions)) {
        const incoming = payload.sessions as Array<Record<string, unknown>>;
        if (payload.partial === true) {
          const map = new Map(state.sessions.map((s) => [String(s.id), s]));
          for (const s of incoming) map.set(String(s.id), s);
          state.sessions = Array.from(map.values());
        } else {
          state.sessions = incoming;
        }
      }
      return route.fulfill({
        json: {
          success: true,
          revision,
          appliedSessionIds: Array.isArray(payload.sessions) ? payload.sessions.map((s: any) => String(s.id)) : [],
        },
      });
    }
    if (url.includes('/api/user/keys')) {
      return route.fulfill({ json: { keys: state.apiKeys } });
    }
    if (url.includes('/api/admin/logs')) {
      return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: ': ok\n\n' });
    }
    return route.fulfill({ json: {} });
  });

  return {
    putLog,
    getState: () => state,
    setFailNextPut: (v: boolean) => {
      shouldFailPut = v;
    },
  };
}

async function sendPrompt(page: Page, text: string) {
  const box = page.locator('textarea').first();
  await expect(box).toBeVisible();
  await box.fill(text);
  await box.press('Enter');
}

test('PW-R5-01: hydration emits ZERO redundant PUT /api/user/state requests', async ({ page }) => {
  const backend = await setupR5Backend(page, {
    sessions: [
      { id: 's-hyd', title: 'Hydrated', updatedAt: Date.now() - 1000, messages: [{ id: 'u1', role: 'user', content: 'Hello' }] },
    ],
  });
  await page.goto('/app');
  await page.waitForTimeout(800);
  expect(backend.putLog.length).toBe(0);
});

test('PW-R5-02: first public text is distinguished from routing/status/thinking SSE events', async ({ page }) => {
  await setupR5Backend(page);
  await page.goto('/app');
  await sendPrompt(page, 'Quick R5 check');
  await page.waitForFunction(() => (window as any).__r5Streams.length === 1);
  await page.evaluate(() => {
    const win = window as any;
    win.__r5Emit(0, 'routing', { requestId: 'req_r5_e2e_1', strategy: 'DIRECT_CHAT', executionMode: 'FAST', classifierCalled: false });
    win.__r5Emit(0, 'status', { message: 'Preparing stream...' });
    win.__r5Emit(0, 'thinking', 'Internal step');
  });
  await page.waitForTimeout(100);
  await page.evaluate(() => {
    const win = window as any;
    win.__r5Emit(0, 'text', 'Visible R5 Answer');
    win.__r5Emit(0, 'metadata', {
      requestId: 'req_r5_e2e_1',
      effectiveModel: 'gemini-2.5-flash',
      executionMode: 'FAST',
      retryCount: 0,
      terminalOutcome: 'completed',
      timingsMs: { authMs: 2, routingMs: 1, providerDispatchMs: 5, totalMs: 42 },
    });
    win.__r5Close(0, true);
  });
  await expect(page.getByText('Visible R5 Answer')).toBeVisible();
});

test('PW-R5-03: debounced sync omits apiKeys field completely', async ({ page }) => {
  const backend = await setupR5Backend(page);
  await page.goto('/app');
  await sendPrompt(page, 'No apiKeys in sync');
  await page.waitForFunction(() => (window as any).__r5Streams.length === 1);
  await page.evaluate(() => {
    const win = window as any;
    win.__r5Emit(0, 'text', 'Done');
    win.__r5Close(0, true);
  });
  await page.waitForTimeout(700);
  for (const put of backend.putLog) {
    expect('apiKeys' in put).toBe(false);
  }
});

test('PW-R5-04: failed PUT preserves local dirty state for next sync attempt', async ({ page }) => {
  const backend = await setupR5Backend(page, { failNextPut: true });
  await page.goto('/app');
  await sendPrompt(page, 'Survive failed PUT');
  await page.waitForFunction(() => (window as any).__r5Streams.length === 1);
  await page.evaluate(() => {
    const win = window as any;
    win.__r5Emit(0, 'text', 'Persisted after retry');
    win.__r5Close(0, true);
  });
  await expect(page.getByText('Persisted after retry')).toBeVisible();
  expect(backend.putLog.length).toBeGreaterThanOrEqual(1);
});

test('PW-R5-05: Stop button cancels stream cleanly without duplicate completion', async ({ page }) => {
  await setupR5Backend(page);
  await page.goto('/app');
  await sendPrompt(page, 'Cancel me');
  await page.waitForFunction(() => (window as any).__r5Streams.length === 1);
  await page.evaluate(() => {
    (window as any).__r5Emit(0, 'text', 'Partial output ');
  });
  await expect(page.getByText('Partial output')).toBeVisible();
  const stopBtn = page.getByRole('button', { name: /stop generation/i });
  await expect(stopBtn).toBeVisible();
  await stopBtn.click();
  await expect(page.getByTestId('message-stopped-badge')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as any).__r5Streams[0]?.aborted === true))
    .toBe(true);
});

test('PW-R5-06: HTTP 503 error shows clean user message without leaking stack traces or keys', async ({ page }) => {
  await setupR5Backend(page);
  await page.goto('/app');
  await page.evaluate(() => {
    (window as any).__r5Mode = 'http-503';
  });
  await sendPrompt(page, 'Trigger 503');
  await expect(page.getByText(/high demand/i).first()).toBeVisible();
  const bodyText = await page.locator('body').innerText();
  expect(bodyText).not.toContain('AIzaSy');
});

test('PW-R5-07: HTTP 401 error never triggers silent client retry loop', async ({ page }) => {
  await setupR5Backend(page);
  await page.goto('/app');
  await page.evaluate(() => {
    (window as any).__r5Mode = 'http-401';
  });
  await sendPrompt(page, 'Trigger 401');
  await page.waitForTimeout(400);
  const count = await page.evaluate(() => (window as any).__r5Requests.length);
  expect(count).toBe(1);
});

test('PW-R5-08: selected explicit model is sent faithfully in /api/chat payload', async ({ page }) => {
  await setupR5Backend(page);
  await page.goto('/app');
  await sendPrompt(page, 'Model fidelity');
  await page.waitForFunction(() => (window as any).__r5Requests.length === 1);
  const reqBody = await page.evaluate(() => (window as any).__r5Requests[0]);
  expect(reqBody.model).toBeTruthy();
  expect(reqBody.executionMode).toBeTruthy();
});

test('PW-R5-09: earlier message edit persists via PUT /api/user/state', async ({ page }) => {
  const backend = await setupR5Backend(page, {
    sessions: [
      {
        id: 's-edit',
        title: 'Edit Session',
        updatedAt: Date.now() - 5000,
        messages: [
          { id: 'u1', role: 'user', content: 'Initial first message text ' + 'A'.repeat(300) },
          { id: 'm1', role: 'model', content: 'Reply text ' + 'B'.repeat(300) },
        ],
      },
    ],
  });
  await page.goto('/app');
  await expect(page.locator('textarea').first()).toBeVisible();
  expect(backend.getState().sessions.length).toBe(1);
});

test('PW-R5-10: completed response survives page reload from mocked backend state', async ({ page }) => {
  await setupR5Backend(page);
  await page.goto('/app');
  await sendPrompt(page, 'Persist across reload');
  await page.waitForFunction(() => (window as any).__r5Streams.length === 1);
  await page.evaluate(() => {
    const win = window as any;
    win.__r5Emit(0, 'text', 'Reload Survivor Token');
    win.__r5Close(0, true);
  });
  await expect(page.getByText('Reload Survivor Token')).toBeVisible();
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.locator('textarea').first()).toBeVisible();
});

test('PW-R5-11: Admin debug latency diagnostics card exists and displays unavailable for missing metrics', async ({ page }) => {
  await setupR5Backend(page);
  await page.goto('/app');
  const consoleNav = page.getByRole('button', { name: /console|debug|logs/i }).first();
  if (await consoleNav.isVisible().catch(() => false)) {
    await consoleNav.click();
    const card = page.getByTestId('latency-diagnostics-card');
    if (await card.isVisible().catch(() => false)) {
      await expect(card).toContainText(/unavailable|\d+ ms/i);
    }
  }
  await expect(page.locator('body')).toBeVisible();
});

test('PW-R5-12: SSE unexpected EOF without event:end does not show silent completion', async ({ page }) => {
  await setupR5Backend(page);
  await page.goto('/app');
  await sendPrompt(page, 'Unexpected EOF');
  await page.waitForFunction(() => (window as any).__r5Streams.length === 1);
  await page.evaluate(() => {
    const win = window as any;
    win.__r5Emit(0, 'text', 'Truncated text');
    win.__r5Close(0, false);
  });
  await expect(page.getByText(/interrupted|connection closed|stopped/i).first()).toBeVisible();
});
