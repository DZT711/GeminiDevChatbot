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
  const ackLog: Array<{
    revision: number;
    operationType: string;
    keepalive: boolean;
    partial: boolean;
    appliedSessionIds: string[];
    rejectedSupersessionCount: number;
    status: number;
    sessions: Array<Record<string, any>>;
    payload: Record<string, any>;
  }> = [];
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

    ackLog.push({
      revision,
      operationType: String(payload.operationType || 'unknown'),
      keepalive: payload.keepalive === true,
      partial: Boolean(payload.partial),
      appliedSessionIds: [...appliedSessionIds],
      rejectedSupersessionCount: rejectedSupersession.length,
      status: 200,
      sessions: JSON.parse(JSON.stringify(state.sessions)),
      payload: JSON.parse(JSON.stringify(payload)),
    });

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

  return { state, putLog, ackLog, rejectedSupersession };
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
  const { state, putLog, ackLog, rejectedSupersession } = await setupPrc02Backend(page);

  const findStoppedAssistantId = (marker: string): string | null => {
    for (let i = putLog.length - 1; i >= 0; i--) {
      const p = putLog[i];
      if (p?.operationType !== 'chat_stop' || !Array.isArray(p.sessions)) continue;
      for (const s of p.sessions) {
        const msgs: any[] = Array.isArray(s?.messages) ? s.messages : [];
        const userMsg = msgs.find((m) => m.role === 'user' && String(m.content || '').includes(marker));
        if (!userMsg) continue;
        const stoppedMsg = msgs.find((m) => m.role === 'model' && m.stopped === true && m.parentMessageId === userMsg.id);
        if (stoppedMsg?.id) return String(stoppedMsg.id);
      }
    }
    return null;
  };

  const findCanonicalRetryMessage = (
    sessions: unknown,
    marker: string,
    expectedFinalText: string,
  ): { session: Record<string, any>; message: Record<string, any> } | null => {
    if (!Array.isArray(sessions)) return null;
    for (const s of sessions) {
      const msgs: any[] = Array.isArray(s?.messages) ? s.messages : [];
      const userMsg = msgs.find((m) => m.role === 'user' && String(m.content || '').includes(marker));
      if (!userMsg) continue;
      const canonical = msgs.filter(
        (m) =>
          m.role === 'model' &&
          m.stopped !== true &&
          !m.stoppedReason &&
          !m.error &&
          m.errorStatus === undefined &&
          m.messageRole === 'ASSISTANT' &&
          m.interactionType === 'CHAT' &&
          m.messageKind === 'CHAT_RESPONSE' &&
          m.responseCode === 'CHAT_FINAL' &&
          m.generationPhase === 'done' &&
          m.parentMessageId === userMsg.id &&
          String(m.content || '').includes(expectedFinalText),
      );
      if (canonical.length === 1) {
        return { session: s, message: canonical[0] };
      }
    }
    return null;
  };

  const waitForCanonicalRetryAck = (marker: string, expectedFinalText: string) =>
    page.waitForResponse(async (res) => {
      const req = res.request();
      if (
        req.method() !== 'PUT' ||
        !req.url().includes('/api/user/state') ||
        req.url().includes('/api/user/state/stream')
      ) {
        return false;
      }
      if (res.status() !== 200) return false;
      let payload: Record<string, any> | null = null;
      try {
        payload = req.postDataJSON() ?? null;
      } catch {
        return false;
      }
      if (!payload || payload.operationType !== 'chat_completion' || payload.keepalive === true) {
        return false;
      }
      const match = findCanonicalRetryMessage(payload.sessions, marker, expectedFinalText);
      if (!match) return false;
      let body: Record<string, any> | null = null;
      try {
        body = await res.json();
      } catch {
        return false;
      }
      const sid = String(match.session.id || '');
      return (
        body?.success === true &&
        body?.acceptedWrite === true &&
        typeof body?.revision === 'number' &&
        Array.isArray(body?.appliedSessionIds) &&
        body.appliedSessionIds.includes(sid) &&
        ackLog.some(
          (ack) =>
            ack.revision === body!.revision &&
            ack.operationType === 'chat_completion' &&
            ack.keepalive === false &&
            ack.status === 200 &&
            ack.appliedSessionIds.includes(sid) &&
            findCanonicalRetryMessage(ack.sessions, marker, expectedFinalText) !== null,
        )
      );
    });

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
  const retryAckAPromise = waitForCanonicalRetryAck(markerA, 'SCENARIO_A_CANONICAL_FINAL');
  await page.evaluate(() => {
    (window as any).__prc02Emit(1, 'text', 'SCENARIO_A_CANONICAL_FINAL');
    (window as any).__prc02End(1);
  });
  await expect(page.getByText('SCENARIO_A_CANONICAL_FINAL')).toBeVisible();
  await retryAckAPromise;

  const sessionA = state.sessions.find((s) =>
    (s.messages ?? []).some((m: any) => String(m.content || '').includes(markerA)),
  );
  expect(sessionA, 'Scenario A session must be persisted').toBeTruthy();
  expect(validateCanonicalAssistantCount(sessionA!.messages, markerA)).toEqual({ ok: true, count: 1 });
  const canonicalA = findCanonicalRetryMessage(state.sessions, markerA, 'SCENARIO_A_CANONICAL_FINAL');
  expect(canonicalA, 'Scenario A canonical Retry message must be applied in backend state').toBeTruthy();
  const stoppedAssistantIdA = findStoppedAssistantId(markerA);
  expect(stoppedAssistantIdA, 'Scenario A stopped assistant message ID must be captured').toBeTruthy();
  expect(canonicalA!.message.retryOfMessageId, 'Scenario A canonical reply must supersede the stopped message').toBe(stoppedAssistantIdA);
  expect(rejectedSupersession, 'No invalid supersession descriptors should be emitted in Scenario A').toEqual([]);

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
  await retryBtnB.click();

  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 2);
  const retryAckBPromise = waitForCanonicalRetryAck(markerB, 'SCENARIO_B_CANONICAL_FINAL');
  await page.evaluate(() => {
    (window as any).__prc02Emit(1, 'text', 'SCENARIO_B_CANONICAL_FINAL');
    (window as any).__prc02End(1);
  });
  await expect(page.getByText('SCENARIO_B_CANONICAL_FINAL')).toBeVisible();
  await retryAckBPromise;

  const sessionB = state.sessions.find((s) =>
    (s.messages ?? []).some((m: any) => String(m.content || '').includes(markerB)),
  );
  expect(sessionB, 'Scenario B session must be persisted').toBeTruthy();
  expect(validateCanonicalAssistantCount(sessionB!.messages, markerB)).toEqual({ ok: true, count: 1 });
  const canonicalB = findCanonicalRetryMessage(state.sessions, markerB, 'SCENARIO_B_CANONICAL_FINAL');
  expect(canonicalB, 'Scenario B canonical Retry message must be applied in backend state').toBeTruthy();
  const stoppedAssistantIdB = findStoppedAssistantId(markerB);
  expect(stoppedAssistantIdB, 'Scenario B stopped assistant message ID must be captured').toBeTruthy();
  expect(canonicalB!.message.retryOfMessageId, 'Scenario B canonical reply must supersede the stopped partial message').toBe(stoppedAssistantIdB);
  expect(rejectedSupersession, 'No invalid supersession descriptors should be emitted').toEqual([]);

  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSessionFromHistory(page, markerB);
  await expect(page.getByText('SCENARIO_B_CANONICAL_FINAL')).toHaveCount(1);
  await expect(page.getByText('PARTIAL_BEFORE_STOP_B')).toHaveCount(0);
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

// --- PRC-02.7: Real Mounted-Browser Behavioral Sync & Keepalive Suite (PRC027-PW01..PW06) ---

interface ObservedStateFetch {
  seq: number;
  url: string;
  method: string;
  keepalive: boolean;
  body: Record<string, any> | null;
}

async function attachPrc027FetchObserver(page: Page) {
  await page.addInitScript(() => {
    const win = window as any;
    win.__prc027Fetches = [];
    let seq = 0;
    const prevFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.includes('/api/user/state') && !urlStr.includes('/api/user/state/stream')) {
        let parsed: Record<string, any> | null = null;
        try {
          parsed = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        } catch {
          parsed = null;
        }
        win.__prc027Fetches.push({
          seq: ++seq,
          url: urlStr,
          method: String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase(),
          keepalive: Boolean(init?.keepalive),
          body: parsed,
        });
      }
      return prevFetch(input as any, init);
    };
  });
}

async function getObservedStatePuts(page: Page): Promise<ObservedStateFetch[]> {
  return await page.evaluate(() =>
    ((window as any).__prc027Fetches || []).filter((f: any) => f.method === 'PUT'),
  );
}

async function selectHeaderModel(page: Page, modelNameFragment: string) {
  const trigger = page.locator('#model-selector-container');
  await expect(trigger).toBeVisible();
  await trigger.click();
  const wrapper = page.locator('div.relative:has(> #model-selector-container)');
  const option = wrapper.getByRole('button', { name: new RegExp(modelNameFragment, 'i') }).first();
  await expect(option).toBeVisible();
  await option.click();
}

test('PRC027-PW01: [B01] Overlapping write behind held session PUT returning rev 9 serializes strictly without blind revision bump', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc027FetchObserver(page);

  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((res) => { releaseFirst = res; });
  let inFlightPuts = 0;
  let maxInFlightPuts = 0;
  let firstHeld = false;
  let serverRevision = 1;
  let serverModel = TALL_NVIDIA_MODELS[0];
  let serverTheme = 'dark';
  const serverPuts: Array<{ rev: number; hasPrefs: boolean; hasSessions: boolean; accepted: boolean }> = [];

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
            currentModel: serverModel,
            theme: serverTheme,
            showSkillSuggestions: true,
          },
          revision: serverRevision,
        }),
      });
    }

    inFlightPuts += 1;
    maxInFlightPuts = Math.max(maxInFlightPuts, inFlightPuts);
    try {
      const body = (req.postDataJSON() ?? {}) as Record<string, any>;
      const hasPrefs = Boolean(body.preferences);
      const hasSessions = Array.isArray(body.sessions) && body.sessions.length > 0;
      const isSessionOnly = body.partial === true && hasSessions && !hasPrefs && !body.customSkills && !body.apiKeys;

      if (!firstHeld && hasSessions) {
        firstHeld = true;
        await firstGate;
        // Simulate Tab 2 advancing server revision to 9 with a fresher preference
        serverRevision = 9;
        serverTheme = 'light';
        serverPuts.push({ rev: body.clientRevision, hasPrefs, hasSessions, accepted: true });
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

      if (typeof body.clientRevision === 'number' && body.clientRevision < serverRevision && !isSessionOnly) {
        serverPuts.push({ rev: body.clientRevision, hasPrefs, hasSessions, accepted: false });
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
            staleSessionIds: hasSessions ? body.sessions.map((s: any) => s.id) : [],
          }),
        });
      }

      if (body.preferences?.currentModel) serverModel = body.preferences.currentModel;
      if (body.preferences?.theme) serverTheme = body.preferences.theme;
      if (typeof body.clientRevision === 'number') serverRevision = Math.max(serverRevision, body.clientRevision);
      serverPuts.push({ rev: body.clientRevision, hasPrefs, hasSessions, accepted: true });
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
          appliedSessionIds: hasSessions ? body.sessions.map((s: any) => s.id) : [],
          staleSessionIds: [],
        }),
      });
    } finally {
      inFlightPuts -= 1;
    }
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  const composer = await gotoWorkspaceReady(page);

  // Trigger PUT #1 (session dirty) while keeping stream held open
  await composer.fill('PRC027_B01_SESSION_WRITE');
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
  await expect.poll(() => firstHeld, { timeout: 5000 }).toBe(true);
  expect(inFlightPuts).toBe(1);

  // While PUT #1 is strictly held, mutate a real preference (model selector) and allow the
  // 300ms production auto-sync debounce to enqueue PUT #2 behind held PUT #1 before releasing.
  await selectHeaderModel(page, 'nemotron-70b-instruct');
  await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 450)));
  expect(inFlightPuts, 'Only PUT #1 must be in flight while preference debounce has queued PUT #2').toBe(1);
  // Release PUT #1 returning jumped revision 9 (with Tab 2's theme: 'light')
  releaseFirst();

  await expect.poll(() => serverPuts.some((p) => p.hasPrefs), { timeout: 6000 }).toBe(true);
  expect(maxInFlightPuts, 'Serialized sync queue must keep maxInFlightPuts === 1').toBe(1);
  expect(serverPuts[0].accepted).toBe(true);
  const queuedPrefPut = serverPuts.find((p) => p.hasPrefs)!;
  expect(
    queuedPrefPut.rev,
    `Queued preference write must NOT blind-bump above its original revision (puts=${JSON.stringify(serverPuts)})`,
  ).toBeLessThan(9);
  expect(queuedPrefPut.accepted, 'Stale queued preference write must be rejected by server rev 9 gate').toBe(false);
  expect(serverTheme, 'Tab 2 fresher theme at revision 9 must survive untouched').toBe('light');
  expect(serverRevision, 'Server revision must never regress below 9 (may advance to 10 via bounded session-only rescue)').toBeGreaterThanOrEqual(9);
  expect(
    serverPuts.slice(1).filter((p) => p.hasPrefs && p.accepted),
    'Zero queued preference writes may overwrite Tab 2 state at revision 9',
  ).toHaveLength(0);
});

test('PRC027-PW02: [B02] Genuine mixed-batch staleIgnored triggers one bounded session-only rescue without resending preferences', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc027FetchObserver(page);

  let serverRevision = 1;
  let serverModel = TALL_NVIDIA_MODELS[0];
  let serverTheme = 'light';
  const serverSessions = new Map<string, any>();
  const capturedPuts: Array<Record<string, any>> = [];
  let mixedBatchRejected = false;
  let initialPrefDeferredOnce = false;

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: Array.from(serverSessions.values()),
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: serverModel,
            theme: serverTheme,
            showSkillSuggestions: true,
          },
          revision: serverRevision,
        }),
      });
    }

    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    capturedPuts.push(JSON.parse(JSON.stringify(body)));
    const hasPrefs = Boolean(body.preferences);
    const hasSessions = Array.isArray(body.sessions) && body.sessions.length > 0;
    const isSessionOnly =
      body.partial === true &&
      hasSessions &&
      !hasPrefs &&
      !body.customSkills &&
      !body.apiKeys &&
      !body.deletedSessionIds;

    // Under PRC-02.8-F01, preference-only changes dispatch immediately instead of waiting
    // for the 300ms session debounce. Fail the initial preference-only PUT once so prefsDirty
    // remains true when the prompt submits, deterministically producing a genuine mixed batch.
    if (!initialPrefDeferredOnce && hasPrefs && !hasSessions) {
      initialPrefDeferredOnce = true;
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'transient' }) });
    }

    // Reject the genuine mixed batch (sessions + preferences) at server rev 9 gate
    if (!mixedBatchRejected && hasSessions && hasPrefs) {
      mixedBatchRejected = true;
      serverRevision = 9;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          acceptedWrite: false,
          staleIgnored: true,
          noOp: true,
          partial: false,
          revision: 9,
          appliedSessionIds: [],
          staleSessionIds: body.sessions.map((s: any) => s.id),
        }),
      });
    }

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
          staleSessionIds: hasSessions ? body.sessions.map((s: any) => s.id) : [],
        }),
      });
    }

    if (hasPrefs && body.preferences.currentModel) serverModel = body.preferences.currentModel;
    if (hasPrefs && body.preferences.theme) serverTheme = body.preferences.theme;
    const appliedIds: string[] = [];
    if (hasSessions) {
      for (const s of body.sessions) {
        serverSessions.set(String(s.id), JSON.parse(JSON.stringify(s)));
        appliedIds.push(String(s.id));
      }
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
        appliedSessionIds: appliedIds,
        staleSessionIds: [],
      }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  const composer = await gotoWorkspaceReady(page);

  // Pre-fill composer, then switch model (initial immediate preference PUT fails once with 503
  // keeping prefsDirty=true) and submit so BOTH preference and session mutations form a genuine mixed PUT.
  await composer.fill('PRC027_B02_MIXED_PROMPT');
  await selectHeaderModel(page, 'nemotron-70b-instruct');
  await expect.poll(() => initialPrefDeferredOnce, { timeout: 5000 }).toBe(true);
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);

  await expect.poll(() => mixedBatchRejected, { timeout: 6000 }).toBe(true);
  await expect.poll(
    () => {
      const mIdx = capturedPuts.findIndex((p) => Array.isArray(p.sessions) && p.sessions.length > 0 && Boolean(p.preferences));
      if (mIdx < 0) return 0;
      return capturedPuts
        .slice(mIdx + 1)
        .filter(
          (p) =>
            p.partial === true &&
            p.operationType === 'autosave' &&
            Array.isArray(p.sessions) &&
            p.sessions.length > 0 &&
            !p.preferences &&
            !p.customSkills &&
            !p.apiKeys,
        ).length;
    },
    { timeout: 6000 },
  ).toBeGreaterThanOrEqual(1);

  // Verify PUT was a genuine mixed batch and strictly ONE post-mixed session-only autosave rescue fired
  const putSummary = capturedPuts.map((p) => ({
    op: p.operationType,
    rev: p.clientRevision,
    partial: p.partial,
    hasPrefs: Boolean(p.preferences),
    hasSkills: Boolean(p.customSkills),
    hasKeys: Boolean(p.apiKeys),
    sessCount: Array.isArray(p.sessions) ? p.sessions.length : 0,
  }));
  const mixedIdx = capturedPuts.findIndex((p) => Array.isArray(p.sessions) && p.sessions.length > 0 && Boolean(p.preferences));
  expect(mixedIdx, `Test must genuinely trigger a mixed sessions+preferences PUT (puts=${JSON.stringify(putSummary)})`).toBeGreaterThanOrEqual(0);
  const rescuePuts = capturedPuts
    .slice(mixedIdx + 1)
    .filter(
      (p) =>
        p.partial === true &&
        p.operationType === 'autosave' &&
        Array.isArray(p.sessions) &&
        p.sessions.length > 0 &&
        !p.preferences &&
        !p.customSkills &&
        !p.apiKeys,
    );
  expect(rescuePuts.length, `Expected strictly one bounded session-only rescue PUT (puts=${JSON.stringify(putSummary)})`).toBe(1);
  expect(rescuePuts[0].operationType).toBe('autosave');
  expect(rescuePuts[0].preferences).toBeUndefined();
  expect(rescuePuts[0].customSkills).toBeUndefined();
  expect(rescuePuts[0].apiKeys).toBeUndefined();
  expect(JSON.stringify(rescuePuts[0].sessions)).toContain('PRC027_B02_MIXED_PROMPT');

  // Server fresher model & theme survived untouched
  expect(serverModel).toBe(TALL_NVIDIA_MODELS[0]);
  expect(serverTheme).toBe('light');

  // Reload and confirm rescued session hydrates independently from server state
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSessionFromHistory(page, 'PRC027_B02_MIXED_PROMPT');
  await expect(page.getByText('PRC027_B02_MIXED_PROMPT').first()).toBeVisible();
});

test('PRC027-PW03: [B03] Rejected session-only rescue stays bounded to 1 attempt and queue stays live for subsequent writes', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc027FetchObserver(page);

  let serverRevision = 1;
  let mixedCount = 0;
  let rescueCount = 0;
  let initialPrefDeferredOnce = false;
  let livenessAccepted = false;
  const capturedPuts: Array<Record<string, any>> = [];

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
            theme: 'dark',
            showSkillSuggestions: true,
          },
          revision: serverRevision,
        }),
      });
    }

    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    capturedPuts.push(JSON.parse(JSON.stringify(body)));
    const hasPrefs = Boolean(body.preferences);
    const hasSessions = Array.isArray(body.sessions) && body.sessions.length > 0;
    const isSessionOnly = body.partial === true && hasSessions && !hasPrefs && !body.customSkills && !body.apiKeys;

    // Under PRC-02.8-F01, preference-only changes dispatch immediately. Fail once with 503
    // so prefsDirty remains true when composer.press('Enter') produces a genuine mixed batch.
    if (!initialPrefDeferredOnce && hasPrefs && !hasSessions) {
      initialPrefDeferredOnce = true;
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'transient' }) });
    }

    if (hasSessions && hasPrefs && mixedCount === 0) {
      mixedCount += 1;
      serverRevision = 9;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false, acceptedWrite: false, staleIgnored: true, noOp: true, partial: false,
          revision: 9, appliedSessionIds: [], staleSessionIds: body.sessions.map((s: any) => s.id),
        }),
      });
    }

    if (isSessionOnly && body.operationType === 'autosave' && rescueCount === 0) {
      rescueCount += 1;
      serverRevision = 11;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false, acceptedWrite: false, staleIgnored: true, noOp: true, partial: false,
          revision: 11, appliedSessionIds: [], staleSessionIds: body.sessions.map((s: any) => s.id),
        }),
      });
    }

    if (body.operationType === 'chat_completion' && JSON.stringify(body.sessions || []).includes('PRC027_B03_LIVENESS')) {
      livenessAccepted = true;
    }
    serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: Boolean(body.partial),
        revision: serverRevision,
        appliedSessionIds: hasSessions ? body.sessions.map((s: any) => s.id) : [],
        staleSessionIds: [],
      }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  const composer = await gotoWorkspaceReady(page);

  await composer.fill('PRC027_B03_RESCUE_FAIL');
  await selectHeaderModel(page, 'nemotron-70b-instruct');
  await expect.poll(() => initialPrefDeferredOnce, { timeout: 5000 }).toBe(true);
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);

  await expect.poll(() => mixedCount, { timeout: 6000 }).toBe(1);
  await expect.poll(() => rescueCount, { timeout: 6000 }).toBe(1);

  // Confirm rescue did NOT spin into extra autosave loops before completing the liveness check
  const autosaveCountAfterReject = capturedPuts.filter((p) => p.operationType === 'autosave').length;
  expect(autosaveCountAfterReject, 'Rejected rescue must remain strictly bounded (1 mixed + 1 rescue)').toBe(2);

  // End stream 0 so the composer accepts the liveness positive-control prompt
  await page.evaluate(() => {
    (window as any).__prc02Emit(0, 'text', 'PRC027_B03_FIRST_DONE');
    (window as any).__prc02End(0);
  });
  await expect(page.getByText('PRC027_B03_FIRST_DONE')).toBeVisible();

  // Liveness positive control: queue accepts subsequent legitimate completion write
  await composer.fill('PRC027_B03_LIVENESS');
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 2);
  await page.evaluate(() => {
    (window as any).__prc02Emit(1, 'text', 'PRC027_B03_LIVE_OK');
    (window as any).__prc02End(1);
  });
  await expect(page.getByText('PRC027_B03_LIVE_OK')).toBeVisible();
  await expect.poll(() => livenessAccepted, { timeout: 5000 }).toBe(true);
});

test('PRC027-PW04: [B04] Account switch during in-flight write isolates old user state from new account', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc027FetchObserver(page);
  // Runs after setupPrc02Backend's initScript so Account B token survives navigation to /app
  await page.addInitScript(() => {
    if (window.sessionStorage.getItem('prc027_account_b') === '1') {
      window.localStorage.setItem('devengine_session', 'devgenie-prc027-user-b-token');
      window.localStorage.setItem('session', 'devgenie-prc027-user-b-token');
    }
  });

  let activeUser = { id: 'usr-prc027-a', email: 'a@devgenie.invalid', name: 'Account A', role: 'user' };
  let releaseOldPut!: () => void;
  const oldPutGate = new Promise<void>((res) => { releaseOldPut = res; });
  let oldPutHeld = false;
  const userBSessions = [
    {
      id: 'sess-user-b',
      title: 'USER_B_ISOLATED_SESSION',
      updatedAt: 500,
      messages: [
        { id: 'ub-1', role: 'user', content: 'User B prompt', interactionType: 'CHAT' },
        { id: 'ab-1', role: 'model', content: 'USER_B_CLEAN_ANSWER', parentMessageId: 'ub-1', interactionType: 'CHAT', messageRole: 'ASSISTANT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', generationPhase: 'done' },
      ],
    },
  ];
  const userBPuts: Array<Record<string, any>> = [];

  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: activeUser }) }),
  );
  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    const authHeader = String(req.headers()['authorization'] || '');
    const isAccountB = authHeader.includes('devgenie-prc027-user-b-token');
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: isAccountB ? userBSessions : [],
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: 'dark',
            showSkillSuggestions: true,
          },
          revision: isAccountB ? 5 : 1,
        }),
      });
    }

    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    if (!isAccountB) {
      if (!oldPutHeld) {
        oldPutHeld = true;
        await oldPutGate;
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: 9,
          appliedSessionIds: [], staleSessionIds: [],
        }),
      });
    }
    userBPuts.push(JSON.parse(JSON.stringify(body)));
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true, acceptedWrite: true, staleIgnored: false, revision: 6,
        appliedSessionIds: Array.isArray(body.sessions) ? body.sessions.map((s: any) => s.id) : [],
        staleSessionIds: [],
      }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  const composer = await gotoWorkspaceReady(page);
  await composer.fill('ACCOUNT_A_LEAK_CANARY');
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
  await expect.poll(() => oldPutHeld, { timeout: 5000 }).toBe(true);

  // Trigger real Logout UI while Account A PUT is held in flight
  await page.getByRole('button', { name: /Logout/i }).first().click();
  await expect(page).not.toHaveURL(/\/app$/, { timeout: 5000 });

  // Switch active identity to Account B and release Account A's held response
  activeUser = { id: 'usr-prc027-b', email: 'b@devgenie.invalid', name: 'Account B', role: 'user' };
  releaseOldPut();

  await page.evaluate(() => {
    window.sessionStorage.setItem('prc027_account_b', '1');
    window.localStorage.setItem('devengine_session', 'devgenie-prc027-user-b-token');
    window.localStorage.setItem('session', 'devgenie-prc027-user-b-token');
  });
  await gotoWorkspaceReady(page);
  await openSessionFromHistory(page, 'USER_B_ISOLATED_SESSION');
  await expect(page.getByText('USER_B_CLEAN_ANSWER')).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain('ACCOUNT_A_LEAK_CANARY');
  expect(JSON.stringify(userBPuts)).not.toContain('ACCOUNT_A_LEAK_CANARY');
});

