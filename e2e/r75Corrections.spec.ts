import { expect, test, type Page } from '@playwright/test';

/**
 * DevGenie — Post-P01-A-02 R7.5 Browser Regression Suite (Mocked Backend)
 *
 * Uses deterministic barriers & deferred HTTP acknowledgements (ZERO waitForTimeout sleeps)
 * and production SSE event types (`text`, `event: end` — never unsupported `token`).
 *
 * Tests:
 * - R75-PW01: Concurrent A & B streaming -> Stop A via real Stop button -> B continues streaming & completes
 * - R75-PW02: Controlled delayed preference ACK (A -> B held -> A -> release B -> reload restores A)
 * - R75-PW03: Rapid A -> B -> C -> A with held B acknowledgement converges cleanly to A
 * - R75-PW04: Failed intermediate preference PUT (HTTP 503) leaves preference dirty & recoverable
 */

const SYNTHETIC_TOKEN = 'devgenie-r75-mock-session-token';
const SYNTHETIC_USER = {
  id: 'usr-r75-mock',
  email: 'r75-mock@devgenie.invalid',
  name: 'R7.5 Mock User',
  role: 'user',
};

const BASE_KEYS = [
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
  {
    id: 'key-google-c',
    name: 'Google Key C',
    provider: 'google',
    key: 'AIza-synthetic-google-c-9999',
    models: ['gemini-2.5-flash'],
  },
];

interface DeferredVoid {
  promise: Promise<void>;
  resolve: () => void;
}

function createDeferred(): DeferredVoid {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function setupControlledR75Backend(
  page: Page,
  options: {
    keys?: typeof BASE_KEYS;
    activeKeyId?: string;
    holdPrefKeyOnce?: string;
    failPrefKeyOnce?: string;
  } = {},
) {
  const keys = options.keys ?? BASE_KEYS.slice(0, 2);
  const state = {
    apiKeys: keys.map((k) => ({ ...k })),
    activeKeyId: options.activeKeyId ?? 'key-google-a',
    globalEnabledModels: ['gemini-2.5-flash'],
    customSkills: [],
    sessions: [] as Array<Record<string, any>>,
    theme: 'dark',
    currentModel: 'gemini-2.5-flash',
    showSkillSuggestions: true,
  };
  let revision = 1;
  const putLog: Array<Record<string, any>> = [];
  let heldTriggered = false;
  let heldCommitted = false;
  let failTriggered = false;
  const holdObserved = createDeferred();
  const releaseHold = createDeferred();

  await page.addInitScript(
    ({ token }) => {
      try {
        window.localStorage.setItem('devengine_session', token);
        window.localStorage.setItem('session', token);
      } catch {
        // ignore storage restrictions
      }
      const win = window as any;
      win.__r75Streams = [];
      win.__r75Emit = (idx: number, type: string, data: unknown) => {
        const s = win.__r75Streams[idx];
        if (!s || s.closed) return false;
        s.send(`data: ${JSON.stringify({ type, data })}\n\n`);
        return true;
      };
      win.__r75End = (idx: number) => {
        const s = win.__r75Streams[idx];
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
        let body: Record<string, any> = {};
        try {
          body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        } catch {
          body = {};
        }
        const encoder = new TextEncoder();
        const entry: any = {
          index: win.__r75Streams.length,
          prompt: body.message ?? '',
          sessionId: body.sessionId ?? '',
          aborted: false,
          closed: false,
          send: (_d: string) => {},
          close: () => {},
        };
        win.__r75Streams.push(entry);

        const readable = new ReadableStream<Uint8Array>({
          start(controller) {
            entry.send = (chunk: string) => {
              if (entry.closed) return;
              try {
                controller.enqueue(encoder.encode(chunk));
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
                // already closed
              }
            };
            entry.send(': sse connected\n\n');
            if (init?.signal) {
              if (init.signal.aborted) {
                entry.aborted = true;
                entry.close();
                return;
              }
              init.signal.addEventListener(
                'abort',
                () => {
                  entry.aborted = true;
                  entry.close();
                },
                { once: true },
              );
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
    { token: SYNTHETIC_TOKEN },
  );

  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: SYNTHETIC_USER }) }),
  );
  await page.route('**/api/user/keys', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          keys: state.apiKeys.map((k) => ({
            id: k.id,
            name: k.name,
            provider: k.provider,
            maskedKey: `${k.key.slice(0, 4)}****${k.key.slice(-4)}`,
            models: k.models,
            status: 'verified',
          })),
          activeKeyId: state.activeKeyId,
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) });
  });
  await page.route('**/api/workspace/capabilities', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ executionEnabled: false, code: 'EXECUTION_DISABLED', provider: 'e2b' }),
    }),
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
    if (req.method() === 'PUT') {
      const payload = (req.postDataJSON() ?? {}) as Record<string, any>;
      putLog.push(payload);
      const prefKey = payload?.preferences?.activeKeyId ?? payload?.activeKeyId;

      if (options.failPrefKeyOnce && prefKey === options.failPrefKeyOnce && !failTriggered) {
        failTriggered = true;
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Controlled transient backend outage', code: 'DB_UNAVAILABLE' }),
        });
      }

      if (options.holdPrefKeyOnce && prefKey === options.holdPrefKeyOnce && !heldTriggered) {
        heldTriggered = true;
        // Apply B on backend before holding its HTTP ACK (covers RACE02 & RACE03)
        state.activeKeyId = prefKey;
        heldCommitted = true;
        holdObserved.resolve();
        await releaseHold.promise;
      }

      revision += 1;
      if (typeof prefKey === 'string') {
        state.activeKeyId = prefKey;
      }
      if (Array.isArray(payload?.preferences?.enabledModels)) {
        state.globalEnabledModels = payload.preferences.enabledModels.map(String);
      }
      if (typeof payload?.preferences?.currentModel === 'string') {
        state.currentModel = payload.preferences.currentModel;
      }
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
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  return {
    getState: () => state,
    getPutLog: () => putLog,
    waitForHeldPrefDispatch: () => holdObserved.promise,
    isHeldCommitted: () => heldCommitted,
    releaseHeldPref: () => releaseHold.resolve(),
  };
}

