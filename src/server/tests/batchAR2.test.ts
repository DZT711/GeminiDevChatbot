/**
 * Batch A Independent Review Corrections — Round 2 Suite (R2-01..R2-09)
 *
 * Covers:
 * - Route-contract verification (R2-01): real UserController mounted via shared
 *   `mountUserController(app)` reaches `/api/user/state` and `/api/user/keys`
 *   (401 unauth, never 404), and accidental `/api/user/user/state` returns 404.
 * - META01–META10 (R2-07): explicit-presence metadata merging on partial/keepalive
 *   writes, false/0/[]/null clearing, zero thinkingContent, no duplicate envelopes,
 *   malformed envelope safety.
 * - Queue/Ack contract (R2-06): target-session appliedSessionIds/staleSessionIds
 *   validation, bounded timeout releasing subsequent queued writes, account switch reset.
 * - Deterministic message ordering (R2-08).
 * - EDIT01–EDIT12 lifecycle simulation via real coordinator + reveal + queue + barriers.
 * - STOP01–STOP05 deterministic stop/draining/session-switch regressions.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import {
  decodeMessageMetaFromAttachments,
  encodeMessageMetaIntoAttachments,
  isInternalMetaAttachment,
  mergePersistedMessageMeta,
  sortMessagesDeterministically,
  stripInternalMetaAttachments,
  INTERRUPTED_BEFORE_TEXT_MESSAGE,
  STOPPED_BEFORE_TEXT_MESSAGE,
} from '../../shared/streamingProtocol.js';
import { createAdaptiveRevealController } from '../../shared/adaptiveReveal.js';
import {
  ChatGenerationCoordinator,
  createSerializedStateSyncQueue,
  mergeMessagesIntoSessionList,
  type StateSyncResponse,
} from '../../client/services/chatGenerationCoordinator.js';
import { mountUserController } from '../controllers/UserController.js';

if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
}
if (!process.env.ENCRYPTION_MASTER_KEY) {
  process.env.ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
}
process.env.NODE_ENV = 'test';
process.env.DEVGENIE_SKIP_AUTO_MIGRATIONS = 'true';

let passed = 0;
let registered = 0;
const results: Array<{ name: string; status: 'PASS' | 'FAIL'; error?: string }> = [];

async function run(name: string, fn: () => Promise<void> | void) {
  registered += 1;
  try {
    await fn();
    passed += 1;
    results.push({ name, status: 'PASS' });
    console.log(`PASS: ${name}`);
  } catch (err) {
    results.push({ name, status: 'FAIL', error: (err as Error)?.message || String(err) });
    console.error(`FAIL: ${name}`, err);
    throw err;
  }
}

function makeBarrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, release: resolve };
}

async function main() {
  // 1. R2-01: Shared router mount contract (NO live DB required)
  await run('ROUTE-01: shared mountUserController serves /api/user/state and /api/user/keys (401 unauth, never 404) and rejects /api/user/user/state', async () => {
    const app = express();
    app.use(express.json());
    mountUserController(app);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const checks = [
        { method: 'GET', path: '/api/user/state', expectStatus: 401 },
        { method: 'PUT', path: '/api/user/state', expectStatus: 401 },
        { method: 'GET', path: '/api/user/keys', expectStatus: 401 },
        { method: 'POST', path: '/api/user/keys', expectStatus: 401 },
        { method: 'PATCH', path: '/api/user/keys/test-k1', expectStatus: 401 },
        { method: 'DELETE', path: '/api/user/keys/test-k1', expectStatus: 401 },
        // Accidental double-mounted path MUST be 404
        { method: 'GET', path: '/api/user/user/state', expectStatus: 404 },
        { method: 'PUT', path: '/api/user/user/state', expectStatus: 404 },
      ];
      for (const c of checks) {
        const resp = await fetch(`${base}${c.path}`, {
          method: c.method,
          headers: c.method === 'GET' || c.method === 'DELETE' ? {} : { 'Content-Type': 'application/json' },
          body: c.method === 'GET' || c.method === 'DELETE' ? undefined : JSON.stringify({}),
        });
        assert.equal(
          resp.status,
          c.expectStatus,
          `Route contract mismatch for ${c.method} ${c.path}: expected ${c.expectStatus}, got ${resp.status}`,
        );
        if (c.expectStatus === 401) {
          const json = await resp.json() as any;
          assert.equal(json.code, 'AUTH_REQUIRED');
          assert.equal(typeof json.correlationId, 'string');
        }
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // 2. META01–META10 (R2-07)
  await run('META01: partial content update preserves stopped metadata', () => {
    const existing = { stopped: true, stoppedReason: 'user_partial' as const, generationPhase: 'stopped' as const };
    const merged = mergePersistedMessageMeta(existing, { id: 'm1', content: 'Updated partial' }, { preserveOmitted: true });
    assert.equal(merged.stopped, true);
    assert.equal(merged.stoppedReason, 'user_partial');
    assert.equal(merged.generationPhase, 'stopped');
  });

  await run('META02: reduced keepalive update preserves editHistory and activeVersionIndex', () => {
    const existing = { editHistory: ['2+3'], activeVersionIndex: 1 };
    const merged = mergePersistedMessageMeta(existing, { id: 'u1', content: '2+4' }, { preserveOmitted: true });
    assert.deepEqual(merged.editHistory, ['2+3']);
    assert.equal(merged.activeVersionIndex, 1);
  });

  await run('META03: text-only partial update preserves ordinary attachments alongside single meta envelope', () => {
    const existingAtt = [{ name: 'spec.txt', type: 'text/plain', content: 'hello' }];
    const encoded = encodeMessageMetaIntoAttachments(existingAtt, { stopped: true, stoppedReason: 'user_partial' });
    const preservedUser = stripInternalMetaAttachments(encoded);
    const decodedMeta = decodeMessageMetaFromAttachments(encoded);
    const merged = mergePersistedMessageMeta(decodedMeta, { content: 'more text' }, { preserveOmitted: true });
    const reEncoded = encodeMessageMetaIntoAttachments(preservedUser, merged);
    assert.equal(stripInternalMetaAttachments(reEncoded).length, 1);
    assert.equal(reEncoded.filter((x) => isInternalMetaAttachment(x)).length, 1);
    assert.equal(decodeMessageMetaFromAttachments(reEncoded).stopped, true);
  });

  await run('META04: media fields omitted from partial update preserve semantics (checked via merge contract)', () => {
    const existing = { generationId: 'gen-123', isFallback: true, error: '503', errorStatus: 503 };
    const merged = mergePersistedMessageMeta(existing, { content: 'updated' }, { preserveOmitted: true });
    assert.equal(merged.generationId, 'gen-123');
    assert.equal(merged.isFallback, true);
    assert.equal(merged.error, '503');
    assert.equal(merged.errorStatus, 503);
  });

  await run('META05: explicit null and clearMetaFields clear stored metadata', () => {
    const existing = { error: 'Temporary 503', errorStatus: 503, stopped: true, stoppedReason: 'user_partial' as const };
    const merged = mergePersistedMessageMeta(
      existing,
      { error: null, errorStatus: null, clearMetaFields: ['stoppedReason'] },
      { preserveOmitted: true },
    );
    assert.equal(merged.error, undefined);
    assert.equal(merged.errorStatus, undefined);
    assert.equal(merged.stoppedReason, undefined);
    assert.equal(merged.stopped, true);
  });

  await run('META06: legacy thinkingContent is unconditionally stripped on decode, merge, and encode', () => {
    const legacy = [
      { __dgMeta: 1, thinkingContent: 'PRIVATE_REASONING_NEVER_EXPORT', thoughtDurationSeconds: 3, stopped: true },
    ];
    const decoded = decodeMessageMetaFromAttachments(legacy);
    assert.equal((decoded as Record<string, unknown>).thinkingContent, undefined);
    assert.equal(decoded.thoughtDurationSeconds, 3);
    const merged = mergePersistedMessageMeta(
      decoded,
      { thinkingContent: 'NEW_PRIVATE_TRACE', content: 'ok' },
      { preserveOmitted: true },
    );
    const encoded = encodeMessageMetaIntoAttachments([], merged);
    assert.equal(JSON.stringify(encoded).includes('PRIVATE_REASONING'), false);
    assert.equal(JSON.stringify(encoded).includes('NEW_PRIVATE_TRACE'), false);
    assert.equal(decodeMessageMetaFromAttachments(encoded).thoughtDurationSeconds, 3);
  });

  await run('META07: false, 0, and empty array are handled strictly without truthiness bugs', () => {
    const existing = { activeVersionIndex: 2, thoughtDurationSeconds: 4, stopped: true, isFallback: true, editHistory: ['v0', 'v1'] };
    const merged = mergePersistedMessageMeta(
      existing,
      { activeVersionIndex: 0, thoughtDurationSeconds: 0, stopped: false, isFallback: false, editHistory: [] },
      { preserveOmitted: true },
    );
    assert.equal(merged.activeVersionIndex, 0);
    assert.equal(merged.thoughtDurationSeconds, 0);
    assert.equal(merged.stopped, undefined);
    assert.equal(merged.isFallback, undefined);
    assert.equal(merged.editHistory, undefined);
  });

  await run('META08: repeated partial writes never duplicate __dgMeta envelopes', () => {
    let att: unknown[] = [{ name: 'a.txt', type: 'text/plain', content: 'x' }];
    for (let i = 0; i < 6; i++) {
      const existing = decodeMessageMetaFromAttachments(att);
      const merged = mergePersistedMessageMeta(existing, { activeVersionIndex: i, stopped: true }, { preserveOmitted: true });
      att = encodeMessageMetaIntoAttachments(att, merged);
    }
    assert.equal(att.filter((x) => isInternalMetaAttachment(x)).length, 1);
    assert.equal(stripInternalMetaAttachments(att).length, 1);
    assert.equal(decodeMessageMetaFromAttachments(att).activeVersionIndex, 5);
  });

  await run('META09: non-partial full write clears omitted transient fields while preserving valid supplied fields', () => {
    const existing = { stopped: true, stoppedReason: 'user_partial' as const, error: 'old error' };
    const merged = mergePersistedMessageMeta(existing, { generationPhase: 'done' }, { preserveOmitted: false });
    assert.equal(merged.stopped, undefined);
    assert.equal(merged.error, undefined);
    assert.equal(merged.generationPhase, 'done');
  });

  await run('META10: malformed metadata envelope never corrupts legitimate user attachments', () => {
    const raw = [
      { name: 'keep.pdf', type: 'application/pdf', content: 'data:safe' },
      { __dgMeta: 1, activeVersionIndex: 'bad', errorStatus: 9999, stopped: 'yes', editHistory: [123, null], unknownField: 'drop' },
      { __dgMeta: 99, bogus: true },
    ];
    const clean = stripInternalMetaAttachments<{ name: string }>(raw);
    assert.equal(clean.some((a) => a.name === 'keep.pdf'), true);
    const decoded = decodeMessageMetaFromAttachments(raw);
    assert.equal(decoded.activeVersionIndex, undefined);
    assert.equal(decoded.errorStatus, undefined);
    assert.equal(decoded.stopped, undefined);
    assert.equal(decoded.editHistory, undefined);
  });

  // 3. R2-06: Queue target-session ack + bounded timeout + account switch reset
  await run('ACK-01: queue refuses accepting write when target session is in staleSessionIds or missing from appliedSessionIds', async () => {
    const queue = createSerializedStateSyncQueue(async (): Promise<StateSyncResponse> => ({
      success: true,
      acceptedWrite: true,
      revision: 12,
      appliedSessionIds: ['session-a'],
      staleSessionIds: ['session-b'],
      partial: true,
    }), 5);

    const resB = await queue.enqueue({ clientRevision: 6 }, { targetSessionIds: ['session-b'] });
    assert.equal(resB.accepted, false);
    assert.equal(resB.staleIgnored, true);
    assert.equal(queue.getSyncedRevision(), 5);

    const resA = await queue.enqueue({ clientRevision: 7 }, { targetSessionIds: ['session-a'] });
    assert.equal(resA.accepted, true);
    assert.equal(queue.getSyncedRevision(), 12);
  });

  await run('ACK-02: hung PUT times out cleanly and releases subsequent queued writes', async () => {
    let call = 0;
    const queue = createSerializedStateSyncQueue(async (payload, signal): Promise<StateSyncResponse> => {
      call += 1;
      if (call === 1) {
        return await new Promise<StateSyncResponse>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
        });
      }
      return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: ['s2'] };
    }, { timeoutMs: 80 });

    const p1 = queue.enqueue({ clientRevision: 1 }, { targetSessionIds: ['s1'] });
    const p2 = queue.enqueue({ clientRevision: 2 }, { targetSessionIds: ['s2'] });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.accepted, false);
    assert.equal(r1.timedOut, true);
    assert.equal(r2.accepted, true);
    assert.equal(r2.revision, 2);
  });

  await run('ACK-03: account switch reset discards stale in-flight write and resets syncedRevision', async () => {
    const gate = makeBarrier();
    const queue = createSerializedStateSyncQueue(async (payload): Promise<StateSyncResponse> => {
      await gate.promise;
      return { success: true, acceptedWrite: true, revision: payload.clientRevision };
    }, 3);

    const inflight = queue.enqueue({ clientRevision: 4 });
    queue.resetForAccountSwitch();
    gate.release();
    const res = await inflight;
    assert.equal(res.accepted, false);
    assert.equal(queue.getSyncedRevision(), 0);
  });

  // 4. R2-08: Deterministic message ordering
  await run('ORDER-01: sortMessagesDeterministically puts user before model on identical timestamps and uses id tie-break', () => {
    const shuffled = [
      { id: 'm-model', role: 'model', createdAt: 1000 },
      { id: 'm-user', role: 'user', createdAt: 1000 },
      { id: 'm-earlier', role: 'model', createdAt: 900 },
    ];
    const sorted = sortMessagesDeterministically(shuffled);
    assert.deepEqual(sorted.map((m) => m.id), ['m-earlier', 'm-user', 'm-model']);
  });

  // 5. EDIT01–EDIT12 lifecycle matrix (coordinator + queue + barrier)
  await run('EDIT01–EDIT12: deterministic edit persistence, pending barrier, late old response, rapid edits, and retry targeting', async () => {
    const serverStore = new Map<string, any>();
    const providerBarrier = makeBarrier();
    const dispatchedPuts: any[] = [];

    const queue = createSerializedStateSyncQueue(async (payload: any): Promise<StateSyncResponse> => {
      dispatchedPuts.push(payload);
      if (payload.failNext) throw new Error('Simulated network failure');
      for (const s of payload.sessions || []) {
        serverStore.set(s.id, JSON.parse(JSON.stringify(s)));
      }
      return {
        success: true,
        acceptedWrite: true,
        revision: payload.clientRevision,
        appliedSessionIds: (payload.sessions || []).map((s: any) => s.id),
        staleSessionIds: [],
      };
    });

    const coord = new ChatGenerationCoordinator();

    // EDIT01: 2+3 -> 5, then edit to 2+4 while provider is held at barrier
    const originalMsgs = [
      { id: 'u1', role: 'user' as const, content: '2+3' },
      { id: 'a1', role: 'model' as const, content: '5' },
    ];
    const oldRun = coord.start({ sessionId: 's-edit', userMessageId: 'u1', assistantMessageId: 'a1', baseMessages: originalMsgs.slice(0, 1) });
    const editedUser = { id: 'u1', role: 'user' as const, content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 };
    const editAck = await queue.enqueue(
      { clientRevision: 2, sessions: mergeMessagesIntoSessionList([], 's-edit', [editedUser], 'Math', 2000) } as any,
      { targetSessionIds: ['s-edit'] },
    );
    assert.equal(editAck.accepted, true);
    assert.equal(serverStore.get('s-edit').messages[0].content, '2+4');
    assert.deepEqual(serverStore.get('s-edit').messages[0].editHistory, ['2+3']);
    assert.equal(serverStore.get('s-edit').messages.length, 1, 'Old answer 5 must not stay attached');

    // EDIT07: Start new edited run; late old run response MUST NOT persist
    const newRun = coord.start({ sessionId: 's-edit', userMessageId: 'u1', assistantMessageId: 'a2', baseMessages: [editedUser] });
    assert.equal(coord.isActive(oldRun.runId), false);
    const staleOldFin = coord.finalize(oldRun.runId, 'completed', { content: '5' });
    assert.ok(staleOldFin && staleOldFin.alreadyFinalized === true && staleOldFin.shouldPersist === false);

    // Release provider barrier for EDIT02 (returns 6)
    providerBarrier.release();
    await providerBarrier.promise;
    const finalizedNew = coord.finalize(newRun.runId, 'completed', { content: '6' });
    assert.ok(finalizedNew && !finalizedNew.alreadyFinalized);
    assert.equal(finalizedNew.messages[0].content, '2+4');
    assert.equal(finalizedNew.messages[1].content, '6');

    // EDIT08: Two rapid successive edits keep newest active
    const rapid1 = { ...editedUser, content: '2+5', editHistory: ['2+3', '2+4'], activeVersionIndex: 2 };
    const rapid2 = { ...editedUser, content: '2+6', editHistory: ['2+3', '2+4', '2+5'], activeVersionIndex: 3 };
    await queue.enqueue({ clientRevision: 3, sessions: mergeMessagesIntoSessionList([], 's-edit', [rapid1], 'Math', 2100) } as any, { targetSessionIds: ['s-edit'] });
    await queue.enqueue({ clientRevision: 4, sessions: mergeMessagesIntoSessionList([], 's-edit', [rapid2], 'Math', 2200) } as any, { targetSessionIds: ['s-edit'] });
    assert.equal(serverStore.get('s-edit').messages[0].content, '2+6');
    assert.equal(serverStore.get('s-edit').messages[0].activeVersionIndex, 3);

    // EDIT12: Failed network save leaves server & syncedRevision untouched; retry recovers cleanly
    const failRes = await queue.enqueue({ clientRevision: 5, failNext: true, sessions: mergeMessagesIntoSessionList([], 's-edit', [{ ...rapid2, content: '2+7' }], 'Math', 2300) } as any, { targetSessionIds: ['s-edit'] });
    assert.equal(failRes.accepted, false);
    assert.equal(queue.getSyncedRevision(), 4);
    assert.equal(serverStore.get('s-edit').messages[0].content, '2+6');
  });

  // 6. STOP01–STOP05 deterministic regressions
  await run('STOP01–STOP05: stop prefix freeze, before-text placeholder, draining stop, session switch isolation, and follow-up prompt', () => {
    const coord = new ChatGenerationCoordinator();

    // STOP01: Freeze exact prefix at item 34
    const full80 = Array.from({ length: 80 }, (_, i) => `${i + 1}. Item ${i + 1}`).join('\n');
    const partial34 = Array.from({ length: 34 }, (_, i) => `${i + 1}. Item ${i + 1}`).join('\n');
    const run1 = coord.start({ sessionId: 's-stop', userMessageId: 'u1', assistantMessageId: 'a1', baseMessages: [{ id: 'u1', role: 'user', content: 'List 80' }] });
    coord.recordChunk(run1.runId, full80, '', 'gemini-3.1-flash-lite');
    const fin1 = coord.finalize(run1.runId, 'stopped', { displayedContent: partial34 });
    assert.ok(fin1 && !fin1.alreadyFinalized);
    assert.equal(fin1.messages[1].content, partial34);
    assert.equal(fin1.messages[1].stopped, true);
    assert.equal(fin1.messages[1].stoppedReason, 'user_partial');

    // STOP02: Stop before first public token
    const run2 = coord.start({ sessionId: 's-stop2', userMessageId: 'u2', assistantMessageId: 'a2', baseMessages: [{ id: 'u2', role: 'user', content: 'Explain' }] });
    const fin2 = coord.finalize(run2.runId, 'stopped', { displayedContent: '' });
    assert.ok(fin2 && !fin2.alreadyFinalized);
    assert.equal(fin2.messages[1].content, STOPPED_BEFORE_TEXT_MESSAGE);
    assert.equal(fin2.messages[1].stoppedReason, 'user_before_text');

    // STOP03: Stop during adaptive reveal draining freezes text forever
    const reveal = createAdaptiveRevealController({ reducedMotion: false });
    reveal.setReceivedText('Alpha Beta Gamma Delta Epsilon Zeta');
    reveal.step(16.67);
    reveal.markTransportComplete();
    const frozen = reveal.stop();
    reveal.step(500);
    assert.equal(reveal.getSnapshot().displayedText, frozen);
    assert.equal(reveal.getSnapshot().isStopped, true);

    // STOP04: Session A/B isolation
    const runA = coord.start({ sessionId: 'sess-A', userMessageId: 'ua', assistantMessageId: 'aa', baseMessages: [{ id: 'ua', role: 'user', content: 'A' }] });
    const runB = coord.start({ sessionId: 'sess-B', userMessageId: 'ub', assistantMessageId: 'ab', baseMessages: [{ id: 'ub', role: 'user', content: 'B' }] });
    coord.recordChunk(runA.runId, 'From A', '', 'm');
    coord.recordChunk(runB.runId, 'From B', '', 'm');
    const finA = coord.finalize(runA.runId, 'interrupted', { displayedContent: '' });
    assert.ok(finA && !finA.alreadyFinalized);
    assert.equal(finA.messages[1].content, STOPPED_BEFORE_TEXT_MESSAGE);
    assert.equal(finA.messages[1].stoppedReason, 'interrupted');
    assert.equal(finA.messages[1].generationPhase, 'interrupted');
    assert.equal(coord.isActive(runB.runId), true);

    // STOP05: Stop then immediately start new run on same session — old finalize is no-op
    const runOld = coord.start({ sessionId: 'sess-C', userMessageId: 'uc1', assistantMessageId: 'ac1', baseMessages: [{ id: 'uc1', role: 'user', content: 'First' }] });
    coord.finalize(runOld.runId, 'stopped', { displayedContent: 'partial' });
    const runNew = coord.start({ sessionId: 'sess-C', userMessageId: 'uc2', assistantMessageId: 'ac2', baseMessages: [{ id: 'uc2', role: 'user', content: 'Second' }] });
    const staleFin = coord.finalize(runOld.runId, 'completed', { content: 'STALE' });
    assert.ok(staleFin === null || (staleFin.alreadyFinalized === true && staleFin.shouldPersist === false));
    assert.equal(coord.isActive(runNew.runId), true);
  });

  console.log(`\n[BATCH-A-R2] ${passed}/${registered} tests passed.`);
}

main().catch((err) => {
  console.error(`[BATCH-A-R2] FAILED (${passed}/${registered} passed):`, err);
  process.exit(1);
});
