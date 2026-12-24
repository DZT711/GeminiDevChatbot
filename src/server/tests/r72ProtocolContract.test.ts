/**
 * R7.2 Controlled SSE Protocol Contract Suite (PROTO01–PROTO10)
 *
 * Runtime contract tests verifying that the shared test-only fixture helper
 * (`e2e/helpers/controlledChatStream.ts`) stays strictly compatible with the real
 * production SSE parser (`src/shared/streamingProtocol.ts`) and coordinator
 * (`src/client/services/chatGenerationCoordinator.ts`), and fails loudly on
 * unsupported event names such as `'token'`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  SUPPORTED_CHAT_SSE_EVENT_TYPES,
  assertSupportedChatSseEventType,
  createControlledChatStream,
  formatChatSseEvent,
} from '../../../e2e/helpers/controlledChatStream';
import { createSseStreamParser } from '../../shared/streamingProtocol';
import { ChatGenerationCoordinator } from '../../client/services/chatGenerationCoordinator';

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

/**
 * Mirrors the exact event dispatch contract from `src/client/services/geminiService.ts`
 * so runtime tests catch any drift between fixture emissions and production handling.
 */
async function readThroughClientContract(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  let publicText = '';
  let statuses: string[] = [];
  let metadata: Record<string, unknown>[] = [];
  let errors: string[] = [];
  let doneCount = 0;

  const parser = createSseStreamParser({
    onDone: () => {
      doneCount += 1;
    },
    onEvent: (evt) => {
      if (evt.event === 'end') return;
      const parsed = parser.parseJson<any>(evt.data);
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.type === 'text' && typeof parsed.data === 'string' && parsed.data.length > 0) {
        publicText += parsed.data;
      } else if (parsed.type === 'status') {
        statuses.push(String(parsed.data?.message || ''));
      } else if (parsed.type === 'metadata') {
        metadata.push(parsed.data);
      } else if (parsed.type === 'error') {
        errors.push(
          typeof parsed.data === 'string'
            ? parsed.data
            : String(parsed.data?.message || 'Streaming error'),
        );
      }
    },
  });

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      parser.flush();
      break;
    }
    if (value && value.byteLength > 0) {
      parser.pushBytes(value);
    }
  }

  return { publicText, statuses, metadata, errors, doneCount };
}

