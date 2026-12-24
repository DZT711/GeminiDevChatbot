/**
 * Post-P01-A-02 R7.4 Targeted Regression Suite
 *
 * Covers:
 * - POOL01–POOL06: Worker-scoped PostgreSQL application singleton pool lifecycle
 * - PREF01–PREF10: Active credential preference synchronization (incl. A -> B in-flight -> A)
 * - CONC01–CONC04: Concurrent conversation isolation, diagnostics redaction, and safe cleanup
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createWorkerPoolOwner, type EndablePoolLike } from '../../../e2e/fixtures/liveDbWorkerFixture';
import { classifyFailureCategory, runSafeCleanup } from '../../../e2e/helpers/liveDbDiagnostics';
import { IncrementalSessionSyncTracker } from '../../client/services/incrementalSyncTracker';
import {
  ChatGenerationCoordinator,
  createSerializedStateSyncQueue,
  type StateSyncResponse,
} from '../../client/services/chatGenerationCoordinator';

interface TestResult {
  id: string;
  name: string;
  status: 'PASS' | 'FAIL';
  error?: string;
}

const results: TestResult[] = [];

async function check(id: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ id, name, status: 'PASS' });
  } catch (err: any) {
    results.push({ id, name, status: 'FAIL', error: err?.message || String(err) });
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakePool extends EndablePoolLike {
  readonly id: number;
  ended: boolean;
  endCalls: number;
  query: (sql: string) => Promise<string>;
}

function makeFakePoolFactory() {
  let created = 0;
  const pools: FakePool[] = [];
  const initPool = async (): Promise<FakePool> => {
    created += 1;
    const fake: FakePool = {
      id: created,
      ended: false,
      endCalls: 0,
      async query(sql: string) {
        if (fake.ended) {
          throw new Error('Cannot use a pool after calling end on the pool');
        }
        return `ok:${fake.id}:${sql}`;
      },
      async end() {
        fake.endCalls += 1;
        fake.ended = true;
      },
    };
    pools.push(fake);
    return fake;
  };
  return { initPool, pools, getCreatedCount: () => created };
}

async function main() {
  // === R7.4-01: Worker-scoped application pool lifecycle ===
  await check('POOL01', 'Worker pool owner initializes once across 3 sequential specs in the same worker', async () => {
    const factory = makeFakePoolFactory();
    const owner = createWorkerPoolOwner({ workerId: 'w-test-1', initPool: factory.initPool });
    const p1 = await owner.ensureInitialized();
    const p2 = await owner.ensureInitialized();
    const p3 = await owner.ensureInitialized();
    assert.strictEqual(p1, p2);
    assert.strictEqual(p2, p3);
    assert.equal(factory.getCreatedCount(), 1);
    const meta = owner.getDiagMeta();
    assert.equal(meta.poolOwnerScope, 'worker');
    assert.equal(meta.poolInitCount, 1);
    assert.equal(meta.poolEndCount, 0);
    assert.equal(meta.poolClosed, false);
    assert.ok(meta.appPoolId && !meta.appPoolId.includes('postgres://'));
  });

  await check('POOL02', 'Spec-level teardown leaves worker pool open for subsequent specs', async () => {
    const factory = makeFakePoolFactory();
    const owner = createWorkerPoolOwner({ workerId: 'w-test-2', initPool: factory.initPool });
    const spec1Pool = await owner.ensureInitialized();
    // Simulate spec 1 finishing (does NOT call owner.teardownOnce())
    const spec2Pool = await owner.ensureInitialized();
    assert.equal(await spec2Pool.query('SELECT 1'), 'ok:1:SELECT 1');
    assert.equal(spec1Pool.ended, false);
    assert.equal(owner.getDiagMeta().poolEndCount, 0);
    await owner.teardownOnce();
    assert.equal(spec1Pool.ended, true);
  });

  await check('POOL03', 'Worker teardown ends pool exactly once and is idempotent', async () => {
    const factory = makeFakePoolFactory();
    const owner = createWorkerPoolOwner({ workerId: 'w-test-3', initPool: factory.initPool });
    const p = await owner.ensureInitialized();
    await Promise.all([owner.teardownOnce(), owner.teardownOnce()]);
    await owner.teardownOnce();
    assert.equal(p.endCalls, 1);
    assert.equal(owner.getDiagMeta().poolEndCount, 1);
    assert.equal(owner.getDiagMeta().poolClosed, true);
  });

  await check('POOL04', 'Restarted worker creates a fresh pool instance with distinct opaque appPoolId', async () => {
    const factory = makeFakePoolFactory();
    const w1 = createWorkerPoolOwner({ workerId: 'w-restart-1', initPool: factory.initPool });
    const p1 = await w1.ensureInitialized();
    const id1 = w1.getDiagMeta().appPoolId;
    await w1.teardownOnce();

    const w2 = createWorkerPoolOwner({ workerId: 'w-restart-2', initPool: factory.initPool });
    const p2 = await w2.ensureInitialized();
    const id2 = w2.getDiagMeta().appPoolId;
    assert.notStrictEqual(p1, p2);
    assert.notEqual(id1, id2);
    assert.equal(await p2.query('SELECT 2'), 'ok:2:SELECT 2');
    await w2.teardownOnce();
  });

  await check('POOL05', 'Reusing a closed worker pool fails closed safely without leaking secrets', async () => {
    const factory = makeFakePoolFactory();
    const owner = createWorkerPoolOwner({ workerId: 'w-closed-1', initPool: factory.initPool });
    await owner.ensureInitialized();
    await owner.teardownOnce();
    await assert.rejects(
      () => owner.ensureInitialized(),
      /BLOCKED: Attempted to reuse worker application pool after teardown/,
    );
    assert.equal(owner.getPoolIfInitialized(), null);
  });

  await check('POOL06', 'All 3 real-DB Playwright specs use liveDbWorkerFixture and never call spec-level appPool.end()', () => {
    const specFiles = [
      'e2e/liveDbPersistence.spec.ts',
      'e2e/liveDbRecoveryR7.spec.ts',
      'e2e/liveDbRecoveryR72.spec.ts',
    ];
    for (const rel of specFiles) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      assert.ok(src.includes("from './fixtures/liveDbWorkerFixture'"), `${rel} must import liveDbWorkerFixture`);
      assert.ok(!/appPool\??\.end/.test(src), `${rel} must not close shared appPool in spec afterAll`);
      assert.ok(!/dbMod\.pool/.test(src), `${rel} must not directly import/manage singleton dbMod.pool`);
    }
  });

  // === R7.4-02: Preference synchronization (PREF01–PREF10) ===
  const prefsHash = (tracker: IncrementalSessionSyncTracker, activeKeyId: string) =>
    tracker.hashSnapshot({ activeKeyId, theme: 'midnight', currentModel: 'gemini-2.5-flash' });

  await check('PREF01', 'Initial preference A seeds baseline cleanly with zero redundant PUT', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const hA = prefsHash(tracker, 'key-google-a');
    const hSkills = tracker.hashSnapshot([]);
    tracker.seedBaseline([], hA, hSkills, 'u1');
    const diff = tracker.computeDiff([], hA, hSkills);
    assert.equal(diff.prefsDirty, false);
    assert.equal(diff.hasChanges, false);
    assert.equal(tracker.needsPrefsReconcile(hA), false);
    assert.equal(tracker.getPrefsSyncState(hA).latestPrefsMutationVersion, 0);
  });

  await check('PREF02', 'Preference switch A -> B settles cleanly on B', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const hA = prefsHash(tracker, 'key-google-a');
    const hB = prefsHash(tracker, 'key-or-b');
    const hSkills = tracker.hashSnapshot([]);
    tracker.seedBaseline([], hA, hSkills, 'u1');

    const diffB = tracker.computeDiff([], hB, hSkills);
    assert.equal(diffB.prefsDirty, true);
    const batchB = tracker.beginDispatch(diffB, hB, hSkills);
    assert.equal(batchB.prefsVersion, 1);

    tracker.acknowledge(batchB, { accepted: true, appliedSessionIds: [] });
    assert.equal(tracker.needsPrefsReconcile(hB), false);
    assert.equal(tracker.getPrefsSyncState(hB).lastSyncedPrefsHash, hB);
    assert.equal(tracker.getPrefsSyncState(hB).lastAckedPrefsVersion, 1);
  });

  await check('PREF03', 'Preference switch A -> B (settled) -> A settles cleanly on A', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const hA = prefsHash(tracker, 'key-google-a');
    const hB = prefsHash(tracker, 'key-or-b');
    const hSkills = tracker.hashSnapshot([]);
    tracker.seedBaseline([], hA, hSkills, 'u1');

    const diffB = tracker.computeDiff([], hB, hSkills);
    const batchB = tracker.beginDispatch(diffB, hB, hSkills);
    tracker.acknowledge(batchB, { accepted: true, appliedSessionIds: [] });

    const diffA = tracker.computeDiff([], hA, hSkills);
    assert.equal(diffA.prefsDirty, true);
    const batchA = tracker.beginDispatch(diffA, hA, hSkills);
    assert.equal(batchA.prefsVersion, 2);
    tracker.acknowledge(batchA, { accepted: true, appliedSessionIds: [] });

    assert.equal(tracker.getPrefsSyncState(hA).lastSyncedPrefsHash, hA);
    assert.equal(tracker.getPrefsSyncState(hA).lastAckedPrefsVersion, 2);
    assert.equal(tracker.needsPrefsReconcile(hA), false);
  });

  await check('PREF04', 'A -> B (in-flight) -> A stays dirty, dispatches corrective A behind B, and converges to A', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    const hA = prefsHash(tracker, 'key-google-a');
    const hB = prefsHash(tracker, 'key-or-b');
    const hSkills = tracker.hashSnapshot([]);
    tracker.seedBaseline([], hA, hSkills, 'u1');

    const sentKeys: string[] = [];
    const deferredB = createDeferred<StateSyncResponse>();
    const deferredA = createDeferred<StateSyncResponse>();
    const queue = createSerializedStateSyncQueue<Record<string, any> & { clientRevision: number }>(
      (payload) => {
        const key = payload.preferences?.activeKeyId;
        sentKeys.push(key);
        if (key === 'key-or-b') return deferredB.promise;
        return deferredA.promise;
      },
    );

    // Switch to B and dispatch PUT B (keep it in-flight)
    const diffB = tracker.computeDiff([], hB, hSkills);
    assert.equal(diffB.prefsDirty, true);
    const batchB = tracker.beginDispatch(diffB, hB, hSkills);
    const putB = queue.enqueue({ clientRevision: 1, partial: true, preferences: { activeKeyId: 'key-or-b' } });

    // While PUT B is STILL IN FLIGHT, user switches back to A!
    const diffA = tracker.computeDiff([], hA, hSkills);
    assert.equal(diffA.prefsDirty, true, 'A must remain dirty while PUT B is in flight!');
    assert.equal(tracker.hasInFlightPrefsConflict(hA), true);
    const batchA = tracker.beginDispatch(diffA, hA, hSkills);
    assert.equal(batchA.prefsVersion, 2);
    const putA = queue.enqueue({ clientRevision: 2, partial: true, preferences: { activeKeyId: 'key-google-a' } });

    // Resolve delayed PUT B first
    deferredB.resolve({ success: true, acceptedWrite: true, revision: 1, appliedSessionIds: [] });
    const resB = await putB;
    assert.equal(resB.accepted, true);
    tracker.acknowledge(batchB, { accepted: true, appliedSessionIds: [] });
    // After B acks, desired is STILL A so reconcile MUST remain true until A commits!
    assert.equal(tracker.needsPrefsReconcile(hA), true);
    assert.equal(tracker.hasInFlightPrefsMatching(hA), true);

    // Now resolve PUT A
    deferredA.resolve({ success: true, acceptedWrite: true, revision: 2, appliedSessionIds: [] });
    const resA = await putA;
    assert.equal(resA.accepted, true);
    tracker.acknowledge(batchA, { accepted: true, appliedSessionIds: [] });

    assert.deepEqual(sentKeys, ['key-or-b', 'key-google-a']);
    assert.equal(tracker.getPrefsSyncState(hA).lastSyncedPrefsHash, hA);
    assert.equal(tracker.needsPrefsReconcile(hA), false);
    assert.equal(tracker.getPrefsSyncState(hA).pendingPrefWrites, 0);
  });

  await check('PREF05', 'A -> B (in-flight) -> C (in-flight) -> A converges strictly to A', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const hA = prefsHash(tracker, 'key-a');
    const hB = prefsHash(tracker, 'key-b');
    const hC = prefsHash(tracker, 'key-c');
    const hSkills = tracker.hashSnapshot([]);
    tracker.seedBaseline([], hA, hSkills, 'u1');

    const bB = tracker.beginDispatch(tracker.computeDiff([], hB, hSkills), hB, hSkills);
    const bC = tracker.beginDispatch(tracker.computeDiff([], hC, hSkills), hC, hSkills);
    const diffA = tracker.computeDiff([], hA, hSkills);
    assert.equal(diffA.prefsDirty, true);
    const bA = tracker.beginDispatch(diffA, hA, hSkills);

    tracker.acknowledge(bB, { accepted: true, appliedSessionIds: [] });
    assert.equal(tracker.needsPrefsReconcile(hA), true);
    tracker.acknowledge(bC, { accepted: true, appliedSessionIds: [] });
    assert.equal(tracker.needsPrefsReconcile(hA), true);
    tracker.acknowledge(bA, { accepted: true, appliedSessionIds: [] });
    assert.equal(tracker.getPrefsSyncState(hA).lastSyncedPrefsHash, hA);
    assert.equal(tracker.needsPrefsReconcile(hA), false);
  });

  await check('PREF06', 'Delayed ACK for older B arriving after newer A cannot regress baseline', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const hA = prefsHash(tracker, 'key-a');
    const hB = prefsHash(tracker, 'key-b');
    const hSkills = tracker.hashSnapshot([]);
    tracker.seedBaseline([], hA, hSkills, 'u1');

    const bB = tracker.beginDispatch(tracker.computeDiff([], hB, hSkills), hB, hSkills);
    const bA = tracker.beginDispatch(tracker.computeDiff([], hA, hSkills), hA, hSkills);

    // Out-of-order: newer A settles first
    const ackA = tracker.acknowledge(bA, { accepted: true, appliedSessionIds: [] });
    assert.equal(ackA.ignoredPrefsStale, false);
    assert.equal(tracker.getPrefsSyncState(hA).lastSyncedPrefsHash, hA);

    // Late older B arrives after A
    const ackB = tracker.acknowledge(bB, { accepted: true, appliedSessionIds: [] });
    assert.equal(ackB.ignoredPrefsStale, true);
    assert.equal(tracker.getPrefsSyncState(hA).lastSyncedPrefsHash, hA);
    assert.equal(tracker.getPrefsSyncState(hA).lastAckedPrefsVersion, 2);
  });

  await check('PREF07', 'Unrelated session revision bump does not drop pending debounced preference update', () => {
    const hookSrc = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
    assert.ok(
      !hookSrc.includes('if (pendingSyncRevisionRef.current > scheduledAtRevision)'),
      'Debounced auto-sync timer must NOT bail out on unrelated pendingSyncRevisionRef bumps',
    );
    assert.ok(
      hookSrc.includes('needsPrefsReconcile(postPrefsHash)'),
      'Debounced auto-sync must run bounded reconcile when desired preference differs after ACK',
    );
  });

  await check('PREF08', 'Failed preference PUT leaves preference dirty for retry', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const hA = prefsHash(tracker, 'key-a');
    const hB = prefsHash(tracker, 'key-b');
    const hSkills = tracker.hashSnapshot([]);
    tracker.seedBaseline([], hA, hSkills, 'u1');

    const batchB = tracker.beginDispatch(tracker.computeDiff([], hB, hSkills), hB, hSkills);
    const ack = tracker.acknowledge(batchB, { accepted: false });
    assert.equal(ack.applied, false);
    assert.equal(tracker.getPrefsSyncState(hB).lastSyncedPrefsHash, hA);
    assert.equal(tracker.needsPrefsReconcile(hB), true);
    assert.equal(tracker.computeDiff([], hB, hSkills).prefsDirty, true);
  });

  await check('PREF09', 'Account switch resets preference tracking and ignores late ACK from previous account', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const hA = prefsHash(tracker, 'key-u1-a');
    const hB = prefsHash(tracker, 'key-u1-b');
    const hSkills = tracker.hashSnapshot([]);
    tracker.seedBaseline([], hA, hSkills, 'user-1');

    const batchU1 = tracker.beginDispatch(tracker.computeDiff([], hB, hSkills), hB, hSkills);
    tracker.ensureUser('user-2');
    const hU2 = prefsHash(tracker, 'key-u2-x');
    tracker.seedBaseline([], hU2, hSkills, 'user-2');

    const lateAck = tracker.acknowledge(batchU1, { accepted: true, appliedSessionIds: [] });
    assert.equal(lateAck.applied, false);
    assert.equal(lateAck.reason, 'wrong_account');
    assert.equal(tracker.getPrefsSyncState(hU2).lastSyncedPrefsHash, hU2);
    assert.equal(tracker.getPrefsSyncState(hU2).pendingPrefWrites, 0);
  });

  await check('PREF10', 'Credential switch during active generation preserves immutable execution snapshot', () => {
    const coord = new ChatGenerationCoordinator();
    const binding = coord.start({
      sessionId: 'sess-a',
      userMessageId: 'u1',
      assistantMessageId: 'a1',
      baseMessages: [{ id: 'u1', role: 'user', content: 'Keep key A' }],
      userId: 'user-1',
      provider: 'google',
      keyId: 'key-google-a',
      modelName: 'gemini-2.5-flash (Google Key A)',
    });

    // Preference switches globally to key-or-b while sess-a is streaming
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], prefsHash(tracker, 'key-google-a'), tracker.hashSnapshot([]), 'user-1');
    tracker.computeDiff([], prefsHash(tracker, 'key-or-b'), tracker.hashSnapshot([]));

    coord.recordChunk(binding.runId, 'Streaming with Google A');
    const snap = coord.getBinding(binding.runId);
    assert.equal(snap?.keyId, 'key-google-a');
    assert.equal(snap?.provider, 'google');
    assert.ok(Object.isFrozen(snap));
  });

  // === R7.4-03 / R7.4-04: Concurrent isolation, diagnostics & cleanup ===
  await check('CONC01', 'Concurrent sessions A and B finalize independently without cross-contamination', () => {
    const coord = new ChatGenerationCoordinator();
    const runA = coord.start({
      sessionId: 'conv-a',
      userMessageId: 'ua',
      assistantMessageId: 'aa',
      baseMessages: [{ id: 'ua', role: 'user', content: 'CONV_A_TITLE' }],
    });
    coord.recordChunk(runA.runId, 'PARTIAL_ALPHA_A ');

    const runB = coord.start({
      sessionId: 'conv-b',
      userMessageId: 'ub',
      assistantMessageId: 'ab',
      baseMessages: [{ id: 'ub', role: 'user', content: 'CONV_B_TITLE' }],
    });
    coord.recordChunk(runB.runId, 'COMPLETE_BETA_B');
    const finB = coord.finalize(runB.runId, 'completed');
    assert.equal(finB?.binding.sessionId, 'conv-b');
    assert.equal(finB?.messages.find((m) => m.id === 'ab')?.content, 'COMPLETE_BETA_B');
    assert.equal(coord.isActive(runA.runId), true);

    coord.recordChunk(runA.runId, 'PARTIAL_ALPHA_A DONE_ALPHA_A');
    const finA = coord.finalize(runA.runId, 'completed');
    assert.equal(finA?.binding.sessionId, 'conv-a');
    assert.equal(finA?.messages.find((m) => m.id === 'aa')?.content, 'PARTIAL_ALPHA_A DONE_ALPHA_A');
  });

  await check('CONC02', 'runSafeCleanup executes all cleanup steps and records secondary errors without masking primary failure', async () => {
    const stepsExecuted: string[] = [];
    const recorded: string[] = [];
    const primary = new Error('Primary assertion failure');
    const res = await runSafeCleanup(
      primary,
      [
        () => {
          stepsExecuted.push('release-streams');
        },
        () => {
          stepsExecuted.push('close-ctx-b');
          throw new Error('Target page, context or browser has been closed');
        },
        () => {
          stepsExecuted.push('close-ctx-a');
        },
      ],
      {
        recordSecondaryCleanupFailure: (err) => {
          recorded.push(classifyFailureCategory(err) || 'unknown');
        },
      },
    );
    assert.deepEqual(stepsExecuted, ['release-streams', 'close-ctx-b', 'close-ctx-a']);
    assert.deepEqual(res.secondaryErrors, ['context_already_closed']);
    assert.deepEqual(recorded, ['context_already_closed']);
    assert.equal(primary.message, 'Primary assertion failure');
  });

  await check('CONC03', 'classifyFailureCategory sanitizes sensitive errors into bounded categories', () => {
    assert.equal(
      classifyFailureCategory(new Error('Cannot use a pool after calling end on the pool')),
      'pool_closed_reuse',
    );
    assert.equal(classifyFailureCategory(new Error('page.goto: Timeout 15000ms exceeded')), 'timeout');
    assert.equal(classifyFailureCategory(new Error('STATE_READ_FAILED postgres://user:secret@host/db')), 'server_500');
    const secretErr = classifyFailureCategory(new Error('Unexpected postgres://admin:pw123@db.internal/prod'));
    assert.ok(secretErr && !secretErr.includes('pw123') && !secretErr.includes('postgres://'));
  });

  await check('CONC04', 'Diagnostics emit [LIVE-DB-R74-DIAG] with required lifecycle fields and R7.4 code hygiene holds', () => {
    const diagSrc = fs.readFileSync(path.resolve('e2e/helpers/liveDbDiagnostics.ts'), 'utf8');
    assert.ok(diagSrc.includes('[LIVE-DB-R74-DIAG]'));
    for (const field of [
      'appPoolId',
      'poolOwnerScope',
      'poolInitCount',
      'poolEndCount',
      'poolClosed',
      'hydrationComplete',
      'activeControlledStreams',
      'streamOpened',
      'streamCompleted',
      'streamAborted',
      'putDispatched',
      'putAcked',
      'latestPrefMutationVersion',
      'latestAckedPrefVersion',
      'pendingPrefWrites',
      'primaryFailureCategory',
      'secondaryCleanupFailureCategory',
    ]) {
      assert.ok(diagSrc.includes(field), `liveDbDiagnostics.ts missing required R7.4 field: ${field}`);
    }
    const r72Spec = fs.readFileSync(path.resolve('e2e/liveDbRecoveryR72.spec.ts'), 'utf8');
    assert.ok(r72Spec.includes('__liveR72CleanupAll'), 'LIVE-R72-PW05 must release/abort open streams in finally');
    assert.ok(r72Spec.includes("await gotoHydratedApp(pageA, diag)"), 'LIVE-R72-PW05 must hydrate before sending');
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`R7.4 Corrections Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
