import { test, expect, type Page } from '@playwright/test';

const SYNTHETIC_TOKEN = 'e2e-synthetic-jwt-token-value';
const SYNTHETIC_USER = {
  id: 'e2e-user-1',
  email: 'e2e@example.test',
  name: 'E2E User',
  role: 'USER',
};

interface StatefulApiKey {
  id: string;
  name: string;
  provider: string;
  key: string;
  models?: string[];
  baseUrl?: string;
}

interface StatefulBackendOptions {
  apiKeys?: StatefulApiKey[];
  activeKeyId?: string;
  sessions?: Array<Record<string, unknown>>;
  globalEnabledModels?: string[];
  putDelayMs?: number;
  clearLegacySeedOnReload?: boolean;
  sandboxCapabilities?: {
    health: {
      healthy: boolean;
      enabled: boolean;
      provider: string;
      code?: string;
      message: string;
      checkedAt: number;
    };
    capabilities: Record<string, unknown> | null;
  };
  chatMode?: 'stream-normal' | 'stream-controlled' | 'error-raw-secret';
}

interface StatefulBackendHandle {
  getState: () => {
    apiKeys: StatefulApiKey[];
    activeKeyId: string;
    sessions: Array<Record<string, unknown>>;
    globalEnabledModels: string[];
  };
  statePutLog: Array<Record<string, unknown>>;
  workspaceCalls: string[];
  chatRequests: Array<Record<string, unknown>>;
}