async function sendPrompt(page: Page, text: string) {
  const input = page.locator('textarea').first();
  await expect(input).toBeVisible();
  await input.fill(text);
  await input.press('Enter');
}

async function clickNewChat(page: Page) {
  await page.getByRole('heading', { name: 'DevGenie AI' }).click();
}

async function openSessionFromHistory(page: Page, titleOrText: string) {
  const historyBtn = page.getByRole('button', { name: /history archive/i });
  await expect(historyBtn).toBeVisible();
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

async function selectKeyInSettings(page: Page, keyName: string) {
  const manageBtn = page.getByRole('button', { name: /manage api keys/i });
  const keyHeading = page.getByRole('heading', { name: /key infrastructure/i });
  const nodeHeading = page.getByRole('heading', { name: /node configuration/i });
  if (!(await keyHeading.isVisible().catch(() => false)) && !(await nodeHeading.isVisible().catch(() => false))) {
    await manageBtn.click();
  }
  if (await nodeHeading.isVisible().catch(() => false)) {
    const firstTab = page.locator('div.flex.items-center.gap-4.border-b button').first();
    if (await firstTab.isVisible().catch(() => false)) {
      await firstTab.click();
    }
  }
  await expect(page.getByText(keyName).first()).toBeVisible();
  await page.getByText(keyName).first().click();
  const makeActiveBtn = page.getByRole('button', { name: /make active/i });
  await expect(makeActiveBtn).toBeVisible();
  await makeActiveBtn.click();
  await expect(page.getByText('Active Identity')).toBeVisible();
}

test.describe('R7.5 Targeted Cancellation Isolation & Preference Race Suite', () => {
  test('R75-PW01: concurrent A and B streaming — Stop A via real Stop button leaves B generating and completing cleanly', async ({ page }) => {
    await setupControlledR75Backend(page);
    await page.goto('/app');
    await expect(page.locator('#model-selector-container')).toBeVisible();

    // 1. Start generation A
    await sendPrompt(page, 'Alpha concurrent task');
    await page.waitForFunction(() => (window as any).__r75Streams.length === 1);
    await page.evaluate(() => {
      (window as any).__r75Emit(0, 'text', 'ALPHA_PARTIAL_R75 ');
    });
    await expect(page.getByText('ALPHA_PARTIAL_R75')).toBeVisible();

    // 2. Open new chat and start generation B (global abortControllerRef now points to B!)
    await clickNewChat(page);
    await sendPrompt(page, 'Beta concurrent task');
    await page.waitForFunction(() => (window as any).__r75Streams.length === 2);
    await page.evaluate(() => {
      (window as any).__r75Emit(1, 'text', 'BETA_START_R75 ');
    });
    await expect(page.getByText('BETA_START_R75')).toBeVisible();

    // 3. Return to session A and click the actual Stop Generation button
    await openSessionFromHistory(page, 'Alpha concurrent task');
    const stopBtn = page.getByTestId('stop-generation-btn');
    await expect(stopBtn).toBeVisible();
    await stopBtn.click();

    await expect(page.getByTestId('message-stopped-badge')).toBeVisible();
    const afterStopA = await page.evaluate(() => ({
      aAborted: (window as any).__r75Streams[0].aborted,
      bAborted: (window as any).__r75Streams[1].aborted,
      bClosed: (window as any).__r75Streams[1].closed,
    }));
    expect(afterStopA.aAborted).toBe(true);
    expect(afterStopA.bAborted).toBe(false);
    expect(afterStopA.bClosed).toBe(false);

    // 4. Continue streaming chunks to B and complete it cleanly
    const emittedB = await page.evaluate(() => {
      const ok = (window as any).__r75Emit(1, 'text', 'BETA_FINISHED_R75');
      (window as any).__r75End(1);
      return ok;
    });
    expect(emittedB).toBe(true);

    // 5. Switch back to B and verify full content completed without stopped badge or A contamination
    await openSessionFromHistory(page, 'Beta concurrent task');
    await expect(page.getByText('BETA_FINISHED_R75')).toBeVisible();
    await expect(page.getByText('BETA_START_R75')).toBeVisible();
    await expect(page.getByText('ALPHA_PARTIAL_R75')).toHaveCount(0);
    await expect(page.getByTestId('message-stopped-badge')).toHaveCount(0);
  });

  test('R75-PW02: controlled delayed preference ACK (A -> B held -> A -> release B) converges to A across reload', async ({ page }) => {
    const backend = await setupControlledR75Backend(page, {
      activeKeyId: 'key-google-a',
      holdPrefKeyOnce: 'key-or-b',
    });
    await page.goto('/app');
    await expect(page.locator('#model-selector-container')).toBeVisible();

    // Select B and wait until backend has received & committed B while holding its HTTP ACK
    await selectKeyInSettings(page, 'OpenRouter Key B');
    await backend.waitForHeldPrefDispatch();
    expect(backend.isHeldCommitted()).toBe(true);

    // Switch back to A while B's HTTP acknowledgement is STILL held
    await selectKeyInSettings(page, 'Google Key A');

    // Release delayed B response
    backend.releaseHeldPref();

    // Backend must converge cleanly to Google A (no stale B overwrite)
    await expect
      .poll(() => backend.getState().activeKeyId)
      .toBe('key-google-a');

    const observedKeys = backend
      .getPutLog()
      .map((entry) => entry?.preferences?.activeKeyId ?? entry?.activeKeyId)
      .filter((id): id is string => typeof id === 'string');
    const idxB = observedKeys.indexOf('key-or-b');
    const idxAAfterB = idxB >= 0 ? observedKeys.indexOf('key-google-a', idxB + 1) : -1;
    expect(idxB).toBeGreaterThanOrEqual(0);
    expect(idxAAfterB).toBeGreaterThan(idxB);

    // Reload from persisted mocked backend and verify Google A & compatible model restored
    await page.reload();
    await expect(page.locator('#model-selector-container')).toBeVisible();
    await page.locator('#model-selector-container').click();
    await expect(page.getByText('GOOGLE Models', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: /gemini-2\.5-flash/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /llama-3\.3-70b-instruct/i })).toHaveCount(0);
  });

  test('R75-PW03: rapid A -> B -> C -> A with held B ACK converges to A with bounded requests', async ({ page }) => {
    const backend = await setupControlledR75Backend(page, {
      keys: BASE_KEYS,
      activeKeyId: 'key-google-a',
      holdPrefKeyOnce: 'key-or-b',
    });
    await page.goto('/app');
    await expect(page.locator('#model-selector-container')).toBeVisible();

    await selectKeyInSettings(page, 'OpenRouter Key B');
    await backend.waitForHeldPrefDispatch();

    await selectKeyInSettings(page, 'Google Key C');
    await selectKeyInSettings(page, 'Google Key A');

    backend.releaseHeldPref();

    await expect
      .poll(() => backend.getState().activeKeyId)
      .toBe('key-google-a');

    // Bounded request count — must not spin in an infinite reconcile loop
    const prefPuts = backend
      .getPutLog()
      .map((entry) => entry?.preferences?.activeKeyId ?? entry?.activeKeyId)
      .filter((id): id is string => typeof id === 'string');
    expect(prefPuts.length).toBeLessThanOrEqual(5);
    expect(prefPuts[prefPuts.length - 1]).toBe('key-google-a');
  });

  test('R75-PW04: failed intermediate preference PUT (503) leaves state recoverable without retry storm', async ({ page }) => {
    const backend = await setupControlledR75Backend(page, {
      activeKeyId: 'key-google-a',
      failPrefKeyOnce: 'key-or-b',
    });
    await page.goto('/app');
    await expect(page.locator('#model-selector-container')).toBeVisible();

    await selectKeyInSettings(page, 'OpenRouter Key B');
    await expect
      .poll(() => backend.getPutLog().some((e) => (e?.preferences?.activeKeyId ?? e?.activeKeyId) === 'key-or-b'))
      .toBe(true);

    // Backend still on A after controlled 503 failure (no unbounded retry storm)
    expect(backend.getState().activeKeyId).toBe('key-google-a');
    expect(backend.getPutLog().length).toBeLessThanOrEqual(2);

    // Subsequent valid preference selection recovers cleanly
    await selectKeyInSettings(page, 'Google Key A');
    await selectKeyInSettings(page, 'OpenRouter Key B');
    await expect
      .poll(() => backend.getState().activeKeyId)
      .toBe('key-or-b');
  });
});
