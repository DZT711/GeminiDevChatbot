import assert from 'node:assert/strict';
import * as jose from 'jose';
import {
  extractBearerToken,
  isGuestIdentityClaims,
  resolveStrictJwtSecret,
  validateJwtSecretValue,
  verifyStrictBearerToken,
} from '../lib/jwtConfig.js';
import {
  isExactOpenRouterBaseUrl,
  OFFICIAL_GOOGLE_API_ORIGIN,
  validateTrustedGoogleEndpoint,
} from '../lib/googleEndpointGuard.js';
import { LLMService } from '../services/llmService.js';
import { redactSecretFromText } from '../controllers/KeyAndAiHelperController.js';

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

async function main() {
  console.log('Running P01-A-01 Unit Verification Suite...');

  // RC-02: Strict JWT configuration & claim verification
  await runCase('jwtConfig rejects missing, empty, insecure fallback, and short secrets', () => {
    assert.equal(validateJwtSecretValue(undefined).ok, false);
    assert.equal(validateJwtSecretValue('').ok, false);
    assert.equal(validateJwtSecretValue('   ').ok, false);
    assert.equal(validateJwtSecretValue('fallback-secret-for-dev-123456').ok, false);
    assert.equal(validateJwtSecretValue('fallback-secret-custom-dev-value-123456').ok, false);
    assert.equal(validateJwtSecretValue('short-secret').ok, false);

    const valid = resolveStrictJwtSecret('unit-test-strong-jwt-secret-minimum-32-bytes');
    assert.equal(valid.ok, true);
  });

  await runCase('jwtConfig bearer extraction rejects malformed headers and non-3-segment tokens', () => {
    assert.equal(extractBearerToken(undefined), null);
    assert.equal(extractBearerToken('Basic abc'), null);
    assert.equal(extractBearerToken('Bearer '), null);
    assert.equal(extractBearerToken('Bearer only.two'), null);
    assert.equal(extractBearerToken('Bearer header.payload.sig'), 'header.payload.sig');
  });

  await runCase('verifyStrictBearerToken enforces HS256, expiration, signature, and identity claim', async () => {
    const secret = new TextEncoder().encode('unit-test-strong-jwt-secret-minimum-32-bytes');
    const wrongSecret = new TextEncoder().encode('wrong-test-strong-jwt-secret-minimum-32-bytes');

    const validToken = await new jose.SignJWT({ id: 'u-1', role: 'USER' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('10m')
      .sign(secret);
    const okRes = await verifyStrictBearerToken(validToken, secret);
    assert.equal(okRes.ok, true);
    assert.ok(okRes.caller);
    assert.equal(okRes.caller!.id, 'u-1');
    assert.equal(okRes.caller!.isGuest, false);

    const wrongSigToken = await new jose.SignJWT({ id: 'u-1' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('10m')
      .sign(wrongSecret);
    assert.equal((await verifyStrictBearerToken(wrongSigToken, secret)).ok, false);

    const expiredToken = await new jose.SignJWT({ id: 'u-1' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(secret);
    assert.equal((await verifyStrictBearerToken(expiredToken, secret)).ok, false);

    const missingIdToken = await new jose.SignJWT({ email: 'no-id@example.com' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('10m')
      .sign(secret);
    assert.equal((await verifyStrictBearerToken(missingIdToken, secret)).ok, false);

    const missingExpToken = await new jose.SignJWT({ id: 'u-1' })
      .setProtectedHeader({ alg: 'HS256' })
      .sign(secret);
    assert.equal((await verifyStrictBearerToken(missingExpToken, secret)).ok, false);

    assert.equal(isGuestIdentityClaims({ isGuest: true }), true);
    assert.equal(isGuestIdentityClaims({ role: 'GUEST' }), true);
    assert.equal(isGuestIdentityClaims({ id: '00000000-0000-0000-0000-000000000000' }), true);
    assert.equal(isGuestIdentityClaims({ email: 'guest_abc@guest.local' }), true);
  });

  // RC-01: Google endpoint guard & LLMService fail-closed validation
  await runCase('googleEndpointGuard accepts only official HTTPS origin and rejects SSRF targets', () => {
    assert.deepEqual(validateTrustedGoogleEndpoint(undefined), { ok: true, normalizedBaseUrl: undefined });
    assert.deepEqual(validateTrustedGoogleEndpoint(''), { ok: true, normalizedBaseUrl: undefined });
    assert.deepEqual(validateTrustedGoogleEndpoint(OFFICIAL_GOOGLE_API_ORIGIN), {
      ok: true,
      normalizedBaseUrl: OFFICIAL_GOOGLE_API_ORIGIN,
    });
    assert.deepEqual(validateTrustedGoogleEndpoint('https://generativelanguage.googleapis.com/'), {
      ok: true,
      normalizedBaseUrl: OFFICIAL_GOOGLE_API_ORIGIN,
    });

    const invalidEndpoints = [
      'http://generativelanguage.googleapis.com',
      'https://evil.example',
      'http://127.0.0.1:8080',
      'http://localhost:3000',
      'http://169.254.169.254/latest/meta-data/',
      'https://[::1]/',
      'https://generativelanguage.googleapis.com.evil.com',
      'https://user:pass@generativelanguage.googleapis.com',
      'https://generativelanguage.googleapis.com:8443',
      'https://generativelanguage.googleapis.com/custom-proxy',
      'https://generativelanguage.googleapis.com?redirect=http://evil.com',
    ];
    for (const target of invalidEndpoints) {
      assert.equal(validateTrustedGoogleEndpoint(target).ok, false, `Expected rejection for ${target}`);
    }

    assert.equal(isExactOpenRouterBaseUrl('https://openrouter.ai/api/v1'), true);
    assert.equal(isExactOpenRouterBaseUrl('https://evil.example/openrouter'), false);
    assert.equal(isExactOpenRouterBaseUrl('http://openrouter.ai/api/v1'), false);
  });

  await runCase('LLMService.getClient rejects untrusted Google baseUrl without making requests', () => {
    const svc = new LLMService();
    assert.throws(
      () => svc.getClient('AIzaSyUnitTestKey1234567890', 'https://evil.example', 'google'),
      /Untrusted Google API endpoint/i,
    );
    assert.throws(
      () => svc.getClient('AIzaSyUnitTestKey1234567890', 'http://127.0.0.1:8080', 'google'),
      /HTTPS/i,
    );
  });

  // Sec 14.3: Secret redaction hygiene
  await runCase('redactSecretFromText strips secrets, Bearer tokens, query keys, and bounds errors', () => {
    const candidate = 'AIzaSySecretUnitKey000111222';
    const msg = `GET https://generativelanguage.googleapis.com/v1?key=${candidate} Bearer topsecret.jwt.token ${'x'.repeat(500)}`;
    const redacted = redactSecretFromText(msg, candidate);
    assert.equal(redacted.includes(candidate), false);
    assert.equal(redacted.includes('topsecret.jwt.token'), false);
    assert.ok(redacted.length <= 325);
  });

  // RC-06: apiClient retry safety (mocked fetch, zero sleeps)
  await runCase('apiClient retries safe GET once on network error, never auto-retries POST / AI endpoints', async () => {
    (globalThis as any).localStorage = {
      getItem: () => 'unit-test-token',
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
    };

    const originalFetch = globalThis.fetch;
    try {
      const { apiClient } = await import('../../client/services/apiClient.js');
      const { geminiService } = await import('../../client/services/geminiService.js');

      let getCalls = 0;
      globalThis.fetch = (async () => {
        getCalls++;
        if (getCalls === 1) {
          throw new TypeError('Failed to fetch');
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      const getResult = await apiClient.get<{ ok: boolean }>('/api/health', { retryDelayMs: 0 });
      assert.equal(getResult.ok, true);
      assert.equal(getCalls, 2, 'Safe GET should retry once on transient fetch error');

      let postCalls = 0;
      globalThis.fetch = (async () => {
        postCalls++;
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;

      await assert.rejects(
        () => apiClient.post('/api/ai/enhance-prompt', { prompt: 'hello' }, { retryDelayMs: 0 }),
        /Failed to fetch/,
      );
      assert.equal(postCalls, 1, 'Non-idempotent POST must be sent at most once');

      let imgCalls = 0;
      globalThis.fetch = (async () => {
        imgCalls++;
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;
      await assert.rejects(() => geminiService.generateImage('cube'), /Failed to fetch/);
      assert.equal(imgCalls, 1, 'Image generation POST must not automatically retry');

      let vidCalls = 0;
      globalThis.fetch = (async () => {
        vidCalls++;
        return new Response(
          JSON.stringify({
            status: 'DEFERRED',
            supported: false,
            error: 'Video generation is deferred to P03-C / P04.',
          }),
          { status: 501 },
        );
      }) as typeof fetch;
      await assert.rejects(() => geminiService.generateVideo('orbit'), /deferred/i);
      assert.equal(vidCalls, 1, 'Video generation POST must not retry or return fake output');
      const vidMetrics = geminiService.getMetrics('veo-3.1-lite-generate-preview');
      assert.equal(vidMetrics.successCount, 0);
      assert.ok(vidMetrics.failureCount >= 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  console.log(`\nUnit Suite Summary: total=${results.length}, passed=${passedCount}, failed=${failedCount}`);
  if (failedCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Unit suite crashed:', err);
  process.exit(1);
});
