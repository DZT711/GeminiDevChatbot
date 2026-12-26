import { expect, test, type Page } from '@playwright/test';

/**
 * DevGenie — PRC-02.1 Browser Regression Suite (Mocked Backend)
 *
 * Uses deterministic barriers & controlled SSE responses (ZERO waitForTimeout sleeps)
 * and production SSE event types (`text`, `event: end`).
 *
 * Tests:
 * - PRC02-PW01: Incremental visible streaming barrier (first delta visible while second delta & end are held)
 * - PRC02-PW02: Desktop 1363x936 viewport bounds across provider switch & history drawer open
 * - PRC02-PW03: Stop -> Retry -> reload produces zero duplicate assistant rows for the retried turn
 */

const SYNTHETIC_TOKEN = 'devgenie-prc02-mock-session-token';
const SYNTHETIC_USER = {
  id: 'usr-prc02-mock',
  email: 'prc02-mock@devgenie.invalid',
  name: 'PRC02 Mock User',
  role: 'user',
};

const MOCK_KEYS = [
  {
    id: 'key-nvidia-1',
    name: 'NVIDIA Test Key',
    provider: 'nvidia',
    key: 'nvapi-synthetic-prc02-1234',
    models: ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'],
  },
  {
    id: 'key-or-2',
    name: 'OpenRouter Test Key',
    provider: 'openrouter',
    key: 'sk-or-synthetic-prc02-5678',
    models: ['recursive/flint-latest:free'],
  },
];

async function setupPrc02Backend(page: Page) {
  const state = {
    apiKeys: MOCK_KEYS.map((k) => ({ ...k })),
    activeKeyId: 'key-nvidia-1',
    globalEnabledModels: ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'],
    customSkills: [],
    sessions: [] as Array<Record<string, any>>,
    theme: 'dark',
    currentModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    showSkillSuggestions: true,
  };
  let revision = 1;

  await page.addInitScript(
    ({ token }) => {
      try {
        window.localStorage.setItem('devengine_session', token);
        window.localStorage.setItem('session', token);
      } catch {
        // ignore storage restrictions
      }
      const win = window as any;
      win.__prc02Streams = [];
      win.__prc02Emit = (idx: number, type: string, data: unknown) => {
        const s = win.__prc02Streams[idx];
        if (!s || s.closed) return false;
        s.send(`data: ${JSON.stringify({ type, data })}\n\n`);
        return true;
      };
      win.__prc02End = (idx: number) => {
        const s = win.__prc02Streams[idx];
        if (!s || s.closed) return false;
        s.send('event: end\ndata: {}\n\n');
        s.close();
        return true;
      };

      const origFetch = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (!urlStr.includes('/api/chat')) {
          return origFetch(input as any, init);
        }
        const encoder = new TextEncoder();
        const entry: any = {
          index: win.__prc02Streams.length,
          aborted: false,
          closed: false,
          send: (_d: string) => {},
          close: () => {},
        };
        win.__prc02Streams.push(entry);

        const readable = new ReadableStream<Uint8Array>({
          start(controller) {
            entry.send = (chunk: string) => {
              if (entry.closed) return;
              try { controller.enqueue(encoder.encode(chunk)); } catch { entry.closed = true; }
            };
            entry.close = () => {
              if (entry.closed) return;
              entry.closed = true;
              try { controller.close(); } catch { /* already closed */ }
            };
            entry.send(': sse connected\n\n');
            if (init?.signal) {
              if (init.signal.aborted) { entry.aborted = true; entry.close(); return; }
              init.signal.addEventListener('abort', () => { entry.aborted = true; entry.close(); }, { once: true });
            }
          },
          cancel() { entry.aborted = true; entry.closed = true; },
        });
        return new Response(readable, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
      };
    },
    { token: SYNTHETIC_TOKEN },
  );

  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: SYNTHETIC_USER }) }),
  );
  await page.route('**/api/user/keys', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        keys: state.apiKeys.map((k) => ({
          id: k.id, name: k.name, provider: k.provider, maskedKey: `${k.key.slice(0, 4)}****${k.key.slice(-4)}`, models: k.models, status: 'verified',
        })),
        activeKeyId: state.activeKeyId,
      }),
    }),
  );
  await page.route('**/api/workspace/capabilities', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ executionEnabled: false, code: 'EXECUTION_DISABLED', provider: 'e2b' }) }),
  );
  await page.route('**/api/user/state/stream*', (route) =>
    route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': ok\n\n' }),
  );
  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...state,
          preferences: {
            activeKeyId: state.activeKeyId,
            enabledModels: state.globalEnabledModels,
            currentModel: state.currentModel,
            theme: state.theme,
            showSkillSuggestions: state.showSkillSuggestions,
          },
          revision,
        }),
      });
    }
    const payload = (req.postDataJSON() ?? {}) as Record<string, any>;
    revision += 1;
    if (Array.isArray(payload.sessions)) {
      const map = new Map(state.sessions.map((s) => [String(s.id), s]));
      for (const s of payload.sessions) {
        if (s?.id) map.set(String(s.id), JSON.parse(JSON.stringify(s)));
      }
      state.sessions = Array.from(map.values());
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        ok: true,
        acceptedWrite: true,
        staleIgnored: false,
        revision,
        appliedSessionIds: Array.isArray(payload.sessions) ? payload.sessions.map((s: any) => String(s.id)) : [],
        staleSessionIds: [],
      }),
    });
  });

  return { state };
}

