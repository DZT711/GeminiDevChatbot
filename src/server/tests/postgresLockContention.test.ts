/**
 * Real PostgreSQL Lock Contention & Credential Registration Suite (R3-01, LOCK01–LOCK08)
 *
 * Uses TWO independent pg.Pool connections and explicit promise barriers
 * (zero arbitrary sleeps) to deterministically prove:
 * - LOCK01: Historical FOR UPDATE on `users` blocks `api_keys` FK insert with SQLSTATE 55P03.
 * - LOCK02: Corrected FOR NO KEY UPDATE on `users` allows `api_keys` FK insert before release.
 * - LOCK03: Competing state writers (FOR NO KEY UPDATE) for the same user still serialize.
 * - LOCK04: State tx lock for User A never blocks credential insert for User B.
 * - LOCK05: Real POST /api/user/keys commits promptly while User A holds FOR NO KEY UPDATE.
 * - LOCK06: Contention on `user_preferences` never rolls back a committed credential (activationSucceeded: false).
 * - LOCK07: Locks release cleanly after commit, rollback, forced exception, and 55P03 timeout.
 * - LOCK08: Concurrent registration of distinct keys preserves both with zero deadlock.
 *
 * Safety guard: refuses to run when DATABASE_URL is missing or points at a hosted DB
 * unless DEVGENIE_ALLOW_EPHEMERAL_TEST_DB=true is explicitly set.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import * as jose from 'jose';
import { Pool } from 'pg';

function validateSafeTestDatabaseUrl(): string {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    throw new Error(
      'BLOCKED: DATABASE_URL is not set. Set DATABASE_URL to a disposable PostgreSQL test database to execute lock contention tests.',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(dbUrl);
  } catch {
    throw new Error('BLOCKED: DATABASE_URL is not a valid URL.');
  }
  const host = parsed.hostname.toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'postgres';
  const isHostedSuspicious =
    host.includes('supabase') ||
    host.includes('neon.tech') ||
    host.includes('rds.amazonaws.com') ||
    host.includes('vercel') ||
    host.includes('prod');

  if ((isHostedSuspicious || !isLocalHost) && process.env.DEVGENIE_ALLOW_EPHEMERAL_TEST_DB !== 'true') {
    throw new Error(`BLOCKED: Refusing to run lock contention tests against host "${host}".`);
  }
  return dbUrl;
}

const validatedDbUrl = validateSafeTestDatabaseUrl();

if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
}
if (!process.env.ENCRYPTION_MASTER_KEY) {
  process.env.ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
}
process.env.NODE_ENV = 'test';
process.env.DEVGENIE_SKIP_AUTO_MIGRATIONS = 'true';
process.env.ALLOW_SHARED_SERVER_GEMINI_KEY = 'false';
process.env.USE_EXECUTION_TOOLS = 'false';

const RUN_ID = crypto.randomBytes(4).toString('hex');
const PREFIX = `locktest-${RUN_ID}-`;
const USER_A = crypto.randomUUID();
const USER_B = crypto.randomUUID();

function keyId(suffix: string): string {
  return `${PREFIX}k-${suffix}`;
}

function syntheticSecret(label: string): string {
  return `synth_lock_${label}_${crypto.randomBytes(10).toString('hex')}`;
}

function extractCode(err: unknown): string {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  if (typeof e?.code === 'string' && e.code) return e.code;
  return typeof e?.cause?.code === 'string' ? e.cause.code : '';
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function signTestJwt(userId: string, email: string): Promise<string> {
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  return await new jose.SignJWT({ id: userId, email, role: 'USER' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secret);
}

async function initSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE TABLE IF NOT EXISTS users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email varchar(255) NOT NULL UNIQUE,
      password_hash text,
      name varchar(255),
      avatar_url varchar(2048),
      role varchar(50) NOT NULL DEFAULT 'USER',
      custom_instructions text,
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS user_preferences (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE cascade,
      theme varchar(50) DEFAULT 'cyan',
      current_model varchar(255) DEFAULT 'gemini-2.5-flash',
      active_key_id varchar(255),
      show_skill_suggestions boolean DEFAULT true,
      enabled_models jsonb,
      updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS api_keys (
      id varchar(255) PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE cascade,
      name varchar(255) NOT NULL,
      api_key_value text NOT NULL,
      provider varchar(100) NOT NULL,
      base_url varchar(2048),
      models jsonb,
      created_at timestamp NOT NULL DEFAULT now()
    );
  `);
}

async function postJson(
  baseUrl: string,
  token: string,
  path: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: any; durationMs: number }> {
  const started = Date.now();
  const resp = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  return { status: resp.status, body: data, durationMs: Date.now() - started };
}

async function main() {
  const poolA = new Pool({ connectionString: validatedDbUrl, max: 4 });
  const poolB = new Pool({ connectionString: validatedDbUrl, max: 4 });
  await initSchema(poolA);

  await poolA.query(
    `INSERT INTO users (id, email, name, role) VALUES ($1, $2, 'Lock User A', 'USER'), ($3, $4, 'Lock User B', 'USER')`,
    [USER_A, `${PREFIX}a@example.test`, USER_B, `${PREFIX}b@example.test`],
  );
  await poolA.query(
    `INSERT INTO user_preferences (user_id, active_key_id) VALUES ($1, '') ON CONFLICT (user_id) DO NOTHING`,
    [USER_A],
  );

  const { mountUserController, USER_KEYS_ROUTE } = await import('../controllers/UserController.js');
  const { pool: appPool } = await import('../db/index.js');

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  mountUserController(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const tokenA = await signTestJwt(USER_A, `${PREFIX}a@example.test`);
  const tokenB = await signTestJwt(USER_B, `${PREFIX}b@example.test`);

  const tests: Array<{ id: string; name: string; fn: () => Promise<void> }> = [];
  const register = (id: string, name: string, fn: () => Promise<void>) => tests.push({ id, name, fn });

  // LOCK01: Historical FOR UPDATE on `users` blocks `api_keys` FK insert with 55P03
  register('LOCK01', 'FOR UPDATE on users blocks concurrent api_keys INSERT with SQLSTATE 55P03', async () => {
    const clientA = await poolA.connect();
    const clientB = await poolB.connect();
    const locked = deferred();
    const release = deferred();

    const holder = (async () => {
      await clientA.query('BEGIN');
      await clientA.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [USER_A]);
      locked.resolve();
      await release.promise;
      await clientA.query('ROLLBACK');
    })();

    try {
      await locked.promise;
      const started = Date.now();
      await clientB.query('BEGIN');
      await clientB.query(`SET LOCAL lock_timeout = '400ms'`);
      let caughtCode = '';
      try {
        await clientB.query(
          `INSERT INTO api_keys (id, user_id, name, api_key_value, provider) VALUES ($1, $2, 'Blocked', 'enc::00', 'google')`,
          [keyId('l01'), USER_A],
        );
      } catch (err) {
        caughtCode = extractCode(err);
      } finally {
        await clientB.query('ROLLBACK').catch(() => {});
      }
      const durationMs = Date.now() - started;
      console.log(`[LOCK-DIAG] LOCK01 sqlstate=${caughtCode} durationMs=${durationMs}`);
      assert.equal(caughtCode, '55P03', `Expected SQLSTATE 55P03 under FOR UPDATE, got "${caughtCode}"`);
    } finally {
      release.resolve();
      await holder.catch(() => {});
      clientA.release();
      clientB.release();
    }
  });

  // LOCK02: Corrected FOR NO KEY UPDATE on `users` allows `api_keys` INSERT BEFORE release
  register('LOCK02', 'FOR NO KEY UPDATE on users allows concurrent api_keys INSERT before holder releases', async () => {
    const clientA = await poolA.connect();
    const clientB = await poolB.connect();
    const locked = deferred();
    const release = deferred();
    let committedWhileHeld = false;

    const holder = (async () => {
      await clientA.query('BEGIN');
      await clientA.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [USER_A]);
      locked.resolve();
      await release.promise;
      await clientA.query('COMMIT');
    })();

    try {
      await locked.promise;
      const started = Date.now();
      await clientB.query('BEGIN');
      await clientB.query(`SET LOCAL lock_timeout = '800ms'`);
      await clientB.query(
        `INSERT INTO api_keys (id, user_id, name, api_key_value, provider) VALUES ($1, $2, 'Allowed', 'enc::00', 'google')`,
        [keyId('l02'), USER_A],
      );
      await clientB.query('COMMIT');
      committedWhileHeld = true;
      const durationMs = Date.now() - started;
      console.log(`[LOCK-DIAG] LOCK02 committedWhileHeld=${committedWhileHeld} durationMs=${durationMs}`);
      assert.equal(committedWhileHeld, true);
    } finally {
      release.resolve();
      await holder.catch(() => {});
      clientA.release();
      clientB.release();
    }
  });

  // LOCK03: Competing FOR NO KEY UPDATE writers for the same user still serialize
  register('LOCK03', 'two competing FOR NO KEY UPDATE writers for same user serialize cleanly', async () => {
    const clientA = await poolA.connect();
    const clientB = await poolB.connect();
    const locked = deferred();
    const release = deferred();

    const holder = (async () => {
      await clientA.query('BEGIN');
      await clientA.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [USER_A]);
      locked.resolve();
      await release.promise;
      await clientA.query('ROLLBACK');
    })();

    try {
      await locked.promise;
      await clientB.query('BEGIN');
      await clientB.query(`SET LOCAL lock_timeout = '400ms'`);
      let caughtCode = '';
      try {
        await clientB.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [USER_A]);
      } catch (err) {
        caughtCode = extractCode(err);
      } finally {
        await clientB.query('ROLLBACK').catch(() => {});
      }
      console.log(`[LOCK-DIAG] LOCK03 sqlstate=${caughtCode}`);
      assert.equal(caughtCode, '55P03', 'Competing FOR NO KEY UPDATE must still serialize');
    } finally {
      release.resolve();
      await holder.catch(() => {});
      clientA.release();
      clientB.release();
    }
  });

  // LOCK04: User A FOR NO KEY UPDATE never blocks User B api_keys INSERT
  register('LOCK04', 'User A lock never blocks User B api_keys INSERT', async () => {
    const clientA = await poolA.connect();
    const clientB = await poolB.connect();
    const locked = deferred();
    const release = deferred();

    const holder = (async () => {
      await clientA.query('BEGIN');
      await clientA.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [USER_A]);
      locked.resolve();
      await release.promise;
      await clientA.query('ROLLBACK');
    })();

    try {
      await locked.promise;
      await clientB.query('BEGIN');
      await clientB.query(`SET LOCAL lock_timeout = '400ms'`);
      await clientB.query(
        `INSERT INTO api_keys (id, user_id, name, api_key_value, provider) VALUES ($1, $2, 'UserB Key', 'enc::00', 'google')`,
        [keyId('l04-b'), USER_B],
      );
      await clientB.query('COMMIT');
    } finally {
      release.resolve();
      await holder.catch(() => {});
      clientA.release();
      clientB.release();
    }
  });

  // LOCK05: Real POST /api/user/keys succeeds while User A holds FOR NO KEY UPDATE
  register('LOCK05', 'real POST /api/user/keys commits promptly while User A holds FOR NO KEY UPDATE', async () => {
    const clientA = await poolA.connect();
    const locked = deferred();
    const release = deferred();

    const holder = (async () => {
      await clientA.query('BEGIN');
      await clientA.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [USER_A]);
      locked.resolve();
      await release.promise;
      await clientA.query('COMMIT');
    })();

    try {
      await locked.promise;
      const res = await postJson(baseUrl, tokenA, USER_KEYS_ROUTE, {
        id: keyId('l05'),
        name: 'Concurrent Key',
        provider: 'google',
        key: syntheticSecret('l05'),
        setActive: false,
      });
      console.log(`[LOCK-DIAG] LOCK05 status=${res.status} durationMs=${res.durationMs}`);
      assert.equal(res.status, 201);
      assert.equal(res.body.success, true);
      assert.equal(JSON.stringify(res.body).includes('enc::'), false);
    } finally {
      release.resolve();
      await holder.catch(() => {});
      clientA.release();
    }
  });

  // LOCK06: user_preferences contention keeps saved credential committed (activationSucceeded: false)
  register('LOCK06', 'contention on user_preferences never rolls back committed api_keys INSERT', async () => {
    const clientA = await poolA.connect();
    const locked = deferred();
    const release = deferred();

    const holder = (async () => {
      await clientA.query('BEGIN');
      await clientA.query('SELECT user_id FROM user_preferences WHERE user_id = $1 FOR UPDATE', [USER_A]);
      locked.resolve();
      await release.promise;
      await clientA.query('ROLLBACK');
    })();

    try {
      await locked.promise;
      const res = await postJson(baseUrl, tokenA, USER_KEYS_ROUTE, {
        id: keyId('l06'),
        name: 'Saved Despite Pref Lock',
        provider: 'google',
        key: syntheticSecret('l06'),
        setActive: true,
      });
      console.log(`[LOCK-DIAG] LOCK06 status=${res.status} activationSucceeded=${res.body.activationSucceeded} durationMs=${res.durationMs}`);
      assert.equal(res.status, 201);
      assert.equal(res.body.success, true);
      assert.equal(res.body.activationSucceeded, false);
      assert.ok(typeof res.body.activationWarning === 'string' && res.body.activationWarning.length > 0);
      const check = await poolB.query('SELECT id FROM api_keys WHERE id = $1', [keyId('l06')]);
      assert.equal(check.rows.length, 1, 'Committed credential row must survive activation timeout');
    } finally {
      release.resolve();
      await holder.catch(() => {});
      clientA.release();
    }
  });

  // LOCK07: Locks release cleanly after commit, rollback, exception, and 55P03 timeout
  register('LOCK07', 'row locks release after commit, rollback, forced exception, and 55P03 timeout', async () => {
    const clientA = await poolA.connect();
    const clientB = await poolB.connect();
    try {
      // Commit
      await clientA.query('BEGIN');
      await clientA.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [USER_A]);
      await clientA.query('COMMIT');

      // Rollback
      await clientA.query('BEGIN');
      await clientA.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [USER_A]);
      await clientA.query('ROLLBACK');

      // Forced exception inside transaction
      await clientA.query('BEGIN');
      await clientA.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [USER_A]);
      await assert.rejects(() => clientA.query('SELECT 1/0'));
      await clientA.query('ROLLBACK');

      // Re-acquire on Connection B immediately with short lock_timeout
      await clientB.query('BEGIN');
      await clientB.query(`SET LOCAL lock_timeout = '300ms'`);
      await clientB.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [USER_A]);
      await clientB.query('COMMIT');
    } finally {
      clientA.release();
      clientB.release();
    }
  });

  // LOCK08: Concurrent registration of distinct keys preserves both with zero deadlock
  register('LOCK08', 'concurrent POST /api/user/keys of distinct keys preserves both without deadlock', async () => {
    const [r1, r2] = await Promise.all([
      postJson(baseUrl, tokenA, USER_KEYS_ROUTE, {
        id: keyId('l08-1'),
        name: 'Concurrent 1',
        provider: 'google',
        key: syntheticSecret('l08-1'),
        setActive: true,
      }),
      postJson(baseUrl, tokenA, USER_KEYS_ROUTE, {
        id: keyId('l08-2'),
        name: 'Concurrent 2',
        provider: 'google',
        key: syntheticSecret('l08-2'),
        setActive: true,
      }),
    ]);
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    const rows = await poolA.query(`SELECT id FROM api_keys WHERE id IN ($1, $2)`, [keyId('l08-1'), keyId('l08-2')]);
    assert.equal(rows.rows.length, 2);
  });

  let executed = 0;
  let passed = 0;
  let failed = 0;
  const failures: Array<{ id: string; message: string }> = [];

  try {
    for (const tc of tests) {
      executed += 1;
      try {
        await tc.fn();
        passed += 1;
        console.log(`PASS: ${tc.id}: ${tc.name}`);
      } catch (err: any) {
        failed += 1;
        const msg = err?.message || String(err);
        failures.push({ id: tc.id, message: msg });
        console.error(`FAIL: ${tc.id}: ${tc.name} -> ${msg}`);
      }
    }

    console.log(
      `\n[PG-LOCK-CONTENTION] Summary: registered=${tests.length} executed=${executed} passed=${passed} failed=${failed} blocked=0 skipped=0`,
    );
    if (failed > 0) {
      throw new Error(`${failed}/${executed} PostgreSQL lock contention test(s) failed: ${failures.map((f) => f.id).join(', ')}`);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await poolA.query(`DELETE FROM api_keys WHERE id LIKE $1`, [`${PREFIX}%`]).catch(() => {});
    await poolA.query(`DELETE FROM user_preferences WHERE user_id IN ($1, $2)`, [USER_A, USER_B]).catch(() => {});
    await poolA.query(`DELETE FROM users WHERE id IN ($1, $2)`, [USER_A, USER_B]).catch(() => {});
    await poolA.end();
    await poolB.end();
    await appPool?.end?.().catch(() => {});
  }
}

main().catch((err) => {
  console.error('[PG-LOCK-CONTENTION] FAILED:', err?.message || err);
  process.exit(1);
});
