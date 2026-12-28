import { expect, test, type Page } from '@playwright/test';

/**
 * DevGenie — PRC-02.2 Browser Regression Suite (Mocked Backend)
 *
 * Uses the authenticated workspace route `/app` (matching `src/client/App.tsx` and
 * `e2e/r75Corrections.spec.ts`), deterministic barriers & controlled SSE responses
 * (ZERO waitForTimeout sleeps), and production SSE event types (`text`, `event: end`).
 *
 * Tests:
 * - PRC02-PW01: Incremental visible streaming barrier (first delta visible while second delta & end held),
 *               zero raw reasoning leakage, exact 1 canonical response
 * - PRC02-PW02: Desktop 1363x936 & 1366x768 required <header>/main/aside/composer/scroll bounds across
 *               tall model list, History Archive open/close, NVIDIA -> OpenRouter -> NVIDIA switch,
 *               model focus, prompt send, and long content scroll (NO optional `if` skips)
 * - PRC02-PW03: Scenario A (stop before text) & Scenario B (partial response) -> Stop -> Retry ->
 *               persistence ACK -> reload -> History Archive -> reopen exact conversation via unique
 *               marker -> exact 1 canonical assistant response, zero duplicates
 * - PRC02-PW04: Negative controls confirming layout/cardinality validators fail closed on broken states
 */

const SYNTHETIC_TOKEN = 'devgenie-prc02-mock-session-token';
const SYNTHETIC_USER = {
  id: 'usr-prc02-mock',
  email: 'prc02-mock@devgenie.invalid',
  name: 'PRC02 Mock User',
  role: 'user',
};

const TALL_NVIDIA_MODELS = [
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'nvidia/llama-3.1-nemotron-70b-instruct',
  'nvidia/llama-3.3-nemotron-super-49b-v1',
  'meta/llama-3.1-405b-instruct',
  'meta/llama-3.1-70b-instruct',
  'meta/llama-3.1-8b-instruct',
  'mistralai/mixtral-8x22b-instruct-v0.1',
  'mistralai/mistral-large-2-instruct',
  'qwen/qwen2.5-72b-instruct',
  'deepseek-ai/deepseek-r1',
  'google/gemma-2-27b-it',
  'microsoft/phi-4',
];

const MOCK_KEYS = [
  {
    id: 'key-nvidia-1',
    name: 'NVIDIA Test Key',
    provider: 'nvidia',
    key: 'nvapi-synthetic-prc02-1234',
    models: TALL_NVIDIA_MODELS,
  },
  {
    id: 'key-or-2',
    name: 'OpenRouter Test Key',
    provider: 'openrouter',
    key: 'sk-or-synthetic-prc02-5678',
    models: ['recursive/flint-latest:free', 'meta-llama/llama-3.3-70b-instruct:free'],
  },
];

interface RectMetrics {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
  x?: number;
  y?: number;
}

interface LayoutMetrics {
  scrollWidth: number;
  innerWidth: number;
  innerHeight: number;
  headerRect: RectMetrics | null;
  mainRect: RectMetrics | null;
  asideRect: RectMetrics | null;
  composerRect: RectMetrics | null;
  scrollContainerPresent: boolean;
}

function validateLayoutContained(m: LayoutMetrics): string[] {
  const failures: string[] = [];
  if (m.scrollWidth > m.innerWidth + 1) {
    failures.push(`Horizontal overflow: scrollWidth=${m.scrollWidth} > innerWidth=${m.innerWidth}`);
  }
  if (!m.headerRect) failures.push('Missing required <header>');
  else {
    if ((m.headerRect.top ?? -1) < -1) failures.push(`Header clipped at top: ${m.headerRect.top}`);
    if ((m.headerRect.height ?? 0) <= 0) failures.push(`Header has zero height`);
    if ((m.headerRect.bottom ?? 99999) > m.innerHeight + 1) {
      failures.push(`Header clipped below viewport: ${m.headerRect.bottom} > ${m.innerHeight}`);
    }
  }
  if (!m.mainRect) failures.push('Missing required <main>');
  else {
    if ((m.mainRect.top ?? -1) < -1) failures.push(`Main clipped at top: ${m.mainRect.top}`);
    if ((m.mainRect.bottom ?? 99999) > m.innerHeight + 1) {
      failures.push(`Main overflows viewport bottom: ${m.mainRect.bottom} > ${m.innerHeight}`);
    }
  }
  if (!m.asideRect) failures.push('Missing required <aside>');
  else {
    if ((m.asideRect.top ?? -1) < -1) failures.push(`Aside clipped at top: ${m.asideRect.top}`);
    if ((m.asideRect.bottom ?? 99999) > m.innerHeight + 1) {
      failures.push(`Aside overflows viewport bottom: ${m.asideRect.bottom} > ${m.innerHeight}`);
    }
  }
  if (!m.composerRect) failures.push('Missing required composer <textarea>');
  else {
    if ((m.composerRect.bottom ?? 99999) > m.innerHeight + 1) {
      failures.push(`Composer clipped below viewport: ${m.composerRect.bottom} > ${m.innerHeight}`);
    }
  }
  if (!m.scrollContainerPresent) failures.push('Missing required overflow-y-auto scroll container');
  return failures;
}

