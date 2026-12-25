import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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
import {
  LLMService,
  UnsupportedProviderError,
  isSupportedServerProvider,
} from '../services/llmService.js';
import {
  CredentialDecryptionError,
  decryptKey,
  decryptKeyStrict,
  encryptKey,
} from '../lib/encryption.js';
import {
  AuthConfigUnavailableError,
  getControllerJwtSecret,
  requireControllerJwtSecret,
  determineRoutingStrategy,
} from '../controllers/utils.js';
import { formatAgentError } from '../utils/agentErrorFormatter.js';
import { diagnoseAgentError } from '../../client/utils/agentErrorDiagnostics.js';
import { redactSecretFromText } from '../controllers/KeyAndAiHelperController.js';
import { evaluateNpmAuditResult } from '../../../scripts/report-npm-audit.mjs';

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

    const valid = resolveStrictJwtSecret(crypto.randomBytes(32).toString('hex'));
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
    const secret = new TextEncoder().encode(crypto.randomBytes(32).toString('hex'));
    const wrongSecret = new TextEncoder().encode(crypto.randomBytes(32).toString('hex'));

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
    const candidate = `AIzaSy${crypto.randomBytes(12).toString('hex')}`;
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

      // FINAL-05: Passing retry: true + arbitrary idempotencyKey must STILL not retry unverified POST endpoints
      let idempPostCalls = 0;
      globalThis.fetch = (async () => {
        idempPostCalls++;
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;
      await assert.rejects(
        () =>
          apiClient.post(
            '/api/chat',
            { prompt: 'hello' },
            { retry: true, idempotencyKey: 'client-supplied-key-123', retryDelayMs: 0 },
          ),
        /Failed to fetch/,
      );
      assert.equal(
        idempPostCalls,
        1,
        'POST with arbitrary idempotencyKey must NOT retry without server-verified idempotent deduplication',
      );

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

  // FINAL-02: Unsupported provider fail-closed & truthful error classification
  await runCase('FINAL-02: LLMService & determineRoutingStrategy reject unsupported providers without Google fallback; formatters stay truthful', async () => {
    const svc = new LLMService();
    for (const supported of [undefined, '', 'google', 'openai', 'openrouter', 'nvidia']) {
      assert.equal(isSupportedServerProvider(supported), true);
    }
    assert.throws(
      () => svc.getClient('nvapi-unit-test-key-000111222', 'http://127.0.0.1:8080', 'nvidia'),
      (err: any) => err?.code === 'UNTRUSTED_ENDPOINT' && err?.statusCode === 400,
    );
    const nvidiaClient = svc.getClient(
      'nvapi-unit-test-key-000111222',
      'https://integrate.api.nvidia.com/v1',
      'nvidia',
    );
    assert.equal(typeof nvidiaClient?.models?.generateContentStream, 'function');

    for (const unsupported of ['ollama', 'anthropic', 'unknown']) {
      assert.equal(isSupportedServerProvider(unsupported), false);
      assert.throws(
        () => svc.getClient('nvapi-unit-test-key-000111222', 'http://127.0.0.1:8080', unsupported),
        (err: any) => err instanceof UnsupportedProviderError && err.code === 'UNSUPPORTED_PROVIDER' && err.status === 400,
      );
      const strategy = await determineRoutingStrategy('Explain schema.ts', 'nvapi-unit-test', unsupported);
      assert.equal(strategy, 'DIRECT_CHAT');
    }

    const unsupportedDiagServer = formatAgentError(new UnsupportedProviderError('ollama'));
    assert.equal(unsupportedDiagServer.code, 'UNSUPPORTED_PROVIDER');
    assert.equal(unsupportedDiagServer.statusCode, 400);
    assert.equal(unsupportedDiagServer.isRetryable, false);

    const unsupportedDiagClient = diagnoseAgentError({
      error: "Provider 'ollama' does not have a supported server-side execution adapter (UNSUPPORTED_PROVIDER).",
    });
    assert.equal(unsupportedDiagClient.category, 'UNSUPPORTED_PROVIDER');
    assert.equal(unsupportedDiagClient.description.includes('Google AI rejected'), false);

    // Generic HTTP 400 with word 'key' or INVALID_ARGUMENT must NOT misclassify as INVALID_API_KEY_400
    const badReqServer = formatAgentError({ status: 400, message: 'Bad request parameter for key schema field' });
    assert.equal(badReqServer.code, 'BAD_REQUEST');
    const badReqClient = diagnoseAgentError('HTTP 400: parameter validation error on key field');
    assert.equal(badReqClient.category, 'BAD_REQUEST');
    assert.equal(badReqClient.description.includes('Google AI rejected'), false);

    // Explicit API key invalidity STILL classifies accurately without assuming Google for non-Google messages
    const openAiKeyErr = formatAgentError({ status: 401, message: 'Incorrect API key provided for OpenAI' });
    assert.equal(openAiKeyErr.code, 'INVALID_API_KEY_400');
    assert.equal(openAiKeyErr.suggestion.includes('Gemini API key'), false);
  });

  // FINAL-03: Deterministic JWT secret config & missing role claim safety
  await runCase('FINAL-03: Controller JWT secret resolution is deterministic across evaluations and fails closed when missing/insecure', async () => {
    const prevJwt = process.env.JWT_SECRET;
    try {
      delete process.env.JWT_SECRET;
      assert.equal(getControllerJwtSecret().ok, false);
      assert.throws(() => requireControllerJwtSecret(), AuthConfigUnavailableError);

      process.env.JWT_SECRET = 'fallback-secret-for-dev-123456';
      assert.throws(() => requireControllerJwtSecret(), AuthConfigUnavailableError);

      const validSecret = crypto.randomBytes(32).toString('hex');
      process.env.JWT_SECRET = validSecret;
      const first = Buffer.from(requireControllerJwtSecret());
      const second = Buffer.from(requireControllerJwtSecret());
      assert.deepEqual(first, second);

      // Missing role claim in signed token defaults to USER with hasRoleClaim=false
      const legacyNoRoleToken = await new jose.SignJWT({ id: 'legacy-u1', email: 'legacy@example.com' })
        .setProtectedHeader({ alg: 'HS256' })
        .setExpirationTime('10m')
        .sign(requireControllerJwtSecret());
      const verified = await verifyStrictBearerToken(legacyNoRoleToken, requireControllerJwtSecret());
      assert.equal(verified.ok, true);
      assert.equal(verified.caller?.role, 'USER');
      assert.equal(verified.caller?.hasRoleClaim, false);
    } finally {
      if (prevJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwt;
    }
  });

  // FINAL-04: Strict credential decryption hygiene
  await runCase('FINAL-04: decryptKeyStrict validates ciphertexts, rejects wrong keys/malformed prefixes, and never returns ciphertext', () => {
    const masterA = crypto.randomBytes(32).toString('hex');
    const masterB = crypto.randomBytes(32).toString('hex');
    const plaintext = `AIzaSy${crypto.randomBytes(14).toString('hex')}`;

    const encrypted = encryptKey(plaintext, masterA);
    assert.ok(encrypted.startsWith('enc::'));
    assert.equal(decryptKeyStrict(encrypted, { keyMaterial: masterA }), plaintext);

    assert.throws(() => decryptKeyStrict('enc::', { keyMaterial: masterA }), CredentialDecryptionError);
    assert.throws(() => decryptKeyStrict('enc:invalid-prefix', { keyMaterial: masterA }), CredentialDecryptionError);
    assert.throws(() => decryptKeyStrict('enc::zz:zz', { keyMaterial: masterA }), CredentialDecryptionError);
    assert.throws(() => decryptKeyStrict(encrypted, { keyMaterial: masterB }), CredentialDecryptionError);
    assert.throws(() => decryptKeyStrict('AIzaSyLegacyPlaintextKey', { keyMaterial: masterA, allowLegacyPlaintext: false }), CredentialDecryptionError);
    assert.equal(decryptKeyStrict('AIzaSyLegacyPlaintextKey', { keyMaterial: masterA }), 'AIzaSyLegacyPlaintextKey');

    const prevMaster = process.env.ENCRYPTION_MASTER_KEY;
    const prevKey = process.env.ENCRYPTION_KEY;
    const prevJwt = process.env.JWT_SECRET;
    try {
      delete process.env.ENCRYPTION_MASTER_KEY;
      delete process.env.ENCRYPTION_KEY;
      delete process.env.JWT_SECRET;
      assert.equal(decryptKey(encrypted), '', 'decryptKey must return empty string rather than ciphertext on failure');
      assert.throws(() => decryptKeyStrict(encrypted), CredentialDecryptionError);
    } finally {
      if (prevMaster === undefined) delete process.env.ENCRYPTION_MASTER_KEY;
      else process.env.ENCRYPTION_MASTER_KEY = prevMaster;
      if (prevKey === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = prevKey;
      if (prevJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwt;
    }
  });

  // FINAL-08: npm audit schema validation telemetry accuracy
  await runCase('FINAL-08: evaluateNpmAuditResult distinguishes completed, vulnerable, unavailable, and malformed audit runs', () => {
    const clean = evaluateNpmAuditResult({
      status: 0,
      stdout: JSON.stringify({ metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } } }),
      stderr: '',
    });
    assert.equal(clean.statusLabel, 'AUDIT_COMPLETED');

    const vuln = evaluateNpmAuditResult({
      status: 1,
      stdout: JSON.stringify({ metadata: { vulnerabilities: { info: 0, low: 5, moderate: 12, high: 12, critical: 3, total: 32 } } }),
      stderr: '',
    });
    assert.equal(vuln.statusLabel, 'AUDIT_FOUND_VULNERABILITIES');
    assert.equal(vuln.vulnerabilities?.total, 32);

    const unavailable = evaluateNpmAuditResult({
      status: 1,
      stdout: JSON.stringify({ error: { code: 'ENOTFOUND', summary: 'registry unreachable' } }),
      stderr: '',
    });
    assert.equal(unavailable.statusLabel, 'AUDIT_UNAVAILABLE');
    assert.equal(unavailable.vulnerabilities, null);

    const malformed = evaluateNpmAuditResult({
      status: 2,
      stdout: '{not-valid-json',
      stderr: 'unexpected failure',
    });
    assert.equal(malformed.statusLabel, 'AUDIT_FAILED');
    assert.equal(malformed.vulnerabilities, null);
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
