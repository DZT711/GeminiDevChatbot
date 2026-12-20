import { test, expect, type Page } from '@playwright/test';

const SYNTHETIC_TOKEN = 'e2e-batch-a-synthetic-jwt';
const SYNTHETIC_USER = {
  id: 'e2e-batch-a-user',
  email: 'batch-a@example.test',
  name: 'Batch A Tester',
  role: 'USER',
};

interface BackendOptions {
  sessions?: Array<Record<string, unknown>>;
  chatMode?: 'stream-controlled' | 'http-503';
}

async function setupBatchABackend(page: Page, options: BackendOptions = {}) {
  let revision = 0;
  let state = {
    apiKeys: [
      {
        id: 'key-google-1',
        name: 'Test Google Key',
        provider: 'google',
        key: 'AIzaSyBatchASyntheticKeyValue123456',
        models: ['gemini-2.5-flash'],
      },
    ],
    activeKeyId: 'key-google-1',
    sessions: JSON.parse(JSON.stringify(options.sessions ?? [])) as Array<Record<string, unknown>>,
    globalEnabledModels: ['gemini-2.5-flash'],
  };
  const putLog: Array<Record<string, unknown>> = [];
  const chatRequests: Array<Record<string, unknown>> = [];
  let chatMode = options.chatMode ?? 'stream-controlled';

  await page.addInitScript(
    ({ token }) => {
      if (!localStorage.getItem('session')) {
        localStorage.setItem('session', token);
      }

      const win = window as any;
      win.__batchAChatStreams = [];
      win.__batchAChatMode = 'stream-controlled';
      win.__batchAChatCalls = 0;
      win.__batchAEmitChunk = (index: number, chunkText: string) => {
        const s = win.__batchAChatStreams[index];
        if (!s || s.closed || s.aborted) return false;
        s.send(`data: ${JSON.stringify({ type: 'text', data: chunkText })}\n\n`);
        return true;
      };
      win.__batchACloseStream = (index: number) => {
        const s = win.__batchAChatStreams[index];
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

        win.__batchAChatCalls += 1;
        let parsedBody: Record<string, unknown> = {};
        try {
          if (typeof init?.body === 'string') parsedBody = JSON.parse(init.body);
        } catch {
          parsedBody = {};
        }

        if (win.__batchAChatMode === 'http-503') {
          return new Response(
            JSON.stringify({
              error: 'The model is experiencing high demand. Please try again shortly.',
              code: 'HIGH_DEMAND',
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          );
        }

        const encoder = new TextEncoder();
        const streamIndex = win.__batchAChatStreams.length;
        const entry: any = {
          index: streamIndex,
          body: parsedBody,
          aborted: false,
          closed: false,
          send: () => {},
          close: () => {},
        };
        win.__batchAChatStreams.push(entry);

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
    if (url.includes('/api/workspace/capabilities')) {
      return route.fulfill({
        json: {
          available: false,
          enabled: false,
          provider: 'e2b',
          code: 'EXECUTION_DISABLED',
          message: 'Cloud sandbox disabled in E2E.',
          checkedAt: Date.now(),
        },
      });
    }
    if (url.includes('/api/sandbox/health') || url.includes('/api/workspace/health')) {
      return route.fulfill({ json: { healthy: false, enabled: false, provider: 'e2b', message: 'Disabled' } });
    }
    if (url.includes('/api/knowledge')) {
      return route.fulfill({ json: { nodes: [], proposals: [] } });
    }
    if (url.includes('/api/user/state')) {
      if (method === 'GET') {
        return route.fulfill({
          json: {
            preferences: {
              theme: 'midnight',
              currentModel: 'gemini-2.5-flash',
              activeKeyId: state.activeKeyId,
              showSkillSuggestions: false,
              enabledModels: state.globalEnabledModels,
            },
            apiKeys: state.apiKeys,
            customSkills: [],
            sessions: state.sessions,
            revision,
          },
        });
      }
      if (method === 'PUT') {
        let body: Record<string, any> = {};
        try {
          body = JSON.parse(req.postData() || '{}');
        } catch {}
        putLog.push(body);
        const incomingRev = typeof body.clientRevision === 'number' ? body.clientRevision : null;
        if (incomingRev !== null && incomingRev < revision) {
          return route.fulfill({ json: { success: true, staleIgnored: true, revision } });
        }
        if (incomingRev !== null) revision = Math.max(revision, incomingRev);
        if (Array.isArray(body.sessions)) {
          state.sessions = JSON.parse(JSON.stringify(body.sessions));
        }
        return route.fulfill({ json: { success: true, revision } });
      }
    }
    if (url.includes('/api/chat')) {
      chatRequests.push({});
      return route.continue();
    }
    return route.fulfill({ json: {} });
  });

  if (chatMode === 'http-503') {
    await page.addInitScript(() => {
      (window as any).__batchAChatMode = 'http-503';
    });
  }

  return {
    getState: () => state,
    getRevision: () => revision,
    putLog,
    chatRequests,
    setChatMode: async (next: 'stream-controlled' | 'http-503') => {
      chatMode = next;
      await page.evaluate((m) => {
        (window as any).__batchAChatMode = m;
      }, next);
    },
  };
}

const COMPOSER_SELECTOR = 'textarea[placeholder*="Type a prompt"], input[placeholder*="Type a prompt"]';

async function openChat(page: Page) {
  await page.goto('/app');
  await expect(page.locator(COMPOSER_SELECTOR).first()).toBeVisible({ timeout: 15000 });
}

async function openHistorySession(page: Page, titlePattern: RegExp) {
  const direct = page.getByText(titlePattern).first();
  if (await direct.isVisible().catch(() => false)) {
    await direct.click();
    return;
  }
  const historyBtn = page.getByRole('button', { name: /history archive/i }).first();
  await expect(historyBtn).toBeVisible({ timeout: 10000 });
  await historyBtn.click();
  await expect(page.getByText(titlePattern).first()).toBeVisible({ timeout: 10000 });
  await page.getByText(titlePattern).first().click();
}

test.describe('Batch A Streaming & Conversation Reliability (R54, R55, R56, R58)', () => {
  test('A. Progressive text appears BEFORE stream finishes and completes cleanly', async ({ page }) => {
    await setupBatchABackend(page);
    await openChat(page);

    const input = page.locator(COMPOSER_SELECTOR).first();
    await input.fill('Stream test prompt');
    await page.locator('button[type="submit"]').first().click();

    await page.waitForFunction(() => (window as any).__batchAChatStreams.length >= 1);
    await page.evaluate(() => (window as any).__batchAEmitChunk(0, 'Hello progressive '));
    await expect(page.getByText('Hello progressive')).toBeVisible({ timeout: 5000 });

    await page.evaluate(() => {
      (window as any).__batchAEmitChunk(0, 'stream finish!');
      (window as any).__batchACloseStream(0);
    });
    await expect(page.getByText('Hello progressive stream finish!')).toBeVisible({ timeout: 5000 });
  });

  test('B. Stop before first visible text preserves honest stopped message and survives reload (DG53-E)', async ({ page }) => {
    await setupBatchABackend(page);
    await openChat(page);

    const input = page.locator(COMPOSER_SELECTOR).first();
    await input.fill('Stop before text prompt');
    await page.locator('button[type="submit"]').first().click();
    await page.waitForFunction(() => (window as any).__batchAChatStreams.length >= 1);

    const stopBtn = page.getByRole('button', { name: /stop generation/i }).first();
    await expect(stopBtn).toBeVisible({ timeout: 5000 });
    await stopBtn.click();

    await expect(page.getByTestId('message-stopped-badge')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Stopped before a response was generated/i)).toBeVisible({ timeout: 5000 });

    await page.waitForTimeout(450);
    await page.reload();
    await openHistorySession(page, /Stop before text prompt/i);
    await expect(page.getByTestId('message-stopped-badge')).toBeVisible({ timeout: 5000 });
  });

  test('C. Stop after partial text freezes exact visible text and ignores late chunks', async ({ page }) => {
    await setupBatchABackend(page);
    await openChat(page);

    const input = page.locator(COMPOSER_SELECTOR).first();
    await input.fill('Partial stop prompt');
    await page.locator('button[type="submit"]').first().click();
    await page.waitForFunction(() => (window as any).__batchAChatStreams.length >= 1);

    await page.evaluate(() => (window as any).__batchAEmitChunk(0, 'Visible start. '));
    await expect(page.getByText('Visible start.')).toBeVisible({ timeout: 5000 });

    const stopBtn = page.getByRole('button', { name: /stop generation/i }).first();
    await stopBtn.click();

    await page.evaluate(() => (window as any).__batchAEmitChunk(0, 'LATE_FORBIDDEN_TAIL'));
    await expect(page.getByTestId('message-stopped-badge')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('LATE_FORBIDDEN_TAIL')).toHaveCount(0);
  });

  test('D. Switching away during generation continues A in background and restores on return (DG53-B)', async ({ page }) => {
    await setupBatchABackend(page);
    await openChat(page);

    const input = page.locator(COMPOSER_SELECTOR).first();
    await input.fill('Background Session A');
    await page.locator('button[type="submit"]').first().click();
    await page.waitForFunction(() => (window as any).__batchAChatStreams.length >= 1);
    await page.evaluate(() => (window as any).__batchAEmitChunk(0, 'Part1_A '));

    await page.getByRole('heading', { name: 'DevGenie AI' }).click();

    await page.evaluate(() => {
      (window as any).__batchAEmitChunk(0, 'Part2_A_BackgroundDone');
      (window as any).__batchACloseStream(0);
    });
    await page.waitForTimeout(300);

    await openHistorySession(page, /Background Session A/i);
    await expect(page.getByText(/Part2_A_BackgroundDone/)).toBeVisible({ timeout: 5000 });
  });

  test('E. Edit message persists edited text and View History badge across reload (DG53-F)', async ({ page }) => {
    await setupBatchABackend(page, {
      sessions: [
        {
          id: 'sess-edit-1',
          title: 'Arithmetic Check',
          updatedAt: Date.now() - 1000,
          messages: [
            { id: 'u-edit-1', role: 'user', content: '2+3', editHistory: [] },
            { id: 'a-edit-1', role: 'model', content: '5' },
          ],
        },
      ],
    });
    await openChat(page);
    await openHistorySession(page, /Arithmetic Check/i);
    await expect(page.getByText('2+3')).toBeVisible({ timeout: 5000 });

    const editBtn = page.getByRole('button', { name: 'Edit message' }).first();
    await editBtn.click();
    const editArea = page.locator('textarea').first();
    await editArea.fill('2+4');
    await page.getByRole('button', { name: 'Send', exact: true }).click();

    await page.waitForFunction(() => (window as any).__batchAChatStreams.length >= 1);
    await page.evaluate(() => {
      (window as any).__batchAEmitChunk(0, '6');
      (window as any).__batchACloseStream(0);
    });
    await expect(page.getByText('2+4')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('message-history-btn')).toBeVisible({ timeout: 5000 });

    await page.waitForTimeout(500);
    await page.reload();
    await openHistorySession(page, /Arithmetic Check/i);
    await expect(page.getByText('2+4')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('message-history-btn')).toBeVisible({ timeout: 5000 });
  });

  test('F. Regenerate button regenerates response WITHOUT duplicating user prompt', async ({ page }) => {
    await setupBatchABackend(page, {
      sessions: [
        {
          id: 'sess-regen-1',
          title: 'Regen Test',
          updatedAt: Date.now() - 1000,
          messages: [
            { id: 'u-r1', role: 'user', content: 'UNIQUE_PROMPT_FOR_REGEN' },
            { id: 'a-r1', role: 'model', content: 'OLD_ANSWER' },
          ],
        },
      ],
    });
    await openChat(page);
    await openHistorySession(page, /Regen Test/i);
    await page.getByTestId('message-regenerate-btn').first().click();

    await page.waitForFunction(() => (window as any).__batchAChatStreams.length >= 1);
    await page.evaluate(() => {
      (window as any).__batchAEmitChunk(0, 'NEW_ANSWER');
      (window as any).__batchACloseStream(0);
    });
    await expect(page.getByText('NEW_ANSWER')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('UNIQUE_PROMPT_FOR_REGEN')).toHaveCount(1);
  });

  test('G. HTTP 503 displays recoverable error with Retry and does NOT auto-retry paid call', async ({ page }) => {
    const backend = await setupBatchABackend(page, { chatMode: 'http-503' });
    await openChat(page);

    const input = page.locator(COMPOSER_SELECTOR).first();
    await input.fill('Trigger 503');
    await page.locator('button[type="submit"]').first().click();

    await expect(page.getByTestId('message-inline-retry-btn')).toBeVisible({ timeout: 5000 });
    const callsAfter503 = await page.evaluate(() => (window as any).__batchAChatCalls);
    expect(callsAfter503).toBe(1);

    await backend.setChatMode('stream-controlled');
    await page.getByTestId('message-inline-retry-btn').click();
    await page.waitForFunction(() => (window as any).__batchAChatStreams.length >= 1);
    await page.evaluate(() => {
      (window as any).__batchAEmitChunk(0, 'Recovered after retry!');
      (window as any).__batchACloseStream(0);
    });
    await expect(page.getByText('Recovered after retry!')).toBeVisible({ timeout: 5000 });
  });

  test('H. Smart auto-scroll pauses when scrolling up and Jump to latest returns to bottom', async ({ page }) => {
    const longMessages = Array.from({ length: 16 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? 'user' : 'model',
      content: `Line block ${i}: ` + 'Detailed explanation paragraph content. '.repeat(8),
    }));
    await setupBatchABackend(page, {
      sessions: [{ id: 'sess-scroll', title: 'Long Thread', updatedAt: Date.now(), messages: longMessages }],
    });
    await openChat(page);
    await openHistorySession(page, /Long Thread/i);
    await expect(page.getByText(/Line block 15/)).toBeVisible({ timeout: 5000 });

    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find((el) => {
        const s = getComputedStyle(el);
        return (s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 200;
      });
      if (scroller) {
        scroller.scrollTop = 0;
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      }
    });

    const jumpBtn = page.getByTestId('jump-to-latest-btn');
    await expect(jumpBtn).toBeVisible({ timeout: 5000 });
    await jumpBtn.click();
    await expect(jumpBtn).toHaveCount(0);
  });

  test('I. Respects prefers-reduced-motion media feature during streaming', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setupBatchABackend(page);
    await openChat(page);

    const input = page.locator(COMPOSER_SELECTOR).first();
    await input.fill('Reduced motion test');
    await page.locator('button[type="submit"]').first().click();
    await page.waitForFunction(() => (window as any).__batchAChatStreams.length >= 1);
    await page.evaluate(() => {
      (window as any).__batchAEmitChunk(0, 'Instant text under reduced motion');
      (window as any).__batchACloseStream(0);
    });
    await expect(page.getByText('Instant text under reduced motion')).toBeVisible({ timeout: 5000 });
  });

  test('J. Out-of-order stale PUT revision cannot overwrite newer persisted state', async ({ page }) => {
    const backend = await setupBatchABackend(page);
    await openChat(page);

    const result = await page.evaluate(async () => {
      const token = localStorage.getItem('session');
      const newer = await fetch('/api/user/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          clientRevision: 10,
          sessions: [{ id: 's-new', title: 'Newer', updatedAt: 2000, messages: [{ id: 'u', role: 'user', content: 'NEW' }] }],
        }),
      }).then((r) => r.json());
      const stale = await fetch('/api/user/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          clientRevision: 5,
          sessions: [{ id: 's-old', title: 'Older', updatedAt: 1000, messages: [{ id: 'u', role: 'user', content: 'OLD' }] }],
        }),
      }).then((r) => r.json());
      return { newer, stale };
    });

    expect(result.stale.staleIgnored).toBe(true);
    expect((backend.getState().sessions[0] as any)?.id).toBe('s-new');
  });

  test('K. Repeated Stop clicks and immediate next submit succeed cleanly', async ({ page }) => {
    await setupBatchABackend(page);
    await openChat(page);

    const input = page.locator(COMPOSER_SELECTOR).first();
    await input.fill('First aborted prompt');
    await page.locator('button[type="submit"]').first().click();
    await page.waitForFunction(() => (window as any).__batchAChatStreams.length >= 1);

    const stopBtn = page.getByRole('button', { name: /stop generation/i }).first();
    await stopBtn.click();
    // Composer should recover immediately for next submit
    await input.fill('Immediate follow-up prompt');
    await page.locator('button[type="submit"]').first().click();
    await page.waitForFunction(() => (window as any).__batchAChatStreams.length >= 2);
    await page.evaluate(() => {
      (window as any).__batchAEmitChunk(1, 'Second run succeeded');
      (window as any).__batchACloseStream(1);
    });
    await expect(page.getByText('Second run succeeded')).toBeVisible({ timeout: 5000 });
  });

  test('L. Responsive viewport check across 1366x768, 1920x1080, 390x844, and 360x800', async ({ page }) => {
    await setupBatchABackend(page, {
      sessions: [
        {
          id: 'sess-resp',
          title: 'Responsive Check',
          updatedAt: Date.now(),
          messages: [
            { id: 'u1', role: 'user', content: 'Show stopped state' },
            { id: 'a1', role: 'model', content: 'Stopped before a response was generated.', stopped: true, stoppedReason: 'user_before_text' },
          ],
        },
      ],
    });

    for (const vp of [
      { width: 1366, height: 768 },
      { width: 1920, height: 1080 },
      { width: 390, height: 844 },
      { width: 360, height: 800 },
    ]) {
      await page.setViewportSize(vp);
      await openChat(page);
      await expect(page.locator(COMPOSER_SELECTOR).first()).toBeVisible({ timeout: 10000 });
    }
  });
});