async function setupStatefulBackend(
  page: Page,
  options: StatefulBackendOptions = {},
): Promise<StatefulBackendHandle> {
  let state = {
    apiKeys: (options.apiKeys ?? []).map((k) => ({ ...k, models: k.models ? [...k.models] : [] })),
    activeKeyId: options.activeKeyId ?? '',
    sessions: (options.sessions ?? []).map((s) => JSON.parse(JSON.stringify(s))),
    globalEnabledModels: options.globalEnabledModels ?? ['gemini-2.5-flash', 'gemini-2.5-pro'],
  };
  const statePutLog: Array<Record<string, unknown>> = [];
  const workspaceCalls: string[] = [];
  const chatRequests: Array<Record<string, unknown>> = [];
  const putDelayMs = options.putDelayMs ?? 0;

  const sandboxCapabilities = options.sandboxCapabilities ?? {
    health: {
      healthy: false,
      enabled: false,
      provider: 'e2b',
      code: 'EXECUTION_DISABLED',
      message: 'Remote sandbox execution is disabled in this environment.',
      checkedAt: Date.now(),
    },
    capabilities: null,
  };

  await page.addInitScript(
    ({ token, seedLegacyKey, chatMode }) => {
      if (!localStorage.getItem('session')) {
        localStorage.setItem('session', token);
      }
      if (seedLegacyKey) {
        localStorage.setItem(
          'devengine_api_keys',
          JSON.stringify([{ id: 'legacy-leak', provider: 'google', key: 'legacy-plaintext-removed' }]),
        );
      }

      // Install a deterministic streaming SSE controller on window for /api/chat so
      // Playwright tests exercise true incremental chunks, AbortSignal handling,
      // and late post-switch chunks through the real geminiService SSE reader.
      const win = window as any;
      win.__e2eChatStreams = [];
      win.__e2eEmitChunk = (index: number, chunkText: string) => {
        const s = win.__e2eChatStreams[index];
        if (!s || s.closed) return false;
        s.send(`data: ${JSON.stringify({ type: 'text', data: chunkText })}\n\n`);
        return true;
      };
      win.__e2eCloseStream = (index: number) => {
        const s = win.__e2eChatStreams[index];
        if (!s || s.closed) return false;
        s.send('event: end\ndata: {}\n\n');
        s.close();
        return true;
      };
      win.__e2eErrorStream = (index: number, msg: string) => {
        const s = win.__e2eChatStreams[index];
        if (!s || s.closed) return false;
        s.send(`data: ${JSON.stringify({ type: 'error', data: msg })}\n\n`);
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

        if (chatMode === 'error-raw-secret') {
          const maliciousRaw =
            'DrizzleQueryError at /var/task/server.cjs:112 in node_modules/pg/lib/client.js postgres://admin:supersecret@db.internal:5432/app sk-secret12345678901234567890';
          return new Response(
            JSON.stringify({
              error: maliciousRaw,
              code: 'INTERNAL_SERVER_ERROR',
            }),
            {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }

        const encoder = new TextEncoder();
        const streamIndex = win.__e2eChatStreams.length;
        const entry: any = {
          index: streamIndex,
          body: parsedBody,
          aborted: false,
          closed: false,
          send: (_data: string) => {},
          close: () => {},
        };
        win.__e2eChatStreams.push(entry);

        const readable = new ReadableStream<Uint8Array>({
          start(controller) {
            entry.send = (data: string) => {
              if (entry.closed) return;
              try {
                controller.enqueue(encoder.encode(data));
              } catch {
                entry.closed = true;
              }
            };
            entry.close = () => {
              if (entry.closed) return;
              entry.closed = true;
              try {
                controller.close();
              } catch {
                // Already closed or cancelled
              }
            };
            if (init?.signal) {
              init.signal.addEventListener('abort', () => {
                entry.aborted = true;
                entry.close();
              });
            }
            if (chatMode === 'stream-normal') {
              setTimeout(() => {
                entry.send(`data: ${JSON.stringify({ type: 'text', data: 'Part one from mocked stream. ' })}\n\n`);
              }, 25);
              setTimeout(() => {
                entry.send(`data: ${JSON.stringify({ type: 'text', data: 'Part two completed cleanly.' })}\n\n`);
                entry.send('event: end\ndata: {}\n\n');
                entry.close();
              }, 80);
            }
          },
          cancel() {
            entry.aborted = true;
            entry.closed = true;
          },
        });

        return new Response(readable, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
      };
    },
    {
      token: SYNTHETIC_TOKEN,
      seedLegacyKey: !options.clearLegacySeedOnReload,
      chatMode: options.chatMode ?? 'stream-normal',
    },
  );

  await page.route('**/api/auth/me', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ user: SYNTHETIC_USER }),
    });
  });

  await page.route('**/api/user/state', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
      statePutLog.push(body);
      if (putDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, putDelayMs));
      }
      if (Array.isArray(body.apiKeys)) {
        state.apiKeys = body.apiKeys.map((k: any) => ({ ...k }));
      }
      const prefs = (body.preferences && typeof body.preferences === 'object')
        ? (body.preferences as Record<string, unknown>)
        : null;
      if (prefs && typeof prefs.activeKeyId === 'string') {
        state.activeKeyId = prefs.activeKeyId;
      } else if (typeof body.activeKeyId === 'string') {
        state.activeKeyId = body.activeKeyId;
      }
      if (prefs && Array.isArray(prefs.enabledModels)) {
        state.globalEnabledModels = prefs.enabledModels.map(String);
      } else if (Array.isArray(body.globalEnabledModels)) {
        state.globalEnabledModels = body.globalEnabledModels.map(String);
      }
      if (Array.isArray(body.sessions)) {
        state.sessions = body.sessions.map((s: any) => JSON.parse(JSON.stringify(s)));
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          ok: true,
          acceptedWrite: true,
          staleIgnored: false,
          appliedSessionIds: Array.isArray(body.sessions) ? body.sessions.map((s: any) => s?.id).filter(Boolean) : [],
          staleSessionIds: [],
        }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        apiKeys: state.apiKeys,
        sessions: state.sessions,
        customSkills: [],
        skills: [],
        preferences: {
          activeKeyId: state.activeKeyId,
          enabledModels: state.globalEnabledModels,
        },
        activeKeyId: state.activeKeyId,
        globalEnabledModels: state.globalEnabledModels,
      }),
    });
  });

  await page.route('**/api/user/keys', async (route) => {
    const method = route.request().method();
    if (method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ keys: state.apiKeys, activeKeyId: state.activeKeyId }),
      });
      return;
    }
    if (method === 'POST') {
      if (putDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, putDelayMs));
      }
      const body = (route.request().postDataJSON() ?? {}) as Record<string, any>;
      const rawKey = String(body.key || '');
      const lastFour = rawKey.slice(-4);
      const maskedKey = `••••••••${lastFour}`;
      const existing = state.apiKeys.find((k) => k.id === body.id);
      const saved = existing ?? {
        id: String(body.id),
        name: String(body.name || body.provider),
        provider: String(body.provider || 'google'),
        baseUrl: body.baseUrl,
        models: Array.isArray(body.models) ? body.models : [],
        key: maskedKey,
        maskedKey,
        lastFour,
        hasKey: true,
      };
      if (!existing) {
        state.apiKeys = [...state.apiKeys, saved];
      }
      if (body.setActive) {
        state.activeKeyId = saved.id;
      }
      await route.fulfill({
        status: existing ? 200 : 201,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, alreadyExists: Boolean(existing), key: saved, activeKeyId: state.activeKeyId }),
      });
      return;
    }
    await route.continue();
  });

  await page.route('**/api/user/keys/*', async (route) => {
    const method = route.request().method();
    const id = decodeURIComponent(route.request().url().split('/api/user/keys/')[1] || '');
    if (method === 'PATCH') {
      const body = (route.request().postDataJSON() ?? {}) as Record<string, any>;
      state.apiKeys = state.apiKeys.map((k) =>
        k.id === id ? { ...k, ...(Array.isArray(body.models) ? { models: body.models } : {}) } : k,
      );
      const updated = state.apiKeys.find((k) => k.id === id);
      await route.fulfill({ status: updated ? 200 : 404, contentType: 'application/json', body: JSON.stringify({ success: Boolean(updated), key: updated }) });
      return;
    }
    if (method === 'DELETE') {
      state.apiKeys = state.apiKeys.filter((k) => k.id !== id);
      if (state.activeKeyId === id) state.activeKeyId = '';
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) });
      return;
    }
    await route.continue();
  });

  await page.route('**/api/workspace/capabilities', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(sandboxCapabilities),
    });
  });

  await page.route('**/api/workspace**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/workspace/capabilities')) {
      await route.fallback();
      return;
    }
    workspaceCalls.push(url);
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 'EXECUTION_DISABLED',
        error: 'Remote sandbox execution is disabled in this environment.',
      }),
    });
  });

  await page.route('**/api/models**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        models: [
          {
            id: 'gemini-2.5-flash',
            name: 'Gemini 2.5 Flash',
            provider: 'google',
            pricing: { prompt: '0', completion: '0' },
          },
          {
            id: 'gemini-2.5-pro',
            name: 'Gemini 2.5 Pro',
            provider: 'google',
            pricing: { prompt: '0', completion: '0' },
          },
          {
            id: 'openai/gpt-4o-mini',
            name: 'GPT-4o Mini',
            provider: 'openrouter',
            pricing: { prompt: '0.00000015', completion: '0.0000006' },
          },
          {
            id: 'meta-llama/llama-3.3-70b-instruct:free',
            name: 'Llama 3.3 70B Free',
            provider: 'openrouter',
            pricing: { prompt: '0', completion: '0' },
          },
          {
            id: 'vendor/unknown-pricing-model',
            name: 'Unknown Pricing Model',
            provider: 'openrouter',
            pricing: null,
          },
        ],
      }),
    });
  });

  await page.route('**/api/keys/validate', async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    const provider = String(body.provider || 'google').toLowerCase();
    const discoveredModels =
      provider === 'openrouter'
        ? [
            { id: 'meta-llama/llama-3.3-70b-instruct:free', name: 'Llama 3.3 70B Free', provider: 'openrouter' },
          ]
        : [
            { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', provider: 'google' },
            { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', provider: 'google' },
          ];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        valid: true,
        models: discoveredModels,
        discoveredModels,
      }),
    });
  });

  await page.route('**/api/chat', async (route) => {
    chatRequests.push((route.request().postDataJSON() ?? {}) as Record<string, unknown>);
    await route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: 'fallback-unused',
    });
  });

  return {
    getState: () => state,
    statePutLog,
    workspaceCalls,
    chatRequests,
  };
}