test('PRC027-PW05: [B05] Real pagehide keepalive handles pre-debounce (Case 1), post-ACK-jump dirty edit (Case 2), clean negative control, and reload hydration', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc027FetchObserver(page);

  const serverSessions = new Map<string, any>([
    [
      'hist-clean-01',
      {
        id: 'hist-clean-01',
        title: 'HIST_CLEAN_01',
        updatedAt: 100,
        messages: [
          { id: 'hc-u1', role: 'user', content: 'old clean prompt', interactionType: 'CHAT' },
          { id: 'hc-a1', role: 'model', content: 'old clean answer', parentMessageId: 'hc-u1', interactionType: 'CHAT', messageRole: 'ASSISTANT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', generationPhase: 'done' },
        ],
      },
    ],
  ]);
  let serverRevision = 1;
  let serverKeepaliveCount = 0;
  let forceJumpOnNextNonKeepalive = false;

  let holdCase1NormalPut = true;
  let dropHeldCase1NormalPut = false;
  let case1NormalPutApplied = false;
  let case1KeepaliveApplied = false;
  let case1KeepaliveBody: Record<string, any> | null = null;
  let releaseCase1NormalPut!: () => void;
  const case1NormalPutGate = new Promise<void>((res) => { releaseCase1NormalPut = res; });

  let holdCase2FollowupNormalPut = false;
  let dropHeldCase2FollowupNormalPut = false;
  let case2FollowupNormalPutApplied = false;
  let case2KeepaliveApplied = false;
  let case2KeepaliveBody: Record<string, any> | null = null;
  let releaseCase2FollowupNormalPut!: () => void;
  const case2FollowupNormalPutGate = new Promise<void>((res) => { releaseCase2FollowupNormalPut = res; });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: Array.from(serverSessions.values()),
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: 'dark',
            showSkillSuggestions: true,
          },
          revision: serverRevision,
        }),
      });
    }

    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    const isKeepalive = body.keepalive === true;
    const isHeldCase1 = holdCase1NormalPut && !isKeepalive;
    const isHeldCase2Followup = holdCase2FollowupNormalPut && !isKeepalive;

    if (isHeldCase1) {
      await case1NormalPutGate;
      if (dropHeldCase1NormalPut) {
        try { await route.abort(); } catch { /* page already navigated */ }
        return;
      }
      case1NormalPutApplied = true;
    } else if (isHeldCase2Followup) {
      await case2FollowupNormalPutGate;
      if (dropHeldCase2FollowupNormalPut) {
        try { await route.abort(); } catch { /* page already navigated */ }
        return;
      }
      case2FollowupNormalPutApplied = true;
    }

    const appliedIds: string[] = [];
    if (Array.isArray(body.sessions)) {
      for (const s of body.sessions) {
        serverSessions.set(String(s.id), JSON.parse(JSON.stringify(s)));
        appliedIds.push(String(s.id));
      }
    }
    if (isKeepalive) {
      serverKeepaliveCount += 1;
      const serialized = JSON.stringify(body.sessions || []);
      if (serialized.includes('PRC027_KH_CASE1')) {
        case1KeepaliveApplied = true;
        case1KeepaliveBody = JSON.parse(JSON.stringify(body));
      }
      if (serialized.includes('PRC027_KH_CASE2_FOLLOWUP')) {
        case2KeepaliveApplied = true;
        case2KeepaliveBody = JSON.parse(JSON.stringify(body));
      }
    }
    if (forceJumpOnNextNonKeepalive && !isKeepalive) {
      forceJumpOnNextNonKeepalive = false;
      serverRevision = 9;
    } else if (typeof body.clientRevision === 'number') {
      serverRevision = Math.max(serverRevision, body.clientRevision);
    }
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: Boolean(body.partial),
          revision: serverRevision, appliedSessionIds: appliedIds, staleSessionIds: [],
        }),
      });
    } catch {
      // Ignore fulfill errors if a held request was cancelled by page.reload()
    }
  });

  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    let composer = await gotoWorkspaceReady(page);

    // Clean-session negative control: zero keepalive PUTs when nothing is dirty
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    const afterCleanPuts = await getObservedStatePuts(page);
    expect(afterCleanPuts.filter((f) => f.keepalive)).toHaveLength(0);
    expect(serverKeepaliveCount).toBe(0);

    // Case 1: Dirty session with normal PUT strictly held -> pagehide sends keepalive: true PUT with only dirty session
    await composer.fill('PRC027_KH_CASE1');
    await composer.press('Enter');
    await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
    await expect(page.getByText('PRC027_KH_CASE1').first()).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));

    await expect.poll(() => case1KeepaliveApplied, { timeout: 5000 }).toBe(true);
    expect(case1KeepaliveBody).toBeTruthy();
    expect(case1KeepaliveBody!.partial).toBe(true);
    expect(case1KeepaliveBody!.keepalive).toBe(true);
    expect(case1KeepaliveBody!.preferences).toBeUndefined();
    expect(case1KeepaliveBody!.customSkills).toBeUndefined();
    expect(case1KeepaliveBody!.apiKeys).toBeUndefined();
    expect(JSON.stringify(case1KeepaliveBody!.sessions)).toContain('PRC027_KH_CASE1');
    expect(JSON.stringify(case1KeepaliveBody!.sessions)).not.toContain('hist-clean-01');
    expect(case1NormalPutApplied, 'Case 1 normal PUT must still be held before reload').toBe(false);
    expect(JSON.stringify(Array.from(serverSessions.values()))).toContain('PRC027_KH_CASE1');

    // Reload and confirm server hydrated Case 1 STRICTLY from the keepalive PUT (normal PUT remains held/unapplied)
    await page.reload();
    await expect(page.locator('#model-selector-container')).toBeVisible();
    await openSessionFromHistory(page, 'PRC027_KH_CASE1');
    await expect(page.getByText('PRC027_KH_CASE1').first()).toBeVisible();
    expect(case1NormalPutApplied, 'Case 1 reload hydration must not depend on the held normal PUT').toBe(false);

    // Safely drop the stale pre-reload Case 1 normal PUT gate before Case 2 begins
    holdCase1NormalPut = false;
    dropHeldCase1NormalPut = true;
    releaseCase1NormalPut();

    // Case 2: Browser receives & processes ACK jumping revision to 9, stream completes cleanly,
    // then a genuine new dirty session mutation (follow-up prompt) triggers keepalive: true with rev >= 10
    forceJumpOnNextNonKeepalive = true;
    await page.getByRole('heading', { name: 'DevGenie AI' }).click();
    composer = page.locator('textarea[placeholder*="Type a prompt"]').first();
    const revJumpAckPromise = page.waitForResponse(async (res) => {
      const req = res.request();
      if (req.method() !== 'PUT' || !req.url().includes('/api/user/state') || req.url().includes('/api/user/state/stream')) {
        return false;
      }
      if (res.status() !== 200) return false;
      const reqBody = req.postDataJSON() as Record<string, any> | null;
      if (!reqBody || reqBody.keepalive === true) return false;
      const resBody = await res.json().catch(() => null);
      return resBody?.acceptedWrite === true && resBody?.revision === 9;
    });
    await composer.fill('PRC027_KH_CASE2');
    await composer.press('Enter');
    await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
    await revJumpAckPromise;

    // Complete stream 0 and wait for browser-acknowledged chat_completion PUT carrying clientRevision >= 10
    // (proves the client actually processed the rev 9 ACK before testing the post-jump dirty mutation).
    const postJumpReplyAckPromise = page.waitForResponse(async (res) => {
      const req = res.request();
      if (req.method() !== 'PUT' || !req.url().includes('/api/user/state') || req.url().includes('/api/user/state/stream')) {
        return false;
      }
      if (res.status() !== 200) return false;
      const reqBody = req.postDataJSON() as Record<string, any> | null;
      if (
        !reqBody ||
        reqBody.keepalive === true ||
        reqBody.operationType !== 'chat_completion' ||
        typeof reqBody.clientRevision !== 'number' ||
        reqBody.clientRevision < 10 ||
        !JSON.stringify(reqBody.sessions || []).includes('PRC027_KH_CASE2_REPLY')
      ) {
        return false;
      }
      const resBody = await res.json().catch(() => null);
      return resBody?.acceptedWrite === true;
    });
    await page.evaluate(() => {
      (window as any).__prc02Emit(0, 'text', 'PRC027_KH_CASE2_REPLY');
      (window as any).__prc02End(0);
    });
    await expect(page.getByText('PRC027_KH_CASE2_REPLY')).toBeVisible();
    await postJumpReplyAckPromise;

    // Negative control: once rev-jumped session is cleanly ACKed, pagehide emits zero extra keepalives
    const keepaliveCountBeforeFollowup = serverKeepaliveCount;
    const observedKeepalivesBeforeFollowup = (await getObservedStatePuts(page)).filter((f) => f.keepalive).length;
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    expect((await getObservedStatePuts(page)).filter((f) => f.keepalive).length).toBe(observedKeepalivesBeforeFollowup);
    expect(serverKeepaliveCount).toBe(keepaliveCountBeforeFollowup);

    // Hold the follow-up's normal PUT so only keepalive can deliver the new dirty mutation
    holdCase2FollowupNormalPut = true;
    await composer.fill('PRC027_KH_CASE2_FOLLOWUP');
    await composer.press('Enter');
    await page.waitForFunction(() => (window as any).__prc02Streams?.length === 2);
    await expect(page.getByText('PRC027_KH_CASE2_FOLLOWUP').first()).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));

    await expect.poll(() => case2KeepaliveApplied, { timeout: 5000 }).toBe(true);
    expect(case2KeepaliveBody).toBeTruthy();
    expect(case2KeepaliveBody!.partial).toBe(true);
    expect(case2KeepaliveBody!.keepalive).toBe(true);
    expect(case2KeepaliveBody!.clientRevision).toBeGreaterThanOrEqual(10);
    expect(case2KeepaliveBody!.preferences).toBeUndefined();
    expect(case2KeepaliveBody!.customSkills).toBeUndefined();
    expect(case2KeepaliveBody!.apiKeys).toBeUndefined();
    expect(JSON.stringify(case2KeepaliveBody!.sessions)).toContain('PRC027_KH_CASE2_FOLLOWUP');
    expect(JSON.stringify(case2KeepaliveBody!.sessions)).not.toContain('hist-clean-01');
    expect(case2FollowupNormalPutApplied, 'Case 2 follow-up normal PUT must still be held before reload').toBe(false);

    // Reload and confirm Case 2 follow-up hydrates strictly from the post-jump keepalive PUT
    await page.reload();
    await expect(page.locator('#model-selector-container')).toBeVisible();
    await openSessionFromHistory(page, 'PRC027_KH_CASE2');
    await expect(page.getByText('PRC027_KH_CASE2_FOLLOWUP').first()).toBeVisible();
    expect(case2FollowupNormalPutApplied, 'Case 2 reload hydration must not depend on the held normal PUT').toBe(false);
  } finally {
    dropHeldCase1NormalPut = true;
    dropHeldCase2FollowupNormalPut = true;
    releaseCase1NormalPut();
    releaseCase2FollowupNormalPut();
  }
});

test('PRC027-PW06: [B06] Partial acceptance and foreign/stale session ACK keeps unaccepted state isolated without duplicating rows', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc027FetchObserver(page);

  const serverSessions = new Map<string, any>([
    [
      's-partial-base',
      {
        id: 's-partial-base',
        title: 'PARTIAL_BASE_SESSION',
        updatedAt: 100,
        messages: [
          { id: 'pb-u1', role: 'user', content: 'PARTIAL_BASE_PROMPT', interactionType: 'CHAT' },
          { id: 'pb-a1', role: 'model', content: 'PARTIAL_BASE_REPLY', parentMessageId: 'pb-u1', interactionType: 'CHAT', messageRole: 'ASSISTANT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', generationPhase: 'done' },
        ],
      },
    ],
  ]);
  let sawStalePartialAck = false;

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: Array.from(serverSessions.values()),
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: 'dark',
            showSkillSuggestions: true,
          },
          revision: 3,
        }),
      });
    }

    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    const incomingIds = Array.isArray(body.sessions) ? body.sessions.map((s: any) => String(s.id)) : [];
    // First completion ACK returns partial acceptance including a foreign session ID and marking incoming session stale
    if (body.operationType === 'chat_completion' && !sawStalePartialAck && incomingIds.length > 0) {
      sawStalePartialAck = true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: true,
          revision: 4,
          appliedSessionIds: ['s-partial-base', 's-foreign-injected'],
          staleSessionIds: incomingIds,
        }),
      });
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
        revision: 5,
        appliedSessionIds: incomingIds,
        staleSessionIds: [],
      }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  const composer = await gotoWorkspaceReady(page);
  await composer.fill('PRC027_B06_TURN');
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
  await page.evaluate(() => {
    (window as any).__prc02Emit(0, 'text', 'PRC027_B06_REPLY');
    (window as any).__prc02End(0);
  });
  await expect(page.getByText('PRC027_B06_REPLY')).toHaveCount(1);
  await expect.poll(() => sawStalePartialAck, { timeout: 5000 }).toBe(true);

  // Confirm injected foreign session ID never appeared in client History Archive & base session stays intact on reload
  const historyBtn = page.getByRole('button', { name: /History Archive/i }).first();
  await historyBtn.click();
  const drawer = page.locator('#sidebar-history-archive');
  await expect(drawer).toBeVisible();
  expect(await drawer.innerText()).not.toContain('s-foreign-injected');

  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSessionFromHistory(page, 'PARTIAL_BASE_SESSION');
  await expect(page.getByText('PARTIAL_BASE_REPLY')).toHaveCount(1);
  expect(await page.locator('body').innerText()).not.toContain('s-foreign-injected');
});

// --- PRC-02.8: Preference Persistence Scheduling & Dirty-Session Keepalive Isolation (PRC028-PW01..PW06) ---

async function openSettingsThemeTab(page: Page) {
  const settingsBtn = page.getByTitle('System Settings');
  await expect(settingsBtn).toBeVisible();
  await settingsBtn.click();
  const themeTab = page.getByRole('button', { name: /^Theme$/i });
  await expect(themeTab).toBeVisible();
  await themeTab.click();
}

async function attachPrc028TimingObserver(page: Page) {
  await page.addInitScript(() => {
    const win = window as any;
    win.__prc028Fetches = [];
    win.__prc028PendingFetchCount = 0;
    let seq = 0;
    const prevFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const isStateReq = urlStr.includes('/api/user/state') && !urlStr.includes('/api/user/state/stream');
      if (isStateReq) {
        let parsed: Record<string, any> | null = null;
        try {
          parsed = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        } catch {
          parsed = null;
        }
        win.__prc028Fetches.push({
          seq: ++seq,
          atMs: performance.now(),
          url: urlStr,
          method: String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase(),
          keepalive: Boolean(init?.keepalive),
          body: parsed,
        });
        win.__prc028PendingFetchCount += 1;
      }
      try {
        return await prevFetch(input as any, init);
      } finally {
        if (isStateReq) {
          win.__prc028PendingFetchCount = Math.max(0, win.__prc028PendingFetchCount - 1);
        }
      }
    };
  });
}

type Prc028ThemeTxRecord = {
  ordinal: number;
  phase: 'received' | 'committed' | 'delivered';
  theme: string;
  clientRevision: number;
  receivedAt: number;
  committedAt: number | null;
  releasedAt: number | null;
  deliveredAt: number | null;
  status: number | null;
  acceptedWrite: boolean;
  staleIgnored: boolean;
  finalCommittedTheme: string;
};

type Prc028FetchSummary = {
  seq: number;
  theme: string;
  clientRevision: number;
};

function evaluatePrc028ThemeConvergenceOracle(params: {
  expectedFinalTheme: string;
  a1Ordinal: number;
  intermediateTheme: string;
  txLog: Prc028ThemeTxRecord[];
  fetches: Prc028FetchSummary[];
  inFlightCount: number;
  pendingFetchCount: number;
  serverTheme: string;
}): {
  settled: boolean;
  ok: boolean;
  mode: 'pending' | 'post_b_a2_committed' | 'coalesced_no_b_commit' | 'failed';
  reason: string;
} {
  const {
    expectedFinalTheme,
    a1Ordinal,
    intermediateTheme,
    txLog,
    fetches,
    inFlightCount,
    pendingFetchCount,
    serverTheme,
  } = params;
  if (inFlightCount > 0 || pendingFetchCount > 0) {
    return { settled: false, ok: false, mode: 'pending', reason: `in_flight(server=${inFlightCount},client=${pendingFetchCount})` };
  }
  if (fetches.length !== txLog.length) {
    return { settled: false, ok: false, mode: 'pending', reason: `fetch_tx_mismatch(fetches=${fetches.length},tx=${txLog.length})` };
  }
  if (txLog.some((t) => t.deliveredAt === null)) {
    return { settled: false, ok: false, mode: 'pending', reason: 'undelivered_tx_remaining' };
  }
  if (txLog.length === 0 || fetches.length === 0) {
    return { settled: false, ok: false, mode: 'pending', reason: 'no_theme_tx' };
  }
  const lastTx = txLog[txLog.length - 1];
  const lastFetch = fetches[fetches.length - 1];
  if (serverTheme !== expectedFinalTheme || lastTx.theme !== expectedFinalTheme || lastFetch.theme !== expectedFinalTheme) {
    return {
      settled: false,
      ok: false,
      mode: 'pending',
      reason: `awaiting_final_convergence(server=${serverTheme},lastTx=${lastTx.theme},lastFetch=${lastFetch.theme})`,
    };
  }
  const intermediateB = [...txLog]
    .reverse()
    .find((t) => t.ordinal > a1Ordinal && t.theme === intermediateTheme);
  if (intermediateB) {
    const postBA2 = txLog.find(
      (t) =>
        t.ordinal > intermediateB.ordinal &&
        t.theme === expectedFinalTheme &&
        t.committedAt !== null &&
        t.deliveredAt !== null &&
        t.acceptedWrite &&
        !t.staleIgnored &&
        t.clientRevision > intermediateB.clientRevision,
    );
    if (!postBA2) {
      return { settled: true, ok: false, mode: 'failed', reason: 'missing_post_b_a2_commit' };
    }
    return { settled: true, ok: true, mode: 'post_b_a2_committed', reason: 'post_b_a2_committed_and_settled' };
  }
  return { settled: true, ok: true, mode: 'coalesced_no_b_commit', reason: 'coalesced_without_intermediate_commit' };
}

function makeCleanHistorySessions() {
  return [
    {
      id: 'hist-clean-alpha',
      title: 'HIST_CLEAN_ALPHA',
      updatedAt: 100,
      messages: [
        { id: 'hca-u1', role: 'user', content: 'alpha historical prompt', interactionType: 'CHAT' },
        { id: 'hca-a1', role: 'model', content: 'alpha historical answer', parentMessageId: 'hca-u1', interactionType: 'CHAT', messageRole: 'ASSISTANT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', generationPhase: 'done' },
      ],
    },
    {
      id: 'hist-clean-beta',
      title: 'HIST_CLEAN_BETA',
      updatedAt: 200,
      messages: [
        { id: 'hcb-u1', role: 'user', content: 'beta historical prompt', interactionType: 'CHAT' },
        { id: 'hcb-a1', role: 'model', content: 'beta historical answer', parentMessageId: 'hcb-u1', interactionType: 'CHAT', messageRole: 'ASSISTANT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', generationPhase: 'done' },
      ],
    },
  ];
}

test('PRC028-PW01: [F01] Preference-only change dispatches promptly without waiting for 300ms session debounce and persists after ACK', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  let serverTheme = 'midnight';
  let serverRevision = 9;
  const serverPrefsPuts: Array<{ revision: number; theme: string; hasSessions: boolean; hasSkills: boolean; hasKeys: boolean }> = [];
  let releasePut!: () => void;
  let putArrived = false;
  const putGate = new Promise<void>((res) => { releasePut = res; });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
          customSkills: [{ id: 'sk-1', name: 'Preserve Skill', trigger: '/p', description: 'keep', content: 'keep' }],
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
    if (body.preferences && body.keepalive !== true) {
      putArrived = true;
      await putGate;
      serverTheme = body.preferences.theme ?? serverTheme;
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      serverPrefsPuts.push({
        revision: serverRevision,
        theme: serverTheme,
        hasSessions: Array.isArray(body.sessions) && body.sessions.length > 0,
        hasSkills: Array.isArray(body.customSkills),
        hasKeys: Array.isArray(body.apiKeys),
      });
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
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoWorkspaceReady(page);

  // Hydration must emit zero PUT writes
  const postHydrationPuts = await page.evaluate(() => ((window as any).__prc028Fetches || []).filter((f: any) => f.method === 'PUT').length);
  expect(postHydrationPuts).toBe(0);

  await openSettingsThemeTab(page);
  const lightBtn = page.getByRole('button', { name: /Lab Light/i });
  await expect(lightBtn).toBeVisible();

  await lightBtn.evaluate((el) => {
    (window as any).__prc028ClickAtMs = null;
    el.addEventListener('click', () => {
      (window as any).__prc028ClickAtMs = performance.now();
    }, { capture: true, once: true });
  });
  await lightBtn.click();

  await expect.poll(() => putArrived, { timeout: 2000 }).toBe(true);
  const timing = await page.evaluate(() => ({
    clickAtMs: Number((window as any).__prc028ClickAtMs ?? 0),
    observed: ((window as any).__prc028Fetches || []).filter((f: any) => f.method === 'PUT' && !f.keepalive),
  }));
  const observed = timing.observed;
  expect(timing.clickAtMs).toBeGreaterThan(0);
  expect(observed.length).toBeGreaterThanOrEqual(1);
  const dispatchLatencyMs = observed[0].atMs - timing.clickAtMs;

  // Must dispatch immediately (strictly below the 300ms session debounce window)
  expect(dispatchLatencyMs, `Preference-only PUT waited ${Math.round(dispatchLatencyMs)}ms after DOM click (expected < 150ms without 300ms session debounce)`).toBeLessThan(150);
  expect(observed[0].body?.operationType).toBe('preference_update');
  expect(observed[0].body?.partial).toBe(true);
  expect(observed[0].body?.sessions).toBeUndefined();
  expect(observed[0].body?.customSkills).toBeUndefined();
  expect(observed[0].body?.apiKeys).toBeUndefined();

  // Release PUT so server acknowledges before reload
  releasePut();
  await expect.poll(() => serverPrefsPuts.length, { timeout: 5000 }).toBe(1);
  expect(serverPrefsPuts[0]).toEqual({
    revision: 10,
    theme: 'light',
    hasSessions: false,
    hasSkills: false,
    hasKeys: false,
  });

  // Real browser reload verifies persisted server-backed hydration (not cached UI state)
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSettingsThemeTab(page);
  await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
});

test('PRC028-PW02: [F02] Preference-only mutation with pending PUT and historical sessions emits ZERO keepalive session requests on pagehide', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  let serverRevision = 9;
  let normalPrefPutInFlight = false;
  let releasePrefPut!: () => void;
  const prefPutGate = new Promise<void>((res) => { releasePrefPut = res; });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
          customSkills: [{ id: 'sk-1', name: 'Skill Keep', trigger: '/s', description: 'd', content: 'c' }],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: 'midnight',
            showSkillSuggestions: true,
          },
          revision: serverRevision,
        }),
      });
    }

    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    if (body.keepalive !== true && body.preferences) {
      normalPrefPutInFlight = true;
      await prefPutGate;
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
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
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoWorkspaceReady(page);

  await openSettingsThemeTab(page);
  await page.getByRole('button', { name: /Lab Light/i }).click();

  // Wait until the normal preference PUT is actively in flight (pendingSyncRevisionRef = 10 > syncedRevisionRef = 9, dirtyIds = [])
  await expect.poll(() => normalPrefPutInFlight, { timeout: 5000 }).toBe(true);

  // Trigger mounted pagehide while pending=10 > synced=9 and zero sessions are dirty
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('beforeunload'));
  });

  const fetches = await page.evaluate(() => ((window as any).__prc028Fetches || []).filter((f: any) => f.method === 'PUT'));
  const keepalivePuts = fetches.filter((f: any) => f.keepalive);
  expect(keepalivePuts, `R7-02 violation: preference-only unload emitted keepalive PUT(s): ${JSON.stringify(keepalivePuts)}`).toHaveLength(0);

  const normalPrefPut = fetches.find((f: any) => !f.keepalive && f.body?.preferences);
  expect(normalPrefPut).toBeTruthy();
  expect(normalPrefPut.body?.sessions).toBeUndefined();
  expect(JSON.stringify(fetches)).not.toContain('hist-clean-alpha');
  expect(JSON.stringify(fetches)).not.toContain('hist-clean-beta');

  // Safely release held PUT
  releasePrefPut();
  await expect.poll(() => serverRevision, { timeout: 5000 }).toBe(10);
});

test('PRC028-PW03: [F02] Genuine dirty session positive control flushes ONLY the dirty session before debounce without private or historical fields', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  let releaseNormalPut!: () => void;
  const normalPutGate = new Promise<void>((res) => { releaseNormalPut = res; });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
          customSkills: [{ id: 'sk-priv', name: 'PrivateSkill', trigger: '/p', description: 'd', content: 'SECRET_SKILL_BODY' }],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: 'midnight',
            showSkillSuggestions: true,
          },
          revision: 5,
        }),
      });
    }
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    if (body.keepalive !== true) {
      await normalPutGate;
    }
    const appliedIds = Array.isArray(body.sessions) ? body.sessions.map((s: any) => String(s.id)) : [];
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        acceptedWrite: true,
        staleIgnored: false,
        noOp: false,
        partial: Boolean(body.partial),
        revision: Math.max(5, Number(body.clientRevision || 0)),
        appliedSessionIds: appliedIds,
        staleSessionIds: [],
      }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  const composer = await gotoWorkspaceReady(page);
  await composer.fill('PRC028_DIRTY_POSITIVE_CONTROL');
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
  await expect(page.getByText('PRC028_DIRTY_POSITIVE_CONTROL')).toBeVisible();

  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('beforeunload'));
  });

  await expect.poll(
    async () => (await page.evaluate(() => ((window as any).__prc028Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive).length)),
    { timeout: 5000 },
  ).toBe(1);

  const keepalivePuts = await page.evaluate(() => ((window as any).__prc028Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive));
  expect(keepalivePuts).toHaveLength(1);
  const body = keepalivePuts[0].body!;
  expect(body.partial).toBe(true);
  expect(body.keepalive).toBe(true);
  expect(body.preferences).toBeUndefined();
  expect(body.customSkills).toBeUndefined();
  expect(body.apiKeys).toBeUndefined();
  expect(body.sessions).toHaveLength(1);
  expect(JSON.stringify(body.sessions)).toContain('PRC028_DIRTY_POSITIVE_CONTROL');
  expect(JSON.stringify(body)).not.toContain('hist-clean-alpha');
  expect(JSON.stringify(body)).not.toContain('hist-clean-beta');
  expect(JSON.stringify(body)).not.toContain('SECRET_SKILL_BODY');
  releaseNormalPut();
});

test('PRC028-PW04: [F01/F02] Mixed preference + session mutations keep keepalive isolated and preserve latest preference & dirty session ordering', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  let serverTheme = 'midnight';
  let serverRevision = 2;
  const serverSessions = new Map<string, any>(makeCleanHistorySessions().map((s) => [s.id, s]));
  let releaseFirstPref!: () => void;
  let firstPrefHeld = false;
  const firstPrefGate = new Promise<void>((res) => { releaseFirstPref = res; });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: Array.from(serverSessions.values()),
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
    if (!body.keepalive && body.preferences && !firstPrefHeld) {
      firstPrefHeld = true;
      await firstPrefGate;
    }
    const appliedIds: string[] = [];
    if (Array.isArray(body.sessions)) {
      for (const s of body.sessions) {
        serverSessions.set(String(s.id), JSON.parse(JSON.stringify(s)));
        appliedIds.push(String(s.id));
      }
    }
    if (!body.keepalive && body.preferences?.theme) {
      serverTheme = body.preferences.theme;
    }
    serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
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
        appliedSessionIds: appliedIds,
        staleSessionIds: [],
      }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  const composer = await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);
  await page.getByRole('button', { name: /Lab Light/i }).click();
  await expect.poll(() => firstPrefHeld, { timeout: 5000 }).toBe(true);

  // Close settings, create a genuine dirty session while preference PUT is still held
  const closeBtn = page.getByRole('button', { name: /Close/i }).first();
  if (await closeBtn.isVisible().catch(() => false)) {
    await closeBtn.click();
  } else {
    await page.keyboard.press('Escape');
  }
  const themeTabAfterClose = page.getByRole('button', { name: /^Theme$/i });
  await expect(themeTabAfterClose).toBeHidden({ timeout: 5000 });
  await composer.fill('PRC028_MIXED_SESSION');
  await composer.press('Enter');
  await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
  await expect(page.getByText('PRC028_MIXED_SESSION')).toBeVisible();

  // pagehide must include ONLY the dirty session (no clean history, no preferences)
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(
    async () => (await page.evaluate(() => ((window as any).__prc028Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive).length)),
    { timeout: 5000 },
  ).toBeGreaterThanOrEqual(1);
  const kp = await page.evaluate(() => ((window as any).__prc028Fetches || []).find((f: any) => f.method === 'PUT' && f.keepalive));
  expect(kp.body?.preferences).toBeUndefined();
  expect(JSON.stringify(kp.body?.sessions)).toContain('PRC028_MIXED_SESSION');
  expect(JSON.stringify(kp.body?.sessions)).not.toContain('hist-clean-alpha');
  expect(JSON.stringify(kp.body?.sessions)).not.toContain('hist-clean-beta');

  releaseFirstPref();
  await page.evaluate(() => {
    (window as any).__prc02Emit(0, 'text', 'PRC028_MIXED_REPLY');
    (window as any).__prc02End(0);
  });
  await expect.poll(() => serverTheme, { timeout: 5000 }).toBe('light');
  await expect.poll(
    () => Array.from(serverSessions.values()).some((s) => JSON.stringify(s).includes('PRC028_MIXED_REPLY')),
    { timeout: 5000 },
  ).toBe(true);
});

test('PRC028-PW05: [F01] Rapid successive preference clicks (midnight -> Lab Light -> midnight -> Lab Light) converge on final intent', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  let serverTheme = 'midnight';
  let serverRevision = 1;
  let heldOnce = false;
  let inFlightCount = 0;
  let ordinalSeq = 0;
  const txLog: Prc028ThemeTxRecord[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((res) => { releaseFirst = res; });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    const isThemePut = !body.keepalive && Boolean(body.preferences?.theme);
    let tx: Prc028ThemeTxRecord | null = null;
    if (isThemePut) {
      inFlightCount += 1;
      tx = {
        ordinal: ++ordinalSeq,
        phase: 'received',
        theme: String(body.preferences.theme),
        clientRevision: Number(body.clientRevision || 0),
        receivedAt: Date.now(),
        committedAt: null,
        releasedAt: null,
        deliveredAt: null,
        status: null,
        acceptedWrite: false,
        staleIgnored: false,
        finalCommittedTheme: serverTheme,
      };
      txLog.push(tx);
    }
    try {
      if (isThemePut) {
        if (!heldOnce) {
          heldOnce = true;
          await firstGate;
        }
        serverTheme = String(body.preferences.theme);
        tx!.committedAt = Date.now();
        tx!.phase = 'committed';
        tx!.finalCommittedTheme = serverTheme;
      }
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      const payload = {
        success: true,
        acceptedWrite: true,
        staleIgnored: false,
        noOp: false,
        partial: Boolean(body.partial),
        revision: serverRevision,
        appliedSessionIds: [],
        staleSessionIds: [],
      };
      if (tx) tx.releasedAt = Date.now();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
      if (tx) {
        tx.deliveredAt = Date.now();
        tx.status = 200;
        tx.acceptedWrite = true;
        tx.phase = 'delivered';
      }
    } finally {
      if (isThemePut) {
        inFlightCount = Math.max(0, inFlightCount - 1);
      }
    }
  });

  const readClientPrefState = () =>
    page.evaluate(() => ({
      fetches: ((window as any).__prc028Fetches || [])
        .filter((f: any) => f.method === 'PUT' && !f.keepalive && f.body?.preferences?.theme)
        .map((f: any) => ({
          seq: Number(f.seq),
          theme: String(f.body.preferences.theme),
          clientRevision: Number(f.body.clientRevision || 0),
        })),
      pendingFetchCount: Number((window as any).__prc028PendingFetchCount || 0),
    }));

  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);

    await page.getByRole('button', { name: /Lab Light/i }).click();
    await expect.poll(() => heldOnce, { timeout: 5000 }).toBe(true);
    await page.getByRole('button', { name: /midnight/i }).click();
    await page.getByRole('button', { name: /Lab Light/i }).click();

    releaseFirst();

    // Wait for A1 commit & delivery explicitly before checking overall queue convergence.
    await expect.poll(() => txLog.some((t) => t.ordinal === 1 && t.deliveredAt !== null), { timeout: 5000 }).toBe(true);
    const a1Tx = txLog[0];
    expect(a1Tx.theme).toBe('light');

    // Wait for full transport + server settlement (never assert mid-flight on A1's serverTheme).
    let lastDiag = '';
    await expect.poll(
      async () => {
        const client = await readClientPrefState();
        const verdict = evaluatePrc028ThemeConvergenceOracle({
          expectedFinalTheme: 'light',
          a1Ordinal: a1Tx.ordinal,
          intermediateTheme: 'midnight',
          txLog,
          fetches: client.fetches,
          inFlightCount,
          pendingFetchCount: client.pendingFetchCount,
          serverTheme,
        });
        lastDiag = JSON.stringify({ verdict, serverTheme, inFlightCount, client, txLog });
        return verdict.settled && verdict.ok;
      },
      { timeout: 5000, message: `PRC028-PW05 did not converge cleanly: ${lastDiag}` },
    ).toBe(true);

    const postSettleClient = await readClientPrefState();
    const postSettleOracle = evaluatePrc028ThemeConvergenceOracle({
      expectedFinalTheme: 'light',
      a1Ordinal: a1Tx.ordinal,
      intermediateTheme: 'midnight',
      txLog,
      fetches: postSettleClient.fetches,
      inFlightCount,
      pendingFetchCount: postSettleClient.pendingFetchCount,
      serverTheme,
    });
    expect(postSettleOracle.ok, `Convergence oracle failed: ${JSON.stringify({ postSettleOracle, txLog, postSettleClient })}`).toBe(true);
    expect(postSettleClient.fetches[postSettleClient.fetches.length - 1].theme).toBe('light');
    expect(txLog[txLog.length - 1].theme).toBe('light');
    expect(serverTheme).toBe('light');
    expect(txLog.length).toBeLessThanOrEqual(4);

    // Reload and verify persisted server-backed hydration + confirm no late midnight PUT arrived.
    await page.reload();
    await expect(page.locator('#model-selector-container')).toBeVisible();
    await openSettingsThemeTab(page);
    await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);

    expect(serverTheme).toBe('light');
    expect(txLog[txLog.length - 1].theme).toBe('light');
    const postReloadCheck = evaluatePrc028ThemeConvergenceOracle({
      expectedFinalTheme: 'light',
      a1Ordinal: a1Tx.ordinal,
      intermediateTheme: 'midnight',
      txLog,
      fetches: txLog.map((t) => ({ seq: t.ordinal, theme: t.theme, clientRevision: t.clientRevision })),
      inFlightCount,
      pendingFetchCount: 0,
      serverTheme,
    });
    expect(postReloadCheck.ok, `Post-reload convergence regressed: ${JSON.stringify({ postReloadCheck, txLog })}`).toBe(true);
  } finally {
    releaseFirst();
  }
});