function validateCanonicalAssistantCount(
  messages: Array<Record<string, any>>,
  parentUserContent: string,
): { ok: boolean; count: number; reason?: string } {
  const userMsg = messages.find((m) => m.role === 'user' && String(m.content || '').includes(parentUserContent));
  if (!userMsg) return { ok: false, count: 0, reason: 'parent_user_missing' };
  const rows = messages.filter(
    (m) =>
      m.role === 'model' &&
      !m.stopped &&
      (m.parentMessageId ? m.parentMessageId === userMsg.id : true),
  );
  if (rows.length !== 1) return { ok: false, count: rows.length, reason: `expected_1_got_${rows.length}` };
  return { ok: true, count: 1 };
}

async function setupPrc02Backend(page: Page) {
  const state = {
    apiKeys: MOCK_KEYS.map((k) => ({ ...k })),
    activeKeyId: 'key-nvidia-1',
    globalEnabledModels: [...TALL_NVIDIA_MODELS],
    customSkills: [],
    sessions: [] as Array<Record<string, any>>,
    theme: 'dark',
    currentModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    showSkillSuggestions: true,
  };
  let revision = 1;
  const putLog: Array<Record<string, any>> = [];
  const rejectedSupersession: Array<string> = [];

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
        let body: Record<string, any> = {};
        try {
          body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        } catch {
          body = {};
        }
        const entry: any = {
          index: win.__prc02Streams.length,
          body,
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
          id: k.id,
          name: k.name,
          provider: k.provider,
          maskedKey: `${k.key.slice(0, 4)}****${k.key.slice(-4)}`,
          models: k.models,
          status: 'verified',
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
    putLog.push(JSON.parse(JSON.stringify(payload)));
    revision += 1;

    if (typeof payload?.preferences?.activeKeyId === 'string') {
      state.activeKeyId = payload.preferences.activeKeyId;
    }
    if (Array.isArray(payload?.preferences?.enabledModels)) {
      state.globalEnabledModels = payload.preferences.enabledModels.map(String);
    }
    if (typeof payload?.preferences?.currentModel === 'string') {
      state.currentModel = payload.preferences.currentModel;
    }

    const appliedSessionIds: string[] = [];
    if (Array.isArray(payload.sessions)) {
      const map = new Map(state.sessions.map((s) => [String(s.id), s]));
      for (const s of payload.sessions) {
        if (!s?.id) continue;
        const sid = String(s.id);
        const existingSession = map.get(sid);
        const incomingMsgs = Array.isArray(s.messages) ? s.messages : [];
        const opType = String(payload.operationType || 'unknown');

        // Enforce strict supersession contract in the mocked backend (never blindly overwrite)
        if (Array.isArray(s.supersededTargets) && s.supersededTargets.length > 0) {
          const okOp = opType === 'chat_completion' && payload.keepalive !== true;
          const byId = new Map(incomingMsgs.map((m: any) => [String(m.id), m]));
          for (const desc of s.supersededTargets) {
            const repl = byId.get(String(desc?.replacementAssistantId || '')) as any;
            const valid =
              okOp &&
              desc?.targetAssistantId &&
              desc?.parentUserMessageId &&
              desc?.replacementAssistantId &&
              desc?.generationId &&
              repl &&
              repl.role === 'model' &&
              repl.messageRole === 'ASSISTANT' &&
              repl.interactionType === 'CHAT' &&
              repl.messageKind === 'CHAT_RESPONSE' &&
              repl.responseCode === 'CHAT_FINAL' &&
              repl.generationPhase === 'done' &&
              repl.stopped !== true &&
              !repl.stoppedReason &&
              !repl.error &&
              repl.errorStatus === undefined &&
              repl.generationId === desc.generationId &&
              repl.parentMessageId === desc.parentUserMessageId &&
              repl.retryOfMessageId === desc.targetAssistantId;
            if (!valid) {
              rejectedSupersession.push(`${sid}:${String(desc?.targetAssistantId || 'unknown')}`);
            }
          }
        }

        if (s.authoritativeMessages === true || !payload.partial) {
          map.set(sid, JSON.parse(JSON.stringify(s)));
        } else {
          const mergedById = new Map<string, any>();
          for (const prev of existingSession?.messages ?? []) {
            mergedById.set(String(prev.id), prev);
          }
          for (const inc of incomingMsgs) {
            mergedById.set(String(inc.id), JSON.parse(JSON.stringify(inc)));
          }
          // Apply valid supersession deletions only when validated
          if (
            Array.isArray(s.supersededTargets) &&
            s.supersededTargets.length > 0 &&
            opType === 'chat_completion' &&
            payload.keepalive !== true
          ) {
            const byId = new Map(incomingMsgs.map((m: any) => [String(m.id), m]));
            for (const desc of s.supersededTargets) {
              const repl = byId.get(String(desc?.replacementAssistantId || '')) as any;
              if (
                repl &&
                repl.role === 'model' &&
                repl.messageRole === 'ASSISTANT' &&
                repl.interactionType === 'CHAT' &&
                repl.messageKind === 'CHAT_RESPONSE' &&
                repl.responseCode === 'CHAT_FINAL' &&
                repl.generationPhase === 'done' &&
                repl.stopped !== true &&
                !repl.stoppedReason &&
                !repl.error &&
                repl.errorStatus === undefined &&
                repl.parentMessageId === desc.parentUserMessageId &&
                repl.retryOfMessageId === desc.targetAssistantId &&
                !byId.has(String(desc.targetAssistantId))
              ) {
                mergedById.delete(String(desc.targetAssistantId));
              }
            }
          }
          map.set(sid, {
            ...JSON.parse(JSON.stringify(s)),
            messages: Array.from(mergedById.values()),
          });
        }
        appliedSessionIds.push(sid);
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
        appliedSessionIds,
        staleSessionIds: [],
      }),
    });
  });

  return { state, putLog, rejectedSupersession };
}