async function sendChatPrompt(page: Page, prompt: string) {
  const input = page.locator('textarea[placeholder*="Type a prompt"], input[placeholder*="Type a prompt"]').first();
  await expect(input).toBeVisible();
  await input.fill(prompt);
  const submitBtn = page.locator('button[type="submit"]').first();
  await expect(submitBtn).toBeEnabled();
  await submitBtn.click();
}

test.describe('Legacy Fixture Hydration & Boot Hygiene (Separate from Behavioral Suite)', () => {
  test('scrubs legacy plaintext devengine_api_keys from localStorage on boot', async ({ page }) => {
    await setupStatefulBackend(page);
    await page.goto('/app');
    await expect(page.locator('#model-selector-container')).toBeVisible();
    const rawKeys = await page.evaluate(() => localStorage.getItem('devengine_api_keys'));
    expect(rawKeys).toBeNull();
  });

  test('clears incompatible legacy devengine_last_model on boot', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('devengine_last_model', 'openai/gpt-4o-mini');
    });
    await setupStatefulBackend(page);
    await page.goto('/app');
    await expect(page.locator('#model-selector-container')).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('devengine_last_model')))
      .toBeNull();
  });

  test('boots cleanly without raw server paths or uncaught fatal console errors', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    await setupStatefulBackend(page);
    await page.goto('/app');
    await expect(page.locator('#model-selector-container')).toBeVisible();
    const visibleText = await page.locator('body').innerText();
    expect(visibleText).not.toContain('/var/task');
    expect(visibleText).not.toContain('node_modules/');
    expect(visibleText).not.toContain('DrizzleQueryError');
    const fatalErrors = consoleErrors.filter((e) => e.includes('Uncaught') || e.includes('TypeError'));
    expect(fatalErrors).toEqual([]);
  });

  test('fixture-hydrated stopped assistant turn renders stopped badge after loading from History Archive', async ({ page }) => {
    await setupStatefulBackend(page, {
      sessions: [
        {
          id: 'sess-fixture-stopped',
          title: 'Fixture Stopped Session',
          updatedAt: Date.now(),
          messages: [
            { id: 'u-fix-1', role: 'user', content: 'Explain event loop phases' },
            {
              id: 'a-fix-1',
              role: 'model',
              content: 'First come timers, then pending callbacks',
              modelName: 'gemini-2.5-flash',
              stopped: true,
            },
          ],
        },
      ],
    });
    await page.goto('/app');
    await page.getByRole('button', { name: /history archive/i }).click();
    await expect(page.getByText('Fixture Stopped Session').first()).toBeVisible();
    await page.getByText('Fixture Stopped Session').first().click();
    await expect(page.getByText('First come timers, then pending callbacks')).toBeVisible();
    await expect(page.getByTestId('message-stopped-badge')).toBeVisible();
  });
});