async function main() {
  await check('PROTO01', 'Valid text event reaches the assistant renderer contract', async () => {
    const ctrl = createControlledChatStream();
    ctrl.emitText('Hello from typed SSE fixture');
    ctrl.complete();
    const out = await readThroughClientContract(ctrl.stream);
    assert.equal(out.publicText, 'Hello from typed SSE fixture');
    assert.equal(out.doneCount, 1);
    assert.deepEqual(out.errors, []);
  });

  await check('PROTO02', 'Multiple text chunks preserve exact ordering', async () => {
    const ctrl = createControlledChatStream();
    ctrl.emitText('1. Alpha\n');
    ctrl.emitText('2. Beta\n');
    ctrl.emitText('3. Gamma');
    ctrl.complete();
    const out = await readThroughClientContract(ctrl.stream);
    assert.equal(out.publicText, '1. Alpha\n2. Beta\n3. Gamma');
    assert.equal(out.doneCount, 1);
  });

  await check('PROTO03', 'Multi-byte Vietnamese and emoji Unicode text remains intact', async () => {
    const sample = 'Xin chào thế giới! Tiếng Việt đầy đủ dấu 🚀✨ — ệ ự ộ ă đ';
    const ctrl = createControlledChatStream();
    ctrl.emitText(sample.slice(0, 18));
    ctrl.emitText(sample.slice(18));
    ctrl.complete();
    const out = await readThroughClientContract(ctrl.stream);
    assert.equal(out.publicText, sample);
  });

  await check('PROTO04', 'Unsupported fixture event names (including token) fail explicitly', () => {
    assert.throws(
      () => assertSupportedChatSseEventType('token'),
      /Unsupported chat SSE fixture event type "token"/,
    );
    assert.throws(
      () => formatChatSseEvent('token' as any, 'should fail'),
      /Unsupported chat SSE fixture event type "token"/,
    );
    const ctrl = createControlledChatStream();
    assert.throws(
      () => ctrl.emitRawEvent('token', 'should fail'),
      /Unsupported chat SSE fixture event type "token"/,
    );
    assert.throws(
      () => ctrl.emitRawEvent('delta', 'should fail'),
      /Unsupported chat SSE fixture event type "delta"/,
    );
    assert.throws(
      () => formatChatSseEvent('text', { bad: true } as any),
      /must be a string/,
    );
  });

  await check('PROTO05', 'Status events never leak into accumulated assistant public text', async () => {
    const ctrl = createControlledChatStream();
    ctrl.emitStatus('Connecting to provider...');
    ctrl.emitStatus({ message: 'Generating response...' });
    ctrl.emitText('Actual answer');
    ctrl.complete();
    const out = await readThroughClientContract(ctrl.stream);
    assert.equal(out.publicText, 'Actual answer');
    assert.deepEqual(out.statuses, ['Connecting to provider...', 'Generating response...']);
  });

  await check('PROTO06', 'Metadata events never count as public text', async () => {
    const ctrl = createControlledChatStream();
    ctrl.emitMetadata({ requestId: 'req_proto_6', model: 'gemini-3.1-flash-lite', totalTokenCount: 42 });
    ctrl.complete();
    const out = await readThroughClientContract(ctrl.stream);
    assert.equal(out.publicText, '');
    assert.equal(out.metadata.length, 1);
    assert.equal(out.metadata[0].requestId, 'req_proto_6');
  });

  await check('PROTO07', 'Completion occurs exactly once even when complete() is called repeatedly', async () => {
    const ctrl = createControlledChatStream();
    ctrl.emitText('Single completion');
    assert.equal(ctrl.complete(), true);
    assert.equal(ctrl.complete(), false);
    assert.equal(ctrl.isComplete(), true);
    assert.equal(ctrl.isClosed(), true);
    const out = await readThroughClientContract(ctrl.stream);
    assert.equal(out.doneCount, 1);
    assert.equal(out.publicText, 'Single completion');
  });

  await check('PROTO08', 'Late events after abort/cancellation are rejected and cannot alter stopped content', async () => {
    const ac = new AbortController();
    const ctrl = createControlledChatStream({ signal: ac.signal });
    const coord = new ChatGenerationCoordinator();
    const run = coord.start({
      sessionId: 'proto-stop',
      userMessageId: 'u1',
      assistantMessageId: 'a1',
      baseMessages: [{ id: 'u1', role: 'user', content: 'Stream' }],
    });
    assert.equal(ctrl.emitText('Visible partial'), true);
    coord.recordChunk(run.runId, 'Visible partial');
    ac.abort();
    assert.equal(ctrl.isAborted(), true);
    assert.equal(ctrl.emitText('LATE_CHUNK_MUST_DROP'), false);
    const fin = coord.finalize(run.runId, 'stopped', { displayedContent: 'Visible partial' });
    coord.recordChunk(run.runId, 'LATE_CHUNK_MUST_DROP');
    const asst = fin?.messages.find((m) => m.id === 'a1');
    assert.equal(asst?.content, 'Visible partial');
    assert.equal(asst?.stopped, true);
  });

  await check('PROTO09', 'Error after partial text preserves partial text and records truthful terminal error', async () => {
    const ctrl = createControlledChatStream();
    ctrl.emitText('Half answer before error');
    ctrl.emitError({ message: 'High demand', code: 'PROVIDER_503', status: 503 });
    ctrl.complete();
    const out = await readThroughClientContract(ctrl.stream);
    assert.equal(out.publicText, 'Half answer before error');
    assert.deepEqual(out.errors, ['High demand']);
  });

  await check('PROTO10', 'Supported fixture event set matches geminiService.ts parser and R7/R7.2 specs emit no raw token events', () => {
    const geminiSrc = fs.readFileSync(path.resolve('src/client/services/geminiService.ts'), 'utf8');
    for (const evtType of SUPPORTED_CHAT_SSE_EVENT_TYPES) {
      assert.ok(
        geminiSrc.includes(`parsed.type === '${evtType}'`),
        `geminiService.ts must handle event type '${evtType}'`,
      );
    }
    assert.ok(!geminiSrc.includes("parsed.type === 'token'"), 'Production parser must not add unsupported token alias');

    const r7Spec = fs.readFileSync(path.resolve('e2e/liveDbRecoveryR7.spec.ts'), 'utf8');
    const r72Spec = fs.readFileSync(path.resolve('e2e/liveDbRecoveryR72.spec.ts'), 'utf8');
    assert.ok(!r7Spec.includes("'token'"), 'liveDbRecoveryR7.spec.ts must not emit unsupported token event');
    assert.ok(!r72Spec.includes("'token'"), 'liveDbRecoveryR72.spec.ts must not emit unsupported token event');

    // Verify hold/release buffering works deterministically
    const ctrl = createControlledChatStream();
    ctrl.hold();
    assert.equal(ctrl.isHeld(), true);
    assert.equal(ctrl.emitText('Buffered '), true);
    assert.equal(ctrl.emitText('chunk'), true);
    ctrl.release();
    assert.equal(ctrl.isHeld(), false);
    assert.equal(ctrl.complete(), true);
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`R7.2 Protocol Contract Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
