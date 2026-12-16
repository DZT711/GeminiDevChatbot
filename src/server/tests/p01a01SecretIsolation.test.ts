import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import * as jose from 'jose';
import { createKeyAndAiHelperRouter, redactSecretFromText } from '../controllers/KeyAndAiHelperController.js';

const ROOT_DIR = process.cwd();

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

async function runTests() {
  console.log('Running P01-A-01 Client Secret Removal & Build Sanitization regression suite...');

  // 1. Vite config must not embed GEMINI_API_KEY or loadEnv secret defines
  const viteConfig = fs.readFileSync(path.join(ROOT_DIR, 'vite.config.ts'), 'utf-8');
  assert.equal(/GEMINI_API_KEY/.test(viteConfig), false, 'vite.config.ts must not reference GEMINI_API_KEY');
  assert.equal(/\bloadEnv\b/.test(viteConfig), false, 'vite.config.ts must not load private .env vars into bundle defines');
  assert.equal(/define\s*:/.test(viteConfig), false, 'vite.config.ts must not inject process.env secrets via define');
  console.log('  PASS [1] vite.config.ts free of secret define injection');

  // 2. Client source tree must contain zero @google/genai imports or GEMINI_API_KEY env reads
  const clientFiles = walkFiles(path.join(ROOT_DIR, 'src', 'client')).filter((f) => /\.(ts|tsx|js|jsx)$/.test(f));
  assert.ok(clientFiles.length > 0, 'Expected client source files under src/client');
  for (const filePath of clientFiles) {
    const content = fs.readFileSync(filePath, 'utf-8');
    const rel = path.relative(ROOT_DIR, filePath);
    assert.equal(/@google\/genai/.test(content), false, `Client file ${rel} must not import @google/genai`);
    assert.equal(/\bGoogleGenAI\b/.test(content), false, `Client file ${rel} must not instantiate GoogleGenAI`);
    assert.equal(/GEMINI_API_KEY/.test(content), false, `Client file ${rel} must not reference GEMINI_API_KEY`);
  }

  const geminiServiceContent = fs.readFileSync(path.join(ROOT_DIR, 'src', 'client', 'services', 'geminiService.ts'), 'utf-8');
  assert.equal(/\bgetAI\s*\(/.test(geminiServiceContent), false, 'geminiService.ts must not define getAI()');
  assert.equal(/\baiInstance\b/.test(geminiServiceContent), false, 'geminiService.ts must not hold aiInstance');
  assert.ok(geminiServiceContent.includes('/api/keys/validate'), 'geminiService.ts must validate keys via /api/keys/validate');
  assert.ok(geminiServiceContent.includes('/api/ai/enhance-prompt'), 'geminiService.ts must route enhancePrompt via /api/ai/enhance-prompt');
  console.log(`  PASS [2] Verified ${clientFiles.length} src/client files contain zero @google/genai or GEMINI_API_KEY references`);

  // 3. Public asset directory hygiene: zero internal prompt files or .env files
  const publicFiles = walkFiles(path.join(ROOT_DIR, 'public')).map((f) => path.relative(ROOT_DIR, f));
  for (const rel of publicFiles) {
    assert.equal(/Paste_/i.test(rel), false, `public/ must not contain internal prompt file: ${rel}`);
    assert.equal(/aistudio/i.test(rel), false, `public/ must not contain aistudio prompt dump dir: ${rel}`);
    assert.equal(/\.env/i.test(path.basename(rel)), false, `public/ must not contain env file: ${rel}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'docs', 'archive', 'aistudio')), 'Relocated historical prompts must exist in docs/archive/aistudio');
  console.log('  PASS [3] public/ directory clean and historical prompts safely relocated to docs/archive/aistudio');

  // 4. Secret redaction helper check
  const sampleSecret = 'AIzaSyTestFakeSecretValue1234567890';
  const redacted = redactSecretFromText(`Upstream error with key ${sampleSecret} failed`, sampleSecret);
  assert.equal(redacted.includes(sampleSecret), false, 'redactSecretFromText must strip raw secret values');
  console.log('  PASS [4] Secret redaction strips sensitive values from error telemetry');

  // 5. Express integration tests for POST /api/keys/validate & /api/ai/*
  const testSecret = new TextEncoder().encode('test-jwt-secret-for-p01a01-regression-only');
  const signToken = async (id: string) =>
    await new jose.SignJWT({ id, role: 'USER' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('10m')
      .sign(testSecret);

  const tokenA = await signToken('user-a');
  const tokenB = await signToken('user-b');

  const keyCalls: Array<{ apiKey: string; baseUrl?: string; provider?: string }> = [];
  const router = createKeyAndAiHelperRouter({
    jwtSecret: testSecret,
    getEnvGeminiKey: () => 'AIzaSyServerSideControlledKeyOnly999999',
    resolveOwnedKeyById: async (userId: string, keyId: string) => {
      if (userId === 'user-a' && keyId === 'key-a') return 'AIzaSyUserAOwnedKey1234567890';
      if (userId === 'user-b' && keyId === 'key-b') return 'AIzaSyUserBOwnedKey0987654321';
      return undefined;
    },
    resolveCallerGoogleKey: async (userId: string) => {
      if (userId === 'user-a') return 'AIzaSyUserAOwnedKey1234567890';
      return undefined;
    },
    llmService: {
      getTypeEnum: () => ({ OBJECT: 'OBJECT', STRING: 'STRING' }),
      getClient: (apiKey: string, baseUrl?: string, provider?: string) => {
        keyCalls.push({ apiKey, baseUrl, provider });
        return {
          models: {
            list: async () => {
              if (apiKey.includes('INVALID')) {
                const err: any = new Error(`API_KEY_INVALID for ${apiKey}`);
                err.status = 400;
                throw err;
              }
              if (apiKey.includes('FALLBACK_COUNT')) {
                const err: any = new Error('models.list transient hiccup');
                err.status = 503;
                throw err;
              }
              if (apiKey.includes('TRANSIENT_500')) {
                const err: any = new Error('Internal error encountered');
                err.status = 500;
                throw err;
              }
              return {
                async *[Symbol.asyncIterator]() {
                  yield {
                    name: 'models/gemini-3.8-flash',
                    displayName: 'Gemini 3.8 Flash',
                    description: 'Fast test model',
                    supportedGenerationMethods: ['generateContent'],
                  };
                },
              };
            },
            countTokens: async () => {
              if (apiKey.includes('TRANSIENT_500')) {
                const err: any = new Error('Internal error encountered');
                err.status = 500;
                throw err;
              }
              return { totalTokens: 1 };
            },
            generateContent: async (params: any) => {
              if (params?.config?.responseMimeType === 'application/json') {
                return {
                  text: JSON.stringify({
                    name: 'Security Reviewer',
                    description: 'Reviews boundaries',
                    systemPrompt: 'Audit inputs carefully.',
                    icon: 'Shield',
                  }),
                };
              }
              if (params.model === 'gemini-3.1-flash-image') {
                return {
                  candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AQID' } }] } }],
                };
              }
              if (params.model === 'veo-3.1-lite-generate-preview') {
                return {
                  candidates: [{ content: { parts: [{ inlineData: { mimeType: 'video/mp4', data: 'BAUG' } }] } }],
                };
              }
              if (params.model === 'gemini-3.1-flash-lite' && apiKey.includes('ECHO_SECRET')) {
                throw new Error(`Simulated upstream failure echoing ${apiKey}`);
              }
              return { text: `ok:${params.model}` };
            },
          },
        };
      },
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api', router);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 5a. Unauthenticated requests rejected (401)
    const unauthValidate = await fetch(`${baseUrl}/api/keys/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'AIzaSyAnyKey1234567890', provider: 'google' }),
    });
    assert.equal(unauthValidate.status, 401, 'Unauthenticated /api/keys/validate must fail closed with 401');

    // URL query token must not authenticate
    const queryTokenRes = await fetch(`${baseUrl}/api/keys/validate?token=${encodeURIComponent(tokenA)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'AIzaSyAnyKey1234567890', provider: 'google' }),
    });
    assert.equal(queryTokenRes.status, 401, 'URL query ?token= must NOT authenticate /api/keys/validate');

    // 5b. Empty key rejected (400)
    const emptyRes = await fetch(`${baseUrl}/api/keys/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ provider: 'google' }),
    });
    assert.equal(emptyRes.status, 400);

    // 5c. Cross-tenant keyId ownership blocked (User A cannot validate User B's keyId)
    const callsBeforeCross = keyCalls.length;
    const crossTenantRes = await fetch(`${baseUrl}/api/keys/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ keyId: 'key-b', provider: 'google' }),
    });
    assert.equal(crossTenantRes.status, 404, 'Cross-tenant keyId validation must be rejected');
    assert.equal(keyCalls.length, callsBeforeCross, 'Upstream LLM client must not be called on cross-tenant keyId');

    // 5d. Same-tenant keyId validation succeeds using caller's owned key
    const ownKeyRes = await fetch(`${baseUrl}/api/keys/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ keyId: 'key-a', provider: 'google' }),
    });
    assert.equal(ownKeyRes.status, 200);
    const ownKeyData = await ownKeyRes.json();
    assert.equal(ownKeyData.valid, true);
    assert.equal(ownKeyData.models?.[0]?.id, 'gemini-3.8-flash');
    assert.equal(keyCalls[keyCalls.length - 1]?.apiKey, 'AIzaSyUserAOwnedKey1234567890');

    // 5e. Explicit invalid key returns valid:false and zero key leakage
    const rawInvalid = 'AIzaSyINVALIDProbeSecret998877';
    const invalidRes = await fetch(`${baseUrl}/api/keys/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ key: rawInvalid, provider: 'google' }),
    });
    assert.equal(invalidRes.status, 200);
    const invalidText = await invalidRes.text();
    assert.equal(invalidText.includes(rawInvalid), false, 'Validation error must never leak raw key');
    assert.equal(JSON.parse(invalidText).valid, false);

    // 5f. Transient 500 internal error accepted with warning
    const transientRes = await fetch(`${baseUrl}/api/keys/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ key: 'AIzaSyTRANSIENT_500_Key12345', provider: 'google' }),
    });
    const transientData = await transientRes.json();
    assert.equal(transientData.valid, true);
    assert.ok(String(transientData.warning || '').includes('500'));

    // 5g. AI helper endpoints enforce auth and serve User A/B properly without cross-user key bleed
    for (const ep of ['/api/ai/enhance-prompt', '/api/ai/autocomplete', '/api/ai/create-skill', '/api/ai/generate-image', '/api/ai/generate-video']) {
      const unauthAi = await fetch(`${baseUrl}${ep}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'test', description: 'test' }),
      });
      assert.equal(unauthAi.status, 401, `Unauthenticated ${ep} must reject with 401`);
    }

    // User B has no DB key -> falls back ONLY to controlled server env key, never User A's key
    const enhanceResB = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ prompt: 'Build a cache' }),
    });
    assert.equal(enhanceResB.status, 200);
    assert.equal(keyCalls[keyCalls.length - 1]?.apiKey, 'AIzaSyServerSideControlledKeyOnly999999');

    // Secret redaction when customKey causes upstream exception
    const echoSecret = 'AIzaSyECHO_SECRETSecret999';
    const redactedErrRes = await fetch(`${baseUrl}/api/ai/enhance-prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ prompt: 'test error redaction', customKey: echoSecret }),
    });
    assert.equal(redactedErrRes.status, 502);
    const redactedErrBody = await redactedErrRes.text();
    assert.equal(redactedErrBody.includes(echoSecret), false, 'AI helper errors must redact candidate secret');

    const skillRes = await fetch(`${baseUrl}/api/ai/create-skill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ description: 'Security auditor skill' }),
    });
    assert.equal(skillRes.status, 200);
    const skillJson = await skillRes.json();
    assert.equal(skillJson.skill?.isCustom, true);

    const imgRes = await fetch(`${baseUrl}/api/ai/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ prompt: 'Architecture diagram' }),
    });
    assert.equal(imgRes.status, 200);
    assert.ok((await imgRes.json()).imageUrl.startsWith('data:image/png;base64,'));

    const vidRes = await fetch(`${baseUrl}/api/ai/generate-video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ prompt: 'Data flow animation' }),
    });
    assert.equal(vidRes.status, 200);
    assert.ok((await vidRes.json()).videoUrl.startsWith('data:video/mp4;base64,'));

    console.log('  PASS [5] Authenticated /api/keys/validate and /api/ai/* endpoints enforce auth, ownership, and key redaction');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // 6. Client geminiService fail-closed check when unauthenticated (no browser SDK fallback)
  (globalThis as any).localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
  };
  const { geminiService } = await import('../../client/services/geminiService.js');
  const unauthCheck = await geminiService.checkKey('AIzaSyFakeUnauthKey1234567890');
  assert.equal(unauthCheck.valid, false, 'geminiService.checkKey must fail closed without session token');
  await assert.rejects(() => geminiService.enhancePrompt('hello world'), /Authentication required/i);
  await assert.rejects(() => geminiService.createSkillFromPrompt('security helper'), /Authentication required/i);
  await assert.rejects(() => geminiService.generateImage('robot'), /Authentication required/i);
  await assert.rejects(() => geminiService.generateVideo('motion'), /Authentication required/i);
  assert.equal(await geminiService.generateAutocomplete('const x = '), '');
  console.log('  PASS [6] geminiService fails closed when unauthenticated without browser SDK fallback');

  // 7. Build output check (if dist/ & api/index.js exist)
  const distDir = path.join(ROOT_DIR, 'dist');
  const apiIndex = path.join(ROOT_DIR, 'api', 'index.js');
  if (fs.existsSync(distDir)) {
    const distFiles = walkFiles(distDir);
    for (const df of distFiles) {
      const rel = path.relative(ROOT_DIR, df);
      assert.equal(/Paste_/i.test(rel), false, `dist/ must not contain prompt dump file: ${rel}`);
      assert.equal(/aistudio/i.test(rel), false, `dist/ must not contain aistudio artifact: ${rel}`);
      if (/\.(js|css|html|map)$/.test(df) && !rel.endsWith('server.cjs') && !rel.endsWith('server.cjs.map')) {
        const content = fs.readFileSync(df, 'utf-8');
        assert.equal(content.includes('GoogleGenAI'), false, `Client bundle ${rel} must not contain GoogleGenAI`);
        assert.equal(content.includes('GEMINI_API_KEY'), false, `Client bundle ${rel} must not contain GEMINI_API_KEY`);
        assert.equal(/AIza[0-9A-Za-z_-]{20,}/.test(content), false, `Client bundle ${rel} must not contain Google API key patterns`);
      }
    }
    console.log(`  PASS [7] Verified built dist/ client assets (${distFiles.length} files) clean of secrets and @google/genai`);
  }
  if (fs.existsSync(apiIndex)) {
    const apiContent = fs.readFileSync(apiIndex, 'utf-8');
    assert.equal(/AIza[0-9A-Za-z_-]{20,}/.test(apiContent), false, 'api/index.js must not contain hardcoded Google API keys');
    assert.equal(apiContent.includes('SENTINEL_P01_A_01'), false, 'api/index.js must not embed sentinel secret');
    console.log('  PASS [8] Verified api/index.js clean of hardcoded credentials');
  }

  console.log('\nALL P01-A-01 REGRESSION CHECKS PASSED.');
}

runTests().catch((err) => {
  console.error('\nP01-A-01 REGRESSION SUITE FAILED:', err);
  process.exit(1);
});
