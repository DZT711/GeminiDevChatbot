import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  INTERNAL_MESSAGE_META_MARKER,
  INTERNAL_MESSAGE_META_VERSION,
  STOPPED_BEFORE_TEXT_MESSAGE,
  decodeMessageMetaFromAttachments,
  encodeMessageMetaIntoAttachments,
  stripInternalMetaAttachments,
  type GenerationPhase,
} from '../../shared/streamingProtocol.js';
import {
  createAdaptiveRevealController,
  isInsideFencedCodeBlock,
  splitGraphemes,
} from '../../shared/adaptiveReveal.js';
import {
  ChatGenerationCoordinator,
  buildKeepaliveSessionsPayload,
  deduplicateSessionMessages,
  createSerializedStateSyncQueue,
  buildSafeRecoveryRecord,
} from '../../client/services/chatGenerationCoordinator.js';
import {
  ChatStreamInterruptedError,
  consumeChatSseStream,
} from '../../client/services/geminiService.js';
import type { Message } from '../../client/services/chatSessionManager.js';

interface TestCase {
  name: string;
  fn: () => void | Promise<void>;
}

const tests: TestCase[] = [
  // --- R54.1: Adaptive Reveal Incremental Append & Multi-Frame Drain ---
  {
    name: 'R54.1-a: large buffered completion drains across multiple steps after markTransportComplete (<1000ms)',
    fn: () => {
      const ctrl = createAdaptiveRevealController({ maxPostTransportDrainMs: 700 });
      const text = Array.from({ length: 40 }, (_, i) => `${i + 1}. Item number ${i + 1} with Vietnamese Tiếng Việt`).join('\n');
      ctrl.setReceivedText(text);
      ctrl.step(16.67);
      const afterFirst = ctrl.getSnapshot().displayedText;
      assert.ok(afterFirst.length > 0 && afterFirst.length < text.length);

      ctrl.markTransportComplete();
      const snapshots: string[] = [];
      let elapsed = 0;
      while (!ctrl.getSnapshot().isDrained && elapsed < 1000) {
        ctrl.step(16.67);
        snapshots.push(ctrl.getSnapshot().displayedText);
        elapsed += 16.67;
      }
      assert.ok(snapshots.length >= 3, `Expected multi-frame drain (>=3 frames), got ${snapshots.length}`);
      assert.equal(ctrl.getSnapshot().isDrained, true);
      assert.equal(ctrl.getSnapshot().displayedText, text);
      assert.ok(elapsed < 1000, `Expected drain < 1000ms, got ${elapsed}`);
    },
  },
  {
    name: 'R54.1-b: adaptive reveal tracks incremental delta & deltaSeq without losing Unicode clusters',
    fn: () => {
      const ctrl = createAdaptiveRevealController();
      const sample = 'Xin cha\u0300o 👩🏽‍💻👨‍👩‍👧‍👦 Tie\u0302\u0301ng Vie\u0323\u0302t!';
      ctrl.setReceivedText(sample);
      const emitted: string[] = [];
      let prevSeq = ctrl.getSnapshot().deltaSeq;
      let steps = 0;
      while (!ctrl.getSnapshot().isDrained && steps < 100) {
        const changed = ctrl.step(20);
        steps += 1;
        if (changed) {
          const snap = ctrl.getSnapshot();
          assert.ok(snap.deltaSeq > prevSeq, 'deltaSeq must increase monotonically on change');
          assert.ok(snap.lastEmittedDelta.length > 0, 'lastEmittedDelta must be non-empty on change');
          emitted.push(snap.lastEmittedDelta);
          prevSeq = snap.deltaSeq;
        }
      }
      assert.equal(emitted.join(''), sample, 'Concatenated deltas must exactly reconstruct full Unicode text');
      assert.equal(ctrl.getSnapshot().displayedText, sample);
    },
  },
  {
    name: 'R54.1-c: incremental fence tracking matches full scan across multi-line code blocks',
    fn: () => {
      const ctrl = createAdaptiveRevealController({ proseCps: 120, codeCps: 240 });
      const md = 'Intro\n```ts\nconst a = 1;\n```\nAfter\n~~~\nhello\n~~~\nEnd';
      ctrl.setReceivedText(md);
      while (!ctrl.getSnapshot().isDrained) {
        ctrl.step(20);
        const snap = ctrl.getSnapshot();
        assert.equal(
          snap.inCodeBlock,
          isInsideFencedCodeBlock(snap.displayedText),
          `Incremental fence state mismatch at length ${snap.displayedText.length}`,
        );
      }
    },
  },
  {
    name: 'R54.1-d: combining mark split across chunk boundaries stays attached cleanly',
    fn: () => {
      const ctrl = createAdaptiveRevealController({ reducedMotion: true });
      ctrl.setReceivedText('Tie');
      ctrl.appendReceivedDelta('\u0302\u0301ng');
      assert.equal(ctrl.getSnapshot().displayedText, 'Tie\u0302\u0301ng');
      assert.equal(splitGraphemes(ctrl.getSnapshot().displayedText).length, 5);
    },
  },

  // --- R54.4: Unexpected EOF / Invalid Terminal Event ---
  {
    name: 'R54.4-a: consumeChatSseStream throws ChatStreamInterruptedError on EOF without terminal event',
    fn: async () => {
      const app = express();
      app.post('/eof', (_req, res) => {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.flushHeaders?.();
        res.write(': sse connected\n\n');
        res.write(`data: ${JSON.stringify({ type: 'text', data: 'Partial output before drop' })}\n\n`);
        // Intentionally end without event: end or data: [DONE]
        res.end();
      });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address() as { port: number };
      try {
        const resp = await fetch(`http://127.0.0.1:${addr.port}/eof`, { method: 'POST' });
        let caught: unknown = null;
        try {
          await consumeChatSseStream(resp, {});
        } catch (err) {
          caught = err;
        }
        assert.ok(caught instanceof ChatStreamInterruptedError, `Expected ChatStreamInterruptedError, got ${String(caught)}`);
        assert.equal((caught as ChatStreamInterruptedError).partialText, 'Partial output before drop');
        assert.equal((caught as ChatStreamInterruptedError).reason, 'unexpected_eof');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  },
  {
    name: 'R54.4-b: consumeChatSseStream succeeds ONLY when event: end or data: [DONE] arrives',
    fn: async () => {
      const app = express();
      app.post('/done', (_req, res) => {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.flushHeaders?.();
        res.write(`data: ${JSON.stringify({ type: 'text', data: 'Complete answer' })}\n\n`);
        res.write('event: end\ndata: {}\n\n');
        res.end();
      });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address() as { port: number };
      try {
        const resp = await fetch(`http://127.0.0.1:${addr.port}/done`, { method: 'POST' });
        const result = await consumeChatSseStream(resp, {});
        assert.equal(result, 'Complete answer');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  },
  {
    name: 'R54.4-c: consumeChatSseStream accepts data: [DONE] terminal marker',
    fn: async () => {
      const app = express();
      app.post('/marker', (_req, res) => {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.flushHeaders?.();
        res.write(`data: ${JSON.stringify({ type: 'text', data: 'Hello [DONE] test' })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address() as { port: number };
      try {
        const resp = await fetch(`http://127.0.0.1:${addr.port}/marker`, { method: 'POST' });
        const result = await consumeChatSseStream(resp, {});
        assert.equal(result, 'Hello [DONE] test');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  },

  // --- R56.3: Zero Raw thinkingContent Persisted & __dgMeta Validation ---
  {
    name: 'R56.3-a: encodeMessageMetaIntoAttachments strips raw thinkingContent and unknown keys',
    fn: () => {
      const userFiles = [{ name: 'doc.md', content: '# Hi', type: 'text/markdown' }];
      const encoded = encodeMessageMetaIntoAttachments(userFiles, {
        editHistory: ['2+3'],
        activeVersionIndex: 1,
        thoughtDurationSeconds: 4,
        thinkingContent: 'SECRET_PRIVATE_CHAIN_OF_THOUGHT',
        // @ts-expect-error testing unknown injected key rejection
        injectedExtra: 'MUST_NOT_PERSIST',
      });
      const serialized = JSON.stringify(encoded);
      assert.ok(!serialized.includes('SECRET_PRIVATE_CHAIN_OF_THOUGHT'));
      assert.ok(!serialized.includes('injectedExtra'));
      assert.ok(!serialized.includes('MUST_NOT_PERSIST'));
      assert.ok(!serialized.includes('"thinkingContent"'));
      const decoded = decodeMessageMetaFromAttachments(encoded);
      assert.equal((decoded as Record<string, unknown>).thinkingContent, undefined);
      assert.equal(decoded.thoughtDurationSeconds, 4);
      assert.deepEqual(decoded.editHistory, ['2+3']);
      assert.deepEqual(stripInternalMetaAttachments(encoded), userFiles);
    },
  },
  {
    name: 'R56.3-b: decodeMessageMetaFromAttachments strips legacy stored raw thinkingContent',
    fn: () => {
      const legacy = [
        {
          [INTERNAL_MESSAGE_META_MARKER]: INTERNAL_MESSAGE_META_VERSION,
          thinkingContent: 'LEGACY_RAW_REASONING_MUST_NOT_EXPOSE',
          thoughtDurationSeconds: 12,
          stopped: true,
          stoppedReason: 'interrupted',
          evilField: 'drop-me',
        },
      ];
      const decoded = decodeMessageMetaFromAttachments(legacy);
      assert.equal((decoded as Record<string, unknown>).thinkingContent, undefined);
      assert.equal((decoded as Record<string, unknown>).evilField, undefined);
      assert.equal(decoded.thoughtDurationSeconds, 12);
      assert.equal(decoded.stopped, true);
      assert.equal(decoded.stoppedReason, 'interrupted');
    },
  },
  {
    name: 'R56.3-c: __dgMeta enforces bounds on editHistory, error length, and generationId',
    fn: () => {
      const longError = 'E'.repeat(5000);
      const longGen = 'g'.repeat(500);
      const manyEdits = Array.from({ length: 80 }, (_, i) => `edit-${i}`);
      const encoded = encodeMessageMetaIntoAttachments([], {
        editHistory: manyEdits,
        error: longError,
        generationId: longGen,
        stopped: true,
      });
      const decoded = decodeMessageMetaFromAttachments(encoded);
      assert.ok((decoded.editHistory?.length ?? 0) <= 50, 'editHistory must be bounded');
      assert.ok((decoded.error?.length ?? 0) <= 2000, 'error must be bounded');
      assert.ok((decoded.generationId?.length ?? 0) <= 128, 'generationId must be bounded');
      // Most recent edit must be preserved
      assert.equal(decoded.editHistory?.[decoded.editHistory.length - 1], 'edit-79');
    },
  },
  {
    name: 'R56.3-d: ChatGenerationCoordinator never attaches raw thinkingContent to finalized messages',
    fn: () => {
      const coord = new ChatGenerationCoordinator();
      const run = coord.start({
        sessionId: 'sess-no-think',
        userMessageId: 'u1',
        assistantMessageId: 'a1',
        baseMessages: [{ id: 'u1', role: 'user', content: '2+3' }],
      });
      coord.recordChunk(run.runId, '5', 'INTERNAL_THOUGHT_MUST_NOT_PERSIST');
      coord.recordThinkingDuration(run.runId, 100);
      const fin = coord.finalize(run.runId, 'completed', {
        thinkingContent: 'INTERNAL_THOUGHT_OVERRIDE',
        thoughtDurationSeconds: 100,
      });
      const msg = fin?.messages[1];
      assert.ok(msg);
      assert.equal((msg as unknown as Record<string, unknown>).thinkingContent, undefined);
      assert.equal(msg.thoughtDurationSeconds, 100);
      assert.equal(msg.content, '5');
    },
  },

  // --- R56.2: Keepalive Partial Flag, Attachment Safety, Write Queue Serialization & staleIgnored ---
  {
    name: 'R56.2-a: buildKeepaliveSessionsPayload explicitly marks partial:true and keepalive:true without thinkingContent',
    fn: () => {
      const built = buildKeepaliveSessionsPayload(
        [
          {
            id: 's1',
            title: 'Keepalive',
            updatedAt: 1000,
            messages: [
              { id: 'u1', role: 'user', content: 'Hello', editHistory: ['Hi'], activeVersionIndex: 1 },
              {
                id: 'a1',
                role: 'model',
                content: 'Partial',
                stopped: true,
                stoppedReason: 'user_partial',
                thinkingContent: 'MUST_NOT_APPEAR',
                thoughtDurationSeconds: 3,
              },
            ],
          },
        ],
        60_000,
        9,
      );
      assert.ok(built);
      const parsed = JSON.parse(built.body);
      assert.equal(parsed.partial, true);
      assert.equal(parsed.keepalive, true);
      assert.equal(parsed.clientRevision, 9);
      assert.equal(parsed.sessions[0].messages[1].thinkingContent, undefined);
      assert.equal(parsed.sessions[0].messages[1].thoughtDurationSeconds, 3);
      assert.equal(parsed.apiKeys, undefined);
      assert.equal(parsed.customSkills, undefined);
      assert.equal(parsed.preferences, undefined);
    },
  },
  {
    name: 'R56.2-b: serialized sync queue executes PUTs strictly in order and refuses advancing syncedRevision on staleIgnored',
    fn: async () => {
      const order: string[] = [];
      let releaseFirst: (() => void) | null = null;
      const firstGate = new Promise<void>((r) => {
        releaseFirst = r;
      });
      let callIdx = 0;

      const queue = createSerializedStateSyncQueue<{ clientRevision: number; label: string }>(async (payload) => {
        callIdx += 1;
        const myCall = callIdx;
        order.push(`start-${myCall}-rev${payload.clientRevision}`);
        if (myCall === 1) {
          await firstGate;
          order.push(`end-${myCall}-rev${payload.clientRevision}`);
          return { success: true, revision: payload.clientRevision };
        }
        if (myCall === 2) {
          order.push(`end-${myCall}-stale`);
          return { success: true, staleIgnored: true, revision: 99 };
        }
        order.push(`end-${myCall}-rev${payload.clientRevision}`);
        return { success: true, revision: payload.clientRevision };
      });

      const p1 = queue.enqueue({ clientRevision: 1, label: 'a' });
      const p2 = queue.enqueue({ clientRevision: 2, label: 'b' });
      releaseFirst!();

      const r1 = await p1;
      const r2 = await p2;
      assert.equal(r1.accepted, true);
      assert.equal(r2.accepted, false);
      assert.equal(r2.staleIgnored, true);
      assert.equal(queue.getSyncedRevision(), 1, 'syncedRevision must NOT advance when server returns staleIgnored:true');
      assert.deepEqual(order, [
        'start-1-rev1',
        'end-1-rev1',
        'start-2-rev2',
        'end-2-stale',
      ]);

      const r3 = await queue.enqueue({ clientRevision: 100, label: 'c' });
      assert.equal(r3.accepted, true);
      assert.equal(queue.getSyncedRevision(), 100);
    },
  },
  {
    name: 'R56.2-c: safe browser recovery record excludes credentials and thinkingContent',
    fn: () => {
      const rec = buildSafeRecoveryRecord('user-1', 'sess-1', [
        {
          id: 'u1',
          role: 'user',
          content: '2+4',
          editHistory: ['2+3'],
          activeVersionIndex: 1,
        },
        {
          id: 'a1',
          role: 'model',
          content: 'Partial',
          stopped: true,
          stoppedReason: 'user_partial',
          thinkingContent: 'SECRET_THOUGHT',
          thoughtDurationSeconds: 5,
        },
      ]);
      const raw = JSON.stringify(rec);
      assert.ok(!raw.includes('SECRET_THOUGHT'));
      assert.ok(!raw.includes('thinkingContent'));
      assert.equal(rec.userId, 'user-1');
      assert.equal(rec.sessionId, 'sess-1');
      assert.equal(rec.messages[1].thoughtDurationSeconds, 5);
    },
  },

  // --- R58.1 & R55.1: Draining, Stop During Draining, Interrupted Outcome ---
  {
    name: 'R58.1-a: coordinator supports transport_complete -> draining -> stopped without draining buffered tail',
    fn: () => {
      const coord = new ChatGenerationCoordinator();
      const run = coord.start({
        sessionId: 'sess-drain',
        userMessageId: 'u1',
        assistantMessageId: 'a1',
        baseMessages: [{ id: 'u1', role: 'user', content: 'List 80 items' }],
      });
      coord.recordChunk(run.runId, '1. Alpha\n2. Beta\n3. Gamma\n4. UnseenTail');
      coord.recordDisplayedText(run.runId, '1. Alpha\n2. Beta');
      coord.setPhase(run.runId, 'transport_complete');
      assert.equal(coord.isActive(run.runId), true);
      coord.setPhase(run.runId, 'draining');
      assert.equal(coord.isActive(run.runId), true);
      assert.equal(coord.getProgress(run.runId)?.phase, 'draining');

      const fin = coord.finalize(run.runId, 'stopped', { displayedContent: '1. Alpha\n2. Beta' });
      assert.equal(fin?.messages[1].content, '1. Alpha\n2. Beta');
      assert.equal(fin?.messages[1].stopped, true);
      // R7.1-02: stopping after provider transport completed reports truthful post-transport reason.
      assert.equal(fin?.messages[1].stoppedReason, 'user_after_provider_complete');
      assert.equal(fin?.messages[1].generationPhase, 'stopped');
    },
  },
  {
    name: 'R58.1-b: coordinator interrupted outcome preserves partial text with interrupted metadata',
    fn: () => {
      const coord = new ChatGenerationCoordinator();
      const run = coord.start({
        sessionId: 'sess-eof',
        userMessageId: 'u1',
        assistantMessageId: 'a1',
        baseMessages: [{ id: 'u1', role: 'user', content: 'Long reply' }],
      });
      coord.recordChunk(run.runId, 'Partial answer before EOF');
      const fin = coord.finalize(run.runId, 'interrupted', {
        displayedContent: 'Partial answer before EOF',
      });
      assert.ok(fin);
      const msg = fin.messages[1];
      assert.equal(msg.content, 'Partial answer before EOF');
      assert.equal(msg.stopped, true);
      assert.equal(msg.stoppedReason, 'interrupted');
      assert.equal(msg.generationPhase, 'interrupted');
      assert.equal(deduplicateSessionMessages(fin.messages).length, 2);
    },
  },
  {
    name: 'R58.1-c: interrupted before any text keeps honest placeholder and interrupted reason',
    fn: () => {
      const coord = new ChatGenerationCoordinator();
      const run = coord.start({
        sessionId: 'sess-eof-empty',
        userMessageId: 'u1',
        assistantMessageId: 'a1',
        baseMessages: [{ id: 'u1', role: 'user', content: 'Hi' }],
      });
      const fin = coord.finalize(run.runId, 'interrupted', { displayedContent: '' });
      assert.ok(fin);
      assert.equal(fin.messages[1].stopped, true);
      assert.equal(fin.messages[1].stoppedReason, 'interrupted');
      assert.equal(fin.messages[1].content, STOPPED_BEFORE_TEXT_MESSAGE);
      const allowedPhases: GenerationPhase[] = ['transport_complete', 'draining', 'interrupted', 'failed'];
      assert.ok(allowedPhases.includes(fin.messages[1].generationPhase!));
    },
  },
  {
    name: 'R55.1: session switch during draining preserves originating run independently of session B',
    fn: () => {
      const coord = new ChatGenerationCoordinator();
      const runA = coord.start({
        sessionId: 'sess-A',
        userMessageId: 'uA',
        assistantMessageId: 'aA',
        baseMessages: [{ id: 'uA', role: 'user', content: 'Prompt A' }],
      });
      coord.recordChunk(runA.runId, 'Full text A with tail');
      coord.recordDisplayedText(runA.runId, 'Full text');
      coord.setPhase(runA.runId, 'draining');

      const runB = coord.start({
        sessionId: 'sess-B',
        userMessageId: 'uB',
        assistantMessageId: 'aB',
        baseMessages: [{ id: 'uB', role: 'user', content: 'Prompt B' }],
      });
      coord.recordChunk(runB.runId, 'Answer B');

      assert.equal(coord.getRunForSession('sess-A'), runA.runId);
      assert.equal(coord.getProgress(runA.runId)?.phase, 'draining');
      assert.equal(coord.getRunForSession('sess-B'), runB.runId);

      const finA = coord.finalize(runA.runId, 'completed', { content: 'Full text A with tail' });
      assert.equal(finA?.messages[1].content, 'Full text A with tail');
      assert.equal(coord.isActive(runB.runId), true);
    },
  },
];

async function run() {
  let passed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS: ${t.name}`);
      passed += 1;
    } catch (err) {
      console.error(`FAIL: ${t.name}`);
      console.error(err);
      process.exit(1);
    }
  }
  console.log(`\n[BATCH-A-R1] ${passed}/${tests.length} checks passed.`);
}

void run();
