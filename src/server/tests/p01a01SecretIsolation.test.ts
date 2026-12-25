import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import * as jose from 'jose';
import os from 'node:os';
import {
  createKeyAndAiHelperRouter,
  type KeyAndAiHelperDeps,
  type OwnedKeyLookupResult,
  type CallerGoogleKeyLookupResult,
} from '../controllers/KeyAndAiHelperController.js';
import { router as chatRouter } from '../controllers/ChatController.js';
import { resolveStrictJwtSecret } from '../lib/jwtConfig.js';
import { runBuildSecurityScan } from '../../../scripts/verify-build-security.mjs';

const ROOT_DIR = process.cwd();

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

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      entries.push(...walkFiles(full));
    } else if (entry.isFile()) {
      entries.push(full);
    }
  }
  return entries;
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

async function runTests() {
  console.log('Running P01-A-01 Security Isolation & API Contract Regression Suite...');

  // Static boundary checks (never depend on DB or pre-existing dist/)
  await runCase('Static boundary: vite.config.ts free of GEMINI_API_KEY, loadEnv, and define', () => {
    const viteConfig = fs.readFileSync(path.join(ROOT_DIR, 'vite.config.ts'), 'utf-8');
    assert.equal(/GEMINI_API_KEY/.test(viteConfig), false);
    assert.equal(/\bloadEnv\b/.test(viteConfig), false);
    assert.equal(/define\s*:/.test(viteConfig), false);
  });

  await runCase('Static boundary: all src/client files free of @google/genai, GoogleGenAI, and GEMINI_API_KEY', () => {
    const clientFiles = walkFiles(path.join(ROOT_DIR, 'src', 'client')).filter((f) => /\.(ts|tsx|js|jsx)$/.test(f));
    assert.ok(clientFiles.length > 0);
    for (const filePath of clientFiles) {
      const content = fs.readFileSync(filePath, 'utf-8');
      const rel = path.relative(ROOT_DIR, filePath);
      assert.equal(/@google\/genai/.test(content), false, `${rel} must not import @google/genai`);
      assert.equal(/\bGoogleGenAI\b/.test(content), false, `${rel} must not reference GoogleGenAI`);
      assert.equal(/GEMINI_API_KEY/.test(content), false, `${rel} must not reference GEMINI_API_KEY`);
    }
  });

  await runCase('Static boundary: geminiService routes AI helpers via server and removes fake video progress', () => {
    const gs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'client', 'services', 'geminiService.ts'), 'utf-8');
    assert.equal(/\bgetAI\s*\(/.test(gs), false);
    assert.equal(/\baiInstance\b/.test(gs), false);
    assert.ok(gs.includes('/api/keys/validate'));
    assert.ok(gs.includes('/api/ai/enhance-prompt'));
    assert.ok(gs.includes('/api/ai/generate-image'));
    assert.ok(gs.includes('/api/ai/generate-video'));
    assert.equal(gs.includes('Initializing Neural Temporal Engine'), false);
    assert.equal(gs.includes('Temporal Simulation Finalized'), false);
  });

  await runCase('Static boundary: public/ free of Paste_*, aistudio, and .env; prompts archived in docs/archive/aistudio', () => {
    const publicFiles = walkFiles(path.join(ROOT_DIR, 'public')).map((f) => path.relative(ROOT_DIR, f));
    for (const rel of publicFiles) {
      assert.equal(/Paste_/i.test(rel), false, `Forbidden file in public/: ${rel}`);
      assert.equal(/aistudio/i.test(rel), false, `Forbidden path in public/: ${rel}`);
      assert.equal(/^\.env/i.test(path.basename(rel)), false, `Forbidden env file in public/: ${rel}`);
    }
    assert.ok(fs.existsSync(path.join(ROOT_DIR, 'docs', 'archive', 'aistudio')));
  });

  await runCase('Static boundary: KeyAndAiHelperController has zero eager DB or migration module imports', () => {
    const ctrl = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server', 'controllers', 'KeyAndAiHelperController.ts'), 'utf-8');
    assert.equal(/^\s*import\s+.*from\s+['"]\.\.\/db\/index/m.test(ctrl), false);
    assert.equal(/^\s*import\s+.*from\s+['"]\.\.\/di/m.test(ctrl), false);
    assert.equal(/^\s*import\s+.*from\s+['"]\.\/utils/m.test(ctrl), false);
    assert.equal(ctrl.includes('ElephantsDream.mp4'), false);
  });

  await runCase('Static boundary: build config separates browser dist/ from server-build/server.cjs', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
    assert.ok(pkg.scripts.build.includes('--outfile=server-build/server.cjs'));
    assert.equal(pkg.scripts.build.includes('--outfile=dist/server.cjs'), false);
    assert.equal(pkg.scripts.start, 'node server-build/server.cjs');
    const gitignore = fs.readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf-8');
    assert.ok(gitignore.split(/\r?\n/).some((line) => line.trim() === 'server-build/'));
  });

  // Shared mock helpers for HTTP integration tests
  const testSecretRaw = crypto.randomBytes(32).toString('hex');
  const testSecret = new TextEncoder().encode(testSecretRaw);
  const otherSecret = new TextEncoder().encode(crypto.randomBytes(32).toString('hex'));

  const signToken = async (
    payload: Record<string, any>,
    secret: Uint8Array = testSecret,
    exp: string | number = '10m',
  ) =>
    await new jose.SignJWT(payload)
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime(exp)
      .sign(secret);

  const tokenUserA = await signToken({ id: 'user-a', role: 'USER' });
  const tokenUserB = await signToken({ id: 'user-b', role: 'USER' });
  const tokenAdmin = await signToken({ id: 'admin-1', role: 'ADMIN' });
  const tokenGuest = await signToken({ id: 'guest-1', email: 'guest_123@guest.local', isGuest: true });
  const tokenGuestRole = await signToken({ id: 'guest-2', role: 'GUEST' });

  const createMockLlm = (calls: Array<{ apiKey: string; baseUrl?: string; provider?: string }>) => ({
    getTypeEnum: () => ({ OBJECT: 'OBJECT', STRING: 'STRING' }),
    getClient: (apiKey: string, baseUrl?: string, provider?: string) => {
      calls.push({ apiKey, baseUrl, provider });
      return {
        models: {
          list: async () => {
            if (apiKey.includes('INVALID')) {
              const err: any = new Error(`API_KEY_INVALID for ${apiKey}`);
              err.status = 400;
              throw err;
            }
            if (apiKey.includes('RATE_LIMIT')) {
              const err: any = new Error('RESOURCE_EXHAUSTED: rate limit exceeded');
              err.status = 429;
              throw err;
            }
            if (apiKey.includes('PERMISSION_DENIED')) {
              const err: any = new Error('PERMISSION_DENIED: model access forbidden');
              err.status = 403;
              throw err;
            }
            if (apiKey.includes('ARBITRARY_400')) {
              const err: any = new Error('Bad parameter in probe');
              err.status = 400;
              throw err;
            }
            if (apiKey.includes('TRANSIENT_500')) {
              const err: any = new Error('Internal error encountered');
              err.status = 500;
              throw err;
            }
            if (apiKey.includes('TIMEOUT_ERR')) {
              const err: any = new Error('Request timed out');
              err.name = 'TimeoutError';
              err.status = 504;
              throw err;
            }
            if (apiKey.includes('NETWORK_ERR')) {
              const err: any = new Error('fetch failed');
              err.code = 'ECONNREFUSED';
              throw err;
            }
            if (apiKey.includes('EMPTY_LIST')) {
              return { models: [] };
            }
            if (apiKey.includes('UNSUPPORTED_LIST')) {
              const err: any = new Error('models.list is not supported');
              err.status = 404;
              throw err;
            }
            return {
              async *[Symbol.asyncIterator]() {
                yield {
                  name: 'models/gemini-3.8-flash',
                  displayName: 'Gemini 3.8 Flash',
                  description: 'Fast model',
                  supportedGenerationMethods: ['generateContent'],
                };
              },
            };
          },
          countTokens: async () => ({ totalTokens: 1 }),
          generateContent: async (params: any) => {
            if (params?.config?.responseMimeType === 'application/json') {
              return {
                text: JSON.stringify({
                  name: 'Security Reviewer',
                  description: 'Audits trust boundaries',
                  systemPrompt: 'Inspect boundaries strictly.',
                  icon: 'Shield',
                }),
              };
            }
            if (params.model === 'gemini-3.1-flash-image') {
              if (apiKey.includes('BAD_IMAGE_MIME')) {
                return {
                  candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/svg+xml', data: 'PHN2Zz4=' } }] } }],
                };
              }
              if (apiKey.includes('OVERSIZED_IMAGE')) {
                return {
                  candidates: [
                    {
                      content: {
                        parts: [{ inlineData: { mimeType: 'image/png', data: Buffer.alloc(10 * 1024 * 1024 + 64, 1).toString('base64') } }],
                      },
                    },
                  ],
                };
              }
              if (apiKey.includes('MISSING_IMAGE')) {
                return { candidates: [{ content: { parts: [{ text: 'no image' }] } }] };
              }
              return {
                candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AQID' } }] } }],
              };
            }
            if (apiKey.includes('ECHO_SECRET')) {
              throw new Error(`Upstream error echoing ${apiKey}`);
            }
            return { text: `ok:${params.model}` };
          },
        },
      };
    },
  });

  // RC-02: Fail-closed authentication & authorization
  await runCase('RC-02: Missing or insecure JWT configuration fails closed (503) with zero provider calls', async () => {
    const calls: Array<{ apiKey: string }> = [];
    await withTestServer(
      {
        getJwtSecret: () => resolveStrictJwtSecret(undefined),
        llmService: createMockLlm(calls),
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/keys/validate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ key: 'AIzaSyTest1234567890' }),
        });
        assert.equal(res.status, 503);
        assert.equal(calls.length, 0);
      },
    );

    await withTestServer(
      {
        getJwtSecret: () => resolveStrictJwtSecret('fallback-secret-for-dev-123456'),
        llmService: createMockLlm(calls),
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ prompt: 'test' }),
        });
        assert.equal(res.status, 503);
        assert.equal(calls.length, 0);
      },
    );
  });

  await runCase('RC-02: Unauthenticated, query-token, bad signature, expired, malformed, missing id/exp rejected (401); guests rejected (403)', async () => {
    const calls: Array<{ apiKey: string }> = [];
    const badSig = await signToken({ id: 'user-a' }, otherSecret);
    const expired = await signToken({ id: 'user-a' }, testSecret, Math.floor(Date.now() / 1000) - 60);
    const missingId = await signToken({ role: 'USER' }, testSecret);
    const missingExp = await new jose.SignJWT({ id: 'user-a' }).setProtectedHeader({ alg: 'HS256' }).sign(testSecret);

    await withTestServer(
      {
        jwtSecret: testSecret,
        llmService: createMockLlm(calls),
      },
      async (baseUrl) => {
        const cases: Array<{ label: string; url: string; auth?: string; expected: number }> = [
          { label: 'no header', url: `${baseUrl}/api/keys/validate`, expected: 401 },
          { label: 'query ?token=', url: `${baseUrl}/api/keys/validate?token=${encodeURIComponent(tokenUserA)}`, expected: 401 },
          { label: 'malformed token', url: `${baseUrl}/api/keys/validate`, auth: 'Bearer bad.token', expected: 401 },
          { label: 'invalid signature', url: `${baseUrl}/api/keys/validate`, auth: `Bearer ${badSig}`, expected: 401 },
          { label: 'expired token', url: `${baseUrl}/api/keys/validate`, auth: `Bearer ${expired}`, expected: 401 },
          { label: 'missing id claim', url: `${baseUrl}/api/keys/validate`, auth: `Bearer ${missingId}`, expected: 401 },
          { label: 'missing exp claim', url: `${baseUrl}/api/keys/validate`, auth: `Bearer ${missingExp}`, expected: 401 },
          { label: 'guest isGuest=true', url: `${baseUrl}/api/keys/validate`, auth: `Bearer ${tokenGuest}`, expected: 403 },
          { label: 'guest role=GUEST', url: `${baseUrl}/api/ai/enhance-prompt`, auth: `Bearer ${tokenGuestRole}`, expected: 403 },
        ];

        for (const c of cases) {
          const res = await fetch(c.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(c.auth ? { Authorization: c.auth } : {}),
            },
            body: JSON.stringify({ key: 'AIzaSyAnyKey1234567890', prompt: 'hello' }),
          });
          assert.equal(res.status, c.expected, `Failed case: ${c.label}`);
        }
        assert.equal(calls.length, 0, 'Zero provider calls permitted after auth rejection');
      },
    );
  });

  // RC-01: SSRF & Stored Key Reference Isolation
  await runCase('RC-01: Untrusted/SSRF baseUrls, misleading hosts, stored cross-tenant/mismatched keys, and ambiguous inputs fail closed', async () => {
    const calls: Array<{ apiKey: string; baseUrl?: string; provider?: string }> = [];
    const keyStore: Record<string, { owner: string; res: OwnedKeyLookupResult }> = {
      'key-a': {
        owner: 'user-a',
        res: { status: 'found', key: 'AIzaSyUserAOwnedKey1234567890', provider: 'google', baseUrl: undefined },
      },
      'key-b': {
        owner: 'user-b',
        res: { status: 'found', key: 'AIzaSyUserBOwnedKey0987654321', provider: 'google', baseUrl: undefined },
      },
      'key-openai': {
        owner: 'user-a',
        res: { status: 'found', key: 'sk-openai-user-a-000111222', provider: 'openai', baseUrl: 'https://api.openai.com/v1' },
      },
      'key-bad-url': {
        owner: 'user-a',
        res: { status: 'found', key: 'AIzaSyUserABadUrlKey12345', provider: 'google', baseUrl: 'http://127.0.0.1:9999' },
      },
    };

    await withTestServer(
      {
        jwtSecret: testSecret,
        llmService: createMockLlm(calls),
        resolveOwnedKeyRecord: async (userId, keyId) => {
          const entry = keyStore[keyId];
          if (!entry || entry.owner !== userId) return { status: 'not_found' };
          return entry.res;
        },
      },
      async (baseUrl) => {
        const badUrls = [
          'https://evil.example',
          'http://127.0.0.1:8080',
          'http://169.254.169.254/latest/meta-data/',
          'http://generativelanguage.googleapis.com',
          'https://generativelanguage.googleapis.com.evil.com',
          'https://user:pass@generativelanguage.googleapis.com',
        ];
        for (const bad of badUrls) {
          const r = await fetch(`${baseUrl}/api/keys/validate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
            body: JSON.stringify({ key: 'AIzaSyTest1234567890', baseUrl: bad, provider: 'google' }),
          });
          assert.equal(r.status, 400, `Untrusted URL must be rejected: ${bad}`);
        }

        // Cross-tenant stored keyId rejected (404)
        const crossTenant = await fetch(`${baseUrl}/api/keys/validate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ keyId: 'key-b', provider: 'google' }),
        });
        assert.equal(crossTenant.status, 404);

        // Stored non-Google provider rejected (400)
        const mismatch = await fetch(`${baseUrl}/api/keys/validate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ keyId: 'key-openai', provider: 'google' }),
        });
        assert.equal(mismatch.status, 400);

        // Stored untrusted baseUrl rejected (400)
        const storedBadUrl = await fetch(`${baseUrl}/api/keys/validate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ keyId: 'key-bad-url', provider: 'google' }),
        });
        assert.equal(storedBadUrl.status, 400);

        // Ambiguous key + keyId both provided rejected (400)
        const ambiguous = await fetch(`${baseUrl}/api/keys/validate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ key: 'AIzaSyNew1234567890', keyId: 'key-a', provider: 'google' }),
        });
        assert.equal(ambiguous.status, 400);

        assert.equal(calls.length, 0, 'Zero provider calls after SSRF/reference/ambiguity rejections');

        // Official endpoint + owned keyId succeeds
        const validOfficial = await fetch(`${baseUrl}/api/keys/validate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({
            keyId: 'key-a',
            provider: 'google',
            baseUrl: 'https://generativelanguage.googleapis.com',
          }),
        });
        assert.equal(validOfficial.status, 200);
        const validJson = await validOfficial.json();
        assert.equal(validJson.valid, true);
        assert.equal(validJson.status, 'VALID');
        assert.equal(calls.length, 1);
      },
    );
  });

  // RC-04: Truthful Key Validation Classification (VALID / INVALID / UNVERIFIED)
  await runCase('RC-04: Key validation truthfully classifies VALID, INVALID, and all UNVERIFIED failure modes', async () => {
    const calls: Array<{ apiKey: string }> = [];
    await withTestServer(
      {
        jwtSecret: testSecret,
        llmService: createMockLlm(calls),
      },
      async (baseUrl) => {
        const validateWithKey = async (k: string) => {
          const r = await fetch(`${baseUrl}/api/keys/validate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
            body: JSON.stringify({ key: k, provider: 'google' }),
          });
          assert.equal(r.status, 200);
          const txt = await r.text();
          assert.equal(txt.includes(k), false, 'Response must never leak candidate key');
          return JSON.parse(txt);
        };

        const okData = await validateWithKey('AIzaSyVALID_KEY_0001');
        assert.equal(okData.valid, true);
        assert.equal(okData.status, 'VALID');
        assert.equal(okData.reasonCode, 'MODELS_DISCOVERED');
        assert.equal(okData.discoveredModels?.[0]?.id, 'gemini-3.8-flash');

        const invData = await validateWithKey('AIzaSyINVALID_KEY_0002');
        assert.equal(invData.valid, false);
        assert.equal(invData.status, 'INVALID');
        assert.equal(invData.reasonCode, 'INVALID_CREDENTIALS');

        const rateData = await validateWithKey('AIzaSyRATE_LIMIT_KEY_0003');
        assert.equal(rateData.valid, false);
        assert.equal(rateData.status, 'UNVERIFIED');
        assert.equal(rateData.reasonCode, 'RATE_LIMITED');

        // Critically: HTTP 500 must NEVER return valid: true!
        const err500Data = await validateWithKey('AIzaSyTRANSIENT_500_KEY_0004');
        assert.equal(err500Data.valid, false);
        assert.equal(err500Data.status, 'UNVERIFIED');
        assert.equal(err500Data.reasonCode, 'PROVIDER_ERROR');

        const timeoutData = await validateWithKey('AIzaSyTIMEOUT_ERR_KEY_0005');
        assert.equal(timeoutData.valid, false);
        assert.equal(timeoutData.status, 'UNVERIFIED');
        assert.equal(timeoutData.reasonCode, 'TIMEOUT');

        const netData = await validateWithKey('AIzaSyNETWORK_ERR_KEY_0006');
        assert.equal(netData.valid, false);
        assert.equal(netData.status, 'UNVERIFIED');
        assert.equal(netData.reasonCode, 'NETWORK_ERROR');

        const emptyData = await validateWithKey('AIzaSyEMPTY_LIST_KEY_0007');
        assert.equal(emptyData.valid, false);
        assert.equal(emptyData.status, 'UNVERIFIED');
        assert.equal(emptyData.reasonCode, 'EMPTY_MODEL_RESPONSE');

        const permData = await validateWithKey('AIzaSyPERMISSION_DENIED_0008');
        assert.equal(permData.valid, false);
        assert.equal(permData.status, 'UNVERIFIED');
        assert.equal(permData.reasonCode, 'PERMISSION_DENIED');

        const badReqData = await validateWithKey('AIzaSyARBITRARY_400_0009');
        assert.equal(badReqData.valid, false);
        assert.equal(badReqData.status, 'UNVERIFIED');
        assert.equal(badReqData.reasonCode, 'BAD_REQUEST');

        // Unsupported models.list falling back to countTokens probe returns VALID + suggestedModels (not fabricated models)
        const probeData = await validateWithKey('AIzaSyUNSUPPORTED_LIST_0010');
        assert.equal(probeData.valid, true);
        assert.equal(probeData.status, 'VALID');
        assert.equal(probeData.reasonCode, 'PROBE_VERIFIED');
        assert.deepEqual(probeData.discoveredModels, []);
        assert.ok(Array.isArray(probeData.suggestedModels) && probeData.suggestedModels.length > 0);
        assert.equal(probeData.models, undefined);
      },
    );
  });

  // RC-03: Shared Server Credential Governance
  await runCase('RC-03: Shared server key disabled by default; DB/decrypt failures fail closed; only authorized ADMIN allowed when enabled', async () => {
    const calls: Array<{ apiKey: string }> = [];
    const userState: Record<string, CallerGoogleKeyLookupResult> = {
      'user-a': { status: 'found', key: 'AIzaSyUserAOwnedKey1234567890' },
      'user-b': { status: 'not_found' },
      'user-db-err': { status: 'db_error', error: 'DB down' },
      'user-dec-err': { status: 'decrypt_error', error: 'Bad ciphertext' },
      'admin-1': { status: 'not_found' },
    };

    // Case 1: Shared key DISABLED (default)
    await withTestServer(
      {
        jwtSecret: testSecret,
        getEnvGeminiKey: () => 'AIzaSyServerSharedSecret99999',
        isSharedKeyEnabled: () => false,
        resolveCallerGoogleKeyRecord: async (userId) => userState[userId] ?? { status: 'not_found' },
        llmService: createMockLlm(calls),
      },
      async (baseUrl) => {
        const resA = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ prompt: 'cache' }),
        });
        assert.equal(resA.status, 200);
        assert.equal(calls[calls.length - 1]?.apiKey, 'AIzaSyUserAOwnedKey1234567890');

        const callsBefore = calls.length;
        const resB = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserB}` },
          body: JSON.stringify({ prompt: 'cache' }),
        });
        assert.equal(resB.status, 400);

        const resAdminBlocked = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenAdmin}` },
          body: JSON.stringify({ prompt: 'cache' }),
        });
        assert.equal(resAdminBlocked.status, 400);
        assert.equal(calls.length, callsBefore, 'Zero provider calls when shared key is disabled');
      },
    );

    // Case 2: Shared key ENABLED, but non-admin user & DB/decrypt errors still fail closed
    const tokenDbErr = await signToken({ id: 'user-db-err', role: 'ADMIN' });
    const tokenDecErr = await signToken({ id: 'user-dec-err', role: 'ADMIN' });
    await withTestServer(
      {
        jwtSecret: testSecret,
        getEnvGeminiKey: () => 'AIzaSyServerSharedSecret99999',
        isSharedKeyEnabled: () => true,
        resolveCallerGoogleKeyRecord: async (userId) => userState[userId] ?? { status: 'not_found' },
        llmService: createMockLlm(calls),
      },
      async (baseUrl) => {
        const callsBefore = calls.length;

        const regularUserRes = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserB}` },
          body: JSON.stringify({ prompt: 'cache' }),
        });
        assert.equal(regularUserRes.status, 403, 'Regular USER must not consume shared server key');

        const dbErrRes = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenDbErr}` },
          body: JSON.stringify({ prompt: 'cache' }),
        });
        assert.equal(dbErrRes.status, 503, 'DB lookup error must fail closed without falling back to shared key');

        const decErrRes = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenDecErr}` },
          body: JSON.stringify({ prompt: 'cache' }),
        });
        assert.equal(decErrRes.status, 422, 'Decrypt error must fail closed without falling back to shared key');

        assert.equal(calls.length, callsBefore, 'No hidden provider calls on unauthorized/failed credential lookup');

        // Explicitly authorized ADMIN succeeds with shared server key
        const adminRes = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenAdmin}` },
          body: JSON.stringify({ prompt: 'cache' }),
        });
        assert.equal(adminRes.status, 200);
        assert.equal(calls[calls.length - 1]?.apiKey, 'AIzaSyServerSharedSecret99999');
      },
    );
  });

  // RC-05: Truthful Media Generation & Redaction
  await runCase('RC-05 & Sec 14.3: Image validation enforces mime/bounds; video fails honestly (501) with zero fallback; secrets redacted', async () => {
    const calls: Array<{ apiKey: string }> = [];
    await withTestServer(
      {
        jwtSecret: testSecret,
        resolveCallerGoogleKeyRecord: async () => ({ status: 'found', key: 'AIzaSyUserAOwnedKey1234567890' }),
        llmService: createMockLlm(calls),
      },
      async (baseUrl) => {
        const imgOk = await fetch(`${baseUrl}/api/ai/generate-image`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ prompt: 'Architecture diagram' }),
        });
        assert.equal(imgOk.status, 200);
        assert.ok((await imgOk.json()).imageUrl.startsWith('data:image/png;base64,'));

        const imgBadMime = await fetch(`${baseUrl}/api/ai/generate-image`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ prompt: 'svg attempt', customKey: 'AIzaSyBAD_IMAGE_MIME_0001' }),
        });
        assert.equal(imgBadMime.status, 502);

        const imgMissing = await fetch(`${baseUrl}/api/ai/generate-image`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ prompt: 'missing', customKey: 'AIzaSyMISSING_IMAGE_0001' }),
        });
        assert.equal(imgMissing.status, 502);

        const imgHuge = await fetch(`${baseUrl}/api/ai/generate-image`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ prompt: 'huge', customKey: 'AIzaSyOVERSIZED_IMAGE_0001' }),
        });
        assert.equal(imgHuge.status, 502);

        const callsBeforeVid = calls.length;
        const vidRes = await fetch(`${baseUrl}/api/ai/generate-video`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ prompt: 'Orbit animation' }),
        });
        assert.equal(vidRes.status, 501);
        const vidBody = await vidRes.json();
        assert.equal(vidBody.supported, false);
        assert.equal(vidBody.status, 'DEFERRED');
        assert.equal(vidBody.videoUrl, undefined);
        assert.equal(calls.length, callsBeforeVid, 'Video endpoint must not call generateContent on Veo');

        const echoKey = 'AIzaSyECHO_SECRET_KEY_12345';
        const redRes = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ prompt: 'trigger error', customKey: echoKey }),
        });
        assert.equal(redRes.status, 502);
        const redText = await redRes.text();
        assert.equal(redText.includes(echoKey), false);
      },
    );
  });

  // Sec 14.1 & Client checkKey behavior
  await runCase('Sec 14.1 & RC-01/04 Client: geminiService rejects untrusted Google URL, prefers keyId, and fails closed unauthenticated', async () => {
    (globalThis as any).localStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
    };
    const { geminiService } = await import('../../client/services/geminiService.js');

    const unauth = await geminiService.checkKey('AIzaSyFakeUnauthKey1234567890');
    assert.equal(unauth.valid, false);
    assert.equal(unauth.status, 'UNVERIFIED');

    const ssrfClient = await geminiService.checkKey('AIzaSyFakeKey1234567890', 'google' as any, 'https://evil.example');
    assert.equal(ssrfClient.valid, false);
    assert.equal(ssrfClient.reasonCode, 'UNTRUSTED_ENDPOINT');

    // Verify stored Google checkKey omits raw key when keyId is provided
    (globalThis as any).localStorage = {
      getItem: (k: string) => (k === 'session' ? 'token-123' : null),
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
    };
    const origFetch = globalThis.fetch;
    let capturedBody: any = null;
    try {
      globalThis.fetch = (async (_url: any, init: any) => {
        capturedBody = JSON.parse(String(init?.body || '{}'));
        return new Response(
          JSON.stringify({ valid: false, status: 'UNVERIFIED', reasonCode: 'PROVIDER_ERROR', error: 'Upstream 500' }),
          { status: 200 },
        );
      }) as typeof fetch;

      const res = await geminiService.checkKey('AIzaSyRawStoredSecret12345', 'google' as any, undefined, 'key-stored-1');
      assert.equal(capturedBody.keyId, 'key-stored-1');
      assert.equal(capturedBody.key, undefined, 'Client checkKey must prefer keyId and omit raw stored Google key');
      assert.equal(res.valid, false);
      assert.equal(res.status, 'UNVERIFIED');
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as any).localStorage = {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
        clear: () => {},
      };
    }

    await assert.rejects(() => geminiService.enhancePrompt('hello world'), /Authentication required/i);
  });

  // FINAL-03: Missing role claim fails closed unless authoritative DB/resolver confirms ADMIN
  await runCase('FINAL-03: Token omitting role claim fails closed (403) on shared key unless authoritative resolver confirms ADMIN', async () => {
    const calls: Array<{ apiKey: string }> = [];
    const legacyNoRoleToken = await signToken({ id: 'legacy-admin-or-user', email: 'u@example.com' });

    await withTestServer(
      {
        jwtSecret: testSecret,
        getEnvGeminiKey: () => 'AIzaSyServerSharedSecret99999',
        isSharedKeyEnabled: () => true,
        resolveCallerGoogleKeyRecord: async () => ({ status: 'not_found' }),
        resolveCallerRole: async () => 'USER',
        llmService: createMockLlm(calls),
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${legacyNoRoleToken}` },
          body: JSON.stringify({ prompt: 'upgrade', role: 'ADMIN' }),
        });
        assert.equal(res.status, 403);
        assert.equal(calls.length, 0);
      },
    );

    await withTestServer(
      {
        jwtSecret: testSecret,
        getEnvGeminiKey: () => 'AIzaSyServerSharedSecret99999',
        isSharedKeyEnabled: () => true,
        resolveCallerGoogleKeyRecord: async () => ({ status: 'not_found' }),
        resolveCallerRole: async () => 'ADMIN',
        llmService: createMockLlm(calls),
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${legacyNoRoleToken}` },
          body: JSON.stringify({ prompt: 'upgrade' }),
        });
        assert.equal(res.status, 200);
        assert.equal(calls.length, 1);
      },
    );
  });

  // FINAL-05: Timeout aborts AbortSignal and concurrency slot remains held until slow operation settles
  await runCase('FINAL-05: Upstream timeout propagates AbortSignal and holds per-user slot until unsettled call settles', async () => {
    const observedSignals: AbortSignal[] = [];
    let releaseSlowOp: (() => void) | null = null;
    const slowSettlement = new Promise<void>((resolve) => {
      releaseSlowOp = resolve;
    });

    await withTestServer(
      {
        jwtSecret: testSecret,
        upstreamTimeoutMs: 40,
        maxConcurrentPerUser: 1,
        resolveCallerGoogleKeyRecord: async () => ({ status: 'found', key: 'AIzaSySlowSlotTestKey123456' }),
        llmService: {
          getTypeEnum: () => ({ OBJECT: 'OBJECT', STRING: 'STRING' }),
          getClient: () => ({
            models: {
              generateContent: async (params: any) => {
                const signal = params?.config?.abortSignal as AbortSignal | undefined;
                if (signal) observedSignals.push(signal);
                if (String(params?.contents || '').includes('slow-call')) {
                  await slowSettlement;
                }
                return { text: 'done' };
              },
            },
          }),
        },
      },
      async (baseUrl) => {
        // First request times out at 40ms while slowSettlement stays pending
        const timedOutRes = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ prompt: 'slow-call' }),
        });
        assert.equal(timedOutRes.status, 504);
        assert.equal(observedSignals.length, 1);
        assert.equal(observedSignals[0].aborted, true, 'Upstream AbortSignal must abort on timeout');

        // Immediately sending a second request while slow-call has NOT settled yet must return 429
        const blockedRes = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ prompt: 'fast-call' }),
        });
        assert.equal(blockedRes.status, 429, 'User slot must remain occupied until underlying operation settles');

        // Settle the slow call, allow microtask release, and verify slot recovers cleanly
        releaseSlowOp!();
        await new Promise((r) => setTimeout(r, 25));

        const recoveredRes = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ prompt: 'fast-call' }),
        });
        assert.equal(recoveredRes.status, 200);
      },
    );
  });

  // FINAL-02: Express /api/chat fails closed on unsupported provider or untrusted endpoint BEFORE key resolution or LLM init
  await runCase('FINAL-02: POST /api/chat rejects unsupported provider (ollama) and untrusted nvidia endpoint fail-closed', async () => {
    const prevJwt = process.env.JWT_SECRET;
    process.env.JWT_SECRET = testSecretRaw;
    const app = express();
    app.use(express.json());
    app.use('/api', chatRouter);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const unsupportedRes = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
        body: JSON.stringify({
          prompt: 'hello',
          provider: 'ollama',
          model: 'llama3.2',
          customBaseUrl: 'http://127.0.0.1:9999/v1',
        }),
      });
      assert.equal(unsupportedRes.status, 400);
      const unsupportedBody = await unsupportedRes.json();
      assert.equal(unsupportedBody.code, 'UNSUPPORTED_PROVIDER');
      assert.equal(unsupportedBody.provider, 'ollama');

      const untrustedRes = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
        body: JSON.stringify({
          prompt: 'hello',
          provider: 'nvidia',
          model: 'nvidia/nemotron-3-ultra-550b-a55b',
          customBaseUrl: 'http://127.0.0.1:9999/v1',
        }),
      });
      assert.equal(untrustedRes.status, 400);
      const untrustedBody = await untrustedRes.json();
      assert.equal(untrustedBody.code, 'UNTRUSTED_ENDPOINT');
      assert.equal(untrustedBody.provider, 'nvidia');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (prevJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwt;
    }
  });

  // FINAL-06: Isolated temp-directory fixture tests for build secret scanner (zero secret leakage in output)
  await runCase('FINAL-06: Build security scanner verifies required artifacts, sourcemaps, dist boundary, and sentinels without leaking values', () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'devgenie-scan-fixture-'));
    try {
      const makeFixture = (name: string) => {
        const root = path.join(tmpBase, name);
        fs.mkdirSync(path.join(root, 'dist', 'assets'), { recursive: true });
        fs.mkdirSync(path.join(root, 'server-build'), { recursive: true });
        fs.mkdirSync(path.join(root, 'api'), { recursive: true });
        fs.writeFileSync(path.join(root, 'dist', 'index.html'), '<html><body>app</body></html>', 'utf-8');
        fs.writeFileSync(path.join(root, 'dist', 'assets', 'index.js'), 'console.log("clean");', 'utf-8');
        fs.writeFileSync(path.join(root, 'server-build', 'server.cjs'), 'console.log("server");', 'utf-8');
        fs.writeFileSync(path.join(root, 'server-build', 'server.cjs.map'), '{"version":3,"sources":["server.ts"]}', 'utf-8');
        fs.writeFileSync(path.join(root, 'api', 'index.js'), 'export default function handler() {}', 'utf-8');
        return root;
      };

      const testSentinel = `CI_SENTINEL_${crypto.randomBytes(12).toString('hex')}`;
      const testMasterKey = crypto.randomBytes(32).toString('hex');
      const env = {
        CI_SENTINEL_SECRET: testSentinel,
        GEMINI_API_KEY: testSentinel,
        ENCRYPTION_MASTER_KEY: testMasterKey,
      };

      // 1. Clean fixture passes with sentinels required
      const cleanRoot = makeFixture('clean');
      const cleanRes = runBuildSecurityScan({ rootDir: cleanRoot, env, requireSentinels: true });
      assert.equal(cleanRes.ok, true);

      // 2. Missing required artifact (server.cjs.map) fails closed
      const missingMapRoot = makeFixture('missing-map');
      fs.unlinkSync(path.join(missingMapRoot, 'server-build', 'server.cjs.map'));
      const missingMapRes = runBuildSecurityScan({ rootDir: missingMapRoot, env, requireSentinels: true });
      assert.equal(missingMapRes.ok, false);
      assert.ok(missingMapRes.error?.includes('server.cjs.map'));

      // 3. Synthetic sentinel leak in dist/ fails & never echoes secret value
      const distLeakRoot = makeFixture('dist-leak');
      fs.writeFileSync(path.join(distLeakRoot, 'dist', 'assets', 'index.js'), `const k = "${testSentinel}";`, 'utf-8');
      const distLeakRes = runBuildSecurityScan({ rootDir: distLeakRoot, env, requireSentinels: true });
      assert.equal(distLeakRes.ok, false);
      assert.ok(distLeakRes.findings.some((f) => f.category === 'BROWSER_SECRET_LEAK'));
      assert.equal(JSON.stringify(distLeakRes).includes(testSentinel), false);

      // 4. Secret embedded in server.cjs.map fails closed & never echoes secret value
      const mapLeakRoot = makeFixture('map-leak');
      fs.writeFileSync(
        path.join(mapLeakRoot, 'server-build', 'server.cjs.map'),
        `{"version":3,"sourcesContent":["const m='${testMasterKey}';"]}`,
        'utf-8',
      );
      const mapLeakRes = runBuildSecurityScan({ rootDir: mapLeakRoot, env, requireSentinels: true });
      assert.equal(mapLeakRes.ok, false);
      assert.ok(mapLeakRes.findings.some((f) => f.category === 'SOURCEMAP_EMBEDDED_SECRET'));
      assert.equal(JSON.stringify(mapLeakRes).includes(testMasterKey), false);

      // 5. Forbidden server bundle placed in dist/ fails closed
      const boundaryRoot = makeFixture('boundary');
      fs.writeFileSync(path.join(boundaryRoot, 'dist', 'server.cjs'), 'module.exports = {};', 'utf-8');
      const boundaryRes = runBuildSecurityScan({ rootDir: boundaryRoot, env, requireSentinels: true });
      assert.equal(boundaryRes.ok, false);
      assert.ok(boundaryRes.findings.some((f) => f.category === 'PUBLIC_ARTIFACT_BOUNDARY'));

      // 6. --require-sentinels fails closed when sentinel env vars are absent
      const noSentinelRes = runBuildSecurityScan({ rootDir: cleanRoot, env: {}, requireSentinels: true });
      assert.equal(noSentinelRes.ok, false);
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  console.log(`\nSecurity Regression Summary: total=${results.length}, passed=${passedCount}, failed=${failedCount}`);
  if (failedCount > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('\nP01-A-01 SECURITY REGRESSION SUITE CRASHED:', err);
  process.exit(1);
});