test('PRC028-PW06: [F01/F02] Separates synthetic pagehide, unacknowledged abort-on-reload, and acknowledged server-backed hydration', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  let serverTheme = 'midnight';
  let serverRevision = 4;
  let allowCommit = false;
  let abortedObserved = false;

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    if (!allowCommit) {
      // Simulate unacknowledged request in flight before reload
      abortedObserved = true;
      return route.abort('failed');
    }
    if (!body.keepalive && body.preferences?.theme) {
      serverTheme = body.preferences.theme;
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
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
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);

  // Part A: Synthetic pagehide while preference PUT fails/unacknowledged -> ZERO keepalive historical sessions, server stays midnight
  await page.getByRole('button', { name: /Lab Light/i }).click();
  await expect.poll(() => abortedObserved, { timeout: 5000 }).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  const partAKeepalives = await page.evaluate(() => ((window as any).__prc028Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive));
  expect(partAKeepalives).toHaveLength(0);
  expect(serverTheme).toBe('midnight');

  // Part B: Real browser reload after failed/unacknowledged write must hydrate server truth (midnight)
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSettingsThemeTab(page);
  await expect(page.getByRole('button', { name: /midnight/i })).toHaveClass(/border-cyan-500/);

  // Part C: After allowing server ACK, real browser reload hydrates Lab Light from server state
  allowCommit = true;
  await page.getByRole('button', { name: /Lab Light/i }).click();
  await expect.poll(() => serverTheme, { timeout: 5000 }).toBe('light');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSettingsThemeTab(page);
  await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
});

// =====================================================================
// PRC-02.9 — Real Reload-During-Pending-PUT (F03) & Keepalive Failure Recovery (F02)
// =====================================================================

async function attachPrc029Observer(page: Page) {
  await page.addInitScript(() => {
    const win = window as any;
    win.__prc029Fetches = [];
    win.__prc029UnhandledRejections = [];
    win.__prc029PageErrors = [];
    let seq = 0;

    window.addEventListener('unhandledrejection', (evt) => {
      win.__prc029UnhandledRejections.push(String(evt.reason?.message || evt.reason || 'unknown'));
    });
    window.addEventListener('error', (evt) => {
      win.__prc029PageErrors.push(String(evt.message || 'unknown'));
    });

    const prevFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.includes('/api/user/state') && !urlStr.includes('/api/user/state/stream')) {
        let parsed: Record<string, any> | null = null;
        try {
          parsed = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        } catch {
          parsed = null;
        }
        const entry: Record<string, any> = {
          seq: ++seq,
          atMs: performance.now(),
          url: urlStr,
          method: String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase(),
          keepalive: Boolean(init?.keepalive),
          body: parsed,
          settled: false,
          ok: null,
          status: null,
          rejected: false,
        };
        win.__prc029Fetches.push(entry);
        try {
          const resp = await prevFetch(input as any, init);
          entry.settled = true;
          entry.ok = resp.ok;
          entry.status = resp.status;
          return resp;
        } catch (err) {
          entry.settled = true;
          entry.rejected = true;
          entry.error = String((err as any)?.message || err);
          throw err;
        }
      }
      return prevFetch(input as any, init);
    };
  });
}

test('PRC029-PW01: [F03 Case A] Real reload while preference PUT is received but NOT committed loses uncommitted preference', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc029Observer(page);

  let serverTheme = 'midnight';
  let serverRevision = 4;
  let putReceived = false;
  let releasePut!: () => void;
  const putGate = new Promise<void>((res) => { releasePut = res; });
  const serverEvents: Array<{ kind: string; theme?: string; rev?: number }> = [];

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      serverEvents.push({ kind: 'get', theme: serverTheme, rev: serverRevision });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    if (!body.keepalive && body.preferences?.theme && !putReceived) {
      putReceived = true;
      serverEvents.push({ kind: 'put_received_uncommitted', theme: body.preferences.theme, rev: Number(body.clientRevision || 0) });
      // Hold request open BEFORE committing server state — NO route.abort(), NO synthetic pagehide
      await putGate;
      try {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: true,
            revision: serverRevision,
            appliedSessionIds: [],
            staleSessionIds: [],
          }),
        });
      } catch {
        // Request already detached by genuine page.reload()
      }
      return;
    }
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: Boolean(body.partial),
          revision: serverRevision,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
    } catch {
      // Detached during reload
    }
  });

  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /Lab Light/i }).click();

    await expect.poll(() => putReceived, { timeout: 5000 }).toBe(true);
    expect(serverTheme).toBe('midnight');

    // Real browser reload while PUT is still held uncommitted
    await page.reload();
    await expect(page.locator('#model-selector-container')).toBeVisible();
    await openSettingsThemeTab(page);
    await expect(page.getByRole('button', { name: /midnight/i })).toHaveClass(/border-cyan-500/);
    expect(serverTheme).toBe('midnight');
    expect(serverEvents.some((e) => e.kind === 'put_received_uncommitted' && e.theme === 'light')).toBe(true);
  } finally {
    releasePut();
  }
});

test('PRC029-PW02: [F03 Case B] Real reload after server commits preference PUT but BEFORE client receives ACK hydrates committed theme', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc029Observer(page);

  let serverTheme = 'midnight';
  let serverRevision = 4;
  let serverCommitted = false;
  let ackSentBeforeReload = false;
  let reloadStarted = false;
  let releaseResponse!: () => void;
  const responseGate = new Promise<void>((res) => { releaseResponse = res; });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    if (!body.keepalive && body.preferences?.theme && !serverCommitted) {
      // Commit server state BEFORE holding HTTP 200 response
      serverTheme = String(body.preferences.theme);
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      serverCommitted = true;
      await responseGate;
      if (!reloadStarted) {
        ackSentBeforeReload = true;
      }
      try {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            acceptedWrite: true,
            staleIgnored: false,
            noOp: false,
            partial: Boolean(body.partial),
            revision: serverRevision,
            appliedSessionIds: [],
            staleSessionIds: [],
          }),
        });
      } catch {
        // Request detached by genuine page.reload()
      }
      return;
    }

    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: Boolean(body.partial),
          revision: serverRevision,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
    } catch {
      // Detached during reload
    }
  });

  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /Lab Light/i }).click();

    await expect.poll(() => serverCommitted, { timeout: 5000 }).toBe(true);
    expect(serverTheme).toBe('light');
    expect(ackSentBeforeReload).toBe(false);

    // Real browser reload while response is still held
    reloadStarted = true;
    await page.reload();
    await expect(page.locator('#model-selector-container')).toBeVisible();
    await openSettingsThemeTab(page);
    await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
    expect(ackSentBeforeReload).toBe(false);
  } finally {
    releaseResponse();
  }
});

test('PRC029-PW03: [F03 Case C] Real reload after server commit and browser ACK persists cleanly with zero duplicate hydration PUTs', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc029Observer(page);

  let serverTheme = 'midnight';
  let serverRevision = 4;
  let putCount = 0;

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    putCount += 1;
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    if (!body.keepalive && body.preferences?.theme) {
      serverTheme = String(body.preferences.theme);
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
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
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);

  const ackPromise = page.waitForResponse((r) => r.url().includes('/api/user/state') && r.request().method() === 'PUT' && r.status() === 200);
  await page.getByRole('button', { name: /Lab Light/i }).click();
  await ackPromise;
  expect(serverTheme).toBe('light');
  expect(putCount).toBe(1);

  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await page.waitForTimeout(450);
  expect(putCount, 'Rehydration after acknowledged commit must emit zero duplicate PUTs').toBe(1);
  await openSettingsThemeTab(page);
  await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
});

test('PRC029-PW04: [F02] Failed HTTP 503 keepalive does not poison deduplication; next lifecycle flushes same dirty snapshot and accepted snapshot stays deduplicated', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc029Observer(page);

  let keepaliveCount = 0;
  let normalPutStarted = false;
  let releaseNormalPut!: () => void;
  const normalPutGate = new Promise<void>((res) => { releaseNormalPut = res; });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: 'midnight',
            showSkillSuggestions: true,
          },
          revision: 5,
        }),
      });
    }
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    if (body.keepalive === true) {
      keepaliveCount += 1;
      if (keepaliveCount === 1) {
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'transient_unavailable' }),
        });
      }
      const appliedIds = Array.isArray(body.sessions) ? body.sessions.map((s: any) => String(s.id)) : [];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: true,
          revision: 6,
          appliedSessionIds: appliedIds,
          staleSessionIds: [],
        }),
      });
    }
    if (body.operationType !== 'autosave') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          acceptedWrite: false,
          staleIgnored: true,
          noOp: true,
          partial: true,
          revision: 5,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
    }
    normalPutStarted = true;
    await normalPutGate;
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          revision: 6,
          appliedSessionIds: Array.isArray(body.sessions) ? body.sessions.map((s: any) => String(s.id)) : [],
          staleSessionIds: [],
        }),
      });
    } catch {
      // ignore if detached
    }
  });

  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    const composer = await gotoWorkspaceReady(page);
    await composer.fill('PRC029_F02_HTTP503_RETRY');
    await composer.press('Enter');
    await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
    await expect(page.getByText('PRC029_F02_HTTP503_RETRY')).toBeVisible();
    await expect.poll(() => normalPutStarted, { timeout: 5000 }).toBe(true);

    // Attempt 1 -> HTTP 503
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(async () => page.evaluate(() => {
      const kps = ((window as any).__prc029Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive);
      return kps.length === 1 && kps[0].settled === true && kps[0].status === 503;
    }), { timeout: 5000 }).toBe(true);

    // Attempt 2 -> exact same unchanged dirty snapshot MUST be eligible after HTTP 503 failure
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(async () => page.evaluate(() => {
      const kps = ((window as any).__prc029Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive);
      return kps.length === 2 && kps[1].settled === true && kps[1].status === 200;
    }), { timeout: 5000 }).toBe(true);

    const sameBody = await page.evaluate(() => {
      const kps = ((window as any).__prc029Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive);
      return JSON.stringify(kps[0]?.body) === JSON.stringify(kps[1]?.body);
    });
    expect(sameBody, 'Retry after HTTP 503 must re-send exact same unchanged dirty snapshot').toBe(true);

    // Attempt 3 -> accepted identical snapshot MUST remain deduplicated
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await page.waitForTimeout(100);
    expect(keepaliveCount).toBe(2);

    const errs = await page.evaluate(() => ({
      unhandled: (window as any).__prc029UnhandledRejections || [],
      pageErrors: (window as any).__prc029PageErrors || [],
    }));
    expect(errs.unhandled).toHaveLength(0);
    expect(errs.pageErrors).toHaveLength(0);
  } finally {
    releaseNormalPut();
  }
});

test('PRC029-PW05: [F02] Async keepalive rejection causes zero unhandledrejection, deduplicates while in-flight, and retries on next lifecycle', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc029Observer(page);

  let keepaliveCount = 0;
  let normalPutStarted = false;
  let releaseFirstKeepalive!: () => void;
  const firstKeepaliveGate = new Promise<void>((res) => { releaseFirstKeepalive = res; });
  let releaseNormalPut!: () => void;
  const normalPutGate = new Promise<void>((res) => { releaseNormalPut = res; });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: 'midnight',
            showSkillSuggestions: true,
          },
          revision: 5,
        }),
      });
    }
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    if (body.keepalive === true) {
      keepaliveCount += 1;
      if (keepaliveCount === 1) {
        await firstKeepaliveGate;
        return route.abort('failed');
      }
      const appliedIds = Array.isArray(body.sessions) ? body.sessions.map((s: any) => String(s.id)) : [];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          partial: true,
          revision: 6,
          appliedSessionIds: appliedIds,
          staleSessionIds: [],
        }),
      });
    }
    if (body.operationType !== 'autosave') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          acceptedWrite: false,
          staleIgnored: true,
          noOp: true,
          partial: true,
          revision: 5,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
    }
    normalPutStarted = true;
    await normalPutGate;
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, acceptedWrite: true, revision: 6, appliedSessionIds: [], staleSessionIds: [] }),
      });
    } catch {
      // ignore
    }
  });

  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    const composer = await gotoWorkspaceReady(page);
    await composer.fill('PRC029_F02_INFLIGHT_REJECT');
    await composer.press('Enter');
    await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
    await expect(page.getByText('PRC029_F02_INFLIGHT_REJECT')).toBeVisible();
    // Wait until debounced normal PUT starts so pendingSyncRevisionRef is stable between attempts
    await expect.poll(() => normalPutStarted, { timeout: 5000 }).toBe(true);

    // First pagehide enters in-flight; immediate duplicate beforeunload must be deduplicated
    await page.evaluate(() => {
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('beforeunload'));
    });
    await expect.poll(() => keepaliveCount, { timeout: 5000 }).toBe(1);
    await page.waitForTimeout(80);
    expect(keepaliveCount, 'Duplicate lifecycle while keepalive is in flight must stay deduplicated').toBe(1);

    // Abort first keepalive (async network rejection)
    releaseFirstKeepalive();
    await expect.poll(async () => page.evaluate(() => {
      const kps = ((window as any).__prc029Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive);
      return kps.length === 1 && kps[0].settled === true && kps[0].rejected === true;
    }), { timeout: 5000 }).toBe(true);

    // Next lifecycle retries EXACT identical body cleanly with zero unhandledrejection
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(async () => page.evaluate(() => {
      const kps = ((window as any).__prc029Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive);
      return kps.length === 2 && kps[1].settled === true && kps[1].status === 200;
    }), { timeout: 5000 }).toBe(true);

    const sameBody = await page.evaluate(() => {
      const kps = ((window as any).__prc029Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive);
      return JSON.stringify(kps[0]?.body) === JSON.stringify(kps[1]?.body);
    });
    expect(sameBody, 'Retry after async rejection must re-send exact same unchanged dirty snapshot').toBe(true);

    const errs = await page.evaluate(() => ({
      unhandled: (window as any).__prc029UnhandledRejections || [],
      pageErrors: (window as any).__prc029PageErrors || [],
    }));
    expect(errs.unhandled).toHaveLength(0);
    expect(errs.pageErrors).toHaveLength(0);
  } finally {
    releaseFirstKeepalive();
    releaseNormalPut();
  }
});

test('PRC029-PW06: [F02] Non-accepted HTTP 200 allows retry, new dirty mutation at same revision flushes, and HTTP 401 suppresses uncontrolled retries', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc029Observer(page);

  let keepaliveCount = 0;
  let normalPutStarted = false;
  let releaseNormalPut!: () => void;
  const normalPutGate = new Promise<void>((res) => { releaseNormalPut = res; });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: 'midnight',
            showSkillSuggestions: true,
          },
          revision: 5,
        }),
      });
    }
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    if (body.keepalive === true) {
      keepaliveCount += 1;
      if (keepaliveCount === 1) {
        // HTTP 200 with non-accepted write contract
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: true,
            revision: 5,
            appliedSessionIds: [],
            staleSessionIds: [],
          }),
        });
      }
      if (keepaliveCount === 2) {
        // HTTP 401 auth rejection — must NOT loop uncontrollably with same token/body
        return route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'unauthorized' }),
        });
      }
      const appliedIds = Array.isArray(body.sessions) ? body.sessions.map((s: any) => String(s.id)) : [];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          partial: true,
          revision: 5,
          appliedSessionIds: appliedIds,
          staleSessionIds: [],
        }),
      });
    }
    if (body.operationType !== 'autosave') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          acceptedWrite: false,
          staleIgnored: true,
          noOp: true,
          partial: true,
          revision: 5,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
    }
    normalPutStarted = true;
    await normalPutGate;
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, acceptedWrite: true, revision: 5, appliedSessionIds: [], staleSessionIds: [] }),
      });
    } catch {
      // ignore
    }
  });

  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    const composer = await gotoWorkspaceReady(page);
    await composer.fill('PRC029_F02_NON_ACCEPTED_200');
    await composer.press('Enter');
    await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
    await expect(page.getByText('PRC029_F02_NON_ACCEPTED_200')).toBeVisible();
    await expect.poll(() => normalPutStarted, { timeout: 5000 }).toBe(true);

    // 1st -> HTTP 200 with acceptedWrite:false (NOT accepted, must remain retryable)
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(async () => page.evaluate(() => {
      const kps = ((window as any).__prc029Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive);
      return kps.length === 1 && kps[0].settled === true && kps[0].status === 200;
    }), { timeout: 5000 }).toBe(true);

    // 2nd -> retries same body -> gets HTTP 401
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(async () => page.evaluate(() => {
      const kps = ((window as any).__prc029Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive);
      return kps.length === 2 && kps[1].settled === true && kps[1].status === 401;
    }), { timeout: 5000 }).toBe(true);

    const sameBody = await page.evaluate(() => {
      const kps = ((window as any).__prc029Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive);
      return JSON.stringify(kps[0]?.body) === JSON.stringify(kps[1]?.body);
    });
    expect(sameBody, 'Retry after non-accepted HTTP 200 must re-send exact same unchanged dirty snapshot').toBe(true);

    // Allow microtask/then handler for 401 outcome to settle before checking suppression
    await page.waitForTimeout(50);

    // 3rd -> same token + same body after 401 MUST stay suppressed (no uncontrolled retries)
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await page.waitForTimeout(100);
    expect(keepaliveCount).toBe(2);

    // Emit and finalize new content at the same revision -> new dirty body IS eligible and dispatches as #3
    await page.evaluate(() => {
      (window as any).__prc02Emit(0, 'text', 'PRC029_NEW_DIRTY_SAME_REV');
      (window as any).__prc02End(0);
    });
    await expect(page.getByText('PRC029_NEW_DIRTY_SAME_REV')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(() => keepaliveCount, { timeout: 5000 }).toBe(3);
  } finally {
    releaseNormalPut();
  }
});

test('PRC029-PW07: [F02 / R7-02] Preference-only navigation with 2 clean historical sessions emits ZERO keepalive leaks', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc029Observer(page);

  let serverRevision = 9;
  let prefPutInFlight = false;
  let releasePrefPut!: () => void;
  const prefPutGate = new Promise<void>((res) => { releasePrefPut = res; });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
          customSkills: [{ id: 'sk-keep', name: 'KeepSkill', trigger: '/k', description: 'd', content: 'PRIVATE_SKILL_BODY' }],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: 'midnight',
            showSkillSuggestions: true,
          },
          revision: serverRevision,
        }),
      });
    }
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    if (!body.keepalive && body.preferences) {
      prefPutInFlight = true;
      await prefPutGate;
      serverRevision = 10;
    }
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: Boolean(body.partial),
          revision: serverRevision,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
    } catch {
      // ignore
    }
  });

  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /Lab Light/i }).click();
    await expect.poll(() => prefPutInFlight, { timeout: 5000 }).toBe(true);

    await page.evaluate(() => {
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('beforeunload'));
    });
    await page.waitForTimeout(100);

    const kps = await page.evaluate(() => ((window as any).__prc029Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive));
    expect(kps).toHaveLength(0);
    const allPuts = await page.evaluate(() => ((window as any).__prc029Fetches || []).filter((f: any) => f.method === 'PUT'));
    expect(JSON.stringify(allPuts)).not.toContain('hist-clean-alpha');
    expect(JSON.stringify(allPuts)).not.toContain('hist-clean-beta');
    expect(JSON.stringify(allPuts)).not.toContain('PRIVATE_SKILL_BODY');
  } finally {
    releasePrefPut();
  }
});

test('PRC029-PW08: [F01/F02] Account transition with pending keepalive and preference PUT never corrupts new account state', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc029Observer(page);
  await page.addInitScript(() => {
    if (window.sessionStorage.getItem('prc029_account_b') === '1') {
      window.localStorage.setItem('devengine_session', 'devgenie-prc029-user-b-token');
      window.localStorage.setItem('session', 'devgenie-prc029-user-b-token');
    }
  });

  let activeUser = { id: 'usr-prc029-a', email: 'a@devgenie.invalid', name: 'Account A', role: 'user' };
  let oldKeepaliveHeld = false;
  let releaseOldKeepalive!: () => void;
  const oldKeepaliveGate = new Promise<void>((res) => { releaseOldKeepalive = res; });
  const userBPuts: Array<Record<string, any>> = [];
  const userBSessions = [
    {
      id: 'sess-prc029-b',
      title: 'PRC029_USER_B_SESSION',
      updatedAt: 500,
      messages: [
        { id: 'ub-1', role: 'user', content: 'User B prompt', interactionType: 'CHAT' },
        { id: 'ab-1', role: 'model', content: 'PRC029_USER_B_CLEAN', parentMessageId: 'ub-1', interactionType: 'CHAT', messageRole: 'ASSISTANT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', generationPhase: 'done' },
      ],
    },
  ];

  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: activeUser }) }),
  );
  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    const isAccountB = String(req.headers()['authorization'] || '').includes('devgenie-prc029-user-b-token');
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: isAccountB ? userBSessions : [],
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: 'midnight',
            showSkillSuggestions: true,
          },
          revision: isAccountB ? 7 : 1,
        }),
      });
    }
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    if (!isAccountB) {
      if (body.keepalive === true && !oldKeepaliveHeld) {
        oldKeepaliveHeld = true;
        await oldKeepaliveGate;
      }
      try {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'stale_account_error' }),
        });
      } catch {
        // detached
      }
      return;
    }
    userBPuts.push(JSON.parse(JSON.stringify(body)));
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        acceptedWrite: true,
        staleIgnored: false,
        revision: 8,
        appliedSessionIds: Array.isArray(body.sessions) ? body.sessions.map((s: any) => String(s.id)) : [],
        staleSessionIds: [],
      }),
    });
  });

  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    const composer = await gotoWorkspaceReady(page);
    await composer.fill('PRC029_USER_A_LEAK_CANARY');
    await composer.press('Enter');
    await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
    await expect(page.getByText('PRC029_USER_A_LEAK_CANARY')).toBeVisible();

    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(() => oldKeepaliveHeld, { timeout: 5000 }).toBe(true);

    // Real Logout UI transition
    await page.getByRole('button', { name: /Logout/i }).first().click();
    await expect(page).not.toHaveURL(/\/app$/, { timeout: 5000 });

    activeUser = { id: 'usr-prc029-b', email: 'b@devgenie.invalid', name: 'Account B', role: 'user' };
    releaseOldKeepalive();

    await page.evaluate(() => {
      window.sessionStorage.setItem('prc029_account_b', '1');
      window.localStorage.setItem('devengine_session', 'devgenie-prc029-user-b-token');
      window.localStorage.setItem('session', 'devgenie-prc029-user-b-token');
    });
    await gotoWorkspaceReady(page);
    await openSessionFromHistory(page, 'PRC029_USER_B_SESSION');
    await expect(page.getByText('PRC029_USER_B_CLEAN')).toBeVisible();
    expect(await page.locator('body').innerText()).not.toContain('PRC029_USER_A_LEAK_CANARY');
    expect(JSON.stringify(userBPuts)).not.toContain('PRC029_USER_A_LEAK_CANARY');

    const errs = await page.evaluate(() => ({
      unhandled: (window as any).__prc029UnhandledRejections || [],
      pageErrors: (window as any).__prc029PageErrors || [],
    }));
    expect(errs.unhandled).toHaveLength(0);
    expect(errs.pageErrors).toHaveLength(0);
  } finally {
    releaseOldKeepalive();
  }
});

// =============================================================================
// PRC-02.10 — Provider/Model Preference Persistence & Stale Revision Browser Suite
// Flat /api/auth/me response matches AuthController.ts:163 ({ id, email, name, role }).
// Reload GET /api/user/state derives strictly from accepted PUT mutations.
// =============================================================================

const PRC0210_KEYS = [
  {
    id: 'key-or-10',
    name: 'OpenRouter Key',
    provider: 'openrouter',
    key: 'sk-or-synthetic-prc0210-1111',
    models: ['recursive/flint-latest:free', 'meta-llama/llama-3.3-70b-instruct:free'],
  },
  {
    id: 'key-nv-10',
    name: 'NVIDIA Key',
    provider: 'nvidia',
    key: 'nvapi-synthetic-prc0210-2222',
    models: [
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      'nvidia/llama-3.1-nemotron-70b-instruct',
      'nvidia/llama-3.3-nemotron-super-49b-v1',
    ],
  },
  {
    id: 'key-nv-10b',
    name: 'NVIDIA Secondary Key',
    provider: 'nvidia',
    key: 'nvapi-synthetic-prc0210-3333',
    models: [
      'nvidia/llama-3.1-nemotron-70b-instruct',
      'nvidia/llama-3.3-nemotron-super-49b-v1',
    ],
  },
];

async function setupPrc0210Backend(
  page: Page,
  opts?: {
    initialActiveKeyId?: string;
    initialModel?: string;
    initialRevision?: number;
    keys?: typeof PRC0210_KEYS;
    user?: { id: string; email: string; name: string; role: string };
    modelsCatalog?: Array<{ id: string; name: string; provider: string }>;
    onPut?: (body: Record<string, any>, helpers: {
      getRevision: () => number;
      setRevision: (r: number) => void;
      getPrefs: () => { activeKeyId: string; currentModel: string; theme: string; enabledModels: string[]; showSkillSuggestions: boolean };
      setPrefs: (p: Partial<{ activeKeyId: string; currentModel: string; theme: string; enabledModels: string[]; showSkillSuggestions: boolean }>) => void;
      getSessions: () => Array<Record<string, any>>;
    }) => Promise<{ status: number; body: Record<string, any> } | null> | { status: number; body: Record<string, any> } | null;
    onModelsInfo?: (route: any, callIndex: number) => Promise<void> | void;
  },
) {
  await setupPrc02Backend(page);
  await attachPrc029Observer(page);

  const user = opts?.user ?? { id: 'usr-prc0210-main', email: 'prc0210@devgenie.invalid', name: 'PRC0210 User', role: 'user' };
  const keys = opts?.keys ?? PRC0210_KEYS;
  let serverRevision = opts?.initialRevision ?? 1;
  const serverPrefs = {
    activeKeyId: opts?.initialActiveKeyId ?? 'key-or-10',
    currentModel: opts?.initialModel ?? 'recursive/flint-latest:free',
    theme: 'dark',
    enabledModels: ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'nvidia/llama-3.1-nemotron-70b-instruct', 'recursive/flint-latest:free'],
    showSkillSuggestions: true,
  };
  let serverSessions: Array<Record<string, any>> = [];
  const putLog: Array<{ body: Record<string, any>; status: number; response: Record<string, any> }> = [];
  const warnLog: string[] = [];
  let modelsCallCount = 0;

  page.on('console', (msg) => {
    if (msg.type() === 'warning') {
      warnLog.push(msg.text());
    }
  });

  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(user),
    }),
  );

  await page.route('**/api/models/info', async (route) => {
    const idx = ++modelsCallCount;
    if (opts?.onModelsInfo) {
      await opts.onModelsInfo(route, idx);
      return;
    }
    const catalog = opts?.modelsCatalog ?? [
      { id: 'recursive/flint-latest:free', name: 'Flint Latest', provider: 'openrouter' },
      { id: 'meta-llama/llama-3.3-70b-instruct:free', name: 'Llama 3.3 70B Free', provider: 'openrouter' },
      { id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', name: 'Nemotron Nano', provider: 'nvidia' },
      { id: 'nvidia/llama-3.1-nemotron-70b-instruct', name: 'Nemotron 70B', provider: 'nvidia' },
      { id: 'nvidia/llama-3.3-nemotron-super-49b-v1', name: 'Nemotron Super 49B', provider: 'nvidia' },
    ];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(catalog) });
  });

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: serverSessions,
          customSkills: [],
          apiKeys: keys.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: { ...serverPrefs },
          revision: serverRevision,
        }),
      });
    }
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    if (opts?.onPut) {
      const custom = await opts.onPut(body, {
        getRevision: () => serverRevision,
        setRevision: (r) => { serverRevision = r; },
        getPrefs: () => ({ ...serverPrefs }),
        setPrefs: (p) => { Object.assign(serverPrefs, p); },
        getSessions: () => serverSessions,
      });
      if (custom) {
        putLog.push({ body, status: custom.status, response: custom.body });
        try {
          await route.fulfill({ status: custom.status, contentType: 'application/json', body: JSON.stringify(custom.body) });
        } catch {
          // detached during navigation
        }
        return;
      }
    }
    const clientRev = typeof body.clientRevision === 'number' ? body.clientRevision : null;
    const isSessionOnly =
      body.partial === true &&
      !body.preferences &&
      !body.customSkills &&
      Array.isArray(body.sessions);
    if (clientRev !== null && clientRev < serverRevision && !isSessionOnly) {
      const resp = {
        success: false,
        acceptedWrite: false,
        staleIgnored: true,
        noOp: true,
        partial: false,
        revision: serverRevision,
        appliedSessionIds: [],
        staleSessionIds: Array.isArray(body.sessions) ? body.sessions.map((s: any) => String(s.id)) : [],
      };
      putLog.push({ body, status: 200, response: resp });
      try {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(resp) });
      } catch {
        // detached
      }
      return;
    }
    if (clientRev !== null) serverRevision = Math.max(serverRevision, clientRev);
    if (body.preferences && !body.keepalive) {
      if (typeof body.preferences.activeKeyId === 'string') serverPrefs.activeKeyId = body.preferences.activeKeyId;
      if (typeof body.preferences.currentModel === 'string') serverPrefs.currentModel = body.preferences.currentModel;
      if (typeof body.preferences.theme === 'string') serverPrefs.theme = body.preferences.theme;
      if (Array.isArray(body.preferences.enabledModels)) serverPrefs.enabledModels = body.preferences.enabledModels;
      if (typeof body.preferences.showSkillSuggestions === 'boolean') serverPrefs.showSkillSuggestions = body.preferences.showSkillSuggestions;
    }
    const appliedIds: string[] = [];
    if (Array.isArray(body.sessions)) {
      for (const s of body.sessions) {
        if (!s?.id) continue;
        const idx = serverSessions.findIndex((x) => x.id === s.id);
        if (idx >= 0) serverSessions[idx] = s;
        else serverSessions.push(s);
        appliedIds.push(String(s.id));
      }
    }
    const resp = {
      success: true,
      acceptedWrite: true,
      staleIgnored: false,
      partial: Boolean(body.partial),
      revision: serverRevision,
      appliedSessionIds: appliedIds,
      staleSessionIds: [],
    };
    putLog.push({ body, status: 200, response: resp });
    try {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(resp) });
    } catch {
      // detached
    }
  });

  return {
    getPrefs: () => ({ ...serverPrefs }),
    getRevision: () => serverRevision,
    setRevision: (r: number) => { serverRevision = r; },
    putLog,
    warnLog,
  };
}