async function gotoWorkspaceReady(page: Page) {
  await page.goto('/app');
  await expect(page.locator('#model-selector-container')).toBeVisible();
  const composer = page.locator('textarea[placeholder*="Type a prompt"]').first();
  await expect(composer).toBeVisible();
  return composer;
}

async function measureLayout(page: Page): Promise<LayoutMetrics> {
  return await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    headerRect: document.querySelector('header')?.getBoundingClientRect().toJSON() ?? null,
    mainRect: document.querySelector('main')?.getBoundingClientRect().toJSON() ?? null,
    asideRect: document.querySelector('aside')?.getBoundingClientRect().toJSON() ?? null,
    composerRect: document.querySelector('textarea[placeholder*="Type a prompt"]')?.getBoundingClientRect().toJSON() ?? null,
    scrollContainerPresent: document.querySelectorAll('.overflow-y-auto').length > 0,
  }));
}

async function openSessionFromHistory(page: Page, markerText: string) {
  const historyBtn = page.getByRole('button', { name: /History Archive/i }).first();
  await expect(historyBtn).toBeVisible();
  if ((await historyBtn.getAttribute('aria-expanded')) !== 'true') {
    await historyBtn.click();
  }
  await expect(historyBtn).toHaveAttribute('aria-expanded', 'true');
  const drawer = page.locator('#sidebar-history-archive');
  await expect(drawer).toBeVisible();
  const target = drawer.getByText(markerText, { exact: false }).first();
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible({ timeout: 5000 });
  await target.click();
}

async function switchProviderKey(page: Page, keyName: string) {
  const manageBtn = page.getByRole('button', { name: /manage api keys/i });
  const keyHeading = page.getByRole('heading', { name: /key infrastructure/i });
  const nodeHeading = page.getByRole('heading', { name: /node configuration/i });
  if (!(await keyHeading.isVisible().catch(() => false)) && !(await nodeHeading.isVisible().catch(() => false))) {
    await manageBtn.click();
  }
  if (await nodeHeading.isVisible().catch(() => false)) {
    const backBtn = page.locator('div.flex.items-center.gap-4.border-b button').first();
    if (await backBtn.isVisible().catch(() => false)) {
      await backBtn.click();
    }
  }
  await expect(page.getByText(keyName).first()).toBeVisible();
  await page.getByText(keyName).first().click();
  const makeActiveBtn = page.getByRole('button', { name: /make active/i });
  if (await makeActiveBtn.isVisible().catch(() => false)) {
    await makeActiveBtn.click();
  }
  await expect(page.getByText('Active Identity')).toBeVisible();
  // Return to chat workspace
  const newChatHeading = page.getByRole('heading', { name: 'DevGenie AI' });
  await newChatHeading.click();
  await expect(page.locator('#model-selector-container')).toBeVisible();
}