test.describe('Behavioral Production Regressions A–G (Stateful Mocked Backend)', () => {
  test('Scenario A: Provider A -> B -> A switching scopes models strictly and persists active key across reload', async ({ page }) => {
    const backend = await setupStatefulBackend(page, {
      apiKeys: [
        {
          id: 'key-google-a',
          name: 'Google Key A',
          provider: 'google',
          key: 'AIza-synthetic-google-a-1234',
          models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
        },
        {
          id: 'key-or-b',
          name: 'OpenRouter Key B',
          provider: 'openrouter',
          key: 'sk-or-synthetic-b-5678',
          models: ['meta-llama/llama-3.3-70b-instruct:free', 'openai/gpt-4o-mini'],
        },
      ],
      activeKeyId: 'key-google-a',
    });

    await page.goto('/app');
    await expect(page.locator('#model-selector-container')).toBeVisible();

    // 1. Verify Provider A (Google) models exclude OpenRouter models
    await page.locator('#model-selector-container').click();
    await expect(page.getByText('GOOGLE Models', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: /gemini-2\.5-flash/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /llama-3\.3-70b-instruct/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /gpt-4o-mini/i })).toHaveCount(0);
    await page.locator('div.fixed.inset-0.z-40').click({ force: true });

    // 2. Switch to Provider B (OpenRouter) in Manage API Keys
    await page.getByRole('button', { name: /manage api keys/i }).click();
    await page.getByText('OpenRouter Key B').first().click();
    await page.getByRole('button', { name: /make active/i }).click();
    await expect(page.getByText('Active Identity')).toBeVisible();

    // Verify Provider B models exclude Google models
    await page.getByRole('button', { name: /terminals/i }).click();
    await page.locator('#model-selector-container').click();
    await expect(page.getByText('OPENROUTER Models', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: /llama-3\.3-70b-instruct/i }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /gemini-2\.5-flash/i })).toHaveCount(0);
    await page.locator('div.fixed.inset-0.z-40').click({ force: true });

    // R7.4-02: Require backend to actually observe B before switching back to A so
    // the A -> B (dispatched) -> A reconciliation path is deterministically exercised.
    await expect
      .poll(() => backend.getState().activeKeyId)
      .toBe('key-or-b');

    // 3. Switch back to Provider A (Google)
    await page.getByRole('button', { name: /manage api keys/i }).click();
    await expect(page.getByRole('heading', { name: /node configuration/i })).toBeVisible();
    await page.locator('div.flex.items-center.gap-4.border-b button').first().click();
    await page.getByText('Google Key A').first().click();
    await page.getByRole('button', { name: /make active/i }).click();
    await expect(page.getByText('Active Identity')).toBeVisible();

    await expect
      .poll(() => backend.getState().activeKeyId)
      .toBe('key-google-a');

    // Verify both transitions (B then A) were observed in order on PUT /api/user/state.
    const observedKeys = backend.statePutLog
      .map((entry: any) => entry?.preferences?.activeKeyId ?? entry?.activeKeyId)
      .filter((id: unknown): id is string => typeof id === 'string');
    const idxB = observedKeys.indexOf('key-or-b');
    const idxAAfterB = idxB >= 0 ? observedKeys.indexOf('key-google-a', idxB + 1) : -1;
    expect(idxB).toBeGreaterThanOrEqual(0);
    expect(idxAAfterB).toBeGreaterThan(idxB);

    // 4. Reload and verify active provider remains Google A
    await page.reload();
    await expect(page.locator('#model-selector-container')).toBeVisible();
    await page.locator('#model-selector-container').click();
    await expect(page.getByText('GOOGLE Models', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: /gemini-2\.5-flash/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /llama-3\.3-70b-instruct/i })).toHaveCount(0);
  });

  test('Scenario B: API credential lifecycle survives delayed persistence, reload, and removal', async ({ page }) => {
    const backend = await setupStatefulBackend(page, {
      apiKeys: [],
      activeKeyId: '',
      putDelayMs: 250,
    });

    await page.goto('/app');
    await page.getByRole('button', { name: /manage api keys/i }).click();
    await page.getByRole('button', { name: /add new/i }).click();

    await page.locator('input[placeholder="Work Key"]').fill('Delayed Save Google');
    await page.locator('input[type="password"]').fill('AIzaSyntheticDelayedKey1234567890');
    await page.getByRole('button', { name: /save credentials/i }).click();

    // Must wait through delayed PUT and persist key into mocked backend
    await expect
      .poll(() => backend.getState().apiKeys.some((k) => k.name === 'Delayed Save Google'))
      .toBe(true);
    await expect(page.getByText('Delayed Save Google').first()).toBeVisible();

    // Reload and confirm credential persisted from server state
    await page.reload();
    await page.getByRole('button', { name: /manage api keys/i }).click();
    await expect(page.getByText('Delayed Save Google').first()).toBeVisible();

    // Remove credential and confirm deletion persists across reload
    await page.getByText('Delayed Save Google').first().click();
    await page.getByRole('button', { name: /remove/i }).click();
    await expect
      .poll(() => backend.getState().apiKeys.length)
      .toBe(0);

    await page.reload();
    await page.getByRole('button', { name: /manage api keys/i }).click();
    await expect(page.getByText('Delayed Save Google')).toHaveCount(0);
  });

  test('Scenario C: Disabled sandbox Workspace navigation shows honest DISABLED state with zero failing workspace calls', async ({ page }) => {
    const backend = await setupStatefulBackend(page);
    await page.goto('/app');

    const workspaceNav = page.locator('#sidebar-nav-workspace');
    await expect(workspaceNav).toBeVisible();
    await workspaceNav.click();

    await expect(page.getByText(/disabled|unavailable/i).first()).toBeVisible();
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toContain('Ubuntu 24.04');
    expect(bodyText).not.toContain('Bash 5.2');
    expect(bodyText).not.toContain('x86_64-linux-gnu');
    expect(backend.workspaceCalls).toEqual([]);
  });

  test('Scenario D: Streaming -> Stop Generation persists partial stopped turn across reload & History Archive restore', async ({ page }) => {
    const backend = await setupStatefulBackend(page, {
      chatMode: 'stream-controlled',
    });

    await page.goto('/app');
    await sendChatPrompt(page, 'Stream partial answer for stop test');

    // Wait for stream creation and emit partial chunk
    await expect
      .poll(() => page.evaluate(() => (window as any).__e2eChatStreams.length))
      .toBe(1);
    await page.evaluate(() => (window as any).__e2eEmitChunk(0, 'Partial streamed content before stop.'));

    await expect(page.getByText('Partial streamed content before stop.')).toBeVisible();
    const stopBtn = page.getByRole('button', { name: /stop generation/i });
    await expect(stopBtn).toBeVisible();
    await stopBtn.click();

    // Stopped badge appears immediately and stopped session is persisted
    await expect(page.getByTestId('message-stopped-badge')).toBeVisible();
    await expect
      .poll(() => {
        const s = backend.getState().sessions[0] as any;
        if (!s || !Array.isArray(s.messages)) return false;
        return s.messages.some(
          (m: any) =>
            m.role === 'model' &&
            m.stopped === true &&
            String(m.content || '').includes('Partial streamed content before stop.'),
        );
      })
      .toBe(true);

    // Reload page and restore via History Archive (session titles truncate at 30 chars)
    await page.reload();
    await page.getByRole('button', { name: /history archive/i }).click();
    await page.getByText(/Stream partial answer/i).first().click();

    await expect(page.getByText('Stream partial answer for stop test').first()).toBeVisible();
    await expect(page.getByText('Partial streamed content before stop.')).toBeVisible();
    await expect(page.getByTestId('message-stopped-badge')).toBeVisible();
  });

  test('Scenario E: Rapid session switching A -> B prevents late chunks for A from contaminating B', async ({ page }) => {
    const backend = await setupStatefulBackend(page, {
      chatMode: 'stream-controlled',
    });

    await page.goto('/app');
    await sendChatPrompt(page, 'Session A prompt');
    await expect
      .poll(() => page.evaluate(() => (window as any).__e2eChatStreams.length))
      .toBe(1);
    await page.evaluate(() => (window as any).__e2eEmitChunk(0, 'Alpha chunk from A.'));
    await expect(page.getByText('Alpha chunk from A.')).toBeVisible();

    // Create a brand new session B while A is still streaming
    await page.getByRole('heading', { name: 'DevGenie AI' }).click();
    await expect(page.getByText('Alpha chunk from A.')).toHaveCount(0);

    // Start stream in session B
    await sendChatPrompt(page, 'Session B prompt');
    await expect
      .poll(() => page.evaluate(() => (window as any).__e2eChatStreams.length))
      .toBe(2);

    // Late chunk arrives on stream A while user is actively viewing B
    await page.evaluate(() => {
      (window as any).__e2eEmitChunk(0, ' LATE_CONTAMINANT_FROM_A');
      (window as any).__e2eCloseStream(0);
    });
    await page.evaluate(() => {
      (window as any).__e2eEmitChunk(1, 'Clean response belonging strictly to B.');
      (window as any).__e2eCloseStream(1);
    });

    await expect(page.getByText('Clean response belonging strictly to B.')).toBeVisible();
    await expect(page.getByText('LATE_CONTAMINANT_FROM_A')).toHaveCount(0);

    await expect
      .poll(() => {
        const sessions = backend.getState().sessions as any[];
        const sessionB = sessions.find((s) =>
          (s.messages || []).some((m: any) => String(m.content || '').includes('Session B prompt')),
        );
        if (!sessionB) return false;
        const bText = (sessionB.messages || []).map((m: any) => String(m.content || '')).join(' ');
        return bText.includes('Clean response belonging strictly to B.') && !bText.includes('LATE_CONTAMINANT_FROM_A');
      })
      .toBe(true);
  });

  test('Scenario F: Public error sanitization blocks raw server paths, stack traces, DB URLs, and keys in UI & copied text', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await setupStatefulBackend(page, {
      chatMode: 'error-raw-secret',
    });

    await page.goto('/app');
    await sendChatPrompt(page, 'Trigger sanitized server error');

    await expect(page.getByText('AI Service Notice', { exact: false })).toBeVisible();

    const visibleText = await page.locator('body').innerText();
    for (const forbidden of [
      '/var/task/server.cjs',
      'node_modules/pg',
      'DrizzleQueryError',
      'postgres://admin:supersecret',
      'sk-secret12345678901234567890',
    ]) {
      expect(visibleText).not.toContain(forbidden);
    }

    // Verify Copy Message clipboard content is also sanitized
    const copyBtns = page.locator('button[title="Copy Message"]');
    await copyBtns.last().click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied.length).toBeGreaterThan(0);
    for (const forbidden of [
      '/var/task/server.cjs',
      'node_modules/pg',
      'DrizzleQueryError',
      'postgres://admin:supersecret',
      'sk-secret12345678901234567890',
    ]) {
      expect(copied).not.toContain(forbidden);
    }
  });

  test('Scenario G: Normal streaming completion persists cleanly across reload & History Archive restore', async ({ page }) => {
    const backend = await setupStatefulBackend(page, {
      chatMode: 'stream-normal',
    });

    await page.goto('/app');
    await sendChatPrompt(page, 'Complete normal stream test');

    await expect(
      page.getByText('Part one from mocked stream. Part two completed cleanly.'),
    ).toBeVisible();
    await expect(page.getByTestId('message-stopped-badge')).toHaveCount(0);

    await expect
      .poll(() => {
        const s = backend.getState().sessions[0] as any;
        if (!s || !Array.isArray(s.messages)) return false;
        return s.messages.some(
          (m: any) =>
            m.role === 'model' &&
            !m.stopped &&
            String(m.content || '').includes('Part two completed cleanly.'),
        );
      })
      .toBe(true);

    await page.reload();
    await page.getByRole('button', { name: /history archive/i }).click();
    await page.getByText('Complete normal stream test').first().click();
    await expect(
      page.getByText('Part one from mocked stream. Part two completed cleanly.'),
    ).toBeVisible();
    await expect(page.getByTestId('message-stopped-badge')).toHaveCount(0);
  });
});