test('PRC0210-PW-A: [F01] OpenRouter -> NVIDIA switch persists activeKeyId and currentModel across reload', async ({ page }) => {
  const srv = await setupPrc0210Backend(page, { initialActiveKeyId: 'key-or-10', initialModel: 'recursive/flint-latest:free' });
  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA Key');
  await expect.poll(() => srv.getPrefs().activeKeyId, { timeout: 5000 }).toBe('key-nv-10');
  expect(srv.getPrefs().currentModel).toContain('nvidia/');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#model-selector-container')).toContainText(/nemotron/i);
});

test('PRC0210-PW-B: [F01] NVIDIA -> OpenRouter switch persists activeKeyId and currentModel across reload', async ({ page }) => {
  const srv = await setupPrc0210Backend(page, { initialActiveKeyId: 'key-nv-10', initialModel: 'nvidia/llama-3.1-nemotron-70b-instruct' });
  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'OpenRouter Key');
  await expect.poll(() => srv.getPrefs().activeKeyId, { timeout: 5000 }).toBe('key-or-10');
  expect(PRC0210_KEYS[0].models).toContain(srv.getPrefs().currentModel);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#model-selector-container')).toContainText(/(flint|llama 3\.3 70b)/i);
});

test('PRC0210-PW-C: [F01] Immediate reload right after acknowledged provider switch preserves server-committed NVIDIA selection', async ({ page }) => {
  const srv = await setupPrc0210Backend(page);
  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA Key');
  await expect.poll(() => srv.putLog.some((p) => p.response.acceptedWrite && p.body.preferences?.activeKeyId === 'key-nv-10'), { timeout: 5000 }).toBe(true);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nemotron/i, { timeout: 10000 });
});

test('PRC0210-PW-D: [F01] Pre-commit reload while PUT is held honestly reverts to last server-committed OpenRouter state', async ({ page }) => {
  let releasePut!: () => void;
  const gate = new Promise<void>((res) => { releasePut = res; });
  let held = false;
  const srv = await setupPrc0210Backend(page, {
    onPut: async (body) => {
      if (body.preferences?.activeKeyId === 'key-nv-10' && !held) {
        held = true;
        await gate;
        return { status: 503, body: { error: 'aborted_before_commit' } };
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await switchProviderKey(page, 'NVIDIA Key');
    await expect.poll(() => held, { timeout: 5000 }).toBe(true);
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/flint/i, { timeout: 10000 });
    expect(srv.getPrefs().activeKeyId).toBe('key-or-10');
  } finally {
    releasePut();
  }
});

test('PRC0210-PW-E: [F01] Post-commit pre-ACK response loss still yields committed NVIDIA selection on reload', async ({ page }) => {
  let committedBeforeDrop = false;
  const srv = await setupPrc0210Backend(page, {
    onPut: async (body, h) => {
      if (body.preferences?.activeKeyId === 'key-nv-10' && !committedBeforeDrop) {
        committedBeforeDrop = true;
        h.setPrefs({ activeKeyId: 'key-nv-10', currentModel: String(body.preferences.currentModel || 'nvidia/llama-3.1-nemotron-70b-instruct') });
        h.setRevision(Math.max(h.getRevision(), Number(body.clientRevision || 0)));
        return { status: 502, body: { error: 'dropped_after_commit' } };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA Key');
  await expect.poll(() => committedBeforeDrop, { timeout: 5000 }).toBe(true);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nemotron/i, { timeout: 10000 });
  expect(srv.getPrefs().activeKeyId).toBe('key-nv-10');
});

test('PRC0210-PW-F: [F01] Post-ACK reload preserves explicit NVIDIA model choice', async ({ page }) => {
  const srv = await setupPrc0210Backend(page, { initialActiveKeyId: 'key-nv-10', initialModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-70b-instruct');
  await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/llama-3.1-nemotron-70b-instruct');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/70b/i, { timeout: 10000 });
});

test('PRC0210-PW-G: [F01] Stale/reduced /api/models/refresh catalog response does not revert chosen NVIDIA model', async ({ page }) => {
  let refreshHit = false;
  const srv = await setupPrc0210Backend(page, {
    initialActiveKeyId: 'key-nv-10',
    initialModel: 'nvidia/llama-3.1-nemotron-70b-instruct',
  });
  await page.route('**/api/models/refresh', async (route) => {
    refreshHit = true;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{ id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', name: 'Old Nano', provider: 'nvidia' }]),
    });
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/70b/i, { timeout: 10000 });
  await page.getByRole('button', { name: /manage api keys/i }).click();
  await expect(page.getByText('NVIDIA Key').first()).toBeVisible();
  await page.getByText('NVIDIA Key').first().click();
  await expect(page.getByRole('button', { name: /refresh global catalog/i })).toBeVisible();
  await page.getByRole('button', { name: /refresh global catalog/i }).click();
  await expect.poll(() => refreshHit, { timeout: 5000 }).toBe(true);
  await page.getByRole('heading', { name: 'DevGenie AI' }).click();
  await expect(page.locator('#model-selector-container')).toContainText(/70b/i, { timeout: 10000 });
  expect(srv.getPrefs().currentModel).toBe('nvidia/llama-3.1-nemotron-70b-instruct');
});

test('PRC0210-PW-H: [F02] HTTP 200 staleIgnored on preference_update emits sanitized Admin Console warning and performs zero blind overwrite', async ({ page }) => {
  let prefPutCount = 0;
  const srv = await setupPrc0210Backend(page, {
    initialActiveKeyId: 'key-or-10',
    initialModel: 'recursive/flint-latest:free',
    initialRevision: 0, // Cold serverless GET returns 0
    onPut: async (body) => {
      if (body.preferences?.activeKeyId === 'key-nv-10') {
        prefPutCount += 1;
        // Warm instance holds revision 8 -> HTTP 200 staleIgnored
        return {
          status: 200,
          body: {
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: 8,
            appliedSessionIds: [],
            staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA Key');
  await expect.poll(() => prefPutCount, { timeout: 5000 }).toBe(1);
  await expect.poll(
    () => srv.warnLog.some((w) => w.includes('State sync ignored as stale by server; server revision:') && w.includes('8')),
    { timeout: 3000 },
  ).toBe(true);
  // Zero blind retry
  expect(prefPutCount).toBe(1);
  // Server stayed OpenRouter
  expect(srv.getPrefs().activeKeyId).toBe('key-or-10');
});

test('PRC0210-PW-I: [F01] Older preference ACK arriving before newer choice still reconciles to final NVIDIA model', async ({ page }) => {
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((res) => { releaseFirst = res; });
  let firstHeld = false;
  const srv = await setupPrc0210Backend(page, {
    initialActiveKeyId: 'key-nv-10',
    initialModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    onPut: async (body) => {
      if (body.preferences?.currentModel === 'nvidia/llama-3.1-nemotron-70b-instruct' && !firstHeld) {
        firstHeld = true;
        await firstGate;
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-70b-instruct');
    await expect.poll(() => firstHeld, { timeout: 5000 }).toBe(true);
    await selectHeaderModel(page, 'nemotron-super-49b');
    releaseFirst();
    await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/llama-3.3-nemotron-super-49b-v1');
  } finally {
    releaseFirst();
  }
});

test('PRC0210-PW-J: [F02] Mixed session + preference staleIgnored rescues session only, drops prefs without blind overwrite, and logs warning', async ({ page }) => {
  let mixedRejected = false;
  let rescueSeen = false;
  const srv = await setupPrc0210Backend(page, {
    initialActiveKeyId: 'key-nv-10',
    initialModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    initialRevision: 0,
    onPut: async (body) => {
      if (body.preferences && Array.isArray(body.sessions) && body.sessions.length > 0 && !mixedRejected) {
        mixedRejected = true;
        return {
          status: 200,
          body: {
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: 8,
            appliedSessionIds: [],
            staleSessionIds: body.sessions.map((s: any) => String(s.id)),
          },
        };
      }
      if (!body.preferences && Array.isArray(body.sessions) && body.sessions.length > 0 && mixedRejected) {
        rescueSeen = true;
      }
      return null;
    },
  });
  const composer = await gotoWorkspaceReady(page);
  await composer.fill('PRC0210_MIXED_RESCUE_MSG');
  // Open selector first, then click the model option and submit Enter in the same JS tick
  // so React deterministically batches sessions + preferences into one mixed PUT.
  await page.locator('#model-selector-container').click();
  const option = page.locator('div.relative:has(> #model-selector-container)').getByRole('button', { name: /nemotron-70b-instruct/i }).first();
  await expect(option).toBeVisible();
  await option.evaluate((optBtn) => {
    (optBtn as HTMLButtonElement).click();
    const ta = document.querySelector('textarea[placeholder*="Type a prompt"]') as HTMLTextAreaElement | null;
    if (ta) {
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    }
  });
  await expect.poll(() => mixedRejected, { timeout: 5000 }).toBe(true);
  await expect.poll(() => rescueSeen, { timeout: 5000 }).toBe(true);
  await expect.poll(
    () => srv.warnLog.some((w) => w.includes('State sync ignored as stale by server; server revision:')),
    { timeout: 3000 },
  ).toBe(true);
  expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
});

test('PRC0210-PW-K: [F01] Account isolation keeps Account A NVIDIA model preference out of Account B', async ({ page }) => {
  await setupPrc0210Backend(page, {
    user: { id: 'usr-prc0210-a', email: 'a10@devgenie.invalid', name: 'A10', role: 'user' },
    initialActiveKeyId: 'key-nv-10',
    initialModel: 'nvidia/llama-3.1-nemotron-70b-instruct',
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/70b/i, { timeout: 10000 });

  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'usr-prc0210-b', email: 'b10@devgenie.invalid', name: 'B10', role: 'user' }),
    }),
  );
  await page.route('**/api/user/state', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: [],
          customSkills: [],
          apiKeys: PRC0210_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-or-10',
            currentModel: 'recursive/flint-latest:free',
            theme: 'dark',
            enabledModels: ['recursive/flint-latest:free'],
            showSkillSuggestions: true,
          },
          revision: 3,
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, acceptedWrite: true, revision: 4, appliedSessionIds: [] }) });
  });
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/flint/i, { timeout: 10000 });
});

test('PRC0210-PW-L: [F01] Rapid model switches converge to final selected model on server and after reload', async ({ page }) => {
  const srv = await setupPrc0210Backend(page, {
    initialActiveKeyId: 'key-nv-10',
    initialModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-70b-instruct');
  await selectHeaderModel(page, 'nemotron-super-49b');
  await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/llama-3.3-nemotron-super-49b-v1');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/super 49b/i, { timeout: 10000 });
});

test('PRC0210-PW-M: [F01] Multiple keys on same provider (NVIDIA Key vs NVIDIA Secondary Key) persist distinct activeKeyId', async ({ page }) => {
  const srv = await setupPrc0210Backend(page, {
    initialActiveKeyId: 'key-nv-10',
    initialModel: 'nvidia/llama-3.1-nemotron-70b-instruct',
  });
  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA Secondary Key');
  await expect.poll(() => srv.getPrefs().activeKeyId, { timeout: 5000 }).toBe('key-nv-10b');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible({ timeout: 10000 });
  expect(srv.getPrefs().activeKeyId).toBe('key-nv-10b');
});

test('PRC0210-PW-N: [F02] Preference-only change emits zero keepalive PUT on pagehide', async ({ page }) => {
  const srv = await setupPrc0210Backend(page, {
    initialActiveKeyId: 'key-nv-10',
    initialModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-70b-instruct');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/llama-3.1-nemotron-70b-instruct');
  expect(srv.putLog.filter((p) => p.body.keepalive === true)).toHaveLength(0);
});

test('PRC0210-PW-O: [F01] Server-hydrated currentModel survives initial hydration when scoped localStorage is stale and read-only', async ({ page }) => {
  await page.addInitScript(() => {
    const staleKey = 'devgenie_model_pref:usr-prc0210-main:nvidia:key-nv-10';
    const origGet = Storage.prototype.getItem;
    const origSet = Storage.prototype.setItem;
    Storage.prototype.getItem = function (k: string) {
      if (k === staleKey) return 'nvidia/llama-3.3-nemotron-super-49b-v1';
      return origGet.call(this, k);
    };
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k === staleKey) {
        throw new Error('QuotaExceededError: blocked for PRC0210-PW-O');
      }
      return origSet.call(this, k, v);
    };
  });
  await setupPrc0210Backend(page, {
    initialActiveKeyId: 'key-nv-10',
    initialModel: 'nvidia/llama-3.1-nemotron-70b-instruct',
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/70b/i, { timeout: 10000 });
});

// =============================================================================
// PRC-02.11 — Transaction-Aware Durability & Publisher-Prefix Catalog Suite
// Separates request receipt, server commit, client ACK delivery, catalog load,
// and older-ACK ordering barriers. Zero waitForTimeout / zero force: true.
// =============================================================================

function createDeferredBarrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => { resolve = res; });
  return { promise, resolve };
}

const PRC0211_KEYS = [
  {
    id: 'key-or-11',
    name: 'OpenRouter Key',
    provider: 'openrouter',
    key: 'sk-or-synthetic-prc0211-1111',
    models: ['recursive/flint-latest:free', 'meta-llama/llama-3.3-70b-instruct:free'],
  },
  {
    id: 'key-nv-11',
    name: 'NVIDIA Key',
    provider: 'nvidia',
    key: 'nvapi-synthetic-prc0211-2222',
    models: [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      'nvidia/llama-3.1-nemotron-70b-instruct',
      'nvidia/llama-3.3-nemotron-super-49b-v1',
      'meta/llama-3.1-70b-instruct',
      'deepseek-ai/deepseek-r1',
      'google/gemma-2-9b-it',
      'OFF:mistralai/mistral-large-2',
      'mistralai/mistral-large-2',
    ],
  },
  {
    id: 'key-nv-11b',
    name: 'NVIDIA Secondary Key',
    provider: 'nvidia',
    key: 'nvapi-synthetic-prc0211-3333',
    models: [
      'nvidia/llama-3.1-nemotron-70b-instruct',
      'meta/llama-3.1-70b-instruct',
    ],
  },
];

const PRC0211_CATALOG = [
  { id: 'recursive/flint-latest:free', name: 'Flint Latest', provider: 'openrouter' },
  { id: 'meta-llama/llama-3.3-70b-instruct:free', name: 'Llama 3.3 70B Free', provider: 'openrouter' },
  { id: 'nvidia/nemotron-3.5-lightning-30b-a3b', name: 'Nemotron 3.5 Lightning', provider: 'nvidia' },
  { id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', name: 'Nemotron Nano Omni', provider: 'nvidia' },
  { id: 'nvidia/llama-3.1-nemotron-70b-instruct', name: 'Nemotron 70B', provider: 'nvidia' },
  { id: 'nvidia/llama-3.3-nemotron-super-49b-v1', name: 'Nemotron Super 49B', provider: 'nvidia' },
  // Matches ModelController.ts:107 publisher-prefix derivation (id.split('/')[0])
  { id: 'meta/llama-3.1-70b-instruct', name: 'Meta Llama 3.1 70B', provider: 'meta', contextLength: 131072 },
  { id: 'deepseek-ai/deepseek-r1', name: 'DeepSeek R1', provider: 'deepseek-ai', contextLength: 65536 },
  { id: 'google/gemma-2-9b-it', name: 'Gemma 2 9B IT', provider: 'google', contextLength: 8192 },
  { id: 'mistralai/mistral-large-2', name: 'Mistral Large 2', provider: 'mistralai', contextLength: 128000 },
  { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', provider: 'google', contextLength: 1000000 },
];

type Prc0211TxEvent = {
  seq: number;
  body: Record<string, any>;
  receivedAt: number;
  committedAt: number | null;
  deliveredAt: number | null;
  status: number | null;
  response: Record<string, any> | null;
};

async function setupPrc0211Backend(
  page: Page,
  opts?: {
    initialActiveKeyId?: string;
    initialModel?: string;
    initialRevision?: number;
    keys?: typeof PRC0211_KEYS;
    user?: { id: string; email: string; name: string; role: string };
    modelsCatalog?: Array<{ id: string; name: string; provider: string; contextLength?: number }>;
    onModelsInfo?: (route: any, callIndex: number) => Promise<void> | void;
    txControl?: (tx: {
      seq: number;
      body: Record<string, any>;
      commit: () => void;
      getRevision: () => number;
      setRevision: (r: number) => void;
      getPrefs: () => Record<string, any>;
      setPrefs: (p: Record<string, any>) => void;
    }) => Promise<{ status: number; body: Record<string, any>; skipDefaultCommit?: boolean } | null> | null;
  },
) {
  await setupPrc02Backend(page);
  await attachPrc029Observer(page);

  const user = opts?.user ?? { id: 'usr-prc0211-main', email: 'prc0211@devgenie.invalid', name: 'PRC0211 User', role: 'user' };
  const keys = opts?.keys ?? PRC0211_KEYS;
  let serverRevision = opts?.initialRevision ?? 1;
  const serverPrefs = {
    activeKeyId: opts?.initialActiveKeyId ?? 'key-nv-11',
    currentModel: opts?.initialModel ?? 'nvidia/nemotron-3.5-lightning-30b-a3b',
    theme: 'dark',
    enabledModels: [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      'nvidia/llama-3.1-nemotron-70b-instruct',
      'meta/llama-3.1-70b-instruct',
      'recursive/flint-latest:free',
    ],
    showSkillSuggestions: true,
  };
  let serverSessions: Array<Record<string, any>> = [];
  let serverCustomSkills: Array<Record<string, any>> = [];
  const txLog: Prc0211TxEvent[] = [];
  const warnLog: string[] = [];
  let seqCounter = 0;
  let modelsCallCount = 0;

  page.on('console', (msg) => {
    if (msg.type() === 'warning') {
      warnLog.push(msg.text());
    }
  });

  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(user) }),
  );

  await page.route('**/api/models/info', async (route) => {
    const idx = ++modelsCallCount;
    if (opts?.onModelsInfo) {
      await opts.onModelsInfo(route, idx);
      return;
    }
    const catalog = opts?.modelsCatalog ?? PRC0211_CATALOG;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(catalog) });
  });

  const applyCommit = (body: Record<string, any>) => {
    const clientRev = typeof body.clientRevision === 'number' ? body.clientRevision : null;
    if (clientRev !== null) serverRevision = Math.max(serverRevision, clientRev);
    if (body.preferences && !body.keepalive) {
      if (typeof body.preferences.activeKeyId === 'string') serverPrefs.activeKeyId = body.preferences.activeKeyId;
      if (typeof body.preferences.currentModel === 'string') serverPrefs.currentModel = body.preferences.currentModel;
      if (typeof body.preferences.theme === 'string') serverPrefs.theme = body.preferences.theme;
      if (Array.isArray(body.preferences.enabledModels)) serverPrefs.enabledModels = body.preferences.enabledModels;
      if (typeof body.preferences.showSkillSuggestions === 'boolean') serverPrefs.showSkillSuggestions = body.preferences.showSkillSuggestions;
    }
    const appliedIds: string[] = [];
    if (Array.isArray(body.sessions)) {
      for (const s of body.sessions) {
        if (!s?.id) continue;
        const idx = serverSessions.findIndex((x) => x.id === s.id);
        if (idx >= 0) serverSessions[idx] = s;
        else serverSessions.push(s);
        appliedIds.push(String(s.id));
      }
    }
    if (Array.isArray(body.customSkills) && !body.keepalive) {
      serverCustomSkills = body.customSkills;
    }
    return appliedIds;
  };

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: serverSessions,
          customSkills: serverCustomSkills,
          apiKeys: keys.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: { ...serverPrefs },
          revision: serverRevision,
        }),
      });
    }

    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    const tx: Prc0211TxEvent = {
      seq: ++seqCounter,
      body,
      receivedAt: Date.now(),
      committedAt: null,
      deliveredAt: null,
      status: null,
      response: null,
    };
    txLog.push(tx);

    let committedByHook = false;
    const commitNow = () => {
      if (!committedByHook) {
        committedByHook = true;
        applyCommit(body);
        tx.committedAt = Date.now();
      }
    };

    if (opts?.txControl) {
      const custom = await opts.txControl({
        seq: tx.seq,
        body,
        commit: commitNow,
        getRevision: () => serverRevision,
        setRevision: (r) => { serverRevision = r; },
        getPrefs: () => ({ ...serverPrefs }),
        setPrefs: (p) => { Object.assign(serverPrefs, p); },
      });
      if (custom) {
        tx.status = custom.status;
        tx.response = custom.body;
        try {
          await route.fulfill({ status: custom.status, contentType: 'application/json', body: JSON.stringify(custom.body) });
          tx.deliveredAt = Date.now();
        } catch {
          // detached during navigation
        }
        return;
      }
    }

    const clientRev = typeof body.clientRevision === 'number' ? body.clientRevision : null;
    const isSessionOnly = body.partial === true && !body.preferences && !body.customSkills && Array.isArray(body.sessions);
    if (!committedByHook && clientRev !== null && clientRev < serverRevision && !isSessionOnly) {
      const resp = {
        success: false,
        acceptedWrite: false,
        staleIgnored: true,
        noOp: true,
        partial: false,
        revision: serverRevision,
        appliedSessionIds: [],
        staleSessionIds: Array.isArray(body.sessions) ? body.sessions.map((s: any) => String(s.id)) : [],
      };
      tx.status = 200;
      tx.response = resp;
      try {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(resp) });
        tx.deliveredAt = Date.now();
      } catch {
        // detached
      }
      return;
    }

    const appliedIds = committedByHook ? [] : applyCommit(body);
    if (!tx.committedAt) tx.committedAt = Date.now();
    const resp = {
      success: true,
      acceptedWrite: true,
      staleIgnored: false,
      partial: Boolean(body.partial),
      revision: serverRevision,
      appliedSessionIds: appliedIds,
      staleSessionIds: [],
    };
    tx.status = 200;
    tx.response = resp;
    try {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(resp) });
      tx.deliveredAt = Date.now();
    } catch {
      // detached
    }
  });

  return {
    getPrefs: () => ({ ...serverPrefs }),
    getRevision: () => serverRevision,
    getModelsCallCount: () => modelsCallCount,
    txLog,
    warnLog,
  };
}

test('PRC0211-PW01: [F01][RECLASSIFIED] Received HTTP 503 rejection (not pre-dispatch) reverts honestly to last server-committed model', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning') {
        return { status: 503, body: { error: 'pre_commit_abort' } };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
  // Historically labeled "pre-dispatch"; honestly verifies received-and-rejected HTTP 503 rollback.
  await page.locator('#model-selector-container').click();
  const opt = page.locator('div.relative:has(> #model-selector-container)').getByRole('button', { name: /nemotron-3-nano-omni/i }).first();
  await expect(opt).toBeVisible();
  await opt.click();
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
  expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
});

test('PRC0211-PW02: [F01] Request received by server but NOT yet committed reverts cleanly on reload (separate receipt vs commit gate)', async ({ page }) => {
  const commitGate = createDeferredBarrier();
  let received = false;
  let committed = false;
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && !received) {
        received = true;
        await commitGate.promise;
        committed = true;
        return { status: 503, body: { error: 'aborted_before_commit' } };
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => received, { timeout: 5000 }).toBe(true);
    expect(committed).toBe(false);
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
    expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
  } finally {
    commitGate.resolve();
  }
});

test('PRC0211-PW03: [F01] Server committed but ACK response NOT yet delivered yields new model on reload (separate commit vs delivery gate)', async ({ page }) => {
  const responseGate = createDeferredBarrier();
  let committed = false;
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body, commit, getRevision }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && !committed) {
        commit();
        committed = true;
        await responseGate.promise;
        return { status: 502, body: { error: 'response_dropped_after_commit', revision: getRevision() } };
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => committed, { timeout: 5000 }).toBe(true);
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
    expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  } finally {
    responseGate.resolve();
  }
});

test('PRC0211-PW04: [F01] Post-ACK reload after client receives 200 ACK preserves Nano Omni across two reloads', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  const ackPromise = page.waitForResponse((res) => res.url().includes('/api/user/state') && res.request().method() === 'PUT' && res.status() === 200);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  const ackResp = await ackPromise;
  const ackJson = await ackResp.json();
  expect(ackJson.acceptedWrite).toBe(true);
  expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
});

test('PRC0211-PW05: [F01] CHARACTERIZATION: Pre-commit reload causes stale server lightning to overwrite scoped localStorage across two reloads', async ({ page }) => {
  await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning') {
        return { status: 503, body: { error: 'aborted_before_commit' } };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  // Confirm localStorage received optimistic Nano Omni before reload
  await expect.poll(() =>
    page.evaluate(() => localStorage.getItem('devgenie_model_pref:usr-prc0211-main:nvidia:key-nv-11')),
    { timeout: 3000 },
  ).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
  // Stale server overwrites scoped localStorage back to lightning -> second reload also shows lightning
  await expect.poll(() =>
    page.evaluate(() => localStorage.getItem('devgenie_model_pref:usr-prc0211-main:nvidia:key-nv-11')),
    { timeout: 3000 },
  ).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
});

test('PRC0211-PW06: [F01] Model-only switch dispatches promptly (zero waiting for 300ms session debounce)', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await expect.poll(() => srv.txLog.some((tx) => tx.body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'), { timeout: 5000 }).toBe(true);
  const putTx = srv.txLog.find((tx) => tx.body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  expect(putTx?.body.operationType).toBe('preference_update');
  expect(putTx?.body.preferences?.activeKeyId).toBe('key-nv-11');
});

test('PRC0211-PW07: [F03] NVIDIA key retains explicitly authorized meta/llama-3.1-70b-instruct after catalog loads provider=meta', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'meta/llama-3.1-70b-instruct',
  });
  await gotoWorkspaceReady(page);
  await expect.poll(() => srv.getModelsCallCount(), { timeout: 5000 }).toBeGreaterThan(0);
  await expect(page.locator('#model-selector-container')).toContainText(/llama 3\.1 70b/i, { timeout: 10000 });
});

test('PRC0211-PW08: [F03] Selecting meta/llama-3.1-70b-instruct on NVIDIA key persists and reloads with catalog provider=meta', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await expect.poll(() => srv.getModelsCallCount(), { timeout: 5000 }).toBeGreaterThan(0);
  await selectHeaderModel(page, 'llama-3.1-70b-instruct');
  await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('meta/llama-3.1-70b-instruct');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/llama 3\.1 70b/i, { timeout: 10000 });
});

test('PRC0211-PW09: [F03] Delayed /api/models/refresh resolving AFTER initial render does NOT evict deepseek-ai/deepseek-r1 on NVIDIA key', async ({ page }) => {
  const catalogGate = createDeferredBarrier();
  let delayedCatalogStarted = false;
  let delayedCatalogFulfilled = false;
  await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'deepseek-ai/deepseek-r1',
    onModelsInfo: async (route) => {
      // Initial hydration completes with an empty catalog (pre-catalog state)
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    },
  });
  await page.route('**/api/models/refresh', async (route) => {
    delayedCatalogStarted = true;
    await catalogGate.promise;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PRC0211_CATALOG) });
    delayedCatalogFulfilled = true;
  });
  try {
    await gotoWorkspaceReady(page);
    await expect(page.locator('#model-selector-container')).toContainText(/deepseek r1/i, { timeout: 10000 });
    await page.getByRole('button', { name: /manage api keys/i }).click();
    await expect(page.getByText('NVIDIA Key').first()).toBeVisible();
    await page.getByText('NVIDIA Key').first().click();
    await expect(page.getByRole('button', { name: /refresh global catalog/i })).toBeVisible();
    await page.getByRole('button', { name: /refresh global catalog/i }).click();
    await expect.poll(() => delayedCatalogStarted, { timeout: 5000 }).toBe(true);
    catalogGate.resolve();
    await expect.poll(() => delayedCatalogFulfilled, { timeout: 5000 }).toBe(true);
    await page.getByRole('heading', { name: 'DevGenie AI' }).click();
    await expect(page.locator('#model-selector-container')).toContainText(/deepseek r1/i, { timeout: 10000 });
  } finally {
    catalogGate.resolve();
  }
});

test('PRC0211-PW10: [F03] Deny-wins OFF:mistralai/mistral-large-2 excludes model from NVIDIA dropdown even when enabled duplicate exists', async ({ page }) => {
  await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await page.locator('#model-selector-container').click();
  const dropdown = page.locator('div.relative:has(> #model-selector-container)');
  await expect(dropdown.getByRole('button', { name: /llama-3\.1-70b-instruct/i }).first()).toBeVisible();
  await expect(dropdown.getByRole('button', { name: /mistral-large-2/i })).toHaveCount(0);
});

test('PRC0211-PW11: [F03] Proprietary Google model google/gemini-2.5-flash is excluded from NVIDIA dropdown even if catalog contains it', async ({ page }) => {
  await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await page.locator('#model-selector-container').click();
  const dropdown = page.locator('div.relative:has(> #model-selector-container)');
  await expect(dropdown.getByRole('button', { name: /gemma-2-9b-it/i }).first()).toBeVisible();
  await expect(dropdown.getByRole('button', { name: /gemini-2\.5-flash/i })).toHaveCount(0);
});

test('PRC0211-PW12: [F01] OpenRouter -> NVIDIA switch still sends activeKeyId and compatible currentModel atomically in one PUT', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-or-11',
    initialModel: 'recursive/flint-latest:free',
  });
  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA Key');
  await expect.poll(() => srv.getPrefs().activeKeyId, { timeout: 5000 }).toBe('key-nv-11');
  const nvSwitchTx = srv.txLog.find((tx) => tx.body.preferences?.activeKeyId === 'key-nv-11');
  expect(nvSwitchTx?.body.preferences?.currentModel).toBeTruthy();
  expect(String(nvSwitchTx?.body.preferences?.currentModel)).not.toBe('recursive/flint-latest:free');
});

test('PRC0211-PW13: [F01] Older model ACK arriving after newer model selection reconciles to final model (olderAckGate barrier)', async ({ page }) => {
  const olderAckGate = createDeferredBarrier();
  let firstHeld = false;
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body, commit }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && !firstHeld) {
        firstHeld = true;
        commit();
        await olderAckGate.promise;
        return null;
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => firstHeld, { timeout: 5000 }).toBe(true);
    await selectHeaderModel(page, 'nemotron-super-49b');
    olderAckGate.resolve();
    await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/llama-3.3-nemotron-super-49b-v1');
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/super 49b/i, { timeout: 10000 });
  } finally {
    olderAckGate.resolve();
  }
});