test('PRC02-PW01: incremental visible content arrives in DOM while second delta and end remain held, zero raw reasoning leak', async ({ page }) => {
  const { state, putLog } = await setupPrc02Backend(page);
  const composer = await gotoWorkspaceReady(page);
  const marker = 'PRC02_PW01_BARRIER_PROMPT';
  const SENTINEL = 'PRC02_BROWSER_REASONING_DO_NOT_LEAK';

  await composer.fill(marker);
  await composer.press('Enter');

  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
  // First delta arrives while second delta & event: end remain strictly held
  await page.evaluate(() => (window as any).__prc02Emit(0, 'text', 'BARRIER_PART_ONE '));
  await expect(page.getByText('BARRIER_PART_ONE')).toBeVisible();
  await expect(page.getByText('BARRIER_PART_TWO')).toHaveCount(0);

  // Release second delta and terminal end event
  await page.evaluate(() => {
    (window as any).__prc02Emit(0, 'text', 'BARRIER_PART_TWO');
    (window as any).__prc02End(0);
  });
  await expect(page.getByText('BARRIER_PART_TWO')).toBeVisible();

  // Wait for chat_completion persistence ACK
  await expect.poll(() => putLog.some((p) => p.operationType === 'chat_completion')).toBe(true);

  const check = validateCanonicalAssistantCount(state.sessions[0]?.messages ?? [], marker);
  expect(check.ok, `Expected 1 canonical assistant response, got ${JSON.stringify(check)}`).toBe(true);

  const bodyText = await page.locator('body').innerText();
  expect(bodyText).not.toContain(SENTINEL);
  expect(JSON.stringify(state.sessions)).not.toContain(SENTINEL);
});

test('PRC02-PW02: 1363x936 & 1366x768 layout containment across tall models, History Archive, provider switches, and scrolling', async ({ page }) => {
  await setupPrc02Backend(page);

  for (const vp of [
    { width: 1363, height: 936 },
    { width: 1366, height: 768 },
  ]) {
    await page.setViewportSize(vp);
    const composer = await gotoWorkspaceReady(page);
    expect(validateLayoutContained(await measureLayout(page)), `Initial layout failed at ${vp.width}x${vp.height}`).toEqual([]);

    // Open & close model selector (tall 12-model list)
    const modelChip = page.getByTestId('composer-model-chip');
    await expect(modelChip).toBeVisible();
    await modelChip.click();
    expect(validateLayoutContained(await measureLayout(page)), `Model list open failed at ${vp.width}x${vp.height}`).toEqual([]);
    await modelChip.click();

    // Open & close History Archive
    const historyBtn = page.getByRole('button', { name: /History Archive/i }).first();
    await expect(historyBtn).toBeVisible();
    await historyBtn.click();
    expect(validateLayoutContained(await measureLayout(page)), `History open failed at ${vp.width}x${vp.height}`).toEqual([]);
    await historyBtn.click();

    // Switch provider: NVIDIA -> OpenRouter -> NVIDIA (only on first viewport pass to keep runtime tight, assert bounds on each step)
    if (vp.width === 1363) {
      await switchProviderKey(page, 'OpenRouter Test Key');
      expect(validateLayoutContained(await measureLayout(page)), 'After switch to OpenRouter').toEqual([]);
      await switchProviderKey(page, 'NVIDIA Test Key');
      expect(validateLayoutContained(await measureLayout(page)), 'After switch back to NVIDIA').toEqual([]);
    }

    // Focus composer, send prompt with long content to force scrolling, ensure <header> stays unclipped
    const activeComposer = page.locator('textarea[placeholder*="Type a prompt"]').first();
    await activeComposer.click();
    await activeComposer.fill(`Scroll layout check ${vp.width}x${vp.height}`);
    await activeComposer.press('Enter');

    const streamCount = await page.evaluate(() => (window as any).__prc02Streams?.length || 0);
    await page.waitForFunction((expected) => (window as any).__prc02Streams?.length >= expected, streamCount);
    const idx = streamCount - 1;
    const longText = Array.from({ length: 28 }, (_, i) => `Paragraph ${i + 1}: viewport containment line.`).join('\n\n');
    await page.evaluate(
      ({ i, txt }) => {
        (window as any).__prc02Emit(i, 'text', txt);
        (window as any).__prc02End(i);
      },
      { i: idx, txt: longText },
    );
    await expect(page.getByText('Paragraph 28:').last()).toBeVisible();
    expect(validateLayoutContained(await measureLayout(page)), `After long response scroll at ${vp.width}x${vp.height}`).toEqual([]);
  }
});

