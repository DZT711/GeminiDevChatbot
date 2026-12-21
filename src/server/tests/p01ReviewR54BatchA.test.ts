import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  STOPPED_BEFORE_TEXT_MESSAGE,
  createSseStreamParser,
  decodeMessageMetaFromAttachments,
  encodeMessageMetaIntoAttachments,
  extractVisibleTextForStop,
  stripInternalMetaAttachments,
} from '../../shared/streamingProtocol.js';
import {
  createAdaptiveRevealController,
  createStreamTelemetry,
  isInsideFencedCodeBlock,
  splitGraphemes,
} from '../../shared/adaptiveReveal.js';
import { splitMarkdownBlocks } from '../../shared/progressiveMarkdown.js';
import {
  ChatGenerationCoordinator,
  buildKeepaliveSessionsPayload,
  deduplicateSessionMessages,
} from '../../client/services/chatGenerationCoordinator.js';
import { ChatHttpError } from '../../client/services/geminiService.js';
import type { Message } from '../../client/services/chatSessionManager.js';

interface TestCase {
  name: string;
  fn: () => void | Promise<void>;
}

const tests: TestCase[] = [
  // --- SSE Parser & UTF-8 ---
  {
    name: '01. SSE parser handles multi-byte UTF-8 split across byte chunks (Vietnamese & emoji)',
    fn: () => {
      const sample = 'Xin chào Việt Nam! 🚀✨';
      const payload = `data: ${JSON.stringify({ type: 'text', data: sample })}\n\n`;
      const bytes = new TextEncoder().encode(payload);
      const events: string[] = [];
      const parser = createSseStreamParser({
        onEvent: (evt) => {
          const parsed = parser.parseJson<{ type: string; data: string }>(evt.data);
          if (parsed?.data) events.push(parsed.data);
        },
      });
      // Feed 1 byte at a time to stress every multi-byte UTF-8 boundary
      for (let i = 0; i < bytes.length; i++) {
        parser.pushBytes(bytes.subarray(i, i + 1));
      }
      parser.flush();
      assert.deepEqual(events, [sample]);
    },
  },
  {
    name: '02. SSE parser handles CRLF delimiters and optional colon spacing',
    fn: () => {
      const events: Array<{ event: string; data: string }> = [];
      const parser = createSseStreamParser({
        onEvent: (evt) => events.push({ event: evt.event, data: evt.data }),
      });
      parser.pushText('data:first\r\n\r\nevent: custom\r\ndata: second\r\n\r\n');
      parser.flush();
      assert.deepEqual(events, [
        { event: 'message', data: 'first' },
        { event: 'custom', data: 'second' },
      ]);
    },
  },
  {
    name: '03. SSE parser handles split CR/LF across chunk boundaries',
    fn: () => {
      const events: string[] = [];
      const parser = createSseStreamParser({
        onEvent: (evt) => events.push(evt.data),
      });
      parser.pushText('data: hello\r');
      parser.pushText('\n\r');
      parser.pushText('\ndata: world\r\n\r\n');
      parser.flush();
      assert.deepEqual(events, ['hello', 'world']);
    },
  },
  {
    name: '04. SSE parser emits heartbeats for comment lines without polluting data events',
    fn: () => {
      const heartbeats: string[] = [];
      const events: string[] = [];
      const parser = createSseStreamParser({
        onHeartbeat: (comment) => heartbeats.push(comment),
        onEvent: (evt) => events.push(evt.data),
      });
      parser.pushText(': sse connected\n\n: keepalive\n\ndata: ok\n\n');
      parser.flush();
      assert.deepEqual(heartbeats, ['sse connected', 'keepalive']);
      assert.deepEqual(events, ['ok']);
    },
  },
  {
    name: '05. SSE parser handles split [DONE] marker across chunks',
    fn: () => {
      let doneCount = 0;
      const events: string[] = [];
      const parser = createSseStreamParser({
        onDone: () => {
          doneCount += 1;
        },
        onEvent: (evt) => events.push(evt.data),
      });
      parser.pushText('data: chunk1\n\ndata: [DO');
      parser.pushText('NE]\n\n');
      parser.flush();
      assert.equal(doneCount, 1);
      assert.deepEqual(events, ['chunk1']);
    },
  },
  {
    name: '06. SSE parser flushes final trailing event lacking blank line on EOF',
    fn: () => {
      const events: string[] = [];
      const parser = createSseStreamParser({
        onEvent: (evt) => events.push(evt.data),
      });
      parser.pushText('data: trailing-no-newline');
      assert.equal(events.length, 0);
      parser.flush();
      assert.deepEqual(events, ['trailing-no-newline']);
    },
  },
  {
    name: '07. SSE parser survives malformed JSON payload without breaking subsequent frames',
    fn: () => {
      const malformed: string[] = [];
      const valid: string[] = [];
      const parser = createSseStreamParser({
        onMalformed: (raw) => malformed.push(raw),
        onEvent: (evt) => {
          const parsed = parser.parseJson<{ text?: string }>(evt.data);
          if (parsed?.text) valid.push(parsed.text);
        },
      });
      parser.pushText('data: {bad json\n\ndata: {"text":"recovered"}\n\n');
      parser.flush();
      assert.equal(malformed.length, 1);
      assert.deepEqual(valid, ['recovered']);
    },
  },
  {
    name: '08. SSE parser emits onDone on event: end with empty data',
    fn: () => {
      let doneCount = 0;
      const parser = createSseStreamParser({ onDone: () => { doneCount += 1; } });
      parser.pushText('event: end\ndata: {}\n\n');
      parser.flush();
      assert.equal(doneCount, 1);
    },
  },
  {
    name: '09. SSE parser handles multi-line data fields joined with LF',
    fn: () => {
      const events: string[] = [];
      const parser = createSseStreamParser({ onEvent: (evt) => events.push(evt.data) });
      parser.pushText('data: line1\ndata: line2\n\n');
      parser.flush();
      assert.deepEqual(events, ['line1\nline2']);
    },
  },

  // --- Adaptive Reveal & Grapheme Safety ---
  {
    name: '10. splitGraphemes preserves Vietnamese combining marks and emoji ZWJ sequences',
    fn: () => {
      const decomposed = 'Tie\u0302\u0301ng Vie\u0323\u0302t';
      const clusters = splitGraphemes(decomposed);
      assert.equal(clusters.join(''), decomposed);
      assert.ok(clusters.length < Array.from(decomposed).length, 'Combining marks must stay attached');

      const family = '👨‍👩‍👧‍👦ok';
      const emojiClusters = splitGraphemes(family);
      assert.equal(emojiClusters[0], '👨‍👩‍👧‍👦');
      assert.equal(emojiClusters.slice(1).join(''), 'ok');
    },
  },
  {
    name: '11. adaptive reveal emits first visible text immediately on first step',
    fn: () => {
      const ctrl = createAdaptiveRevealController();
      ctrl.setReceivedText('Hello progressive world');
      assert.equal(ctrl.getSnapshot().displayedText, '');
      const changed = ctrl.step(16.67);
      assert.equal(changed, true);
      assert.ok(ctrl.getSnapshot().displayedText.length >= 2);
      assert.ok(ctrl.getSnapshot().displayedText.length < 'Hello progressive world'.length);
    },
  },
  {
    name: '12. adaptive reveal paces code blocks faster than prose',
    fn: () => {
      const proseCtrl = createAdaptiveRevealController({ proseCps: 100, codeCps: 260 });
      const codeCtrl = createAdaptiveRevealController({ proseCps: 100, codeCps: 260 });
      const proseText = 'a'.repeat(400);
      const codeText = '```ts\n' + 'x'.repeat(400);
      proseCtrl.setReceivedText(proseText);
      codeCtrl.setReceivedText(codeText);
      // Warm up past initial batch
      proseCtrl.step(16.67);
      codeCtrl.step(16.67);
      // Advance into code block on codeCtrl
      for (let i = 0; i < 6; i++) {
        proseCtrl.step(30);
        codeCtrl.step(30);
      }
      assert.equal(isInsideFencedCodeBlock(codeCtrl.getSnapshot().displayedText), true);
      assert.ok(codeCtrl.getSnapshot().displayedText.length > proseCtrl.getSnapshot().displayedText.length);
    },
  },
  {
    name: '13. adaptive reveal drains post-transport backlog strictly under 1000ms',
    fn: () => {
      const ctrl = createAdaptiveRevealController({ maxPostTransportDrainMs: 700 });
      ctrl.setReceivedText('word '.repeat(250));
      ctrl.step(16.67);
      ctrl.markTransportComplete();
      let elapsed = 0;
      while (!ctrl.getSnapshot().isDrained && elapsed < 1000) {
        ctrl.step(16.67);
        elapsed += 16.67;
      }
      assert.equal(ctrl.getSnapshot().isDrained, true);
      assert.ok(elapsed < 1000, `Expected drain < 1000ms, got ${elapsed}`);
    },
  },
  {
    name: '14. adaptive reveal stop() freezes exact visible text without draining buffered tail',
    fn: () => {
      const ctrl = createAdaptiveRevealController();
      const fullText = 'Visible prefix ' + 'BUFFERED_TAIL_MUST_NOT_APPEAR '.repeat(20);
      ctrl.setReceivedText(fullText);
      ctrl.step(16.67);
      ctrl.step(30);
      const beforeStop = ctrl.getSnapshot().displayedText;
      const stoppedText = ctrl.stop();
      assert.equal(stoppedText, beforeStop);
      assert.ok(!stoppedText.includes('BUFFERED_TAIL_MUST_NOT_APPEAR'));
      // Late chunks and further steps after Stop must never change visible output
      ctrl.setReceivedText(fullText + 'LATE_CHUNK');
      assert.equal(ctrl.step(500), false);
      assert.equal(ctrl.flushAll(), beforeStop);
      assert.equal(ctrl.getSnapshot().displayedText, beforeStop);
    },
  },
  {
    name: '15. adaptive reveal respects prefers-reduced-motion with instant reveal',
    fn: () => {
      const ctrl = createAdaptiveRevealController({ reducedMotion: true });
      const text = 'Instant reveal under reduced motion.';
      ctrl.setReceivedText(text);
      assert.equal(ctrl.getSnapshot().displayedText, text);
      assert.equal(ctrl.getSnapshot().isDrained, true);
    },
  },
  {
    name: '16. adaptive reveal fast-forwards hidden tabs and reconciles cleanly',
    fn: () => {
      const ctrl = createAdaptiveRevealController();
      ctrl.setReceivedText('A'.repeat(200));
      ctrl.step(16.67);
      assert.equal(ctrl.getSnapshot().isDrained, false);
      ctrl.setHidden(true);
      assert.equal(ctrl.getSnapshot().isDrained, true);
      assert.equal(ctrl.getSnapshot().displayedText.length, 200);
      ctrl.setHidden(false);
      assert.equal(ctrl.getSnapshot().displayedText.length, 200);
    },
  },
  {
    name: '17. stream telemetry records numeric metrics only (never prompt/content/key)',
    fn: () => {
      const t = createStreamTelemetry(100);
      t.markFirstByte();
      t.markFirstToken();
      t.markFirstVisibleText();
      t.recordChunk(42);
      t.recordChunk(18);
      t.markTransportDone();
      t.markPresentationDone();
      const metrics = t.getMetrics();
      const keys = Object.keys(metrics).sort();
      assert.deepEqual(keys, [
        'bytesReceived',
        'chunksReceived',
        'presentationOverheadMs',
        'streamDurationMs',
        'ttfbMs',
        'ttftMs',
        'ttfvtMs',
      ]);
      assert.equal(metrics.chunksReceived, 2);
      assert.equal(metrics.bytesReceived, 60);
    },
  },

  // --- Progressive Markdown Splitting ---
  {
    name: '18. splitMarkdownBlocks keeps completed prose stable and isolates unclosed code fence in tail',
    fn: () => {
      const md = 'Intro paragraph.\n\nSecond paragraph.\n\n```ts\nconst a = 1;\n\nconst b = 2;';
      const res = splitMarkdownBlocks(md);
      assert.deepEqual(res.stableBlocks, ['Intro paragraph.', 'Second paragraph.']);
      assert.equal(res.tailBlock, '```ts\nconst a = 1;\n\nconst b = 2;');
    },
  },
  {
    name: '19. splitMarkdownBlocks promotes closed fenced code block with internal blank lines to stable',
    fn: () => {
      const md = '```js\nconst a = 1;\n\nconst b = 2;\n```\n\nFinal note';
      const res = splitMarkdownBlocks(md);
      assert.deepEqual(res.stableBlocks, ['```js\nconst a = 1;\n\nconst b = 2;\n```']);
      assert.equal(res.tailBlock, 'Final note');
    },
  },
  {
    name: '20. splitMarkdownBlocks keeps unclosed display math block inside tail',
    fn: () => {
      const md = 'Theorem:\n\n$$\na^2 + b^2\n\n= c^2';
      const res = splitMarkdownBlocks(md);
      assert.deepEqual(res.stableBlocks, ['Theorem:']);
      assert.equal(res.tailBlock, '$$\na^2 + b^2\n\n= c^2');
    },
  },

  // --- Message Metadata Envelope ---
  {
    name: '21. message metadata envelope round-trips string[] editHistory, activeVersionIndex, stopped, and error',
    fn: () => {
      const userFiles = [{ name: 'notes.txt', content: 'hi', type: 'text/plain' }];
      const encoded = encodeMessageMetaIntoAttachments(userFiles, {
        editHistory: ['2+3', '2+4'],
        activeVersionIndex: 2,
        stopped: true,
        stoppedReason: 'user_partial',
        error: 'Temporary overload',
        errorStatus: 503,
        thinkingContent: 'Checked arithmetic',
        thoughtDurationSeconds: 1.5,
        isFallback: true,
      });
      const decoded = decodeMessageMetaFromAttachments(encoded);
      assert.deepEqual(decoded.editHistory, ['2+3', '2+4']);
      assert.equal(decoded.activeVersionIndex, 2);
      assert.equal(decoded.stopped, true);
      assert.equal(decoded.stoppedReason, 'user_partial');
      assert.equal(decoded.error, 'Temporary overload');
      assert.equal(decoded.errorStatus, 503);
      assert.equal((decoded as Record<string, unknown>).thinkingContent, undefined);
      assert.equal(decoded.thoughtDurationSeconds, 1.5);
      assert.equal(decoded.isFallback, true);
      assert.deepEqual(stripInternalMetaAttachments(encoded), userFiles);
    },
  },
  {
    name: '22. extractVisibleTextForStop returns honest placeholder before text and exact prefix after text',
    fn: () => {
      assert.deepEqual(extractVisibleTextForStop('   '), {
        content: STOPPED_BEFORE_TEXT_MESSAGE,
        stoppedReason: 'user_before_text',
      });
      assert.deepEqual(extractVisibleTextForStop('Exact visible'), {
        content: 'Exact visible',
        stoppedReason: 'user_partial',
      });
    },
  },

  // --- Generation Coordinator (DG53-B, DG53-E, DG53-F) ---
  {
    name: '23. coordinator isolates concurrent generations across sessions A and B',
    fn: () => {
      const coord = new ChatGenerationCoordinator();
      const userA: Message = { id: 'uA', role: 'user', content: 'Question A' };
      const userB: Message = { id: 'uB', role: 'user', content: 'Question B' };
      const runA = coord.start({
        sessionId: 'sess-A',
        userMessageId: 'uA',
        assistantMessageId: 'aA',
        baseMessages: [userA],
        userId: 'user-1',
        provider: 'google',
        modelName: 'gemini-2.5-flash',
      });
      const runB = coord.start({
        sessionId: 'sess-B',
        userMessageId: 'uB',
        assistantMessageId: 'aB',
        baseMessages: [userB],
        userId: 'user-1',
        provider: 'google',
        modelName: 'gemini-2.5-flash',
      });

      assert.equal(coord.isActive(runA.runId), true);
      assert.equal(coord.isActive(runB.runId), true);
      assert.deepEqual(coord.getActiveSessionIds().sort(), ['sess-A', 'sess-B']);

      coord.recordChunk(runA.runId, 'Answer A');
      coord.recordChunk(runB.runId, 'Answer B');

      const finA = coord.finalize(runA.runId, 'completed');
      const finB = coord.finalize(runB.runId, 'completed');
      assert.equal(finA?.binding.sessionId, 'sess-A');
      assert.equal(finA?.messages[1]?.content, 'Answer A');
      assert.equal(finB?.binding.sessionId, 'sess-B');
      assert.equal(finB?.messages[1]?.content, 'Answer B');
    },
  },
  {
    name: '24. coordinator preserves stopped-before-text assistant message (DG53-E)',
    fn: () => {
      const coord = new ChatGenerationCoordinator();
      const userMsg: Message = { id: 'u1', role: 'user', content: 'Write an essay' };
      const run = coord.start({
        sessionId: 'sess-stop',
        userMessageId: 'u1',
        assistantMessageId: 'a1',
        baseMessages: [userMsg],
      });
      const res = coord.finalize(run.runId, 'stopped', { displayedContent: '' });
      assert.ok(res);
      assert.equal(res.messages.length, 2);
      assert.equal(res.messages[1].stopped, true);
      assert.equal(res.messages[1].stoppedReason, 'user_before_text');
      assert.equal(res.messages[1].content, STOPPED_BEFORE_TEXT_MESSAGE);
      // Must survive deduplicateSessionMessages
      const deduped = deduplicateSessionMessages(res.messages);
      assert.equal(deduped.length, 2);
    },
  },
  {
    name: '25. coordinator stop after partial text freezes exact displayedContent (no buffered tail drain)',
    fn: () => {
      const coord = new ChatGenerationCoordinator();
      const userMsg: Message = { id: 'u1', role: 'user', content: 'List 100 items' };
      const run = coord.start({
        sessionId: 'sess-partial',
        userMessageId: 'u1',
        assistantMessageId: 'a1',
        baseMessages: [userMsg],
      });
      coord.recordChunk(run.runId, '1. Alpha\n2. Beta\n3. Gamma\n4. SecretBufferedTail');
      coord.recordDisplayedText(run.runId, '1. Alpha\n2. Beta');
      const res = coord.finalize(run.runId, 'stopped', { displayedContent: '1. Alpha\n2. Beta' });
      assert.equal(res?.messages[1].content, '1. Alpha\n2. Beta');
      assert.equal(res?.messages[1].stoppedReason, 'user_partial');
      assert.equal(coord.recordChunk(run.runId, 'LATE_AFTER_STOP'), false);
    },
  },
  {
    name: '26. coordinator finalize is idempotent on repeated Stop calls',
    fn: () => {
      const coord = new ChatGenerationCoordinator();
      const run = coord.start({
        sessionId: 'sess-idem',
        userMessageId: 'u1',
        assistantMessageId: 'a1',
        baseMessages: [{ id: 'u1', role: 'user', content: 'Hi' }],
      });
      const first = coord.finalize(run.runId, 'stopped', { displayedContent: '' });
      const second = coord.finalize(run.runId, 'stopped', { displayedContent: '' });
      assert.equal(first?.alreadyFinalized, false);
      assert.equal(second, null);
      assert.equal(coord.isFinalized(run.runId), true);
    },
  },
  {
    name: '27. keepalive payload preserves editHistory, activeVersionIndex, stoppedReason, error, and clientRevision',
    fn: () => {
      const built = buildKeepaliveSessionsPayload(
        [
          {
            id: 's1',
            title: 'Arithmetic',
            updatedAt: Date.now(),
            messages: [
              { id: 'u1', role: 'user', content: '2+4', editHistory: ['2+3'], activeVersionIndex: 1 },
              {
                id: 'a1',
                role: 'model',
                content: STOPPED_BEFORE_TEXT_MESSAGE,
                stopped: true,
                stoppedReason: 'user_before_text',
                thinkingContent: 'Thinking...',
              },
            ],
          },
        ],
        60_000,
        7,
      );
      assert.ok(built);
      const parsed = JSON.parse(built.body);
      assert.equal(parsed.clientRevision, 7);
      assert.deepEqual(parsed.sessions[0].messages[0].editHistory, ['2+3']);
      assert.equal(parsed.sessions[0].messages[0].activeVersionIndex, 1);
      assert.equal(parsed.sessions[0].messages[1].stoppedReason, 'user_before_text');
      assert.equal(parsed.sessions[0].messages[1].thinkingContent, undefined);
    },
  },
  {
    name: '28. ChatHttpError preserves HTTP 503 status and retryable flag',
    fn: () => {
      const err = new ChatHttpError('Model experiencing high demand', 503, 'HIGH_DEMAND', true);
      assert.equal(err.status, 503);
      assert.equal(err.code, 'HIGH_DEMAND');
      assert.equal(err.retryable, true);
      assert.equal(err.name, 'ChatHttpError');
    },
  },
  {
    name: '29. deduplicateSessionMessages keeps empty assistant error messages',
    fn: () => {
      const list: Message[] = [
        { id: 'u1', role: 'user', content: 'Prompt' },
        { id: 'a1', role: 'model', content: '', error: 'HTTP 503', errorStatus: 503 },
      ];
      assert.equal(deduplicateSessionMessages(list).length, 2);
    },
  },
  // --- Real Local HTTP Streaming Relay Integration Test ---
  {
    name: '30. local HTTP SSE endpoint streams incremental chunks with unbuffered headers and aborts on disconnect',
    fn: async () => {
      const app = express();
      let serverSawDisconnect = false;
      let disconnectResolve: (() => void) | null = null;
      const disconnected = new Promise<void>((resolve) => {
        disconnectResolve = resolve;
      });
      let releaseSecondChunk: (() => void) | null = null;
      const secondGate = new Promise<void>((resolve) => {
        releaseSecondChunk = resolve;
      });

      app.post('/api/test-stream', (req, res) => {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();
        res.write(': sse connected\n\n');

        const onClose = () => {
          if (!res.writableEnded) {
            serverSawDisconnect = true;
            disconnectResolve?.();
          }
        };
        req.on('close', onClose);
        res.on('close', onClose);

        res.write(`data: ${JSON.stringify({ type: 'text', data: 'FIRST_CHUNK ' })}\n\n`);
        if (req.query.hold === '1') {
          // Intentionally keep stream open until client aborts
          return;
        }
        void secondGate.then(() => {
          if (!res.writableEnded && !res.destroyed) {
            res.write(`data: ${JSON.stringify({ type: 'text', data: 'SECOND_CHUNK' })}\n\n`);
            res.write('event: end\ndata: {}\n\n');
            res.end();
          }
        });
      });

      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address() as { port: number };
      const url = `http://127.0.0.1:${addr.port}/api/test-stream`;

      try {
        // Test A: First chunk arrives BEFORE stream completes
        const response = await fetch(url, { method: 'POST' });
        assert.equal(response.headers.get('cache-control'), 'no-cache, no-transform');
        assert.equal(response.headers.get('x-accel-buffering'), 'no');
        const reader = response.body!.getReader();
        const chunks: string[] = [];
        const heartbeats: string[] = [];
        const parser = createSseStreamParser({
          onHeartbeat: (h) => heartbeats.push(h),
          onEvent: (evt) => {
            if (evt.event === 'end') return;
            const parsed = parser.parseJson<{ type: string; data: string }>(evt.data);
            if (parsed?.type === 'text') chunks.push(parsed.data);
          },
        });

        // Read until FIRST_CHUNK arrives BEFORE releasing secondGate
        const t0 = Date.now();
        while (chunks.length === 0) {
          const { done, value } = await reader.read();
          assert.equal(done, false);
          parser.pushBytes(value);
        }
        const tFirst = Date.now() - t0;
        assert.deepEqual(heartbeats, ['sse connected']);
        assert.deepEqual(chunks, ['FIRST_CHUNK ']);
        assert.ok(tFirst < 2000);

        // Now release second chunk and verify stream completes incrementally
        releaseSecondChunk!();
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            parser.flush();
            break;
          }
          parser.pushBytes(value);
        }
        assert.deepEqual(chunks, ['FIRST_CHUNK ', 'SECOND_CHUNK']);

        // Test B: Client disconnect triggers server abort propagation
        serverSawDisconnect = false;
        const abortCtrl = new AbortController();
        const secondResp = await fetch(`${url}?hold=1`, { method: 'POST', signal: abortCtrl.signal });
        const secondReader = secondResp.body!.getReader();
        await secondReader.read();
        abortCtrl.abort();
        await secondReader.cancel().catch(() => {});
        await Promise.race([
          disconnected,
          new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Disconnect not observed')), 2000)),
        ]);
        assert.equal(serverSawDisconnect, true);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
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
  console.log(`\n[R54-BATCH-A] ${passed}/${tests.length} checks passed.`);
}

void run();