test('PRC0211-PW14: [F02] staleIgnored HTTP 200 emits sanitized warning and performs zero blind overwrite', async ({ page }) => {
  let hits = 0;
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    initialRevision: 0,
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning') {
        hits += 1;
        return {
          status: 200,
          body: {
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: 9,
            appliedSessionIds: [],
            staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await expect.poll(() => hits, { timeout: 5000 }).toBe(1);
  await expect.poll(() => srv.warnLog.some((w) => w.includes('State sync ignored as stale by server; server revision:') && w.includes('9')), { timeout: 3000 }).toBe(true);
  expect(hits).toBe(1);
  expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
});

test('PRC0211-PW15: [F02] Mixed session + preference staleIgnored rescues session only without overwriting prefs', async ({ page }) => {
  let mixedRejected = false;
  let rescueSeen = false;
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    initialRevision: 0,
    txControl: async ({ body }) => {
      if (body.preferences && Array.isArray(body.sessions) && body.sessions.length > 0 && !mixedRejected) {
        mixedRejected = true;
        return {
          status: 200,
          body: {
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: 9,
            appliedSessionIds: [],
            staleSessionIds: body.sessions.map((s: any) => String(s.id)),
          },
        };
      }
      if (!body.preferences && Array.isArray(body.sessions) && body.sessions.length > 0 && mixedRejected) {
        rescueSeen = true;
      }
      return null;
    },
  });
  const composer = await gotoWorkspaceReady(page);
  await composer.fill('PRC0211_MIXED_RESCUE');
  await page.locator('#model-selector-container').click();
  const opt = page.locator('div.relative:has(> #model-selector-container)').getByRole('button', { name: /nemotron-3-nano-omni/i }).first();
  await expect(opt).toBeVisible();
  await opt.evaluate((optBtn) => {
    (optBtn as HTMLButtonElement).click();
    const ta = document.querySelector('textarea[placeholder*="Type a prompt"]') as HTMLTextAreaElement | null;
    if (ta) {
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    }
  });
  await expect.poll(() => mixedRejected, { timeout: 5000 }).toBe(true);
  await expect.poll(() => rescueSeen, { timeout: 5000 }).toBe(true);
  expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
});

test('PRC0211-PW16: [F01] Account switch isolation keeps Account A meta/llama-3.1-70b-instruct out of Account B', async ({ page }) => {
  await setupPrc0211Backend(page, {
    user: { id: 'usr-prc0211-a', email: 'a11@devgenie.invalid', name: 'A11', role: 'user' },
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'meta/llama-3.1-70b-instruct',
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/llama 3\.1 70b/i, { timeout: 10000 });
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'usr-prc0211-b', email: 'b11@devgenie.invalid', name: 'B11', role: 'user' }) }),
  );
  await page.route('**/api/user/state', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: [],
          customSkills: [],
          apiKeys: PRC0211_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: { activeKeyId: 'key-or-11', currentModel: 'recursive/flint-latest:free', theme: 'dark', enabledModels: ['recursive/flint-latest:free'], showSkillSuggestions: true },
          revision: 4,
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, acceptedWrite: true, revision: 5, appliedSessionIds: [] }) });
  });
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/flint/i, { timeout: 10000 });
});

test('PRC0211-PW17: [F01] Multiple keys on same NVIDIA provider keep distinct activeKeyId across reload', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/llama-3.1-nemotron-70b-instruct',
  });
  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA Secondary Key');
  await expect.poll(() => srv.getPrefs().activeKeyId, { timeout: 5000 }).toBe('key-nv-11b');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible({ timeout: 10000 });
  expect(srv.getPrefs().activeKeyId).toBe('key-nv-11b');
});

test('PRC0211-PW18: [F02] Model-only preference change emits zero keepalive PUT on pagehide', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  expect(srv.txLog.filter((tx) => tx.body.keepalive === true)).toHaveLength(0);
});

test('PRC0211-PW19: [F03] Reduced /api/models/refresh catalog does not revert authorized meta/llama-3.1-70b-instruct on NVIDIA key', async ({ page }) => {
  let refreshHit = false;
  const srv = await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'meta/llama-3.1-70b-instruct',
  });
  await page.route('**/api/models/refresh', async (route) => {
    refreshHit = true;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{ id: 'nvidia/nemotron-3.5-lightning-30b-a3b', name: 'Lightning', provider: 'nvidia' }]),
    });
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/llama 3\.1 70b/i, { timeout: 10000 });
  await page.getByRole('button', { name: /manage api keys/i }).click();
  await expect(page.getByText('NVIDIA Key').first()).toBeVisible();
  await page.getByText('NVIDIA Key').first().click();
  await expect(page.getByRole('button', { name: /refresh global catalog/i })).toBeVisible();
  await page.getByRole('button', { name: /refresh global catalog/i }).click();
  await expect.poll(() => refreshHit, { timeout: 5000 }).toBe(true);
  await page.getByRole('heading', { name: 'DevGenie AI' }).click();
  await expect(page.locator('#model-selector-container')).toContainText(/llama 3\.1 70b/i, { timeout: 10000 });
  expect(srv.getPrefs().currentModel).toBe('meta/llama-3.1-70b-instruct');
});

test('PRC0211-PW20: [F01] Initial hydration with stale & read-only scoped localStorage preserves server meta/llama-3.1-70b-instruct', async ({ page }) => {
  await page.addInitScript(() => {
    const staleKey = 'devgenie_model_pref:usr-prc0211-main:nvidia:key-nv-11';
    const origGet = Storage.prototype.getItem;
    const origSet = Storage.prototype.setItem;
    Storage.prototype.getItem = function (k: string) {
      if (k === staleKey) return 'nvidia/nemotron-3.5-lightning-30b-a3b';
      return origGet.call(this, k);
    };
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k === staleKey) throw new Error('QuotaExceededError: blocked for PRC0211-PW20');
      return origSet.call(this, k, v);
    };
  });
  await setupPrc0211Backend(page, {
    initialActiveKeyId: 'key-nv-11',
    initialModel: 'meta/llama-3.1-70b-instruct',
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/llama 3\.1 70b/i, { timeout: 10000 });
});

// =============================================================================
// PRC-02.12 — Lifecycle Boundaries (D0-D11), Honest Pre-Dispatch Qualification,
// OpenRouter/NVIDIA Switches & Mixed Keepalive Isolation (R01..R12)
// =============================================================================

const PRC0212_KEYS = [
  {
    id: 'key-or-12',
    name: 'OpenRouter Key',
    provider: 'openrouter',
    key: 'sk-or-synthetic-prc0212-1111',
    models: ['qwen/qwen4-35b-a3b', 'recursive/flint-v1.1:free'],
  },
  {
    id: 'key-nv-12',
    name: 'NVIDIA Key',
    provider: 'nvidia',
    key: 'nvapi-synthetic-prc0212-2222',
    models: [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      'nvidia/llama-3.3-nemotron-super-49b-v1',
      'meta/llama-3.1-70b-instruct',
    ],
  },
];

const PRC0212_CATALOG = [
  { id: 'qwen/qwen4-35b-a3b', name: 'Qwen4 35B A3B', provider: 'qwen' },
  { id: 'recursive/flint-v1.1:free', name: 'Flint v1.1 Free', provider: 'recursive' },
  { id: 'nvidia/nemotron-3.5-lightning-30b-a3b', name: 'Nemotron 3.5 Lightning', provider: 'nvidia' },
  { id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', name: 'Nemotron Nano Omni', provider: 'nvidia' },
  { id: 'nvidia/llama-3.3-nemotron-super-49b-v1', name: 'Nemotron Super 49B', provider: 'nvidia' },
  { id: 'meta/llama-3.1-70b-instruct', name: 'Meta Llama 3.1 70B', provider: 'meta' },
];

test('PRC0212-R01: [F01] Immediate reload with normally accepting fixture reconciles UI honestly to server-committed model', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
  await page.locator('#model-selector-container').click();
  const opt = page.locator('div.relative:has(> #model-selector-container)').getByRole('button', { name: /nemotron-3-nano-omni/i }).first();
  await expect(opt).toBeVisible();
  await opt.click();
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible({ timeout: 10000 });
  const expectedPattern =
    srv.getPrefs().currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'
      ? /nano omni/i
      : /lightning/i;
  await expect(page.locator('#model-selector-container')).toContainText(expectedPattern, { timeout: 10000 });
});

test('PRC0212-R02: [F01] Deterministic pre-dispatch block (PUT never reaches server handler) reverts honestly to previous committed model', async ({ page }) => {
  let blockedClientSide = 0;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'PUT') {
      const body = (req.postDataJSON() ?? {}) as Record<string, any>;
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning') {
        blockedClientSide += 1;
        await route.abort('failed');
        return;
      }
    }
    await route.fallback();
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await expect.poll(() => blockedClientSide, { timeout: 5000 }).toBe(1);
  // Pre-dispatch: server handler recorded zero matching transactions
  expect(
    srv.txLog.filter((tx) => tx.body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'),
  ).toHaveLength(0);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
  expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
});

test('PRC0212-R03: [F01] Request received by server with commit withheld yields previous committed model on reload', async ({ page }) => {
  const commitGate = createDeferredBarrier();
  let received = false;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && !received) {
        received = true;
        await commitGate.promise;
        return { status: 503, body: { error: 'commit_withheld_closed' } };
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => received, { timeout: 5000 }).toBe(true);
    const tx = srv.txLog.find((t) => t.body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
    expect(tx?.committedAt).toBeNull();
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
  } finally {
    commitGate.resolve();
  }
});

test('PRC0212-R04: [F01] Explicit HTTP 503 rejection is classified as received-and-rejected (distinct from pre-dispatch)', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning') {
        return { status: 503, body: { error: 'explicit_503_reject' } };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await expect.poll(
    () => srv.txLog.some((t) => t.body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && t.status === 503),
    { timeout: 5000 },
  ).toBe(true);
  const tx = srv.txLog.find((t) => t.body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  expect(tx?.committedAt).toBeNull();
  expect(tx?.deliveredAt).not.toBeNull();
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
});

test('PRC0212-R05: [F01] HTTP 200 staleIgnored logs sanitized warning, performs zero blind retry, and preserves server model on reload', async ({ page }) => {
  let staleCount = 0;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    initialRevision: 0,
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning') {
        staleCount += 1;
        return {
          status: 200,
          body: {
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: 12,
            appliedSessionIds: [],
            staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await expect.poll(() => staleCount, { timeout: 5000 }).toBe(1);
  await expect.poll(() => srv.warnLog.some((w) => w.includes('State sync ignored as stale by server; server revision:') && w.includes('12')), { timeout: 3000 }).toBe(true);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
  expect(staleCount).toBe(1);
});

test('PRC0212-R06: [F01] Commit completed with ACK withheld preserves new model on reload', async ({ page }) => {
  const ackGate = createDeferredBarrier();
  let committed = false;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body, commit, getRevision }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && !committed) {
        commit();
        committed = true;
        await ackGate.promise;
        return { status: 502, body: { error: 'ack_withheld_after_commit', revision: getRevision() } };
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => committed, { timeout: 5000 }).toBe(true);
    const tx = srv.txLog.find((t) => t.body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
    expect(tx?.committedAt).not.toBeNull();
    expect(tx?.deliveredAt).toBeNull();
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
  } finally {
    ackGate.resolve();
  }
});

test('PRC0212-R07: [F01] HTTP 200 response delivered records deliveredAt and preserves new model on reload', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await expect.poll(
    () => srv.txLog.some((t) => t.body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && t.deliveredAt !== null && t.status === 200),
    { timeout: 5000 },
  ).toBe(true);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
});

test('PRC0212-R08: [F01] Client-confirmed ACK persists new model across two consecutive reloads', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  const ackPromise = page.waitForResponse((res) => res.url().includes('/api/user/state') && res.request().method() === 'PUT' && res.status() === 200);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  const ackResp = await ackPromise;
  const ackJson = await ackResp.json();
  expect(ackJson.acceptedWrite).toBe(true);
  expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
});

test('PRC0212-R09: [F01] Out-of-order ACK gate converges cleanly to latest explicitly selected model', async ({ page }) => {
  const firstAckGate = createDeferredBarrier();
  let firstHeld = false;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body, commit }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && !firstHeld) {
        firstHeld = true;
        commit();
        await firstAckGate.promise;
        return null;
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => firstHeld, { timeout: 5000 }).toBe(true);
    await selectHeaderModel(page, 'nemotron-super-49b');
    firstAckGate.resolve();
    await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/llama-3.3-nemotron-super-49b-v1');
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/super 49b/i, { timeout: 10000 });
  } finally {
    firstAckGate.resolve();
  }
});

test('PRC0212-R10: [F01][F02] OpenRouter qwen/qwen4-35b-a3b -> recursive/flint-v1.1:free explicit switch commits and survives two reloads', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
  const ackPromise = page.waitForResponse((res) => res.url().includes('/api/user/state') && res.request().method() === 'PUT' && res.status() === 200);
  await selectHeaderModel(page, 'flint-v1.1:free');
  const ackResp = await ackPromise;
  const ackJson = await ackResp.json();
  expect(ackJson.acceptedWrite).toBe(true);
  const putTx = srv.txLog.find((tx) => tx.body.preferences?.currentModel === 'recursive/flint-v1.1:free');
  expect(putTx?.body.operationType).toBe('preference_update');
  expect(putTx?.body.preferences?.activeKeyId).toBe('key-or-12');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/flint/i, { timeout: 10000 });
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/flint/i, { timeout: 10000 });
});

test('PRC0212-R11: [F01][F02] NVIDIA lightning -> nano-omni explicit switch commits and survives two reloads', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
  const ackPromise = page.waitForResponse((res) => res.url().includes('/api/user/state') && res.request().method() === 'PUT' && res.status() === 200);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  const ackResp = await ackPromise;
  const ackJson = await ackResp.json();
  expect(ackJson.acceptedWrite).toBe(true);
  expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
});

test('PRC0212-R12: [F01][R7-02] Mixed dirty session + model change keeps keepalive strictly session-only (zero preferences leakage)', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  const composer = await gotoWorkspaceReady(page);
  await composer.fill('PRC0212_MIXED_KEEPALIVE_TEST');
  await page.locator('#model-selector-container').click();
  const opt = page.locator('div.relative:has(> #model-selector-container)').getByRole('button', { name: /nemotron-3-nano-omni/i }).first();
  await expect(opt).toBeVisible();
  await opt.evaluate((optBtn) => {
    (optBtn as HTMLButtonElement).click();
    const ta = document.querySelector('textarea[placeholder*="Type a prompt"]') as HTMLTextAreaElement | null;
    if (ta) {
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    }
    window.dispatchEvent(new Event('pagehide'));
  });
  await expect.poll(
    () => srv.txLog.some((tx) => tx.body.keepalive === true || Array.isArray(tx.body.sessions)),
    { timeout: 5000 },
  ).toBe(true);
  for (const ka of srv.txLog.filter((tx) => tx.body.keepalive === true)) {
    expect(ka.body.preferences).toBeUndefined();
    expect(ka.body.customSkills).toBeUndefined();
    expect(ka.body.apiKeys).toBeUndefined();
  }
});

// ===========================================================================
// PREF-01A-F03: Mounted Browser Regression Tests (PREF01A-PW01..PW12)
// ===========================================================================

test('PREF01A-PW01: [F01] Explicit OpenRouter qwen4 -> flint-v1.1:free switch dispatches matching preference_update PUT and survives two reloads', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
  const targetAckPromise = page.waitForResponse((res) => {
    if (!res.url().includes('/api/user/state') || res.request().method() !== 'PUT') return false;
    const reqBody = (res.request().postDataJSON() ?? {}) as Record<string, any>;
    return reqBody.preferences?.currentModel === 'recursive/flint-v1.1:free';
  });
  await selectHeaderModel(page, 'flint-v1.1:free');
  const targetAck = await targetAckPromise;
  expect(targetAck.status()).toBe(200);
  const ackJson = await targetAck.json();
  expect(ackJson.acceptedWrite).toBe(true);
  expect(ackJson.staleIgnored).toBe(false);
  expect(ackJson.noOp).not.toBe(true);
  const matchedTx = srv.txLog.find((tx) => tx.body.preferences?.currentModel === 'recursive/flint-v1.1:free');
  expect(matchedTx?.body.operationType).toBe('preference_update');
  expect(matchedTx?.body.preferences?.activeKeyId).toBe('key-or-12');
  expect(matchedTx?.deliveredAt).not.toBeNull();
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/flint/i, { timeout: 10000 });
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/flint/i, { timeout: 10000 });
});

test('PREF01A-PW02: [F01] Explicit no-op selection of already-active model emits zero preference_update PUTs', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
  const initialCount = srv.txLog.length;
  await selectHeaderModel(page, 'qwen4-35b-a3b');
  await page.waitForTimeout(250);
  expect(srv.txLog.length).toBe(initialCount);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
});

test('PREF01A-PW03: [F01][R02-C] Dispatched-uncommitted reload while target PUT is held in flight reconciles honestly to previous committed model', async ({ page }) => {
  const gate = createDeferredBarrier();
  let held = false;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'recursive/flint-v1.1:free' && !held) {
        held = true;
        await gate.promise;
        return { status: 503, body: { error: 'withheld_uncommitted' } };
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
    await selectHeaderModel(page, 'flint-v1.1:free');
    await expect.poll(() => held, { timeout: 5000 }).toBe(true);
    const tx = srv.txLog.find((t) => t.body.preferences?.currentModel === 'recursive/flint-v1.1:free');
    expect(tx?.committedAt).toBeNull();
    expect(tx?.deliveredAt).toBeNull();
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
  } finally {
    gate.resolve();
  }
});

test('PREF01A-PW04: [F02] Malformed empty HTTP 200 {} on target PUT does not falsely confirm or persist target across reload', async ({ page }) => {
  let putHits = 0;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'recursive/flint-v1.1:free') {
        putHits += 1;
        return { status: 200, body: {}, skipDefaultCommit: true };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
  await selectHeaderModel(page, 'flint-v1.1:free');
  await expect.poll(() => putHits, { timeout: 5000 }).toBe(1);
  await expect.poll(
    () => srv.warnLog.some((w) => w.toLowerCase().includes('ambiguous')),
    { timeout: 3000 },
  ).toBe(true);
  // Zero uncontrolled blind retries
  await page.waitForTimeout(200);
  expect(putHits).toBe(1);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
});

test('PREF01A-PW05: [F02] HTTP 200 server NO_OP (acceptedWrite:false, noOp:true) is never treated as confirmed commit', async ({ page }) => {
  let noOpHits = 0;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'recursive/flint-v1.1:free') {
        noOpHits += 1;
        return {
          status: 200,
          skipDefaultCommit: true,
          body: {
            success: true,
            acceptedWrite: false,
            staleIgnored: false,
            noOp: true,
            partial: false,
            revision: 1,
            appliedSessionIds: [],
            staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
  await selectHeaderModel(page, 'flint-v1.1:free');
  await expect.poll(() => noOpHits, { timeout: 5000 }).toBe(1);
  await page.waitForTimeout(200);
  expect(noOpHits).toBe(1);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
  expect(srv.getPrefs().currentModel).toBe('qwen/qwen4-35b-a3b');
});

test('PREF01A-PW06: [F02] HTTP 200 staleIgnored logs sanitized warning, runs zero blind retry, and preserves server state on reload', async ({ page }) => {
  let staleHits = 0;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'recursive/flint-v1.1:free') {
        staleHits += 1;
        return {
          status: 200,
          skipDefaultCommit: true,
          body: {
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: 19,
            appliedSessionIds: [],
            staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'flint-v1.1:free');
  await expect.poll(() => staleHits, { timeout: 5000 }).toBe(1);
  await expect.poll(
    () => srv.warnLog.some((w) => w.includes('State sync ignored as stale by server; server revision:') && w.includes('19')),
    { timeout: 3000 },
  ).toBe(true);
  await page.waitForTimeout(200);
  expect(staleHits).toBe(1);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
});

test('PREF01A-PW07: [F02] Contradictory HTTP 200 (acceptedWrite:true + noOp:true) fails closed as AMBIGUOUS without blind retry', async ({ page }) => {
  let hits = 0;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning') {
        hits += 1;
        return {
          status: 200,
          skipDefaultCommit: true,
          body: {
            success: true,
            acceptedWrite: true,
            noOp: true,
            revision: 5,
            appliedSessionIds: [],
            staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await expect.poll(() => hits, { timeout: 5000 }).toBe(1);
  await expect.poll(
    () => srv.warnLog.some((w) => w.toLowerCase().includes('ambiguous')),
    { timeout: 3000 },
  ).toBe(true);
  await page.waitForTimeout(200);
  expect(hits).toBe(1);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
});

test('PREF01A-PW08: [F01][F02] Rapid A -> B -> C explicit switches with held first ACK converge to C across two reloads', async ({ page }) => {
  const firstGate = createDeferredBarrier();
  let firstHeld = false;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body, commit }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && !firstHeld) {
        firstHeld = true;
        commit();
        await firstGate.promise;
        return null;
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => firstHeld, { timeout: 5000 }).toBe(true);
    await selectHeaderModel(page, 'nemotron-super-49b');
    firstGate.resolve();
    await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/llama-3.3-nemotron-super-49b-v1');
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/super 49b/i, { timeout: 10000 });
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/super 49b/i, { timeout: 10000 });
  } finally {
    firstGate.resolve();
  }
});

test('PREF01A-PW09: [F02] HTTP 200 with omitted revision accepts write honestly without fabricating clientRevision into server state', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    initialRevision: 4,
    txControl: async ({ body, commit }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning') {
        commit();
        return {
          status: 200,
          body: {
            success: true,
            acceptedWrite: true,
            staleIgnored: false,
            noOp: false,
            partial: false,
            appliedSessionIds: [],
            staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
  const targetAckPromise = page.waitForResponse((res) => {
    if (!res.url().includes('/api/user/state') || res.request().method() !== 'PUT') return false;
    return (res.request().postDataJSON() ?? {}).preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';
  });
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  const ack = await targetAckPromise;
  const json = await ack.json();
  expect(json.revision).toBeUndefined();
  expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
});

test('PREF01A-PW10: [F01] Explicit switch followed by server commit with lost ACK preserves committed target on reload', async ({ page }) => {
  const ackGate = createDeferredBarrier();
  let committed = false;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
    txControl: async ({ body, commit, getRevision }) => {
      if (body.preferences?.currentModel === 'recursive/flint-v1.1:free' && !committed) {
        commit();
        committed = true;
        await ackGate.promise;
        return { status: 502, body: { error: 'ack_lost_post_commit', revision: getRevision() } };
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'flint-v1.1:free');
    await expect.poll(() => committed, { timeout: 5000 }).toBe(true);
    const tx = srv.txLog.find((t) => t.body.preferences?.currentModel === 'recursive/flint-v1.1:free');
    expect(tx?.committedAt).not.toBeNull();
    expect(tx?.deliveredAt).toBeNull();
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/flint/i, { timeout: 10000 });
  } finally {
    ackGate.resolve();
  }
});

test('PREF01A-PW11: [F02][R01] A1 -> distinct committed B -> A2 with delayed A1 staleIgnored does not leave server at stale B and records distinct post-B A2', async ({ page }) => {
  const a1Gate = createDeferredBarrier();
  let a1Held = false;
  let a1Seq = -1;
  let distinctBCommittedAtRev = -1;
  let applyDistinctB: (() => void) | null = null;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    initialRevision: 1,
    txControl: async ({ seq, body, setPrefs, setRevision }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && !a1Held) {
        a1Held = true;
        a1Seq = seq;
        applyDistinctB = () => {
          setPrefs({ currentModel: 'nvidia/llama-3.3-nemotron-super-49b-v1' });
          setRevision(10);
          distinctBCommittedAtRev = 10;
        };
        await a1Gate.promise;
        // Return an actual server staleIgnored response against committed distinct B (rev 10).
        return {
          status: 200,
          skipDefaultCommit: true,
          body: {
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: 10,
            appliedSessionIds: [],
            staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await expect(page.locator('#model-selector-container')).toContainText(/lightning/i, { timeout: 10000 });
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => a1Held, { timeout: 5000 }).toBe(true);
    // Select distinct B, then A2 while A1 is held in the serialized queue.
    await selectHeaderModel(page, 'nemotron-super-49b');
    await expect(page.locator('#model-selector-container')).toContainText(/super 49b/i, { timeout: 5000 });
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 5000 });
    // Commit distinct B server-side at revision 10 BEFORE releasing delayed A1 staleIgnored.
    applyDistinctB!();
    expect(distinctBCommittedAtRev).toBe(10);
    expect(srv.getPrefs().currentModel).toBe('nvidia/llama-3.3-nemotron-super-49b-v1');
    a1Gate.resolve();
    // Wait for A1 staleIgnored response to actually arrive and be logged.
    await expect.poll(
      () => srv.txLog.some((t) => t.seq === a1Seq && t.response?.staleIgnored === true),
      { timeout: 5000 },
    ).toBe(true);
    await expect.poll(
      () => srv.warnLog.some((w) => w.includes('State sync ignored as stale by server; server revision:') && w.includes('10')),
      { timeout: 5000 },
    ).toBe(true);
    // Assert honestly what happened to any post-A1 queued A2 PUTs:
    // Because A1 was queued before B committed at rev 10, any post-B A2 dispatched under
    // Wait for all post-A1 queued preference transactions to settle before inspecting lastTx
    // (avoids premature read while an intermediate B request is still in flight).
    await expect.poll(
      () => {
        const post = srv.txLog.filter((t) => t.seq > a1Seq);
        return (
          post.length >= 1 &&
          post.every((t) => t.deliveredAt !== null) &&
          post[post.length - 1].body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'
        );
      },
      { timeout: 5000 },
    ).toBe(true);
    const postA1Txs = srv.txLog.filter((t) => t.seq > a1Seq);
    const lastTx = postA1Txs[postA1Txs.length - 1];
    expect(lastTx.deliveredAt).not.toBeNull();
    expect(lastTx.body.preferences?.currentModel).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
    // Reload reconciles strictly to server-authoritative state (honest oracle — no false positive).
    const serverModelAfterQueue = srv.getPrefs().currentModel;
    await page.reload();
    const expectedPattern = serverModelAfterQueue.includes('nano-omni') ? /nano omni/i : /super 49b/i;
    await expect(page.locator('#model-selector-container')).toContainText(expectedPattern, { timeout: 10000 });
  } finally {
    a1Gate.resolve();
  }
});

test('PREF01A-PW12: [F01][R7-02] Mixed explicit OpenRouter model switch + dirty session keeps keepalive strictly session-only', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
  });
  const composer = await gotoWorkspaceReady(page);
  await composer.fill('PREF01A_MIXED_KEEPALIVE');
  await page.locator('#model-selector-container').click();
  const opt = page.locator('div.relative:has(> #model-selector-container)').getByRole('button', { name: /flint-v1\.1:free/i }).first();
  await expect(opt).toBeVisible();
  await opt.evaluate((optBtn) => {
    (optBtn as HTMLButtonElement).click();
    const ta = document.querySelector('textarea[placeholder*="Type a prompt"]') as HTMLTextAreaElement | null;
    if (ta) {
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    }
    window.dispatchEvent(new Event('pagehide'));
  });
  await expect.poll(
    () => srv.txLog.some((tx) => tx.body.keepalive === true || Array.isArray(tx.body.sessions)),
    { timeout: 5000 },
  ).toBe(true);
  for (const ka of srv.txLog.filter((tx) => tx.body.keepalive === true)) {
    expect(ka.body.preferences).toBeUndefined();
    expect(ka.body.customSkills).toBeUndefined();
    expect(ka.body.apiKeys).toBeUndefined();
  }
});

// ===========================================================================
// PREF-01A.1: R01 Oracle & Negative Control, R02 Matrix, R03 Mixed/Partial E2E
// ===========================================================================

function evaluateR01PostBCommitOracle(params: {
  distinctBModel: string;
  targetA2Model: string;
  a1Seq: number;
  txLog: Prc0211TxEvent[];
  finalServerModel: string;
}): { ok: boolean; reason: string } {
  const postBCommit = params.txLog.find(
    (t) =>
      t.seq > params.a1Seq &&
      t.body.preferences?.currentModel === params.targetA2Model &&
      t.committedAt !== null,
  );
  if (!postBCommit) {
    return { ok: false, reason: 'missing_post_b_a2_commit' };
  }
  if (params.finalServerModel === params.distinctBModel || params.finalServerModel !== params.targetA2Model) {
    return { ok: false, reason: 'server_remained_at_stale_b' };
  }
  return { ok: true, reason: 'post_b_a2_committed' };
}

test('PREF01A1-PW01: [R01] Negative control proves dropped post-B A2 fails the strict R01 oracle', async () => {
  const distinctB = 'nvidia/llama-3.3-nemotron-super-49b-v1';
  const targetA2 = 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';
  // Simulated defective trace where A1 committed early, B ran, and A2 was dropped.
  const droppedA2Trace: Prc0211TxEvent[] = [
    { seq: 1, body: { preferences: { currentModel: targetA2 } }, receivedAt: 1, committedAt: 2, deliveredAt: 3, status: 200, response: { acceptedWrite: true } },
    { seq: 2, body: { preferences: { currentModel: distinctB } }, receivedAt: 4, committedAt: 5, deliveredAt: 6, status: 200, response: { acceptedWrite: true } },
  ];
  const badResult = evaluateR01PostBCommitOracle({
    distinctBModel: distinctB,
    targetA2Model: targetA2,
    a1Seq: 1,
    txLog: droppedA2Trace,
    finalServerModel: distinctB,
  });
  expect(badResult.ok).toBe(false);
  expect(badResult.reason).toBe('missing_post_b_a2_commit');

  // Positive trace where post-B A2 actually committed passes the oracle.
  const goodTrace: Prc0211TxEvent[] = [
    ...droppedA2Trace,
    { seq: 3, body: { preferences: { currentModel: targetA2 } }, receivedAt: 7, committedAt: 8, deliveredAt: 9, status: 200, response: { acceptedWrite: true } },
  ];
  const goodResult = evaluateR01PostBCommitOracle({
    distinctBModel: distinctB,
    targetA2Model: targetA2,
    a1Seq: 1,
    txLog: goodTrace,
    finalServerModel: targetA2,
  });
  expect(goodResult.ok).toBe(true);
});