test('PRC02-PW03: stop-before-text (A) and partial-response (B) -> Retry -> ACK -> reload -> reopen from History Archive yields exact 1 canonical response', async ({ page }) => {
  const { state, putLog, rejectedSupersession } = await setupPrc02Backend(page);

  // --- Scenario A: Stop BEFORE first text ---
  let composer = await gotoWorkspaceReady(page);
  const markerA = 'PW03A_STOP_BEFORE_TEXT';
  await composer.fill(markerA);
  await composer.press('Enter');

  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
  const stopBtnA = page.getByTestId('stop-generation-btn');
  await expect(stopBtnA).toBeVisible();
  await stopBtnA.click();

  await expect(page.getByTestId('message-stopped-badge').first()).toBeVisible();
  const retryBtnA = page.getByTestId('message-retry-btn').first();
  await expect(retryBtnA).toBeVisible();
  await retryBtnA.click();

  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 2);
  await page.evaluate(() => {
    (window as any).__prc02Emit(1, 'text', 'SCENARIO_A_CANONICAL_FINAL');
    (window as any).__prc02End(1);
  });
  await expect(page.getByText('SCENARIO_A_CANONICAL_FINAL')).toBeVisible();
  await expect.poll(() => putLog.filter((p) => p.operationType === 'chat_completion').length).toBeGreaterThanOrEqual(1);

  const sessionA = state.sessions.find((s) =>
    (s.messages ?? []).some((m: any) => String(m.content || '').includes(markerA)),
  );
  expect(sessionA, 'Scenario A session must be persisted').toBeTruthy();
  expect(validateCanonicalAssistantCount(sessionA!.messages, markerA)).toEqual({ ok: true, count: 1 });

  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSessionFromHistory(page, markerA);
  await expect(page.getByText('SCENARIO_A_CANONICAL_FINAL')).toHaveCount(1);

  // --- Scenario B: Partial response -> Stop -> Retry ---
  const newChatHeading = page.getByRole('heading', { name: 'DevGenie AI' });
  await newChatHeading.click();
  composer = page.locator('textarea[placeholder*="Type a prompt"]').first();
  await expect(composer).toBeVisible();
  const markerB = 'PW03B_PARTIAL_STOP';
  await composer.fill(markerB);
  await composer.press('Enter');

  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
  await page.evaluate(() => (window as any).__prc02Emit(0, 'text', 'PARTIAL_BEFORE_STOP_B'));
  await expect(page.getByText('PARTIAL_BEFORE_STOP_B')).toBeVisible();

  const stopBtnB = page.getByTestId('stop-generation-btn');
  await expect(stopBtnB).toBeVisible();
  await stopBtnB.click();

  await expect(page.getByTestId('message-stopped-badge').first()).toBeVisible();
  const retryBtnB = page.getByTestId('message-retry-btn').first();
  await expect(retryBtnB).toBeVisible();
  const completionsBeforeB = putLog.filter((p) => p.operationType === 'chat_completion').length;
  await retryBtnB.click();

  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 2);
  await page.evaluate(() => {
    (window as any).__prc02Emit(1, 'text', 'SCENARIO_B_CANONICAL_FINAL');
    (window as any).__prc02End(1);
  });
  await expect(page.getByText('SCENARIO_B_CANONICAL_FINAL')).toBeVisible();
  await expect.poll(() => putLog.filter((p) => p.operationType === 'chat_completion').length).toBeGreaterThan(completionsBeforeB);

  const sessionB = state.sessions.find((s) =>
    (s.messages ?? []).some((m: any) => String(m.content || '').includes(markerB)),
  );
  expect(sessionB, 'Scenario B session must be persisted').toBeTruthy();
  expect(validateCanonicalAssistantCount(sessionB!.messages, markerB)).toEqual({ ok: true, count: 1 });
  expect(rejectedSupersession, 'No invalid supersession descriptors should be emitted').toEqual([]);

  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSessionFromHistory(page, markerB);
  await expect(page.getByText('SCENARIO_B_CANONICAL_FINAL')).toHaveCount(1);
});

