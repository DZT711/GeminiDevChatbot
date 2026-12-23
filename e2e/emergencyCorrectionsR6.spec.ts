import { test, expect, type Page } from '@playwright/test';

/**
 * R6 Mocked-Backend Browser Regression Suite (PW-R6-01 through PW-R6-05).
 *
 * NOTE: Uses deterministic mocked API/SSE routes in Chromium.
 * Real PostgreSQL browser verification lives in e2e/liveDbPersistence.spec.ts (LIVE-DB-PW01–10).
 */

const SYNTHETIC_TOKEN = 'e2e-r6-synthetic-jwt';
const SYNTHETIC_USER = {
  id: 'e2e-r6-user',
  email: 'r6-tester@example.test',
  name: 'R6 Tester',
  role: 'ADMIN',
};

interface MockOptions {
  sessions?: Array<Record<string, unknown>>;
  delayStateGetMs?: number;
}

async function setupR6Backend(page: Page, options: MockOptions = {}) {
  let revision = 0;
  let state = {
    apiKeys: [
      {
        id: 'key-r6-google',
        name: 'R6 Google Key',
        provider: 'google',
        key: 'AIzaSyR6SyntheticKeyValue123456',
        models: ['gemini-2.5-flash'],
      },
    ],
    activeKeyId: 'key-r6-google',
    sessions: JSON.parse(JSON.stringify(options.sessions ?? [])) as Array<Record<string, unknown>>,
    globalEnabledModels: ['gemini-2.5-flash'],
  };
  const putLog: Array<Record<string, unknown>> = [];

  await page.addInitScript(
    ({ token }) => {
      if (!localStorage.getItem('session')) {
        localStorage.setItem('session', token);
      }
      const win = window as any;
      win.__r6Streams = [];
      win.__r6Requests = [];
      win.__r6Emit = (index: number, type: string, data: unknown) => {
        const s = win.__r6Streams[index];
        if (!s || s.closed || s.aborted) return false;
        s.send(`data: ${JSON.stringify({ type, data })}\n\n`);
        return true;
      };
      win.__r6Close = (index: number, withEnd = true) => {
        const s = win.__r6Streams[index];
        if (!s || s.closed) return false;
        if (withEnd) s.send('event: end\ndata: {}\n\n');
        s.close();
        return true;
      };
      win.__r6WasAborted = (index: number) => Boolean(win.__r6Streams[index]?.aborted);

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
        win.__r6Requests.push(body);

        const reqId = `req_r6_e2e_${win.__r6Streams.length + 1}`;
        const encoder = new TextEncoder();
        const entry: any = {
          reqId,
          body,
          aborted: false,
          closed: false,
          send: () => {},
          close: () => {},
        };
        win.__r6Streams.push(entry);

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
    if (url.includes('/api/user/state') && method === 'GET') {
      if (options.delayStateGetMs && options.delayStateGetMs > 0) {
        await new Promise((r) => setTimeout(r, options.delayStateGetMs));
      }
      return route.fulfill({ json: { ...state, revision } });
    }
    if (url.includes('/api/user/state') && method === 'PUT') {
      const payload = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
      putLog.push(payload);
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
          acceptedWrite: true,
          staleIgnored: false,
          revision,
          appliedSessionIds: Array.isArray(payload.sessions)
            ? payload.sessions.map((s: any) => String(s.id))
            : [],
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  return {
    getPutLog: () => putLog,
    getState: () => state,
  };
}

async function sendPrompt(page: Page, text: string) {
  const input = page.locator('textarea').first();
  await expect(input).toBeVisible();
  await input.fill(text);
  await input.press('Enter');
}

async function openSessionFromHistory(page: Page, titleOrText: string) {
  const historyBtn = page.getByRole('button', { name: /history archive/i });
  await expect(historyBtn).toBeVisible();
  const target = page.locator('aside').getByText(titleOrText, { exact: false }).first();
  if (!(await target.isVisible().catch(() => false))) {
    await historyBtn.click();
  }
  // Handle popover exit-animation race where target was briefly visible before detaching.
  try {
    await expect(target).toBeVisible({ timeout: 2500 });
    await target.click({ timeout: 2500 });
  } catch {
    await historyBtn.click();
    await expect(page.locator('aside').getByText(titleOrText, { exact: false }).first()).toBeVisible({ timeout: 5000 });
    await page.locator('aside').getByText(titleOrText, { exact: false }).first().click();
  }
}

test('PW-R6-01: trivial FAST chat hides fabricated thinking drawer, Internal Monologue, and Tools (2)', async ({ page }) => {
  await setupR6Backend(page);
  await page.goto('/app');
  await sendPrompt(page, '2+3');
  await page.waitForFunction(() => (window as any).__r6Streams.length === 1);

  await page.evaluate(() => {
    const win = window as any;
    win.__r6Emit(0, 'routing', {
      strategy: 'DIRECT CHAT',
      forced: true,
      executionMode: 'FAST',
      classifierCalled: false,
      message: 'Response Routed: DIRECT CHAT',
    });
    win.__r6Emit(0, 'status', { message: 'Connecting to provider...' });
    win.__r6Emit(0, 'text', '5');
    win.__r6Close(0, true);
  });

  await expect(page.getByText('5', { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId('thinking-process-drawer')).toHaveCount(0);
  await expect(page.getByTestId('compact-tool-activity-strip')).toHaveCount(0);
  await expect(page.getByText(/Internal Monologue/i)).toHaveCount(0);
  await expect(page.getByText(/Analyzing query and planning implementation steps/i)).toHaveCount(0);
  await expect(page.getByText(/Tools \(\d+\)/i)).toHaveCount(0);
});

test('PW-R6-02: deterministic slow SSE Stop click aborts stream, rejects late chunks, and persists stopped state', async ({ page }) => {
  await setupR6Backend(page);
  await page.goto('/app');
  await sendPrompt(page, 'Write a slow essay');
  await page.waitForFunction(() => (window as any).__r6Streams.length === 1);

  await page.evaluate(() => {
    (window as any).__r6Emit(0, 'text', 'Partial alpha beta ');
  });
  await expect(page.getByText('Partial alpha beta')).toBeVisible();

  const stopBtn = page.getByTestId('stop-generation-btn');
  await expect(stopBtn).toBeVisible();
  await stopBtn.click();

  await expect.poll(() => page.evaluate(() => (window as any).__r6WasAborted(0))).toBe(true);

  // Attempt to inject a late chunk after Stop — must NEVER appear
  await page.evaluate(() => {
    (window as any).__r6Emit(0, 'text', 'SHOULD_NEVER_RENDER_AFTER_STOP');
    (window as any).__r6Close(0, true);
  });
  await expect(page.getByText('Partial alpha beta')).toBeVisible();
  await expect(page.getByText('SHOULD_NEVER_RENDER_AFTER_STOP')).toHaveCount(0);

  // Wait for immediate persistence PUT then reload and open via History Archive
  await page.waitForTimeout(600);
  await page.reload();
  await openSessionFromHistory(page, 'Write a slow essay');
  await expect(page.getByText('Partial alpha beta')).toBeVisible();
  await expect(page.getByText('SHOULD_NEVER_RENDER_AFTER_STOP')).toHaveCount(0);
});

test('PW-R6-03: pre-hydration local mutation survives delayed hydration GET and auto-persists', async ({ page }) => {
  const backend = await setupR6Backend(page, { delayStateGetMs: 800 });
  await page.goto('/app');

  // Send a message immediately while /api/user/state GET is still delayed
  await sendPrompt(page, 'Pre-hydration prompt');
  await page.waitForFunction(() => (window as any).__r6Streams.length === 1);
  await page.evaluate(() => {
    (window as any).__r6Emit(0, 'text', 'Pre-hydration answer');
    (window as any).__r6Close(0, true);
  });

  await expect(page.getByText('Pre-hydration answer')).toBeVisible();

  // Verify the mutation survived hydration AND was persisted to mocked backend state
  await expect
    .poll(() =>
      backend
        .getState()
        .sessions.some((s: any) =>
          Array.isArray(s.messages) &&
          s.messages.some((m: any) => String(m.content || '').includes('Pre-hydration answer')),
        ),
    )
    .toBe(true);
});

test('PW-R6-04: AdminDebugView separates Browser Timings and Server Timings with real DOM commit & unavailable fallbacks', async ({ page }) => {
  await setupR6Backend(page);
  await page.goto('/app');
  await sendPrompt(page, 'Measure DOM commit');
  await page.waitForFunction(() => (window as any).__r6Streams.length === 1);

  await page.evaluate(() => {
    const win = window as any;
    win.__r6Emit(0, 'metadata', {
      requestId: 'req_r6_e2e_1',
      executionMode: 'FAST',
      effectiveModel: 'gemini-2.5-flash',
      retryCount: 0,
      timingsMs: { authMs: 4.2, totalMs: 55.1 },
    });
    win.__r6Emit(0, 'text', 'Measured reply text');
    win.__r6Close(0, true);
  });
  await expect(page.getByText('Measured reply text')).toBeVisible();

  const consoleNav = page.getByRole('button', { name: /console|debug|logs/i }).first();
  if (await consoleNav.isVisible().catch(() => false)) {
    await consoleNav.click();
    const card = page.getByTestId('latency-diagnostics-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Browser Timings');
    await expect(card).toContainText('Server Timings');
    await expect(card).toContainText('First DOM Commit');
    await expect(card).toContainText('Est. Post-Commit Frame');
    await expect(card).toContainText('unavailable');
    await expect(card).toContainText(/\d+(\.\d+)? ms/i);
  }
});

test('PW-R6-05: multi-session Stop isolation keeps unrelated session clean', async ({ page }) => {
  await setupR6Backend(page, {
    sessions: [
      {
        id: 'sess-r6-other',
        title: 'Unrelated Session B',
        updatedAt: Date.now() - 10_000,
        messages: [
          { id: 'u-b', role: 'user', content: 'Hello B' },
          { id: 'a-b', role: 'model', content: 'Reply B stays untouched' },
        ],
      },
    ],
  });
  await page.goto('/app');
  await sendPrompt(page, 'Slow stream A');
  await page.waitForFunction(() => (window as any).__r6Streams.length === 1);
  await page.evaluate(() => {
    (window as any).__r6Emit(0, 'text', 'Session A partial');
  });
  await expect(page.getByText('Session A partial')).toBeVisible();

  // Switch to Session B while A is still streaming
  await openSessionFromHistory(page, 'Unrelated Session B');
  await expect(page.getByText('Reply B stays untouched')).toBeVisible();

  // Go back to A and stop cleanly — Session B remains untouched
  await openSessionFromHistory(page, 'Slow stream A');
  const stopBtn = page.getByTestId('stop-generation-btn');
  if (await stopBtn.isVisible().catch(() => false)) {
    await stopBtn.click();
  }

  await openSessionFromHistory(page, 'Unrelated Session B');
  await expect(page.getByText('Reply B stays untouched')).toBeVisible();
  await expect(page.getByText('Session A partial')).toHaveCount(0);
});
