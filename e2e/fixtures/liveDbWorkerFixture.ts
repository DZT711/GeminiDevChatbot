/**
 * Test-Only Playwright Worker-Scoped Application Pool Lifecycle Fixture (R7.4-01)
 *
 * NEVER imported by src/client/ or src/server/.
 *
 * Root cause addressed (R7.4-01):
 * Node.js ESM caches `src/server/db/index.js` per Playwright worker process.
 * Previously, `liveDbPersistence.spec.ts`, `liveDbRecoveryR7.spec.ts`, and
 * `liveDbRecoveryR72.spec.ts` each called `await appPool?.end?.()` inside their
 * own file-scoped `test.afterAll()`. When a second spec ran inside the same
 * worker, `GET /api/user/state` threw `Cannot use a pool after calling end on the pool`
 * (`HTTP 500 STATE_READ_FAILED`) within ~5ms.
 *
 * This worker-scoped fixture owns the module-cached application singleton pool
 * for the entire worker lifetime:
 * - Initializes at most once per worker.
 * - Never closed by any individual spec file's `afterAll`.
 * - Closes idempotently exactly once when the worker tears down.
 * - Exposes only opaque lifecycle metadata (zero DATABASE_URL, credentials, or
 *   private pg driver fields).
 */
import crypto from 'node:crypto';
import { test as baseTest, expect } from '@playwright/test';
import type { PoolDiagMeta } from '../helpers/liveDbDiagnostics';

export interface EndablePoolLike {
  end: () => Promise<void>;
}

export interface WorkerPoolOwner<TPool extends EndablePoolLike = EndablePoolLike> {
  readonly workerId: string;
  readonly appPoolId: string;
  ensureInitialized: () => Promise<TPool>;
  getPoolIfInitialized: () => TPool | null;
  getDiagMeta: () => PoolDiagMeta;
  teardownOnce: () => Promise<void>;
}

/**
 * Pure, dependency-injectable worker pool lifecycle owner so deterministic unit
 * tests can verify multi-spec reuse, single idempotent teardown, worker restart
 * isolation, and closed-pool reuse detection without requiring live PostgreSQL.
 */
export function createWorkerPoolOwner<TPool extends EndablePoolLike>(opts: {
  workerId?: string;
  initPool: () => Promise<TPool>;
}): WorkerPoolOwner<TPool> {
  const workerId = opts.workerId || `w-${crypto.randomBytes(4).toString('hex')}`;
  let appPoolId: string | null = null;
  let poolInstance: TPool | null = null;
  let initPromise: Promise<TPool> | null = null;
  let teardownPromise: Promise<void> | null = null;
  let initCount = 0;
  let endCount = 0;
  let closed = false;

  const owner: WorkerPoolOwner<TPool> = {
    workerId,
    get appPoolId(): string {
      return appPoolId || `pending-${workerId}`;
    },
    async ensureInitialized(): Promise<TPool> {
      if (closed) {
        throw new Error('BLOCKED: Attempted to reuse worker application pool after teardown.');
      }
      if (poolInstance) return poolInstance;
      if (!initPromise) {
        initPromise = (async () => {
          const created = await opts.initPool();
          poolInstance = created;
          initCount += 1;
          appPoolId = `pool-${workerId}-${initCount}`;
          return created;
        })().catch((err) => {
          initPromise = null;
          throw err;
        });
      }
      return await initPromise;
    },
    getPoolIfInitialized(): TPool | null {
      if (closed) return null;
      return poolInstance;
    },
    getDiagMeta(): PoolDiagMeta {
      return {
        appPoolId,
        poolOwnerScope: 'worker',
        poolInitCount: initCount,
        poolEndCount: endCount,
        poolClosed: closed,
      };
    },
    async teardownOnce(): Promise<void> {
      if (teardownPromise) return await teardownPromise;
      closed = true;
      if (!poolInstance && !initPromise) {
        return;
      }
      teardownPromise = (async () => {
        let target = poolInstance;
        if (!target && initPromise) {
          try {
            target = await initPromise;
          } catch {
            target = null;
          }
        }
        if (target && endCount === 0) {
          endCount += 1;
          try {
            await target.end();
          } catch {
            // Best-effort worker shutdown; never mask test assertions.
          }
        }
      })();
      return await teardownPromise;
    },
  };

  return owner;
}

export function requireDisposableDbUrl(suiteLabel = 'live DB suite'): string {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    throw new Error(`BLOCKED: DATABASE_URL is required to execute ${suiteLabel}.`);
  }
  const parsed = new URL(dbUrl);
  const host = parsed.hostname.toLowerCase();
  const isSafe = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'postgres';
  if (!isSafe && process.env.DEVGENIE_ALLOW_EPHEMERAL_TEST_DB !== 'true') {
    throw new Error(`BLOCKED: Refusing to run ${suiteLabel} against non-local host "${host}".`);
  }
  return dbUrl;
}

export interface LiveDbWorkerFixtures {
  appPoolLifecycle: WorkerPoolOwner<EndablePoolLike>;
}

/**
 * Extended Playwright `test` object owning the shared module-cached
 * `src/server/db/index.js` singleton pool at worker scope.
 * Individual spec files MUST NOT call `pool.end()` on the shared app singleton.
 */
export const test = baseTest.extend<{}, LiveDbWorkerFixtures>({
  appPoolLifecycle: [
    async ({}, use, workerInfo) => {
      requireDisposableDbUrl('real PostgreSQL Playwright suite');
      const owner = createWorkerPoolOwner<EndablePoolLike>({
        workerId: `pw-w${workerInfo.workerIndex}-${crypto.randomBytes(3).toString('hex')}`,
        initPool: async () => {
          const dbMod = await import('../../src/server/db/index.js');
          const singleton = dbMod.pool;
          if (!singleton || typeof singleton.end !== 'function') {
            throw new Error('Application database singleton pool is unavailable.');
          }
          return singleton as EndablePoolLike;
        },
      });
      await owner.ensureInitialized();
      try {
        await use(owner);
      } finally {
        await owner.teardownOnce();
      }
    },
    { scope: 'worker', auto: true },
  ],
});

export { expect };
