import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import * as jose from 'jose';

// Ensure ephemeral test secrets before importing server controllers.
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
}
if (!process.env.ENCRYPTION_MASTER_KEY) {
  process.env.ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
}
process.env.NODE_ENV = 'test';
process.env.ALLOW_SHARED_SERVER_GEMINI_KEY = 'false';
process.env.USE_EXECUTION_TOOLS = 'false';

import { di } from '../di.js';
import { router as chatRouter } from '../controllers/ChatController.js';
import {
  ChatStreamInterruptedError,
  consumeChatSseStream,
} from '../../client/services/geminiService.js';
import { thinkingStore } from '../../client/utils/transparencyLogger.js';

interface TestCase {
  name: string;
  fn: () => Promise<void>;
}

function createBarrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function signTestJwt(userId: string): Promise<string> {
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  return await new jose.SignJWT({ id: userId, email: `${userId}@example.test`, role: 'USER' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(secret);
}

async function withChatTestServer(
  run: (baseUrl: string, token: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', chatRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const token = await signTestJwt('00000000-0000-4000-8000-000000000001');

  try {
    await run(baseUrl, token);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function withStubbedLlmClient(
  streamFactory: (args: {
    model: string;
    contents: unknown;
    config?: { abortSignal?: AbortSignal };
  }) => AsyncGenerator<any, void, unknown>,
  run: () => Promise<void>,
): Promise<void> {
  const originalGetClient = di.llmService.getClient.bind(di.llmService);
  (di.llmService as any).getClient = () => ({
    models: {
      generateContentStream: async (args: any) => streamFactory(args),
      generateContent: async () => ({ text: 'stub-summary' }),
    },
  });
  try {
    await run();
  } finally {
    (di.llmService as any).getClient = originalGetClient;
  }
}

const textChunk = (text: string) => ({
  text,
  candidates: [{ content: { role: 'model', parts: [{ text }] } }],
});

const thoughtChunk = (thought: string) => ({
  candidates: [{ content: { role: 'model', parts: [{ text: thought, thought: true }] } }],
});

const tests: TestCase[] = [
  {
    name: 'SSE-01: real ChatController streams chunk 1 BEFORE upstream barrier releases chunk 2',
    fn: async () => {
      const gate = createBarrier();
      let chunk2Released = false;
      let chunk1SeenBeforeRelease = false;

      await withStubbedLlmClient(
        async function* () {
          yield textChunk('Alpha ');
          await gate.promise;
          chunk2Released = true;
          yield textChunk('Omega');
        },
        async () => {
          await withChatTestServer(async (baseUrl, token) => {
            const resp = await fetch(`${baseUrl}/api/chat`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({
                prompt: 'Test barrier streaming',
                model: 'gemini-2.5-flash',
                provider: 'google',
                customKey: 'SYNTHETIC_TEST_KEY_NOT_REAL',
              }),
            });

            assert.equal(resp.status, 200);
            assert.match(resp.headers.get('content-type') || '', /text\/event-stream/i);
            assert.match(resp.headers.get('cache-control') || '', /no-cache/i);
            assert.match(resp.headers.get('cache-control') || '', /no-transform/i);
            assert.equal(resp.headers.get('x-accel-buffering'), 'no');

            let lastAccumulated = '';
            const safetyTimer = setTimeout(() => gate.resolve(), 3000);
            try {
              await consumeChatSseStream(resp, {}, (accumulated) => {
                lastAccumulated = accumulated;
                if (accumulated.includes('Alpha') && !chunk2Released) {
                  chunk1SeenBeforeRelease = true;
                  gate.resolve();
                }
              });
            } finally {
              clearTimeout(safetyTimer);
            }

            assert.equal(chunk1SeenBeforeRelease, true, 'First chunk must arrive BEFORE barrier release');
            assert.equal(lastAccumulated, 'Alpha Omega');
          });
        },
      );
    },
  },
  {
    name: 'SSE-02: real ChatController handles immediate : sse connected handshake and delayed first token',
    fn: async () => {
      await withStubbedLlmClient(
        async function* () {
          await new Promise((r) => setTimeout(r, 80));
          yield textChunk('Delayed first token');
        },
        async () => {
          await withChatTestServer(async (baseUrl, token) => {
            const t0 = Date.now();
            const resp = await fetch(`${baseUrl}/api/chat`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({
                prompt: 'Delayed token',
                model: 'gemini-2.5-flash',
                provider: 'google',
                customKey: 'SYNTHETIC_TEST_KEY_NOT_REAL',
              }),
            });

            const headerMs = Date.now() - t0;
            assert.equal(resp.status, 200);
            assert.ok(headerMs < 2000, `Headers arrived too slowly: ${headerMs}ms`);

            const reader = resp.body!.getReader();
            const decoder = new TextDecoder();
            const firstRead = await reader.read();
            const firstText = decoder.decode(firstRead.value, { stream: true });
            assert.ok(firstText.includes(': sse connected'), `Expected handshake comment, got: ${firstText}`);

            let rest = firstText;
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              rest += decoder.decode(value, { stream: true });
            }
            assert.ok(rest.includes('Delayed first token'));
            assert.ok(rest.includes('event: end'));
          });
        },
      );
    },
  },
  {
    name: 'SSE-03: real ChatController streams large final chunk, Vietnamese diacritics, and emoji ZWJ cleanly',
    fn: async () => {
      const largeTail = Array.from({ length: 80 }, (_, i) => `${i + 1}. Tiếng Việt 🚀👨‍👩‍👧‍👦 item`).join('\n');
      await withStubbedLlmClient(
        async function* () {
          yield textChunk('Start\n');
          yield textChunk(largeTail);
        },
        async () => {
          await withChatTestServer(async (baseUrl, token) => {
            const resp = await fetch(`${baseUrl}/api/chat`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({
                prompt: 'Unicode large tail',
                model: 'gemini-2.5-flash',
                provider: 'google',
                customKey: 'SYNTHETIC_TEST_KEY_NOT_REAL',
              }),
            });

            let combined = '';
            await consumeChatSseStream(resp, {}, (accumulated) => {
              combined = accumulated;
            });
            assert.equal(combined, `Start\n${largeTail}`);
          });
        },
      );
    },
  },
  {
    name: 'SSE-04: real ChatController emits thought event between text deltas without corrupting text output',
    fn: async () => {
      await withStubbedLlmClient(
        async function* () {
          yield thoughtChunk('Checking arithmetic...');
          yield textChunk('Result: ');
          yield thoughtChunk('Final check.');
          yield textChunk('42');
        },
        async () => {
          await withChatTestServer(async (baseUrl, token) => {
            const resp = await fetch(`${baseUrl}/api/chat`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({
                prompt: 'Thought interleaving',
                model: 'gemini-2.5-flash',
                provider: 'google',
                customKey: 'SYNTHETIC_TEST_KEY_NOT_REAL',
              }),
            });

            thinkingStore.reset();
            let textAcc = '';
            await consumeChatSseStream(resp, {}, (accumulated) => {
              textAcc = accumulated;
            });
            assert.equal(textAcc, 'Result: 42');
            assert.ok(thinkingStore.get().text.includes('Checking arithmetic'));
          });
        },
      );
    },
  },
  {
    name: 'SSE-05: real ChatController reports upstream error after partial text honestly',
    fn: async () => {
      await withStubbedLlmClient(
        async function* () {
          yield textChunk('Partial answer ');
          throw new Error('503 SERVICE_UNAVAILABLE: upstream high demand');
        },
        async () => {
          await withChatTestServer(async (baseUrl, token) => {
            const resp = await fetch(`${baseUrl}/api/chat`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({
                prompt: 'Error after partial',
                model: 'gemini-2.5-flash',
                provider: 'google',
                customKey: 'SYNTHETIC_TEST_KEY_NOT_REAL',
              }),
            });

            let partial = '';
            let caught: unknown = null;
            try {
              await consumeChatSseStream(resp, {}, (accumulated) => {
                partial = accumulated;
              });
            } catch (err) {
              caught = err;
            }
            assert.equal(partial, 'Partial answer ');
            assert.ok(caught instanceof Error, 'Stream must propagate error event after partial text');
          });
        },
      );
    },
  },
  {
    name: 'SSE-06: client disconnect aborts upstream AbortSignal and cleans up listeners',
    fn: async () => {
      const firstChunkSent = createBarrier();
      const upstreamAborted = createBarrier();
      let sawAbort = false;

      await withStubbedLlmClient(
        async function* (args) {
          const signal = args.config?.abortSignal;
          signal?.addEventListener('abort', () => {
            sawAbort = true;
            upstreamAborted.resolve();
          });
          yield textChunk('First chunk before disconnect');
          firstChunkSent.resolve();
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
              sawAbort = true;
              upstreamAborted.resolve();
              return resolve();
            }
            signal?.addEventListener('abort', () => resolve(), { once: true });
            setTimeout(resolve, 4000);
          });
        },
        async () => {
          await withChatTestServer(async (baseUrl, token) => {
            const controller = new AbortController();
            const resp = await fetch(`${baseUrl}/api/chat`, {
              method: 'POST',
              signal: controller.signal,
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({
                prompt: 'Disconnect test',
                model: 'gemini-2.5-flash',
                provider: 'google',
                customKey: 'SYNTHETIC_TEST_KEY_NOT_REAL',
              }),
            });

            const reader = resp.body!.getReader();
            await firstChunkSent.promise;
            const first = await reader.read();
            assert.ok(first.value && first.value.byteLength > 0);

            controller.abort();
            await reader.cancel().catch(() => {});

            await Promise.race([
              upstreamAborted.promise,
              new Promise((_, reject) =>
                setTimeout(() => reject(new Error('Upstream AbortSignal was not fired on disconnect')), 2000),
              ),
            ]);
            assert.equal(sawAbort, true);
          });
        },
      );
    },
  },
  {
    name: 'SSE-07: consumeChatSseStream rejects unexpected EOF and invalid terminal event JSON',
    fn: async () => {
      const app = express();
      app.post('/split-utf8-eof', (_req, res) => {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.flushHeaders?.();
        const payload = Buffer.from(`data: ${JSON.stringify({ type: 'text', data: 'Tiếng Việt 🚀' })}\n\n`, 'utf8');
        const mid = Math.floor(payload.length / 2);
        res.write(payload.subarray(0, mid));
        setTimeout(() => {
          res.write(payload.subarray(mid));
          res.end(); // Missing event: end
        }, 15);
      });
      app.post('/invalid-end', (_req, res) => {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.flushHeaders?.();
        res.write(`data: ${JSON.stringify({ type: 'text', data: 'Hi' })}\n\n`);
        res.write('event: end\ndata: {not-valid-json\n\n');
        res.end();
      });
      app.post('/coalesced-events', (_req, res) => {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.flushHeaders?.();
        res.write(
          `: sse connected\n\ndata: ${JSON.stringify({ type: 'text', data: 'One ' })}\n\n` +
          `data: ${JSON.stringify({ type: 'text', data: 'Two' })}\n\n` +
          `event: end\ndata: {}\n\n`,
        );
        res.end();
      });

      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}`;

      try {
        // 1) Unexpected EOF after split UTF-8
        const r1 = await fetch(`${base}/split-utf8-eof`, { method: 'POST' });
        let partial1 = '';
        await assert.rejects(
          () => consumeChatSseStream(r1, {}, (accumulated) => { partial1 = accumulated; }),
          (err: any) => {
            assert.ok(err instanceof ChatStreamInterruptedError);
            assert.equal(err.reason, 'unexpected_eof');
            assert.equal(err.partialText, 'Tiếng Việt 🚀');
            return true;
          },
        );
        assert.equal(partial1, 'Tiếng Việt 🚀');

        // 2) Invalid JSON in event: end
        const r2 = await fetch(`${base}/invalid-end`, { method: 'POST' });
        await assert.rejects(
          () => consumeChatSseStream(r2, {}, () => {}),
          (err: any) => {
            assert.ok(err instanceof ChatStreamInterruptedError);
            assert.equal(err.reason, 'invalid_terminal');
            return true;
          },
        );

        // 3) Multiple coalesced SSE events in one network chunk
        const r3 = await fetch(`${base}/coalesced-events`, { method: 'POST' });
        let combined3 = '';
        await consumeChatSseStream(r3, {}, (accumulated) => { combined3 = accumulated; });
        assert.equal(combined3, 'One Two');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  },
];

async function main() {
  let passed = 0;
  for (const t of tests) {
    await t.fn();
    console.log(`PASS: ${t.name}`);
    passed += 1;
  }
  console.log(`\n[BATCH-A-STREAMING-INT] ${passed}/${tests.length} checks passed.`);
}

main().catch((err) => {
  console.error('[BATCH-A-STREAMING-INT] FAILED:', err);
  process.exit(1);
});
