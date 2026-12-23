/**
 * R6-04 Accurate End-to-End Latency Diagnostics Suite (LAT01–LAT10).
 *
 * Uses deterministic injected monotonic clocks and rAF callbacks so results are
 * 100% reproducible across local machines and CI runners.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ClientLatencyTracker,
  clearChatDiagnostics,
  getLatestChatDiagnostics,
  recordChatDiagnostics,
  registerLatencyTracker,
  reportAssistantDomCommit,
  unregisterLatencyTracker,
} from '../../client/services/latencyDiagnostics.js';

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

function createFakeClock(start = 100) {
  let now = start;
  const rafQueue: FrameRequestCallback[] = [];
  return {
    nowFn: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    rafFn: (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    flushRaf: (advanceMs = 16) => {
      now += advanceMs;
      const pending = rafQueue.splice(0, rafQueue.length);
      for (const cb of pending) cb(now);
    },
  };
}

clearChatDiagnostics();

check('LAT01', 'separates submit, dispatch, headers, first SSE event, and first public text with exact fake clock', () => {
  const clock = createFakeClock(1000);
  const tracker = new ClientLatencyTracker({
    requestId: 'req-lat01',
    generationId: 'gen-lat01',
    sessionId: 'sess-lat01',
    assistantMessageId: 'msg-lat01',
    nowFn: clock.nowFn,
    rafFn: clock.rafFn,
  });
  clock.advance(5);
  tracker.markDispatch();
  clock.advance(45);
  tracker.markHeaders();
  clock.advance(30);
  tracker.markFirstSseEvent();
  clock.advance(120);
  tracker.markFirstPublicText();
  clock.advance(250);
  tracker.markComplete('completed');

  const cm = tracker.buildClientMetrics();
  assert.equal(cm.submitToDispatchMs, 5);
  assert.equal(cm.dispatchToHeadersMs, 45);
  assert.equal(cm.dispatchToFirstSseEventMs, 75);
  assert.equal(cm.dispatchToFirstPublicTextMs, 195);
  assert.equal(cm.totalVisibleResponseMs, 450);
  assert.equal(cm.clientClockSource, 'browser_performance_now');
});

check('LAT02', 'status/thinking/routing events do NOT trigger firstPublicTextMs', () => {
  const clock = createFakeClock(0);
  const tracker = new ClientLatencyTracker({ requestId: 'req-lat02', nowFn: clock.nowFn, rafFn: clock.rafFn });
  tracker.markDispatch();
  clock.advance(20);
  tracker.markFirstSseEvent();
  const cm = tracker.buildClientMetrics();
  assert.equal(cm.dispatchToFirstSseEventMs, 20);
  assert.equal(cm.dispatchToFirstPublicTextMs, undefined);
});

check('LAT03', 'markAssistantDomCommit validates matching generationId, sessionId, messageId and non-empty text', () => {
  clearChatDiagnostics();
  const clock = createFakeClock(500);
  const tracker = new ClientLatencyTracker({
    requestId: 'req-lat03',
    generationId: 'gen-match',
    sessionId: 'sess-match',
    assistantMessageId: 'msg-match',
    nowFn: clock.nowFn,
    rafFn: clock.rafFn,
  });
  registerLatencyTracker(tracker);
  tracker.markDispatch();
  clock.advance(100);
  tracker.markFirstPublicText();

  clock.advance(10);
  assert.equal(
    reportAssistantDomCommit({ generationId: 'gen-wrong', sessionId: 'sess-match', assistantMessageId: 'msg-match', textLength: 5 }),
    false,
  );
  assert.equal(
    reportAssistantDomCommit({ generationId: 'gen-match', sessionId: 'sess-wrong', assistantMessageId: 'msg-match', textLength: 5 }),
    false,
  );
  assert.equal(
    reportAssistantDomCommit({ generationId: 'gen-match', sessionId: 'sess-match', assistantMessageId: 'msg-wrong', textLength: 5 }),
    false,
  );
  assert.equal(
    reportAssistantDomCommit({ generationId: 'gen-match', sessionId: 'sess-match', assistantMessageId: 'msg-match', textLength: 0 }),
    false,
  );

  clock.advance(15);
  assert.equal(
    reportAssistantDomCommit({ generationId: 'gen-match', sessionId: 'sess-match', assistantMessageId: 'msg-match', textLength: 12 }),
    true,
  );
  const cmBeforeRaf = tracker.buildClientMetrics();
  assert.equal(cmBeforeRaf.firstMatchingAssistantDomCommitMs, 25);
  assert.equal(cmBeforeRaf.submitToDomCommitMs, 125);
  assert.equal(cmBeforeRaf.firstPostCommitFrameMs, undefined);

  clock.flushRaf(16);
  const cmAfterRaf = tracker.buildClientMetrics();
  assert.equal(cmAfterRaf.firstPostCommitFrameMs, 16);
  unregisterLatencyTracker('gen-match');
});

check('LAT04', 'persistenceAckMs strictly requires BOTH start and ack (never falls back to dispatch)', () => {
  const clock = createFakeClock(0);
  const tracker = new ClientLatencyTracker({ requestId: 'req-lat04', nowFn: clock.nowFn, rafFn: clock.rafFn });
  tracker.markDispatch();
  clock.advance(300);
  tracker.markPersistenceAck(); // missing markPersistenceStart
  assert.equal(tracker.buildClientMetrics().persistenceAckMs, undefined);

  const clock2 = createFakeClock(0);
  const tracker2 = new ClientLatencyTracker({ requestId: 'req-lat04b', nowFn: clock2.nowFn, rafFn: clock2.rafFn });
  clock2.advance(500);
  tracker2.markPersistenceStart();
  clock2.advance(37);
  tracker2.markPersistenceAck();
  assert.equal(tracker2.buildClientMetrics().persistenceAckMs, 37);
});

check('LAT05', 'cancelRequested -> cancelObserved measures exact stop latency and marks outcome stopped', () => {
  const clock = createFakeClock(0);
  const tracker = new ClientLatencyTracker({ requestId: 'req-lat05', nowFn: clock.nowFn, rafFn: clock.rafFn });
  clock.advance(200);
  tracker.markCancelRequested();
  clock.advance(14);
  tracker.markCancelObserved();
  const snap = tracker.getSnapshot();
  assert.equal(snap.terminalOutcome, 'stopped');
  assert.equal(snap.clientMetrics?.cancellationLatencyMs, 14);
});

check('LAT06', 'stale generation finishing late NEVER overwrites newer generation snapshot', () => {
  clearChatDiagnostics();
  const clock = createFakeClock(0);
  const older = new ClientLatencyTracker({ requestId: 'req-older', generationId: 'g1', nowFn: clock.nowFn, rafFn: clock.rafFn });
  clock.advance(50);
  const newer = new ClientLatencyTracker({ requestId: 'req-newer', generationId: 'g2', nowFn: clock.nowFn, rafFn: clock.rafFn });

  recordChatDiagnostics(newer.getSnapshot());
  assert.equal(getLatestChatDiagnostics()?.requestId, 'req-newer');

  // Older generation finishes AFTER newer and tries to record
  clock.advance(500);
  older.markComplete('completed');
  recordChatDiagnostics(older.getSnapshot());
  assert.equal(getLatestChatDiagnostics()?.requestId, 'req-newer');
});

check('LAT07', 'browser and server clock sources are labeled independently in snapshot', () => {
  const clock = createFakeClock(0);
  const tracker = new ClientLatencyTracker({ requestId: 'req-lat07', nowFn: clock.nowFn, rafFn: clock.rafFn });
  assert.equal(tracker.getSnapshot().serverClockSource, undefined);
  tracker.recordMetadata({ timingsMs: { authMs: 3.5, totalMs: 42.1 } });
  const snap = tracker.getSnapshot();
  assert.equal(snap.clientMetrics?.clientClockSource, 'browser_performance_now');
  assert.equal(snap.serverClockSource, 'server_hrtime_ms');
  assert.equal(snap.serverMetrics?.authMs, 3.5);
  assert.equal(snap.serverMetrics?.totalMs, 42.1);
});

check('LAT08', 'second dom commit call is ignored (firstMatchingAssistantDomCommit is immutable)', () => {
  const clock = createFakeClock(0);
  const tracker = new ClientLatencyTracker({
    requestId: 'req-lat08',
    generationId: 'g-lat08',
    nowFn: clock.nowFn,
    rafFn: clock.rafFn,
  });
  clock.advance(80);
  tracker.markFirstPublicText();
  clock.advance(10);
  assert.equal(tracker.markAssistantDomCommit({ generationId: 'g-lat08', textLength: 5 }), true);
  clock.advance(500);
  assert.equal(tracker.markAssistantDomCommit({ generationId: 'g-lat08', textLength: 50 }), false);
  assert.equal(tracker.buildClientMetrics().firstMatchingAssistantDomCommitMs, 10);
});

check('LAT09', 'AdminDebugView separates Browser Timings from Server Timings and labels Est. Post-Commit Frame', () => {
  const viewPath = path.resolve(process.cwd(), 'src/client/components/views/AdminDebugView.tsx');
  const src = fs.readFileSync(viewPath, 'utf8');
  assert.ok(src.includes('Browser Timings'));
  assert.ok(src.includes('Server Timings'));
  assert.ok(src.includes('First DOM Commit'));
  assert.ok(src.includes('Est. Post-Commit Frame'));
  assert.ok(src.includes('Persistence Ack'));
  assert.ok(src.includes('not added directly to browser clock'));
});

check('LAT10', 'useChatSessions removes misleading Initializing neural generation active label', () => {
  const hookPath = path.resolve(process.cwd(), 'src/client/hooks/useChatSessions.ts');
  const src = fs.readFileSync(hookPath, 'utf8');
  assert.equal(src.includes('Initializing neural generation process for model:'), false);
  assert.ok(src.includes('Generation completed ('));
  assert.ok(src.includes('Generation stopped ('));
  assert.ok(src.includes('Generation failed ('));
});

console.log(`\n[R6-PERFORMANCE] Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
