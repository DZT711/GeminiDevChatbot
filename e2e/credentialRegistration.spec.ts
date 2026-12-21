import { test, expect, type Page } from '@playwright/test';

// Secret-safe defaults for credential registration flows.
test.use({ trace: 'off', screenshot: 'off' });

const SYNTHETIC_TOKEN = 'e2e-cred-reg-synthetic-jwt';
const SYNTHETIC_USER = {
  id: 'e2e-cred-reg-user',
  email: 'cred-reg@example.test',
  name: 'Credential Tester',
  role: 'USER',
};

const SYNTH_KEY_1 = 'AIzaSySynthTestKeyOne000000000001';
const SYNTH_KEY_2 = 'AIzaSySynthTestKeyTwo000000000002';

interface MockKeyRecord {
  id: string;
  name: string;
  provider: string;
  hasKey: boolean;
  maskedKey: string;
  lastFour: string;
  key: string;
  baseUrl?: string;
  models: string[];
}

function toMasked(id: string, name: string, provider: string, rawKey: string, models: string[] = ['gemini-2.5-flash']): MockKeyRecord {
  const lastFour = rawKey.slice(-4);
  const maskedKey = `••••••••${lastFour}`;
  return {
    id,
    name,
    provider,
    hasKey: true,
    maskedKey,
    lastFour,
    key: maskedKey,
    models,
  };
}

interface CredBackendOptions {
  postKeyMode?: 'ok' | 'hang' | 'fail-503' | 'lost-ack-stored' | 'lost-ack-missing';
  verifyMode?: 'ok' | 'fail-503' | 'invalid-401' | 'hang';
  seedKey1?: boolean;
}

async function setupCredentialBackend(page: Page, options: CredBackendOptions = {}) {
  const keys: MockKeyRecord[] = options.seedKey1 === false
    ? []
    : [toMasked('key-1', 'Primary Google Key', 'google', SYNTH_KEY_1)];
  let activeKeyId = keys[0]?.id ?? '';
  let postKeyMode = options.postKeyMode ?? 'ok';
  let verifyMode = options.verifyMode ?? 'ok';
  let postKeyCalls = 0;
  let verifyCalls = 0;
  const statePutBodies: Array<Record<string, unknown>> = [];
  const sessions: Array<Record<string, unknown>> = [];

  await page.addInitScript(({ token }) => {
    localStorage.setItem('session', token);
  }, { token: SYNTHETIC_TOKEN });

  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: SYNTHETIC_USER }) }),
  );

  await page.route('**/api/models/custom', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: [] }) }),
  );

  await page.route('**/api/user/state', async (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          apiKeys: keys,
          activeKeyId,
          sessions,
          customSkills: [],
          globalEnabledModels: ['gemini-2.5-flash'],
          theme: 'midnight',
          revision: 1,
        }),
      });
    }
    const body = JSON.parse(route.request().postData() || '{}');
    statePutBodies.push(body);
    if (typeof body.activeKeyId === 'string') activeKeyId = body.activeKeyId;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        acceptedWrite: true,
        staleIgnored: false,
        revision: 2,
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
    });
  });

  await page.route('**/api/user/keys', async (route) => {
    const method = route.request().method();
    if (method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ keys, activeKeyId }),
      });
    }
    if (method === 'POST') {
      postKeyCalls += 1;
      const body = JSON.parse(route.request().postData() || '{}');
      if (postKeyMode === 'hang') {
        await new Promise((r) => setTimeout(r, 25_000));
        return route.abort('timedout');
      }
      if (postKeyMode === 'fail-503') {
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Encryption service temporarily unavailable.', code: 'ENCRYPTION_UNAVAILABLE' }),
        });
      }
      const existing = keys.find((k) => k.id === body.id);
      if (postKeyMode === 'lost-ack-stored') {
        if (!existing) {
          keys.push(toMasked(body.id, body.name, body.provider, body.key || SYNTH_KEY_2));
          if (body.setActive) activeKeyId = body.id;
        }
        return route.abort('connectionreset');
      }
      if (postKeyMode === 'lost-ack-missing') {
        return route.abort('connectionreset');
      }
      const record = existing ?? toMasked(body.id, body.name, body.provider, body.key || SYNTH_KEY_2);
      if (!existing) {
        keys.push(record);
      }
      if (body.setActive) activeKeyId = record.id;
      return route.fulfill({
        status: existing ? 200 : 201,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, alreadyExists: Boolean(existing), key: record, activeKeyId }),
      });
    }
    return route.continue();
  });

  await page.route('**/api/user/keys/*', async (route) => {
    const method = route.request().method();
    const id = decodeURIComponent(route.request().url().split('/api/user/keys/')[1] || '');
    if (method === 'PATCH') {
      const body = JSON.parse(route.request().postData() || '{}');
      const idx = keys.findIndex((k) => k.id === id);
      if (idx === -1) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Not found' }) });
      if (Array.isArray(body.models)) keys[idx] = { ...keys[idx], models: body.models };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, key: keys[idx] }) });
    }
    if (method === 'DELETE') {
      const idx = keys.findIndex((k) => k.id === id);
      if (idx === -1) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Not found' }) });
      keys.splice(idx, 1);
      if (activeKeyId === id) activeKeyId = '';
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) });
    }
    return route.continue();
  });

  await page.route('**/api/keys/validate', async (route) => {
    verifyCalls += 1;
    if (verifyMode === 'hang') {
      await new Promise((r) => setTimeout(r, 25_000));
      return route.abort('timedout');
    }
    if (verifyMode === 'fail-503') {
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ valid: false, status: 'UNVERIFIED', reasonCode: 'RATE_LIMITED', error: 'Quota busy' }),
      });
    }
    if (verifyMode === 'invalid-401') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ valid: false, status: 'INVALID', error: 'API key rejected by provider' }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        valid: true,
        status: 'VALID',
        discoveredModels: [{ id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' }],
      }),
    });
  });

  return {
    getKeys: () => keys,
    getPostKeyCalls: () => postKeyCalls,
    getVerifyCalls: () => verifyCalls,
    getStatePutBodies: () => statePutBodies,
    setPostKeyMode: (m: CredBackendOptions['postKeyMode']) => { if (m) postKeyMode = m; },
    setVerifyMode: (m: CredBackendOptions['verifyMode']) => { if (m) verifyMode = m; },
  };
}