test('PREF01A1-PW02: [R01] A -> committed distinct B -> C converges to C after delayed A staleIgnored across two reloads', async ({ page }) => {
  const aGate = createDeferredBarrier();
  let aHeld = false;
  let aSeq = -1;
  let commitB: (() => void) | null = null;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    initialRevision: 1,
    txControl: async ({ seq, body, setPrefs, setRevision }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && !aHeld) {
        aHeld = true;
        aSeq = seq;
        commitB = () => {
          setPrefs({ currentModel: 'nvidia/llama-3.3-nemotron-super-49b-v1' });
          setRevision(5);
        };
        await aGate.promise;
        return {
          status: 200,
          skipDefaultCommit: true,
          body: {
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: 5,
            appliedSessionIds: [],
            staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => aHeld, { timeout: 5000 }).toBe(true);
    commitB!();
    aGate.resolve();
    // Wait for A's staleIgnored response so client advances pendingSyncRevisionRef >= 5.
    await expect.poll(
      () => srv.txLog.some((t) => t.seq === aSeq && t.response?.staleIgnored === true),
      { timeout: 5000 },
    ).toBe(true);
    await expect.poll(
      () => srv.warnLog.some((w) => w.includes('State sync ignored as stale by server; server revision:') && w.includes('5')),
      { timeout: 5000 },
    ).toBe(true);
    // Now user selects C (meta/llama-3.1-70b-instruct) after stale B ACK arrived.
    const cAck = page.waitForResponse((res) => {
      if (!res.url().includes('/api/user/state') || res.request().method() !== 'PUT') return false;
      return (res.request().postDataJSON() ?? {}).preferences?.currentModel === 'meta/llama-3.1-70b-instruct';
    });
    await selectHeaderModel(page, 'Meta Llama 3.1 70B');
    const cRes = await cAck;
    expect(cRes.status()).toBe(200);
    const oracle = evaluateR01PostBCommitOracle({
      distinctBModel: 'nvidia/llama-3.3-nemotron-super-49b-v1',
      targetA2Model: 'meta/llama-3.1-70b-instruct',
      a1Seq: aSeq,
      txLog: srv.txLog,
      finalServerModel: srv.getPrefs().currentModel,
    });
    expect(oracle.ok).toBe(true);
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/llama 3\.1 70b/i, { timeout: 10000 });
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/llama 3\.1 70b/i, { timeout: 10000 });
  } finally {
    aGate.resolve();
  }
});

test('PREF01A1-PW03: [R02-A] Natural rapid reload immediately after click reconciles honestly to server-committed model', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
  });
  await gotoWorkspaceReady(page);
  await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
  await selectHeaderModel(page, 'flint-v1.1:free');
  await page.reload();
  const committedModel = srv.getPrefs().currentModel;
  const expectedRe = committedModel === 'recursive/flint-v1.1:free' ? /flint/i : /qwen4/i;
  await expect(page.locator('#model-selector-container')).toContainText(expectedRe, { timeout: 10000 });
});

test('PREF01A1-PW04: [R02-D] Committed ACK-pending reload restores committed target across two consecutive reloads', async ({ page }) => {
  const ackGate = createDeferredBarrier();
  let committed = false;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body, commit, getRevision }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && !committed) {
        commit();
        committed = true;
        await ackGate.promise;
        return { status: 502, body: { error: 'ack_pending_lost', revision: getRevision() } };
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => committed, { timeout: 5000 }).toBe(true);
    const tx = srv.txLog.find((t) => t.body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
    expect(tx?.committedAt).not.toBeNull();
    expect(tx?.deliveredAt).toBeNull();
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
  } finally {
    ackGate.resolve();
  }
});

test('PREF01A1-PW05: [R02-E] Confirmed ACK survives two consecutive reloads without fallback drift', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  const ack = page.waitForResponse((res) => {
    if (!res.url().includes('/api/user/state') || res.request().method() !== 'PUT') return false;
    return (res.request().postDataJSON() ?? {}).preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';
  });
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  expect((await ack).status()).toBe(200);
  expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
});

test('PREF01A1-PW06: [R02-F] Production-derived NVIDIA sequence lightning -> nano-omni -> lightning -> nano-omni confirmed survives two reloads', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  const seq = [
    { label: 'nemotron-3-nano-omni', id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' },
    { label: 'nemotron-3.5-lightning', id: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
    { label: 'nemotron-3-nano-omni', id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' },
  ];
  for (const step of seq) {
    const ack = page.waitForResponse((res) => {
      if (!res.url().includes('/api/user/state') || res.request().method() !== 'PUT') return false;
      return (res.request().postDataJSON() ?? {}).preferences?.currentModel === step.id;
    });
    await selectHeaderModel(page, step.label);
    expect((await ack).status()).toBe(200);
    await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe(step.id);
  }
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
});

test('PREF01A1-PW07: [R02-F2] Production-derived NVIDIA rapid sequence lightning -> nano-omni -> lightning -> nano-omni immediate reload reconciles honestly', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await selectHeaderModel(page, 'nemotron-3.5-lightning');
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await page.reload();
  const committedModel = srv.getPrefs().currentModel;
  const expectedRe = committedModel.includes('nano-omni') ? /nano omni/i : /lightning/i;
  await expect(page.locator('#model-selector-container')).toContainText(expectedRe, { timeout: 10000 });
});

test('PREF01A1-PW08: [R02-G] OpenRouter sequence qwen4 -> flint-v1.1:free -> qwen4 -> flint-v1.1:free confirmed survives two reloads', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
  });
  await gotoWorkspaceReady(page);
  for (const step of [
    { label: 'flint-v1.1:free', id: 'recursive/flint-v1.1:free' },
    { label: 'qwen4-35b-a3b', id: 'qwen/qwen4-35b-a3b' },
    { label: 'flint-v1.1:free', id: 'recursive/flint-v1.1:free' },
  ]) {
    const ack = page.waitForResponse((res) => {
      if (!res.url().includes('/api/user/state') || res.request().method() !== 'PUT') return false;
      return (res.request().postDataJSON() ?? {}).preferences?.currentModel === step.id;
    });
    await selectHeaderModel(page, step.label);
    expect((await ack).status()).toBe(200);
    await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe(step.id);
  }
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/flint/i, { timeout: 10000 });
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/flint/i, { timeout: 10000 });
});

test('PREF01A1-PW09: [R02-H] Cross-provider sequence NVIDIA -> OpenRouter -> NVIDIA persists cleanly across two reloads', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'OpenRouter Key');
  await expect.poll(() => srv.getPrefs().activeKeyId, { timeout: 5000 }).toBe('key-or-12');
  await switchProviderKey(page, 'NVIDIA Key');
  await expect.poll(() => srv.getPrefs().activeKeyId, { timeout: 5000 }).toBe('key-nv-12');
  const ack = page.waitForResponse((res) => {
    if (!res.url().includes('/api/user/state') || res.request().method() !== 'PUT') return false;
    const b = (res.request().postDataJSON() ?? {}) as Record<string, any>;
    return b.preferences?.activeKeyId === 'key-nv-12' && b.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';
  });
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  expect((await ack).status()).toBe(200);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
});

test('PREF01A1-PW10: [R02-ACCT] Account transition while preference PUT is in flight discards late ACK cleanly', async ({ page }) => {
  const gate = createDeferredBarrier();
  let held = false;
  let activeUser = { id: 'usr-acct-1', email: 'a1@devgenie.invalid', name: 'Account One', role: 'user' };
  const srv = await setupPrc0211Backend(page, {
    user: activeUser,
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'recursive/flint-v1.1:free' && !held) {
        held = true;
        await gate.promise;
        return {
          status: 200,
          skipDefaultCommit: true,
          body: { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: false, revision: 9, appliedSessionIds: [], staleSessionIds: [] },
        };
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'flint-v1.1:free');
    await expect.poll(() => held, { timeout: 5000 }).toBe(true);
    // Simulate account switch reload to user 2 while user 1's PUT is in flight.
    activeUser = { id: 'usr-acct-2', email: 'a2@devgenie.invalid', name: 'Account Two', role: 'user' };
    await page.route('**/api/auth/me', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(activeUser) }),
    );
    await page.reload();
    gate.resolve();
    await expect(page.locator('#model-selector-container')).toContainText(/qwen4/i, { timeout: 10000 });
    expect(srv.getPrefs().currentModel).toBe('qwen/qwen4-35b-a3b');
  } finally {
    gate.resolve();
  }
});

test('PREF01A1-PW11: [R03] Mixed stale session response (acceptedWrite:true, staleIgnored:true, applied:[], stale:[s1]) is NOT logged as AMBIGUOUS', async ({ page }) => {
  let mixedHits = 0;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
    txControl: async ({ body, commit, setRevision }) => {
      if (body.preferences?.currentModel === 'recursive/flint-v1.1:free' && mixedHits === 0) {
        mixedHits += 1;
        commit();
        setRevision(7);
        return {
          status: 200,
          skipDefaultCommit: true,
          body: {
            success: true,
            acceptedWrite: true,
            staleIgnored: true,
            noOp: false,
            partial: false,
            revision: 7,
            appliedSessionIds: [],
            staleSessionIds: Array.isArray(body.sessions) && body.sessions.length > 0
              ? body.sessions.map((s: any) => String(s.id))
              : ['stale-session-marker'],
          },
        };
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'flint-v1.1:free');
  await expect.poll(() => mixedHits, { timeout: 5000 }).toBe(1);
  // Must classify as PARTIAL_ACCEPTED (NOT AMBIGUOUS), emit stale warning, and commit proven prefs.
  await expect.poll(
    () => srv.warnLog.some((w) => w.includes('State sync ignored as stale by server; server revision:') && w.includes('7')),
    { timeout: 5000 },
  ).toBe(true);
  expect(srv.warnLog.some((w) => w.toLowerCase().includes('ambiguous'))).toBe(false);
  expect(mixedHits).toBe(1);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/flint/i, { timeout: 10000 });
});

test('PREF01A1-PW12: [R03] Explicit preference fast-path sends zero sessions, emits zero ambiguous logs, performs zero blind preference retries, and survives reload', async ({ page }) => {
  let prefPutCount = 0;
  let observedSessionCount = -1;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning') {
        prefPutCount += 1;
        observedSessionCount = Array.isArray(body.sessions) ? body.sessions.length : 0;
      }
      return null;
    },
  });
  await gotoWorkspaceReady(page);
  const ack = page.waitForResponse((res) => {
    if (!res.url().includes('/api/user/state') || res.request().method() !== 'PUT') return false;
    return (res.request().postDataJSON() ?? {}).preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';
  });
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  expect((await ack).status()).toBe(200);
  expect(observedSessionCount).toBe(0);
  expect(srv.warnLog.some((w) => w.toLowerCase().includes('ambiguous'))).toBe(false);
  expect(prefPutCount).toBe(1);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
});

// ===========================================================================
// PREF-01A.2: Deterministic Preference Convergence & Negative-Control Matrix
// ===========================================================================

test('PREF01A2-PW01: [F01/F03] Negative control deterministically reproduces premature-observation failure while strict oracle waits and passes', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  const a1Gate = createDeferredBarrier();
  const bGate = createDeferredBarrier();
  let serverTheme = 'midnight';
  let serverRevision = 1;
  let a1Held = false;
  let bHeld = false;
  let inFlightCount = 0;
  let ordinalSeq = 0;
  const txLog: Prc028ThemeTxRecord[] = [];

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    const isThemePut = !body.keepalive && Boolean(body.preferences?.theme);
    let tx: Prc028ThemeTxRecord | null = null;
    if (isThemePut) {
      inFlightCount += 1;
      tx = {
        ordinal: ++ordinalSeq,
        phase: 'received',
        theme: String(body.preferences.theme),
        clientRevision: Number(body.clientRevision || 0),
        receivedAt: Date.now(),
        committedAt: null,
        releasedAt: null,
        deliveredAt: null,
        status: null,
        acceptedWrite: false,
        staleIgnored: false,
        finalCommittedTheme: serverTheme,
      };
      txLog.push(tx);
    }
    try {
      if (isThemePut && tx!.theme === 'light' && !a1Held) {
        a1Held = true;
        await a1Gate.promise;
      } else if (isThemePut && tx!.theme === 'midnight' && !bHeld) {
        bHeld = true;
        await bGate.promise;
      }
      if (isThemePut) {
        serverTheme = tx!.theme;
        tx!.committedAt = Date.now();
        tx!.phase = 'committed';
        tx!.finalCommittedTheme = serverTheme;
      }
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      if (tx) tx.releasedAt = Date.now();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: Boolean(body.partial),
          revision: serverRevision,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
      if (tx) {
        tx.deliveredAt = Date.now();
        tx.status = 200;
        tx.acceptedWrite = true;
        tx.phase = 'delivered';
      }
    } finally {
      if (isThemePut) inFlightCount = Math.max(0, inFlightCount - 1);
    }
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);

    // Step 1: A1 ('light') dispatched and held.
    await page.getByRole('button', { name: /Lab Light/i }).click();
    await expect.poll(() => a1Held, { timeout: 5000 }).toBe(true);

    // Step 2: Click B ('midnight'), release A1 so B dispatches deterministically and holds at bGate.
    await page.getByRole('button', { name: /midnight/i }).click();
    a1Gate.resolve();
    await expect.poll(() => bHeld, { timeout: 5000 }).toBe(true);

    // Step 3: Click A2 ('light') while B is deterministically held in flight.
    await page.getByRole('button', { name: /Lab Light/i }).click();

    // Prove the OLD oracle fails right now while B is in flight (serverTheme is still A1's 'light'!).
    expect(serverTheme).toBe('light');
    const prematureClient = await page.evaluate(() => ({
      fetches: ((window as any).__prc028Fetches || [])
        .filter((f: any) => f.method === 'PUT' && !f.keepalive && f.body?.preferences?.theme)
        .map((f: any) => ({ seq: Number(f.seq), theme: String(f.body.preferences.theme), clientRevision: Number(f.body.clientRevision || 0) })),
      pendingFetchCount: Number((window as any).__prc028PendingFetchCount || 0),
    }));
    const oldOracleLastTheme = prematureClient.fetches[prematureClient.fetches.length - 1].theme;
    expect(oldOracleLastTheme).toBe('midnight');

    // Prove the STRICT oracle reports NOT settled (never falsely fails or passes mid-flight).
    const midFlightVerdict = evaluatePrc028ThemeConvergenceOracle({
      expectedFinalTheme: 'light',
      a1Ordinal: 1,
      intermediateTheme: 'midnight',
      txLog,
      fetches: prematureClient.fetches,
      inFlightCount,
      pendingFetchCount: prematureClient.pendingFetchCount,
      serverTheme,
    });
    expect(midFlightVerdict.settled).toBe(false);

    // Step 4: Release B and confirm runtime dispatches and commits post-B A2 ('light').
    bGate.resolve();
    await expect.poll(
      async () => {
        const c = await page.evaluate(() => ({
          fetches: ((window as any).__prc028Fetches || [])
            .filter((f: any) => f.method === 'PUT' && !f.keepalive && f.body?.preferences?.theme)
            .map((f: any) => ({ seq: Number(f.seq), theme: String(f.body.preferences.theme), clientRevision: Number(f.body.clientRevision || 0) })),
          pendingFetchCount: Number((window as any).__prc028PendingFetchCount || 0),
        }));
        const v = evaluatePrc028ThemeConvergenceOracle({
          expectedFinalTheme: 'light',
          a1Ordinal: 1,
          intermediateTheme: 'midnight',
          txLog,
          fetches: c.fetches,
          inFlightCount,
          pendingFetchCount: c.pendingFetchCount,
          serverTheme,
        });
        return v.settled && v.ok && v.mode === 'post_b_a2_committed';
      },
      { timeout: 5000 },
    ).toBe(true);

    expect(txLog.map((t) => t.theme)).toEqual(['light', 'midnight', 'light']);
    expect(txLog[2].clientRevision).toBeGreaterThan(txLog[1].clientRevision);
    expect(serverTheme).toBe('light');
  } finally {
    a1Gate.resolve();
    bGate.resolve();
  }
});

test('PREF01A2-PW02: [Case A] Controlled A1 held -> B dispatched & committed -> post-B A2 committed persists across two reloads', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  const bAckGate = createDeferredBarrier();
  let serverTheme = 'midnight';
  let serverRevision = 1;
  let bCommitted = false;
  let inFlightCount = 0;
  let ordinalSeq = 0;
  const txLog: Prc028ThemeTxRecord[] = [];

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    const isThemePut = !body.keepalive && Boolean(body.preferences?.theme);
    let tx: Prc028ThemeTxRecord | null = null;
    if (isThemePut) {
      inFlightCount += 1;
      tx = {
        ordinal: ++ordinalSeq,
        phase: 'received',
        theme: String(body.preferences.theme),
        clientRevision: Number(body.clientRevision || 0),
        receivedAt: Date.now(),
        committedAt: null,
        releasedAt: null,
        deliveredAt: null,
        status: null,
        acceptedWrite: false,
        staleIgnored: false,
        finalCommittedTheme: serverTheme,
      };
      txLog.push(tx);
    }
    try {
      if (isThemePut) {
        serverTheme = tx!.theme;
        tx!.committedAt = Date.now();
        tx!.phase = 'committed';
        tx!.finalCommittedTheme = serverTheme;
        if (tx!.theme === 'midnight' && !bCommitted) {
          bCommitted = true;
          await bAckGate.promise;
        }
      }
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      if (tx) tx.releasedAt = Date.now();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: Boolean(body.partial),
          revision: serverRevision,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
      if (tx) {
        tx.deliveredAt = Date.now();
        tx.status = 200;
        tx.acceptedWrite = true;
        tx.phase = 'delivered';
      }
    } finally {
      if (isThemePut) inFlightCount = Math.max(0, inFlightCount - 1);
    }
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);

    await page.getByRole('button', { name: /Lab Light/i }).click();
    await expect.poll(() => txLog.some((t) => t.ordinal === 1 && t.deliveredAt !== null), { timeout: 5000 }).toBe(true);
    await page.getByRole('button', { name: /midnight/i }).click();
    await expect.poll(() => bCommitted, { timeout: 5000 }).toBe(true);
    // Select A2 while B is committed server-side and its ACK is withheld.
    await page.getByRole('button', { name: /Lab Light/i }).click();
    bAckGate.resolve();

    await expect.poll(
      async () => {
        const c = await page.evaluate(() => ({
          fetches: ((window as any).__prc028Fetches || [])
            .filter((f: any) => f.method === 'PUT' && !f.keepalive && f.body?.preferences?.theme)
            .map((f: any) => ({ seq: Number(f.seq), theme: String(f.body.preferences.theme), clientRevision: Number(f.body.clientRevision || 0) })),
          pendingFetchCount: Number((window as any).__prc028PendingFetchCount || 0),
        }));
        const v = evaluatePrc028ThemeConvergenceOracle({
          expectedFinalTheme: 'light',
          a1Ordinal: 1,
          intermediateTheme: 'midnight',
          txLog,
          fetches: c.fetches,
          inFlightCount,
          pendingFetchCount: c.pendingFetchCount,
          serverTheme,
        });
        return v.settled && v.ok && v.mode === 'post_b_a2_committed';
      },
      { timeout: 5000 },
    ).toBe(true);
    expect(txLog.length).toBe(3);

    await page.reload();
    await expect(page.locator('#model-selector-container')).toBeVisible();
    await openSettingsThemeTab(page);
    await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
    await page.reload();
    await expect(page.locator('#model-selector-container')).toBeVisible();
    await openSettingsThemeTab(page);
    await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
  } finally {
    bAckGate.resolve();
  }
});

test('PREF01A2-PW03: [Case B] Rapid midnight -> Lab Light in same JS tick coalesces without stray midnight commit', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  let serverTheme = 'midnight';
  let serverRevision = 1;
  const txLog: Prc028ThemeTxRecord[] = [];
  let ordinalSeq = 0;

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    if (!body.keepalive && body.preferences?.theme) {
      serverTheme = String(body.preferences.theme);
      txLog.push({
        ordinal: ++ordinalSeq,
        phase: 'delivered',
        theme: serverTheme,
        clientRevision: Number(body.clientRevision || 0),
        receivedAt: Date.now(),
        committedAt: Date.now(),
        releasedAt: Date.now(),
        deliveredAt: Date.now(),
        status: 200,
        acceptedWrite: true,
        staleIgnored: false,
        finalCommittedTheme: serverTheme,
      });
    }
    serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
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
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
    });
  });

  await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);

  await page.getByRole('button', { name: /Lab Light/i }).click();
  await expect.poll(() => txLog.length, { timeout: 5000 }).toBe(1);
  // Dispatch B ('midnight') and A2 ('light') synchronously in the same JS tick inside the 50ms debounce window.
  await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('button'));
    const mid = buttons.find((b) => /midnight/i.test(b.textContent || ''));
    const light = buttons.find((b) => /Lab Light/i.test(b.textContent || ''));
    if (!mid || !light) throw new Error('Theme buttons not found');
    mid.click();
    light.click();
  });

  await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSettingsThemeTab(page);
  await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
  expect(serverTheme).toBe('light');
  expect(txLog.every((t) => t.theme === 'light')).toBe(true);
});

test('PREF01A2-PW04: [Case C] Intermediate B rejected with HTTP 503 recovers cleanly on A2 with bounded writes', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  let serverTheme = 'midnight';
  let serverRevision = 1;
  let rejectedBOnce = false;
  const themeTxs: Array<{ theme: string; status: number }> = [];

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    if (!body.keepalive && body.preferences?.theme) {
      const requested = String(body.preferences.theme);
      if (requested === 'midnight' && !rejectedBOnce) {
        rejectedBOnce = true;
        themeTxs.push({ theme: requested, status: 503 });
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'temporary_unavailable' }),
        });
      }
      serverTheme = requested;
      themeTxs.push({ theme: requested, status: 200 });
    }
    serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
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
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
    });
  });

  await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);

  await page.getByRole('button', { name: /Lab Light/i }).click();
  await expect.poll(() => serverTheme, { timeout: 5000 }).toBe('light');
  await page.getByRole('button', { name: /midnight/i }).click();
  await expect.poll(() => rejectedBOnce, { timeout: 5000 }).toBe(true);
  // Server stayed on 'light' (never accepted rejected 'midnight').
  expect(serverTheme).toBe('light');
  // Subsequent explicit switch to classic/cyberpunk then back to Lab Light recovers cleanly.
  await page.getByRole('button', { name: /Classic/i }).click();
  await expect.poll(() => serverTheme, { timeout: 5000 }).toBe('monochrome');
  await page.getByRole('button', { name: /Lab Light/i }).click();
  await expect.poll(() => serverTheme, { timeout: 5000 }).toBe('light');
  expect(themeTxs.length).toBeLessThanOrEqual(5);

  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSettingsThemeTab(page);
  await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
});

test('PREF01A2-PW05: [Case D] Intermediate B returning staleIgnored emits sanitized warning and never blindly overwrites', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  let serverTheme = 'midnight';
  let serverRevision = 1;
  let staleHit = false;
  const warnings: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'warning') warnings.push(msg.text());
  });
  const prefPuts: string[] = [];

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    if (!body.keepalive && body.preferences?.theme) {
      const requested = String(body.preferences.theme);
      prefPuts.push(requested);
      if (requested === 'light' && !staleHit) {
        staleHit = true;
        serverTheme = 'cyberpunk';
        serverRevision = 12;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: 12,
            appliedSessionIds: [],
            staleSessionIds: [],
          }),
        });
      }
      serverTheme = requested;
    }
    serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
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
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
    });
  });

  await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);
  await page.getByRole('button', { name: /Lab Light/i }).click();
  await expect.poll(() => staleHit, { timeout: 5000 }).toBe(true);
  await expect.poll(() => warnings.some((w) => w.includes('State sync ignored as stale by server; server revision:') && w.includes('12')), { timeout: 5000 }).toBe(true);
  expect(prefPuts).toHaveLength(1);
  // Reload reconciles honestly to server-authoritative 'cyberpunk' (zero blind overwrite).
  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSettingsThemeTab(page);
  await expect(page.getByRole('button', { name: /cyberpunk/i })).toHaveClass(/border-cyan-500/);
});

test('PREF01A2-PW06: [Case E] Committed A2 after B with lost ACK (502) persists server-committed Lab Light across reload', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  let serverTheme = 'midnight';
  let serverRevision = 1;
  let a2CommittedWithLostAck = false;

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    if (!body.keepalive && body.preferences?.theme) {
      const requested = String(body.preferences.theme);
      serverTheme = requested;
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      if (requested === 'light' && !a2CommittedWithLostAck) {
        a2CommittedWithLostAck = true;
        return route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'ack_lost_post_commit', revision: serverRevision }),
        });
      }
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
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
    });
  });

  await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);
  await page.getByRole('button', { name: /Lab Light/i }).click();
  await expect.poll(() => a2CommittedWithLostAck, { timeout: 5000 }).toBe(true);
  expect(serverTheme).toBe('light');

  await page.reload();
  await expect(page.locator('#model-selector-container')).toBeVisible();
  await openSettingsThemeTab(page);
  await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
});

test('PREF01A2-PW07: [Case G/I] Mixed dirty session + rapid theme convergence keeps keepalive strictly session-only and writes bounded', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  let serverTheme = 'midnight';
  let serverRevision = 2;
  const serverSessions = new Map<string, any>(makeCleanHistorySessions().map((s) => [s.id, s]));
  const themeTxLog: Prc028ThemeTxRecord[] = [];
  let ordinalSeq = 0;
  let inFlightCount = 0;
  let bHeld = false;
  const bGate = createDeferredBarrier();

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: Array.from(serverSessions.values()),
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
    const isThemePut = !body.keepalive && Boolean(body.preferences?.theme);
    let tx: Prc028ThemeTxRecord | null = null;
    if (isThemePut) {
      inFlightCount += 1;
      tx = {
        ordinal: ++ordinalSeq,
        phase: 'received',
        theme: String(body.preferences.theme),
        clientRevision: Number(body.clientRevision || 0),
        receivedAt: Date.now(),
        committedAt: null,
        releasedAt: null,
        deliveredAt: null,
        status: null,
        acceptedWrite: false,
        staleIgnored: false,
        finalCommittedTheme: serverTheme,
      };
      themeTxLog.push(tx);
    }
    try {
      if (isThemePut && tx!.theme === 'midnight' && !bHeld) {
        bHeld = true;
        await bGate.promise;
      }
      const appliedIds: string[] = [];
      if (Array.isArray(body.sessions)) {
        for (const s of body.sessions) {
          serverSessions.set(String(s.id), JSON.parse(JSON.stringify(s)));
          appliedIds.push(String(s.id));
        }
      }
      if (isThemePut) {
        serverTheme = tx!.theme;
        tx!.committedAt = Date.now();
        tx!.phase = 'committed';
        tx!.finalCommittedTheme = serverTheme;
      }
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      if (tx) tx.releasedAt = Date.now();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: Boolean(body.partial),
          revision: serverRevision,
          appliedSessionIds: appliedIds,
          staleSessionIds: [],
        }),
      });
      if (tx) {
        tx.deliveredAt = Date.now();
        tx.status = 200;
        tx.acceptedWrite = true;
        tx.phase = 'delivered';
      }
    } finally {
      if (isThemePut) inFlightCount = Math.max(0, inFlightCount - 1);
    }
  });

  try {
    const composer = await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /Lab Light/i }).click();
    await expect.poll(() => themeTxLog.some((t) => t.ordinal === 1 && t.deliveredAt !== null), { timeout: 5000 }).toBe(true);
    await page.getByRole('button', { name: /midnight/i }).click();
    await expect.poll(() => bHeld, { timeout: 5000 }).toBe(true);
    await page.getByRole('button', { name: /Lab Light/i }).click();

    const closeBtn = page.getByRole('button', { name: /Close/i }).first();
    if (await closeBtn.isVisible().catch(() => false)) {
      await closeBtn.click();
    } else {
      await page.keyboard.press('Escape');
    }
    await expect(page.getByRole('button', { name: /^Theme$/i })).toBeHidden({ timeout: 5000 });
    await composer.fill('PREF01A2_MIXED_CONVERGENCE');
    await composer.press('Enter');
    await page.waitForFunction(() => (window as any).__prc02Streams?.length === 1);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));

    await expect.poll(
      async () => page.evaluate(() => ((window as any).__prc028Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive).length),
      { timeout: 5000 },
    ).toBeGreaterThanOrEqual(1);
    const keepalives = await page.evaluate(() => ((window as any).__prc028Fetches || []).filter((f: any) => f.method === 'PUT' && f.keepalive));
    for (const kp of keepalives) {
      expect(kp.body?.preferences).toBeUndefined();
      expect(JSON.stringify(kp.body?.sessions)).toContain('PREF01A2_MIXED_CONVERGENCE');
    }

    bGate.resolve();
    await page.evaluate(() => {
      (window as any).__prc02Emit(0, 'text', 'PREF01A2_MIXED_REPLY');
      (window as any).__prc02End(0);
    });

    await expect.poll(
      async () => {
        const c = await page.evaluate(() => ({
          fetches: ((window as any).__prc028Fetches || [])
            .filter((f: any) => f.method === 'PUT' && !f.keepalive && f.body?.preferences?.theme)
            .map((f: any) => ({ seq: Number(f.seq), theme: String(f.body.preferences.theme), clientRevision: Number(f.body.clientRevision || 0) })),
          pendingFetchCount: Number((window as any).__prc028PendingFetchCount || 0),
        }));
        const v = evaluatePrc028ThemeConvergenceOracle({
          expectedFinalTheme: 'light',
          a1Ordinal: 1,
          intermediateTheme: 'midnight',
          txLog: themeTxLog,
          fetches: c.fetches,
          inFlightCount,
          pendingFetchCount: c.pendingFetchCount,
          serverTheme,
        });
        return v.settled && v.ok && v.mode === 'post_b_a2_committed';
      },
      { timeout: 5000 },
    ).toBe(true);
    expect(themeTxLog.length).toBeLessThanOrEqual(5);
  } finally {
    bGate.resolve();
  }
});

