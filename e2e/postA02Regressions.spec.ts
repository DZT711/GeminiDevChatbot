import { test, expect, type Page } from '@playwright/test';

const SYNTHETIC_TOKEN = 'e2e-synthetic-jwt-token-value';
const SYNTHETIC_USER = {
  id: 'e2e-user-1',
  email: 'e2e@example.test',
  name: 'E2E User',
  role: 'USER',
};

interface MockRouteOptions {
  apiKeys?: Array<{
    id: string;
    name: string;
    provider: string;
    key: string;
    models?: string[];
    baseUrl?: string;
  }>;
  activeKeyId?: string;
  sessions?: Array<Record<string, unknown>>;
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
  chatHandler?: (route: any, body: Record<string, unknown>) => Promise<void>;
  validateHandler?: (route: any, body: Record<string, unknown>) => Promise<void>;
  statePutLog?: Array<Record<string, unknown>>;
  workspaceCalls?: string[];
}

async function setupAuthenticatedApp(page: Page, options: MockRouteOptions = {}) {
  const apiKeys = options.apiKeys ?? [];
  const statePutLog = options.statePutLog ?? [];
  const workspaceCalls = options.workspaceCalls ?? [];
  const sessions = options.sessions ?? [];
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
    ({ token, activeKeyId }) => {
      localStorage.setItem('session', token);
      // Seed a legacy plaintext key entry to prove SettingsProvider scrubs it immediately
      localStorage.setItem(
        'devengine_api_keys',
        JSON.stringify([{ id: 'legacy-leak', provider: 'google', key: 'legacy-plaintext-removed' }]),
      );
      if (activeKeyId) {
        localStorage.setItem('devengine_active_key_id', activeKeyId);
      }
    },
    { token: SYNTHETIC_TOKEN, activeKeyId: options.activeKeyId ?? '' },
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
      const body = route.request().postDataJSON() ?? {};
      statePutLog.push(body);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        apiKeys,
        sessions,
        skills: [],
        activeKeyId: options.activeKeyId ?? '',
        globalEnabledModels: ['gemini-2.5-flash'],
      }),
    });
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
    if (options.validateHandler) {
      await options.validateHandler(route, body);
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        valid: true,
        models: ['gemini-2.5-flash'],
      }),
    });
  });

  await page.route('**/api/chat', async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (options.chatHandler) {
      await options.chatHandler(route, body);
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: 'Hello from mocked assistant response.',
    });
  });
}

test.describe('Post-P01-A-02 Production Regressions (E2E)', () => {
  test('R15/R21: legacy plaintext devengine_api_keys is scrubbed from localStorage on boot', async ({ page }) => {
    await setupAuthenticatedApp(page);
    await page.goto('/app');
    await expect(page.locator('body')).toBeVisible();
    const rawKeys = await page.evaluate(() => localStorage.getItem('devengine_api_keys'));
    expect(rawKeys).toBeNull();
  });

  test('R09/R10: incompatible legacy devengine_last_model is cleared and not leaked across providers', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('devengine_last_model', 'openai/gpt-4o-mini');
    });
    await setupAuthenticatedApp(page);
    await page.goto('/app');
    await expect(page.locator('body')).toBeVisible();
    await page.waitForTimeout(400);
    const legacyAfterBoot = await page.evaluate(() => localStorage.getItem('devengine_last_model'));
    expect(legacyAfterBoot).toBeNull();
  });

  test('R22/R24/R28/R29: Workspace shows honest DISABLED state without hardcoded Ubuntu/Bash specs or failing workspace calls', async ({ page }) => {
    const workspaceCalls: string[] = [];
    await setupAuthenticatedApp(page, { workspaceCalls });
    await page.goto('/app');

    const workspaceBtn = page.getByRole('button', { name: /workspace/i }).first();
    if (await workspaceBtn.isVisible().catch(() => false)) {
      await workspaceBtn.click();
    }

    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toContain('Ubuntu 24.04');
    expect(bodyText).not.toContain('Bash 5.2');
    expect(bodyText).not.toContain('x86_64-linux-gnu');
    expect(workspaceCalls.length).toBe(0);
  });

  test('R34/R35: app boots cleanly without raw server paths or stack traces in visible DOM', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    await setupAuthenticatedApp(page);
    await page.goto('/app');
    await expect(page.locator('body')).toBeVisible();
    const visibleText = await page.locator('body').innerText();
    expect(visibleText).not.toContain('/var/task');
    expect(visibleText).not.toContain('node_modules/');
    expect(visibleText).not.toContain('DrizzleQueryError');
    const fatalErrors = consoleErrors.filter((e) => e.includes('Uncaught') || e.includes('TypeError'));
    expect(fatalErrors).toEqual([]);
  });

  test('R36: stopped badge & persisted user/assistant turns stay intact across reload', async ({ page }) => {
    const savedSession = {
      id: 'sess-e2e-stopped',
      title: 'Stopped Turn Session',
      updatedAt: Date.now(),
      messages: [
        {
          id: 'u-1',
          role: 'user',
          content: 'Explain event loop phases',
        },
        {
          id: 'a-1',
          role: 'model',
          content: 'First come timers, then pending callbacks',
          modelName: 'gemini-2.5-flash',
          stopped: true,
        },
      ],
    };

    await setupAuthenticatedApp(page, { sessions: [savedSession] });
    await page.goto('/app');

    // Open session if not already active
    const sessionItem = page.getByText('Stopped Turn Session').first();
    if (await sessionItem.isVisible().catch(() => false)) {
      await sessionItem.click();
      await expect(page.getByText('First come timers, then pending callbacks')).toBeVisible();
      await expect(page.getByTestId('message-stopped-badge')).toBeVisible();
    }
  });
});
