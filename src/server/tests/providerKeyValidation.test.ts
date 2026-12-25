import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import * as jose from 'jose';
import {
  createKeyAndAiHelperRouter,
  redactSecretFromText,
  type KeyAndAiHelperDeps,
  type OwnedKeyLookupResult,
} from '../controllers/KeyAndAiHelperController.js';
import {
  OFFICIAL_NVIDIA_API_BASE,
  OFFICIAL_OPENAI_API_BASE,
  OFFICIAL_OPENROUTER_API_BASE,
  validateTrustedNvidiaEndpoint,
  validateTrustedOpenAiEndpoint,
  validateTrustedOpenRouterEndpoint,
} from '../lib/googleEndpointGuard.js';

interface TestCaseResult {
  name: string;
  passed: boolean;
  error?: unknown;
}

const results: TestCaseResult[] = [];

async function runCase(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push({ name, passed: true });
    console.log(`  PASS: ${name}`);
  } catch (err) {
    results.push({ name, passed: false, error: err });
    console.error(`  FAIL: ${name}`, err);
  }
}

async function withTestServer(
  partialDeps: Partial<KeyAndAiHelperDeps>,
  fn: (baseUrl: string) => Promise<void>,
) {
  const app = express();
  app.use(express.json());
  app.use('/api', createKeyAndAiHelperRouter(partialDeps));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function makeToken(secret: Uint8Array, userId: string): Promise<string> {
  return new jose.SignJWT({ id: userId, role: 'USER', email: `${userId}@example.com` })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secret);
}

interface RecordedFetchCall {
  url: string;
  method: string;
  authorization?: string;
  redirect?: RequestRedirect;
}

function recordFetchCall(calls: RecordedFetchCall[], input: RequestInfo | URL, init?: RequestInit) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const headers = new Headers(init?.headers);
  calls.push({
    url,
    method: init?.method || 'GET',
    authorization: headers.get('authorization') ?? undefined,
    redirect: init?.redirect,
  });
}