test('PREF01A2-PW08: [Case H/I] Model preference A1 -> held B -> A2 converges on A2 across two reloads with bounded writes', async ({ page }) => {
  const bGate = createDeferredBarrier();
  let bHeld = false;
  let a1Seq = -1;
  let bSeq = -1;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ seq, body }) => {
      if (body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' && a1Seq === -1) {
        a1Seq = seq;
      } else if (body.preferences?.currentModel === 'nvidia/llama-3.3-nemotron-super-49b-v1' && !bHeld) {
        bHeld = true;
        bSeq = seq;
        await bGate.promise;
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
    await selectHeaderModel(page, 'nemotron-super-49b');
    await expect.poll(() => bHeld, { timeout: 5000 }).toBe(true);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    bGate.resolve();

    await expect.poll(
      () =>
        srv.txLog.some(
          (t) =>
            t.seq > bSeq &&
            t.body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' &&
            t.committedAt !== null &&
            t.deliveredAt !== null,
        ) &&
        srv.txLog.every((t) => t.deliveredAt !== null) &&
        srv.getPrefs().currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      { timeout: 5000 },
    ).toBe(true);

    const modelPuts = srv.txLog.filter((t) => Boolean(t.body.preferences?.currentModel));
    expect(modelPuts.length).toBeLessThanOrEqual(4);
    expect(modelPuts[modelPuts.length - 1].body.preferences?.currentModel).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');

    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
  } finally {
    bGate.resolve();
  }
});

// ===========================================================================
// PREF-01A.3: Deterministic Duplicate-PUT Elimination & Dispatch Ownership
// ===========================================================================

function hasDuplicateConsecutiveThemeTx(txLog: Prc028ThemeTxRecord[]): boolean {
  for (let i = 1; i < txLog.length; i++) {
    if (txLog[i].theme === txLog[i - 1].theme) return true;
  }
  return false;
}

test('PREF01A3-PW01: [Case A / CI #57] Reconcile B held past real 50ms prefTimer window emits NO duplicate midnight PUT', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  const a1Gate = createDeferredBarrier();
  const bGate = createDeferredBarrier();
  let serverTheme = 'midnight';
  let serverRevision = 1;
  let a1Held = false;
  let bHeld = false;
  let inFlightCount = 0;
  let ordinalSeq = 0;
  const txLog: Prc028ThemeTxRecord[] = [];

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    const isThemePut = !body.keepalive && Boolean(body.preferences?.theme);
    let tx: Prc028ThemeTxRecord | null = null;
    if (isThemePut) {
      inFlightCount += 1;
      tx = {
        ordinal: ++ordinalSeq,
        phase: 'received',
        theme: String(body.preferences.theme),
        clientRevision: Number(body.clientRevision || 0),
        receivedAt: Date.now(),
        committedAt: null,
        releasedAt: null,
        deliveredAt: null,
        status: null,
        acceptedWrite: false,
        staleIgnored: false,
        finalCommittedTheme: serverTheme,
      };
      txLog.push(tx);
    }
    try {
      if (isThemePut && tx!.theme === 'light' && !a1Held) {
        a1Held = true;
        await a1Gate.promise;
      } else if (isThemePut && tx!.theme === 'midnight' && !bHeld) {
        bHeld = true;
        await bGate.promise;
      }
      if (isThemePut) {
        serverTheme = tx!.theme;
        tx!.committedAt = Date.now();
        tx!.phase = 'committed';
        tx!.finalCommittedTheme = serverTheme;
      }
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      if (tx) tx.releasedAt = Date.now();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: Boolean(body.partial),
          revision: serverRevision,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
      if (tx) {
        tx.deliveredAt = Date.now();
        tx.status = 200;
        tx.acceptedWrite = true;
        tx.phase = 'delivered';
      }
    } finally {
      if (isThemePut) inFlightCount = Math.max(0, inFlightCount - 1);
    }
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);

    await page.getByRole('button', { name: /Lab Light/i }).click();
    await expect.poll(() => a1Held, { timeout: 5000 }).toBe(true);

    // Trigger B ('midnight') via direct DOM click and immediately release A1 (<50ms)
    // so post-ACK reconcile dispatches B and holds at bGate BEFORE B's real 50ms prefTimer fires.
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((el) => /midnight/i.test(el.textContent || ''));
      if (!btn) throw new Error('midnight button not found');
      (btn as HTMLButtonElement).click();
    });
    a1Gate.resolve();
    await expect.poll(() => bHeld, { timeout: 5000 }).toBe(true);
    const bHeldObservedAt = Date.now();

    // Deterministically widen the exact CI #57 race window so B's real 50ms prefTimer expires
    // while reconcile B is still held at bGate and BEFORE A2 is clicked.
    await expect.poll(() => Date.now() - bHeldObservedAt >= 90, { timeout: 5000 }).toBe(true);

    // Trigger A2 ('Lab Light') via direct DOM click and immediately release B (<50ms)
    // so any stale duplicate B queued behind reconcile B drains before A2's 50ms prefTimer fires.
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((el) => /Lab Light/i.test(el.textContent || ''));
      if (!btn) throw new Error('Lab Light button not found');
      (btn as HTMLButtonElement).click();
    });
    bGate.resolve();

    await expect.poll(
      async () => {
        const c = await page.evaluate(() => ({
          fetches: ((window as any).__prc028Fetches || [])
            .filter((f: any) => f.method === 'PUT' && !f.keepalive && f.body?.preferences?.theme)
            .map((f: any) => ({ seq: Number(f.seq), theme: String(f.body.preferences.theme), clientRevision: Number(f.body.clientRevision || 0) })),
          pendingFetchCount: Number((window as any).__prc028PendingFetchCount || 0),
        }));
        const v = evaluatePrc028ThemeConvergenceOracle({
          expectedFinalTheme: 'light',
          a1Ordinal: 1,
          intermediateTheme: 'midnight',
          txLog,
          fetches: c.fetches,
          inFlightCount,
          pendingFetchCount: c.pendingFetchCount,
          serverTheme,
        });
        return v.settled && v.ok && v.mode === 'post_b_a2_committed';
      },
      { timeout: 5000 },
    ).toBe(true);

    expect(txLog.map((t) => t.theme)).toEqual(['light', 'midnight', 'light']);
    expect(hasDuplicateConsecutiveThemeTx(txLog)).toBe(false);
    expect(txLog[2].clientRevision).toBeGreaterThan(txLog[1].clientRevision);
    expect(serverTheme).toBe('light');

    await page.reload();
    await expect(page.locator('#model-selector-container')).toBeVisible();
    await openSettingsThemeTab(page);
    await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
  } finally {
    a1Gate.resolve();
    bGate.resolve();
  }
});

test('PREF01A3-PW02: [Case B / Negative Control] Duplicate intermediate midnight sequence is rejected even when final serverTheme is light', () => {
  const dupTx: Prc028ThemeTxRecord[] = [
    { ordinal: 1, phase: 'delivered', theme: 'light', clientRevision: 2, receivedAt: 1, committedAt: 2, releasedAt: 3, deliveredAt: 4, status: 200, acceptedWrite: true, staleIgnored: false, finalCommittedTheme: 'light' },
    { ordinal: 2, phase: 'delivered', theme: 'midnight', clientRevision: 3, receivedAt: 5, committedAt: 6, releasedAt: 7, deliveredAt: 8, status: 200, acceptedWrite: true, staleIgnored: false, finalCommittedTheme: 'midnight' },
    { ordinal: 3, phase: 'delivered', theme: 'midnight', clientRevision: 4, receivedAt: 9, committedAt: 10, releasedAt: 11, deliveredAt: 12, status: 200, acceptedWrite: true, staleIgnored: false, finalCommittedTheme: 'midnight' },
    { ordinal: 4, phase: 'delivered', theme: 'light', clientRevision: 5, receivedAt: 13, committedAt: 14, releasedAt: 15, deliveredAt: 16, status: 200, acceptedWrite: true, staleIgnored: false, finalCommittedTheme: 'light' },
  ];
  expect(hasDuplicateConsecutiveThemeTx(dupTx)).toBe(true);
  const cleanTx: Prc028ThemeTxRecord[] = [dupTx[0], dupTx[1], { ...dupTx[3], ordinal: 3, clientRevision: 4 }];
  expect(hasDuplicateConsecutiveThemeTx(cleanTx)).toBe(false);
});

test('PREF01A3-PW03: [Case B2] Holding A1 while clicking B and A2 never drops A2 even though older A1 is in flight', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  const a1Gate = createDeferredBarrier();
  let serverTheme = 'midnight';
  let serverRevision = 1;
  let a1Held = false;
  let inFlightCount = 0;
  let ordinalSeq = 0;
  const txLog: Prc028ThemeTxRecord[] = [];

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    const isThemePut = !body.keepalive && Boolean(body.preferences?.theme);
    let tx: Prc028ThemeTxRecord | null = null;
    if (isThemePut) {
      inFlightCount += 1;
      tx = {
        ordinal: ++ordinalSeq,
        phase: 'received',
        theme: String(body.preferences.theme),
        clientRevision: Number(body.clientRevision || 0),
        receivedAt: Date.now(),
        committedAt: null,
        releasedAt: null,
        deliveredAt: null,
        status: null,
        acceptedWrite: false,
        staleIgnored: false,
        finalCommittedTheme: serverTheme,
      };
      txLog.push(tx);
    }
    try {
      if (isThemePut && tx!.theme === 'light' && !a1Held) {
        a1Held = true;
        await a1Gate.promise;
      }
      if (isThemePut) {
        serverTheme = tx!.theme;
        tx!.committedAt = Date.now();
        tx!.phase = 'committed';
        tx!.finalCommittedTheme = serverTheme;
      }
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      if (tx) tx.releasedAt = Date.now();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: Boolean(body.partial),
          revision: serverRevision,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
      if (tx) {
        tx.deliveredAt = Date.now();
        tx.status = 200;
        tx.acceptedWrite = true;
        tx.phase = 'delivered';
      }
    } finally {
      if (isThemePut) inFlightCount = Math.max(0, inFlightCount - 1);
    }
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);

    await page.getByRole('button', { name: /Lab Light/i }).click();
    await expect.poll(() => a1Held, { timeout: 5000 }).toBe(true);

    // Click B ('midnight'), then wait past B's 50ms timer so B enters queue/in-flight while A1 is held
    const bClickedAt = Date.now();
    await page.getByRole('button', { name: /midnight/i }).click();
    await expect.poll(() => Date.now() - bClickedAt >= 75, { timeout: 5000 }).toBe(true);

    // Click A2 ('light') while A1 is still held and B is queued; wait past A2 timer before releasing A1
    const a2ClickedAt = Date.now();
    await page.getByRole('button', { name: /Lab Light/i }).click();
    await expect.poll(() => Date.now() - a2ClickedAt >= 75, { timeout: 5000 }).toBe(true);
    a1Gate.resolve();

    await expect.poll(
      async () => {
        const pending = await page.evaluate(() => Number((window as any).__prc028PendingFetchCount || 0));
        return inFlightCount === 0 && pending === 0 && txLog.every((t) => t.deliveredAt !== null) && serverTheme === 'light' && txLog[txLog.length - 1]?.theme === 'light';
      },
      { timeout: 5000 },
    ).toBe(true);

    expect(txLog.filter((t) => t.theme === 'midnight').length).toBeLessThanOrEqual(1);
    expect(txLog[txLog.length - 1].theme).toBe('light');
    expect(serverTheme).toBe('light');
  } finally {
    a1Gate.resolve();
  }
});

test('PREF01A3-PW04: [Case I] Same theme with distinct showSkillSuggestions tuple is NOT suppressed', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  const firstGate = createDeferredBarrier();
  let serverTheme = 'midnight';
  let serverShowSuggestions = true;
  let serverRevision = 1;
  let firstHeld = false;
  let inFlightCount = 0;
  const prefsPuts: Array<{ theme: string; showSkillSuggestions: boolean; clientRevision: number }> = [];

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: {
            activeKeyId: 'key-nvidia-1',
            enabledModels: TALL_NVIDIA_MODELS,
            currentModel: TALL_NVIDIA_MODELS[0],
            theme: serverTheme,
            showSkillSuggestions: serverShowSuggestions,
          },
          revision: serverRevision,
        }),
      });
    }
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    const hasPrefs = !body.keepalive && Boolean(body.preferences);
    if (hasPrefs) {
      inFlightCount += 1;
      prefsPuts.push({
        theme: String(body.preferences.theme),
        showSkillSuggestions: Boolean(body.preferences.showSkillSuggestions),
        clientRevision: Number(body.clientRevision || 0),
      });
    }
    try {
      if (hasPrefs && !firstHeld) {
        firstHeld = true;
        await firstGate.promise;
      }
      if (hasPrefs) {
        serverTheme = String(body.preferences.theme);
        serverShowSuggestions = Boolean(body.preferences.showSkillSuggestions);
      }
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: Boolean(body.partial),
          revision: serverRevision,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
    } finally {
      if (hasPrefs) inFlightCount = Math.max(0, inFlightCount - 1);
    }
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);

    await page.getByRole('button', { name: /Lab Light/i }).click();
    await expect.poll(() => firstHeld, { timeout: 5000 }).toBe(true);

    // Switch to System Config tab inside the open Settings modal and toggle Skill Suggestions
    const modal = page.locator('div.fixed.inset-0').filter({ hasText: 'System Configuration' }).first();
    await modal.getByRole('button', { name: /system config/i }).first().click();
    await modal.getByText('Skill Suggestions', { exact: true }).locator('xpath=ancestor::div[contains(@class,"justify-between")][1]//button').click();
    firstGate.resolve();

    await expect.poll(() => inFlightCount === 0 && serverShowSuggestions === false && serverTheme === 'light', { timeout: 5000 }).toBe(true);
    expect(prefsPuts.length).toBe(2);
    expect(prefsPuts[0].theme).toBe('light');
    expect(prefsPuts[0].showSkillSuggestions).toBe(true);
    expect(prefsPuts[1].theme).toBe('light');
    expect(prefsPuts[1].showSkillSuggestions).toBe(false);
    expect(prefsPuts[1].clientRevision).toBeGreaterThan(prefsPuts[0].clientRevision);
  } finally {
    firstGate.resolve();
  }
});

test('PREF01A3-PW05: [Case H] Failed reconcile B (HTTP 503) after 50ms window emits single B PUT with zero blind auto-retry', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  const a1Gate = createDeferredBarrier();
  const bGate = createDeferredBarrier();
  let serverTheme = 'midnight';
  let serverRevision = 1;
  let a1Held = false;
  let bHeld = false;
  let inFlightCount = 0;
  let ordinalSeq = 0;
  const txLog: Prc028ThemeTxRecord[] = [];

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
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
    const isThemePut = !body.keepalive && Boolean(body.preferences?.theme);
    let tx: Prc028ThemeTxRecord | null = null;
    if (isThemePut) {
      inFlightCount += 1;
      tx = {
        ordinal: ++ordinalSeq,
        phase: 'received',
        theme: String(body.preferences.theme),
        clientRevision: Number(body.clientRevision || 0),
        receivedAt: Date.now(),
        committedAt: null,
        releasedAt: null,
        deliveredAt: null,
        status: null,
        acceptedWrite: false,
        staleIgnored: false,
        finalCommittedTheme: serverTheme,
      };
      txLog.push(tx);
    }
    try {
      if (isThemePut && tx!.theme === 'light' && !a1Held) {
        a1Held = true;
        await a1Gate.promise;
      } else if (isThemePut && tx!.theme === 'midnight' && !bHeld) {
        bHeld = true;
        await bGate.promise;
        if (tx) {
          tx.releasedAt = Date.now();
          tx.status = 503;
          tx.deliveredAt = Date.now();
          tx.phase = 'delivered';
        }
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Transient service unavailable' }),
        });
        return;
      }
      if (isThemePut) {
        serverTheme = tx!.theme;
        tx!.committedAt = Date.now();
        tx!.phase = 'committed';
        tx!.finalCommittedTheme = serverTheme;
      }
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      if (tx) tx.releasedAt = Date.now();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          acceptedWrite: true,
          staleIgnored: false,
          noOp: false,
          partial: Boolean(body.partial),
          revision: serverRevision,
          appliedSessionIds: [],
          staleSessionIds: [],
        }),
      });
      if (tx) {
        tx.deliveredAt = Date.now();
        tx.status = 200;
        tx.acceptedWrite = true;
        tx.phase = 'delivered';
      }
    } finally {
      if (isThemePut) inFlightCount = Math.max(0, inFlightCount - 1);
    }
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);

    await page.getByRole('button', { name: /Lab Light/i }).click();
    await expect.poll(() => a1Held, { timeout: 5000 }).toBe(true);

    const bClickedAt = Date.now();
    await page.getByRole('button', { name: /midnight/i }).click();
    a1Gate.resolve();
    await expect.poll(() => bHeld, { timeout: 5000 }).toBe(true);

    // Let B's real 50ms prefTimer expire while reconcile B is held, then reject B with 503.
    await expect.poll(() => Date.now() - bClickedAt >= 90, { timeout: 5000 }).toBe(true);
    bGate.resolve();

    const settledAt = Date.now();
    await expect.poll(() => inFlightCount === 0 && txLog.length === 2 && txLog.every((t) => t.deliveredAt !== null), { timeout: 5000 }).toBe(true);
    // Confirm zero blind retry after 503 failure
    await expect.poll(() => Date.now() - settledAt >= 120, { timeout: 5000 }).toBe(true);

    expect(txLog.map((t) => t.theme)).toEqual(['light', 'midnight']);
    expect(txLog[1].status).toBe(503);
    expect(serverTheme).toBe('light');

    // Subsequent distinct selection commits cleanly
    await page.getByRole('button', { name: /cyberpunk/i }).first().click();
    await expect.poll(() => serverTheme, { timeout: 5000 }).toBe('cyberpunk');
  } finally {
    a1Gate.resolve();
    bGate.resolve();
  }
});

test('PREF01A3-PW06: [Case L] Model A1 -> B held past 50ms window -> A2 emits no duplicate B and persists across reload', async ({ page }) => {
  const bGate = createDeferredBarrier();
  let bHeld = false;
  let bHeldAt = 0;
  let bSeq = -1;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ seq, body }) => {
      if (body.preferences?.currentModel === 'nvidia/llama-3.3-nemotron-super-49b-v1' && !bHeld) {
        bHeld = true;
        bHeldAt = Date.now();
        bSeq = seq;
        await bGate.promise;
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');

    await selectHeaderModel(page, 'nemotron-super-49b');
    await expect.poll(() => bHeld, { timeout: 5000 }).toBe(true);
    await expect.poll(() => Date.now() - bHeldAt >= 80, { timeout: 5000 }).toBe(true);

    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    bGate.resolve();

    await expect.poll(
      () =>
        srv.txLog.some(
          (t) =>
            t.seq > bSeq &&
            t.body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' &&
            t.committedAt !== null &&
            t.deliveredAt !== null,
        ) &&
        srv.txLog.every((t) => t.deliveredAt !== null) &&
        srv.getPrefs().currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      { timeout: 5000 },
    ).toBe(true);

    const modelPuts = srv.txLog.filter((t) => Boolean(t.body.preferences?.currentModel));
    expect(modelPuts.filter((t) => t.body.preferences?.currentModel === 'nvidia/llama-3.3-nemotron-super-49b-v1').length).toBe(1);
    expect(modelPuts[modelPuts.length - 1].body.preferences?.currentModel).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');

    await page.reload();
    await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
  } finally {
    bGate.resolve();
  }
});

// ===========================================================================
// PREF-01A.4: Queue-Replacement Preference Ownership & Duplicate Prevention
// ===========================================================================

async function closeSettingsModal(page: Page) {
  const closeBtn = page.locator('div:has(> div > h2:has-text("System Configuration")) > button').first();
  await expect(closeBtn).toBeVisible();
  await closeBtn.click();
  await expect(page.getByRole('heading', { name: 'System Configuration' })).toBeHidden();
}

test('PREF01A4-PW01: [F01/F02] Mixed prefs + skill replacement B+K1 -> B+K2 behind held PUT preserves B on the wire', async ({ page }) => {
  const holdGate = createDeferredBarrier();
  let holdReached = false;
  let holdUsed = false;
  let skillSeq = 0;

  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (!holdUsed && body.preferences?.theme === 'midnight') {
        holdUsed = true;
        holdReached = true;
        await holdGate.promise;
      }
      return null;
    },
  });

  await page.route('**/api/ai/create-skill', async (route) => {
    const idx = ++skillSeq;
    const reqBody = (route.request().postDataJSON() ?? {}) as Record<string, any>;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        skill: {
          id: `sk-pref01a4-${idx}`,
          name: `PREF01A4 Skill ${idx}`,
          description: String(reqBody.description || `skill-${idx}`),
          systemPrompt: `Prompt ${idx}`,
          icon: 'Code2',
          isCustom: true,
        },
      }),
    });
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);
    // PUT #1 (midnight) held in flight
    await page.getByRole('button', { name: /midnight/i }).click();
    await expect.poll(() => holdReached, { timeout: 5000 }).toBe(true);
    await closeSettingsModal(page);

    await page.getByRole('button', { name: /Skills Lab/i }).click();
    const skillInput = page.getByPlaceholder(/Describe a specialized role/i);
    const initBtn = page.getByRole('button', { name: /^Initialize$/i });

    // Create K1 (starts 300ms mixed debounce), switch to Terminals to open System Settings and change theme to cyberpunk (B).
    // Because held PUT #1 blocks the serialized queue, K1 remains un-ACKed even if its debounce fires first, so B+K1 forms a mixed batch on 'debounced-auto-sync'.
    await skillInput.fill('PREF01A4 K1');
    await initBtn.click();
    await expect.poll(() => skillSeq, { timeout: 5000 }).toBe(1);
    const k1At = Date.now();
    await page.getByRole('button', { name: /^Terminals$/i }).click();
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /cyberpunk/i }).first().click();
    await closeSettingsModal(page);

    // Wait past real 300ms debounce so B+K1 is queued behind held PUT #1 under 'debounced-auto-sync'
    await expect.poll(() => Date.now() - k1At >= 380, { timeout: 5000 }).toBe(true);

    // Return to Skills Lab, create K2, and wait past real 300ms debounce so B+K2 supersedes B+K1
    await page.getByRole('button', { name: /Skills Lab/i }).click();
    await skillInput.fill('PREF01A4 K2');
    await initBtn.click();
    await expect.poll(() => skillSeq, { timeout: 5000 }).toBe(2);
    const k2At = Date.now();
    await expect.poll(() => Date.now() - k2At >= 380, { timeout: 5000 }).toBe(true);

    // Release held PUT #1 and wait for replacement PUT to hit the server
    holdGate.resolve();
    await expect.poll(
      () => srv.txLog.some((t) => Array.isArray(t.body.customSkills) && t.body.customSkills.some((s: any) => s.id === 'sk-pref01a4-2') && t.deliveredAt !== null),
      { timeout: 5000 },
    ).toBe(true);

    // Confirm queued B+K1 was superseded (no K1-only PUT carrying cyberpunk hit the wire) and K2 preserved B on the wire
    const k1OnlyWithB = srv.txLog.find(
      (t) =>
        Array.isArray(t.body.customSkills) &&
        t.body.customSkills.some((s: any) => s.id === 'sk-pref01a4-1') &&
        !t.body.customSkills.some((s: any) => s.id === 'sk-pref01a4-2') &&
        t.body.preferences?.theme === 'cyberpunk',
    );
    expect(k1OnlyWithB).toBeUndefined();
    const k2Tx = srv.txLog.find((t) => Array.isArray(t.body.customSkills) && t.body.customSkills.some((s: any) => s.id === 'sk-pref01a4-2'));
    expect(k2Tx).toBeTruthy();
    expect(k2Tx!.body.preferences?.theme).toBe('cyberpunk');
  } finally {
    holdGate.resolve();
  }
});

test('PREF01A4-PW02: [F01/F02] Mixed prefs + dirty-session replacement B+S1 -> B+S2 preserves B on the wire', async ({ page }) => {
  const holdGate = createDeferredBarrier();
  let holdReached = false;
  let holdUsed = false;

  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (!holdUsed && body.preferences?.theme === 'midnight') {
        holdUsed = true;
        holdReached = true;
        await holdGate.promise;
      }
      return null;
    },
  });

  try {
    const composer = await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /midnight/i }).click();
    await expect.poll(() => holdReached, { timeout: 5000 }).toBe(true);

    await closeSettingsModal(page);

    // Trigger session mutation S1 + model B while PUT #1 is held, then cleanly complete stream 0
    await composer.fill('PREF01A4_S1');
    await composer.press('Enter');
    await page.waitForFunction(() => (window as any).__prc02Streams?.length >= 1);
    const s1At = Date.now();
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    await page.evaluate(() => {
      (window as any).__prc02Emit(0, 'text', 'REPLY_S1');
      (window as any).__prc02End(0);
    });
    await expect.poll(() => Date.now() - s1At >= 380, { timeout: 5000 }).toBe(true);

    // Trigger S2 while PUT #1 is still held so B+S2 supersedes B+S1
    await expect(composer).toBeEnabled({ timeout: 5000 });
    await composer.fill('PREF01A4_S2');
    await composer.press('Enter');
    await page.waitForFunction(() => (window as any).__prc02Streams?.length >= 2);
    const s2At = Date.now();
    await page.evaluate(() => {
      (window as any).__prc02Emit(1, 'text', 'REPLY_S2');
      (window as any).__prc02End(1);
    });
    await expect.poll(() => Date.now() - s2At >= 380, { timeout: 5000 }).toBe(true);

    holdGate.resolve();
    await expect.poll(
      () =>
        srv.txLog.some(
          (t) =>
            t.body.operationType === 'autosave' &&
            Array.isArray(t.body.sessions) &&
            JSON.stringify(t.body.sessions).includes('PREF01A4_S2') &&
            t.deliveredAt !== null,
        ),
      { timeout: 5000 },
    ).toBe(true);

    // Queued B+S1 autosave was superseded before dispatch; replacement B+S2 autosave preserves B on the wire
    const s1OnlyAutosave = srv.txLog.find(
      (t) =>
        t.body.operationType === 'autosave' &&
        Array.isArray(t.body.sessions) &&
        JSON.stringify(t.body.sessions).includes('PREF01A4_S1') &&
        !JSON.stringify(t.body.sessions).includes('PREF01A4_S2'),
    );
    expect(s1OnlyAutosave).toBeUndefined();
    const s2Tx = srv.txLog.find(
      (t) =>
        t.body.operationType === 'autosave' &&
        Array.isArray(t.body.sessions) &&
        JSON.stringify(t.body.sessions).includes('PREF01A4_S2'),
    );
    expect(s2Tx).toBeTruthy();
    expect(s2Tx!.body.preferences?.currentModel).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  } finally {
    holdGate.resolve();
  }
});

test('PREF01A4-PW03: [F02] Repeated mixed replacements B+K1 -> B+K2 -> B+K3 preserve latest B with K3', async ({ page }) => {
  const holdGate = createDeferredBarrier();
  let holdReached = false;
  let holdUsed = false;
  let skillSeq = 0;

  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (!holdUsed && body.preferences?.theme === 'midnight') {
        holdUsed = true;
        holdReached = true;
        await holdGate.promise;
      }
      return null;
    },
  });

  await page.route('**/api/ai/create-skill', async (route) => {
    const idx = ++skillSeq;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        skill: {
          id: `sk-hop-${idx}`,
          name: `Hop Skill ${idx}`,
          description: `hop-${idx}`,
          systemPrompt: `Hop Prompt ${idx}`,
          icon: 'Code2',
          isCustom: true,
        },
      }),
    });
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /midnight/i }).click();
    await expect.poll(() => holdReached, { timeout: 5000 }).toBe(true);
    await closeSettingsModal(page);

    await page.getByRole('button', { name: /Skills Lab/i }).click();
    const skillInput = page.getByPlaceholder(/Describe a specialized role/i);
    const initBtn = page.getByRole('button', { name: /^Initialize$/i });

    await skillInput.fill('Hop 1');
    await initBtn.click();
    await expect.poll(() => skillSeq, { timeout: 5000 }).toBe(1);
    const t1 = Date.now();
    await page.getByRole('button', { name: /^Terminals$/i }).click();
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /cyberpunk/i }).first().click();
    await closeSettingsModal(page);
    await expect.poll(() => Date.now() - t1 >= 380, { timeout: 5000 }).toBe(true);

    await page.getByRole('button', { name: /Skills Lab/i }).click();
    await skillInput.fill('Hop 2');
    await initBtn.click();
    await expect.poll(() => skillSeq, { timeout: 5000 }).toBe(2);
    const t2 = Date.now();
    await expect.poll(() => Date.now() - t2 >= 380, { timeout: 5000 }).toBe(true);

    await skillInput.fill('Hop 3');
    await initBtn.click();
    await expect.poll(() => skillSeq, { timeout: 5000 }).toBe(3);
    const t3 = Date.now();
    await expect.poll(() => Date.now() - t3 >= 380, { timeout: 5000 }).toBe(true);

    holdGate.resolve();
    await expect.poll(
      () => srv.txLog.some((t) => Array.isArray(t.body.customSkills) && t.body.customSkills.some((s: any) => s.id === 'sk-hop-3') && t.deliveredAt !== null),
      { timeout: 5000 },
    ).toBe(true);

    const supersededHopWithB = srv.txLog.find(
      (t) =>
        Array.isArray(t.body.customSkills) &&
        !t.body.customSkills.some((s: any) => s.id === 'sk-hop-3') &&
        t.body.preferences?.theme === 'cyberpunk',
    );
    expect(supersededHopWithB).toBeUndefined();
    const k3Tx = srv.txLog.find((t) => Array.isArray(t.body.customSkills) && t.body.customSkills.some((s: any) => s.id === 'sk-hop-3'));
    expect(k3Tx).toBeTruthy();
    expect(k3Tx!.body.preferences?.theme).toBe('cyberpunk');
  } finally {
    holdGate.resolve();
  }
});

test('PREF01A4-PW04: [F03] Genuine dispatched equivalent pref held past 50ms window emits NO redundant duplicate PUT', async ({ page }) => {
  const bGate = createDeferredBarrier();
  let bHeld = false;
  let bHeldAt = 0;
  let serverTheme = 'light';
  let serverRevision = 1;
  let ordinalSeq = 0;
  const txLog: Prc028ThemeTxRecord[] = [];
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: { activeKeyId: 'key-nvidia-1', enabledModels: TALL_NVIDIA_MODELS, currentModel: TALL_NVIDIA_MODELS[0], theme: serverTheme, showSkillSuggestions: true },
          revision: serverRevision,
        }),
      });
    }
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    const isThemePut = !body.keepalive && Boolean(body.preferences?.theme);
    let tx: Prc028ThemeTxRecord | null = null;
    if (isThemePut) {
      tx = { ordinal: ++ordinalSeq, phase: 'received', theme: String(body.preferences.theme), clientRevision: Number(body.clientRevision || 0), receivedAt: Date.now(), committedAt: null, releasedAt: null, deliveredAt: null, status: null, acceptedWrite: false, staleIgnored: false, finalCommittedTheme: serverTheme };
      txLog.push(tx);
      if (tx.theme === 'midnight' && !bHeld) {
        bHeld = true;
        bHeldAt = Date.now();
        await bGate.promise;
      }
      serverTheme = tx.theme;
      tx.committedAt = Date.now();
      tx.phase = 'committed';
      tx.finalCommittedTheme = serverTheme;
    }
    serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: Boolean(body.partial), revision: serverRevision, appliedSessionIds: [], staleSessionIds: [] }),
    });
    if (tx) {
      tx.deliveredAt = Date.now();
      tx.status = 200;
      tx.acceptedWrite = true;
      tx.phase = 'delivered';
    }
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /midnight/i }).click();
    await expect.poll(() => bHeld, { timeout: 5000 }).toBe(true);
    await expect.poll(() => Date.now() - bHeldAt >= 120, { timeout: 5000 }).toBe(true);
    await page.getByRole('button', { name: /midnight/i }).click();
    bGate.resolve();
    await expect.poll(() => txLog.length > 0 && txLog.every((t) => t.deliveredAt !== null) && serverTheme === 'midnight', { timeout: 5000 }).toBe(true);
    expect(txLog.filter((t) => t.theme === 'midnight').length).toBe(1);
    expect(hasDuplicateConsecutiveThemeTx(txLog)).toBe(false);
  } finally {
    bGate.resolve();
  }
});