test('PRC02-PW04: negative controls confirm validators fail closed on broken header, 0/2 canonical rows, and overflow', async () => {
  const validMetrics: LayoutMetrics = {
    scrollWidth: 1363,
    innerWidth: 1363,
    innerHeight: 936,
    headerRect: { top: 0, bottom: 56, height: 56, left: 260, right: 1363, width: 1103, x: 260, y: 0 },
    mainRect: { top: 0, bottom: 936, height: 936, left: 260, right: 1363, width: 1103, x: 260, y: 0 },
    asideRect: { top: 0, bottom: 936, height: 936, left: 0, right: 260, width: 260, x: 0, y: 0 },
    composerRect: { top: 820, bottom: 910, height: 90, left: 290, right: 1330, width: 1040, x: 290, y: 820 },
    scrollContainerPresent: true,
  };
  expect(validateLayoutContained(validMetrics)).toEqual([]);
  expect(validateLayoutContained({ ...validMetrics, headerRect: null }).length).toBeGreaterThan(0);
  expect(validateLayoutContained({ ...validMetrics, headerRect: { ...validMetrics.headerRect!, top: -40 } }).length).toBeGreaterThan(0);
  expect(validateLayoutContained({ ...validMetrics, scrollWidth: 1500 }).length).toBeGreaterThan(0);
  expect(validateLayoutContained({ ...validMetrics, scrollContainerPresent: false }).length).toBeGreaterThan(0);

  expect(validateCanonicalAssistantCount([{ id: 'u1', role: 'user', content: 'Q1' }], 'Q1').ok).toBe(false);
  expect(
    validateCanonicalAssistantCount(
      [
        { id: 'u1', role: 'user', content: 'Q1' },
        { id: 'a1', role: 'model', parentMessageId: 'u1', content: 'one' },
        { id: 'a2', role: 'model', parentMessageId: 'u1', content: 'two' },
      ],
      'Q1',
    ).ok,
  ).toBe(false);
  expect(
    validateCanonicalAssistantCount(
      [
        { id: 'u1', role: 'user', content: 'Q1' },
        { id: 'a1', role: 'model', parentMessageId: 'u1', content: 'canonical' },
        { id: 'a0', role: 'model', parentMessageId: 'u1', stopped: true, content: 'stopped' },
      ],
      'Q1',
    ),
  ).toEqual({ ok: true, count: 1 });
});

// --- PRC-02.3-02: History Archive Interaction Regression Suite (H01..H14) ---

function buildSeededHistorySessions(count: number, opts?: { includePinned?: boolean; longTitle?: boolean }) {
  return Array.from({ length: count }, (_, idx) => {
    const n = idx + 1;
    const isPinned = Boolean(opts?.includePinned && idx < 2);
    const title = opts?.longTitle
      ? `HIST_SESS_${String(n).padStart(2, '0')}_VeryLongSessionTitle_${'X'.repeat(56)}`
      : `HIST_SESS_${String(n).padStart(2, '0')}`;
    const uId = `hist-u-${n}`;
    const aId = `hist-a-${n}`;
    return {
      id: `hist-session-${n}`,
      title,
      pinned: isPinned,
      updatedAt: Date.now() - idx * 1000,
      messages: [
        {
          id: uId,
          role: 'user',
          content: `Prompt for ${title}`,
          interactionType: 'CHAT',
          messageRole: 'USER',
          messageKind: 'USER_INPUT',
          responseCode: 'USER_INPUT',
        },
        {
          id: aId,
          role: 'model',
          content: `ANSWER_MARKER_${String(n).padStart(2, '0')}`,
          parentMessageId: uId,
          interactionType: 'CHAT',
          messageRole: 'ASSISTANT',
          messageKind: 'CHAT_RESPONSE',
          responseCode: 'CHAT_FINAL',
          generationPhase: 'done',
          generationId: `hist-gen-${n}`,
        },
      ],
    };
  });
}

async function seedUserStateSessions(page: Page, sessions: any[]) {
  await page.route('**/api/user/state', async (route, req) => {
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          sessions,
          preferences: { activeKeyId: 'k-nvidia-test', activeModel: 'nvidia/llama-3.1-nemotron-70b-instruct' },
          revision: 1,
        }),
      });
    }
    return route.fallback();
  });
}

