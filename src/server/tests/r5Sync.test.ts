/**
 * R5-04 Incremental Session Synchronization Behavioral Verification Suite (SYNC01–SYNC12).
 *
 * Tests IncrementalSessionSyncTracker directly (zero source-string assertions).
 */

import assert from 'node:assert/strict';
import {
  IncrementalSessionSyncTracker,
  type SyncSessionLike,
} from '../../client/services/incrementalSyncTracker.js';

let passed = 0;
let failed = 0;

function check(id: string, name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS ${id} — ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`FAIL ${id} — ${name}: ${err?.message || err}`);
  }
}

function makeSession(overrides: Partial<SyncSessionLike> = {}): SyncSessionLike {
  return {
    id: 'sess-1',
    title: 'Initial Title',
    updatedAt: 1000,
    isPinned: false,
    messages: [
      { id: 'm1', role: 'user', content: 'A'.repeat(400) + 'TAIL_MARKER_1234' },
      { id: 'm2', role: 'model', content: 'B'.repeat(400) + 'END_MARKER_5678' },
    ],
    ...overrides,
  };
}

check('SYNC01', 'detects edit to an EARLIER message (not just latest message)', () => {
  const tracker = new IncrementalSessionSyncTracker();
  const s1 = makeSession();
  tracker.seedBaseline([s1], 'p1', 'k1', 'user-a');

  const s1Edited: SyncSessionLike = {
    ...s1,
    messages: [
      { id: 'm1', role: 'user', content: 'X'.repeat(400) + 'TAIL_MARKER_1234' },
      (s1.messages as any[])[1],
    ],
  };
  const diff = tracker.computeDiff([s1Edited], 'p1', 'k1');
  assert.equal(diff.dirtySessions.length, 1);
  assert.equal(diff.dirtySessions[0].id, 'sess-1');
});

check('SYNC02', 'detects same-length edit in the middle/start while keeping last 256 chars identical', () => {
  const tracker = new IncrementalSessionSyncTracker();
  const tail = 'Z'.repeat(280);
  const s1 = makeSession({
    messages: [
      { id: 'm1', role: 'user', content: 'PREFIX_ONE_' + tail },
    ],
  });
  tracker.seedBaseline([s1], 'p1', 'k1', 'user-a');

  const s1Edited = makeSession({
    messages: [
      { id: 'm1', role: 'user', content: 'PREFIX_TWO_' + tail },
    ],
  });
  assert.equal((s1.messages![0] as any).content.length, (s1Edited.messages![0] as any).content.length);
  const diff = tracker.computeDiff([s1Edited], 'p1', 'k1');
  assert.equal(diff.dirtySessions.length, 1);
});

check('SYNC03', 'detects attachment-only edit', () => {
  const tracker = new IncrementalSessionSyncTracker();
  const s1 = makeSession({
    messages: [
      { id: 'm1', role: 'user', content: 'Look at this file', attachments: [{ name: 'a.txt', type: 'text/plain', data: '111' }] },
    ],
  });
  tracker.seedBaseline([s1], 'p1', 'k1', 'user-a');

  const s1Edited = makeSession({
    messages: [
      { id: 'm1', role: 'user', content: 'Look at this file', attachments: [{ name: 'a.txt', type: 'text/plain', data: '222' }] },
    ],
  });
  const diff = tracker.computeDiff([s1Edited], 'p1', 'k1');
  assert.equal(diff.dirtySessions.length, 1);
});

check('SYNC04', 'detects metadata-only edits (editHistory, rating, stoppedReason, errorStatus, thoughtDurationSeconds, isFallback)', () => {
  const baseMsg = { id: 'm1', role: 'model', content: 'Answer', rating: 0, isFallback: false };
  const cases: Array<Record<string, unknown>> = [
    { ...baseMsg, rating: 5 },
    { ...baseMsg, isFallback: true },
    { ...baseMsg, stoppedReason: 'user_stop' },
    { ...baseMsg, errorStatus: 503 },
    { ...baseMsg, thoughtDurationSeconds: 4.2 },
    { ...baseMsg, activeVersionIndex: 1, editHistory: ['v0', 'v1'] },
    { ...baseMsg, generationPhase: 'streaming' },
  ];
  for (const mutated of cases) {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession({ messages: [baseMsg] })], 'p1', 'k1', 'user-a');
    const diff = tracker.computeDiff([makeSession({ messages: [mutated] })], 'p1', 'k1');
    assert.equal(diff.dirtySessions.length, 1, `Expected dirty session for mutation ${JSON.stringify(mutated)}`);
  }
});

check('SYNC05', 'detects stopped, interrupted, and error flag flips', () => {
  for (const flag of ['stopped', 'interrupted', 'error'] as const) {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([makeSession({ messages: [{ id: 'm1', role: 'model', content: 'Hi' }] })], 'p1', 'k1', 'user-a');
    const diff = tracker.computeDiff([makeSession({ messages: [{ id: 'm1', role: 'model', content: 'Hi', [flag]: true }] })], 'p1', 'k1');
    assert.equal(diff.dirtySessions.length, 1, `Expected dirty for ${flag}=true`);
  }
});

check('SYNC06', 'detects authoritativeMessages flag, title, and pin changes', () => {
  const base = makeSession();
  for (const patch of [
    { authoritativeMessages: true },
    { title: 'Renamed Title' },
    { isPinned: true },
  ]) {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([base], 'p1', 'k1', 'user-a');
    const diff = tracker.computeDiff([{ ...base, ...patch }], 'p1', 'k1');
    assert.equal(diff.dirtySessions.length, 1);
  }
});

