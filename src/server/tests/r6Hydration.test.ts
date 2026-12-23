/**
 * R6-02 Hydration Safety & Pre-Hydration Local Mutation Tracking Suite (HYD01–HYD08).
 *
 * Exercises IncrementalSessionSyncTracker, createSerializedStateSyncQueue,
 * and real production wiring contracts (including server-safe merge logic).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  IncrementalSessionSyncTracker,
  type SyncSessionLike,
} from '../../client/services/incrementalSyncTracker.js';
import { createSerializedStateSyncQueue } from '../../client/services/chatGenerationCoordinator.js';

let passed = 0;
let failed = 0;

async function check(id: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${id} — ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`FAIL ${id} — ${name}: ${err?.message || err}`);
  }
}

function makeSession(overrides: Partial<SyncSessionLike> = {}): SyncSessionLike {
  return {
    id: 'sess-hyd-1',
    title: 'Hydration Test',
    updatedAt: 1000,
    isPinned: false,
    messages: [{ id: 'm1', role: 'user', content: 'hello' }],
    ...overrides,
  };
}

async function main() {
  await check('HYD01', 'clean initial hydration seeds baseline without marking anything dirty (0 redundant PUTs)', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const serverSessions = [makeSession({ id: 's1', updatedAt: 1000 })];
    tracker.seedBaseline(serverSessions, 'prefs-1', 'skills-1', 'user-a');

    assert.equal(tracker.isSeeded(), true);
    assert.equal(tracker.hasAnyPendingLocalMutations(), false);
    const diff = tracker.computeDiff(serverSessions, 'prefs-1', 'skills-1');
    assert.equal(diff.hasChanges, false);
    assert.equal(diff.dirtySessions.length, 0);
  });

  await check('HYD02', 'pre-hydration local mutation stays dirty across seedBaseline and binds unseeded user cleanly', () => {
    const tracker = new IncrementalSessionSyncTracker();
    // User mutates before /api/auth/me resolves (tracker userId is still null, not seeded)
    const localMut = makeSession({ id: 's-local', title: 'Draft', updatedAt: 900 });
    const v = tracker.markLocalMutation(localMut.id);
    assert.equal(v, 1);
    assert.equal(tracker.hasPendingLocalMutation('s-local'), true);

    const serverOlder = makeSession({ id: 's-local', title: 'Older Server Copy', updatedAt: 1200 });
    const serverOther = makeSession({ id: 's-other', title: 'Server Other', updatedAt: 1100 });
    tracker.seedBaseline([serverOlder, serverOther], 'prefs-1', 'skills-1', 'user-a');

    assert.equal(tracker.getCurrentUserId(), 'user-a');
    assert.equal(tracker.hasPendingLocalMutation('s-local'), true);
    assert.equal(tracker.hasPendingLocalMutation('s-other'), false);
    assert.equal(tracker.hasAnyPendingLocalMutations(), true);

    const diff = tracker.computeDiff([localMut, serverOther], 'prefs-1', 'skills-1');
    assert.equal(diff.hasChanges, true);
    assert.deepEqual(diff.dirtySessions.map((s) => s.id), ['s-local']);
  });

  await check('HYD03', 'session pin toggle changes fingerprint and marks session dirty', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const s1 = { ...makeSession({ id: 's-pin' }), pinned: false } as SyncSessionLike & { pinned: boolean };
    tracker.seedBaseline([s1], 'p1', 'k1', 'user-a');

    const s1Pinned = { ...s1, pinned: true };
    const diff = tracker.computeDiff([s1Pinned], 'p1', 'k1');
    assert.equal(diff.hasChanges, true);
    assert.deepEqual(diff.dirtySessions.map((s) => s.id), ['s-pin']);
  });

  await check('HYD04', 'late hydration merge logic preserves locally mutated session even if server updatedAt is newer', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.markLocalMutation('s-race');
    const serverSessions = [
      makeSession({ id: 's-race', title: 'Server Stale Copy', updatedAt: 5000 }),
      makeSession({ id: 's-clean', title: 'Server Clean', updatedAt: 4000 }),
    ];
    const localSessions = [
      makeSession({ id: 's-race', title: 'Local Unsynced Edit', updatedAt: 3000 }),
      makeSession({ id: 's-clean', title: 'Old Local Clean', updatedAt: 2000 }),
    ];

    const merged = new Map<string, SyncSessionLike>();
    for (const s of serverSessions) merged.set(s.id, s);
    for (const localS of localSessions) {
      const serverS = merged.get(localS.id);
      const localTs = new Date(localS.updatedAt || 0).getTime();
      const serverTs = serverS ? new Date(serverS.updatedAt || 0).getTime() : 0;
      const hasPendingLocal = tracker.hasPendingLocalMutation(localS.id);
      if (!serverS || hasPendingLocal || localTs > serverTs) {
        merged.set(localS.id, localS);
      }
    }

    assert.equal(merged.get('s-race')?.title, 'Local Unsynced Edit');
    assert.equal(merged.get('s-clean')?.title, 'Server Clean');
  });

  await check('HYD05', 'account switch from user-a to user-b clears dirty IDs, tokens, and bumps epoch', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession({ id: 's-a' })], 'p-a', 'k-a', 'user-a');
    tracker.markLocalMutation('s-a');
    const epochBefore = tracker.getCurrentEpoch();

    const didReset = tracker.ensureUser('user-b');
    assert.equal(didReset, true);
    assert.equal(tracker.getCurrentEpoch(), epochBefore + 1);
    assert.equal(tracker.getCurrentUserId(), 'user-b');
    assert.equal(tracker.isSeeded(), false);
    assert.equal(tracker.hasAnyPendingLocalMutations(), false);
    assert.equal(tracker.hasPendingLocalMutation('s-a'), false);
  });

  await check('HYD06', 'logout reset(null) aborts in-flight sync queue and clears tracker state', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession({ id: 's-a' })], 'p-a', 'k-a', 'user-a');
    tracker.markLocalMutation('s-a');

    let signalAborted = false;
    const queue = createSerializedStateSyncQueue<{ clientRevision: number }>(
      async (_payload, signal) =>
        new Promise((resolve) => {
          signal?.addEventListener('abort', () => {
            signalAborted = true;
            resolve({ acceptedWrite: false, staleIgnored: false, revision: 0 });
          });
        }),
    );

    const pending = queue.enqueue({ clientRevision: 1 }, { targetSessionIds: ['s-a'] });
    await new Promise((r) => setTimeout(r, 10));
    tracker.reset(null);
    queue.resetForAccountSwitch();

    const res = await pending;
    assert.equal(signalAborted, true);
    assert.equal(res.accepted, false);
    assert.equal(tracker.hasAnyPendingLocalMutations(), false);
    assert.equal(tracker.getCurrentUserId(), null);
  });

  await check('HYD07', 'late ack from pre-switch epoch cannot clear dirty session in new account', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession({ id: 's-shared' })], 'p1', 'k1', 'user-a');
    const sMutA = makeSession({ id: 's-shared', title: 'Account A edit', updatedAt: 2000 });
    tracker.markLocalMutation('s-shared');
    const diffA = tracker.computeDiff([sMutA], 'p1', 'k1');
    const batchA = tracker.beginDispatch(diffA, 'p1', 'k1');

    // Switch account to user-b and mutate same session ID
    tracker.reset('user-b');
    tracker.seedBaseline([makeSession({ id: 's-shared', title: 'Account B base', updatedAt: 3000 })], 'p2', 'k2', 'user-b');
    tracker.markLocalMutation('s-shared');

    const ackA = tracker.acknowledge(batchA, { accepted: true, appliedSessionIds: ['s-shared'] });
    assert.equal(ackA.applied, false);
    assert.equal(ackA.reason, 'wrong_account');
    assert.equal(tracker.hasPendingLocalMutation('s-shared'), true);
  });

  await check('HYD08', 'production useChatSessions.ts wires markLocalMutation, removeSession, and auto-dispatch after seedBaseline', () => {
    const hookPath = path.resolve(process.cwd(), 'src/client/hooks/useChatSessions.ts');
    const src = fs.readFileSync(hookPath, 'utf8');
    const markCalls = (src.match(/\.markLocalMutation\(/g) || []).length;
    assert.ok(markCalls >= 4, `Expected >=4 markLocalMutation calls in useChatSessions.ts, found ${markCalls}`);
    assert.ok(src.includes('.removeSession(id)'), 'deleteSession must call removeSession(id)');
    assert.ok(src.includes('hasAnyPendingLocalMutations()'), 'debounced sync effect must check hasAnyPendingLocalMutations after seedBaseline');
    assert.ok(src.includes('hasPendingLocalMutation(localS.id)'), 'hydration merge must preserve locally mutated sessions');
    assert.ok(src.includes('resetForAccountSwitch()'), 'account change must reset serialized sync queue');
    assert.ok(src.includes('isStaleHydration()'), 'fetchUserAndState must guard against late account/token switches');
  });

  console.log(`\n[R6-HYDRATION] Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void main();
