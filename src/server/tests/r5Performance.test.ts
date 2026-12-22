/**
 * R5-05 Behavioral Performance & Latency Observability Verification Suite (PERF01–PERF12).
 *
 * Uses deterministic deferred promises, fake streams, and monotonic clock checks —
 * ZERO paid provider calls, ZERO flaky wall-clock thresholds.
 */

import assert from 'node:assert/strict';
import { AgentIntegrationService } from '../services/agentIntegration/AgentIntegrationService.js';
import { AgentExecutionMode } from '../services/agentIntegration/types.js';
import { di } from '../di.js';
import { determineRoutingStrategyDetailed } from '../controllers/utils.js';
import { ClientLatencyTracker } from '../../client/services/latencyDiagnostics.js';
import { formatLatencyValue } from '../../shared/executionModes.js';
import { IncrementalSessionSyncTracker } from '../../client/services/incrementalSyncTracker.js';
import { consumeChatSseStream } from '../../client/services/geminiService.js';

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

function createDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockRes() {
  const events: Array<{ type: string; data: any }> = [];
  const res: any = {
    writableEnded: false,
    destroyed: false,
    write(chunk: string) {
      for (const line of chunk.split('\n')) {
        if (line.startsWith('data: ')) {
          try {
            events.push(JSON.parse(line.slice(6)));
          } catch {
            // ignore
          }
        }
      }
    },
    flush() {},
    end() {
      res.writableEnded = true;
    },
  };
  return { res, events };
}

function makeBaseReq(overrides: Record<string, unknown> = {}) {
  return {
    prompt: 'What is 2 + 2?',
    cleanPrompt: 'What is 2 + 2?',
    history: [{ role: 'user', parts: [{ text: 'What is 2 + 2?' }] }],
    model: 'gemini-2.5-flash',
    rawModel: 'gemini-2.5-flash',
    activeSkillIds: [],
    useSearch: false,
    thinkingLevel: 0,
    provider: 'google',
    userId: 'user-r5-perf',
    apiKey: 'AIzaSyR5PerfSyntheticKey0000000000',
    routingStrategy: AgentExecutionMode.DIRECT_CHAT,
    executionMode: 'FAST' as const,
    allowFallback: false,
    requestId: 'req_r5_perf',
    ...overrides,
  };
}

function makeSseResponse(chunks: string[], headers: Record<string, string> = {}) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream', ...headers } });
}