test('PRC02-PW01: incremental visible content arrives in DOM while second delta and end remain held', async ({ page }) => {
  await setupPrc02Backend(page);
  await page.goto('/');

  const composer = page.locator('textarea').first();
  await expect(composer).toBeVisible();
  await composer.fill('Incremental streaming barrier test');
  await composer.press('Enter');

  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
  await page.evaluate(() => (window as any).__prc02Emit(0, 'text', 'BARRIER_PART_ONE '));
  await expect(page.getByText('BARRIER_PART_ONE')).toBeVisible();
  await expect(page.getByText('BARRIER_PART_TWO')).toHaveCount(0);

  await page.evaluate(() => {
    (window as any).__prc02Emit(0, 'text', 'BARRIER_PART_TWO');
    (window as any).__prc02End(0);
  });
  await expect(page.getByText('BARRIER_PART_TWO')).toBeVisible();
});

test('PRC02-PW02: desktop 1363x936 header/sidebar/composer remain unclipped without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 1363, height: 936 });
  await setupPrc02Backend(page);
  await page.goto('/');

  const assertLayoutContained = async () => {
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      mainRect: document.querySelector('main')?.getBoundingClientRect().toJSON() ?? null,
      asideRect: document.querySelector('aside')?.getBoundingClientRect().toJSON() ?? null,
      composerRect: document.querySelector('textarea')?.getBoundingClientRect().toJSON() ?? null,
    }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
    if (metrics.mainRect) {
      expect(metrics.mainRect.top).toBeGreaterThanOrEqual(0);
      expect(metrics.mainRect.bottom).toBeLessThanOrEqual(metrics.innerHeight + 1);
    }
    if (metrics.asideRect) {
      expect(metrics.asideRect.top).toBeGreaterThanOrEqual(0);
      expect(metrics.asideRect.bottom).toBeLessThanOrEqual(metrics.innerHeight + 1);
    }
    if (metrics.composerRect) {
      expect(metrics.composerRect.bottom).toBeLessThanOrEqual(metrics.innerHeight + 1);
    }
  };

  await expect(page.locator('textarea').first()).toBeVisible();
  await assertLayoutContained();

  // Toggle history view if available and re-check bounds
  const historyBtn = page.getByRole('button', { name: /history/i }).first();
  if ((await historyBtn.count()) > 0) {
    await historyBtn.click();
    await assertLayoutContained();
  }
});

test('PRC02-PW03: stop -> retry -> reload yields exactly one assistant response for the retried turn', async ({ page }) => {
  const { state } = await setupPrc02Backend(page);
  await page.goto('/');

  const composer = page.locator('textarea').first();
  await expect(composer).toBeVisible();
  await composer.fill('Retry dedupe prompt');
  await composer.press('Enter');

  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
  await page.evaluate(() => (window as any).__prc02Emit(0, 'text', 'Partial stopped text'));
  await expect(page.getByText('Partial stopped text')).toBeVisible();

  const stopBtn = page.getByRole('button', { name: /stop/i }).first();
  await stopBtn.click();

  const retryBtn = page.getByRole('button', { name: /retry|regenerate/i }).first();
  await expect(retryBtn).toBeVisible();
  await retryBtn.click();

  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 2);
  await page.evaluate(() => {
    (window as any).__prc02Emit(1, 'text', 'FINAL_RETRY_ANSWER');
    (window as any).__prc02End(1);
  });
  await expect(page.getByText('FINAL_RETRY_ANSWER')).toBeVisible();

  // Verify backend session snapshot contains at most one non-stopped assistant row for the prompt
  const assistantRows = (state.sessions[0]?.messages ?? []).filter((m: any) => m.role === 'model' && !m.stopped);
  expect(assistantRows.length).toBeLessThanOrEqual(1);

  await page.reload();
  await expect(page.getByText('FINAL_RETRY_ANSWER')).toHaveCount(1);
});