async function openAddKeyForm(page: Page) {
  await page.goto('/app');
  await page.getByRole('button', { name: /manage api keys/i }).click();
  await expect(page.getByRole('button', { name: /add new/i })).toBeVisible();
  await page.getByRole('button', { name: /add new/i }).click();
  await expect(page.getByText('Register Neural Key')).toBeVisible();
}

test.describe('Credential Registration Resilience (KEY-PW01–KEY-PW08)', () => {
  test('KEY-PW01: saving key2 persists via POST /api/user/keys, preserves key1, and survives reload', async ({ page }) => {
    const backend = await setupCredentialBackend(page);
    await openAddKeyForm(page);
    await page.getByPlaceholder('Work Key').fill('Backup Google Key');
    await page.getByPlaceholder(/AIza|AQ/i).fill(SYNTH_KEY_2);
    await page.getByRole('button', { name: /save credentials/i }).click();

    await expect(page.getByTestId('credential-registration-status')).toBeVisible();
    await expect(page.getByText('Primary Google Key')).toBeVisible();
    await expect(page.getByText('Backup Google Key')).toBeVisible();
    expect(backend.getKeys().length).toBe(2);

    await page.reload();
    await page.getByRole('button', { name: /manage api keys/i }).click();
    await expect(page.getByText('Primary Google Key')).toBeVisible();
    await expect(page.getByText('Backup Google Key')).toBeVisible();
  });

  test('KEY-PW02: verification 503 marks verification_pending while keeping key2 saved', async ({ page }) => {
    const backend = await setupCredentialBackend(page, { verifyMode: 'fail-503' });
    await openAddKeyForm(page);
    await page.getByPlaceholder('Work Key').fill('Pending Verify Key');
    await page.getByPlaceholder(/AIza|AQ/i).fill(SYNTH_KEY_2);
    await page.getByRole('button', { name: /save credentials/i }).click();

    await expect(page.getByTestId('credential-registration-status')).toContainText(/saved|pending|temporarily/i);
    expect(backend.getKeys().length).toBe(2);
  });

  test('KEY-PW03: invalid verification keeps saved key intact with clear verification_failed notice', async ({ page }) => {
    const backend = await setupCredentialBackend(page, { verifyMode: 'invalid-401' });
    await openAddKeyForm(page);
    await page.getByPlaceholder('Work Key').fill('Unverified Key');
    await page.getByPlaceholder(/AIza|AQ/i).fill(SYNTH_KEY_2);
    await page.getByRole('button', { name: /save credentials/i }).click();

    await expect(page.getByTestId('credential-registration-status')).toContainText(/saved|rejected|invalid/i);
    expect(backend.getKeys().length).toBe(2);
  });

  test('KEY-PW04: hanging save shows Cancel Save and recovers cleanly without leaving stuck Saving state', async ({ page }) => {
    await setupCredentialBackend(page, { postKeyMode: 'hang' });
    await openAddKeyForm(page);
    await page.getByPlaceholder('Work Key').fill('Cancelled Key');
    await page.getByPlaceholder(/AIza|AQ/i).fill(SYNTH_KEY_2);
    await page.getByRole('button', { name: /save credentials/i }).click();

    const cancelBtn = page.getByRole('button', { name: /cancel save/i });
    await expect(cancelBtn).toBeVisible();
    await expect(page.getByTestId('credential-registration-status')).toHaveCount(1);
    await cancelBtn.click();

    await expect(page.getByRole('button', { name: /save credentials/i })).toBeVisible();
    await expect(page.getByTestId('credential-registration-status')).toHaveCount(1);
    await expect(page.getByTestId('credential-registration-status')).toContainText(/cancel/i);
  });

  test('KEY-PW05: lost ack when server already persisted reconciles via GET /api/user/keys without duplicates', async ({ page }) => {
    const backend = await setupCredentialBackend(page, { postKeyMode: 'lost-ack-stored' });
    await openAddKeyForm(page);
    await page.getByPlaceholder('Work Key').fill('Reconciled Key');
    await page.getByPlaceholder(/AIza|AQ/i).fill(SYNTH_KEY_2);
    await page.getByRole('button', { name: /save credentials/i }).click();

    await expect(page.getByText('Reconciled Key')).toBeVisible();
    expect(backend.getKeys().length).toBe(2);
    expect(backend.getPostKeyCalls()).toBe(1);
  });

  test('KEY-PW06: save failure (503) surfaces save_failed without losing existing key1', async ({ page }) => {
    const backend = await setupCredentialBackend(page, { postKeyMode: 'fail-503' });
    await openAddKeyForm(page);
    await page.getByPlaceholder('Work Key').fill('Failed Key');
    await page.getByPlaceholder(/AIza|AQ/i).fill(SYNTH_KEY_2);
    await page.getByRole('button', { name: /save credentials/i }).click();

    await expect(page.getByText('Primary Google Key')).toBeVisible();
    await expect(page.getByTestId('credential-registration-status')).toHaveCount(1);
    expect(backend.getKeys().length).toBe(1);
  });

  test('KEY-PW09: lost ack with missing key shows single error banner, error code, and Refresh Keys action', async ({ page }) => {
    await setupCredentialBackend(page, { postKeyMode: 'lost-ack-missing' });
    await openAddKeyForm(page);
    await page.getByPlaceholder('Work Key').fill('key4');
    await page.getByPlaceholder(/AIza|AQ/i).fill(SYNTH_KEY_2);
    await page.getByRole('button', { name: /save credentials/i }).click();

    const banner = page.getByTestId('credential-registration-status');
    await expect(banner).toHaveCount(1);
    await expect(banner).toContainText(/NETWORK_UNCERTAIN/i);
    const refreshBtn = page.getByRole('button', { name: /refresh keys/i });
    await expect(refreshBtn).toBeVisible();
    await refreshBtn.click();
    await expect(banner).toContainText(/not found|safe to retry/i);
  });

  test('KEY-PW07: duplicate rapid clicks issue only one POST /api/user/keys call', async ({ page }) => {
    const backend = await setupCredentialBackend(page);
    await openAddKeyForm(page);
    await page.getByPlaceholder('Work Key').fill('Single Post Key');
    await page.getByPlaceholder(/AIza|AQ/i).fill(SYNTH_KEY_2);
    const saveBtn = page.getByRole('button', { name: /save credentials/i });
    await saveBtn.evaluate((el) => {
      (el as HTMLButtonElement).click();
      (el as HTMLButtonElement).click();
    });
    await expect(page.getByText('Single Post Key')).toBeVisible();
    expect(backend.getPostKeyCalls()).toBe(1);
  });

  test('KEY-PW08: zero plaintext key ever appears in DOM, localStorage, or routine PUT /api/user/state', async ({ page }) => {
    const backend = await setupCredentialBackend(page);
    await openAddKeyForm(page);
    await page.getByPlaceholder('Work Key').fill('Secret Safe Key');
    await page.getByPlaceholder(/AIza|AQ/i).fill(SYNTH_KEY_2);
    await page.getByRole('button', { name: /save credentials/i }).click();
    await expect(page.getByText('Secret Safe Key')).toBeVisible();

    const bodyText = await page.locator('body').innerText();
    expect(bodyText.includes(SYNTH_KEY_1)).toBe(false);
    expect(bodyText.includes(SYNTH_KEY_2)).toBe(false);

    const lsDump = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
    expect(lsDump.includes(SYNTH_KEY_1)).toBe(false);
    expect(lsDump.includes(SYNTH_KEY_2)).toBe(false);

    for (const putBody of backend.getStatePutBodies()) {
      expect(JSON.stringify(putBody).includes(SYNTH_KEY_2)).toBe(false);
      expect(putBody.apiKeys).toBeUndefined();
    }
  });
});