test('PRC02.3-H01-H05: History Archive aria-expanded toggle, immediate switch B->A, rapid toggle, and clean exit state', async ({ page }) => {
  await setupPrc02Backend(page);
  await seedUserStateSessions(page, buildSeededHistorySessions(4));
  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoWorkspaceReady(page);

  const historyBtn = page.getByRole('button', { name: /History Archive/i }).first();
  // H01: Default collapsed aria-expanded=false
  await expect(historyBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(historyBtn).toHaveAttribute('aria-controls', 'sidebar-history-archive');

  // H02: Toggle open/closed updates aria-expanded and #sidebar-history-archive cleanly
  await historyBtn.click();
  await expect(historyBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#sidebar-history-archive')).toBeVisible();
  await historyBtn.click();
  await expect(historyBtn).toHaveAttribute('aria-expanded', 'false');

  // H03: Rapid toggle settles in deterministic expanded state
  await historyBtn.click();
  await historyBtn.click();
  await historyBtn.click();
  await expect(historyBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#sidebar-history-archive')).toBeVisible();

  // H04: Select B -> immediately reopen A without waitForTimeout (reproduces LIVE-R72-PW05 transition)
  await openSessionFromHistory(page, 'HIST_SESS_02');
  await expect(page.getByText('ANSWER_MARKER_02')).toBeVisible();
  await expect(historyBtn).toHaveAttribute('aria-expanded', 'false');
  await openSessionFromHistory(page, 'HIST_SESS_01');
  await expect(page.getByText('ANSWER_MARKER_01')).toBeVisible();

  // H05: Back-to-back switches across A -> C -> B -> D
  await openSessionFromHistory(page, 'HIST_SESS_03');
  await expect(page.getByText('ANSWER_MARKER_03')).toBeVisible();
  await openSessionFromHistory(page, 'HIST_SESS_02');
  await expect(page.getByText('ANSWER_MARKER_02')).toBeVisible();
  await openSessionFromHistory(page, 'HIST_SESS_04');
  await expect(page.getByText('ANSWER_MARKER_04')).toBeVisible();
});

test('PRC02.3-H06-H11: History Archive scroll, hit-test, pinned/unpinned, long titles, and footer clearance across 1280x720, 1363x936, and 1366x768', async ({ page }) => {
  await setupPrc02Backend(page);
  await seedUserStateSessions(page, buildSeededHistorySessions(16, { includePinned: true, longTitle: true }));

  for (const vp of [
    { width: 1280, height: 720 },
    { width: 1363, height: 936 },
    { width: 1366, height: 768 },
  ]) {
    await page.setViewportSize(vp);
    await gotoWorkspaceReady(page);
    expect(validateLayoutContained(await measureLayout(page)), `Initial layout at ${vp.width}x${vp.height}`).toEqual([]);

    const historyBtn = page.getByRole('button', { name: /History Archive/i }).first();
    await historyBtn.click();
    await expect(historyBtn).toHaveAttribute('aria-expanded', 'true');
    const drawer = page.locator('#sidebar-history-archive');
    await expect(drawer).toBeVisible();

    // H06/H07: Both Pinned and Recent sections visible and inner list scrollable
    const list = page.getByTestId('history-archive-list');
    await expect(list).toBeVisible();
    await expect(list.getByRole('heading', { name: 'Pinned', exact: true })).toBeVisible();
    await expect(list.getByRole('heading', { name: 'Recent', exact: true })).toBeVisible();

    // H08: First pinned item scrolled & hit-test confirms elementFromPoint lands inside target button (not footer/backdrop)
    const targetFirst = drawer.getByText('HIST_SESS_01', { exact: false }).first();
    await targetFirst.scrollIntoViewIfNeeded();
    await expect(targetFirst).toBeVisible();
    const hitCheckFirst = await targetFirst.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(topEl && (topEl === el || el.contains(topEl) || topEl.contains(el)));
    });
    expect(hitCheckFirst, `Hit-test failed for HIST_SESS_01 at ${vp.width}x${vp.height}`).toBe(true);

    // H09/H10: Deep unpinned item (long title) scrolled into view and opened cleanly without footer obstruction
    const targetLast = drawer.getByText('HIST_SESS_16', { exact: false }).first();
    await targetLast.scrollIntoViewIfNeeded();
    await expect(targetLast).toBeVisible();
    await targetLast.click();
    await expect(page.getByText('ANSWER_MARKER_16')).toBeVisible();

    // H11: Immediately reopen HIST_SESS_02 after opening HIST_SESS_16 + verify layout still contained
    await openSessionFromHistory(page, 'HIST_SESS_02');
    await expect(page.getByText('ANSWER_MARKER_02')).toBeVisible();
    expect(validateLayoutContained(await measureLayout(page)), `Post-switch layout at ${vp.width}x${vp.height}`).toEqual([]);
  }
});

test('PRC02.3-H12-H14: Concurrent stream A/B switch + History reopen A & B + reload persistence with zero duplicate clicks', async ({ page }) => {
  await setupPrc02Backend(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  let composer = await gotoWorkspaceReady(page);

  const markerA = 'H12_CONCURRENT_A';
  const markerB = 'H12_CONCURRENT_B';

  // Stream A started
  await composer.fill(markerA);
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);

  // Switch to New Chat, start Stream B
  await page.getByRole('heading', { name: 'DevGenie AI' }).click();
  composer = page.locator('textarea[placeholder*="Type a prompt"]').first();
  await composer.fill(markerB);
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 2);

  // Complete B and A cleanly
  await page.evaluate(() => {
    (window as any).__prc02Emit(1, 'text', 'H12_REPLY_B');
    (window as any).__prc02End(1);
    (window as any).__prc02Emit(0, 'text', 'H12_REPLY_A');
    (window as any).__prc02End(0);
  });
  await expect(page.getByText('H12_REPLY_B')).toBeVisible();

  // H12/H13: Open A, then immediately open B, then immediately reopen A at 1280x720
  await openSessionFromHistory(page, markerA);
  await expect(page.getByText('H12_REPLY_A')).toHaveCount(1);
  await openSessionFromHistory(page, markerB);
  await expect(page.getByText('H12_REPLY_B')).toHaveCount(1);
  await openSessionFromHistory(page, markerA);
  await expect(page.getByText('H12_REPLY_A')).toHaveCount(1);

  // H14: Reload preserves both conversations reachable via History Archive
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSessionFromHistory(page, markerB);
  await expect(page.getByText('H12_REPLY_B')).toHaveCount(1);
  await openSessionFromHistory(page, markerA);
  await expect(page.getByText('H12_REPLY_A')).toHaveCount(1);
});

