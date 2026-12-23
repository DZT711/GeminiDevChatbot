/**
 * R6-03 Monotonic Per-Resource ACK Ordering & Empty appliedSessionIds Contract Suite (ACK01–ACK12).
 *
 * Tests IncrementalSessionSyncTracker and createSerializedStateSyncQueue deterministically
 * with controlled out-of-order async resolution.
 */

import assert from 'node:assert/strict';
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

function makeSession(id: string, title: string, updatedAt = 1000): SyncSessionLike {
  return {
    id,
    title,
    updatedAt,
    messages: [{ id: `${id}-m1`, role: 'user', content: title }],
  };
}

async function main() {
  await check('ACK01', 'explicit empty appliedSessionIds: [] acknowledges ZERO sessions (never treated as wildcard)', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession('s1', 'v1', 1000)], 'p1', 'k1', 'user-1');

    const s1v2 = makeSession('s1', 'v2', 2000);
    tracker.markLocalMutation('s1');
    const diff = tracker.computeDiff([s1v2], 'p1', 'k1');
    const batch = tracker.beginDispatch(diff, 'p1', 'k1');

    const ack = tracker.acknowledge(batch, { accepted: true, appliedSessionIds: [] });
    assert.equal(ack.applied, true);
    assert.deepEqual(ack.appliedSessionIds, []);
    assert.equal(tracker.hasPendingLocalMutation('s1'), true);

    // Must remain dirty on next computeDiff
    const nextDiff = tracker.computeDiff([s1v2], 'p1', 'k1');
    assert.deepEqual(nextDiff.dirtySessions.map((s) => s.id), ['s1']);
  });

  await check('ACK02', 'omitted appliedSessionIds (undefined) retains legacy full-batch compatibility', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession('s1', 'v1', 1000)], 'p1', 'k1', 'user-1');

    const s1v2 = makeSession('s1', 'v2', 2000);
    tracker.markLocalMutation('s1');
    const diff = tracker.computeDiff([s1v2], 'p1', 'k1');
    const batch = tracker.beginDispatch(diff, 'p1', 'k1');

    const ack = tracker.acknowledge(batch, { accepted: true, appliedSessionIds: undefined });
    assert.equal(ack.applied, true);
    assert.deepEqual(ack.appliedSessionIds, ['s1']);
    assert.equal(tracker.hasPendingLocalMutation('s1'), false);
    assert.equal(tracker.computeDiff([s1v2], 'p1', 'k1').hasChanges, false);
  });

  await check('ACK03', 'partial appliedSessionIds advances ONLY applied sessions and leaves unapplied dirty', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline(
      [makeSession('s1', 'a1', 1000), makeSession('s2', 'b1', 1000)],
      'p1',
      'k1',
      'user-1',
    );
    const s1v2 = makeSession('s1', 'a2', 2000);
    const s2v2 = makeSession('s2', 'b2', 2000);
    tracker.markLocalMutation('s1');
    tracker.markLocalMutation('s2');
    const diff = tracker.computeDiff([s1v2, s2v2], 'p1', 'k1');
    const batch = tracker.beginDispatch(diff, 'p1', 'k1');

    const ack = tracker.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] });
    assert.deepEqual(ack.appliedSessionIds, ['s1']);
    assert.equal(tracker.hasPendingLocalMutation('s1'), false);
    assert.equal(tracker.hasPendingLocalMutation('s2'), true);

    const next = tracker.computeDiff([s1v2, s2v2], 'p1', 'k1');
    assert.deepEqual(next.dirtySessions.map((s) => s.id), ['s2']);
  });

  await check('ACK04', 'out-of-order late session ACK never regresses newer committed session baseline', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession('s1', 'v0', 1000)], 'p1', 'k1', 'user-1');

    const v1 = makeSession('s1', 'v1', 2000);
    const v2 = makeSession('s1', 'v2', 3000);

    const b1 = tracker.beginDispatch(tracker.computeDiff([v1], 'p1', 'k1'), 'p1', 'k1');
    const b2 = tracker.beginDispatch(tracker.computeDiff([v2], 'p1', 'k1'), 'p1', 'k1');
    assert.ok(b2.token > b1.token);

    // Newer batch ACKs first
    const ack2 = tracker.acknowledge(b2, { accepted: true, appliedSessionIds: ['s1'] });
    assert.deepEqual(ack2.appliedSessionIds, ['s1']);
    assert.equal(tracker.computeDiff([v2], 'p1', 'k1').hasChanges, false);

    // Older batch ACKs late -> MUST be ignored as stale!
    const ack1 = tracker.acknowledge(b1, { accepted: true, appliedSessionIds: ['s1'] });
    assert.deepEqual(ack1.appliedSessionIds, []);
    assert.deepEqual(ack1.ignoredStaleSessionIds, ['s1']);
    // Baseline remains v2 (NOT regressed to v1)
    assert.equal(tracker.computeDiff([v2], 'p1', 'k1').hasChanges, false);
    assert.equal(tracker.computeDiff([v1], 'p1', 'k1').hasChanges, true);
  });

  await check('ACK05', 'out-of-order late preferences ACK never regresses newer committed preferences hash', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p0', 'k0', 'user-1');

    const b1 = tracker.beginDispatch(tracker.computeDiff([], 'p1', 'k0'), 'p1', 'k0');
    const b2 = tracker.beginDispatch(tracker.computeDiff([], 'p2', 'k0'), 'p2', 'k0');

    const ack2 = tracker.acknowledge(b2, { accepted: true });
    assert.equal(ack2.ignoredPrefsStale, false);
    const ack1 = tracker.acknowledge(b1, { accepted: true });
    assert.equal(ack1.ignoredPrefsStale, true);

    assert.equal(tracker.computeDiff([], 'p2', 'k0').prefsDirty, false);
    assert.equal(tracker.computeDiff([], 'p1', 'k0').prefsDirty, true);
  });

  await check('ACK06', 'out-of-order late skills ACK never regresses newer committed skills hash', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p0', 'k0', 'user-1');

    const b1 = tracker.beginDispatch(tracker.computeDiff([], 'p0', 'k1'), 'p0', 'k1');
    const b2 = tracker.beginDispatch(tracker.computeDiff([], 'p0', 'k2'), 'p0', 'k2');

    const ack2 = tracker.acknowledge(b2, { accepted: true });
    assert.equal(ack2.ignoredSkillsStale, false);
    const ack1 = tracker.acknowledge(b1, { accepted: true });
    assert.equal(ack1.ignoredSkillsStale, true);

    assert.equal(tracker.computeDiff([], 'p0', 'k2').skillsDirty, false);
    assert.equal(tracker.computeDiff([], 'p0', 'k1').skillsDirty, true);
  });

  await check('ACK07', 'delete tombstone prevents late ACK from resurrecting a deleted session', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession('s-del', 'alive', 1000)], 'p1', 'k1', 'user-1');

    const edited = makeSession('s-del', 'edited before delete', 2000);
    const batch = tracker.beginDispatch(tracker.computeDiff([edited], 'p1', 'k1'), 'p1', 'k1');

    tracker.removeSession('s-del');
    const ack = tracker.acknowledge(batch, { accepted: true, appliedSessionIds: ['s-del'] });
    assert.deepEqual(ack.appliedSessionIds, []);
    assert.deepEqual(ack.ignoredDeletedSessionIds, ['s-del']);

    // Re-presenting deleted snapshot must be detected as dirty/unbaselined (not silently falsely clean)
    const after = tracker.computeDiff([edited], 'p1', 'k1');
    assert.equal(after.dirtySessions.length, 1);
  });

  await check('ACK08', 'explicit local re-creation after delete clears tombstone and syncs cleanly', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession('s-recreate', 'v1', 1000)], 'p1', 'k1', 'user-1');
    tracker.removeSession('s-recreate');

    tracker.markLocalMutation('s-recreate');
    const recreated = makeSession('s-recreate', 'v2-new', 3000);
    const batch = tracker.beginDispatch(tracker.computeDiff([recreated], 'p1', 'k1'), 'p1', 'k1');
    const ack = tracker.acknowledge(batch, { accepted: true, appliedSessionIds: ['s-recreate'] });

    assert.deepEqual(ack.appliedSessionIds, ['s-recreate']);
    assert.deepEqual(ack.ignoredDeletedSessionIds, []);
    assert.equal(tracker.hasPendingLocalMutation('s-recreate'), false);
  });

  await check('ACK09', 'mutation occurring while PUT is in flight keeps session marked dirty after older ACK arrives', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession('s1', 'v0', 1000)], 'p1', 'k1', 'user-1');

    const v1 = makeSession('s1', 'v1', 2000);
    tracker.markLocalMutation('s1'); // version 1
    const batch = tracker.beginDispatch(tracker.computeDiff([v1], 'p1', 'k1'), 'p1', 'k1');

    // Second edit happens BEFORE batch ACK returns!
    const v2 = makeSession('s1', 'v2', 3000);
    tracker.markLocalMutation('s1'); // version 2

    tracker.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] });
    assert.equal(tracker.hasPendingLocalMutation('s1'), true);
    assert.deepEqual(tracker.computeDiff([v2], 'p1', 'k1').dirtySessions.map((s) => s.id), ['s1']);
  });

  await check('ACK10', 'markSessionSynced participates in monotonic token and mutation-version safety', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession('s1', 'v0', 1000)], 'p1', 'k1', 'user-1');

    const t1 = tracker.allocateToken();
    const v1 = tracker.markLocalMutation('s1');
    const t2 = tracker.allocateToken();
    const v2 = tracker.markLocalMutation('s1');
    assert.ok(t2 > t1 && v2 > v1);

    const sNew = makeSession('s1', 'v2', 3000);
    const sOld = makeSession('s1', 'v1', 2000);
    assert.equal(tracker.markSessionSynced(sNew, 'user-1', { dispatchToken: t2, expectedMutationVersion: v2 }), true);
    assert.equal(tracker.markSessionSynced(sOld, 'user-1', { dispatchToken: t1, expectedMutationVersion: v1 }), false);
    assert.equal(tracker.computeDiff([sNew], 'p1', 'k1').hasChanges, false);
  });

  await check('ACK11', 'createSerializedStateSyncQueue preserves hasAppliedSessionIdsContract for [] vs undefined', async () => {
    const queueEmpty = createSerializedStateSyncQueue<{ clientRevision: number }>(async () => ({
      acceptedWrite: true,
      staleIgnored: false,
      revision: 1,
      appliedSessionIds: [],
    }));
    const resEmpty = await queueEmpty.enqueue({ clientRevision: 1 }, { targetSessionIds: [] });
    assert.equal(resEmpty.accepted, true);
    assert.equal(resEmpty.hasAppliedSessionIdsContract, true);
    assert.deepEqual(resEmpty.appliedSessionIds, []);

    const queueLegacy = createSerializedStateSyncQueue<{ clientRevision: number }>(async () => ({
      acceptedWrite: true,
      staleIgnored: false,
      revision: 2,
    }));
    const resLegacy = await queueLegacy.enqueue({ clientRevision: 2 }, { targetSessionIds: ['s1'] });
    assert.equal(resLegacy.accepted, true);
    assert.equal(resLegacy.hasAppliedSessionIdsContract, false);
  });

  await check('ACK12', 'rejected / staleIgnored PUT never advances baselines or clears dirty flags', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession('s1', 'v0', 1000)], 'p1', 'k1', 'user-1');
    const v1 = makeSession('s1', 'v1', 2000);
    tracker.markLocalMutation('s1');
    const batch = tracker.beginDispatch(tracker.computeDiff([v1], 'p1', 'k1'), 'p1', 'k1');

    const ack = tracker.acknowledge(batch, { accepted: false, appliedSessionIds: ['s1'] });
    assert.equal(ack.applied, false);
    assert.equal(ack.reason, 'failed');
    assert.equal(tracker.hasPendingLocalMutation('s1'), true);
    assert.deepEqual(tracker.computeDiff([v1], 'p1', 'k1').dirtySessions.map((s) => s.id), ['s1']);
  });

  console.log(`\n[R6-SYNC] Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void main();