async function runTests() {
  console.log('Running Provider Key Validation Regression Suite (OpenRouter / OpenAI / NVIDIA NIM)...');

  const secret = crypto.randomBytes(32);
  const tokenUserA = await makeToken(secret, 'user-a');

  const openRouterKey = 'sk-or-v1-testsecretkey3377abcdefghijklmnopqrstuvwxyz';
  const openAiKey = 'sk-proj-testopenaisecret1234567890abcdef';
  const nvidiaKey = 'nvapi-TestNvidiaSecret1234567890abcdef';

  const keyStore: Record<string, { owner: string; res: OwnedKeyLookupResult }> = {
    'key-or-a': {
      owner: 'user-a',
      res: { status: 'found', key: openRouterKey, provider: 'openrouter', baseUrl: OFFICIAL_OPENROUTER_API_BASE },
    },
    'key-or-b': {
      owner: 'user-b',
      res: { status: 'found', key: openRouterKey, provider: 'openrouter', baseUrl: OFFICIAL_OPENROUTER_API_BASE },
    },
    'key-or-bad-url': {
      owner: 'user-a',
      res: { status: 'found', key: openRouterKey, provider: 'openrouter', baseUrl: 'https://evil.example/api/v1' },
    },
    'key-openai-a': {
      owner: 'user-a',
      res: { status: 'found', key: openAiKey, provider: 'openai', baseUrl: OFFICIAL_OPENAI_API_BASE },
    },
    'key-nvidia-a': {
      owner: 'user-a',
      res: { status: 'found', key: nvidiaKey, provider: 'nvidia', baseUrl: OFFICIAL_NVIDIA_API_BASE },
    },
    'key-nvidia-bad-url': {
      owner: 'user-a',
      res: { status: 'found', key: nvidiaKey, provider: 'nvidia', baseUrl: 'http://127.0.0.1:8080/v1' },
    },
  };

  const baseDeps: Partial<KeyAndAiHelperDeps> = {
    jwtSecret: secret,
    llmService: {
      getClient: () => {
        throw new Error('Google LLM client must not be invoked for non-Google providers');
      },
      getTypeEnum: () => ({}),
    },
    resolveOwnedKeyRecord: async (userId, keyId) => {
      const entry = keyStore[keyId];
      if (!entry || entry.owner !== userId) return { status: 'not_found' };
      return entry.res;
    },
  };

  await runCase('Endpoint guards strictly allow official HTTPS origins/paths and reject SSRF targets', () => {
    assert.deepEqual(validateTrustedOpenRouterEndpoint(undefined), { ok: true, normalizedBaseUrl: undefined });
    assert.deepEqual(validateTrustedOpenRouterEndpoint('https://openrouter.ai'), {
      ok: true,
      normalizedBaseUrl: OFFICIAL_OPENROUTER_API_BASE,
    });
    assert.deepEqual(validateTrustedOpenRouterEndpoint('https://openrouter.ai/api/v1/'), {
      ok: true,
      normalizedBaseUrl: OFFICIAL_OPENROUTER_API_BASE,
    });

    assert.deepEqual(validateTrustedOpenAiEndpoint('https://api.openai.com/v1/'), {
      ok: true,
      normalizedBaseUrl: OFFICIAL_OPENAI_API_BASE,
    });

    assert.deepEqual(validateTrustedNvidiaEndpoint('https://integrate.api.nvidia.com'), {
      ok: true,
      normalizedBaseUrl: OFFICIAL_NVIDIA_API_BASE,
    });
    assert.deepEqual(validateTrustedNvidiaEndpoint('https://integrate.api.nvidia.com/v1/'), {
      ok: true,
      normalizedBaseUrl: OFFICIAL_NVIDIA_API_BASE,
    });

    const badCases = [
      [validateTrustedOpenRouterEndpoint, 'http://openrouter.ai/api/v1'],
      [validateTrustedOpenRouterEndpoint, 'https://openrouter.ai.evil.example/api/v1'],
      [validateTrustedOpenRouterEndpoint, 'https://user:pass@openrouter.ai/api/v1'],
      [validateTrustedOpenRouterEndpoint, 'https://openrouter.ai:8443/api/v1'],
      [validateTrustedOpenRouterEndpoint, 'https://openrouter.ai/api/v2'],
      [validateTrustedOpenRouterEndpoint, 'https://openrouter.ai/api/v1?x=1'],
      [validateTrustedOpenRouterEndpoint, 'https://127.0.0.1/api/v1'],
      [validateTrustedOpenAiEndpoint, 'http://api.openai.com/v1'],
      [validateTrustedOpenAiEndpoint, 'https://api.openai.com/custom'],
      [validateTrustedOpenAiEndpoint, 'https://169.254.169.254/v1'],
      [validateTrustedNvidiaEndpoint, 'http://integrate.api.nvidia.com/v1'],
      [validateTrustedNvidiaEndpoint, 'https://integrate.api.nvidia.com.evil.example/v1'],
      [validateTrustedNvidiaEndpoint, 'https://user:pass@integrate.api.nvidia.com/v1'],
      [validateTrustedNvidiaEndpoint, 'https://integrate.api.nvidia.com:9443/v1'],
      [validateTrustedNvidiaEndpoint, 'https://integrate.api.nvidia.com/api/v1'],
      [validateTrustedNvidiaEndpoint, 'https://integrate.api.nvidia.com/v1#frag'],
      [validateTrustedNvidiaEndpoint, 'https://127.0.0.1:8000/v1'],
    ] as const;

    for (const [validator, badUrl] of badCases) {
      assert.equal(validator(badUrl).ok, false, `Expected rejection for ${badUrl}`);
    }
  });

  await runCase('redactSecretFromText scrubs sk-or- and nvapi- API keys', () => {
    const out1 = redactSecretFromText(`Upstream error with ${openRouterKey}`);
    assert.equal(out1.includes(openRouterKey), false);
    const out2 = redactSecretFromText(`Upstream error with ${nvidiaKey}`);
    assert.equal(out2.includes(nvidiaKey), false);
  });

  await runCase('OpenRouter stored keyId verifies via /api/v1/key then discovers /api/v1/models without leaking key', async () => {
    const calls: RecordedFetchCall[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      recordFetchCall(calls, input, init);
      const url = typeof input === 'string' ? input : input.toString();
      if (url === `${OFFICIAL_OPENROUTER_API_BASE}/key`) {
        return new Response(JSON.stringify({ data: { label: 'test' } }), { status: 200 });
      }
      if (url === `${OFFICIAL_OPENROUTER_API_BASE}/models`) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'openai/gpt-4o', name: 'GPT-4o', description: 'Flagship' },
              { id: 'anthropic/claude-3.5-sonnet' },
            ],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    await withTestServer({ ...baseDeps, fetchFn }, async (baseUrl) => {
      const r = await fetch(`${baseUrl}/api/keys/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
        body: JSON.stringify({ keyId: 'key-or-a', provider: 'openrouter' }),
      });
      assert.equal(r.status, 200);
      const txt = await r.text();
      assert.equal(txt.includes(openRouterKey), false);
      const body = JSON.parse(txt);
      assert.equal(body.valid, true);
      assert.equal(body.status, 'VALID');
      assert.equal(body.reasonCode, 'MODELS_DISCOVERED');
      assert.equal(body.discoveredModels.length, 2);
      assert.equal(body.discoveredModels[0].id, 'openai/gpt-4o');
      assert.equal(body.discoveredModels[0].displayName, 'GPT-4o');
      assert.equal(body.discoveredModels[1].displayName, 'anthropic/claude-3.5-sonnet');
      assert.equal(calls.length, 2);
      assert.equal(calls[0].url, `${OFFICIAL_OPENROUTER_API_BASE}/key`);
      assert.equal(calls[0].redirect, 'manual');
      assert.equal(calls[0].authorization, `Bearer ${openRouterKey}`);
      assert.equal(calls[1].url, `${OFFICIAL_OPENROUTER_API_BASE}/models`);
      assert.equal(calls[1].redirect, 'manual');
    });
  });

  await runCase('OpenRouter returns VALID/PROBE_VERIFIED when /key succeeds but /models fails or returns empty', async () => {
    for (const modelsResponse of [
      () => new Response(JSON.stringify({ error: 'Upstream unavailable' }), { status: 503 }),
      () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    ]) {
      const fetchFn: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `${OFFICIAL_OPENROUTER_API_BASE}/key`) {
          return new Response(JSON.stringify({ data: {} }), { status: 200 });
        }
        return modelsResponse();
      };
      await withTestServer({ ...baseDeps, fetchFn }, async (baseUrl) => {
        const r = await fetch(`${baseUrl}/api/keys/validate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ keyId: 'key-or-a', provider: 'openrouter' }),
        });
        assert.equal(r.status, 200);
        const body = await r.json();
        assert.equal(body.valid, true);
        assert.equal(body.status, 'VALID');
        assert.equal(body.reasonCode, 'PROBE_VERIFIED');
        assert.ok(typeof body.warning === 'string' && body.warning.length > 0);
      });
    }
  });

  await runCase('OpenRouter classifies 401 as INVALID (never calls /models) and 429/503/302/network as UNVERIFIED', async () => {
    const table: Array<{
      name: string;
      handler: () => Promise<Response>;
      expectedStatus: 'INVALID' | 'UNVERIFIED';
      expectedReason: string;
    }> = [
      {
        name: '401',
        handler: async () => new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 }),
        expectedStatus: 'INVALID',
        expectedReason: 'INVALID_CREDENTIALS',
      },
      {
        name: '429',
        handler: async () => new Response(JSON.stringify({ error: { message: 'Rate limit exceeded' } }), { status: 429 }),
        expectedStatus: 'UNVERIFIED',
        expectedReason: 'RATE_LIMITED',
      },
      {
        name: '503',
        handler: async () => new Response('Service Unavailable', { status: 503 }),
        expectedStatus: 'UNVERIFIED',
        expectedReason: 'PROVIDER_ERROR',
      },
      {
        name: '302 redirect',
        handler: async () => new Response('', { status: 302, headers: { Location: 'https://evil.example' } }),
        expectedStatus: 'UNVERIFIED',
        expectedReason: 'UNKNOWN_ERROR',
      },
      {
        name: 'network failure',
        handler: async () => {
          throw new Error('fetch failed');
        },
        expectedStatus: 'UNVERIFIED',
        expectedReason: 'NETWORK_ERROR',
      },
    ];

    for (const tc of table) {
      const calls: RecordedFetchCall[] = [];
      const fetchFn: typeof fetch = async (input, init) => {
        recordFetchCall(calls, input, init);
        return tc.handler();
      };
      await withTestServer({ ...baseDeps, fetchFn }, async (baseUrl) => {
        const r = await fetch(`${baseUrl}/api/keys/validate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ keyId: 'key-or-a', provider: 'openrouter' }),
        });
        assert.equal(r.status, 200, tc.name);
        const body = await r.json();
        assert.equal(body.valid, false, tc.name);
        assert.equal(body.status, tc.expectedStatus, tc.name);
        assert.equal(body.reasonCode, tc.expectedReason, tc.name);
        assert.equal(body.error.includes('Google'), false, `${tc.name} error must not mention Google`);
        assert.equal(calls.length, 1, `${tc.name} must not proceed to /models`);
      });
    }
  });

  await runCase('OpenAI stored keyId verifies via /v1/models and reports OpenAI-specific error messages', async () => {
    const calls: RecordedFetchCall[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      recordFetchCall(calls, input, init);
      return new Response(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }] }), { status: 200 });
    };

    await withTestServer({ ...baseDeps, fetchFn }, async (baseUrl) => {
      const ok = await fetch(`${baseUrl}/api/keys/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
        body: JSON.stringify({ keyId: 'key-openai-a', provider: 'openai' }),
      });
      assert.equal(ok.status, 200);
      const okJson = await ok.json();
      assert.equal(okJson.valid, true);
      assert.equal(okJson.reasonCode, 'MODELS_DISCOVERED');
      assert.equal(okJson.discoveredModels[0].id, 'gpt-4o-mini');
      assert.equal(calls[0].url, `${OFFICIAL_OPENAI_API_BASE}/models`);
      assert.equal(calls[0].redirect, 'manual');
    });
  });

  await runCase('NVIDIA NIM stored keyId verifies via integrate.api.nvidia.com/v1/models and handles errors truthfully', async () => {
    const calls: RecordedFetchCall[] = [];
    const okFetch: typeof fetch = async (input, init) => {
      recordFetchCall(calls, input, init);
      return new Response(
        JSON.stringify({
          data: [
            { id: 'nvidia/llama-3.1-nemotron-70b-instruct' },
            { id: 'meta/llama-3.3-70b-instruct' },
          ],
        }),
        { status: 200 },
      );
    };

    await withTestServer({ ...baseDeps, fetchFn: okFetch }, async (baseUrl) => {
      const r = await fetch(`${baseUrl}/api/keys/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
        body: JSON.stringify({ keyId: 'key-nvidia-a', provider: 'nvidia' }),
      });
      assert.equal(r.status, 200);
      const txt = await r.text();
      assert.equal(txt.includes(nvidiaKey), false);
      const body = JSON.parse(txt);
      assert.equal(body.valid, true);
      assert.equal(body.status, 'VALID');
      assert.equal(body.reasonCode, 'MODELS_DISCOVERED');
      assert.equal(body.discoveredModels.length, 2);
      assert.equal(body.discoveredModels[0].id, 'nvidia/llama-3.1-nemotron-70b-instruct');
      assert.match(String(body.warning || ''), /entitlements/i);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, `${OFFICIAL_NVIDIA_API_BASE}/models`);
      assert.equal(calls[0].redirect, 'manual');
      assert.equal(calls[0].authorization, `Bearer ${nvidiaKey}`);
    });

    const emptyFetch: typeof fetch = async () => new Response(JSON.stringify({ data: [] }), { status: 200 });
    await withTestServer({ ...baseDeps, fetchFn: emptyFetch }, async (baseUrl) => {
      const r = await fetch(`${baseUrl}/api/keys/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
        body: JSON.stringify({ keyId: 'key-nvidia-a', provider: 'nvidia' }),
      });
      const body = await r.json();
      assert.equal(body.valid, true);
      assert.equal(body.reasonCode, 'PROBE_VERIFIED');
    });

    const unauthFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ detail: 'Invalid JWT serialization' }), { status: 401 });
    await withTestServer({ ...baseDeps, fetchFn: unauthFetch }, async (baseUrl) => {
      const r = await fetch(`${baseUrl}/api/keys/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
        body: JSON.stringify({ keyId: 'key-nvidia-a', provider: 'nvidia' }),
      });
      const body = await r.json();
      assert.equal(body.valid, false);
      assert.equal(body.status, 'INVALID');
      assert.equal(body.reasonCode, 'INVALID_CREDENTIALS');
      assert.match(body.error, /NVIDIA NIM/i);
    });

    const forbiddenFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ detail: 'Forbidden' }), { status: 403 });
    await withTestServer({ ...baseDeps, fetchFn: forbiddenFetch }, async (baseUrl) => {
      const r = await fetch(`${baseUrl}/api/keys/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
        body: JSON.stringify({ keyId: 'key-nvidia-a', provider: 'nvidia' }),
      });
      const body = await r.json();
      assert.equal(body.valid, false);
      assert.equal(body.status, 'UNVERIFIED');
      assert.equal(body.reasonCode, 'PERMISSION_DENIED');
      assert.match(body.error, /NVIDIA NIM/i);
    });
  });

  await runCase('Fail-closed: masked literal keys, untrusted URLs, cross-tenant keyId, and provider mismatches make zero upstream calls', async () => {
    const calls: RecordedFetchCall[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      recordFetchCall(calls, input, init);
      return new Response('{}', { status: 200 });
    };

    await withTestServer({ ...baseDeps, fetchFn }, async (baseUrl) => {
      const post = (payload: Record<string, unknown>) =>
        fetch(`${baseUrl}/api/keys/validate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify(payload),
        });

      assert.equal((await post({ key: '**********3377', provider: 'openrouter' })).status, 400);
      assert.equal((await post({ key: '••••••••••3377', provider: 'nvidia' })).status, 400);
      assert.equal((await post({ key: openRouterKey, provider: 'openrouter', baseUrl: 'https://evil.example' })).status, 400);
      assert.equal((await post({ key: nvidiaKey, provider: 'nvidia', baseUrl: 'https://evil.example/v1' })).status, 400);
      assert.equal((await post({ keyId: 'key-or-bad-url', provider: 'openrouter' })).status, 400);
      assert.equal((await post({ keyId: 'key-nvidia-bad-url', provider: 'nvidia' })).status, 400);
      assert.equal((await post({ keyId: 'key-or-b', provider: 'openrouter' })).status, 404);
      assert.equal((await post({ keyId: 'key-openai-a', provider: 'openrouter' })).status, 400);
      assert.equal((await post({ keyId: 'key-openai-a', provider: 'nvidia' })).status, 400);
      assert.equal((await post({ keyId: 'key-nvidia-a', provider: 'google' })).status, 400);
      assert.equal(calls.length, 0);
    });
  });

  await runCase('Client geminiService.checkKey routes openrouter, openai, and nvidia to /api/keys/validate using keyId', async () => {
    (globalThis as any).localStorage = {
      getItem: (k: string) => (k === 'session' ? 'token-abc' : null),
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
    };
    const { geminiService } = await import('../../client/services/geminiService.js');
    const origFetch = globalThis.fetch;
    const seen: Array<{ url: string; body: any }> = [];
    try {
      globalThis.fetch = (async (input: any, init: any) => {
        seen.push({
          url: String(input),
          body: JSON.parse(String(init?.body || '{}')),
        });
        return new Response(
          JSON.stringify({
            valid: true,
            status: 'VALID',
            reasonCode: 'MODELS_DISCOVERED',
            discoveredModels: [{ id: 'm1', displayName: 'Model 1', description: '', supportedGenerationMethods: [] }],
          }),
          { status: 200 },
        );
      }) as typeof fetch;

      for (const [provider, keyId, badUrl] of [
        ['openrouter', 'key-or-1', 'https://evil.example/api/v1'],
        ['openai', 'key-oa-1', 'https://evil.example/v1'],
        ['nvidia', 'key-nv-1', 'https://evil.example/v1'],
      ] as const) {
        const res = await geminiService.checkKey('**********3377', provider as any, undefined, keyId);
        assert.equal(res.valid, true, provider);
        const last = seen[seen.length - 1];
        assert.equal(last.url, '/api/keys/validate', `${provider} must use /api/keys/validate`);
        assert.equal(last.body.keyId, keyId);
        assert.equal(last.body.key, undefined, `${provider} must omit masked/raw stored key`);
        assert.equal(last.body.provider, provider);

        const rejectedUrl = await geminiService.checkKey(openRouterKey, provider as any, badUrl);
        assert.equal(rejectedUrl.valid, false);
        assert.equal(rejectedUrl.reasonCode, 'UNTRUSTED_ENDPOINT');
      }

      const maskedDirect = await geminiService.checkKey('**********3377', 'openrouter' as any);
      assert.equal(maskedDirect.valid, false);
      assert.equal(maskedDirect.reasonCode, 'INVALID_CREDENTIALS');
      assert.equal(seen.length, 3, 'No fetch should be sent for masked key or untrusted endpoint');
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as any).localStorage = {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
        clear: () => {},
      };
    }
  });

  const failed = results.filter((r) => !r.passed);
  console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed.`);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