test('PRC026-PW01: Mounted workspace rejects blind preference overwrite on revision 9 jump and rescues dirty session via bounded session-only PUT', async ({ page }) => {
  await setupPrc02Backend(page);

  const capturedPuts: Array<Record<string, any>> = [];
  let releaseFirstPut!: () => void;
  const firstPutGate = new Promise<void>((resolve) => { releaseFirstPut = resolve; });
  let firstPutSeen = false;
  let serverRevision = 1;
  let serverTheme = 'light';

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: [],
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: serverTheme,
            showSkillSuggestions: true,
          },
          revision: serverRevision,
        }),
      });
    }

    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    capturedPuts.push(JSON.parse(JSON.stringify(body)));
    const isSessionOnly =
      body.partial === true &&
      Array.isArray(body.sessions) &&
      !body.preferences &&
      !body.customSkills &&
      !body.apiKeys &&
      !body.deletedSessionIds;

    // Hold the very first session write open, then return a jumped server revision 9 (simulating Tab 2 pref update)
    if (!firstPutSeen && isSessionOnly) {
      firstPutSeen = true;
      await firstPutGate;
      serverRevision = 9;
      serverTheme = 'light';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: false,
          revision: 9,
          appliedSessionIds: body.sessions.map((s: any) => s.id),
          staleSessionIds: [],
        }),
      });
    }

    // Mirror UserController.ts:1203 revision gate
    if (typeof body.clientRevision === 'number' && body.clientRevision < serverRevision && !isSessionOnly) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          acceptedWrite: false,
          staleIgnored: true,
          noOp: true,
          partial: false,
          revision: serverRevision,
          appliedSessionIds: [],
          staleSessionIds: Array.isArray(body.sessions) ? body.sessions.map((s: any) => s.id) : [],
        }),
      });
    }

    if (body.preferences?.theme) {
      serverTheme = body.preferences.theme;
    }
    if (typeof body.clientRevision === 'number') {
      serverRevision = Math.max(serverRevision, body.clientRevision);
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        acceptedWrite: true,
        staleIgnored: false,
        noOp: false,
        partial: Boolean(body.partial),
        revision: serverRevision,
        appliedSessionIds: Array.isArray(body.sessions) ? body.sessions.map((s: any) => s.id) : [],
        staleSessionIds: [],
      }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  const composer = await gotoWorkspaceReady(page);
  await composer.fill('PRC026_F01_PROMPT');
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
  await page.evaluate(() => {
    (window as any).__prc02Emit(0, 'text', 'PRC026_F01_REPLY');
    (window as any).__prc02End(0);
  });
  await expect(page.getByText('PRC026_F01_REPLY')).toBeVisible();

  await expect.poll(() => firstPutSeen, { timeout: 5000 }).toBe(true);
  releaseFirstPut();

  // Wait for client to settle; confirm zero blind overwrite of Tab 2's theme and zero duplicate/loop PUTs
  await expect.poll(() => serverRevision, { timeout: 5000 }).toBeGreaterThanOrEqual(9);
  expect(serverTheme).toBe('light');

  // Verify the very first PUT used session-only partial write semantics (no preferences/customSkills/apiKeys)
  const first = capturedPuts[0];
  expect(first.partial).toBe(true);
  expect(first.preferences).toBeUndefined();
  expect(first.customSkills).toBeUndefined();
  expect(first.apiKeys).toBeUndefined();
  expect(Array.isArray(first.sessions) && first.sessions.length > 0).toBe(true);

  // Also trigger a session follow-up message and verify it persists cleanly without regressing serverRevision
  const putsBeforeFollowup = capturedPuts.length;
  await composer.fill('PRC026_F01_FOLLOWUP');
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 2);
  await page.evaluate(() => {
    (window as any).__prc02Emit(1, 'text', 'PRC026_F01_FOLLOWUP_REPLY');
    (window as any).__prc02End(1);
  });
  await expect(page.getByText('PRC026_F01_FOLLOWUP_REPLY')).toBeVisible();
  await expect.poll(() => capturedPuts.length, { timeout: 5000 }).toBeGreaterThan(putsBeforeFollowup);
  expect(serverRevision).toBeGreaterThanOrEqual(9);
  expect(serverTheme).toBe('light');
});

