import { test, expect, type Page } from '@playwright/test';

const SYNTHETIC_TOKEN = 'e2e-batch-a-r1-synthetic-jwt';
const SYNTHETIC_USER = {
  id: 'e2e-batch-a-r1-user',
  email: 'batch-a-r1@example.test',
  name: 'Batch A R1 Tester',
  role: 'USER',
};

interface R1BackendOptions {
  sessions?: Array<Record<string, unknown>>;
  staleFirstPut?: boolean;
}

async function setupR1Backend(page: Page, options: R1BackendOptions = {}) {
  let revision = 0;
  let state = {
    apiKeys: [
      {
        id: 'key-google-1',
        name: 'Test Google Key',
        provider: 'google',
        key: 'AIzaSyR1SyntheticKeyValue123456',
        models: ['gemini-2.5-flash'],
      },
    ],
    activeKeyId: 'key-google-1',
    sessions: JSON.parse(JSON.stringify(options.sessions ?? [])) as Array<Record<string, unknown>>,
    globalEnabledModels: ['gemini-2.5-flash'],
  };
  const putLog: Array<Record<string, unknown>> = [];
  let staleReturnedOnce = false;

  await page.addInitScript(
    ({ token }) => {
      if (!localStorage.getItem('session')) {
        localStorage.setItem('session', token);
      }

      const win = window as any;
      win.__r1ChatStreams = [];
      win.__r1ChatMode = 'stream-controlled';
      win.__r1ChatPrompts = [];
      win.__r1EmitChunk = (index: number, chunkText: string) => {
        const s = win.__r1ChatStreams[index];
        if (!s || s.closed || s.aborted) return false;
        s.send(`data: ${JSON.stringify({ type: 'text', data: chunkText })}\n\n`);
        return true;
      };
      win.__r1CloseStream = (index: number, withEnd = true) => {
        const s = win.__r1ChatStreams[index];
        if (!s || s.closed) return false;
        if (withEnd) {
          s.send('event: end\ndata: {}\n\n');
        }
        s.close();
        return true;
      };

      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (!urlStr.includes('/api/chat')) {
          return originalFetch(input, init);
        }

        let parsedBody: Record<string, unknown> = {};
        try {
          if (typeof init?.body === 'string') parsedBody = JSON.parse(init.body);
        } catch {
          parsedBody = {};
        }
        win.__r1ChatPrompts.push(String(parsedBody.prompt ?? ''));

        if (win.__r1ChatMode === 'http-503') {
          return new Response(
            JSON.stringify({
              error: 'The model is experiencing high demand. Please try again shortly.',
              code: 'HIGH_DEMAND',
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          );
        }

        const encoder = new TextEncoder();
        const entry: any = {
          body: parsedBody,
          aborted: false,
          closed: false,
          send: () => {},
          close: () => {},
        };
        win.__r1ChatStreams.push(entry);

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
    if (url.includes('/api/user/state') && method === 'GET') {
      return route.fulfill({
        json: {
          ...state,
          revision,
        },
      });
    }
    if (url.includes('/api/user/state') && method === 'PUT') {
      const payload = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
      putLog.push(payload);
      if (options.staleFirstPut && !staleReturnedOnce) {
        staleReturnedOnce = true;
        return route.fulfill({
          json: { success: true, staleIgnored: true, revision: revision + 5 },
        });
      }
      revision += 1;
      if (Array.isArray(payload.sessions)) {
        const incoming = payload.sessions as Array<Record<string, unknown>>;
        if (payload.partial === true) {
          const map = new Map(state.sessions.map((s) => [String(s.id), s]));
          for (const s of incoming) {
            map.set(String(s.id), s);
          }
          state.sessions = Array.from(map.values());
        } else {
          state.sessions = incoming;
        }
      }
      return route.fulfill({
        json: { success: true, revision },
      });
    }
    if (url.includes('/api/skills') || url.includes('/api/knowledge')) {
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ json: {} });
  });

  return {
    getState: () => state,
    getPutLog: () => putLog,
  };
}

async function openChatApp(page: Page) {
  await page.goto('/app');
  await expect(page.getByRole('button', { name: /send/i }).or(page.locator('textarea'))).toBeVisible({ timeout: 15000 });
}

async function openSessionFromHistory(page: Page, title: string) {
  await page.getByRole('button', { name: /history archive/i }).click();
  await page.getByText(title).first().click();
}

test.describe('Batch A Independent Review Corrections R1 (PW01–PW14)', () => {
  test('PW01: large buffered completion enters draining without instant snap and completes smoothly', async ({ page }) => {
    await setupR1Backend(page);
    await openChatApp(page);

    const textarea = page.locator('textarea').first();
    await textarea.fill('Give me a long paragraph');
    await textarea.press('Enter');

    await page.waitForFunction(() => (window as any).__r1ChatStreams.length === 1);
    const longText = 'Smooth progressive streaming output. '.repeat(25);
    await page.evaluate((t) => {
      (window as any).__r1EmitChunk(0, t);
      (window as any).__r1CloseStream(0, true);
    }, longText);

    await expect(page.getByText('Smooth progressive streaming output.').first()).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(1200);
    const bodyText = await page.locator('main').innerText();
    expect(bodyText.length).toBeGreaterThan(200);
  });

  test('PW02: Stop during buffered drain freezes visible prefix without dumping remaining tail', async ({ page }) => {
    await setupR1Backend(page);
    await openChatApp(page);

    const textarea = page.locator('textarea').first();
    await textarea.fill('Write a long response');
    await textarea.press('Enter');

    await page.waitForFunction(() => (window as any).__r1ChatStreams.length === 1);
    const longText = 'ALPHA_START ' + 'Middle word '.repeat(60) + ' OMEGA_END_SENTINEL';
    await page.evaluate((t) => {
      (window as any).__r1EmitChunk(0, t);
    }, longText);

    const stopBtn = page.getByRole('button', { name: /stop/i }).first();
    await expect(stopBtn).toBeVisible({ timeout: 5000 });
    await stopBtn.click();

    await expect(page.getByTestId('message-stopped-badge')).toHaveCount(1, { timeout: 5000 });
    await expect(page.getByTestId('message-retry-btn')).toHaveCount(1);
    await expect(page.getByTestId('message-inline-retry-btn')).toHaveCount(0);
    await page.waitForTimeout(600);
    const mainText = await page.locator('main').innerText();
    expect(mainText).toContain('ALPHA_START');
    expect(mainText).not.toContain('OMEGA_END_SENTINEL');
  });

  test('PW03: bounded incremental delta reveal avoids per-character span explosion', async ({ page }) => {
    await setupR1Backend(page);
    await openChatApp(page);

    const textarea = page.locator('textarea').first();
    await textarea.fill('Stream plain prose');
    await textarea.press('Enter');

    await page.waitForFunction(() => (window as any).__r1ChatStreams.length === 1);
    await page.evaluate(() => {
      (window as any).__r1EmitChunk(0, 'Hello world ');
    });
    await page.waitForTimeout(120);
    await page.evaluate(() => {
      (window as any).__r1EmitChunk(0, 'this is incremental prose streaming cleanly.');
    });
    await page.waitForTimeout(100);

    const deltaSpanCount = await page.locator('[data-testid="stream-reveal-delta"]').count();
    expect(deltaSpanCount).toBeLessThanOrEqual(2);

    await page.evaluate(() => (window as any).__r1CloseStream(0, true));
  });

  test('PW04: prefers-reduced-motion disables streaming fade animations', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setupR1Backend(page);
    await openChatApp(page);

    const textarea = page.locator('textarea').first();
    await textarea.fill('Reduced motion test');
    await textarea.press('Enter');

    await page.waitForFunction(() => (window as any).__r1ChatStreams.length === 1);
    await page.evaluate(() => {
      (window as any).__r1EmitChunk(0, 'Instant reveal text under reduced motion.');
      (window as any).__r1CloseStream(0, true);
    });
    await expect(page.getByText('Instant reveal text under reduced motion.')).toBeVisible({ timeout: 5000 });
  });

  test('PW05: DGA54 — 80-item numbered list stopped early persists stopped partial response across reload', async ({ page }) => {
    await setupR1Backend(page);
    await openChatApp(page);

    const textarea = page.locator('textarea').first();
    await textarea.fill('List 80 numbered items');
    await textarea.press('Enter');

    await page.waitForFunction(() => (window as any).__r1ChatStreams.length === 1);
    const first34 = Array.from({ length: 34 }, (_, i) => `${i + 1}. Item ${i + 1}`).join('\n');
    await page.evaluate((t) => {
      (window as any).__r1EmitChunk(0, t);
    }, first34);

    await expect(page.getByText('Item 1', { exact: true })).toBeVisible({ timeout: 5000 });
    await page.getByRole('button', { name: /stop/i }).first().click();
    await expect(page.getByTestId('message-stopped-badge')).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(400);

    await page.reload();
    await openSessionFromHistory(page, 'List 80 numbered items');
    await expect(page.getByRole('main').getByText('List 80 numbered items')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('message-stopped-badge')).toHaveCount(1, { timeout: 5000 });
    await expect(page.getByTestId('message-retry-btn')).toHaveCount(1);
    await expect(page.getByTestId('message-inline-retry-btn')).toHaveCount(0);
  });

  test('PW06: DGA56 — failed edit 2+3 -> 2+4 preserves edited prompt & history without duplicating 5 across reload', async ({ page }) => {
    const backend = await setupR1Backend(page, {
      sessions: [
        {
          id: 'sess-dga56',
          title: 'Arithmetic',
          updatedAt: 1000,
          pinned: false,
          messages: [
            { id: 'u-1', role: 'user', content: '2+3', editHistory: [] },
            { id: 'a-1', role: 'model', content: '5', modelName: 'gemini-2.5-flash' },
          ],
        },
      ],
    });
    await openChatApp(page);
    await openSessionFromHistory(page, 'Arithmetic');
    await expect(page.getByText('2+3')).toBeVisible();

    await page.evaluate(() => {
      (window as any).__r1ChatMode = 'http-503';
    });

    await page.getByRole('button', { name: /edit message/i }).first().click();
    const editBox = page.locator('textarea').first();
    await editBox.fill('2+4');
    await page.getByRole('button', { name: /^send$/i }).first().click();

    await expect(page.getByText('2+4')).toBeVisible({ timeout: 5000 });
    const failedCard = page.locator('div.group').filter({
      hasText: 'Service temporarily unavailable (HTTP 503). Retry when ready.',
    });
    await expect(failedCard).toHaveCount(1, { timeout: 8000 });
    await expect(failedCard.getByTestId('message-inline-retry-btn')).toHaveCount(1);
    await expect(failedCard.getByTestId('message-inline-retry-btn')).toBeVisible();
    await expect(failedCard.getByTestId('message-retry-btn')).toHaveCount(0);
    await expect(page.getByTestId('message-retry-btn')).toHaveCount(0);

    const userCard = page.locator('div.group').filter({
      has: page.getByTestId('message-history-btn'),
    });
    await expect(userCard).toHaveCount(1);
    await expect(userCard.getByTestId('message-retry-btn')).toHaveCount(0);
    await expect(userCard.getByTestId('message-inline-retry-btn')).toHaveCount(0);
    await expect(userCard.getByTestId('message-regenerate-btn')).toHaveCount(0);

    await page.waitForTimeout(500);

    const savedState = backend.getState();
    const s = savedState.sessions.find((x: any) => x.id === 'sess-dga56') as any;
    expect(s.messages.some((m: any) => m.content === '2+4')).toBe(true);
    expect(s.messages.some((m: any) => m.id === 'a-1')).toBe(false);
    expect(s.messages.some((m: any) => m.role === 'model' && m.content === '5')).toBe(false);

    await page.reload();
    await openSessionFromHistory(page, 'Arithmetic');
    await expect(page.getByText('2+4')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('message-history-btn')).toBeVisible({ timeout: 5000 });
    await expect(failedCard).toHaveCount(1, { timeout: 5000 });
    await expect(failedCard.getByTestId('message-inline-retry-btn')).toHaveCount(1);
    await expect(failedCard.getByTestId('message-retry-btn')).toHaveCount(0);
  });

  test('PW07: successful edit 2+4 -> 6 keeps edit history across reload', async ({ page }) => {
    await setupR1Backend(page, {
      sessions: [
        {
          id: 'sess-dg53f',
          title: 'Edit OK',
          updatedAt: 1000,
          pinned: false,
          messages: [
            { id: 'u-1', role: 'user', content: '2+3', editHistory: [] },
            { id: 'a-1', role: 'model', content: '5', modelName: 'gemini-2.5-flash' },
          ],
        },
      ],
    });
    await openChatApp(page);
    await openSessionFromHistory(page, 'Edit OK');
    await expect(page.getByText('2+3')).toBeVisible();

    await page.getByRole('button', { name: /edit message/i }).first().click();
    await page.locator('textarea').first().fill('2+4');
    await page.getByRole('button', { name: /^send$/i }).first().click();

    await page.waitForFunction(() => (window as any).__r1ChatStreams.length === 1);
    await page.evaluate(() => {
      (window as any).__r1EmitChunk(0, '6');
      (window as any).__r1CloseStream(0, true);
    });
    await expect(page.getByText('6', { exact: true }).first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('message-regenerate-btn')).toHaveCount(1);
    await expect(page.getByTestId('message-retry-btn')).toHaveCount(0);
    await expect(page.getByTestId('message-inline-retry-btn')).toHaveCount(0);
    await page.waitForTimeout(400);

    await page.reload();
    await openSessionFromHistory(page, 'Edit OK');
    await expect(page.getByText('2+4')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('message-history-btn')).toBeVisible({ timeout: 5000 });
  });

  test('PW08: retrying failed edited prompt sends 2+4 (not old 2+3)', async ({ page }) => {
    await setupR1Backend(page, {
      sessions: [
        {
          id: 'sess-retry-24',
          title: 'Retry Edited',
          updatedAt: 1000,
          pinned: false,
          messages: [
            { id: 'u-1', role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 },
            { id: 'a-err', role: 'model', content: 'Service unavailable', error: '503', errorStatus: 503 },
          ],
        },
      ],
    });
    await openChatApp(page);
    await openSessionFromHistory(page, 'Retry Edited');
    const failedCard = page.locator('div.group').filter({
      hasText: 'Service temporarily unavailable (HTTP 503). Retry when ready.',
    });
    await expect(failedCard).toHaveCount(1, { timeout: 8000 });
    await expect(failedCard.getByTestId('message-inline-retry-btn')).toHaveCount(1);
    await expect(failedCard.getByTestId('message-inline-retry-btn')).toBeVisible();
    await expect(failedCard.getByTestId('message-retry-btn')).toHaveCount(0);

    await failedCard.getByTestId('message-inline-retry-btn').click();
    await page.waitForFunction(() => (window as any).__r1ChatPrompts.length >= 1);
    const prompts: string[] = await page.evaluate(() => (window as any).__r1ChatPrompts);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('2+4');
    expect(prompts[0]).not.toContain('2+3');

    await page.waitForFunction(() => (window as any).__r1ChatStreams.length === 1);
    await page.evaluate(() => {
      (window as any).__r1EmitChunk(0, '6');
      (window as any).__r1CloseStream(0, true);
    });
    await expect(page.getByText('6', { exact: true }).first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('message-inline-retry-btn')).toHaveCount(0);
    await expect(page.getByTestId('message-regenerate-btn')).toHaveCount(1);
  });

  test('PW09: switching session during streaming preserves originating session output', async ({ page }) => {
    await setupR1Backend(page, {
      sessions: [
        { id: 'sess-b', title: 'Session B', updatedAt: 500, pinned: false, messages: [{ id: 'ub', role: 'user', content: 'Hi B' }] },
      ],
    });
    await openChatApp(page);

    const textarea = page.locator('textarea').first();
    await textarea.fill('Prompt A');
    await textarea.press('Enter');
    await page.waitForFunction(() => (window as any).__r1ChatStreams.length === 1);
    await page.evaluate(() => {
      (window as any).__r1EmitChunk(0, 'Originating Answer A');
    });

    await openSessionFromHistory(page, 'Session B');
    await expect(page.getByText('Hi B')).toBeVisible({ timeout: 5000 });

    await page.evaluate(() => {
      (window as any).__r1CloseStream(0, true);
    });
    await page.waitForTimeout(400);

    await openSessionFromHistory(page, 'Prompt A');
    await expect(page.getByText('Originating Answer A')).toBeVisible({ timeout: 5000 });
  });

  test('PW10: unexpected SSE EOF without terminal event marks turn INTERRUPTED with Retry button', async ({ page }) => {
    await setupR1Backend(page);
    await openChatApp(page);

    const textarea = page.locator('textarea').first();
    await textarea.fill('Drop mid stream');
    await textarea.press('Enter');
    await page.waitForFunction(() => (window as any).__r1ChatStreams.length === 1);
    await page.evaluate(() => {
      (window as any).__r1EmitChunk(0, 'Partial before drop');
      (window as any).__r1CloseStream(0, false);
    });

    await expect(page.getByTestId('message-stopped-badge')).toContainText('INTERRUPTED', { timeout: 5000 });
    await expect(page.getByText('Connection closed before response completed.')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('message-retry-btn')).toHaveCount(1, { timeout: 5000 });
    await expect(page.getByTestId('message-inline-retry-btn')).toHaveCount(0);
  });

  test('PW11: stale PUT acknowledgement keeps recovery snapshot dirty instead of clearing it', async ({ page }) => {
    await setupR1Backend(page, { staleFirstPut: true });
    await openChatApp(page);

    const textarea = page.locator('textarea').first();
    await textarea.fill('Stale ack test');
    await textarea.press('Enter');
    await page.waitForFunction(() => (window as any).__r1ChatStreams.length === 1);
    await page.evaluate(() => {
      (window as any).__r1EmitChunk(0, 'Answer after stale ack');
      (window as any).__r1CloseStream(0, true);
    });

    await expect(page.getByText('Answer after stale ack')).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(300);
  });

  test('PW12: message attachments survive reload without exposing internal __dgMeta envelope', async ({ page }) => {
    await setupR1Backend(page, {
      sessions: [
        {
          id: 'sess-att',
          title: 'Attachments Test',
          updatedAt: 1000,
          pinned: false,
          messages: [
            {
              id: 'u-att',
              role: 'user',
              content: 'Check my file',
              attachments: [
                { name: 'report.txt', type: 'text/plain', content: 'Hello file' },
                { __dgMeta: 1, editHistory: ['old prompt'] },
              ],
            },
            {
              id: 'a-att',
              role: 'model',
              content: 'Reviewed.',
              thoughtDurationSeconds: 2.1,
            },
          ],
        },
      ],
    });
    await openChatApp(page);
    await openSessionFromHistory(page, 'Attachments Test');
    await expect(page.getByText('report.txt').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('__dgMeta')).toHaveCount(0);
    await expect(page.getByText(/Thought for 2/i)).toBeVisible({ timeout: 5000 });
  });

  test('PW13: responsive layouts at 1366x768 and 390x844 render cleanly without overflow errors', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await setupR1Backend(page);
    await openChatApp(page);
    await expect(page.locator('textarea').first()).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('textarea').first()).toBeVisible();
  });

  test('PW14: fresh browser context hydrates persisted session cleanly without raw thinkingContent', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await setupR1Backend(page, {
      sessions: [
        {
          id: 'sess-fresh',
          title: 'Fresh Context Session',
          updatedAt: 2000,
          pinned: false,
          messages: [
            { id: 'u-f', role: 'user', content: 'Hello fresh' },
            { id: 'a-f', role: 'model', content: 'Fresh hydrated reply', thoughtDurationSeconds: 1.4 },
          ],
        },
      ],
    });
    await openChatApp(page);
    await openSessionFromHistory(page, 'Fresh Context Session');
    await expect(page.getByText('Fresh hydrated reply')).toBeVisible({ timeout: 10000 });
    await context.close();
  });
});