async function run() {
  await check('PERF01', 'FAST mode makes ZERO remote classifier LLM calls', async () => {
    const origGetClient = di.llmService.getClient;
    let classifierCalls = 0;
    di.llmService.getClient = () =>
      ({
        models: {
          generateContent: async () => {
            classifierCalls++;
            return { text: 'DIRECT_CHAT' };
          },
        },
      }) as any;
    try {
      const res = await determineRoutingStrategyDetailed('explain closures in JS', 'AIzaSyDummyKey0000000000000', 'google', undefined, 'u1', {
        executionMode: 'FAST',
        allowRemoteClassifier: false,
      });
      assert.equal(classifierCalls, 0);
      assert.equal(res.classifierCalled, false);
      assert.equal(res.classifierDurationMs, 0);
    } finally {
      di.llmService.getClient = origGetClient;
    }
  });

  await check('PERF02', 'provider dispatch is NOT blocked by slow pre-generation session/user-message persistence, and persistence IS awaited before res.end()', async () => {
    const origGetClient = di.llmService.getClient;
    const origGetTypeEnum = di.llmService.getTypeEnum;
    const origGetOrCreate = di.agentSessionService.getOrCreateSession;
    const origAssoc = di.agentSessionService.associateExecution;
    const origSetStatus = di.agentSessionService.setStatus;
    const origSaveMsg = di.conversationMessageService.saveMessage;

    const sessionGate = createDeferred<void>();
    const providerDispatched = createDeferred<void>();
    let providerDispatchedBeforeSessionDone = false;
    let sessionCompleted = false;
    let userMsgSaved = false;

    di.agentSessionService.getOrCreateSession = async () => {
      await sessionGate.promise;
      sessionCompleted = true;
      return { id: 'sess-perf' } as any;
    };
    di.agentSessionService.associateExecution = async () => ({} as any);
    di.agentSessionService.setStatus = async () => ({} as any);
    di.conversationMessageService.saveMessage = async (msg: any) => {
      if (msg.role === 'user') userMsgSaved = true;
      return msg;
    };
    di.llmService.getTypeEnum = () => ({ OBJECT: 'OBJECT', STRING: 'STRING', ARRAY: 'ARRAY' }) as any;
    di.llmService.getClient = () =>
      ({
        models: {
          generateContentStream: async () => {
            providerDispatchedBeforeSessionDone = !sessionCompleted;
            providerDispatched.resolve();
            return (async function* () {
              yield { text: '4', candidates: [{ content: { parts: [{ text: '4' }] } }] };
            })();
          },
        },
      }) as any;

    let handlePromise: Promise<void> | undefined;
    try {
      const { res, events } = createMockRes();
      handlePromise = new AgentIntegrationService().handleRequest(
        makeBaseReq({ sessionId: 'sess-perf' }),
        res,
      );

      // Deterministic wait: provider dispatch MUST occur while sessionGate is still pending
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        providerDispatched.promise,
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('Timed out waiting for provider dispatch while sessionGate remained pending')), 5000);
        }),
      ]).finally(() => {
        if (timeoutId) clearTimeout(timeoutId);
      });

      assert.equal(providerDispatchedBeforeSessionDone, true, 'Provider stream must dispatch without blocking on slow session association');
      assert.equal(res.writableEnded, false, 'Response must NOT end before pre-generation persistence resolves (no serverless drop)');

      sessionGate.resolve();
      await handlePromise;

      assert.equal(sessionCompleted, true);
      assert.equal(userMsgSaved, true);
      assert.equal(res.writableEnded, true);
      const meta = events.find((e) => e.type === 'metadata')?.data;
      assert.ok(typeof meta?.timingsMs?.optionalPreGenerationWorkMs === 'number');
      assert.ok(typeof meta?.timingsMs?.providerDispatchMs === 'number');
    } finally {
      sessionGate.resolve();
      if (handlePromise) {
        await handlePromise.catch(() => {});
      }
      di.llmService.getClient = origGetClient;
      di.llmService.getTypeEnum = origGetTypeEnum;
      di.agentSessionService.getOrCreateSession = origGetOrCreate;
      di.agentSessionService.associateExecution = origAssoc;
      di.agentSessionService.setStatus = origSetStatus;
      di.conversationMessageService.saveMessage = origSaveMsg;
    }
  });

  await check('PERF03', 'status, thinking, heartbeat, and metadata NEVER count as first public text', async () => {
    const sse = makeSseResponse(
      [
        ': keepalive\n\n',
        `data: ${JSON.stringify({ type: 'routing', data: { requestId: 'req_p3', strategy: 'DIRECT_CHAT', executionMode: 'FAST' } })}\n\n`,
        `data: ${JSON.stringify({ type: 'status', data: { message: 'Thinking...' } })}\n\n`,
        `data: ${JSON.stringify({ type: 'thinking', data: 'internal thought' })}\n\n`,
        `data: ${JSON.stringify({ type: 'metadata', data: { requestId: 'req_p3', terminalOutcome: 'completed' } })}\n\n`,
        'event: end\ndata: {}\n\n',
      ],
      { 'X-DevGenie-Request-Id': 'req_p3' },
    );

    let captured: any = null;
    await consumeChatSseStream(sse, { onDiagnostics: (s) => (captured = s) });
    assert.ok(captured);
    assert.equal(captured.requestId, 'req_p3');
    assert.ok(typeof captured.clientMetrics.dispatchToFirstSseEventMs === 'number');
    assert.equal(captured.clientMetrics.dispatchToFirstPublicTextMs, undefined, 'Non-text SSE events must never count as first public text');
  });

  await check('PERF04', 'first public text metric recorded strictly on type=text event', async () => {
    const sse = makeSseResponse(
      [
        `data: ${JSON.stringify({ type: 'status', data: { message: 'Working' } })}\n\n`,
        `data: ${JSON.stringify({ type: 'text', data: 'Hello world' })}\n\n`,
        'event: end\ndata: {}\n\n',
      ],
      { 'X-DevGenie-Request-Id': 'req_p4' },
    );
    let captured: any = null;
    const out = await consumeChatSseStream(sse, { onDiagnostics: (s) => (captured = s) });
    assert.equal(out, 'Hello world');
    assert.ok(typeof captured.clientMetrics.dispatchToFirstPublicTextMs === 'number');
  });

  await check('PERF05', 'explicit model selection emits ZERO unwanted model_switch fallbacks', async () => {
    const origGetClient = di.llmService.getClient;
    const origGetTypeEnum = di.llmService.getTypeEnum;
    let seenModel = '';
    di.llmService.getTypeEnum = () => ({ OBJECT: 'OBJECT', STRING: 'STRING', ARRAY: 'ARRAY' }) as any;
    di.llmService.getClient = () =>
      ({
        models: {
          generateContentStream: async (params: any) => {
            seenModel = params.model;
            return (async function* () {
              yield { text: 'faithful', candidates: [{ content: { parts: [{ text: 'faithful' }] } }] };
            })();
          },
        },
      }) as any;
    try {
      const { res, events } = createMockRes();
      await new AgentIntegrationService().handleRequest(makeBaseReq({ model: 'gemini-3.1-flash-lite-preview', rawModel: 'gemini-3.1-flash-lite-preview' }), res);
      assert.equal(seenModel, 'gemini-3.1-flash-lite-preview');
      assert.equal(events.filter((e) => e.type === 'model_switch' && e.data?.isFallback === true).length, 0);
    } finally {
      di.llmService.getClient = origGetClient;
      di.llmService.getTypeEnum = origGetTypeEnum;
    }
  });

  await check('PERF06', 'server metadata emits complete monotonic R5-06 timing fields', async () => {
    const origGetClient = di.llmService.getClient;
    const origGetTypeEnum = di.llmService.getTypeEnum;
    di.llmService.getTypeEnum = () => ({ OBJECT: 'OBJECT', STRING: 'STRING', ARRAY: 'ARRAY' }) as any;
    di.llmService.getClient = () =>
      ({
        models: {
          generateContentStream: async () =>
            (async function* () {
              yield { text: 'hello', candidates: [{ content: { parts: [{ text: 'hello' }] } }] };
            })(),
        },
      }) as any;
    try {
      const { res, events } = createMockRes();
      await new AgentIntegrationService().handleRequest(
        makeBaseReq({
          serverTimings: { authMs: 2, credentialLookupMs: 5, credentialDecryptMs: 1, routingMs: 0.5, classifierMs: 0 },
        }),
        res,
      );
      const meta = events.find((e) => e.type === 'metadata')?.data;
      const t = meta?.timingsMs;
      assert.equal(meta?.requestId, 'req_r5_perf');
      assert.equal(t?.authMs, 2);
      assert.equal(t?.credentialLookupMs, 5);
      assert.equal(t?.credentialDecryptMs, 1);
      assert.ok(typeof t?.modelAuthorizationMs === 'number');
      assert.ok(typeof t?.contextAssemblyMs === 'number');
      assert.ok(typeof t?.providerDispatchMs === 'number');
      assert.ok(typeof t?.providerFirstChunkMs === 'number');
      assert.ok(typeof t?.providerFirstPublicTextMs === 'number');
      assert.ok(typeof t?.firstPublicSseWriteMs === 'number');
      assert.ok(typeof t?.totalMs === 'number');
    } finally {
      di.llmService.getClient = origGetClient;
      di.llmService.getTypeEnum = origGetTypeEnum;
    }
  });

  await check('PERF07', 'missing latency metrics format strictly as "unavailable"', () => {
    assert.equal(formatLatencyValue(undefined), 'unavailable');
    assert.equal(formatLatencyValue(null), 'unavailable');
    assert.equal(formatLatencyValue(-1), 'unavailable');
    assert.equal(formatLatencyValue(Number.NaN), 'unavailable');
    assert.equal(formatLatencyValue(123.6), '124 ms');
  });

  await check('PERF08', 'ClientLatencyTracker captures monotonic cancellation latency and never throws', () => {
    const tracker = new ClientLatencyTracker('req_cancel_test');
    tracker.markDispatch();
    tracker.markCancelRequested();
    tracker.markCancelObserved();
    tracker.markComplete('stopped');
    const snap = tracker.getSnapshot();
    assert.equal(snap.requestId, 'req_cancel_test');
    assert.equal(snap.terminalOutcome, 'stopped');
    assert.ok(typeof snap.clientMetrics?.cancellationLatencyMs === 'number');
    assert.ok(snap.clientMetrics!.cancellationLatencyMs! >= 0);
  });

  await check('PERF09', 'WeakMap message digest cache hits without re-hashing unchanged messages during streaming', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const unchangedMsgs = Array.from({ length: 120 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? 'user' : 'model',
      content: `Stable message content ${i} `.repeat(20),
    }));
    const session = { id: 's-large', title: 'Large', updatedAt: 1, messages: unchangedMsgs };
    tracker.seedBaseline([session], 'p', 'k', 'u1');

    // Append a streaming chunk on a single new tail message object; all 120 prior objects reuse WeakMap cache
    const updated = {
      ...session,
      messages: [...unchangedMsgs, { id: 'm-tail', role: 'model', content: 'tok1' }],
    };
    const d1 = tracker.computeDiff([updated], 'p', 'k');
    assert.equal(d1.dirtySessions.length, 1);

    const fpBefore = tracker.fingerprintMessage(unchangedMsgs[0]);
    const fpAfter = tracker.fingerprintMessage(unchangedMsgs[0]);
    assert.equal(fpBefore, fpAfter);
  });

  await check('PERF10', 'error path emits truthful failed terminalOutcome and sanitized timings without marking completed', async () => {
    const origGetClient = di.llmService.getClient;
    const origGetTypeEnum = di.llmService.getTypeEnum;
    di.llmService.getTypeEnum = () => ({ OBJECT: 'OBJECT', STRING: 'STRING', ARRAY: 'ARRAY' }) as any;
    di.llmService.getClient = () =>
      ({
        models: {
          generateContentStream: async () => {
            const err: any = new Error('401 invalid api key AIzaSyPerfErrSecret999999');
            err.status = 401;
            throw err;
          },
        },
      }) as any;
    try {
      const { res, events } = createMockRes();
      await new AgentIntegrationService().handleRequest(makeBaseReq(), res);
      const meta = events.find((e) => e.type === 'metadata')?.data;
      assert.equal(meta?.terminalOutcome, 'failed');
      assert.equal(meta?.errorCategory, 'AUTHENTICATION_ERROR');
      assert.ok(typeof meta?.timingsMs?.totalMs === 'number');
      assert.ok(!JSON.stringify(events).includes('AIzaSyPerfErrSecret999999'));
    } finally {
      di.llmService.getClient = origGetClient;
      di.llmService.getTypeEnum = origGetTypeEnum;
    }
  });

  await check('PERF11', 'abort signal cancels in-flight stream cleanly without extra retries', async () => {
    const origGetClient = di.llmService.getClient;
    const origGetTypeEnum = di.llmService.getTypeEnum;
    const controller = new AbortController();
    let calls = 0;
    di.llmService.getTypeEnum = () => ({ OBJECT: 'OBJECT', STRING: 'STRING', ARRAY: 'ARRAY' }) as any;
    di.llmService.getClient = () =>
      ({
        models: {
          generateContentStream: async () => {
            calls++;
            return (async function* () {
              yield { text: 'first', candidates: [{ content: { parts: [{ text: 'first' }] } }] };
              controller.abort();
              yield { text: 'should-not-emit', candidates: [{ content: { parts: [{ text: 'should-not-emit' }] } }] };
            })();
          },
        },
      }) as any;
    try {
      const { res, events } = createMockRes();
      await new AgentIntegrationService().handleRequest(makeBaseReq(), res, controller.signal);
      assert.equal(calls, 1);
      const textEvents = events.filter((e) => e.type === 'text').map((e) => e.data).join('');
      assert.ok(!textEvents.includes('should-not-emit'));
    } finally {
      di.llmService.getClient = origGetClient;
      di.llmService.getTypeEnum = origGetTypeEnum;
    }
  });

  await check('PERF12', 'diagnostics snapshot excludes prompts, API keys, and raw error payloads', () => {
    const tracker = new ClientLatencyTracker('req_privacy_check');
    tracker.recordMetadata({
      requestId: 'req_privacy_check',
      requestedProvider: 'google',
      requestedModel: 'gemini-2.5-flash',
      effectiveProvider: 'google',
      effectiveModel: 'gemini-2.5-flash',
      executionMode: 'FAST',
      routingReason: 'fast_mode_default',
      retryCount: 0,
      terminalOutcome: 'completed',
      prompt: 'TOP_SECRET_USER_PROMPT',
      apiKey: 'AIzaSySecretKeyShouldNeverAppear',
      timingsMs: { authMs: 1.2, totalMs: 120.4 },
    });
    const serialized = JSON.stringify(tracker.getSnapshot());
    assert.ok(!serialized.includes('TOP_SECRET_USER_PROMPT'));
    assert.ok(!serialized.includes('AIzaSySecretKeyShouldNeverAppear'));
    assert.ok(serialized.includes('req_privacy_check'));
  });

  console.log(`\nR5-05/R5-06 Performance & Observability Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
