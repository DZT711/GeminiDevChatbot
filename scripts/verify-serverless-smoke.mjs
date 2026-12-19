import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as jose from 'jose';

function assertSanitizedJsonResponse(text, forbiddenValues = []) {
  assert.equal(/node_modules/i.test(text), false, 'Response must not expose node_modules paths');
  assert.equal(/\/app\/applet/i.test(text), false, 'Response must not expose server workspace root paths');
  assert.equal(/^\s*at\s+.*:\d+:\d+/m.test(text), false, 'Response must not expose stack traces');
  assert.equal(/DrizzleQueryError|Failed query:/i.test(text), false, 'Response must not expose SQL dumps');
  for (const val of forbiddenValues) {
    if (val) {
      assert.equal(text.includes(val), false, 'Response must not leak server secrets');
    }
  }
}

export async function runServerlessSmokeCheck(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const apiEntry = path.join(rootDir, 'api', 'index.js');
  const serverCjs = path.join(rootDir, 'server-build', 'server.cjs');
  const distHtml = path.join(rootDir, 'dist', 'index.html');

  for (const artifact of [apiEntry, serverCjs, distHtml]) {
    assert.ok(fs.existsSync(artifact), `Missing built artifact for smoke check: ${path.relative(rootDir, artifact)}`);
  }

  // Offline environment setup (no DB, no E2B key, execution disabled)
  const syntheticJwt = crypto.randomBytes(32).toString('hex');
  const syntheticMaster = crypto.randomBytes(32).toString('hex');
  const prevEnv = {
    JWT_SECRET: process.env.JWT_SECRET,
    ENCRYPTION_MASTER_KEY: process.env.ENCRYPTION_MASTER_KEY,
    USE_EXECUTION_TOOLS: process.env.USE_EXECUTION_TOOLS,
    SANDBOX_PROVIDER: process.env.SANDBOX_PROVIDER,
    ALLOW_SHARED_SERVER_GEMINI_KEY: process.env.ALLOW_SHARED_SERVER_GEMINI_KEY,
    DATABASE_URL: process.env.DATABASE_URL,
    E2B_API_KEY: process.env.E2B_API_KEY,
  };

  process.env.JWT_SECRET = syntheticJwt;
  process.env.ENCRYPTION_MASTER_KEY = syntheticMaster;
  process.env.USE_EXECUTION_TOOLS = 'false';
  process.env.SANDBOX_PROVIDER = 'e2b';
  process.env.ALLOW_SHARED_SERVER_GEMINI_KEY = 'false';
  delete process.env.DATABASE_URL;
  delete process.env.E2B_API_KEY;

  try {
    // Verify E2B packages can be imported & required in Node 22 without ESM/CJS mismatch
    const require = createRequire(import.meta.url);
    const e2bEsm = await import('@e2b/code-interpreter');
    const e2bCoreEsm = await import('e2b');
    const e2bCjs = require('@e2b/code-interpreter');
    const e2bCoreCjs = require('e2b');
    assert.ok(e2bEsm && (e2bEsm.Sandbox || e2bEsm.default), '@e2b/code-interpreter ESM export must resolve');
    assert.ok(e2bCoreEsm && (e2bCoreEsm.Sandbox || e2bCoreEsm.default), 'e2b ESM export must resolve');
    assert.ok(e2bCjs && (e2bCjs.Sandbox || e2bCjs.default), '@e2b/code-interpreter CJS export must resolve');
    assert.ok(e2bCoreCjs && (e2bCoreCjs.Sandbox || e2bCoreCjs.default), 'e2b CJS export must resolve');

    // Load serverless ESM artifact cleanly
    const mod = await import(`${pathToFileURL(apiEntry).href}?smoke=${Date.now()}`);
    const app = mod.default;
    assert.equal(typeof app, 'function', 'api/index.js default export must be an Express app handler');

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const token = await new jose.SignJWT({ id: 'smoke-user-1', role: 'USER' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(syntheticJwt));

    try {
      // 1. Health endpoint
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = await healthRes.json();
      assert.equal(healthJson.status, 'ok');

      // 2. Unauthenticated workspace capabilities returns 401 sanitized JSON
      const unauthCapRes = await fetch(`${baseUrl}/api/workspace/capabilities`);
      assert.equal(unauthCapRes.status, 401);
      const unauthCapText = await unauthCapRes.text();
      assertSanitizedJsonResponse(unauthCapText, [syntheticJwt, syntheticMaster]);
      const unauthCapJson = JSON.parse(unauthCapText);
      assert.equal(unauthCapJson.code, 'UNAUTHENTICATED');
      assert.ok(typeof unauthCapJson.correlationId === 'string' && unauthCapJson.correlationId.length > 0);

      // 3. Authenticated workspace capabilities returns honest EXECUTION_DISABLED
      const capRes = await fetch(`${baseUrl}/api/workspace/capabilities`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(capRes.status, 200);
      const capJson = await capRes.json();
      assert.ok(capJson && typeof capJson.health === 'object', 'Expected capabilities response to include health object');
      assert.equal(capJson.health.enabled, false);
      assert.equal(capJson.health.healthy, false);
      assert.equal(capJson.health.code, 'EXECUTION_DISABLED');

      // 4. Authed /api/execute fails closed cleanly with sanitized JSON + correlationId
      const execRes = await fetch(`${baseUrl}/api/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ code: 'print(1)', language: 'python' }),
      });
      assert.equal(execRes.status, 503);
      const execText = await execRes.text();
      assertSanitizedJsonResponse(execText, [syntheticJwt, syntheticMaster]);
      const execJson = JSON.parse(execText);
      assert.equal(execJson.code, 'EXECUTION_DISABLED');
      assert.ok(typeof execJson.correlationId === 'string' && execJson.correlationId.length > 0);

      // 5. Authed /api/workspace/command fails closed cleanly with sanitized JSON + correlationId
      const cmdRes = await fetch(`${baseUrl}/api/workspace/command`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ command: 'echo ok' }),
      });
      assert.equal(cmdRes.status, 503);
      const cmdText = await cmdRes.text();
      assertSanitizedJsonResponse(cmdText, [syntheticJwt, syntheticMaster]);
      const cmdJson = JSON.parse(cmdText);
      assert.equal(cmdJson.code, 'EXECUTION_DISABLED');
      assert.ok(typeof cmdJson.correlationId === 'string' && cmdJson.correlationId.length > 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    console.log('SERVERLESS ARTIFACT SMOKE VERIFICATION PASSED:');
    console.log('  - Loaded api/index.js offline (USE_EXECUTION_TOOLS=false, SANDBOX_PROVIDER=e2b, no DB/E2B_API_KEY)');
    console.log('  - Verified /api/health (200), unauth /api/workspace/capabilities (401), authed capabilities (EXECUTION_DISABLED)');
    console.log('  - Verified fail-closed sanitized responses on POST /api/execute & POST /api/workspace/command');
    console.log('  - Verified @e2b/code-interpreter & e2b ESM + CJS module compatibility in Node 22');
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  runServerlessSmokeCheck().catch((err) => {
    console.error('SERVERLESS ARTIFACT SMOKE CHECK FAILED:', err);
    process.exit(1);
  });
}