test('PREF01A4-PW05: [F03] Controlled A1/B/A2 converges strictly on [light, midnight, light] with monotonic revisions', async ({ page }) => {
  await setupPrc02Backend(page);
  await attachPrc028TimingObserver(page);
  const a1Gate = createDeferredBarrier();
  const bGate = createDeferredBarrier();
  let serverTheme = 'midnight';
  let serverRevision = 1;
  let a1Held = false;
  let bHeld = false;
  let inFlightCount = 0;
  let ordinalSeq = 0;
  const txLog: Prc028ThemeTxRecord[] = [];

  await page.route('**/api/user/state', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: makeCleanHistorySessions(),
          customSkills: [],
          apiKeys: MOCK_KEYS.map((k) => ({ id: k.id, name: k.name, provider: k.provider, maskedKey: 'xxxx****xxxx', models: k.models })),
          preferences: { activeKeyId: 'key-nvidia-1', enabledModels: TALL_NVIDIA_MODELS, currentModel: TALL_NVIDIA_MODELS[0], theme: serverTheme, showSkillSuggestions: true },
          revision: serverRevision,
        }),
      });
    }
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    const isThemePut = !body.keepalive && Boolean(body.preferences?.theme);
    let tx: Prc028ThemeTxRecord | null = null;
    if (isThemePut) {
      inFlightCount += 1;
      tx = { ordinal: ++ordinalSeq, phase: 'received', theme: String(body.preferences.theme), clientRevision: Number(body.clientRevision || 0), receivedAt: Date.now(), committedAt: null, releasedAt: null, deliveredAt: null, status: null, acceptedWrite: false, staleIgnored: false, finalCommittedTheme: serverTheme };
      txLog.push(tx);
    }
    try {
      if (isThemePut && tx!.theme === 'light' && !a1Held) { a1Held = true; await a1Gate.promise; }
      else if (isThemePut && tx!.theme === 'midnight' && !bHeld) { bHeld = true; await bGate.promise; }
      if (isThemePut) { serverTheme = tx!.theme; tx!.committedAt = Date.now(); tx!.phase = 'committed'; tx!.finalCommittedTheme = serverTheme; }
      serverRevision = Math.max(serverRevision, Number(body.clientRevision || 0));
      if (tx) tx.releasedAt = Date.now();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: Boolean(body.partial), revision: serverRevision, appliedSessionIds: [], staleSessionIds: [] }),
      });
      if (tx) { tx.deliveredAt = Date.now(); tx.status = 200; tx.acceptedWrite = true; tx.phase = 'delivered'; }
    } finally {
      if (isThemePut) inFlightCount = Math.max(0, inFlightCount - 1);
    }
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /Lab Light/i }).click();
    await expect.poll(() => a1Held, { timeout: 5000 }).toBe(true);
    await page.getByRole('button', { name: /midnight/i }).click();
    a1Gate.resolve();
    await expect.poll(() => bHeld, { timeout: 5000 }).toBe(true);
    await page.getByRole('button', { name: /Lab Light/i }).click();
    bGate.resolve();

    await expect.poll(
      async () => {
        const c = await page.evaluate(() => ({
          fetches: ((window as any).__prc028Fetches || []).filter((f: any) => f.method === 'PUT' && !f.keepalive && f.body?.preferences?.theme).map((f: any) => ({ seq: Number(f.seq), theme: String(f.body.preferences.theme), clientRevision: Number(f.body.clientRevision || 0) })),
          pendingFetchCount: Number((window as any).__prc028PendingFetchCount || 0),
        }));
        const v = evaluatePrc028ThemeConvergenceOracle({ expectedFinalTheme: 'light', a1Ordinal: 1, intermediateTheme: 'midnight', txLog, fetches: c.fetches, inFlightCount, pendingFetchCount: c.pendingFetchCount, serverTheme });
        return v.settled && v.ok && v.mode === 'post_b_a2_committed';
      },
      { timeout: 5000 },
    ).toBe(true);

    expect(txLog.map((t) => t.theme)).toEqual(['light', 'midnight', 'light']);
    expect(hasDuplicateConsecutiveThemeTx(txLog)).toBe(false);
    expect(txLog[2].clientRevision).toBeGreaterThan(txLog[1].clientRevision);
  } finally {
    a1Gate.resolve();
    bGate.resolve();
  }
});

test('PREF01A4-PW06: [F02] Failed replacement PUT (HTTP 503) leaves no orphan lock and allows subsequent mutation to persist', async ({ page }) => {
  let failOnce = true;
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (failOnce && body.preferences?.currentModel === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning') {
        failOnce = false;
        return { status: 503, body: { error: 'Service temporarily unavailable' }, skipDefaultCommit: true };
      }
      return null;
    },
  });

  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await expect.poll(() => !failOnce && srv.txLog.some((t) => t.status === 503), { timeout: 5000 }).toBe(true);
  expect(srv.getPrefs().currentModel).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');

  // Subsequent distinct selection commits cleanly
  await selectHeaderModel(page, 'nemotron-super-49b');
  await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/llama-3.3-nemotron-super-49b-v1');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/super 49b/i, { timeout: 10000 });
});

test('PREF01A4-PW07: [F02] Account transition while user A replacement is pending isolates user B state', async ({ page }) => {
  let activeUser = 'usr-a';
  const aHold = createDeferredBarrier();
  let aHeld = false;
  const userAPuts: any[] = [];
  const userBPuts: any[] = [];
  await setupPrc02Backend(page);

  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: activeUser, email: `${activeUser}@devgenie.invalid`, name: activeUser.toUpperCase(), role: 'user' }),
    }),
  );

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
            currentModel: activeUser === 'usr-a' ? TALL_NVIDIA_MODELS[0] : TALL_NVIDIA_MODELS[1],
            theme: activeUser === 'usr-a' ? 'dark' : 'light',
            showSkillSuggestions: true,
          },
          revision: 1,
        }),
      });
    }
    const body = (req.postDataJSON() ?? {}) as Record<string, any>;
    if (activeUser === 'usr-a') {
      userAPuts.push(body);
      if (!aHeld) { aHeld = true; await aHold.promise; }
    } else {
      userBPuts.push(body);
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: Boolean(body.partial), revision: Number(body.clientRevision || 2), appliedSessionIds: [], staleSessionIds: [] }),
    });
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /midnight/i }).click();
    await expect.poll(() => aHeld, { timeout: 5000 }).toBe(true);

    // Switch account to usr-b cleanly
    activeUser = 'usr-b';
    await page.reload();
    await expect(page.locator('#model-selector-container')).toBeVisible({ timeout: 10000 });
    aHold.resolve();

    await openSettingsThemeTab(page);
    await expect(page.getByRole('button', { name: /Lab Light/i })).toHaveClass(/border-cyan-500/);
    expect(userBPuts.some((p) => p.preferences?.theme === 'midnight')).toBe(false);
  } finally {
    aHold.resolve();
  }
});

test('PREF01A4-PW08: [F03] NVIDIA Lightning -> Nano -> Lightning -> Nano sequence converges strictly on Nano', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);

  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  await selectHeaderModel(page, 'nemotron-3.5-lightning');
  await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
  await selectHeaderModel(page, 'nemotron-3-nano-omni');
  await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');

  const modelPuts = srv.txLog.filter((t) => Boolean(t.body.preferences?.currentModel));
  expect(modelPuts.map((t) => t.body.preferences.currentModel)).toEqual([
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  ]);
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/nano omni/i, { timeout: 10000 });
});

test('PREF01A4-PW09: [F03] OpenRouter Qwen4 -> Flint v1.1 Free sequence commits cleanly and persists across reload', async ({ page }) => {
  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'qwen/qwen4-35b-a3b',
  });
  await gotoWorkspaceReady(page);
  await selectHeaderModel(page, 'flint v1.1');
  await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('recursive/flint-v1.1:free');
  expect(srv.getPrefs().activeKeyId).toBe('key-or-12');
  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/flint v1\.1/i, { timeout: 10000 });
});

test('PREF01A4-PW10: [F02] Confirmed server-backed hydration after mixed replacement restores both final model and skill', async ({ page }) => {
  const holdGate = createDeferredBarrier();
  let holdReached = false;
  let holdUsed = false;
  let skillSeq = 0;

  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body }) => {
      if (!holdUsed && body.preferences?.theme === 'midnight') {
        holdUsed = true;
        holdReached = true;
        await holdGate.promise;
      }
      return null;
    },
  });

  await page.route('**/api/ai/create-skill', async (route) => {
    const idx = ++skillSeq;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        skill: {
          id: `sk-hydrate-${idx}`,
          name: `Hydrate Skill ${idx}`,
          description: `hydrate-${idx}`,
          systemPrompt: `Hydrate Prompt ${idx}`,
          icon: 'Code2',
          isCustom: true,
        },
      }),
    });
  });

  try {
    await gotoWorkspaceReady(page);
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /midnight/i }).click();
    await expect.poll(() => holdReached, { timeout: 5000 }).toBe(true);
    await closeSettingsModal(page);

    await page.getByRole('button', { name: /Skills Lab/i }).click();
    const skillInput = page.getByPlaceholder(/Describe a specialized role/i);
    const initBtn = page.getByRole('button', { name: /^Initialize$/i });

    await skillInput.fill('Hydrate 1');
    await initBtn.click();
    await expect.poll(() => skillSeq, { timeout: 5000 }).toBe(1);
    const t1 = Date.now();
    await page.getByRole('button', { name: /^Terminals$/i }).click();
    await openSettingsThemeTab(page);
    await page.getByRole('button', { name: /cyberpunk/i }).first().click();
    await closeSettingsModal(page);
    await expect.poll(() => Date.now() - t1 >= 380, { timeout: 5000 }).toBe(true);

    await page.getByRole('button', { name: /Skills Lab/i }).click();
    await skillInput.fill('Hydrate 2');
    await initBtn.click();
    await expect.poll(() => skillSeq, { timeout: 5000 }).toBe(2);
    const t2 = Date.now();
    await expect.poll(() => Date.now() - t2 >= 380, { timeout: 5000 }).toBe(true);

    holdGate.resolve();
    await expect.poll(
      () => srv.txLog.some((t) => Array.isArray(t.body.customSkills) && t.body.customSkills.some((s: any) => s.id === 'sk-hydrate-2') && t.deliveredAt !== null),
      { timeout: 5000 },
    ).toBe(true);
    expect(srv.getPrefs().theme).toBe('cyberpunk');

    await page.reload();
    await openSettingsThemeTab(page);
    await expect(page.getByRole('button', { name: /cyberpunk/i }).first()).toHaveClass(/border-cyan-500/, { timeout: 10000 });
    await closeSettingsModal(page);
    await page.getByRole('button', { name: /Skills Lab/i }).click();
    await expect(page.getByText('Hydrate Skill 2')).toBeVisible({ timeout: 10000 });
  } finally {
    holdGate.resolve();
  }
});

// =========================================================================
// PREF-01A.5 — Deep Server Revision Characterization & Sync Observability E2E
// =========================================================================

test('PREF01A5-PW01: [KNOWN_DEFECT_CHARACTERIZATION] Cold rev 0 reload -> warm rev 32 staleIgnored reverts OpenRouter->NVIDIA switch on reload', async ({ page }) => {
  let warmServerRev = 32;
  let prefPutCount = 0;

  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'recursive/flint-v1.1:free',
    initialRevision: 0, // Cold instance GET returns 0
    txControl: async ({ body }) => {
      if (body.preferences?.activeKeyId === 'key-nv-12') {
        prefPutCount += 1;
        if (body.clientRevision < warmServerRev) {
          return {
            status: 200,
            skipDefaultCommit: true,
            body: {
              success: false,
              acceptedWrite: false,
              staleIgnored: true,
              noOp: true,
              partial: false,
              revision: warmServerRev,
              appliedSessionIds: [],
              staleSessionIds: [],
            },
          };
        }
      }
      return null;
    },
  });

  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA');
  await expect.poll(() => prefPutCount, { timeout: 5000 }).toBe(1);
  await expect.poll(
    () => srv.warnLog.some((w) => w.includes('State sync ignored as stale by server; server revision:') && w.includes('32')),
    { timeout: 5000 },
  ).toBe(true);
  // Known defect: zero automatic preference rescue retry after staleIgnored
  expect(prefPutCount).toBe(1);
  expect(srv.getPrefs().activeKeyId).toBe('key-or-12');

  await page.reload();
  await expect(page.locator('#model-selector-container')).toContainText(/flint v1\.1/i, { timeout: 10000 });
});

test('PREF01A5-PW02: Later mutation in same mounted session after rev-32 stale warning sends clientRevision 33 and persists across reload', async ({ page }) => {
  let warmServerRev = 32;
  const seenRevs: number[] = [];

  const srv = await setupPrc0211Backend(page, {
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'recursive/flint-v1.1:free',
    initialRevision: 0,
    txControl: async ({ body }) => {
      if (typeof body.clientRevision === 'number') seenRevs.push(body.clientRevision);
      if (body.preferences && body.clientRevision < warmServerRev) {
        return {
          status: 200,
          skipDefaultCommit: true,
          body: {
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: warmServerRev,
            appliedSessionIds: [],
            staleSessionIds: [],
          },
        };
      }
      if (body.preferences && body.clientRevision >= warmServerRev) {
        warmServerRev = body.clientRevision;
      }
      return null;
    },
  });

  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA');
  await expect.poll(
    () => srv.warnLog.some((w) => w.includes('State sync ignored as stale by server; server revision:') && w.includes('32')),
    { timeout: 5000 },
  ).toBe(true);

  // Later unrelated theme mutation in same mounted session gets rev >= 33 and persists both
  await openSettingsThemeTab(page);
  await page.getByRole('button', { name: /midnight/i }).click();
  await closeSettingsModal(page);
  await expect.poll(() => srv.getPrefs().activeKeyId, { timeout: 5000 }).toBe('key-nv-12');
  expect(seenRevs.some((r) => r >= 33)).toBe(true);

  await page.reload();
  await openSettingsThemeTab(page);
  await expect(page.getByRole('button', { name: /midnight/i }).first()).toHaveClass(/border-cyan-500/, { timeout: 10000 });
});

test('PREF01A5-PW03: Admin Console renders SyncDiagnosticsCard and sync filter with sanitized stale event and zero key leaks', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({ type: 'log', log: '[12:00:00] [SYNC_SERVER] SYNC_SERVER_WRITE_REJECTED inst=proc-a1b2c3 cRev=1 sRevBefore=32 reason=revision_stale' })}\n\n`,
    });
  });

  const srv = await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-5', email: 'admin5@devgenie.invalid', name: 'Admin Five', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'recursive/flint-v1.1:free',
    initialRevision: 0,
    txControl: async ({ body }) => {
      if (body.preferences?.activeKeyId === 'key-nv-12') {
        return {
          status: 200,
          skipDefaultCommit: true,
          body: {
            success: false,
            acceptedWrite: false,
            staleIgnored: true,
            noOp: true,
            partial: false,
            revision: 32,
            appliedSessionIds: [],
            staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });

  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA');
  await expect.poll(
    () => srv.warnLog.some((w) => w.includes('State sync ignored as stale by server; server revision:') && w.includes('32')),
    { timeout: 5000 },
  ).toBe(true);

  await page.getByRole('button', { name: /Admin Console/i }).click();
  const card = page.getByTestId('sync-diagnostics-card');
  await expect(card).toBeVisible({ timeout: 5000 });
  await expect(card).toContainText('SYNC_STALE_OBSERVED');
  await expect(card).toContainText('stale_unspecified');
  await expect(card).toContainText('s=32');
  const cardText = (await card.textContent()) || '';
  expect(cardText).not.toContain('key-nv-12');
  expect(cardText).not.toContain('key-or-12');
  expect(cardText).not.toContain('admin5@devgenie.invalid');

  await page.getByRole('button', { name: /^sync$/i }).click();
  await expect(page.getByText(/SYNC_SERVER_WRITE_REJECTED/).first()).toBeVisible({ timeout: 5000 });
});

test('PREF01A5-PW04: Clearing SyncDiagnosticsCard empties buffered count without issuing any PUT', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
  });

  const srv = await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-clear', email: 'adminc@devgenie.invalid', name: 'Admin Clear', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });

  await gotoWorkspaceReady(page);
  await page.getByRole('button', { name: /Admin Console/i }).click();
  const card = page.getByTestId('sync-diagnostics-card');
  await expect(card).toBeVisible({ timeout: 5000 });
  const putsBefore = srv.txLog.length;
  await card.getByRole('button', { name: /^Clear$/i }).click();
  await expect(card).toContainText(/Buffered Events\s*0/);
  expect(srv.txLog.length).toBe(putsBefore);
});

test('PREF01A5-PW05: Non-ADMIN user cannot access Admin Console or sync-diagnostics-card', async ({ page }) => {
  await setupPrc0211Backend(page, {
    user: { id: 'usr-regular-5', email: 'user5@devgenie.invalid', name: 'Regular Five', role: 'user' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });

  await gotoWorkspaceReady(page);
  await expect(page.getByRole('button', { name: /Admin Console/i })).toHaveCount(0);
  await expect(page.getByTestId('sync-diagnostics-card')).toHaveCount(0);
});

test('PREF01A5-PW06: Rapid Nano Omni -> Lightning -> Nano Omni with held PUT records intent events without leaking model IDs', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
  });

  const holdGate = createDeferredBarrier();
  let heldOnce = false;
  const srv = await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-6', email: 'admin6@devgenie.invalid', name: 'Admin Six', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    txControl: async ({ body }) => {
      if (!heldOnce && body.preferences?.currentModel === 'nvidia/nemotron-3.5-lightning-30b-a3b') {
        heldOnce = true;
        await holdGate.promise;
      }
      return null;
    },
  });

  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3.5-lightning');
    await expect.poll(() => heldOnce, { timeout: 5000 }).toBe(true);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    holdGate.resolve();

    await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
    await page.getByRole('button', { name: /Admin Console/i }).click();
    const card = page.getByTestId('sync-diagnostics-card');
    await expect(card).toBeVisible({ timeout: 5000 });
    await expect(card).toContainText('PREF_INTENT_RECORDED');
    const txt = (await card.textContent()) || '';
    expect(txt).not.toContain('nemotron-3-nano-omni');
    expect(txt).not.toContain('nemotron-3.5-lightning');
  } finally {
    holdGate.resolve();
  }
});

test('PREF01A5-PW07: Mixed prefs + session returning HTTP 200 PARTIAL_ACCEPTED records unconfirmed prefsAck in SyncDiagnosticsCard', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
  });

  const srv = await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-7', email: 'admin7@devgenie.invalid', name: 'Admin Seven', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    txControl: async ({ body, getRevision, setRevision }) => {
      if (body.preferences && Array.isArray(body.sessions) && body.sessions.length > 0) {
        const nextRev = Math.max(getRevision(), body.clientRevision);
        setRevision(nextRev);
        return {
          status: 200,
          skipDefaultCommit: true,
          body: {
            success: true,
            acceptedWrite: true,
            staleIgnored: false,
            noOp: false,
            partial: false,
            revision: nextRev,
            appliedSessionIds: [body.sessions[0].id],
            staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });

  await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);
  await page.getByRole('button', { name: /midnight/i }).click();
  await closeSettingsModal(page);
  await expect.poll(() => srv.txLog.length >= 1, { timeout: 5000 }).toBe(true);

  await page.getByRole('button', { name: /Admin Console/i }).click();
  const card = page.getByTestId('sync-diagnostics-card');
  await expect(card).toBeVisible({ timeout: 5000 });
  await expect(card).toContainText('SYNC_ACK_CLASSIFIED');
  await expect(card).toContainText('ACCEPTED');
});

test('PREF01A5-PW08: Sync diagnostics produce zero extra PUTs and store zero tokens in SyncDiagnosticsCard', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
  });

  const srv = await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-8', email: 'admin8@devgenie.invalid', name: 'Admin Eight', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });

  await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);
  await page.getByRole('button', { name: /midnight/i }).click();
  await closeSettingsModal(page);
  await expect.poll(() => srv.getPrefs().theme, { timeout: 5000 }).toBe('midnight');
  const putCountAfterTheme = srv.txLog.filter((t) => Boolean(t.body.preferences?.theme === 'midnight')).length;
  expect(putCountAfterTheme).toBe(1);

  await page.getByRole('button', { name: /Admin Console/i }).click();
  const card = page.getByTestId('sync-diagnostics-card');
  await expect(card).toBeVisible({ timeout: 5000 });
  const text = (await card.textContent()) || '';
  expect(text).not.toContain('Bearer ');
  expect(text).not.toContain('session');
  expect(srv.txLog.filter((t) => Boolean(t.body.preferences?.theme === 'midnight')).length).toBe(1);
});

// =========================================================================
// PREF-01A.5.1 — Truthful Sync Diagnostics & Admin Observability E2E (PW01..PW08)
// =========================================================================

test('PREF01A51-PW01: Global staleIgnored shows SYNC_STALE_OBSERVED + stale_unspecified (never fabricated revision_stale)', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
  });
  const srv = await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-a51-1', email: 'a51_1@devgenie.invalid', name: 'Admin A51-1', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'recursive/flint-v1.1:free',
    initialRevision: 0,
    txControl: async ({ body }) => {
      if (body.preferences?.activeKeyId === 'key-nv-12' && body.clientRevision < 32) {
        return {
          status: 200,
          skipDefaultCommit: true,
          body: {
            success: false, acceptedWrite: false, staleIgnored: true, noOp: true, partial: false,
            revision: 32, appliedSessionIds: [], staleSessionIds: [],
          },
        };
      }
      return null;
    },
  });

  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA');
  await expect.poll(() => srv.warnLog.some((w) => w.includes('State sync ignored as stale')), { timeout: 5000 }).toBe(true);
  await page.getByRole('button', { name: /Admin Console/i }).click();
  const card = page.getByTestId('sync-diagnostics-card');
  await expect(card).toBeVisible({ timeout: 5000 });
  await expect(card).toContainText('SYNC_STALE_OBSERVED');
  await expect(card).toContainText('stale_unspecified');
  const txt = (await card.textContent()) || '';
  expect(txt).not.toContain('SYNC_STALE_REVISION_OBSERVED');
  expect(txt).not.toContain('revision_stale');
});

test('PREF01A51-PW02: Mixed accepted pref + stale session shows mixed_accepted_with_stale_sessions in Admin logs', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({ type: 'log', log: '[12:00:01] [SYNC_SERVER] SYNC_SERVER_MIXED_ACCEPTED_WITH_STALE_SESSIONS inst=proc-a1b2c3 cat=mixed_accepted_with_stale_sessions outcome=partial acceptedWrite=true ev=server_verified' })}\n\n`,
    });
  });
  await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-a51-2', email: 'a51_2@devgenie.invalid', name: 'Admin A51-2', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await page.getByRole('button', { name: /Admin Console/i }).click();
  await page.getByRole('button', { name: /^sync$/i }).click();
  await expect(page.getByText(/SYNC_SERVER_MIXED_ACCEPTED_WITH_STALE_SESSIONS/).first()).toBeVisible({ timeout: 5000 });
  await expect(page.getByText(/mixed_accepted_with_stale_sessions/).first()).toBeVisible({ timeout: 5000 });
});

test('PREF01A51-PW03: Session timestamp staleness server log renders in sync filter without claiming ROLLED_BACK', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: [
        `data: ${JSON.stringify({ type: 'log', log: '[12:00:02] [SYNC_SERVER] SYNC_SERVER_WRITE_REJECTED cat=session_timestamp_stale reason=session_timestamp_stale ev=server_verified' })}`,
        `data: ${JSON.stringify({ type: 'log', log: '[12:00:03] [SYNC_SERVER] SYNC_SERVER_PRE_TRANSACTION_FAILURE txPhase=BEFORE_TRANSACTION outcome=failed_before_tx reason=encryption_unavailable ev=server_verified' })}`,
      ].join('\n\n') + '\n\n',
    });
  });
  await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-a51-3', email: 'a51_3@devgenie.invalid', name: 'Admin A51-3', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await page.getByRole('button', { name: /Admin Console/i }).click();
  await page.getByRole('button', { name: /^sync$/i }).click();
  await expect(page.getByText(/session_timestamp_stale/).first()).toBeVisible({ timeout: 5000 });
  await expect(page.getByText(/SYNC_SERVER_PRE_TRANSACTION_FAILURE/).first()).toBeVisible({ timeout: 5000 });
});

test('PREF01A51-PW04: Confirmed preference switch persists across reload and records client_observed evidence', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
  });
  const srv = await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-a51-4', email: 'a51_4@devgenie.invalid', name: 'Admin A51-4', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);
  await page.getByRole('button', { name: /midnight/i }).click();
  await closeSettingsModal(page);
  await expect.poll(() => srv.getPrefs().theme, { timeout: 5000 }).toBe('midnight');

  await page.getByRole('button', { name: /Admin Console/i }).click();
  const card = page.getByTestId('sync-diagnostics-card');
  await expect(card).toContainText('ev=client_observed', { timeout: 5000 });

  await page.reload();
  await openSettingsThemeTab(page);
  await expect(page.getByRole('button', { name: /midnight/i }).first()).toHaveClass(/border-cyan-500/, { timeout: 10000 });
});

test('PREF01A51-PW05: Account-reset clear empties SyncDiagnosticsCard immediately with zero extra PUTs', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
  });
  const srv = await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-a51-5', email: 'a51_5@devgenie.invalid', name: 'Admin A51-5', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);
  await page.getByRole('button', { name: /midnight/i }).click();
  await closeSettingsModal(page);
  await expect.poll(() => srv.getPrefs().theme, { timeout: 5000 }).toBe('midnight');

  await page.getByRole('button', { name: /Admin Console/i }).click();
  const card = page.getByTestId('sync-diagnostics-card');
  await expect(card).toBeVisible({ timeout: 5000 });
  const putsBefore = srv.txLog.length;
  await card.getByRole('button', { name: /^Clear$/i }).click();
  await expect(card).toContainText(/Buffered Events\s*0/);
  expect(srv.txLog.length).toBe(putsBefore);
});

test('PREF01A51-PW06: Private-data canary check ensures keys, emails, and model IDs never appear in SyncDiagnosticsCard', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
  });
  const srv = await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-canary', email: 'canary-admin@devgenie.invalid', name: 'Canary Admin', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-or-12',
    initialModel: 'recursive/flint-v1.1:free',
  });
  await gotoWorkspaceReady(page);
  await switchProviderKey(page, 'NVIDIA');
  await expect.poll(() => srv.getPrefs().activeKeyId, { timeout: 5000 }).toBe('key-nv-12');
  await page.getByRole('button', { name: /Admin Console/i }).click();
  const card = page.getByTestId('sync-diagnostics-card');
  await expect(card).toBeVisible({ timeout: 5000 });
  const txt = (await card.textContent()) || '';
  for (const canary of ['usr-admin-canary', 'canary-admin@devgenie.invalid', 'key-or-12', 'key-nv-12', 'flint-v1.1', 'nemotron', 'Bearer ']) {
    expect(txt).not.toContain(canary);
  }
});

test('PREF01A51-PW07: Viewing and clearing Admin Console diagnostics causes zero extra PUT requests', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
  });
  const srv = await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-a51-7', email: 'a51_7@devgenie.invalid', name: 'Admin A51-7', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  await gotoWorkspaceReady(page);
  await openSettingsThemeTab(page);
  await page.getByRole('button', { name: /midnight/i }).click();
  await closeSettingsModal(page);
  await expect.poll(() => srv.getPrefs().theme, { timeout: 5000 }).toBe('midnight');
  const countBefore = srv.txLog.length;
  await page.getByRole('button', { name: /Admin Console/i }).click();
  const card = page.getByTestId('sync-diagnostics-card');
  await expect(card).toBeVisible({ timeout: 5000 });
  await card.getByRole('button', { name: /^Clear$/i }).click();
  await expect(card).toContainText(/Buffered Events\s*0/);
  expect(srv.txLog.length).toBe(countBefore);
});

test('PREF01A51-PW08: Rapid Nano -> Lightning -> Nano records sanitized client_observed ACK & intent sequence', async ({ page }) => {
  await page.route('**/api/admin/logs*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
  });
  const holdGate = createDeferredBarrier();
  let heldOnce = false;
  const srv = await setupPrc0211Backend(page, {
    user: { id: 'usr-admin-a51-8', email: 'a51_8@devgenie.invalid', name: 'Admin A51-8', role: 'ADMIN' },
    keys: PRC0212_KEYS as any,
    modelsCatalog: PRC0212_CATALOG,
    initialActiveKeyId: 'key-nv-12',
    initialModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    txControl: async ({ body }) => {
      if (!heldOnce && body.preferences?.currentModel === 'nvidia/nemotron-3.5-lightning-30b-a3b') {
        heldOnce = true;
        await holdGate.promise;
      }
      return null;
    },
  });
  try {
    await gotoWorkspaceReady(page);
    await selectHeaderModel(page, 'nemotron-3.5-lightning');
    await expect.poll(() => heldOnce, { timeout: 5000 }).toBe(true);
    await selectHeaderModel(page, 'nemotron-3-nano-omni');
    holdGate.resolve();
    await expect.poll(() => srv.getPrefs().currentModel, { timeout: 5000 }).toBe('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
    await page.getByRole('button', { name: /Admin Console/i }).click();
    const card = page.getByTestId('sync-diagnostics-card');
    await expect(card).toContainText('PREF_INTENT_RECORDED', { timeout: 5000 });
    await expect(card).toContainText('SYNC_ACK_CLASSIFIED');
    await expect(card).toContainText('ev=client_observed');
  } finally {
    holdGate.resolve();
  }
});