check('SYNC07', 'unchanged sessions produce ZERO dirty writes on hydration and repeated diffs', () => {
  const tracker = new IncrementalSessionSyncTracker();
  const sessions = [makeSession({ id: 's1' }), makeSession({ id: 's2' })];
  tracker.seedBaseline(sessions, 'p1', 'k1', 'user-a');
  const diff = tracker.computeDiff(sessions, 'p1', 'k1');
  assert.equal(diff.hasChanges, false);
  assert.equal(diff.dirtySessions.length, 0);
});

check('SYNC08', 'in-flight mutation stays dirty after older PUT ack resolves', () => {
  const tracker = new IncrementalSessionSyncTracker();
  const s1 = makeSession({ title: 'V1' });
  tracker.seedBaseline([s1], 'p1', 'k1', 'user-a');

  // Edit V2 dispatched
  const s2 = { ...s1, title: 'V2' };
  const diff2 = tracker.computeDiff([s2], 'p1', 'k1');
  const batch2 = tracker.beginDispatch(diff2, 'p1', 'k1');

  // Edit V3 happens while V2 PUT is still in flight
  const s3 = { ...s1, title: 'V3' };

  // V2 PUT acks
  const ack = tracker.acknowledge(batch2, { accepted: true, appliedSessionIds: ['sess-1'] });
  assert.equal(ack.applied, true);

  // V3 MUST still be detected as dirty!
  const diff3 = tracker.computeDiff([s3], 'p1', 'k1');
  assert.equal(diff3.dirtySessions.length, 1);
  assert.equal(diff3.dirtySessions[0].title, 'V3');
});

check('SYNC09', 'failed PUT leaves session dirty for retry', () => {
  const tracker = new IncrementalSessionSyncTracker();
  const s1 = makeSession({ title: 'V1' });
  tracker.seedBaseline([s1], 'p1', 'k1', 'user-a');

  const s2 = { ...s1, title: 'V2' };
  const diff = tracker.computeDiff([s2], 'p1', 'k1');
  const batch = tracker.beginDispatch(diff, 'p1', 'k1');
  const ack = tracker.acknowledge(batch, { accepted: false });
  assert.equal(ack.applied, false);
  assert.equal(ack.reason, 'failed');

  const retryDiff = tracker.computeDiff([s2], 'p1', 'k1');
  assert.equal(retryDiff.dirtySessions.length, 1);
});

check('SYNC10', 'account switch resets baselines and ignores stale/wrong-account acks', () => {
  const tracker = new IncrementalSessionSyncTracker();
  const sA = makeSession({ id: 'sess-a', title: 'User A' });
  tracker.seedBaseline([sA], 'pA', 'kA', 'user-a');

  const diffA = tracker.computeDiff([{ ...sA, title: 'User A Edit' }], 'pA', 'kA');
  const batchA = tracker.beginDispatch(diffA, 'pA', 'kA');

  // Switch to user B
  const switched = tracker.ensureUser('user-b');
  assert.equal(switched, true);
  const sB = makeSession({ id: 'sess-b', title: 'User B' });
  tracker.seedBaseline([sB], 'pB', 'kB', 'user-b');

  // Late ack from user A arrives!
  const ackA = tracker.acknowledge(batchA, { accepted: true, appliedSessionIds: ['sess-a'] });
  assert.equal(ackA.applied, false);
  assert.equal(ackA.reason, 'wrong_account');

  // User B baseline unaffected
  assert.equal(tracker.computeDiff([sB], 'pB', 'kB').hasChanges, false);
});

check('SYNC11', 'local mutation recorded during hydration is NOT wiped by seedBaseline', () => {
  const tracker = new IncrementalSessionSyncTracker();
  const s1 = makeSession({ id: 'sess-hydrated', title: 'Edited During Hydration' });
  tracker.markLocalMutation('sess-hydrated');
  tracker.seedBaseline([s1], 'p1', 'k1', 'user-a');
  const diff = tracker.computeDiff([s1], 'p1', 'k1');
  assert.equal(diff.dirtySessions.length, 1);
  assert.equal(diff.dirtySessions[0].id, 'sess-hydrated');
});

check('SYNC12', 'markSessionSynced after immediate terminal save prevents duplicate debounced PUT & partial appliedSessionIds honored', () => {
  const tracker = new IncrementalSessionSyncTracker();
  const s1 = makeSession({ id: 's1', title: 'Saved Immediately' });
  const s2 = makeSession({ id: 's2', title: 'Not Yet Saved' });
  tracker.seedBaseline([makeSession({ id: 's1', title: 'Old' }), makeSession({ id: 's2', title: 'Old' })], 'p1', 'k1', 'user-a');

  assert.equal(tracker.markSessionSynced(s1, 'user-a'), true);
  // Wrong user cannot advance baseline
  assert.equal(tracker.markSessionSynced(s2, 'wrong-user'), false);

  const diff = tracker.computeDiff([s1, s2], 'p1', 'k1');
  assert.deepEqual(diff.dirtySessions.map((s) => s.id), ['s2']);

  // Partial ack that omits s2 keeps s2 dirty
  const batch = tracker.beginDispatch(diff, 'p1', 'k1');
  const ack = tracker.acknowledge(batch, { accepted: true, appliedSessionIds: ['other-id'] });
  assert.equal(ack.appliedSessionIds.length, 0);
  assert.deepEqual(tracker.computeDiff([s1, s2], 'p1', 'k1').dirtySessions.map((s) => s.id), ['s2']);
});

console.log(`\nR5-04 Incremental Sync Summary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
